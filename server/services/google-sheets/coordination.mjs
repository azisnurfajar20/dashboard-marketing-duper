import { RecordError, RECORD_ENTITIES, parseRecordId } from '../../../shared/records.mjs';
import { createSheetsClient } from './client.mjs';
import { SHEETS_SCOPE } from './loader.mjs';

// Reserved ownership markers. Collisions are errors, never an invitation to adopt
// or overwrite an existing user's metadata/tab. Only cooperating app writers are
// serialized: these guards cannot CAS a manual spreadsheet edit/sort.
export const CONTROL_ID = 1984042601;
export const CONTROL_KEY = 'marketing.records.control.v1';
export const RECEIPT_SHEET_ID = 1984042602;
export const RECEIPT_TITLE = '__marketing_records_v1';
export const RECEIPT_HEADERS = Object.freeze(['marketing_records_receipts_v1', 'payload_sha256', 'actor_sha256', 'outcome_json']);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const generation = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value);
const unavailable = () => new RecordError(503, 'COORDINATION_UNAVAILABLE', 'Koordinasi spreadsheet tidak tersedia atau penanda teknis tidak valid. Tidak ada perubahan baru dikirim. Hubungi administrator.');
const reused = () => new RecordError(409, 'MUTATION_REUSED', 'Identitas permintaan sudah digunakan untuk perubahan lain.');
const busy = () => new RecordError(409, 'SOURCE_BUSY', 'Sumber sedang diubah. Tunggu lalu muat data terbaru.');
const uncertain = () => new RecordError(503, 'WRITE_UNCERTAIN', 'Hasil perubahan belum dapat dipastikan. Jangan kirim ulang; muat data terbaru dan hubungi administrator.');
const increment = value => { const next = String(BigInt(value) + 1n); if (!generation(next)) throw unavailable(); return next; };

function controlFrom(metadata = []) {
  if (!Array.isArray(metadata)) throw unavailable();
  const reserved = metadata.filter(item => item.metadataId === CONTROL_ID || item.metadataKey === CONTROL_KEY);
  if (!reserved.length) return { value: null, state: { v: 1, g: '0', s: 'idle' } };
  if (reserved.length !== 1) throw unavailable();
  const entry = reserved[0];
  if (entry.metadataId !== CONTROL_ID || entry.metadataKey !== CONTROL_KEY || entry.visibility !== 'DOCUMENT' || entry.location?.spreadsheet !== true || Object.keys(entry.location).some(key => !['spreadsheet', 'locationType'].includes(key)) || (entry.location.locationType !== undefined && entry.location.locationType !== 'SPREADSHEET') || typeof entry.metadataValue !== 'string' || entry.metadataValue.length > 1000) throw unavailable();
  let state;
  try { state = JSON.parse(entry.metadataValue); } catch { throw unavailable(); }
  if (!state || state.v !== 1 || !generation(state.g) || !['idle', 'locked'].includes(state.s)) throw unavailable();
  const keys = state.s === 'idle' ? ['v','g','s'] : ['v','g','s','t','m','p','a'];
  if (Object.keys(state).length !== keys.length || Object.keys(state).some(key => !keys.includes(key)) || (state.s === 'locked' && (!uuid(state.t) || !uuid(state.m) || !hash(state.p) || !hash(state.a)))) throw unavailable();
  return { value: entry.metadataValue, state };
}

function logFrom(sheets) {
  if (!Array.isArray(sheets)) throw unavailable();
  const matches = sheets.filter(sheet => sheet.properties?.sheetId === RECEIPT_SHEET_ID || sheet.properties?.title === RECEIPT_TITLE);
  if (!matches.length) return null;
  if (matches.length !== 1) throw unavailable();
  const props = matches[0].properties;
  if (props.sheetId !== RECEIPT_SHEET_ID || props.title !== RECEIPT_TITLE || props.hidden !== true || props.sheetType !== 'GRID' || !Number.isInteger(props.gridProperties?.rowCount) || props.gridProperties.rowCount < 2 || !Number.isInteger(props.gridProperties.columnCount) || props.gridProperties.columnCount !== RECEIPT_HEADERS.length) throw unavailable();
  return props;
}

function rowRequest(row, values) {
  return { updateCells: { range: { sheetId: RECEIPT_SHEET_ID, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: values.length }, rows: [{ values: values.map(stringValue => ({ userEnteredValue: { stringValue } })) }], fields: 'userEnteredValue' } };
}
function replaceControl(oldValue, state) {
  return [...(oldValue === null ? [] : [{ deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: { metadataId: CONTROL_ID, metadataKey: CONTROL_KEY, metadataValue: oldValue, visibility: 'DOCUMENT', locationType: 'SPREADSHEET' } } } }]), { createDeveloperMetadata: { developerMetadata: { metadataId: CONTROL_ID, metadataKey: CONTROL_KEY, metadataValue: JSON.stringify(state), visibility: 'DOCUMENT', location: { spreadsheet: true } } } }];
}
function validOutcome(outcome) {
  if (!outcome || !['committed','rejected'].includes(outcome.state) || !outcome.result || Object.keys(outcome).some(key => !['state','result'].includes(key))) return false;
  const r = outcome.result;
  if (outcome.state === 'rejected') return Number.isInteger(r.status) && r.status >= 400 && r.status <= 599 && typeof r.code === 'string' && /^[A-Z_]{1,64}$/.test(r.code) && typeof r.message === 'string' && r.message.length <= 2000 && (!r.fields || (typeof r.fields === 'object' && !Array.isArray(r.fields) && Object.values(r.fields).every(value => typeof value === 'string')));
  const m = r.mutation;
  if (!m || !RECORD_ENTITIES.includes(m.entity) || !['create','update','delete'].includes(m.action)) return false;
  try { parseRecordId(m.entity, m.id); return true; } catch { return false; }
}

export function createGoogleSheetsCoordination(config, { writer, ...options } = {}) {
  const { base, request } = createSheetsClient(config, { ...options, scope: SHEETS_SCOPE });
  async function snapshot({ signal } = {}) {
    const url = new URL(base);
    url.searchParams.set('fields', 'spreadsheetId,developerMetadata(metadataId,metadataKey,metadataValue,visibility,location),sheets(properties(sheetId,title,sheetType,hidden,gridProperties(rowCount,columnCount)))');
    const data = (await request(url.href, { signal })).data;
    if (data?.spreadsheetId !== config.spreadsheetId) throw unavailable();
    return { ...controlFrom(data.developerMetadata), log: logFrom(data.sheets) };
  }
  async function receipts(log) {
    if (!log) return { rows: 1, entries: new Map() };
    const url = new URL(`${base}/values:batchGet`);
    url.searchParams.append('ranges', `'${RECEIPT_TITLE}'`);
    url.searchParams.set('majorDimension', 'ROWS');
    // Formula text is never mistaken for a stored literal receipt/header.
    url.searchParams.set('valueRenderOption', 'FORMULA');
    const ranges = (await request(url.href)).data?.valueRanges;
    const rows = ranges?.[0]?.values;
    if (!Array.isArray(ranges) || ranges.length !== 1 || !Array.isArray(rows) || JSON.stringify(rows[0]) !== JSON.stringify(RECEIPT_HEADERS)) throw unavailable();
    const entries = new Map();
    for (const row of rows.slice(1)) {
      if (Array.isArray(row) && row.every(value => value === '' || value == null)) continue;
      if (!Array.isArray(row) || row.length !== 4 || !uuid(row[0]) || !hash(row[1]) || !hash(row[2]) || typeof row[3] !== 'string' || row[3].length > 8000 || entries.has(row[0])) throw unavailable();
      let outcome;
      try { outcome = JSON.parse(row[3]); } catch { throw unavailable(); }
      if (!validOutcome(outcome)) throw unavailable();
      entries.set(row[0], { payload: row[1], actor: row[2], ...outcome });
    }
    return { rows: rows.length, entries };
  }
  return {
    async freshness(options) {
      const { state } = await snapshot(options);
      return { generation: state.g, blocked: state.s === 'locked' };
    },
    async begin({ mutationId, payload, actor, token }) {
      if (!writer || !uuid(mutationId) || !uuid(token) || !hash(payload) || !hash(actor)) throw unavailable();
      let current, log;
      try { current = await snapshot(); log = await receipts(current.log); }
      catch (error) { if (error.code === 'REQUEST_DEADLINE') throw error; throw unavailable(); }
      const prior = log.entries.get(mutationId);
      if (prior) { if (prior.payload !== payload || prior.actor !== actor) throw reused(); return { state: prior.state, result: prior.result }; }
      if (current.state.s === 'locked') {
        if (current.state.m === mutationId) { if (current.state.p !== payload || current.state.a !== actor) throw reused(); throw uncertain(); }
        throw busy();
      }
      const state = { v: 1, g: increment(current.state.g), s: 'locked', t: token, m: mutationId, p: payload, a: actor };
      try { await writer.batchUpdate(replaceControl(current.value, state)); }
      catch (error) { if (error.code === 'WRITE_REJECTED') throw busy(); throw uncertain(); }
      // The prelookup is only an optimization. Re-read receipts AFTER owning
      // the control, so a receipt missed by an earlier/stale lookup can never
      // turn the same mutation UUID into a second business dispatch.
      const owned = await snapshot();
      if (owned.value !== JSON.stringify(state)) throw uncertain();
      const durable = await receipts(owned.log);
      const replay = durable.entries.get(mutationId);
      if (replay) {
        // Release this fresh ownership without adding another receipt. Preserve
        // the exact raw locked metadata value and the monotonically newer idle.
        await writer.batchUpdate(replaceControl(owned.value, { v: 1, g: increment(state.g), s: 'idle' }));
        if (replay.payload !== payload || replay.actor !== actor) throw reused();
        return { state: replay.state, result: replay.result };
      }
      return { state: 'acquired', value: owned.value, control: state, log: owned.log, row: durable.rows };
    },
    async finish(lease, outcome, requests = []) {
      if (!lease || lease.state !== 'acquired' || !validOutcome(outcome)) throw unavailable();
      const s = lease.control;
      const batch = replaceControl(lease.value, { v: 1, g: increment(s.g), s: 'idle' });
      if (!lease.log) {
        batch.push({ addSheet: { properties: { sheetId: RECEIPT_SHEET_ID, title: RECEIPT_TITLE, hidden: true, gridProperties: { rowCount: 1000, columnCount: RECEIPT_HEADERS.length } } } });
        batch.push(rowRequest(0, RECEIPT_HEADERS));
      } else if (lease.row >= lease.log.gridProperties.rowCount) batch.push({ appendDimension: { sheetId: RECEIPT_SHEET_ID, dimension: 'ROWS', length: lease.row + 1 - lease.log.gridProperties.rowCount } });
      batch.push(...requests, rowRequest(lease.row, [s.m, s.p, s.a, JSON.stringify(outcome)]));
      await writer.batchUpdate(batch);
    },
  };
}

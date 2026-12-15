import { createHash } from 'node:crypto';
import { createSheetsClient } from './client.mjs';
import { SHEETS_SCOPE } from './loader.mjs';
import { SHEETS_WRITE_SCOPE } from './writer.mjs';

const TAB = 'Inventaris';
const COUNTER_ID = 1984042603;
const COUNTER_KEY = 'marketing.inventory.counter.v1';
export const INVENTORY_FIELDS = ['id_barang', 'nama_barang', 'kategori', 'divisi', 'jumlah', 'satuan', 'kondisi', 'lokasi', 'penanggung_jawab', 'tanggal_update', 'keterangan'];
const aliases = { id_barang: ['idbarang'], nama_barang: ['namabarang'], kategori: ['kategori'], divisi: ['divisi'], jumlah: ['jumlah'], satuan: ['satuan'], kondisi: ['kondisi'], lokasi: ['lokasi'], penanggung_jawab: ['penanggungjawab', 'pj'], tanggal_update: ['tanggalupdate'], keterangan: ['keterangan'] };
const key = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (status, code, message, fields) => Object.assign(new Error(message), { status, code, fields });
const baseRange = `'${TAB}'`;
const today = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());

export function validateInventory(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(field => !INVENTORY_FIELDS.slice(1).filter(f => f !== 'tanggal_update').includes(field))) throw fail(400, 'INVALID_REQUEST', 'Isian inventaris tidak valid.');
  const values = {};
  const errors = {};
  for (const field of INVENTORY_FIELDS.slice(1).filter(f => f !== 'tanggal_update')) {
    const raw = input[field];
    if (typeof raw !== 'string' && typeof raw !== 'number') { errors[field] = 'Isi bidang ini dengan nilai yang valid.'; continue; }
    const value = String(raw).trim();
    if (value.length > (field === 'keterangan' ? 1000 : 200) || /[\u0000-\u001f]/.test(value)) errors[field] = 'Nilai terlalu panjang atau mengandung karakter tidak valid.';
    else if (field === 'jumlah') {
      if (!/^(0|[1-9]\d{0,8})$/.test(value)) errors[field] = 'Jumlah harus bilangan bulat yang tidak negatif.';
      else values[field] = value;
    } else if (field === 'divisi') {
      if (!['Marketing Offline', 'Marketing Online'].includes(value)) errors[field] = 'Pilih divisi yang tersedia.';
      else values[field] = value;
    } else if (!value && field !== 'keterangan') errors[field] = 'Bidang ini wajib diisi.';
    else values[field] = value;
  }
  if (Object.keys(errors).length) throw fail(400, 'VALIDATION_ERROR', 'Periksa kembali isian inventaris.', errors);
  return values;
}

function columns(header) {
  const result = {};
  for (const field of INVENTORY_FIELDS) {
    const matches = header.flatMap((item, index) => aliases[field].includes(key(item)) ? [index] : []);
    if (matches.length !== 1) throw fail(503, 'SOURCE_SCHEMA', `Kolom ${field} pada tab Inventaris tidak tersedia atau ambigu.`);
    result[field] = matches[0];
  }
  return result;
}

function marker(metadata = []) {
  const matches = metadata.filter(item => item.metadataId === COUNTER_ID || item.metadataKey === COUNTER_KEY);
  if (!matches.length) return null;
  if (matches.length !== 1 || matches[0].metadataId !== COUNTER_ID || matches[0].metadataKey !== COUNTER_KEY || !/^(0|[1-9]\d{0,11})$/.test(matches[0].metadataValue)) throw fail(503, 'SOURCE_SCHEMA', 'Penanda nomor inventaris tidak valid.');
  return matches[0].metadataValue;
}

function cell(sheetId, row, col, value) {
  return { updateCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: col, endColumnIndex: col + 1 }, rows: [{ values: [{ ...(value === '' ? {} : { userEnteredValue: { stringValue: String(value) } }) }] }], fields: 'userEnteredValue' } };
}

export function createInventoryService(config, { readAuth, writeAuth, credentials } = {}) {
  const reader = createSheetsClient(config, { auth: readAuth, credentials, scope: SHEETS_SCOPE });
  const writer = createSheetsClient(config, { auth: writeAuth, credentials, scope: SHEETS_WRITE_SCOPE });
  async function inspect(withGrid = false) {
    try {
      const url = new URL(reader.base);
      url.searchParams.set('fields', withGrid ? 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),data(startRow,startColumn,rowData(values(userEnteredValue)))),developerMetadata(metadataId,metadataKey,metadataValue)' : 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount))),developerMetadata(metadataId,metadataKey,metadataValue)');
      if (withGrid) url.searchParams.append('ranges', baseRange);
      const info = (await reader.request(url.href)).data;
      const matches = info.sheets?.filter(sheet => sheet.properties?.title === TAB) || [];
      if (matches.length !== 1) throw fail(503, 'SOURCE_TAB', 'Tab Inventaris tidak ditemukan pada spreadsheet yang dikonfigurasi.');
      const sheet = matches[0];
      const raw = new URL(`${reader.base}/values:batchGet`);
      raw.searchParams.append('ranges', baseRange);
      raw.searchParams.set('majorDimension', 'ROWS');
      raw.searchParams.set('valueRenderOption', 'FORMATTED_VALUE');
      const values = (await reader.request(raw.href)).data.valueRanges?.[0]?.values || [];
      const cols = columns(values[0] || []);
      const counter = marker(info.developerMetadata);
      const seen = new Set();
      const records = values.slice(1).flatMap((row, offset) => {
        if (!row.some(value => String(value ?? '').trim())) return [];
        const record = Object.fromEntries(INVENTORY_FIELDS.map(field => [field, String(row[cols[field]] ?? '').trim()]));
        if (!/^INV-\d{3,}$/.test(record.id_barang) || seen.has(record.id_barang)) throw fail(503, 'SOURCE_DATA', `ID inventaris tidak valid atau duplikat pada baris ${offset + 2}.`);
        seen.add(record.id_barang);
        return [{ ...record, _row: offset + 1 }];
      });
      return { sheet, values, cols, counter, records, revision: hash({ values, counter }) };
    } catch (error) {
      if (error.code) throw error;
      throw fail(503, 'SOURCE_UNAVAILABLE', 'Tab Inventaris tidak dapat dibaca. Periksa akses Google Sheets pada server.');
    }
  }
  return {
    async list() {
      const source = await inspect();
      return { records: source.records.map(({ _row, ...record }) => record), revision: source.revision, canWrite: config.sheetsWriteEnabled };
    },
    async mutate({ action, body }) {
      if (!['create', 'update', 'delete'].includes(action) || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(field => !['id', 'revision', 'values'].includes(field))) throw fail(400, 'INVALID_REQUEST', 'Permintaan inventaris tidak valid.');
      if (typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) throw fail(400, 'INVALID_REVISION', 'Muat ulang data inventaris sebelum menyimpan.');
      const input = action === 'delete' ? null : validateInventory(body.values);
      const source = await inspect(true);
      if (source.revision !== body.revision) throw fail(409, 'SOURCE_CHANGED', 'Inventaris berubah. Muat ulang data sebelum menyimpan.');
      const existing = source.records.find(row => row.id_barang === body.id);
      if (action !== 'create' && (!/^INV-\d{3,}$/.test(body.id || '') || !existing)) throw fail(404, 'RECORD_NOT_FOUND', 'Barang tidak ditemukan. Muat ulang data inventaris.');
      const maxId = Math.max(Number(source.counter || 0), ...source.records.map(row => Number(row.id_barang.slice(4))));
      const next = action === 'create' ? maxId + 1 : maxId;
      if (!Number.isSafeInteger(next) || next > 999999999999) throw fail(503, 'ID_EXHAUSTED', 'Nomor inventaris tidak dapat dibuat.');
      const id = action === 'create' ? `INV-${String(next).padStart(3, '0')}` : body.id;
      const row = action === 'create' ? Math.max(source.values.length, 1) : existing._row;
      const props = source.sheet.properties;
      const requests = [];
      if (source.counter !== null) requests.push({ deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: { metadataId: COUNTER_ID, metadataKey: COUNTER_KEY, metadataValue: source.counter } } } });
      requests.push({ createDeveloperMetadata: { developerMetadata: { metadataId: COUNTER_ID, metadataKey: COUNTER_KEY, metadataValue: String(next), visibility: 'DOCUMENT', location: { spreadsheet: true } } } });
      if (row >= props.gridProperties.rowCount) requests.push({ appendDimension: { sheetId: props.sheetId, dimension: 'ROWS', length: row + 1 - props.gridProperties.rowCount } });
      const record = action === 'delete' ? Object.fromEntries(INVENTORY_FIELDS.map(field => [field, ''])) : { id_barang: id, ...input, tanggal_update: today() };
      const grid = source.sheet.data?.[0]?.rowData || [];
      for (const field of INVENTORY_FIELDS) {
        const col = source.cols[field];
        if (grid[row]?.values?.[col]?.userEnteredValue?.formulaValue !== undefined) throw fail(409, 'FORMULA_PROTECTED', 'Sel barang berisi rumus. Perubahan dibatalkan.');
        requests.push(cell(props.sheetId, row, col, record[field]));
      }
      try { await writer.request(`${writer.base}:batchUpdate`, { method: 'POST', data: { requests, includeSpreadsheetInResponse: false } }); }
      catch (error) {
        const status = Number(error?.response?.status || 0);
        if (status >= 400 && status < 500) throw fail(409, 'WRITE_REJECTED', 'Google menolak perubahan. Periksa izin Editor atau muat ulang sumber.');
        throw fail(503, 'WRITE_UNCERTAIN', 'Hasil penyimpanan belum pasti. Periksa Google Sheets sebelum mencoba lagi.');
      }
      try { return { ok: true, id, ...(await this.list()) }; }
      catch { return { ok: true, id, refreshRequired: true }; }
    },
  };
}

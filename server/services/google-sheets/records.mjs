import { normalizeWorkbook, WORKBOOK_SCHEMAS } from '../../../shared/data.mjs';
import { RECORD_DEFINITIONS, RecordError, getRecordId, parseRecordId } from '../../../shared/records.mjs';

const text = value => value == null ? '' : String(value).trim();
const headerKey = value => text(value).toLowerCase().replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ');

function assertSchool(source, schoolId) {
  if (!normalizeWorkbook(source.workbook).schools.some(school => school.id === schoolId)) throw new RecordError(400, 'INVALID_REFERENCE', 'ID sekolah tidak ditemukan atau ambigu.', { schoolId: 'Pilih sekolah yang valid dari sumber terbaru.' });
}

function oneCell(sheetId, row, column, value) {
  return { updateCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: column, endColumnIndex: column + 1 }, rows: [{ values: [{ ...(value === '' ? {} : { userEnteredValue: { stringValue: Array.isArray(value) ? value.join('; ') : String(value) } }) }] }], fields: 'userEnteredValue' } };
}

const columnsFor = (source, tab) => Object.fromEntries(Object.entries(WORKBOOK_SCHEMAS[tab]).map(([field, aliases]) => [field, source.workbook[tab][0].findIndex(header => aliases.some(alias => headerKey(alias) === headerKey(header)))]));
const hasFormula = (source, tab, row, column) => Object.hasOwn(source.cells[tab]?.[row]?.[column] || {}, 'formulaValue');
function protectFormula(source, tab, row, column) {
  if (hasFormula(source, tab, row, column)) throw new RecordError(409, 'FORMULA_PROTECTED', 'Sel tujuan berisi rumus. Perubahan dibatalkan agar rumus tetap aman.');
}
function editCell(source, tab, row, column, value) {
  protectFormula(source, tab, row, column);
  return oneCell(source.metadata.find(sheet => sheet.properties.title === tab).properties.sheetId, row, column, value);
}
function hasOtherValues(source, tab, row, ignored) {
  return (source.workbook[tab][row] || []).some((value, c) => !ignored.includes(c) && text(value))
    || (source.cells[tab]?.[row] || []).some((value, c) => !ignored.includes(c) && (Object.hasOwn(value || {}, 'formulaValue') || text(value?.stringValue ?? value?.numberValue ?? value?.boolValue ?? '')));
}
function dependentPlaceholders(source, schoolId) {
  const requests = [];
  for (const tab of ['Data Pic Sekolah', 'Riwayat Kunjungan', 'Data Tier Sekolah']) {
    const columns = columnsFor(source, tab);
    source.workbook[tab].forEach((row, r) => {
      if (!r || text(row[columns.schoolId]) !== schoolId) return;
      if (tab !== 'Data Tier Sekolah' || hasOtherValues(source, tab, r, [columns.schoolId]) || hasFormula(source, tab, r, columns.schoolId)) throw new RecordError(409, 'DEPENDENT_RECORDS', 'Sekolah masih memiliki PIC, kunjungan, atau isi penilaian tier. Hapus atau perbaiki data terkait terlebih dahulu.');
      requests.push(editCell(source, tab, r, columns.schoolId, ''));
    });
  }
  return requests;
}

function extendRows(properties, rowIndex, requests) {
  if (rowIndex >= properties.gridProperties.rowCount) requests.unshift({ appendDimension: { sheetId: properties.sheetId, dimension: 'ROWS', length: rowIndex + 1 - properties.gridProperties.rowCount } });
  return requests;
}

function planTier(source, { action, values, id, tab, rows, columns, properties }) {
  const identity = action === 'create' ? values : parseRecordId('tiers', id);
  if (action !== 'delete') assertSchool(source, identity.schoolId);
  const column = rows[0].findIndex(header => text(header) === `Tier ${identity.year}`);
  if (column < 0) throw new RecordError(400, 'UNSUPPORTED_YEAR', 'Kolom tahun tier belum tersedia. Tambahkan kolom tahun pada spreadsheet terlebih dahulu.', { year: 'Tahun belum tersedia pada spreadsheet.' });
  const matches = rows.flatMap((row, index) => index && text(row[columns.schoolId]) === identity.schoolId ? [index] : []);
  if (matches.length > 1) throw new RecordError(409, 'DUPLICATE_ID', 'Baris tier sekolah ambigu. Perbaiki sumber terlebih dahulu.');
  const rowIndex = matches[0] ?? Math.max(rows.length, source.cells[tab]?.length || 0);
  protectFormula(source, tab, rowIndex, column);
  protectFormula(source, tab, rowIndex, columns.schoolId);
  const occupied = Boolean(text(rows[rowIndex]?.[column]));
  if (action === 'create' && occupied) throw new RecordError(409, 'DUPLICATE_ID', 'Penilaian sekolah dan tahun tersebut sudah tersedia.');
  if (action !== 'create' && !occupied) throw new RecordError(404, 'RECORD_NOT_FOUND', 'Penilaian tier tidak ditemukan pada sumber.');
  const requests = [editCell(source, tab, rowIndex, column, action === 'delete' ? '' : values.tier)];
  if (!matches.length) requests.push(editCell(source, tab, rowIndex, columns.schoolId, identity.schoolId));
  if (action === 'delete') {
    if (!hasOtherValues(source, tab, rowIndex, [column, columns.schoolId])) requests.push(editCell(source, tab, rowIndex, columns.schoolId, ''));
  }
  return { requests: extendRows(properties, rowIndex, requests), mutation: { entity: 'tiers', action, id: getRecordId('tiers', identity) } };
}

export function planRecordMutation(source, { entity, action, values, id }) {
  if (normalizeWorkbook(source.workbook).hasFatalIssues) throw new RecordError(409, 'SOURCE_INVALID', 'Struktur sumber tidak valid. Perbaiki spreadsheet sebelum mengubah data.');
  const tab = RECORD_DEFINITIONS[entity].tab, rows = source.workbook[tab];
  const columns = columnsFor(source, tab);
  const properties = source.metadata.find(sheet => sheet.properties.title === tab)?.properties;
  if (!Number.isInteger(properties?.sheetId)) throw new RecordError(503, 'SOURCE_INVALID', 'Tab sumber tidak dapat ditentukan.');
  if (entity === 'tiers') return planTier(source, { action, values, id, tab, rows, columns, properties });
  const targetId = action === 'create' ? values.id : id;
  const matches = rows.flatMap((row, index) => index && text(row[columns.id]) === targetId ? [index] : []);
  if (matches.length > 1 || (action === 'create' && matches.length)) throw new RecordError(409, 'DUPLICATE_ID', 'ID sudah digunakan atau ambigu. Gunakan ID unik.', { id: 'ID sudah digunakan atau ambigu.' });
  if (action !== 'create' && !matches.length) throw new RecordError(404, 'RECORD_NOT_FOUND', 'Data tidak ditemukan pada sumber. Muat data terbaru.');
  const rowIndex = action === 'create' ? Math.max(rows.length, source.cells[tab]?.length || 0) : matches[0];
  if (entity !== 'schools' && action !== 'delete') assertSchool(source, values.schoolId ?? text(rows[rowIndex]?.[columns.schoolId]));
  const changes = action === 'delete' ? Object.fromEntries(Object.keys(columns).map(field => [field, ''])) : values;
  const requests = Object.entries(changes).map(([field, value]) => editCell(source, tab, rowIndex, columns[field], value));
  if (entity === 'schools' && action === 'delete') requests.push(...dependentPlaceholders(source, targetId));
  return { requests: extendRows(properties, rowIndex, requests), mutation: { entity, action, id: targetId } };
}

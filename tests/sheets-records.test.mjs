import test from 'node:test';
import assert from 'node:assert/strict';
import { planRecordMutation } from '../server/services/google-sheets/records.mjs';
import { fixtureWorkbook } from './helpers/records-fixture.mjs';

function source() {
  const workbook = fixtureWorkbook();
  return { workbook, cells: {}, metadata: Object.keys(workbook).map((title, sheetId) => ({ properties: { title, sheetId, sheetType: 'GRID', gridProperties: { rowCount: 1000, columnCount: 30 } } })) };
}
const plan = (data, entity, action, values = {}, id) => planRecordMutation(data, { entity, action, values, id });
const rejects = (operation, code) => assert.throws(operation, error => error.code === code);

test('all school references are exact unique existing schools, including preserved references on partial updates', () => {
  for (const entity of ['pics', 'visits', 'tiers']) {
    const data = source(), values = { id: 'X', schoolId: 'MISSING', name: 'Fiktif', date: '2026-11-21', year: 2026, tier: 'Tier 2' };
    rejects(() => plan(data, entity, 'create', values), 'INVALID_REFERENCE');
  }
  const data = source();
  data.workbook['Data Pic Sekolah'].push(['P1', 'MISSING', 'Guru Fiktif']);
  rejects(() => plan(data, 'pics', 'update', { id: 'P1', name: 'Baru' }, 'P1'), 'INVALID_REFERENCE');
  data.workbook['Data Sekolah'].push([...data.workbook['Data Sekolah'][1]]);
  rejects(() => plan(data, 'visits', 'create', { id: 'V1', schoolId: 'S1', date: '2026-11-21' }), 'INVALID_REFERENCE');
});

test('school deletion blocks meaningful PIC, visit and tier dependencies, including blank-result formulas and unknown tier columns', () => {
  for (const tab of ['Data Pic Sekolah', 'Riwayat Kunjungan', 'Data Tier Sekolah']) {
    const data = source();
    data.workbook[tab].push(tab === 'Data Tier Sekolah' ? ['S1', '', '', 'keep note'] : tab === 'Data Pic Sekolah' ? ['', 'S1'] : ['', '', 'S1']);
    rejects(() => plan(data, 'schools', 'delete', {}, 'S1'), 'DEPENDENT_RECORDS');
  }
  const data = source(); data.workbook['Data Tier Sekolah'].push(['S1']);
  data.cells['Data Tier Sekolah'] = [[], [{ stringValue: 'S1' }, {}, {}, { formulaValue: '=IF(TRUE,"",1)' }]];
  rejects(() => plan(data, 'schools', 'delete', {}, 'S1'), 'DEPENDENT_RECORDS');
});

test('school deletion may clear truly ID-only tier placeholders in the same atomic batch, never unknown school cells', () => {
  const data = source(); data.workbook['Data Tier Sekolah'].push(['S1', '', '']);
  const result = plan(data, 'schools', 'delete', {}, 'S1');
  assert.ok(result.requests.some(item => item.updateCells.range.sheetId === 2 && item.updateCells.range.startRowIndex === 1 && item.updateCells.range.startColumnIndex === 0));
  assert.equal(result.requests.some(item => item.updateCells.range.sheetId === 0 && item.updateCells.range.startColumnIndex === 6), false);
});

test('target formulas cannot be overwritten or deleted while untouched formulas and unknown columns are preserved', () => {
  const data = source(); data.cells['Data Sekolah'] = [[], [{}, { formulaValue: '=CONCAT("Fiktif")' }]];
  rejects(() => plan(data, 'schools', 'update', { id: 'S1', name: 'Baru' }, 'S1'), 'FORMULA_PROTECTED');
  rejects(() => plan(data, 'schools', 'delete', {}, 'S1'), 'FORMULA_PROTECTED');
  const result = plan(data, 'schools', 'update', { id: 'S1', owner: 'Baru' }, 'S1');
  assert.equal(result.requests.some(item => item.updateCells.range.startColumnIndex === 1), false);
  data.workbook['Data Tier Sekolah'].push(['S1', '', '']);
  data.cells['Data Tier Sekolah'] = [[], [{}, {}, { formulaValue: '=IF(TRUE,"",1)' }]];
  rejects(() => plan(data, 'tiers', 'create', { schoolId: 'S1', year: 2026, tier: 'Tier 2' }), 'FORMULA_PROTECTED');
});

test('actual aliases and column order drive narrow ranges; append is beyond all occupied formula rows and extends full grid safely', () => {
  const data = source(); data.workbook['Data Pic Sekolah'][0] = ['Statusm Kontak', 'Nama PIC', 'No. WhatsApp', 'Jabatan', 'ID Sekolah', 'ID PIC', 'Unknown'];
  const result = plan(data, 'pics', 'create', { id: 'P1', schoolId: 'S1', name: 'Guru Fiktif', whatsapp: '=Fictional literal' });
  assert.equal(result.requests.find(item => item.updateCells.rows[0].values[0].userEnteredValue?.stringValue === 'P1').updateCells.range.startColumnIndex, 5);
  const data2 = source(); data2.metadata[0].properties.gridProperties.rowCount = 3;
  data2.cells['Data Sekolah'] = [[], [], [{ formulaValue: '=IF(TRUE,"",1)' }]];
  const appended = plan(data2, 'schools', 'create', { id: 'S2', name: 'Fiktif' });
  assert.deepEqual(appended.requests[0], { appendDimension: { sheetId: 0, dimension: 'ROWS', length: 1 } });
  assert.equal(appended.requests[1].updateCells.range.startRowIndex, 3);
});

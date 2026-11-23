import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkbook, WORKBOOK_SCHEMAS } from '../shared/data.mjs';

test('cleared business fields with retained unknown columns are not ghost records after deletion', () => {
  const workbook = Object.fromEntries(Object.entries(WORKBOOK_SCHEMAS).map(([tab, schema]) => {
    const headers = Object.values(schema).map(aliases => aliases[0]);
    if (tab === 'Data Tier Sekolah') headers.push('Tier 2026');
    headers.push('Catatan tambahan');
    return [tab, [headers, [...Array(headers.length - 1).fill(''), 'Catatan fiktif harus dipertahankan']]];
  }));
  const data = normalizeWorkbook(workbook);
  assert.equal(data.hasFatalIssues, false);
  assert.deepEqual(data.issues, []);
  for (const entity of ['schools', 'pics', 'tiers', 'visits']) assert.equal(data[entity].length, 0);
  for (const rows of Object.values(workbook)) assert.equal(rows[1].at(-1), 'Catatan fiktif harus dipertahankan');
});

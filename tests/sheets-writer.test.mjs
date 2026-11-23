import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
const json = value => ({ data: Readable.from([JSON.stringify(value)]) });

test('metadata precedes formula grid and fresh raw workbook; formulas returning blank stay visible', async () => {
  const { createGoogleSheetsWriter } = await import('../server/services/google-sheets/writer.mjs');
  const calls = [], tabs = ['Data Sekolah', 'Data Pic Sekolah', 'Data Tier Sekolah', 'Riwayat Kunjungan'];
  const writer = createGoogleSheetsWriter(config, { auth: { getClient: async () => ({ request: async options => {
    calls.push(options); const url = new URL(options.url);
    if (url.pathname.endsWith('values:batchGet')) return json({ valueRanges: tabs.map(() => ({ values: [['Header']] })) });
    return json({ sheets: tabs.map((title, sheetId) => ({ properties: { title, sheetId, gridProperties: { rowCount: 100, columnCount: 20 } }, ...(calls.length === 2 ? { data: [{ startRow: 1, startColumn: 3, rowData: [{ values: [{ userEnteredValue: { formulaValue: '=IF(TRUE,"",1)' } }] }] }] } : {}) })) });
  } }) } });
  assert.equal(typeof writer.inspect, 'function');
  const result = await writer.inspect();
  assert.equal(calls.length, 3);
  assert.match(new URL(calls[0].url).searchParams.get('fields'), /properties/);
  assert.match(new URL(calls[1].url).searchParams.get('fields'), /userEnteredValue/);
  assert.equal(new URL(calls[2].url).searchParams.get('valueRenderOption'), 'UNFORMATTED_VALUE');
  assert.equal(result.cells['Data Sekolah'][1][3].formulaValue, '=IF(TRUE,"",1)');
  assert.deepEqual(result.workbook['Data Sekolah'], [['Header']]);
});

test('permission denial is definitive; server/network/timeout mutation outcomes are uncertain without retry or secret leakage', async () => {
  const { createGoogleSheetsWriter } = await import('../server/services/google-sheets/writer.mjs');
  for (const status of [400, 401, 403, 404, 429, 503, 0]) {
    let attempts = 0;
    const writer = createGoogleSheetsWriter(config, { auth: { getClient: async () => ({ request: async () => { attempts++; throw Object.assign(new Error('Bearer fixture-secret +62800000000'), { response: { status } }); } }) } });
    await assert.rejects(writer.batchUpdate([{}]), error => error.code === (status && status < 500 ? 'WRITE_REJECTED' : 'WRITE_UNCERTAIN') && !/fixture-secret|628000/.test(error.message));
    assert.equal(attempts, 1);
  }
  const hung = createGoogleSheetsWriter(config, { timeoutMs: 10, auth: { getClient: async () => ({ request: () => new Promise(() => {}) }) } });
  await assert.rejects(hung.batchUpdate([{}]), error => error.code === 'WRITE_UNCERTAIN');
});

const config = { spreadsheetId: 'fixture-workbook-12345', serviceAccountFile: 'never-read-fixture.json' };

test('real Google writer uses fixed origin, bounded no-retry single batch and literal request payload', async () => {
  const { createGoogleSheetsWriter, SHEETS_WRITE_SCOPE } = await import('../server/services/google-sheets/writer.mjs');
  const calls = [];
  const writer = createGoogleSheetsWriter(config, { auth: { getClient: async () => ({ request: async options => { calls.push(options); return json({}); } }) } });
  const requests = [{ updateCells: { range: { sheetId: 0, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 1, endColumnIndex: 2 }, rows: [{ values: [{ userEnteredValue: { stringValue: '=IMPORTXML("fictional")' } }] }], fields: 'userEnteredValue' } }];
  await writer.batchUpdate(requests);
  assert.equal(SHEETS_WRITE_SCOPE, 'https://www.googleapis.com/auth/spreadsheets');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://sheets.googleapis.com/v4/spreadsheets/fixture-workbook-12345:batchUpdate');
  assert.equal(calls[0].retry, false);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].maxRedirects, 0);
  assert.ok(calls[0].timeout > 0 && calls[0].timeout <= 15000);
  assert.deepEqual(calls[0].data, { requests, includeSpreadsheetInResponse: false });
});

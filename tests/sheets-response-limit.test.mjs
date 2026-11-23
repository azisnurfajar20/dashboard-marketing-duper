import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { createGoogleSheetsWriter } from '../server/services/google-sheets/writer.mjs';
import { createGoogleSheetsLoader } from '../server/services/google-sheets/loader.mjs';
import { fixtureWorkbook } from './helpers/records-fixture.mjs';
import { readGoogleJson } from '../server/services/google-sheets/response.mjs';
const { Gaxios } = createRequire(import.meta.url)('gaxios');
const config = { spreadsheetId: 'fixture-stream-bounds-2026' };
const limit = 32 * 1024 * 1024;
const book = fixtureWorkbook(), tabs = Object.keys(book);
for (let i = 0; i < 800; i++) book['Data Sekolah'].push([`BOUND-${i}`, 'Fictional', '', '', '', '', 'x'.repeat(45000)]);
const payload = JSON.stringify({ valueRanges: tabs.map(tab => ({ values: book[tab] })) });
const payloadBytes = Buffer.from(payload);
assert.ok(payloadBytes.length > limit);
const metadata = JSON.stringify({ sheets: tabs.map((title, sheetId) => ({ properties: { title, sheetId, gridProperties: { rowCount: 1000, columnCount: 30 } } })) });

for (const kind of ['writer', 'loader']) for (const encoding of ['headerless', 'gzip-length']) for (const status of [200, 503]) test(`B2 ${kind} bounds decoded bytes before parse with real Gaxios ${encoding} HTTP ${status}`, async t => {
  let canceled = false, consumed = 0, bigParsed = false;
  const parse = JSON.parse;
  JSON.parse = function (text, ...rest) { if (typeof text === 'string' && Buffer.byteLength(text) > limit) bigParsed = true; return parse(text, ...rest); };
  t.after(() => { JSON.parse = parse; });
  let server, localOrigin;
  const nativeFetch = globalThis.fetch;
  if (encoding === 'gzip-length') {
    const compressed = gzipSync(payloadBytes);
    assert.ok(compressed.length < limit);
    server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': compressed.length }); res.end(compressed); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    localOrigin = `http://127.0.0.1:${server.address().port}`;
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  }
  const transport = new Gaxios({ fetchImplementation: async (url, options) => {
    assert.equal(new URL(url).origin, 'https://sheets.googleapis.com');
    if (!new URL(url).pathname.endsWith('values:batchGet')) return new Response(metadata, { headers: { 'content-type': 'application/json' } });
    let reader;
    if (encoding === 'gzip-length') {
      const response = await nativeFetch(localOrigin, { signal: options.signal });
      assert.equal(response.headers.get('content-encoding'), 'gzip');
      reader = response.body.getReader();
      return new Response(new ReadableStream({
        async pull(controller) { const result = await reader.read(); if (result.done) controller.close(); else { consumed += result.value.byteLength; controller.enqueue(result.value); } },
        cancel() { canceled = true; return reader.cancel(); },
      }, { highWaterMark: 0 }), { status, headers: response.headers });
    }
    let offset = 0;
    return new Response(new ReadableStream({
      pull(controller) { if (offset === payloadBytes.length) return controller.close(); const chunk = payloadBytes.subarray(offset, Math.min(offset + 65536, payloadBytes.length)); offset += chunk.length; consumed += chunk.length; controller.enqueue(chunk); },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 }), { status, headers: { 'content-type': 'application/json' } });
  } });
  const auth = { getClient: async () => ({ request: options => transport.request(options) }) };
  const operation = kind === 'writer' ? () => createGoogleSheetsWriter(config, { auth }).inspect() : createGoogleSheetsLoader(config, { auth, maxAttempts: 1 });
  await assert.rejects(operation(), error => kind === 'writer' ? error.code === 'SOURCE_UNAVAILABLE' : /Google Sheets/.test(error.message));
  assert.equal(bigParsed, false, 'oversize JSON must never reach JSON.parse');
  assert.equal(canceled, true, 'cancel the decoded response reader at the first oversize chunk');
  assert.ok((status === 200 ? consumed > limit : consumed <= limit) && consumed < payloadBytes.length, `stop reading at the cap (or discard error body), got ${consumed}`);
  t.diagnostic(JSON.stringify({ kind, encoding, status, decodedBytesConsumed: consumed, decodedLimit: limit, totalDecodedBytes: payloadBytes.length, canceled, bigParsed }));
});

test('B2 a single oversized Node-readable UTF-8 chunk is destroyed before parse', async () => {
  const bytes = Buffer.from('é'.repeat(limit / 2 + 1));
  assert.ok(bytes.length > limit);
  const body = Readable.from([bytes]);
  await assert.rejects(readGoogleJson(body), /GOOGLE_RESPONSE_TOO_LARGE/);
  assert.equal(body.destroyed, true);
});

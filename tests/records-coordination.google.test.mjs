import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { createFakeSheets } from './helpers/fake-sheets.mjs';
import { fixtureWorkbook } from './helpers/records-fixture.mjs';
import { createGoogleSheetsWriter } from '../server/services/google-sheets/writer.mjs';
import { createGoogleSheetsCoordination, CONTROL_ID, CONTROL_KEY, RECEIPT_SHEET_ID, RECEIPT_TITLE, RECEIPT_HEADERS } from '../server/services/google-sheets/coordination.mjs';

const config = { spreadsheetId: 'fixture-records-workbook-2026' };
function setup() {
  const f = createFakeSheets(fixtureWorkbook());
  const writer = createGoogleSheetsWriter(config, { auth: f.sheetsAuth });
  const coord = createGoogleSheetsCoordination(config, { writer, auth: f.sheetsAuth });
  const identity = () => ({ mutationId: randomUUID(), token: randomUUID(), payload: 'b'.repeat(64), actor: 'a'.repeat(64) });
  return { ...f, writer, coord, identity };
}
const outcome = { state: 'committed', result: { mutation: { entity: 'schools', action: 'update', id: 'S1' } } };
const business = name => [{ updateCells: { range: { sheetId: 0, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 1, endColumnIndex: 2 }, rows: [{ values: [{ userEnteredValue: { stringValue: name } }] }], fields: 'userEnteredValue' } }];

test('Google read-only locationType is accepted on spreadsheet control metadata', async () => {
  const f = setup();
  f.controls.setMetadata([{ metadataId: CONTROL_ID, metadataKey: CONTROL_KEY,
    metadataValue: JSON.stringify({ v: 1, g: '2', s: 'idle' }), visibility: 'DOCUMENT',
    location: { locationType: 'SPREADSHEET', spreadsheet: true } }]);
  assert.deepEqual(await f.coord.freshness(), { generation: '2', blocked: false });
  const lease = await f.coord.begin(f.identity());
  assert.equal(lease.state, 'acquired');
  await f.coord.finish(lease, outcome, business('Valid provider location'));
  assert.deepEqual(await f.coord.freshness(), { generation: '4', blocked: false });
});

test('conflicting locationType and extra location union fields still fail closed without writes', async () => {
  for (const location of [{ locationType: 'SHEET', spreadsheet: true }, { locationType: 'SPREADSHEET', spreadsheet: true, sheetId: 0 }, { locationType: 'SPREADSHEET', spreadsheet: true, unexpected: true }]) {
    const f = setup();
    f.controls.setMetadata([{ metadataId: CONTROL_ID, metadataKey: CONTROL_KEY,
      metadataValue: JSON.stringify({ v: 1, g: '2', s: 'idle' }), visibility: 'DOCUMENT', location }]);
    await assert.rejects(f.coord.freshness(), error => error.code === 'COORDINATION_UNAVAILABLE');
    assert.equal(f.controls.calls.filter(call => call.method === 'POST').length, 0);
  }
});

test('ownership acquisition rechecks durable receipts: an empty prelookup cannot cause a second dispatch', async () => {
  const f = setup(), id = f.identity();
  await f.coord.finish(await f.coord.begin(id),outcome,business('Exactly once'));
  let stale = true;
  const auth = { getClient: async () => { const client = await f.sheetsAuth.getClient(); return { request: async settings => {
    if (stale && new URL(settings.url).pathname.endsWith('/values:batchGet')) {
      stale = false;
      return { data: Readable.from([JSON.stringify({valueRanges:[{values:[RECEIPT_HEADERS]}]})]) };
    }
    return client.request(settings);
  } }; } };
  const coord = createGoogleSheetsCoordination(config,{writer:f.writer,auth});
  const replay = await coord.begin({...id,token:randomUUID()});
  assert.deepEqual(replay,outcome,'a receipt that appears after prelookup must be replayed under ownership');
  assert.equal(f.controls.batchCount,1);
  assert.equal(f.controls.technicalSheets[0].rows.length,2,'release must not append another receipt');
  assert.deepEqual(await coord.freshness(),{generation:'4',blocked:false});
});

test('Google control serializes owners, permanently fences unknown attempts, and durably replays payload/actor identity', async () => {
  const f = setup(), id = f.identity();
  assert.deepEqual(await f.coord.freshness(), { generation: '0', blocked: false });
  const lease = await f.coord.begin(id);
  assert.equal(lease.state,'acquired');
  await assert.rejects(f.coord.begin({...id, token:randomUUID()}), e => e.code === 'WRITE_UNCERTAIN');
  await assert.rejects(f.coord.begin({...id,payload:'c'.repeat(64)}), e => e.code === 'MUTATION_REUSED');
  await assert.rejects(f.coord.begin(f.identity()), e => e.code === 'SOURCE_BUSY');
  assert.deepEqual(await f.coord.freshness(), { generation:'1',blocked:true });
  await f.coord.finish(lease,outcome,business('One committed change'));
  assert.deepEqual(await f.coord.freshness(), { generation:'2',blocked:false });
  assert.deepEqual(await f.coord.begin(id),outcome);
  await assert.rejects(f.coord.begin({...id,actor:'c'.repeat(64)}), e => e.code === 'MUTATION_REUSED');
  assert.equal((await f.coord.begin(f.identity())).state,'acquired');
});

test('duplicate final dispatch and stale owners cannot change cells, release a newer owner, or append a duplicate receipt', async () => {
  const f = setup(), first = await f.coord.begin(f.identity());
  await f.coord.finish(first,outcome,business('First'));
  const final = f.controls.calls.filter(x => x.method === 'POST').at(-1).data.requests;
  const before = f.getWorkbook(), log = f.controls.technicalSheets;
  await assert.rejects(f.writer.batchUpdate(final), e => e.code === 'WRITE_REJECTED');
  assert.deepEqual(f.getWorkbook(),before); assert.deepEqual(f.controls.technicalSheets,log);
  const second = await f.coord.begin(f.identity()), locked = f.controls.developerMetadata;
  await assert.rejects(f.coord.finish(first,outcome,business('Stale corruption')), e => e.code === 'WRITE_REJECTED');
  assert.deepEqual(f.controls.developerMetadata,locked); assert.deepEqual(f.getWorkbook(),before);
  await f.coord.finish(second,outcome,business('Second'));
  assert.equal(f.controls.technicalSheets[0].rows.length,3);
  assert.equal(f.controls.developerMetadata.length,1);
  assert.deepEqual(await f.coord.freshness(), {generation:'4',blocked:false});
});

test('exact metadata replacement intersects id AND key AND value and rolls back every preceding subrequest on duplicate ID', async () => {
  const f = setup(), lease = await f.coord.begin(f.identity());
  const original = f.controls.developerMetadata;
  const good = { metadataId:CONTROL_ID,metadataKey:CONTROL_KEY,metadataValue:lease.value };
  for (const field of ['metadataId','metadataKey','metadataValue']) {
    const lookup = {...good,[field]: field === 'metadataId' ? CONTROL_ID-1 : 'wrong'};
    await assert.rejects(f.writer.batchUpdate([...business('Must roll back'),{deleteDeveloperMetadata:{dataFilter:{developerMetadataLookup:lookup}}},{createDeveloperMetadata:{developerMetadata:original[0]}}]), e => e.code === 'WRITE_REJECTED');
    assert.deepEqual(f.controls.developerMetadata,original);
    assert.equal(f.getWorkbook()['Data Sekolah'][1][1],'Sekolah Fiktif Satu');
  }
});

test('concurrent initial acquisitions have exactly one owner, including the same UUID', async () => {
  for (const same of [true,false]) {
    const f = setup(), identity = f.identity();
    const results = await Promise.allSettled([f.coord.begin(identity),f.coord.begin(same ? {...identity,token:randomUUID()} : f.identity())]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
    assert.equal(f.controls.developerMetadata.length,1);
    assert.deepEqual(await f.coord.freshness(),{generation:'1',blocked:true});
  }
});

test('reserved metadata/log collisions and unowned headers fail closed without overwriting them', async () => {
  const entry = {metadataId:CONTROL_ID,metadataKey:CONTROL_KEY,metadataValue:JSON.stringify({v:1,g:'0',s:'idle'}),visibility:'DOCUMENT',location:{spreadsheet:true}};
  const sheet = {properties:{sheetId:RECEIPT_SHEET_ID,title:RECEIPT_TITLE,hidden:true,sheetType:'GRID',gridProperties:{rowCount:1000,columnCount:4}},rows:[RECEIPT_HEADERS]};
  const scenarios = [
    f => f.controls.setMetadata([{...entry,metadataKey:'user-data'}]),
    f => f.controls.setMetadata([{...entry,metadataId:17}]),
    f => f.controls.setMetadata([{...entry,metadataValue:'not-json'}]),
    f => f.controls.setMetadata([{...entry,visibility:'PROJECT'}]),
    f => f.controls.setTechnicalSheets([{...sheet,properties:{...sheet.properties,title:'User data'}}]),
    f => f.controls.setTechnicalSheets([{...sheet,properties:{...sheet.properties,sheetId:17}}]),
    f => f.controls.setTechnicalSheets([{...sheet,properties:{...sheet.properties,hidden:false}}]),
    f => f.controls.setTechnicalSheets([{...sheet,rows:[['unowned user data']]}]),
  ];
  for (const change of scenarios) {
    const f = setup(); change(f);
    const before = [f.controls.developerMetadata,f.controls.technicalSheets,f.getWorkbook()];
    await assert.rejects(f.coord.begin(f.identity()), e => e.code === 'COORDINATION_UNAVAILABLE');
    assert.deepEqual([f.controls.developerMetadata,f.controls.technicalSheets,f.getWorkbook()],before);
    assert.equal(f.controls.calls.filter(x => x.method === 'POST').length,0);
  }
});

test('rejected attempts are atomically logged, release and advance generation, and replay rejection without another write', async () => {
  const f = setup(), id = f.identity(), lease = await f.coord.begin(id);
  const rejected = {state:'rejected',result:{status:409,code:'SOURCE_CHANGED',message:'Fictional changed source'}};
  await f.coord.finish(lease,rejected);
  const calls = f.controls.calls.filter(x=>x.method === 'POST').length;
  assert.deepEqual(await f.coord.begin(id),rejected);
  assert.equal(f.controls.calls.filter(x=>x.method === 'POST').length,calls);
  assert.deepEqual(await f.coord.freshness(),{generation:'2',blocked:false});
  assert.equal(f.controls.batchCount,0);
});

test('many durable receipts consume one bounded metadata allocation, and old receipts remain replayable', async () => {
  const f = setup(), ids = [];
  for (let n=0;n<75;n++) { const id=f.identity(); ids.push(id); await f.coord.finish(await f.coord.begin(id),outcome); }
  assert.equal(f.controls.developerMetadata.length,1);
  assert.ok(f.controls.developerMetadata[0].metadataValue.length < 1000);
  assert.equal(f.controls.technicalSheets.length,1);
  assert.equal(f.controls.technicalSheets[0].rows.length,76);
  assert.deepEqual(await f.coord.begin(ids[0]),outcome);
  assert.deepEqual(await f.coord.freshness(),{generation:'150',blocked:false});
});

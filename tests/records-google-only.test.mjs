import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../server/app.mjs';
import { createRecordsFixture, FIXTURE_PASSWORD } from './helpers/records-fixture.mjs';

async function setup(t, amend = x => x) {
  const f = await createRecordsFixture();
  const app = await createApp(amend(f.appOptions));
  t.after(async () => { await app.locals.close(); await f.close(); });
  const call = (method, url, body) => { let req = request(app)[method](url).set('Host','127.0.0.1:3120').set('Origin','http://127.0.0.1:3120'); if (cookie) req = req.set('Cookie',cookie); return body === undefined ? req : req.send(body); };
  let cookie;
  const login = await call('post','/api/auth/login',{ email:'admin@example.invalid', password:FIXTURE_PASSWORD }).expect(200);
  cookie = login.headers['set-cookie'][0].split(';')[0];
  const body = () => ({ mutationId:randomUUID(), expectedRevision:createHash('sha256').update(JSON.stringify(f.getWorkbook())).digest('hex'), values:{id:'GOOGLE-S2',name:'Fictional Google only'} });
  return { ...f, app, call, body };
}

test('clean Google workbook reads without CRUD SQL, metadata or technical sheets, and reads never write', async t => {
  const f = await setup(t);
  const data = await f.call('get','/api/data').expect(200);
  assert.equal(data.body.data.schools[0].id,'S1');
  assert.equal(data.body.status.connection,'connected');
  await f.call('post','/api/sync',{}).expect(200);
  assert.deepEqual(f.controls.forbiddenSupabaseCalls,[]);
  assert.equal(f.controls.calls.filter(x => x.method === 'POST').length,0);
  assert.deepEqual(f.controls.developerMetadata,[]);
  assert.deepEqual(f.controls.technicalSheets,[]);
  assert.equal((await f.controls.query("select count(*)::int n from pg_tables where tablename like 'marketing_record_%'")).rows[0].n,0);
});

test('CRUD has one constant-size control and one hidden durable receipt tab, replay writes nothing and UUID reuse conflicts', async t => {
  const f = await setup(t), body = f.body();
  const result = await f.call('post','/api/records/schools/create',body).expect(200);
  assert.equal(result.body.ok,true);
  assert.equal(f.controls.batchCount,1);
  assert.equal(f.controls.developerMetadata.length,1);
  const state = JSON.parse(f.controls.developerMetadata[0].metadataValue);
  assert.equal(state.s,'idle'); assert.equal(state.g,'2');
  assert.ok(f.controls.developerMetadata[0].metadataValue.length < 1000);
  const log = f.controls.technicalSheets;
  assert.equal(log.length,1); assert.equal(log[0].properties.hidden,true); assert.equal(log[0].rows.length,2);
  assert.ok(!JSON.stringify(log).includes('Fictional Google only'),'receipt is not a marketing mirror');
  const before = f.controls.calls.filter(x => x.method === 'POST').length;
  await f.call('post','/api/records/schools/create',body).expect(200);
  assert.equal(f.controls.calls.filter(x => x.method === 'POST').length,before);
  assert.equal((await f.call('post','/api/records/schools/create',{...body,values:{...body.values,name:'Different'}}).expect(409)).body.code,'MUTATION_REUSED');
  assert.deepEqual(f.controls.forbiddenSupabaseCalls,[]);
});

test('lost final response is resolved from the atomic receipt, without another business dispatch', async t => {
  const f = await setup(t), body = f.body();
  f.controls.failNextWrite({afterCommit:true});
  const first = await f.call('post','/api/records/schools/create',body);
  assert.ok([200,503].includes(first.status));
  await f.call('post','/api/records/schools/create',body).expect(200);
  assert.equal(f.controls.batchCount,1);
  assert.equal(f.getWorkbook()['Data Sekolah'].filter(row => row[0] === body.values.id).length,1);
  assert.equal(f.controls.technicalSheets[0].rows.length,2);
});

test('freshness requires explicit matching spreadsheet identity rather than accepting an empty JSON response', async t => {
  const f = await setup(t, options => ({...options,sheetsAuth:{getClient:async()=>({request:async settings=>{
    const url = new URL(settings.url);
    if (settings.method === 'GET' && url.searchParams.get('fields')?.includes('developerMetadata')) return {data:(await import('node:stream')).Readable.from(['{}'])};
    return (await options.sheetsAuth.getClient()).request(settings);
  }})}}));
  const next = await f.call('get','/api/data').expect(503);
  assert.equal(next.body.data,null);
});

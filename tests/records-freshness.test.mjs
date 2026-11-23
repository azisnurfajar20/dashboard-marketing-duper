import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config/env.mjs';
import { createRecordsFixture, FIXTURE_PASSWORD } from './helpers/records-fixture.mjs';

const origin = 'http://127.0.0.1:3120';
const revision = fixture => createHash('sha256').update(JSON.stringify(fixture.getWorkbook())).digest('hex');
const call = (app, method, route, cookie, body) => {
  let req = request(app)[method](route).set('Host', '127.0.0.1:3120').set('Origin', origin);
  if (cookie) req = req.set('Cookie', cookie);
  return body === undefined ? req : req.send(body);
};
async function setup(t) {
  const fixture = await createRecordsFixture({ origin });
  const config = { ...readConfig(fixture.appOptions.env), isVercel: true };
  const apps = [];
  t.after(async () => { for (const app of apps) await app.locals.close(); await fixture.close(); });
  const makeApp = async (extra = {}) => {
    const app = await createApp({ ...fixture.appOptions, config, cacheDir: path.join(config.cacheDir, `app-${apps.length}`), ...extra });
    apps.push(app); return app;
  };
  const a = await makeApp(), b = await makeApp();
  const login = await call(a, 'post', '/api/auth/login', null, { email: 'admin@example.invalid', password: FIXTURE_PASSWORD }).expect(200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const mutate = () => call(a, 'post', '/api/records/schools/create', cookie, { mutationId: randomUUID(), expectedRevision: revision(fixture), values: { id: 'FRESH-S2', name: 'Fictional new shared school' } });
  return { ...fixture, a, b, cookie, makeApp, mutate };
}

test('B1 warm independent instance cannot serve a pre-commit revision as connected', async t => {
  const f = await setup(t);
  const before = await call(f.b, 'get', '/api/data', f.cookie).expect(200);
  await call(f.a, 'get', '/api/data', f.cookie).expect(200);
  const committed = await f.mutate().expect(200);
  assert.equal(committed.body.ok, true);
  const next = await call(f.b, 'get', '/api/data', f.cookie).expect(200);
  assert.equal(next.body.status.connection, 'connected');
  assert.notEqual(next.body.status.revision, before.body.status.revision);
  assert.equal(next.body.status.revision, committed.body.status.revision);
  assert.ok(next.body.data.schools.some(row => row.id === 'FRESH-S2'));
});

test('B1 an unknown uncommitted Google dispatch durably fences warm and cold instances', async t => {
  const f = await setup(t);
  await call(f.b, 'get', '/api/data', f.cookie).expect(200);
  f.controls.failNextWrite();
  const unknown = await f.mutate().expect(503);
  assert.equal(unknown.body.code, 'WRITE_UNCERTAIN');
  assert.equal(JSON.parse(f.controls.developerMetadata[0].metadataValue).s, 'locked');
  assert.equal(f.controls.technicalSheets.length, 0, 'the unknown batch did not publish a receipt');
  for (const app of [f.b, await f.makeApp()]) {
    const next = await call(app, 'get', '/api/data', f.cookie).expect(503);
    assert.equal(next.body.data, null);
    assert.equal(next.body.status.revision, null);
    assert.equal(next.body.status.connection, 'error');
  }
  assert.equal(f.controls.batchCount, 1);
});

test('B1 a cross-instance in-flight prewrite read cannot publish or persist its obsolete revision', async t => {
  const f = await setup(t);
  let release, entered;
  const gate = new Promise(resolve => { entered = resolve; });
  const c = await f.makeApp({ workbookLoader: async () => { const before = f.getWorkbook(); entered(); await new Promise(resolve => { release = resolve; }); return before; } });
  const old = c.locals.sync.sync();
  await gate;
  const committed = await f.mutate().expect(200);
  release();
  const result = await old;
  assert.equal(result.data, null);
  assert.notEqual(c.locals.sync.snapshot().status.connection, 'connected');
  const next = await call(f.b, 'get', '/api/data', f.cookie).expect(200);
  assert.equal(next.body.status.revision, committed.body.status.revision);
});

test('B1 shared freshness failure fails closed even with a warm valid snapshot', async t => {
  const f = await setup(t);
  let fail = false;
  const c = await f.makeApp({ sheetsAuth: { getClient: async () => { const client = await f.appOptions.sheetsAuth.getClient(); return { request: settings => {
    if (fail && new URL(settings.url).searchParams.get('fields')?.includes('developerMetadata')) throw new Error('Fixture freshness unavailable');
    return client.request(settings);
  } }; } } });
  await call(c, 'get', '/api/data', f.cookie).expect(200);
  fail = true;
  const next = await call(c, 'get', '/api/data', f.cookie).expect(503);
  assert.equal(next.body.data, null);
  assert.equal(next.body.status.revision, null);
});

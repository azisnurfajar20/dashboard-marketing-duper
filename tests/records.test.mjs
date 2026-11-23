import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../server/app.mjs';
import { createRecordsFixture, FIXTURE_PASSWORD } from './helpers/records-fixture.mjs';

for (const role of ['admin', 'coordinator', 'marketing']) test(`${role} may create, partially update and delete ordinary entities without touching unknown cells`, async t => {
  const fixture = await setup(t), cookie = await fixture.login(role);
  const data = {
    schools: { id: 'S2', name: 'Sekolah Fiktif Dua', owner: 'Pemilik Fiktif' },
    pics: { id: 'P2', schoolId: 'S2', name: 'Guru Fiktif', whatsapp: '+0000000000' },
    visits: { id: 'V2', schoolId: 'S2', date: '2026-11-21', marketer: 'Pelaksana Fiktif', activities: ['Kegiatan Fiktif', 'Kegiatan Fiktif'] },
  };
  for (const entity of ['schools', 'pics', 'visits']) await fixture.mutate(cookie, entity, 'create', { values: data[entity] }).expect(200);
  const updated = { schools: { name: 'Sekolah Diperbarui' }, pics: { position: 'Jabatan Diperbarui' }, visits: { result: '=Literal, bukan formula' } };
  for (const entity of ['schools', 'pics', 'visits']) await fixture.mutate(cookie, entity, 'update', { id: data[entity].id, values: updated[entity] }).expect(200);
  const current = (await fixture.call('get', '/api/data', cookie)).body.data;
  assert.equal(current.schools.find(row => row.id === 'S2').owner, 'Pemilik Fiktif');
  assert.equal(current.pics.find(row => row.id === 'P2').schoolId, 'S2');
  assert.equal(current.visits.find(row => row.id === 'V2').date, '2026-11-21');
  assert.deepEqual(current.visits.find(row => row.id === 'V2').activities, ['Kegiatan Fiktif']);
  for (const entity of ['pics', 'visits', 'schools']) await fixture.mutate(cookie, entity, 'delete', { id: data[entity].id }).expect(200);
  assert.equal(fixture.getWorkbook()['Data Sekolah'][1][6], 'preserve unknown');
  const final = (await fixture.call('get', '/api/data', cookie)).body.data;
  assert.equal(final.schools.some(row => row.id === 'S2'), false);
  assert.equal(final.pics.length, 0); assert.equal(final.visits.length, 0);
});

for (const role of ['admin', 'coordinator', 'marketing']) test(`${role} tier CRUD changes only one assessment and rejects unsupported new years without writes`, async t => {
  const fixture = await setup(t), cookie = await fixture.login(role), id = JSON.stringify(['S1', 2026]);
  fixture.controls.changeWorkbook(book => book['Data Tier Sekolah'].push(['S1', 'Tier 1', '', 'unknown note']));
  const created = await fixture.mutate(cookie, 'tiers', 'create', { values: { schoolId: 'S1', year: 2026, tier: 'Tier 2' } }).expect(200);
  assert.equal(created.body.mutation.id, id);
  await fixture.mutate(cookie, 'tiers', 'update', { id, values: { tier: 'Tier 3' } }).expect(200);
  await fixture.mutate(cookie, 'tiers', 'delete', { id }).expect(200);
  assert.deepEqual(fixture.getWorkbook()['Data Tier Sekolah'][1], ['S1', 'Tier 1', '', 'unknown note']);
  const before = fixture.controls.batchCount;
  const unsupported = await fixture.mutate(cookie, 'tiers', 'create', { values: { schoolId: 'S1', year: 2030, tier: 'Tier 1' } }).expect(400);
  assert.equal(unsupported.body.code, 'UNSUPPORTED_YEAR');
  assert.equal(fixture.controls.batchCount, before);
});

test('tier create appends new school row; deleting a sole assessment clears empty placeholder but preserves unknown cells', async t => {
  const fixture = await setup(t), cookie = await fixture.login(), id = JSON.stringify(['S1', 2026]);
  await fixture.mutate(cookie, 'tiers', 'create', { values: { schoolId: 'S1', year: 2026, tier: 'Tier 2' } }).expect(200);
  await fixture.mutate(cookie, 'tiers', 'delete', { id }).expect(200);
  assert.equal(fixture.getWorkbook()['Data Tier Sekolah'][1].some(Boolean), false);
  fixture.controls.changeWorkbook(book => book['Data Tier Sekolah'][1] = ['S1', '', 'Tier 2', 'keep me']);
  await fixture.mutate(cookie, 'tiers', 'delete', { id }).expect(200);
  assert.deepEqual(fixture.getWorkbook()['Data Tier Sekolah'][1], ['S1', '', '', 'keep me']);
});

const origin = 'http://127.0.0.1:3120';
async function setup(t, amend = options => options) {
  const fixture = await createRecordsFixture({ origin });
  let app;
  try { app = await createApp(amend(fixture.appOptions)); } catch (error) { await fixture.close(); throw error; }
  t.after(async () => { await app.locals.close(); await fixture.close(); });
  const call = (method, route, cookie, body, requestOrigin = origin) => {
    let req = request(app)[method](route).set('Host', '127.0.0.1:3120').set('Origin', requestOrigin);
    if (cookie) req = req.set('Cookie', cookie);
    return body === undefined ? req : req.send(body);
  };
  const login = async (role = 'admin') => {
    const result = await call('post', '/api/auth/login', null, { email: `${role}@example.invalid`, password: FIXTURE_PASSWORD }).expect(200);
    return result.headers['set-cookie'][0].split(';')[0];
  };
  const revision = () => createHash('sha256').update(JSON.stringify(fixture.getWorkbook())).digest('hex');
  const mutate = (cookie, entity, action, body) => call('post', `/api/records/${entity}/${action}`, cookie, { expectedRevision: revision(), mutationId: randomUUID(), ...body });
  return { ...fixture, app, call, login, revision, mutate };
}

test('approved Sheets user creates a school via real Google writer/coordinator and receives forced fresh revision', async t => {
  const fixture = await setup(t);
  const cookie = await fixture.login();
  assert.equal((await fixture.call('get', '/api/auth/session', cookie)).body.canManageData, true);
  const before = (await fixture.call('get', '/api/data', cookie).expect(200)).body;
  assert.equal(before.status.revision, fixture.revision());
  const result = await fixture.mutate(cookie, 'schools', 'create', { values: { id: 'S2', name: '=Fictional literal name' } }).expect(200);
  assert.equal(result.body.ok, true);
  assert.deepEqual(result.body.mutation, { entity: 'schools', action: 'create', id: 'S2' });
  assert.equal(result.body.status.revision, fixture.revision());
  assert.notEqual(result.body.status.revision, before.status.revision);
  assert.equal(result.body.data.schools.find(row => row.id === 'S2').name, '=Fictional literal name');
  assert.equal(fixture.controls.batchCount, 1);
  const writes = fixture.controls.calls.filter(call => call.method === 'POST');
  assert.ok(writes.some(write => write.data.requests.some(item => item.updateCells?.rows[0].values[0].userEnteredValue?.stringValue === '=Fictional literal name')));
});

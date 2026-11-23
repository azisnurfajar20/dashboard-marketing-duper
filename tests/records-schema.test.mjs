import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordsService } from '../server/services/records.mjs';
let records = {};
try { records = await import('../shared/records.mjs'); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

test('mutation UUID and revision require literal strings before any coordination write', async () => {
  let calls = 0;
  const service = createRecordsService({coordination:{begin:async()=>{calls++;throw new Error('must not coordinate invalid input');}}});
  const body = {mutationId:'11111111-1111-4111-8111-111111111111',expectedRevision:'a'.repeat(64),values:{id:'S2',name:'Fixture'}};
  await assert.rejects(service.mutate({entity:'schools',action:'create',actor:'fixture-admin',body:{...body,mutationId:[body.mutationId]}}),e=>e.code === 'INVALID_MUTATION_ID');
  await assert.rejects(service.mutate({entity:'schools',action:'create',actor:'fixture-admin',body:{...body,expectedRevision:[body.expectedRevision]}}),e=>e.code === 'INVALID_REVISION');
  assert.equal(calls,0,'coercible arrays must not create malformed shared control state');
});

test('record identifiers preserve literal IDs and uniquely encode a school-year tier', () => {
  assert.equal(typeof records.getRecordId, 'function', 'record identifier feature must exist');
  assert.equal(records.getRecordId('schools', { id: 'SCH:0001/a' }), 'SCH:0001/a');
  const tierId = records.getRecordId('tiers', { schoolId: 'SCH::2027', year: 2026 });
  assert.equal(tierId, JSON.stringify(['SCH::2027', 2026]));
  assert.deepEqual(records.parseRecordId('tiers', tierId), { schoolId: 'SCH::2027', year: 2026 });
  assert.deepEqual(records.parseRecordId('pics', 'PIC-001'), { id: 'PIC-001' });
  for (const id of ['not-json', '["SCH", "2026"]', '["SCH",2026,1]', '["",2026]']) {
    assert.throws(() => records.parseRecordId('tiers', id), error => error.status === 400);
  }
  assert.throws(() => records.parseRecordId('schools', ' SCH-1'), error => error.status === 400);
  assert.throws(() => records.parseRecordId('unknown', 'x'), error => error.status === 400);
});

test('record definitions and validation expose a safe school create/update contract', () => {
  assert.equal(typeof records.validateRecordValues, 'function', 'record validation feature must exist');
  assert.deepEqual(Object.keys(records.RECORD_DEFINITIONS), records.RECORD_ENTITIES);
  for (const entity of records.RECORD_ENTITIES) {
    assert.ok(records.RECORD_DEFINITIONS[entity].tab);
    assert.ok(records.RECORD_DEFINITIONS[entity].fields.length);
  }
  const mutationId = '11111111-1111-4111-8111-111111111111';
  const value = records.validateRecordValues('schools', { name: '  Sekolah Contoh  ', region: 'Yogyakarta' }, { mutationId });
  assert.equal(value.name, 'Sekolah Contoh');
  assert.equal(value.id, `SCH-${mutationId}`);
  assert.throws(() => records.validateRecordValues('schools', { name: '' }, { mutationId }), e => e.status === 400 && Boolean(e.fields.name));
  assert.throws(() => records.validateRecordValues('schools', { name: 'Contoh', role: 'admin' }, { mutationId }), e => e.status === 400);
  assert.deepEqual(records.validateRecordValues('schools', { name: 'Nama Baru' }, { action: 'update', id: 'SCH-1' }), { id: 'SCH-1', name: 'Nama Baru' });
  assert.throws(() => records.validateRecordValues('schools', { id: 'SCH-2' }, { action: 'update', id: 'SCH-1' }), e => e.status === 400 && Boolean(e.fields.id));
  assert.throws(() => records.validateRecordValues('schools', { id: ' BAD ', name: 'Contoh' }, { mutationId }), e => e.status === 400);
});

test('tier validation preserves its school-year identity and rejects invented tiers', () => {
  const value = records.validateRecordValues('tiers', { schoolId: 'SCH-1', year: '2027', tier: 'Tier 1' });
  assert.deepEqual(value, { schoolId: 'SCH-1', year: 2027, tier: 'Tier 1' });
  const id = records.getRecordId('tiers', value);
  assert.deepEqual(records.validateRecordValues('tiers', { tier: 'Tier 2' }, { action: 'update', id }), { schoolId: 'SCH-1', year: 2027, tier: 'Tier 2' });
  for (const patch of [{ year: '2e3' }, { year: 2027.1 }, { tier: 'Tier 4' }, { schoolId: ' SCH-1 ' }]) {
    assert.throws(() => records.validateRecordValues('tiers', { schoolId: 'SCH-1', year: 2027, tier: 'Tier 1', ...patch }), e => e.status === 400);
  }
  assert.throws(() => records.validateRecordValues('tiers', { schoolId: 'SCH-2' }, { action: 'update', id }), e => e.status === 400);
});

test('visit validation checks real calendar dates and normalizes activities without evaluating text', () => {
  const mutationId = '22222222-2222-4222-8222-222222222222';
  const base = { schoolId: 'SCH-1', date: '2028-02-29', activities: ' Brosur, Presentasi;Brosur\nKunjungan ', result: '=1+1' };
  const value = records.validateRecordValues('visits', base, { mutationId });
  assert.equal(value.date, '2028-02-29');
  assert.equal(value.result, '=1+1');
  assert.deepEqual(value.activities, ['Brosur', 'Presentasi', 'Kunjungan']);
  for (const date of ['2027-02-29', '2026-04-31', '2026-13-01', '01/02/2026', '0000-01-01']) {
    assert.throws(() => records.validateRecordValues('visits', { ...base, date }, { mutationId }), e => e.status === 400 && Boolean(e.fields.date));
  }
  assert.throws(() => records.validateRecordValues('visits', { ...base, followUpDate: '2026-02-30' }, { mutationId }), e => e.status === 400);
  assert.throws(() => records.validateRecordValues('visits', { ...base, followUpStatus: 'Bebas' }, { mutationId }), e => e.status === 400);
  assert.throws(() => records.validateRecordValues('visits', { ...base, activities: [123] }, { mutationId }), e => e.status === 400);
  assert.deepEqual(records.validateRecordValues('visits', { activities: ['  Brosur ', 'Brosur', ''] }, { action: 'update', id: 'VIS-1' }), { id: 'VIS-1', activities: ['Brosur'] });
});

test('PIC validation preserves a leading-zero WhatsApp number and rejects unsafe object shapes', () => {
  const mutationId = '33333333-3333-4333-8333-333333333333';
  const value = records.validateRecordValues('pics', { schoolId: 'SCH-1', name: 'Nama Contoh', whatsapp: '08123450000' }, { mutationId });
  assert.equal(value.whatsapp, '08123450000');
  assert.equal(value.id, `PIC-${mutationId}`);
  for (const input of [[], null, JSON.parse('{"__proto__":{"admin":true}}'), { name: 123 }]) {
    assert.throws(() => records.validateRecordValues('pics', input, { mutationId }), e => e.status === 400);
  }
  assert.throws(() => records.validateRecordValues('pics', { name: 'Nama Contoh', schoolId: ' SCH-1 ' }, { mutationId }), e => e.status === 400 && Boolean(e.fields.schoolId));
});

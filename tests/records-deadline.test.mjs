import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app.mjs';
import { createRecordsFixture, FIXTURE_PASSWORD } from './helpers/records-fixture.mjs';
import { runWithRequestBudget, withinBudget, requireTime } from '../server/services/deadline.mjs';

test('B3 sequential I/O shares one monotonic deadline even when a transport ignores abort', async t => {
  // Drive the monotonic clock/timer explicitly: CPU contention must not make
  // the initial 35ms setup accidentally consume the entire 80ms test budget.
  let clock = 0, sequence = 0;
  const timers = new Map();
  t.mock.method(performance, 'now', () => clock);
  t.mock.method(globalThis, 'setTimeout', (callback, duration) => {
    const id = ++sequence; timers.set(id, { callback, duration }); return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  let aborted = false, invokedAfterExpiry = false;
  await runWithRequestBudget(async () => {
    await withinBudget(() => { clock += 35; }, { timeoutMs: 1000 });
    const waiting = withinBudget(signal => { signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {}); }, { timeoutMs: 1000 });
    const rejected = assert.rejects(waiting, error => error.code === 'REQUEST_DEADLINE');
    await Promise.resolve();
    assert.equal(timers.size, 1);
    const timer = [...timers.values()][0];
    assert.equal(timer.duration, 45, 'the second call shares the remaining budget, not a new timeout');
    clock += timer.duration;
    timer.callback();
    await rejected;
    await assert.rejects(withinBudget(() => { invokedAfterExpiry = true; }, { timeoutMs: 1000 }), error => error.code === 'REQUEST_DEADLINE');
    assert.throws(() => requireTime(1), error => error.code === 'REQUEST_DEADLINE');
  }, { workMs: 80 });
  assert.equal(aborted, true);
  assert.equal(invokedAfterExpiry, false);
  assert.equal(timers.size, 0);
  assert.equal(clock, 80);
});

async function setup(t, amend = options => options) {
  const fixture = await createRecordsFixture();
  const app = await createApp(amend(fixture.appOptions));
  t.after(async () => { await app.locals.close(); await fixture.close(); });
  const call = (route, cookie, body) => { let req = request(app).post(route).set('Host', '127.0.0.1:3120').set('Origin', 'http://127.0.0.1:3120'); if (cookie) req = req.set('Cookie', cookie); return req.send(body); };
  const login = await call('/api/auth/login', null, { email: 'admin@example.invalid', password: FIXTURE_PASSWORD }).expect(200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const mutationId = randomUUID();
  const mutate = () => call('/api/records/schools/create', cookie, { mutationId, expectedRevision: createHash('sha256').update(JSON.stringify(fixture.getWorkbook())).digest('hex'), values: { id: 'DEADLINE-S2', name: 'Fictional deadline school' } });
  return { ...fixture, app, mutate, mutationId };
}

test('B3 an insufficient absolute request budget refuses Google dispatch before acquiring a lock', async t => {
  const f = await setup(t, options => ({ ...options, requestBudgetMs: 8000 }));
  const result = await f.mutate().expect(503);
  assert.equal(result.body.code, 'REQUEST_DEADLINE');
  assert.equal(f.controls.batchCount, 0);
  assert.equal(f.controls.developerMetadata.length, 0);
  assert.equal(f.controls.technicalSheets.length, 0);
});

test('B3 post-commit refresh is bounded best effort, never a second write or loss of known success', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await setup(t, options => ({ ...options, workbookLoader: async () => { await gate; return options.workbookLoader(); } }));
  const timer = setTimeout(release, 2500);
  const started = performance.now();
  let result;
  try { result = await f.mutate().expect(200); } finally { release(); clearTimeout(timer); }
  assert.ok(performance.now() - started < 1800, 'a hung optional refresh must not hold the mutation response');
  assert.equal(result.body.ok, true);
  assert.equal(result.body.data, null);
  assert.equal(f.controls.batchCount, 1);
  assert.equal(JSON.parse(f.controls.technicalSheets[0].rows[1][3]).state, 'committed');
  assert.equal(JSON.parse(f.controls.developerMetadata[0].metadataValue).s, 'idle');
});

test('B3 pre-dispatch source timeout preserves the atomic cleanup reserve and cannot dispatch a late continuation', async t => {
  const f = await setup(t, options => ({ ...options, requestBudgetMs: 11000,
    sheetsAuth: { getClient: async () => { const client = await options.sheetsAuth.getClient(); return { request: async settings => {
      if (settings.method === 'GET' && !new URL(settings.url).searchParams.get('fields')?.includes('developerMetadata')) await delay(2500);
      return client.request(settings);
    } }; } },
  }));
  const result = await f.mutate().expect(503);
  assert.equal(result.body.code, 'SOURCE_UNAVAILABLE');
  await delay(2600);
  assert.equal(f.controls.batchCount, 0);
  assert.equal(JSON.parse(f.controls.technicalSheets[0].rows[1][3]).state, 'rejected');
  assert.equal(JSON.parse(f.controls.developerMetadata[0].metadataValue).s, 'idle');
});

test('B3 authentication time is charged to the same request budget, not reset at mutate()', async t => {
  let slow = false;
  const f = await setup(t, options => ({ ...options, requestBudgetMs: 10000,
    supabaseFetch: async (url, settings) => { if (slow && new URL(url).pathname === '/rest/v1/marketing_users') await delay(1500); return options.supabaseFetch(url, settings); },
  }));
  slow = true;
  const result = await f.mutate().expect(503);
  assert.equal(result.body.code, 'REQUEST_DEADLINE');
  assert.equal(f.controls.batchCount, 0);
  assert.equal(f.controls.developerMetadata.length, 0);
});

test('B3 real-clock 6.5s Google calls include acquire, inspection, atomic cells/receipt/release inside the platform budget', async t => {
  const f = await setup(t, options => ({ ...options,
    sheetsAuth: { getClient: async () => { const client = await options.sheetsAuth.getClient(); return { request: async settings => { await delay(6500); return client.request(settings); } }; } },
  }));
  const maxDuration = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8')).functions['api/index.mjs'].maxDuration;
  const started = performance.now();
  const result = await f.mutate().expect(200);
  const elapsedMs = performance.now() - started;
  assert.equal(result.body.ok, true);
  assert.equal(f.controls.batchCount, 1);
  assert.equal(JSON.parse(f.controls.technicalSheets[0].rows[1][3]).state, 'committed');
  assert.equal(JSON.parse(f.controls.developerMetadata[0].metadataValue).s, 'idle');
  assert.ok(elapsedMs < maxDuration * 1000 - 5000, `receipt and response must precede the reserved platform boundary (${elapsedMs}ms / ${maxDuration}s)`);
  assert.deepEqual(f.controls.forbiddenSupabaseCalls, []);
  t.diagnostic(JSON.stringify({ elapsedMs, maxDuration, receipt: 'committed', businessBatches: f.controls.batchCount, controlBatches: f.controls.controlBatchCount }));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createSyncService } from '../server/services/sync.mjs';

test('post-commit forced refresh discards in-flight pre-write reads and clears stale data on failure', async t => {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'records-force-'));
  let raw = { name: 'Before' }, calls = 0, fail = false, release;
  const sync = await createSyncService({ mode: 'sheets', spreadsheetId: 'fixture-force-123', cacheDir: dir, normalizer: normalized,
    workbookLoader: async () => { calls++; const result = structuredClone(raw); if (calls === 2) await new Promise(resolve => { release = resolve; }); if (fail) throw new Error('private upstream error'); return result; } });
  t.after(async () => { await sync.stop(); await rm(dir, { recursive: true, force: true }); });
  assert.equal(typeof sync.forceRefresh, 'function');
  await sync.sync();
  const old = sync.sync();
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  raw = { name: 'After committed write' };
  assert.equal(typeof sync.forceRefresh, 'function');
  const forced = sync.forceRefresh();
  assert.equal(sync.snapshot().data, null);
  release();
  await old;
  const result = await forced;
  assert.equal(calls, 3);
  assert.equal(result.data.schools[0].name, raw.name);
  fail = true;
  const unavailable = await sync.forceRefresh();
  assert.equal(unavailable.data, null);
  assert.equal(unavailable.status.revision, null);
  assert.equal(unavailable.status.connection, 'error');
});

const normalized = raw => ({ schools: [{ name: raw.name }], pics: [], tiers: [], visits: [], years: [], issues: [], hasFatalIssues: false });

test('successful source snapshot exposes exact raw SHA-256 revision, not normalized revision', async t => {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'records-revision-'));
  const raw = { name: 'Fictional school', unknown: ['untouched'] };
  const sync = await createSyncService({ mode: 'sheets', spreadsheetId: 'fixture-sheets-123', cacheDir: dir, workbookLoader: async () => raw, normalizer: normalized });
  t.after(async () => { await sync.stop(); await rm(dir, { recursive: true, force: true }); });
  const result = await sync.sync();
  assert.equal(result.status.revision, createHash('sha256').update(JSON.stringify(raw)).digest('hex'));
  assert.equal('unknown' in result, false);
});

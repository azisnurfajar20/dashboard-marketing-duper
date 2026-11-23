import { PGlite } from '@electric-sql/pglite';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFakeSheets } from './fake-sheets.mjs';
import { hashPassword } from '../../server/services/users.mjs';

export const FIXTURE_PASSWORD = 'fixture-marketing-CRUD-2026!';
const passwordHash = hashPassword(FIXTURE_PASSWORD);
export const fixtureWorkbook = () => ({
  'Data Sekolah': [['ID Sekolah', 'Nama Sekolah', 'Daerah', 'Negeri/Swasta', 'Marketing Penanggung Jawab', 'Status Sekolah', 'Private fixture note'], ['S1', 'Sekolah Fiktif Satu', 'Daerah Fiktif', 'Swasta', 'Marketing Fiktif', 'Aktif', 'preserve unknown']],
  'Data Pic Sekolah': [['ID PIC', 'ID Sekolah', 'Nama PIC', 'Jabatan', 'Nomor WhatsApp', 'Status Kontak']],
  'Data Tier Sekolah': [['ID Sekolah', 'Tier 2025', 'Tier 2026', 'Keterangan']],
  'Riwayat Kunjungan': [['ID Visit', 'Tanggal', 'ID Sekolah', 'Marketing pelaksana', 'Kegiatan', 'PIC yang ditemui', 'Hasil', 'Next Action', 'Tanggal Follow-up', 'Status Follow-up']],
});

// No process.env merging, operational keys, external network or operational listener.
export async function createRecordsFixture({ origin = 'http://127.0.0.1:3120' } = {}) {
  assert.ok(process.env.TMPDIR, 'Tests must set an explicit private scratch TMPDIR');
  const directory = await mkdtemp(path.join(process.env.TMPDIR, 'records-fixture-'));
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    await db.exec(await readFile(new URL('../../supabase/setup.sql', import.meta.url), 'utf8'));
    for (const role of ['admin', 'coordinator', 'marketing']) await db.query('insert into marketing_users(id,name,email,role,password_hash) values($1,$2,$3,$4,$5)', [`fixture-${role}`, `${role} Fiktif`, `${role}@example.invalid`, role, await passwordHash]);
    await db.exec('set role service_role');
  } catch (error) { await db.close(); await rm(directory, { recursive: true, force: true }); throw error; }
  const sheets = createFakeSheets(fixtureWorkbook());
  const { workbookLoader, sheetsAuth } = sheets;
  const forbiddenSupabaseCalls = [], supabaseCalls = [];
  const rpcArgs = {
    marketing_session: ['p_op', 'p_sid', 'p_value', 'p_ttl_seconds'], marketing_rate_limit: ['p_key', 'p_window_ms'],
    marketing_update_account: ['p_id', 'p_old_hash', 'p_email', 'p_new_hash'],
  };
  async function supabaseFetch(url, options) {
    options.signal?.throwIfAborted();
    url = new URL(url);
    assert.equal(url.origin, 'https://fixture.supabase.invalid');
    assert.equal(options.headers.apikey, 'sb_secret_records-fixture-only');
    const body = options.body && JSON.parse(options.body);
    supabaseCalls.push({ path: url.pathname, body });
    const marketingLimiterKeys = ['sync', 'records'].flatMap(scope => ['admin', 'coordinator', 'marketing'].map(role => createHash('sha256').update(`${scope}:fixture-${role}`).digest('hex')));
    if (/marketing_record_/.test(url.pathname) || (url.pathname.endsWith('/marketing_rate_limit') && marketingLimiterKeys.includes(body.p_key))) {
      forbiddenSupabaseCalls.push({ path: url.pathname, body });
      throw new Error('Forbidden non-auth Supabase call');
    }
    let result;
    if (url.pathname === '/rest/v1/marketing_users' && options.method === 'GET') result = (await db.query('select * from marketing_users')).rows;
    else if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.split('/').at(-1), names = rpcArgs[name];
      assert.ok(names, `Unexpected fixture RPC ${name}`);
      const args = names.map(key => key === 'p_value' && body[key] != null ? JSON.stringify(body[key]) : body[key] ?? null);
      result = (await db.query(`select public.${name}(${names.map((_, i) => `$${i + 1}`).join(',')}) as value`, args)).rows[0].value;
    } else throw new Error('Unexpected fixture Supabase operation');
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const parsedOrigin = new URL(origin);
  const appOptions = {
    env: { NODE_ENV: 'test', DATA_MODE: 'sheets', STORAGE_BACKEND: 'supabase', SHEETS_WRITE_ENABLED: 'true',
      SUPABASE_URL: 'https://fixture.supabase.invalid', SUPABASE_SECRET_KEY: 'sb_secret_records-fixture-only',
      HOST: '127.0.0.1', PORT: parsedOrigin.port || '3120', APP_ORIGIN: parsedOrigin.origin,
      SESSION_SECRET: 'records-fixture-only-private-session-secret-never-operational', GOOGLE_SPREADSHEET_ID: 'fixture-records-workbook-2026', GOOGLE_SERVICE_ACCOUNT_JSON: '{}',
      CACHE_DIR: path.join(directory, 'cache'), SESSION_DIR: path.join(directory, 'sessions'), USERS_FILE: path.join(directory, 'unused-users.json') },
    supabaseFetch, workbookLoader, sheetsAuth, autoSync: false, authDelayMs: 0,
    limits: { loginMax: 200, syncMax: 200, recordsMax: 200 },
  };
  let closed = false;
  Object.assign(sheets.controls, { query: (sql, args = []) => db.query(sql, args), exec: sql => db.exec(sql) });
  Object.defineProperties(sheets.controls, {
    forbiddenSupabaseCalls: { get: () => structuredClone(forbiddenSupabaseCalls) },
    supabaseCalls: { get: () => structuredClone(supabaseCalls) },
  });
  return { appOptions, getWorkbook: sheets.getWorkbook, async close() { if (closed) return; closed = true; await db.close(); await rm(directory, { recursive: true, force: true }); }, controls: sheets.controls };
}

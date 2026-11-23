import { PGlite } from '@electric-sql/pglite';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../server/app.mjs';
import { createDemoWorkbook } from '../server/services/demo.mjs';
import { hashPassword } from '../server/services/users.mjs';
import { createSupabase } from '../server/services/supabase.mjs';

const db = new PGlite();
await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
const sql = await readFile(new URL('../supabase/setup.sql', import.meta.url), 'utf8');
await db.exec(sql);
await db.exec(sql); // Safe rerun.
assert.equal((await db.query("select count(*)::int n from pg_tables where tablename like 'marketing_record_%'")).rows[0].n, 0);
const hash = await hashPassword('fixture-only-password-123');
await db.query('insert into marketing_users values ($1,$2,$3,$4,$5)', ['qa-owner','Fixture','owner@example.invalid','admin',hash]);
await db.exec('set role anon;');
await assert.rejects(db.query('select * from marketing_users'), /permission denied/);
await assert.rejects(db.query("select marketing_session('get', repeat('a',64), null, 28800)"), /permission denied/);
await db.exec('reset role; set role service_role;');

async function rest(url, options) {
  assert.equal(options.headers.apikey, 'sb_secret_fixture-only');
  assert.equal(options.headers.Authorization, undefined);
  url = new URL(url);
  let result;
  if (url.pathname === '/rest/v1/marketing_users' && options.method === 'GET') {
    result = (await db.query('select * from marketing_users')).rows;
  } else if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const body = JSON.parse(options.body);
    const name = url.pathname.split('/').at(-1);
    const names = {
      marketing_session: ['p_op','p_sid','p_value','p_ttl_seconds'],
      marketing_rate_limit: ['p_key','p_window_ms'],
      marketing_update_account: ['p_id','p_old_hash','p_email','p_new_hash'],

    }[name];
    assert.ok(names);
    const args = names.map(k => k === 'p_value' && body[k] !== null ? JSON.stringify(body[k]) : body[k]);
    try {
      result = (await db.query(`select public.${name}(${names.map((_,i)=>`$${i+1}`).join(',')}) as value`, args)).rows[0].value;
    } catch (error) {
      if (error.code === '23505') return new Response('{}', { status: 409 });
      throw error;
    }
  } else throw new Error('Unexpected REST call');
  return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
}
const directory = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), 'marketing-cloud-qa-'));
const env = {
  NODE_ENV: 'production', DATA_MODE: 'sheets', VERCEL: '1', STORAGE_BACKEND: 'supabase',
  SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_fixture-only',
  SESSION_SECRET: 'fixture-only-never-real-at-least-forty-eight-characters',
  APP_ORIGIN: 'https://dashboard.example.invalid', GOOGLE_SPREADSHEET_ID: 'fixture-sheet-123', GOOGLE_SERVICE_ACCOUNT_JSON: '{}',
  USERS_FILE: 'C:/this/file/must/not/be/read.json', SESSION_DIR: 'C:/this/path/must/not/be/created',
};
const apps = [];
try {
  for (let i = 0; i < 2; i++) apps.push(await createApp({ env, supabaseFetch: rest,
    workbookLoader: () => createDemoWorkbook(new Date()), cacheDir: path.join(directory, `cache-${i}`),
    authDelayMs: 0, autoSync: false, limits: { loginMax: 100, accountMax: 100 },
  }));
  const call = (i, method, route, cookie, body) => {
    let req = request(apps[i])[method](route).set('Host', 'dashboard.example.invalid')
      .set('Origin', env.APP_ORIGIN).set('X-Forwarded-Proto', 'https');
    if (cookie) req = req.set('Cookie', cookie);
    return body ? req.send(body) : req;
  };
  const login = await call(0,'post','/api/auth/login',null,{email:'owner@example.invalid',password:'fixture-only-password-123'}).expect(200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.match(login.headers['set-cookie'][0], /Secure/);
  assert.equal((await call(1,'get','/api/auth/session',cookie).expect(200)).body.user.id, 'qa-owner');
  await call(1,'get','/api/data',cookie).expect(200);
  await call(1,'post','/api/auth/account',cookie,{
    email:'new@example.invalid',currentPassword:'fixture-only-password-123',newPassword:'fixture-new-password-456',confirmPassword:'fixture-new-password-456',
  }).expect(200);
  assert.equal((await call(0,'get','/api/auth/session',cookie).expect(200)).body.user, null);
  await call(0,'post','/api/auth/login',null,{email:'owner@example.invalid',password:'fixture-only-password-123'}).expect(401);
  const next = await call(1,'post','/api/auth/login',null,{email:'new@example.invalid',password:'fixture-new-password-456'}).expect(200);
  const nextCookie = next.headers['set-cookie'][0].split(';')[0];
  await call(0,'post','/api/auth/logout',nextCookie,{}).expect(200);
  assert.equal((await call(1,'get','/api/auth/session',nextCookie).expect(200)).body.user, null);
  const client = createSupabase({supabaseUrl:env.SUPABASE_URL,supabaseKey:env.SUPABASE_SECRET_KEY},{fetchImpl:rest});
  const sid = 'b'.repeat(64);
  const sessionArgs = {p_sid:sid,p_value:{auth:{id:'stale'}},p_ttl_seconds:28800};
  await client.rpc('marketing_session',{...sessionArgs,p_op:'set'});
  await client.rpc('marketing_session',{...sessionArgs,p_op:'destroy'});
  await client.rpc('marketing_session',{...sessionArgs,p_op:'set'});
  assert.equal(await client.rpc('marketing_session',{...sessionArgs,p_op:'get'}),null);
  const counts = await Promise.all(Array.from({length:12},()=>client.rpc('marketing_rate_limit',{p_key:'c'.repeat(64),p_window_ms:900000})));
  assert.equal(Math.max(...counts.map(r=>r.hits)),12);
  console.log('PASS: SQL setup/rerun, permissions, two-instance login/data, secure cookie, persistent account changes, old-session invalidation, cross-instance logout, no stale-session resurrection, atomic rate limits.');
} finally {
  for (const app of apps) await app.locals.close();
  await rm(directory,{recursive:true,force:true});
  await db.close();
}


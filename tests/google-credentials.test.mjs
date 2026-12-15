import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import session from 'express-session';
import { GoogleAuth } from 'google-auth-library';
import { createApp } from '../server/app.mjs';
import { createDemoWorkbook } from '../server/services/demo.mjs';
import { hashPassword } from '../server/services/users.mjs';
import { readConfig } from '../server/config/env.mjs';
import { validateServiceAccount } from '../server/config/private.mjs';
import { SHEET_TABS, SHEETS_SCOPE } from '../server/services/google-sheets/loader.mjs';

const scratch = process.env.TMPDIR || tmpdir();
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const fixtureCredentials = {
  type: 'service_account',
  project_id: 'fixture-marketing-project',
  client_email: 'fixture-reader@fixture-marketing-project.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  token_uri: 'https://oauth2.googleapis.com/token',
};

// All credentials, users and sheet responses here are disposable fixtures.
// No operational environment file, users file or Google key is read.
test('service-account JSON rejects foreign universes, invalid key types and weak keys', async t => {
  const weakRsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey;
  const nonRsa = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  const variants = [
    { label: 'foreign universe', value: { ...fixtureCredentials, universe_domain: 'attacker.example.test' } },
    { label: 'key options object', value: { ...fixtureCredentials, private_key: { key: fixtureCredentials.private_key } } },
    { label: 'RSA below 2048 bits', value: { ...fixtureCredentials, private_key: weakRsa.export({ type: 'pkcs8', format: 'pem' }).toString() } },
    { label: 'non-RSA private key', value: { ...fixtureCredentials, private_key: nonRsa.export({ type: 'pkcs8', format: 'pem' }).toString() } },
  ];
  for (const variant of variants) {
    await t.test(variant.label, async () => {
      await assert.rejects(validateServiceAccount(undefined, { json: JSON.stringify(variant.value) }), /Google service-account credentials are missing or invalid/);
    });
  }
});
test('production configuration prefers server-only JSON over an obsolete laptop path', async () => {
  const payload = JSON.stringify({ ...fixtureCredentials, universe_domain: 'googleapis.com' });
  const config = readConfig({
    DATA_MODE: 'sheets', NODE_ENV: 'production', APP_ORIGIN: 'https://fixture-dashboard.example.test',
    SESSION_SECRET: 'fixture-only-production-secret-not-an-operational-credential',
    GOOGLE_SPREADSHEET_ID: 'fixture-spreadsheet-env-json', GOOGLE_SERVICE_ACCOUNT_JSON: payload,
    GOOGLE_SERVICE_ACCOUNT_FILE: 'C:\\private-laptop-only\\missing-service-account.json',
  });
  assert.equal(config.serviceAccountFile, '');
  assert.equal(config.serviceAccountJson, payload);
  const credentials = await validateServiceAccount(config.serviceAccountFile, { json: config.serviceAccountJson });
  assert.equal(credentials.client_email, fixtureCredentials.client_email);
});

test('private file credentials remain supported when the JSON environment variable is empty', async t => {
  const directory = await mkdtemp(path.join(scratch, 'marketing-file-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'fixture-service-account.json');
  await writeFile(file, JSON.stringify(fixtureCredentials));
  const config = readConfig({
    DATA_MODE: 'sheets', SESSION_SECRET: 'fixture-only-session-secret-not-an-operational-credential',
    GOOGLE_SPREADSHEET_ID: 'fixture-spreadsheet-file-key', GOOGLE_SERVICE_ACCOUNT_FILE: file,
    GOOGLE_SERVICE_ACCOUNT_JSON: '',
  });
  assert.equal(config.serviceAccountFile, file);
  const credentials = await validateServiceAccount(config.serviceAccountFile, { json: config.serviceAccountJson });
  assert.equal(credentials.client_email, fixtureCredentials.client_email);
});

test('invalid JSON secrets fail closed without fallback or credential details', async t => {
  const directory = await mkdtemp(path.join(scratch, 'marketing-invalid-json-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const validFile = path.join(directory, 'valid-fixture-service-account.json');
  await writeFile(validFile, JSON.stringify(fixtureCredentials));
  const cases = [
    ['malformed', '{"private_key":"fixture-secret-never-echo"'],
    ['wrong credential type', JSON.stringify({ type: 'authorized_user', refresh_token: 'fixture-secret-never-echo' })],
    ['foreign endpoint', JSON.stringify({ ...fixtureCredentials, token_uri: 'https://attacker.example.test/token' })],
    ['missing key', JSON.stringify({ ...fixtureCredentials, private_key: undefined })],
    ['oversized JSON', 'x'.repeat(1024 * 1024 + 1)],
    ['whitespace', '   '],
  ];
  for (const [label, json] of cases) {
    await t.test(label, async () => {
      const config = readConfig({
        DATA_MODE: 'sheets', SESSION_SECRET: 'fixture-only-session-secret-not-an-operational-credential',
        GOOGLE_SPREADSHEET_ID: 'fixture-spreadsheet-invalid-json',
        GOOGLE_SERVICE_ACCOUNT_JSON: json, GOOGLE_SERVICE_ACCOUNT_FILE: validFile,
      });
      assert.equal(config.serviceAccountFile, '');
      await assert.rejects(validateServiceAccount(config.serviceAccountFile, { json: config.serviceAccountJson }), error => {
        assert.match(error.message, /Google service-account credentials are missing or invalid/);
        assert.equal(error.message.includes('fixture-secret-never-echo'), false);
        assert.equal(error.message.includes('attacker.example.test'), false);
        assert.equal(error.message.includes(fixtureCredentials.private_key), false);
        assert.equal(error.message.includes(directory), false);
        assert.equal(error.cause, undefined);
        return true;
      });
    });
  }
});

test('Sheets startup and authenticated reads accept secret JSON without a credential file', async t => {
  const directory = await mkdtemp(path.join(scratch, 'marketing-json-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const usersFile = path.join(directory, 'fixture-users.json');
  const password = 'fixture-only-approved-password';
  await writeFile(usersFile, JSON.stringify([{
    id: 'json-fixture-user', name: 'Fixture Reader', email: 'reader@example.test', role: 'marketing',
    passwordHash: await hashPassword(password),
  }]));
  const workbook = createDemoWorkbook(new Date('2026-10-23T05:00:00Z'));
  const requests = [];
  const originalGetClient = GoogleAuth.prototype.getClient;
  GoogleAuth.prototype.getClient = async function () {
    assert.equal(this.jsonContent?.type, 'service_account');
    assert.equal(this.jsonContent?.client_email, fixtureCredentials.client_email);
    assert.ok(this.jsonContent?.private_key, 'the validated key must reach GoogleAuth in memory');
    assert.ok(!this.keyFilename, 'no laptop credential path may be passed to GoogleAuth');
    assert.deepEqual(this.scopes, [SHEETS_SCOPE]);
    return { request: async options => {
      requests.push(options);
      assert.equal(options.responseType, 'stream');
      const url = new URL(options.url);
      const inventory = url.searchParams.getAll('ranges').includes("'Inventaris'") || url.searchParams.get('fields')?.startsWith('sheets(properties(sheetId,title,gridProperties');
      const payload = url.pathname.endsWith('/values:batchGet')
        ? { valueRanges: inventory ? [{ values: [['Id Barang', 'Nama Barang', 'Kategori', 'Jumlah', 'Satuan', 'Kondisi', 'Lokasi', 'PJ', 'Tanggal Update', 'Keterangan', 'Divisi'], ['INV-001']] }] : SHEET_TABS.map(tab => ({ values: workbook[tab] })) }
        : { spreadsheetId: 'fixture-spreadsheet-env-json', sheets: (inventory ? ['Inventaris'] : SHEET_TABS).map((title, sheetId) => ({ properties: { title, sheetId, sheetType: 'GRID', gridProperties: { rowCount: 1000, columnCount: 30 } } })) };
      return { status: 200, data: new Response(JSON.stringify(payload)).body };
    } };
  };
  t.after(() => { GoogleAuth.prototype.getClient = originalGetClient; });
  const app = await createApp({
    env: {
      DATA_MODE: 'sheets', NODE_ENV: 'test', HOST: '127.0.0.1',
      APP_ORIGIN: 'https://fixture-dashboard.example.test',
      SESSION_SECRET: 'fixture-only-session-secret-not-an-operational-credential',
      GOOGLE_SPREADSHEET_ID: 'fixture-spreadsheet-env-json',
      GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(fixtureCredentials),
      USERS_FILE: usersFile, CACHE_DIR: path.join(directory, 'cache'), SESSION_DIR: path.join(directory, 'sessions'),
    },
    sessionStore: new session.MemoryStore(), autoSync: false,
  });
  t.after(() => app.locals.close());
  const client = request.agent(app);
  const get = url => client.get(url).set('Host', 'fixture-dashboard.example.test');
  await get('/api/health').expect(200, { ok: true });
  await get('/api/auth/session').expect(200, { user: null, demoAvailable: false, canManageData: false });
  await get('/api/data').expect(401);
  await client.post('/api/auth/login').set('Host', 'fixture-dashboard.example.test').set('Origin', 'https://fixture-dashboard.example.test').send({ email: 'reader@example.test', password }).expect(200);
  const response = await get('/api/data').expect(200);
  assert.equal(response.body.status.mode, 'sheets');
  assert.equal(response.body.status.connection, 'connected');
  assert.ok(response.body.data.schools.length > 0);
  const inventory = await get('/api/inventory').expect(200);
  assert.equal(inventory.body.records[0].id_barang, 'INV-001');
  assert.ok(requests.length >= 3, 'freshness must bracket the raw workbook read');
  assert.ok(requests.every(item => item.method === 'GET'), 'clean workbook reads never write metadata or logs');
  const raw = requests.find(item => new URL(item.url).pathname.endsWith('/values:batchGet'));
  assert.deepEqual(new URL(raw.url).searchParams.getAll('ranges'), SHEET_TABS.map(tab => `'${tab}'`));
  assert.ok(requests.some(item => new URL(item.url).searchParams.get('fields')?.includes('spreadsheetId,developerMetadata')));
  const publicBody = JSON.stringify(response.body);
  const escapedKey = JSON.stringify(fixtureCredentials.private_key).slice(1, -1);
  assert.ok(JSON.stringify({ deliberateFixtureLeak: fixtureCredentials.private_key }).includes(escapedKey), 'the assertion must detect an escaped PEM leak');
  assert.equal(publicBody.includes(escapedKey), false);
  assert.equal(publicBody.includes('-----BEGIN PRIVATE KEY-----'), false);
  assert.equal(publicBody.includes(fixtureCredentials.client_email), false);
});

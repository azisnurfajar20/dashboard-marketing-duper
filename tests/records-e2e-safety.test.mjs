import test from 'node:test';
import assert from 'node:assert/strict';
import configuration from '../playwright.config.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('default browser configuration excludes operationally mutating CRUD fixture tests', () => {
  const ignore = Array.isArray(configuration.testIgnore) ? configuration.testIgnore : [configuration.testIgnore];
  assert.ok(ignore.includes('**/records.spec.mjs'), 'CRUD tests must never inherit the default operational base URL');
});

test('dedicated CRUD browser config pins the isolated origin and refuses server reuse', async () => {
  let config;
  try { config = (await import('../playwright.records.config.mjs')).default; }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
  assert.ok(config, 'dedicated isolated CRUD configuration must exist');
  assert.equal(config.use.baseURL, 'http://127.0.0.1:3120');
  assert.equal(config.webServer.reuseExistingServer, false);
  assert.match(config.webServer.command, /tests\/fixtures\/records-server\.mjs/);
  assert.equal(config.webServer.env.RECORDS_E2E_FIXTURE, '1');
  assert.equal(config.testMatch, 'records.spec.mjs');
});

test('CRUD browser fixture refuses startup before importing app code without its dedicated marker', () => {
  const script = fileURLToPath(new URL('./fixtures/records-server.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], {
    env: { ...process.env, RECORDS_E2E_FIXTURE: '0' }, encoding: 'utf8', timeout: 10000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CRUD fixture requires the dedicated isolated configuration/);
});

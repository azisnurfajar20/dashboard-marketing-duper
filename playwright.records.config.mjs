import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import os from 'node:os';
import { mkdirSync } from 'node:fs';

// Dedicated fictional workbook/accounts only. Never inherit E2E_BASE_URL or reuse an operational listener.
const scratch = process.env.RECORDS_SCRATCH_DIR || path.join(os.homedir(), process.platform === 'win32' ? 'AppData/Local/hermes/cache/scratch/marketing-crud-tmp' : '.cache/hermes/scratch/marketing-crud-tmp');
mkdirSync(scratch, { recursive: true });
process.env.RECORDS_E2E_FIXTURE = '1';
export default defineConfig({
  testDir: './tests/e2e', testMatch: 'records.spec.mjs',
  fullyParallel: false, workers: 1, timeout: 45000,
  expect: { timeout: 10000 }, reporter: [['list']],
  outputDir: 'test-results/records',
  use: {
    baseURL: 'http://127.0.0.1:3120', timezoneId: 'Asia/Jakarta',
    actionTimeout: 10000, navigationTimeout: 15000,
    channel: 'chrome', trace: 'retain-on-failure', screenshot: 'only-on-failure',
  },
  webServer: {
    command: `"${process.execPath}" tests/fixtures/records-server.mjs`,
    url: 'http://127.0.0.1:3120/api/health', reuseExistingServer: false, timeout: 60000,
    env: { RECORDS_E2E_FIXTURE: '1', RECORDS_SCRATCH_DIR: scratch, TEMP: scratch, TMP: scratch, TMPDIR: scratch },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
});

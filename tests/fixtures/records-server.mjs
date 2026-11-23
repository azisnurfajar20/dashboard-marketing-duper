import { createServer } from 'node:http';

// Refuse startup before importing application/fixture modules. No operational .env is loaded here.
if (process.env.RECORDS_E2E_FIXTURE !== '1') throw new Error('CRUD fixture requires the dedicated isolated configuration');

const { createRecordsFixture } = await import('../helpers/records-fixture.mjs');
const { createApp } = await import('../../server/app.mjs');
const origin = 'http://127.0.0.1:3120';
const fixture = await createRecordsFixture({ origin });
let app;
let server;
let closing = false;
try {
  const env = fixture.appOptions?.env;
  if (!env || env.DATA_MODE !== 'sheets' || env.STORAGE_BACKEND !== 'supabase' || String(env.SHEETS_WRITE_ENABLED) !== 'true') {
    throw new Error('CRUD browser fixture must use explicit fictional Sheets/Supabase write configuration');
  }
  app = await createApp({ ...fixture.appOptions, autoSync: false });
  server = createServer((request, response) => {
    response.setHeader('X-Marketing-Fixture', 'records-v1');
    app(request, response);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(3120, '127.0.0.1', resolve);
  });
  console.log(`ISOLATED CRUD TEST FIXTURE ${origin} — fictional workbook/accounts, no live Google/Supabase`);
} catch (error) {
  try { await app?.locals?.close?.(); } finally { await fixture.close(); }
  throw error;
}
async function close() {
  if (closing) return;
  closing = true;
  try { await new Promise(resolve => server.close(resolve)); }
  finally { try { await app.locals.close(); } finally { await fixture.close(); } }
}
process.once('SIGINT', () => close().catch(() => { process.exitCode = 1; }));
process.once('SIGTERM', () => close().catch(() => { process.exitCode = 1; }));

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { createServer as createHttpServer } from 'node:http';
import { chromium } from 'playwright';

let vite, httpServer, browser, origin;
before(async () => {
  vite = await createServer({ configFile: false, envDir: false, root: fileURLToPath(new URL('../', import.meta.url)), plugins: [react()], server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-dev-runtime'] } });
  httpServer = createHttpServer((request, response) => {
    if (request.url === '/') {
      vite.transformIndexHtml('/', '<!doctype html><html lang="id"><head><meta name="viewport" content="width=device-width, initial-scale=1.0"/></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>').then(html => { response.setHeader('Content-Type', 'text/html'); response.end(html); }).catch(() => { response.statusCode = 500; response.end('Fixture rendering failed'); });
    } else vite.middlewares(request, response, () => { response.statusCode = 404; response.end(); });
  });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${httpServer.address().port}`;
});
after(async () => {
  try { await browser?.close(); }
  finally { await vite?.close(); if (httpServer) await new Promise(resolve => { httpServer.close(resolve); httpServer.closeAllConnections(); }); }
});
const approvedUser = { id: 'records-frontend-fixture', name: 'Tim Fixture', email: 'marketing@example.invalid', role: 'marketing' };
const fixtureData = {
  schools: [{ id: 'fixture-school', name: 'Sekolah Fixture', region: 'Wilayah Uji', ownership: 'Swasta', owner: 'Tim Fixture', status: 'Aktif', lastVisitDate: '2026-11-20' }],
  pics: [{ id: 'fixture-pic', schoolId: 'fixture-school', name: 'PIC Fixture', position: 'Guru', whatsapp: '', status: 'Aktif' }],
  tiers: [{ schoolId: 'fixture-school', year: 2026, tier: 'Tier 2' }],
  visits: [{ id: 'fixture-visit', schoolId: 'fixture-school', date: '2026-11-20', marketer: 'Tim Fixture', activities: ['Kunjungan'], pic: '', result: 'Hasil fixture', nextAction: '', followUpDate: null, followUpStatus: '' }],
  years: [2026], issues: [], hasFatalIssues: false,
};
const fixtureStatus = { mode: 'sheets', connection: 'connected', revision: 'a'.repeat(64), issues: [], lastSuccessAt: '2026-11-21T00:00:00Z' };
const fulfillJson = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
async function openApp(t, { canManageData = true, user = approvedUser, path = '#/schools', handlers = {}, viewport = { width: 1280, height: 1000 }, clock = false } = {}) {
  browser ||= await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport });
  t.after(() => context.close());
  const page = await context.newPage();
  if (clock) await page.clock.install();
  const requests = [];
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await context.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/')) return route.continue();
    requests.push({ path, body: route.request().postDataJSON() });
    if (handlers[path]) return handlers[path](route);
    if (path === '/api/auth/session') return fulfillJson(route, { user, canManageData, demoAvailable: true });
    if (path === '/api/data' || path === '/api/sync') return fulfillJson(route, { data: fixtureData, status: fixtureStatus });
    return fulfillJson(route, { code: 'FIXTURE_REFUSED', message: 'Mutation success must use the isolated production fixture, not a fabricated response.' }, 400);
  });
  await page.goto(`${origin}/${path}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('page-schools').or(page.getByTestId('page-school-detail')).or(page.getByTestId('page-visits')).or(page.getByTestId('page-tiers')).or(page.getByTestId('page-account')).or(page.getByRole('heading', { name: 'Inventaris Barang' })).or(page.getByRole('button', { name: 'Login', exact: true })).waitFor({ timeout: 8000 }).catch(async error => { throw new Error(`${error.message}\nRequests: ${JSON.stringify(requests)}\nPage errors: ${pageErrors.join('; ')}\nBody: ${await page.locator('body').innerText()}`); });
  return { page, requests, context, pageErrors };
}

test('inventory create and delete close their dialogs without blanking the page', async t => {
  const original = { id_barang: 'INV-001', nama_barang: 'Banner uji', kategori: 'Media Promosi', divisi: 'Marketing Offline', jumlah: '1', satuan: 'Pcs', kondisi: 'Baik', lokasi: 'Kantor Marketing', penanggung_jawab: 'Tim Fixture', tanggal_update: '15/12/2026', keterangan: '' };
  let records = [original], inventoryRevision = revision;
  const response = route => fulfillJson(route, { records, revision: inventoryRevision, canWrite: true });
  const { page, pageErrors, requests } = await openApp(t, { path: '#/inventory', handlers: {
    '/api/inventory': response,
    '/api/inventory/create': route => { records = [...records, { ...original, ...route.request().postDataJSON().values, id_barang: 'INV-002' }]; inventoryRevision = 'b'.repeat(64); return response(route); },
    '/api/inventory/delete': route => { records = records.filter(item => item.id_barang !== route.request().postDataJSON().id); inventoryRevision = 'c'.repeat(64); return response(route); },
  } });
  await page.getByRole('button', { name: 'Tambah barang' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tambah barang' });
  for (const [label, value] of [['Nama barang', 'Spanduk uji'], ['Kategori', 'Media Promosi'], ['Jumlah', '2'], ['Satuan', 'Pcs'], ['Kondisi', 'Baik'], ['Lokasi', 'Gudang'], ['Penanggung jawab', 'Tim Fixture']]) await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByLabel('Divisi', { exact: true }).selectOption('Marketing Online');
  await dialog.getByRole('button', { name: 'Simpan ke Google Sheets' }).click();
  await page.getByText('Spanduk uji', { exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Inventaris Barang' }).count(), 1);
  await page.getByRole('button', { name: 'Hapus' }).last().click();
  const deleting = page.getByRole('dialog', { name: 'Hapus barang' });
  await deleting.getByRole('checkbox').check();
  await deleting.getByRole('button', { name: 'Hapus barang' }).click();
  await page.getByRole('heading', { name: 'Inventaris Barang' }).waitFor();
  assert.equal(await page.getByText('Spanduk uji', { exact: true }).count(), 0);
  assert.deepEqual(pageErrors, []);
  assert.equal(requests.filter(item => item.path.startsWith('/api/inventory/')).length, 2);
});
async function renderWithContext(path, context = {}, props = {}) {
  const [{ DashboardContext }, { default: Component }] = await Promise.all([vite.ssrLoadModule('/src/context/DashboardContext.jsx'), vite.ssrLoadModule(path)]);
  const warnings = [];
  const originalError = console.error;
  console.error = (...args) => warnings.push(args.map(String).join(' '));
  try {
    const html = renderToStaticMarkup(React.createElement(DashboardContext.Provider, { value: { user: approvedUser, data: fixtureData, status: fixtureStatus, filters: { year: '2026', preset: 'all' }, href: (page, changes, id) => id ? `#/${page}/${id}` : `#/${page}`, updateFilters() {}, today: '2026-11-21', ...context } }, React.createElement(Component, props)));
    assert.deepEqual(warnings, [], 'components must render without React warnings');
    return html;
  } finally { console.error = originalError; }
}

const revision = 'a'.repeat(64);
const mutationId = 'aa44bb55-1234-4567-8abc-123456789012';

test('record client posts the exact same-origin mutation contract once', async () => {
  const { createApiClient } = await import('../src/services/api/client.js');
  const calls = [];
  const result = { ok: true, mutation: { entity: 'schools', action: 'create', id: 'fixture-school' }, data: {}, status: { revision } };
  const client = createApiClient(async (url, options) => { calls.push({ url, options }); return { ok: true, status: 200, json: async () => result }; });
  const body = { values: { name: 'Sekolah Fixture' }, expectedRevision: revision, mutationId };
  assert.equal(typeof client.mutateRecord, 'function', 'client must expose the production record endpoint');
  assert.deepEqual(await client.mutateRecord('schools', 'create', body), result);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/records/schools/create');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].options.body), body);
});

test('record client retains code and field errors and never retries uncertain transport', async () => {
  const { createApiClient } = await import('../src/services/api/client.js');
  const fields = { name: 'Nama sekolah wajib diisi.' };
  const client = createApiClient(async () => ({ ok: false, status: 409, json: async () => ({ code: 'SOURCE_CHANGED', message: 'Sumber berubah.', fields }) }));
  await assert.rejects(client.mutateRecord('schools', 'update', { id: 'fixture-school', values: {}, expectedRevision: revision, mutationId }), error => error.code === 'SOURCE_CHANGED' && error.status === 409 && error.fields.name === fields.name);
  let attempts = 0;
  const disconnected = createApiClient(async () => { attempts++; throw new Error('fixture disconnect'); });
  await assert.rejects(disconnected.mutateRecord('schools', 'delete', { id: 'fixture-school', expectedRevision: revision, mutationId }), error => error.code === 'WRITE_UNCERTAIN');
  assert.equal(attempts, 1);
});

test('school create control renders only for the explicit manage-data capability', async () => {
  const path = '/src/pages/schools/SchoolsPage.jsx';
  assert.match(await renderWithContext(path, { canManageData: true }), /Tambah sekolah/);
  assert.doesNotMatch(await renderWithContext(path, { canManageData: false }), /Tambah sekolah/);
});

test('next school ID is prefilled from the complete source even when its highest ID is filtered out', async t => {
  const data = { ...fixtureData, schools: [fixtureData.schools[0],
    { ...fixtureData.schools[0], id: 'SCH0003', name: 'Sekolah Awal', owner: 'Dina' },
    { ...fixtureData.schools[0], id: 'SCH0020', name: 'Sekolah Nomor Tinggi', owner: 'Bima' },
    { ...fixtureData.schools[0], id: 'SCH0009', name: 'Sekolah Tengah', owner: 'Dina' },
  ] };
  const { page, requests } = await openApp(t, { path: '#/schools?search=Sekolah%20Fixture', handlers: {
    '/api/data': route => fulfillJson(route, { data, status: fixtureStatus }),
  } });
  assert.equal(await page.getByText('Sekolah Nomor Tinggi', { exact: true }).count(), 0);
  await page.getByTestId('record-create-schools').click();
  const dialog = page.getByTestId('record-dialog'), id = dialog.getByLabel('ID Sekolah', { exact: true });
  assert.equal(await id.inputValue(), 'SCH0021');
  await dialog.getByLabel('Nama Sekolah', { exact: true }).fill('Sekolah Otomatis');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  const body = requests.find(request => request.path === '/api/records/schools/create').body;
  assert.equal(body.values.id, 'SCH0021');
  assert.equal(body.expectedRevision, revision);
  assert.equal(await id.inputValue(), 'SCH0021', 'a rejected draft keeps its displayed ID');
});

test('marketing owner dropdown uses unique school-source values and preserves the current edit value', async t => {
  const data = { ...fixtureData, schools: [fixtureData.schools[0],
    { ...fixtureData.schools[0], id: 'SCH0001', name: 'Sekolah Bima', owner: 'Bima' },
    { ...fixtureData.schools[0], id: 'SCH0002', name: 'Sekolah Dina', owner: 'Dina' },
    { ...fixtureData.schools[0], id: 'SCH0003', name: 'Sekolah Duplikat Owner', owner: 'Bima' },
    { ...fixtureData.schools[0], id: 'SCH0004', name: 'Sekolah Tanpa Owner', owner: '' },
  ] };
  const { page, requests } = await openApp(t, { handlers: {
    '/api/data': route => fulfillJson(route, { data, status: fixtureStatus }),
  } });
  await page.getByRole('button', { name: 'Ubah sekolah Sekolah Fixture', exact: true }).click();
  const dialog = page.getByTestId('record-dialog'), owner = dialog.getByLabel('Marketing Penanggung Jawab', { exact: true });
  assert.equal(await owner.evaluate(element => element.tagName), 'SELECT');
  assert.deepEqual(await owner.locator('option').evaluateAll(elements => elements.map(element => element.value)), ['', 'Bima', 'Dina', 'Tim Fixture']);
  assert.equal(await owner.inputValue(), 'Tim Fixture');
  await owner.selectOption('Dina');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  const values = requests.find(request => request.path === '/api/records/schools/update').body.values;
  assert.deepEqual(values, { id: 'fixture-school', owner: 'Dina' });
  assert.equal(await owner.inputValue(), 'Dina');
});

test('a freshly loaded source updates the suggested school ID and marketing choices without consuming IDs on cancel', async t => {
  let data = { ...fixtureData, schools: [{ ...fixtureData.schools[0], id: 'SCH0188', owner: 'Tim Lama' }] };
  const { page } = await openApp(t, { handlers: {
    '/api/data': route => fulfillJson(route, { data, status: fixtureStatus }),
  } });
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByTestId('record-create-schools').click();
    assert.equal(await page.getByTestId('record-dialog').getByLabel('ID Sekolah', { exact: true }).inputValue(), 'SCH0189');
    await page.getByTestId('record-dialog').getByRole('button', { name: 'Batal', exact: true }).click();
  }
  data = { ...data, schools: [...data.schools, { ...data.schools[0], id: 'SCH0189', owner: 'Tim Baru' }] };
  await page.reload(); await page.getByTestId('page-schools').waitFor();
  await page.getByTestId('record-create-schools').click();
  const dialog = page.getByTestId('record-dialog');
  assert.equal(await dialog.getByLabel('ID Sekolah', { exact: true }).inputValue(), 'SCH0190');
  assert.deepEqual(await dialog.getByLabel('Marketing Penanggung Jawab', { exact: true }).locator('option').evaluateAll(elements => elements.map(element => element.value)), ['', 'Tim Baru', 'Tim Lama']);
});

test('school create validates locally, posts once while busy and preserves a rejected draft', async t => {
  let held;
  const { page, requests } = await openApp(t, { handlers: {
    '/api/records/schools/create': route => { held = route; },
  } });
  const trigger = page.getByRole('button', { name: 'Tambah sekolah', exact: true });
  await trigger.click({ timeout: 5000 });
  const dialog = page.getByRole('dialog', { name: 'Tambah sekolah', exact: true });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
  const name = dialog.getByLabel('Nama Sekolah', { exact: true });
  assert.equal(await name.getAttribute('aria-invalid'), 'true');
  assert.equal(await name.evaluate(element => element === document.activeElement), true);
  assert.equal(requests.filter(r => r.path.includes('/api/records/')).length, 0);
  await name.fill('Sekolah Draft');
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('dialog form')?.getAttribute('aria-busy') === 'true');
  await dialog.locator('form').evaluate(form => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Keluar', exact: true }).isDisabled(), true);
  await fulfillJson(held, { code: 'VALIDATION_ERROR', message: 'Periksa isian sekolah.', fields: { name: 'Nama sekolah ditolak fixture.' } }, 400);
  await dialog.getByText('Nama sekolah ditolak fixture.', { exact: true }).waitFor();
  assert.equal(await name.inputValue(), 'Sekolah Draft');
  const mutations = requests.filter(r => r.path === '/api/records/schools/create');
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].body.expectedRevision, revision);
  assert.match(mutations[0].body.mutationId, /^[0-9a-f-]{36}$/i);
  assert.equal(mutations[0].body.values.name, 'Sekolah Draft');
  assert.equal(Object.hasOwn(mutations[0].body, 'id'), false);
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
});

test('school edit freezes the exact ID and strips normalized source metadata from the payload', async t => {
  const { page, requests } = await openApp(t, { handlers: {
    '/api/records/schools/update': route => fulfillJson(route, { code: 'VALIDATION_ERROR', message: 'Periksa nama.', fields: { name: 'Nama ditolak fixture.' } }, 400),
  } });
  await page.getByRole('button', { name: 'Ubah sekolah Sekolah Fixture', exact: true }).click({ timeout: 5000 });
  const dialog = page.getByTestId('record-dialog');
  assert.equal(await dialog.getByLabel('ID Sekolah', { exact: true }).isDisabled(), true);
  await dialog.getByLabel('Nama Sekolah', { exact: true }).fill('Nama Draft');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByText('Nama ditolak fixture.', { exact: true }).waitFor();
  const body = requests.find(r => r.path === '/api/records/schools/update').body;
  assert.equal(body.id, 'fixture-school');
  assert.equal(body.values.id, 'fixture-school');
  assert.equal(body.values.name, 'Nama Draft');
  assert.equal(Object.hasOwn(body.values, 'lastVisitDate'), false);
  assert.equal(Object.hasOwn(body.values, 'ownership'), false, 'an unchanged source field/formula must not be targeted by a name edit');
  assert.equal(Object.hasOwn(body.values, 'owner'), false, 'only deliberately changed fields should be posted');
  assert.equal(body.expectedRevision, revision);
});

test('school delete requires explicit confirmation and explains dependencies without discarding the dialog', async t => {
  const { page, requests } = await openApp(t, { handlers: {
    '/api/records/schools/delete': route => fulfillJson(route, { code: 'DEPENDENT_RECORDS', message: 'Sekolah masih memiliki PIC, tier, atau kunjungan.' }, 409),
  } });
  await page.getByRole('button', { name: 'Hapus sekolah Sekolah Fixture', exact: true }).click({ timeout: 5000 });
  const dialog = page.getByRole('dialog', { name: 'Hapus sekolah', exact: true });
  assert.equal(await dialog.getByRole('button', { name: 'Hapus permanen', exact: true }).isDisabled(), true);
  assert.equal(requests.filter(r => r.path.includes('/api/records/')).length, 0);
  await dialog.getByRole('checkbox', { name: 'Saya memahami data ini akan dihapus dari Google Sheets.', exact: true }).check();
  await dialog.getByRole('button', { name: 'Hapus permanen', exact: true }).click();
  await dialog.getByRole('alert').waitFor();
  assert.match(await dialog.getByRole('alert').innerText(), /PIC, tier, atau kunjungan/);
  const mutations = requests.filter(r => r.path === '/api/records/schools/delete');
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].body.id, 'fixture-school');
  assert.equal(Object.hasOwn(mutations[0].body, 'values'), false);
  assert.equal(await dialog.isVisible(), true);
});

test('source conflict preserves the draft and frozen revision until an explicit successful reload', async t => {
  let changed = false, reloadFails = true;
  const { page, requests } = await openApp(t, { handlers: {
    '/api/data': route => fulfillJson(route, { data: fixtureData, status: { ...fixtureStatus, revision: (changed ? 'b' : 'a').repeat(64) } }),
    '/api/sync': route => reloadFails ? fulfillJson(route, { code: 'SHEETS_UNAVAILABLE', message: 'Muat ulang fixture gagal.' }, 503) : fulfillJson(route, { data: fixtureData, status: { ...fixtureStatus, revision: 'b'.repeat(64) } }),
    '/api/records/schools/update': route => fulfillJson(route, { code: 'SOURCE_CHANGED', message: 'Sumber berubah; belum ada penulisan.' }, 409),
  } });
  await page.clock.install();
  await page.getByTestId('record-update-schools').click();
  const dialog = page.getByTestId('record-dialog');
  await dialog.getByLabel('Nama Sekolah', { exact: true }).fill('Draft tidak boleh hilang');
  changed = true;
  await page.clock.fastForward(61000);
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/schools/update').body.expectedRevision, revision);
  assert.equal(await dialog.getByLabel('Nama Sekolah', { exact: true }).inputValue(), 'Draft tidak boleh hilang');
  assert.equal(await dialog.getByTestId('record-submit').isDisabled(), true);
  const reload = dialog.getByRole('button', { name: 'Batalkan perubahan dan muat data terbaru', exact: true });
  await reload.click({ timeout: 5000 });
  await dialog.getByRole('alert').filter({ hasText: 'Muat ulang fixture gagal.' }).waitFor();
  assert.equal(await dialog.getByLabel('Nama Sekolah', { exact: true }).inputValue(), 'Draft tidak boleh hilang');
  reloadFails = false;
  await reload.click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(requests.filter(r => r.path === '/api/records/schools/update').length, 1);
});

test('uncertain write never retries or dismisses its draft before explicit source reload', async t => {
  const { page, requests } = await openApp(t, { handlers: { '/api/records/schools/update': route => route.abort('failed') } });
  await page.getByTestId('record-update-schools').click();
  const dialog = page.getByTestId('record-dialog');
  await dialog.getByLabel('Nama Sekolah', { exact: true }).fill('Draft belum pasti');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.match(await dialog.getByRole('alert').innerText(), /belum dapat dipastikan|Jangan kirim ulang/);
  assert.equal(await dialog.getByTestId('record-submit').isDisabled(), true);
  assert.equal(await dialog.getByRole('button', { name: 'Batal', exact: true }).isDisabled(), true);
  await dialog.locator('form').evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await dialog.getByLabel('Nama Sekolah', { exact: true }).inputValue(), 'Draft belum pasti');
  await dialog.getByRole('button', { name: 'Batalkan perubahan dan muat data terbaru', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(requests.filter(r => r.path === '/api/records/schools/update').length, 1);
});

test('school detail exposes school and PIC management only when authorized', async () => {
  const path = '/src/pages/schools/SchoolDetailPage.jsx';
  const html = await renderWithContext(path, { canManageData: true }, { id: 'fixture-school' });
  assert.ok(html.includes('data-testid="record-create-pics"'), 'PIC create entry point');
  assert.ok(html.includes('data-testid="record-update-pics"'), 'PIC update entry point');
  assert.ok(html.includes('data-testid="record-delete-pics"'), 'PIC delete entry point');
  assert.ok(html.includes('data-testid="record-update-schools"'), 'school detail edit entry point');
  const readOnly = await renderWithContext(path, { canManageData: false }, { id: 'fixture-school' });
  assert.doesNotMatch(readOnly, /data-testid="record-(?:create|update|delete)-/);
});

test('PIC forms keep exact school joins and immutable IDs through rejected create, edit and delete', async t => {
  const { page, requests } = await openApp(t, { path: '#/schools/fixture-school' });
  const dialog = page.getByTestId('record-dialog');
  await page.getByTestId('record-create-pics').click({ timeout: 5000 });
  assert.equal(await dialog.getByLabel('Sekolah', { exact: true }).inputValue(), 'fixture-school');
  await dialog.getByLabel('Nama PIC', { exact: true }).fill('Kontak Draft');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/pics/create').body.values.schoolId, 'fixture-school');
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  await page.getByTestId('record-update-pics').click();
  assert.equal(await dialog.getByLabel('ID PIC', { exact: true }).isDisabled(), true);
  await dialog.getByLabel('Jabatan', { exact: true }).fill('Kepala Sekolah');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/pics/update').body.id, 'fixture-pic');
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  await page.getByTestId('record-delete-pics').click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/pics/delete').body.id, 'fixture-pic');
});

test('tier management renders beside comparisons and school-year history without changing read-only filters', async () => {
  for (const [path, props] of [['/src/pages/tiers/TiersPage.jsx', {}], ['/src/pages/schools/SchoolDetailPage.jsx', { id: 'fixture-school' }]]) {
    const html = await renderWithContext(path, { canManageData: true }, props);
    for (const action of ['create', 'update', 'delete']) assert.ok(html.includes(`data-testid="record-${action}-tiers"`), `${path} ${action}`);
    assert.doesNotMatch(await renderWithContext(path, { canManageData: false }, props), /data-testid="record-(?:create|update|delete)-tiers/);
  }
});

test('tier forms validate year and retain the immutable JSON tuple across create, edit and delete', async t => {
  const { page, requests } = await openApp(t, { path: '#/tiers' });
  const dialog = page.getByTestId('record-dialog');
  await page.getByTestId('record-create-tiers').first().click({ timeout: 5000 });
  await dialog.getByLabel('Sekolah', { exact: true }).selectOption('fixture-school');
  await dialog.getByLabel('Tahun', { exact: true }).fill('26');
  await dialog.getByLabel('Tier', { exact: true }).selectOption('Tier 1');
  await dialog.getByTestId('record-submit').click();
  assert.equal(await dialog.getByLabel('Tahun', { exact: true }).getAttribute('aria-invalid'), 'true');
  assert.equal(requests.filter(r => r.path.includes('/api/records/')).length, 0);
  await dialog.getByLabel('Tahun', { exact: true }).fill('2027');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').filter({ hasText: 'Mutation success' }).waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/tiers/create').body.values.year, 2027);
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  await page.getByTestId('record-update-tiers').click();
  assert.equal(await dialog.getByLabel('Sekolah', { exact: true }).isDisabled(), true);
  assert.equal(await dialog.getByLabel('Tahun', { exact: true }).isDisabled(), true);
  await dialog.getByLabel('Tier', { exact: true }).selectOption('Tier 1');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/tiers/update').body.id, JSON.stringify(['fixture-school', 2026]));
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  await page.getByTestId('record-delete-tiers').click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/tiers/delete').body.id, JSON.stringify(['fixture-school', 2026]));
});

test('visit management renders on its list and school detail only for an approved capability', async () => {
  for (const [path, props] of [['/src/pages/visits/VisitsPage.jsx', {}], ['/src/pages/schools/SchoolDetailPage.jsx', { id: 'fixture-school' }]]) {
    const html = await renderWithContext(path, { canManageData: true }, props);
    for (const action of ['create', 'update', 'delete']) assert.ok(html.includes(`data-testid="record-${action}-visits"`), `${path} ${action}`);
    assert.doesNotMatch(await renderWithContext(path, { canManageData: false }, props), /data-testid="record-(?:create|update|delete)-visits/);
  }
});

test('visit forms post typed activities and preserve identifiers across rejected CRUD requests', async t => {
  const { page, requests } = await openApp(t, { path: '#/visits' });
  const dialog = page.getByTestId('record-dialog');
  await page.getByTestId('record-create-visits').first().click({ timeout: 5000 });
  await dialog.getByLabel('Sekolah', { exact: true }).selectOption('fixture-school');
  await dialog.getByLabel('Tanggal Kunjungan', { exact: true }).fill('2026-11-21');
  await dialog.getByLabel('Kegiatan', { exact: true }).fill('Brosur\nSosialisasi');
  await dialog.getByLabel('Hasil', { exact: true }).fill('=1+1');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  const created = requests.find(r => r.path === '/api/records/visits/create').body.values;
  assert.deepEqual(created.activities, ['Brosur', 'Sosialisasi']);
  assert.equal(created.schoolId, 'fixture-school');
  assert.equal(created.date, '2026-11-21');
  assert.equal(created.result, '=1+1');
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  await page.getByTestId('record-update-visits').first().click();
  assert.equal(await dialog.getByLabel('ID Kunjungan', { exact: true }).isDisabled(), true);
  await dialog.getByLabel('Hasil', { exact: true }).fill('Hasil diperbarui');
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/visits/update').body.id, 'fixture-visit');
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();
  await page.getByTestId('record-delete-visits').first().click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('record-submit').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(requests.find(r => r.path === '/api/records/visits/delete').body.id, 'fixture-visit');
});

test('a pre-write polling response cannot replace the successfully committed source snapshot', async t => {
  let reads = 0, lateRead;
  const fresh = { data: { ...fixtureData, schools: [{ ...fixtureData.schools[0], name: 'Nama sesudah simpan' }] }, status: { ...fixtureStatus, revision: 'b'.repeat(64) } };
  const { page } = await openApp(t, { clock: true, handlers: {
    '/api/data': route => { if (++reads === 1) return fulfillJson(route, { data: fixtureData, status: fixtureStatus }); lateRead = route; },
    '/api/records/schools/update': route => fulfillJson(route, { ok: true, mutation: { entity: 'schools', action: 'update', id: 'fixture-school' }, ...fresh }),
  } });
  const polling = page.waitForRequest(request => new URL(request.url()).pathname === '/api/data');
  await page.clock.fastForward(60001); await polling;
  await page.getByTestId('record-update-schools').click();
  await page.getByTestId('record-dialog').getByLabel('Nama Sekolah', { exact: true }).fill('Nama sesudah simpan');
  await page.getByTestId('record-submit').click();
  await page.getByTestId('record-dialog').waitFor({ state: 'detached' });
  await page.getByText('Nama sesudah simpan', { exact: true }).waitFor();
  const lateResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/data');
  await fulfillJson(lateRead, { data: fixtureData, status: fixtureStatus });
  await (await lateResponse).finished(); await page.clock.runFor(150);
  assert.equal(await page.getByText('Nama sesudah simpan', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Sekolah Fixture', { exact: true }).count(), 0);
});

test('a committed write with failed refresh clears pre-write data and does not crash or report a failed write', async t => {
  const { page, requests } = await openApp(t, { handlers: {
    '/api/records/schools/update': route => fulfillJson(route, { ok: true, mutation: { entity: 'schools', action: 'update', id: 'fixture-school' }, data: null, status: { ...fixtureStatus, revision: null, error: 'Refresh fixture setelah simpan gagal.' } }),
  } });
  await page.getByTestId('record-update-schools').click();
  await page.getByTestId('record-dialog').getByLabel('Nama Sekolah', { exact: true }).fill('Nama tersimpan');
  await page.getByTestId('record-submit').click();
  await page.getByRole('heading', { name: 'Data belum tersedia', exact: true }).waitFor({ timeout: 5000 });
  assert.match(await page.locator('body').innerText(), /berhasil disimpan|sudah tersimpan/i);
  assert.equal(await page.getByTestId('page-schools').count(), 0);
  assert.equal(requests.filter(request => request.path === '/api/records/schools/update').length, 1);
});

test('an unmanageable legacy identifier does not crash the readable school list', async () => {
  const data = { ...fixtureData, schools: [{ ...fixtureData.schools[0], id: 'S'.repeat(121) }] };
  const html = await renderWithContext('/src/pages/schools/SchoolsPage.jsx', { data, canManageData: true });
  assert.match(html, /Sekolah Fixture/);
  assert.match(html, /ID sumber tidak valid/);
  assert.doesNotMatch(html, /data-testid="record-update-schools"/);
});

test('an unchanged edit is rejected locally instead of rewriting existing source cells', async t => {
  const { page, requests } = await openApp(t);
  await page.getByTestId('record-update-schools').click();
  await page.getByTestId('record-submit').click();
  await page.getByTestId('record-dialog').getByRole('alert').filter({ hasText: 'Belum ada perubahan' }).waitFor({ timeout: 5000 });
  assert.equal(requests.filter(request => request.path.includes('/api/records/')).length, 0);
});

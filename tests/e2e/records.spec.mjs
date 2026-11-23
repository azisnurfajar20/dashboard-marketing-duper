import { test, expect } from '@playwright/test';

if (process.env.RECORDS_E2E_FIXTURE !== '1') throw new Error('Use playwright.records.config.mjs; never run CRUD against an operational server.');
const origin = 'http://127.0.0.1:3120';
const password = 'fixture-marketing-CRUD-2026!'; // Deliberately fictional seeded account, never operational.

test.beforeAll(async ({ request, baseURL }) => {
  expect(baseURL).toBe(origin);
  const health = await request.get('/api/health');
  expect(health.ok()).toBeTruthy();
  expect(health.headers()['x-marketing-fixture']).toBe('records-v1');
});

async function save(page, entity, action) {
  const response = page.waitForResponse(result => new URL(result.url()).pathname === `/api/records/${entity}/${action}` && result.request().method() === 'POST');
  await page.getByTestId('record-dialog').getByTestId('record-submit').click();
  const result = await response;
  const body = await result.json();
  expect(result.status(), JSON.stringify(body)).toBe(200);
  expect(body.ok).toBe(true);
  expect(body.status.revision).toMatch(/^[a-f0-9]{64}$/);
  await expect(page.getByTestId('record-dialog')).toHaveCount(0);
  return body;
}
async function remove(page, entity) {
  await page.getByTestId(`record-delete-${entity}`).first().click();
  const dialog = page.getByTestId('record-dialog');
  await expect(dialog.getByTestId('record-submit')).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  return save(page, entity, 'delete');
}
async function snapshot(page) {
  const response = await page.request.get('/api/data');
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}
async function noOverflow(page) {
  const box = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  if (box.scroll > box.client + 1) {
    const elements = await page.evaluate(() => [...document.querySelectorAll('body *')].map(element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      return { tag: element.tagName, class: String(element.className), id: element.id, right: rect.right + window.scrollX, width: rect.width, minWidth: style.minWidth, maxWidth: style.maxWidth, overflowX: style.overflowX, position: style.position };
    }).filter(element => element.right > document.documentElement.clientWidth + 1));
    await test.info().attach('layout-overflow', { body: JSON.stringify(elements, null, 2), contentType: 'application/json' });
  }
  expect(box.scroll).toBeLessThanOrEqual(box.client + 1);
}

test('approved marketing user completes school, PIC, tier and visit CRUD through the real app and fixture writer', async ({ page }, info) => {
  test.setTimeout(150000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const schoolId = 'S2'; // Fictional source starts at S1; the form must suggest its successor.
  const picId = `QP-${info.project.name}`;
  const visitId = `QV-${info.project.name}`;
  await page.goto('/');
  await page.locator('input[type="email"]').fill('marketing@example.invalid');
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await expect(page.getByTestId('page-dashboard')).toBeVisible();
  await page.goto('/#/schools');
  await page.getByTestId('record-create-schools').click();
  let dialog = page.getByTestId('record-dialog');
  await expect(dialog.getByLabel('ID Sekolah', { exact: true })).toHaveValue(schoolId);
  const owner = dialog.getByRole('combobox', { name: 'Marketing Penanggung Jawab', exact: true });
  await expect(owner.locator('option[value="Marketing Fiktif"]')).toHaveCount(1);
  await owner.selectOption('Marketing Fiktif');
  await dialog.getByLabel('Nama Sekolah', { exact: true }).fill(`Sekolah QA ${info.project.name}`);
  await dialog.getByLabel('Daerah', { exact: true }).fill('Wilayah Fiktif QA');
  await dialog.getByLabel('Status Sekolah', { exact: true }).fill('Aktif');
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('school-create-auto-id-and-owner.png') });
  await save(page, 'schools', 'create');
  const createdSchool = (await snapshot(page)).schools.find(row => row.id === schoolId);
  expect(createdSchool?.name).toBe(`Sekolah QA ${info.project.name}`);
  expect(createdSchool?.owner).toBe('Marketing Fiktif');

  await page.goto(`/#/schools/${schoolId}`);
  await page.getByTestId('record-update-schools').click();
  dialog = page.getByTestId('record-dialog');
  await expect(dialog.getByLabel('ID Sekolah', { exact: true })).toBeDisabled();
  await dialog.getByLabel('Nama Sekolah', { exact: true }).fill(`Sekolah QA diperbarui ${info.project.name}`);
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('school-editor.png') });
  await dialog.getByTestId('record-submit').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('school-editor-footer.png') });
  await save(page, 'schools', 'update');
  await expect(page.getByRole('heading', { name: `Sekolah QA diperbarui ${info.project.name}`, exact: true })).toBeVisible();

  await page.getByTestId('record-create-pics').click();
  dialog = page.getByTestId('record-dialog');
  await expect(dialog.getByLabel('Sekolah', { exact: true })).toHaveValue(schoolId);
  await dialog.getByLabel('ID PIC', { exact: true }).fill(picId);
  await dialog.getByLabel('Nama PIC', { exact: true }).fill('PIC Fiktif QA');
  await dialog.getByLabel('Nomor WhatsApp', { exact: true }).fill('08123450000');
  await save(page, 'pics', 'create');
  await page.getByTestId('record-update-pics').click();
  await page.getByTestId('record-dialog').getByLabel('Jabatan', { exact: true }).fill('Guru Fiktif QA');
  await save(page, 'pics', 'update');
  expect((await snapshot(page)).pics.find(row => row.id === picId)?.whatsapp).toBe('08123450000');

  await page.getByTestId('record-create-tiers').first().click();
  dialog = page.getByTestId('record-dialog');
  await dialog.getByLabel('Tahun', { exact: true }).fill('2026');
  await dialog.getByLabel('Tier', { exact: true }).selectOption('Tier 2');
  await save(page, 'tiers', 'create');
  await page.getByTestId('record-update-tiers').click();
  dialog = page.getByTestId('record-dialog');
  await expect(dialog.getByLabel('Sekolah', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('Tahun', { exact: true })).toBeDisabled();
  await dialog.getByLabel('Tier', { exact: true }).selectOption('Tier 1');
  await save(page, 'tiers', 'update');
  expect((await snapshot(page)).tiers.find(row => row.schoolId === schoolId && row.year === 2026)?.tier).toBe('Tier 1');

  await page.getByTestId('record-create-visits').click();
  dialog = page.getByTestId('record-dialog');
  await dialog.getByLabel('ID Kunjungan', { exact: true }).fill(visitId);
  await dialog.getByLabel('Tanggal Kunjungan', { exact: true }).fill('2026-11-21');
  await dialog.getByLabel('Marketing Pelaksana', { exact: true }).fill('Marketing QA Fiktif');
  await dialog.getByLabel('Kegiatan', { exact: true }).fill('Brosur\nSosialisasi');
  await dialog.getByLabel('Hasil', { exact: true }).fill('Hasil kunjungan fiktif');
  await save(page, 'visits', 'create');
  await page.getByTestId('record-update-visits').first().click();
  await page.getByTestId('record-dialog').getByLabel('Hasil', { exact: true }).fill('Hasil diperbarui melalui formulir');
  await save(page, 'visits', 'update');
  expect((await snapshot(page)).visits.find(row => row.id === visitId)?.result).toBe('Hasil diperbarui melalui formulir');
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('school-with-records.png'), fullPage: true });

  await page.getByTestId('record-delete-schools').click();
  dialog = page.getByTestId('record-dialog');
  await dialog.getByRole('checkbox').check();
  const rejected = page.waitForResponse(result => new URL(result.url()).pathname === '/api/records/schools/delete');
  await dialog.getByTestId('record-submit').click();
  expect((await rejected).status()).toBe(409);
  await expect(dialog.getByRole('alert')).toContainText(/PIC|tier|kunjungan|terkait/i);
  expect((await snapshot(page)).schools.some(row => row.id === schoolId)).toBe(true);
  await dialog.getByRole('button', { name: 'Batal', exact: true }).click();

  await remove(page, 'visits');
  await remove(page, 'pics');
  await remove(page, 'tiers');
  await remove(page, 'schools');
  const final = await snapshot(page);
  expect(final.schools.some(row => row.id === schoolId)).toBe(false);
  expect(final.pics.some(row => row.id === picId)).toBe(false);
  expect(final.visits.some(row => row.id === visitId)).toBe(false);
  expect(final.tiers.some(row => row.schoolId === schoolId && row.tier)).toBe(false);
  expect(errors).toEqual([]);
});

test('anonymous requests cannot mutate or enable a demo session on the Sheets fixture', async ({ request }) => {
  const body = { values: { id: 'UNAUTHORIZED', name: 'Tidak boleh tersimpan' }, expectedRevision: 'a'.repeat(64), mutationId: '55555555-5555-4555-8555-555555555555' };
  expect((await request.post('/api/records/schools/create', { headers: { Origin: origin }, data: body })).status()).toBe(401);
  expect((await request.post('/api/auth/demo', { headers: { Origin: origin }, data: {} })).status()).toBe(403);
});

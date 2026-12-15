import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSheets } from './helpers/fake-sheets.mjs';
import { createInventoryService, validateInventory } from '../server/services/google-sheets/inventory.mjs';

const headers = ['Id Barang', 'Nama Barang', 'Kategori', 'Jumlah', 'Satuan', 'Kondisi', 'Lokasi', 'PJ', 'Tanggal Update', 'Keterangan', 'Divisi'];
const values = { nama_barang: 'X-Banner', kategori: 'Media Promosi', divisi: 'Marketing Offline', jumlah: '5', satuan: 'Pcs', kondisi: 'Baik', lokasi: 'Kantor Marketing', penanggung_jawab: 'Azis', keterangan: 'Siap digunakan' };

test('inventory writes existing tab and never reuses deleted IDs', async () => {
  const fake = createFakeSheets({ Inventaris: [headers, ['INV-001']] });
  const service = createInventoryService({ spreadsheetId: 'fixture-records-workbook-2026', sheetsWriteEnabled: true }, { readAuth: fake.sheetsAuth, writeAuth: fake.sheetsAuth });
  let snapshot = await service.list();
  assert.equal(snapshot.records.length, 1);
  const created = await service.mutate({ action: 'create', body: { revision: snapshot.revision, values } });
  assert.equal(created.id, 'INV-002');
  assert.equal(created.records[1].divisi, 'Marketing Offline');
  assert.match(created.records[1].tanggal_update, /^\d{2}\/\d{2}\/\d{4}$/);
  const updated = await service.mutate({ action: 'update', body: { revision: created.revision, id: created.id, values: { ...values, jumlah: '0', divisi: 'Marketing Online' } } });
  assert.equal(updated.records[1].jumlah, '0');
  assert.equal(updated.records[1].divisi, 'Marketing Online');
  const removed = await service.mutate({ action: 'delete', body: { revision: updated.revision, id: created.id } });
  assert.equal(removed.records.length, 1);
  const again = await service.mutate({ action: 'create', body: { revision: removed.revision, values } });
  assert.equal(again.id, 'INV-003');
  assert.deepEqual(Object.keys(fake.getWorkbook()), ['Inventaris']);
  await assert.rejects(() => service.mutate({ action: 'create', body: { revision: snapshot.revision, values } }), { code: 'SOURCE_CHANGED' });
});

test('inventory validates division and nonnegative integer quantity', () => {
  assert.throws(() => validateInventory({ ...values, divisi: 'Other' }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validateInventory({ ...values, jumlah: '-1' }), { code: 'VALIDATION_ERROR' });
  assert.equal(validateInventory(values).jumlah, '5');
});

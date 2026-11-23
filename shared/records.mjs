export const RECORD_ENTITIES = Object.freeze(['schools', 'pics', 'tiers', 'visits']);

export class RecordError extends Error {
  constructor(status, code, message, fields = {}) {
    super(message);
    this.name = 'RecordError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function validEntity(entity) {
  if (!RECORD_ENTITIES.includes(entity)) throw new RecordError(400, 'INVALID_ENTITY', 'Jenis data tidak dikenali.');
}
function literalId(value, field = 'id') {
  if (typeof value !== 'string' || !value || value.length > 120 || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new RecordError(400, 'INVALID_ID', 'ID data tidak valid.', { [field]: 'Gunakan ID asli tanpa spasi tambahan.' });
  }
  return value;
}
function validYear(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1000 || value > 9999) {
    throw new RecordError(400, 'INVALID_YEAR', 'Tahun tier harus empat digit.', { year: 'Masukkan tahun empat digit.' });
  }
  return value;
}

export function getRecordId(entity, record) {
  validEntity(entity);
  if (entity === 'tiers') return JSON.stringify([literalId(record?.schoolId, 'schoolId'), validYear(record?.year)]);
  return literalId(record?.id);
}

export function parseRecordId(entity, id) {
  validEntity(entity);
  if (entity !== 'tiers') return { id: literalId(id) };
  let parts;
  try { parts = JSON.parse(id); } catch { throw new RecordError(400, 'INVALID_ID', 'ID penilaian tier tidak valid.'); }
  if (!Array.isArray(parts) || parts.length !== 2) throw new RecordError(400, 'INVALID_ID', 'ID penilaian tier tidak valid.');
  return { schoolId: literalId(parts[0], 'schoolId'), year: validYear(parts[1]) };
}

const field = (key, label, type = 'text', extra = {}) => Object.freeze({ key, label, type, maxLength: 200, ...extra });
const idField = label => field('id', label, 'text', { immutable: true, auto: true, maxLength: 120 });
const schoolField = extra => field('schoolId', 'Sekolah', 'school', { required: true, maxLength: 120, ...extra });
const definitions = {
  schools: { label: 'sekolah', pluralLabel: 'sekolah', tab: 'Data Sekolah', fields: [
    idField('ID Sekolah'), field('name', 'Nama Sekolah', 'text', { required: true }),
    field('region', 'Daerah'), field('ownership', 'Negeri/Swasta', 'select', { options: ['', 'Negeri', 'Swasta'] }),
    field('owner', 'Marketing Penanggung Jawab', 'select', { optionsFrom: 'schoolOwners' }), field('status', 'Status Sekolah', 'text', { maxLength: 80 }),
  ] },
  pics: { label: 'PIC', pluralLabel: 'PIC', tab: 'Data Pic Sekolah', fields: [
    idField('ID PIC'), schoolField(), field('name', 'Nama PIC', 'text', { required: true }),
    field('position', 'Jabatan'), field('whatsapp', 'Nomor WhatsApp', 'tel', { maxLength: 80 }), field('status', 'Status Kontak', 'text', { maxLength: 80 }),
  ] },
  tiers: { label: 'penilaian tier', pluralLabel: 'penilaian tier', tab: 'Data Tier Sekolah', fields: [
    schoolField({ immutable: true }), field('year', 'Tahun', 'year', { required: true, immutable: true, maxLength: 4 }),
    field('tier', 'Tier', 'select', { required: true, options: ['Tier 1', 'Tier 2', 'Tier 3'], maxLength: 6 }),
  ] },
  visits: { label: 'kunjungan', pluralLabel: 'kunjungan', tab: 'Riwayat Kunjungan', fields: [
    idField('ID Kunjungan'), schoolField(), field('date', 'Tanggal Kunjungan', 'date', { required: true, maxLength: 10 }),
    field('marketer', 'Marketing Pelaksana'), field('activities', 'Kegiatan', 'tags', { maxLength: 2000 }),
    field('pic', 'PIC yang Ditemui'), field('result', 'Hasil', 'textarea', { maxLength: 4000 }),
    field('nextAction', 'Tindak Lanjut', 'textarea', { maxLength: 4000 }),
    field('followUpDate', 'Tanggal Follow-up', 'date', { maxLength: 10 }),
    field('followUpStatus', 'Status Follow-up', 'select', { options: ['', 'Belum Selesai', 'Selesai', 'Dibatalkan'], maxLength: 80 }),
  ] },
};
export const RECORD_DEFINITIONS = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([key, value]) => [key, Object.freeze({ ...value, fields: Object.freeze(value.fields) })])));

function invalidField(key, message) {
  throw new RecordError(400, 'VALIDATION_ERROR', message, { [key]: message });
}

function inputYear(value) {
  return validYear(typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : value);
}
function calendarDate(value, key, label) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.slice(0, 4) === '0000') invalidField(key, `${label} harus berupa tanggal YYYY-MM-DD yang valid.`);
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalidField(key, `${label} tidak valid.`);
  return value;
}

export function validateRecordValues(entity, input, { action = 'create', id, mutationId } = {}) {
  validEntity(entity);
  if (!['create', 'update'].includes(action)) throw new RecordError(400, 'INVALID_ACTION', 'Tindakan data tidak dikenali.');
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new RecordError(400, 'INVALID_VALUES', 'Isi formulir data tidak valid.');
  }
  const definition = RECORD_DEFINITIONS[entity];
  const allowed = new Set(definition.fields.map(item => item.key));
  if (Object.keys(input).some(key => !allowed.has(key))) throw new RecordError(400, 'INVALID_FIELDS', 'Formulir memuat kolom yang tidak diizinkan.');
  const fixed = action === 'update' ? parseRecordId(entity, id) : {};
  const result = { ...fixed };
  if (entity !== 'tiers' && action === 'create') {
    if (input.id !== undefined && input.id !== '') result.id = literalId(input.id);
    else {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(mutationId || '')) {
        throw new RecordError(400, 'INVALID_MUTATION_ID', 'Identitas permintaan tidak valid. Buka ulang formulir.');
      }
      result.id = `${{ schools: 'SCH', pics: 'PIC', visits: 'VIS' }[entity]}-${mutationId}`;
    }
  }
  for (const item of definition.fields) {
    const supplied = Object.hasOwn(input, item.key);
    if (item.immutable && action === 'update') {
      const suppliedValue = item.type === 'year' && supplied ? inputYear(input[item.key]) : input[item.key];
      if (supplied && suppliedValue !== fixed[item.key]) invalidField(item.key, 'ID dan identitas data tidak dapat diganti.');
      continue;
    }
    if (item.key === 'id') continue;
    if (!supplied && action === 'update') continue;
    const raw = input[item.key] ?? '';
    if (item.type === 'year') { result[item.key] = inputYear(raw); continue; }
    if (item.type === 'tags') {
      if (typeof raw !== 'string' && !Array.isArray(raw)) invalidField(item.key, `${item.label} tidak valid.`);
      const items = Array.isArray(raw) ? raw : raw.split(/[,;\n|]/);
      if (items.length > 100 || items.some(value => typeof value !== 'string' || value.length > 200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))) invalidField(item.key, `${item.label} tidak valid atau terlalu panjang.`);
      result[item.key] = [...new Set(items.map(value => value.trim()).filter(Boolean))];
      if (result[item.key].join(', ').length > item.maxLength) invalidField(item.key, `${item.label} terlalu panjang.`);
      continue;
    }
    if (typeof raw !== 'string') invalidField(item.key, `${item.label} harus berupa teks.`);
    const value = raw.trim();
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || value.length > item.maxLength) invalidField(item.key, `${item.label} terlalu panjang atau tidak valid.`);
    if (item.required && !value) invalidField(item.key, `${item.label} wajib diisi.`);
    if (item.type === 'school') { result[item.key] = literalId(raw, item.key); continue; }
    if (item.type === 'date' && value) calendarDate(value, item.key, item.label);
    if ((entity === 'tiers' && item.key === 'tier') || item.key === 'followUpStatus') {
      if (!item.options.includes(value)) invalidField(item.key, `${item.label} tidak dikenali. Pilih nilai yang tersedia.`);
    }
    result[item.key] = value;
  }
  return result;
}

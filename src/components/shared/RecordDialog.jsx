import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { RECORD_DEFINITIONS, getRecordId, validateRecordValues, RecordError } from '../../../shared/records.mjs';
import { useDashboard } from '../../context/DashboardContext.jsx';
import { nextSchoolId, schoolOwnerOptions } from '../../utils/record-options.mjs';
import '../../styles/records.css';

export default function RecordDialog({ editor, onClose }) {
  const { mutateRecord, reloadRecords } = useDashboard();
  const { entity, action, record, revision, schools } = editor;
  const definition = RECORD_DEFINITIONS[entity];
  const deleting = action === 'delete';
  const title = `${deleting ? 'Hapus' : action === 'create' ? 'Tambah' : 'Ubah'} ${definition.label}`;
  const [confirmed, setConfirmed] = useState(false);
  const initialRecord = entity === 'schools' && action === 'create' && (record.id == null || record.id === '')
    ? { ...record, id: nextSchoolId(schools) } : record;
  const originalValues = useRef(Object.fromEntries(definition.fields.map(field => [field.key, Array.isArray(initialRecord[field.key]) ? initialRecord[field.key].join('\n') : initialRecord[field.key] == null ? '' : String(initialRecord[field.key])])));
  const [values, setValues] = useState(originalValues.current);
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState('');
  const dialog = useRef(null), form = useRef(null), alert = useRef(null), pending = useRef(false);
  const mutationId = useRef(crypto.randomUUID());
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element.showModal();
    return () => { element.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const focusError = fields => requestAnimationFrame(() => (form.current?.elements.namedItem(Object.keys(fields)[0]) || alert.current)?.focus());
  const edit = key => event => {
    setValues(previous => ({ ...previous, [key]: event.target.value }));
    setErrors(previous => { const next = { ...previous }; delete next[key]; return next; });
  };
  const close = () => { if (!pending.current && blocked !== 'WRITE_UNCERTAIN') onClose(); };
  const reload = async () => {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    try { await reloadRecords(); onClose(); }
    catch (error) { setMessage(error.message); focusError({}); }
    finally { pending.current = false; setBusy(false); }
  };
  const submit = async event => {
    event.preventDefault();
    if (pending.current || blocked || (deleting && !confirmed)) return;
    const id = action === 'create' ? undefined : getRecordId(entity, record);
    let sanitized;
    try {
      if (!deleting) {
        const changed = action === 'update' ? Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== originalValues.current[key])) : values;
        if (action === 'update' && !Object.keys(changed).length) throw new RecordError(400, 'NO_CHANGES', 'Belum ada perubahan untuk disimpan.');
        sanitized = validateRecordValues(entity, changed, { action, id, mutationId: mutationId.current });
      }
    }
    catch (error) { setErrors(error.fields || {}); setMessage(error.message); focusError(error.fields || {}); return; }
    setBusy(true); pending.current = true; setErrors({}); setMessage('');
    try {
      await mutateRecord(entity, action, { ...(id === undefined ? {} : { id }), ...(deleting ? {} : { values: sanitized }), expectedRevision: revision, mutationId: mutationId.current });
      onClose();
    } catch (error) {
      if (['SOURCE_CHANGED', 'WRITE_UNCERTAIN'].includes(error.code)) setBlocked(error.code);
      setErrors(error.fields || {}); setMessage(error.message); focusError(error.fields || {});
      if (error.code !== 'WRITE_UNCERTAIN') mutationId.current = crypto.randomUUID();
    } finally { pending.current = false; setBusy(false); }
  };
  return <dialog ref={dialog} data-testid="record-dialog" data-entity={entity} data-action={action} className="record-dialog" aria-modal="true" aria-labelledby="record-dialog-title" aria-describedby="record-dialog-description" onCancel={event => { event.preventDefault(); close(); }}>
    <div className="modal-content"><div className="modal-header"><h2 id="record-dialog-title" className="modal-title">{title}</h2><button type="button" className="icon-button" aria-label="Tutup formulir" disabled={busy || blocked === 'WRITE_UNCERTAIN'} onClick={close}><X size={20}/></button></div>
      <p id="record-dialog-description" className="record-description">Perubahan disimpan langsung ke Google Sheets. Isian bertanda wajib harus dilengkapi.</p>
      <form ref={form} onSubmit={submit} noValidate aria-busy={busy}>
        <div className="modal-body">
          {message && <div ref={alert} role="alert" tabIndex={-1} className="alert alert-danger">{message}</div>}
          {blocked && <div className="alert alert-warning" role="note"><p>{blocked === 'WRITE_UNCERTAIN' ? 'Penyimpanan mungkin sudah terjadi. Jangan kirim ulang. Periksa data sumber setelah memuat ulang.' : 'Belum ada penulisan. Draft tidak digabungkan otomatis dengan perubahan sumber.'}</p><p>Memuat ulang akan membatalkan draft ini.</p><button type="button" data-testid="record-reload" className="btn btn-outline-secondary record-conflict-action" disabled={busy} onClick={reload}>Batalkan perubahan dan muat data terbaru</button></div>}
          {deleting ? <div className="record-delete-confirmation"><p>Hapus <strong>{record.name || (entity === 'tiers' ? `${record.schoolId} · ${record.year}` : record.id)}</strong> secara permanen? Tindakan ini tidak dapat dibatalkan dan tidak menghapus data terkait secara otomatis.</p><div className="form-check mt-3"><input id="record-delete-confirm" type="checkbox" className="form-check-input" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)}/><label className="form-check-label" htmlFor="record-delete-confirm">Saya memahami data ini akan dihapus dari Google Sheets.</label></div></div> : <fieldset disabled={busy} className="record-fields">
            {definition.fields.map(field => {
              const id = `record-${field.key}`;
              const immutable = action === 'update' && field.immutable;
              const hint = field.auto ? (immutable ? 'ID tetap dan tidak dapat diubah.' : entity === 'schools' && originalValues.current.id ? 'ID berikutnya dari nomor terbesar pada data sumber yang dimuat. Diperiksa kembali saat disimpan.' : 'Opsional. Kosongkan agar ID dibuat otomatis.') : field.optionsFrom === 'schoolOwners' ? 'Pilihan diambil dari penanggung jawab yang tercatat di Google Sheets.' : field.type === 'tags' ? 'Pisahkan kegiatan dengan baris baru atau koma.' : immutable ? 'Identitas penilaian tetap dan tidak dapat diubah.' : undefined;
              const common = { id, name: field.key, value: values[field.key], onChange: edit(field.key), required: field.required, disabled: immutable, maxLength: field.maxLength, 'aria-invalid': errors[field.key] ? 'true' : undefined, 'aria-describedby': [hint && `${id}-hint`, errors[field.key] && `${id}-error`].filter(Boolean).join(' ') || undefined };
              const options = field.type === 'school' ? schools.map(school => ({ value: school.id, label: `${school.name} · ${school.id}` })) : (field.optionsFrom === 'schoolOwners' ? schoolOwnerOptions(schools) : field.options || []).map(value => ({ value, label: value || 'Belum diisi' }));
              if (['school', 'select'].includes(field.type) && values[field.key] && !options.some(option => option.value === values[field.key])) options.unshift({ value: values[field.key], label: `${values[field.key]} (nilai sumber)` });
              return <div className={`record-field ${['textarea', 'tags'].includes(field.type) ? 'record-field-wide' : ''}`} key={field.key}>
                <label className="form-label" htmlFor={id}>{field.label}</label>{field.required && <span className="record-required" aria-hidden="true">wajib</span>}
                {['school', 'select'].includes(field.type) ? <select {...common} className="form-select"><option value="">{field.required ? 'Pilih…' : 'Belum diisi'}</option>{options.filter(option => option.value !== '').map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : ['textarea', 'tags'].includes(field.type) ? <textarea {...common} className="form-control" rows={3}/> : <input {...common} className="form-control" type={field.type === 'date' ? 'date' : field.type === 'tel' ? 'tel' : 'text'} inputMode={field.type === 'year' ? 'numeric' : undefined}/>}
                {hint && <p className="record-hint" id={`${id}-hint`}>{hint}</p>}
                {errors[field.key] && <p className="invalid-feedback d-block" id={`${id}-error`}>{errors[field.key]}</p>}
              </div>;
            })}
          </fieldset>}
        </div>
        <div className="modal-footer"><button type="button" className="btn btn-outline-secondary" disabled={busy || blocked === 'WRITE_UNCERTAIN'} onClick={close}>Batal</button><button type="submit" data-testid="record-submit" className={`btn ${deleting ? 'btn-danger' : 'btn-primary'}`} disabled={busy || Boolean(blocked) || (deleting && !confirmed)}>{busy ? 'Menyimpan…' : deleting ? 'Hapus permanen' : 'Simpan'}</button></div>
      </form>
    </div>
  </dialog>;
}

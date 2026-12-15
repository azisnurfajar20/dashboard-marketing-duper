import { useEffect, useMemo, useRef, useState } from 'react';
import { PackagePlus, RefreshCw, Eye, Pencil, Trash2, X } from 'lucide-react';
import { api } from '../../services/api/client.js';
import { useDashboard } from '../../context/DashboardContext.jsx';
import PageHeader from '../../components/shared/PageHeader.jsx';
import DataTable from '../../components/shared/DataTable.jsx';
import EmptyState from '../../components/shared/EmptyState.jsx';
import '../../styles/records.css';
import '../../styles/inventory.css';

const editable = [
  ['nama_barang', 'Nama barang'], ['kategori', 'Kategori'], ['divisi', 'Divisi'], ['jumlah', 'Jumlah'],
  ['satuan', 'Satuan'], ['kondisi', 'Kondisi'], ['lokasi', 'Lokasi'], ['penanggung_jawab', 'Penanggung jawab'], ['keterangan', 'Keterangan'],
];
const blank = Object.fromEntries(editable.map(([field]) => [field, '']));
function validate(values) {
  const fields = {};
  for (const [field, label] of editable) {
    const value = String(values[field] ?? '').trim();
    if (!value && field !== 'keterangan') fields[field] = `${label} wajib diisi.`;
    else if (value.length > (field === 'keterangan' ? 1000 : 200)) fields[field] = `${label} terlalu panjang.`;
  }
  if (values.divisi && !['Marketing Offline', 'Marketing Online'].includes(values.divisi)) fields.divisi = 'Pilih divisi yang tersedia.';
  if (!/^(0|[1-9]\d{0,8})$/.test(String(values.jumlah).trim())) fields.jumlah = 'Jumlah harus bilangan bulat yang tidak negatif.';
  return fields;
}

function InventoryDialog({ item, action, revision, onClose, onSaved }) {
  const dialog = useRef(null);
  const [values, setValues] = useState(() => Object.fromEntries(editable.map(([field]) => [field, String(item?.[field] ?? '')])));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const view = action === 'view';
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  async function submit(event) {
    event.preventDefault();
    if (busy || blocked || view || (action === 'delete' && !confirmed)) return;
    const nextErrors = action === 'delete' ? {} : validate(values);
    if (Object.keys(nextErrors).length) { setErrors(nextErrors); setMessage('Periksa kembali isian inventaris.'); return; }
    setBusy(true); setMessage(''); setErrors({});
    try {
      const result = await api.mutateInventory(action, { id: item?.id_barang, revision, ...(action === 'delete' ? {} : { values }) });
      onSaved(result);
    } catch (error) {
      setMessage(error.message);
      setErrors(error.fields || {});
      if (['SOURCE_CHANGED', 'WRITE_UNCERTAIN', 'NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code)) setBlocked(true);
    } finally { setBusy(false); }
  }
  const title = action === 'create' ? 'Tambah barang' : action === 'update' ? 'Edit barang' : action === 'delete' ? 'Hapus barang' : 'Detail barang';
  return <dialog ref={dialog} className="record-dialog" aria-modal="true" aria-labelledby="inventory-dialog-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }}>
    <div className="modal-content"><div className="modal-header"><h2 id="inventory-dialog-title" className="modal-title">{title}</h2><button type="button" className="icon-button" aria-label="Tutup" disabled={busy} onClick={onClose}><X size={20}/></button></div>
      <p className="record-description">{action === 'create' ? 'ID barang dan tanggal update diisi otomatis saat disimpan.' : `ID barang: ${item.id_barang}`}</p>
      <form onSubmit={submit} noValidate><div className="modal-body">
        {message && <div role="alert" className="alert alert-danger">{message}</div>}
        {blocked && <p className="alert alert-warning">Muat ulang inventaris sebelum mencoba lagi. Jika koneksi terputus saat menyimpan, periksa Google Sheets terlebih dahulu.</p>}
        {action === 'delete' ? <><p>Hapus <strong>{item.nama_barang || item.id_barang}</strong> dari Google Sheets?</p><label className="form-check"><input className="form-check-input" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/> <span className="form-check-label">Saya memahami data barang akan dihapus.</span></label></> : <fieldset className="record-fields" disabled={busy || view}>
          {view && <div className="record-field"><label className="form-label">ID barang</label><p>{item.id_barang}</p></div>}
          {editable.map(([field, label]) => <div key={field} className={`record-field ${field === 'keterangan' ? 'record-field-wide' : ''}`}><label className="form-label" htmlFor={`inventory-${field}`}>{label}</label>{field !== 'keterangan' && !view && <span className="record-required">wajib</span>}
            {field === 'divisi' ? <select id={`inventory-${field}`} className="form-select" value={values[field]} onChange={event => setValues({ ...values, [field]: event.target.value })}><option value="">Pilih divisi</option><option>Marketing Offline</option><option>Marketing Online</option></select> : field === 'keterangan' ? <textarea id={`inventory-${field}`} className="form-control" rows="3" maxLength="1000" value={values[field]} onChange={event => setValues({ ...values, [field]: event.target.value })}/> : <input id={`inventory-${field}`} className="form-control" type={field === 'jumlah' ? 'number' : 'text'} min={field === 'jumlah' ? 0 : undefined} step={field === 'jumlah' ? 1 : undefined} maxLength="200" value={values[field]} onChange={event => setValues({ ...values, [field]: event.target.value })}/>}
            {errors[field] && <p className="invalid-feedback d-block">{errors[field]}</p>}
          </div>)}
          {view && <div className="record-field"><label className="form-label">Tanggal update</label><p>{item.tanggal_update || '—'}</p></div>}
        </fieldset>}
      </div><div className="modal-footer"><button type="button" className="btn btn-outline-secondary" disabled={busy} onClick={onClose}>{view ? 'Tutup' : 'Batal'}</button>{!view && <button type="submit" className={`btn ${action === 'delete' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || blocked || (action === 'delete' && !confirmed)}>{busy ? 'Menyimpan…' : action === 'delete' ? 'Hapus barang' : 'Simpan ke Google Sheets'}</button>}</div></form>
    </div>
  </dialog>;
}

export default function InventoryPage() {
  const { canManageData, status } = useDashboard();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [division, setDivision] = useState('');
  const [editor, setEditor] = useState(null);
  const [notice, setNotice] = useState('');
  async function load() {
    setLoading(true); setError('');
    try { setData(await api.inventory()); }
    catch (issue) { setError(issue.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { if (status?.mode === 'sheets') load(); }, [status?.mode]);
  const filtered = useMemo(() => (data?.records || []).filter(item => (!division || item.divisi === division) && (!search || Object.values(item).some(value => String(value).toLowerCase().includes(search.toLowerCase())))), [data, search, division]);
  const actions = item => <div className="record-actions"><button className="btn btn-outline-secondary" onClick={() => setEditor({ action: 'view', item })}><Eye size={14}/> Lihat</button>{canManageData && <><button className="btn btn-outline-secondary" onClick={() => setEditor({ action: 'update', item })}><Pencil size={14}/> Edit</button><button className="btn btn-outline-danger" onClick={() => setEditor({ action: 'delete', item })}><Trash2 size={14}/> Hapus</button></>}</div>;
  const columns = [['id_barang', 'ID'], ['nama_barang', 'Nama barang'], ['kategori', 'Kategori'], ['divisi', 'Divisi'], ['jumlah', 'Jumlah'], ['satuan', 'Satuan'], ['kondisi', 'Kondisi'], ['lokasi', 'Lokasi'], ['penanggung_jawab', 'Penanggung jawab'], ['tanggal_update', 'Tanggal update'], ['keterangan', 'Keterangan']].map(([key, label]) => ({ key, label }));
  columns.push({ key: 'actions', label: 'Aksi', render: actions });
  return <div className="inventory-page"><PageHeader title="Inventaris Barang" eyebrow="PENGELOLAAN" description="Kelola barang marketing yang tersimpan di Google Sheets." refresh={false}>{canManageData && data && <button className="btn btn-primary" onClick={() => setEditor({ action: 'create', item: blank })}><PackagePlus size={16}/> Tambah barang</button>}<button className="btn btn-white" onClick={load} disabled={loading}><RefreshCw size={16} className={loading ? 'spin' : ''}/> Perbarui</button></PageHeader>
    {notice && <div className="alert alert-success" role="status">{notice}</div>}
    {error && <div className="alert alert-danger" role="alert">{error}</div>}
    {status?.mode !== 'sheets' ? <div className="alert alert-warning">Inventaris tersedia saat sumber Google Sheets aktif.</div> : <>
      <div className="filter-card inventory-filters"><div><label className="form-label" htmlFor="inventory-search">Cari barang</label><input id="inventory-search" type="search" className="form-control" value={search} onChange={event => setSearch(event.target.value)} placeholder="ID, nama, kategori, lokasi…"/></div><div><label className="form-label" htmlFor="inventory-division">Divisi</label><select id="inventory-division" className="form-select" value={division} onChange={event => setDivision(event.target.value)}><option value="">Semua divisi</option><option>Marketing Offline</option><option>Marketing Online</option></select></div></div>
      <section className="surface-card"><div className="table-toolbar"><div><h2>Daftar barang <span className="count-pill">{filtered.length}</span></h2><p>Data langsung dari tab Inventaris.</p></div></div>{loading && !data ? <p className="inventory-loading">Memuat inventaris…</p> : <DataTable caption="Daftar inventaris barang marketing" rowKey="id_barang" columns={columns} rows={filtered} empty={<EmptyState title="Belum ada barang sesuai filter" description="Coba kata pencarian atau divisi lain."/>}/>}</section>
    </>}
    {editor && <InventoryDialog key={`${editor.action}-${editor.item.id_barang || 'new'}`} {...editor} revision={data.revision} onClose={() => setEditor(null)} onSaved={result => { setEditor(null); setNotice('Perubahan inventaris berhasil disimpan ke Google Sheets.'); if (result.refreshRequired) { setData(null); load(); } else setData(result); }}/ >}
  </div>;
}

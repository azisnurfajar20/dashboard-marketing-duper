import { Plus, Pencil, Trash2 } from 'lucide-react';
import { RECORD_DEFINITIONS, getRecordId, RecordError } from '../../../shared/records.mjs';
import { useDashboard } from '../../context/DashboardContext.jsx';
import '../../styles/records.css';

export function CreateRecordButton({ entity, label, values = {} }) {
  const { canManageData, openRecord, recordBusy, syncing } = useDashboard();
  if (!canManageData) return null;
  return <button type="button" data-testid={`record-create-${entity}`} className="btn btn-primary" onClick={() => openRecord(entity, 'create', values)} disabled={recordBusy || syncing}><Plus size={16}/>{label}</button>;
}

export function TierRecordActions({ schoolId, year }) {
  const { data } = useDashboard();
  const record = data.tiers.find(item => item.schoolId === schoolId && item.year === year);
  return record && (record.tier || record.invalid)
    ? <RecordActions entity="tiers" record={record} label={`${schoolId} · ${year}`}/>
    : <CreateRecordButton entity="tiers" label={`Beri tier ${year}`} values={{ schoolId, year }}/>;
}

export function RecordActions({ entity, record, label }) {
  const { canManageData, openRecord, recordBusy, syncing } = useDashboard();
  if (!canManageData) return null;
  const name = `${RECORD_DEFINITIONS[entity].label} ${label || record.name || record.id || record.year}`;
  let recordId;
  try { recordId = getRecordId(entity, record); }
  catch (error) {
    if (!(error instanceof RecordError)) throw error;
    return <span className="small text-muted" role="note">ID sumber tidak valid untuk dikelola. Data tetap dapat dibaca.</span>;
  }
  return <div className="record-actions" role="group" aria-label={`Kelola ${name}`}>
    <button type="button" data-testid={`record-update-${entity}`} data-record-id={recordId} className="btn btn-outline-secondary" aria-label={`Ubah ${name}`} onClick={() => openRecord(entity, 'update', record)} disabled={recordBusy || syncing}><Pencil size={13}/>Ubah</button>
    <button type="button" data-testid={`record-delete-${entity}`} data-record-id={recordId} className="btn btn-outline-danger" aria-label={`Hapus ${name}`} onClick={() => openRecord(entity, 'delete', record)} disabled={recordBusy || syncing}><Trash2 size={13}/>Hapus</button>
  </div>;
}

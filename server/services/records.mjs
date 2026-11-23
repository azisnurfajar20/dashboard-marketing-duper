import { createHash, randomUUID } from 'node:crypto';
import { RecordError, RECORD_ENTITIES, parseRecordId, validateRecordValues } from '../../shared/records.mjs';
import { planRecordMutation } from './google-sheets/records.mjs';
import { runWithRequestBudget, withinBudget, withReservedTime, requireTime, ARM_RESERVE_MS, DISPATCH_RESERVE_MS } from './deadline.mjs';

export const canManageRecords = (config, req) => Boolean(req.user && req.session?.auth?.type === 'approved' && config.mode === 'sheets' && config.sheetsWriteEnabled);
const digest = value => createHash('sha256').update(value).digest('hex');
const uncertain = () => new RecordError(503, 'WRITE_UNCERTAIN', 'Hasil perubahan belum dapat dipastikan. Jangan kirim ulang; muat data terbaru dan hubungi administrator.');
export const recordFailure = error => ({ message: error.message, code: error.code, ...(Object.keys(error.fields || {}).length ? { fields: error.fields } : {}) });

export function createRecordsService({ coordination, writer, sync }) {
  const expired = () => new RecordError(503, 'REQUEST_DEADLINE', 'Waktu permintaan tidak cukup. Tidak ada perubahan dikirim; muat ulang data lalu coba lagi.');
  async function refreshed() {
    try { return await withinBudget(signal => sync.forceRefresh({ signal }), { timeoutMs: 1000, reserveMs: 1000 }); }
    catch { sync.invalidate(); return sync.snapshot(); }
  }
  return {
    async mutate({ entity, action, body, actor }) {
      return runWithRequestBudget(async () => {
        if (!RECORD_ENTITIES.includes(entity)) throw new RecordError(400, 'INVALID_ENTITY', 'Jenis data tidak dikenali.');
        if (!['create', 'update', 'delete'].includes(action)) throw new RecordError(400, 'INVALID_ACTION', 'Tindakan tidak dikenali.');
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['id','values','expectedRevision','mutationId'].includes(key))) throw new RecordError(400, 'INVALID_REQUEST', 'Permintaan perubahan tidak valid.');
        const { mutationId, expectedRevision, id } = body;
        if (typeof mutationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(mutationId)) throw new RecordError(400, 'INVALID_MUTATION_ID', 'Identitas permintaan tidak valid. Buka ulang formulir.');
        if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) throw new RecordError(400, 'INVALID_REVISION', 'Versi sumber tidak valid. Muat data terbaru.');
        if (action !== 'create') parseRecordId(entity, id);
        const values = action === 'delete' ? {} : validateRecordValues(entity, body.values, { action, id, mutationId });
        const payload = digest(JSON.stringify({ entity, action, id: id ?? null, expectedRevision, values }));
        const token = randomUUID();
        let acquired;
        try { acquired = await withReservedTime(ARM_RESERVE_MS, () => coordination.begin({ mutationId, payload, actor: digest(actor), token })); } catch (error) {
          if (error.code === 'REQUEST_DEADLINE') throw expired();
          if (error instanceof RecordError) throw error;
          throw new RecordError(503, 'COORDINATION_UNAVAILABLE', 'Koordinasi perubahan tidak tersedia. Tidak ada perubahan dikirim. Hubungi administrator.');
        }
        if (acquired.state === 'conflict') throw new RecordError(409, 'MUTATION_REUSED', 'Identitas permintaan sudah digunakan untuk perubahan lain.');
        if (acquired.state === 'committed') return { ok: true, mutation: acquired.result.mutation, ...await refreshed() };
        if (acquired.state === 'rejected') throw new RecordError(acquired.result.status, acquired.result.code, acquired.result.message, acquired.result.fields);
        if (acquired.state === 'uncertain') throw uncertain();
        if (acquired.state !== 'acquired') throw new RecordError(409, 'SOURCE_BUSY', 'Sumber sedang diubah. Tunggu lalu muat data terbaru.');
        let dispatched = false, plan;
        try {
          const source = await withReservedTime(ARM_RESERVE_MS, () => writer.inspect());
          if (digest(JSON.stringify(source.workbook)) !== expectedRevision) throw new RecordError(409, 'SOURCE_CHANGED', 'Sumber telah berubah. Batalkan perubahan dan muat data terbaru.');
          plan = planRecordMutation(source, { entity, action, values, id });
          requireTime(DISPATCH_RESERVE_MS);
          dispatched = true;
          // Business cells, durable receipt and owned lock release commit together.
          await coordination.finish(acquired, { state: 'committed', result: { mutation: plan.mutation } }, plan.requests);
        } catch (error) {
          const safe = dispatched ? (error instanceof RecordError ? error : uncertain()) : error.code === 'REQUEST_DEADLINE' ? expired() : error instanceof RecordError ? error : new RecordError(503, 'COORDINATION_UNAVAILABLE', 'Perubahan tidak dapat diproses. Tidak ada perubahan dikirim.');
          // An ambiguous dispatch can still commit later: never unlock it, even
          // for an identical UUID or after time has passed. A replay may read the
          // atomic receipt if the original batch actually committed.
          if (!dispatched || safe.code === 'WRITE_REJECTED') await coordination.finish(acquired, { state: 'rejected', result: { status: safe.status, ...recordFailure(safe) } }).catch(() => {});
          sync.invalidate();
          throw safe;
        }
        return { ok: true, mutation: plan.mutation, ...await refreshed() };
      });
    },
  };
}

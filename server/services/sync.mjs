import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { normalizeWorkbook } from '../../shared/data.mjs';
import { withinBudget } from './deadline.mjs';

const validData = (data) => data && ['schools', 'pics', 'tiers', 'visits', 'years', 'issues'].every((key) => Array.isArray(data[key])) && data.hasFatalIssues === false;

export async function createSyncService({ mode, spreadsheetId = '', cacheDir, workbookLoader, normalizer = normalizeWorkbook, now = () => new Date(), intervalMs = 300000, freshness }) {
  const identity = { mode, spreadsheetId: mode === 'sheets' ? spreadsheetId : 'fictional-demo-v1' };
  const namespace = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const filename = path.join(cacheDir, `${namespace}.json`);
  const status = {
    mode, connection: mode === 'demo' ? 'demo' : 'not_configured',
    lastSuccessAt: null, lastAttemptAt: null, error: null,
    spreadsheetUrl: mode === 'sheets' ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : null,
    nextSyncAt: null, issues: [], revision: null,
  };
  let data = null;
  let pending = null;
  let timer = null;
  let closed = false;
  let generation = 0;
  let sourceGeneration = null;
  let pendingController;
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  try {
    const cached = JSON.parse(await readFile(filename, 'utf8'));
    if (cached.version === 1 && JSON.stringify(cached.identity) === JSON.stringify(identity) && validData(cached.data) && Number.isFinite(Date.parse(cached.lastSuccessAt))) {
      data = cached.data;
      status.lastSuccessAt = cached.lastSuccessAt;
      status.issues = data.issues;
      status.connection = mode === 'demo' ? 'demo' : 'error';
      if (mode === 'sheets') status.error = 'Data cache terakhir tersedia; koneksi belum diverifikasi pada proses ini.';
    }
  } catch { /* Missing/corrupt cache never creates an invented empty dataset. */ }
  const snapshot = () => structuredClone({ data, status });
  function invalidate() {
    generation++;
    pendingController?.abort();
    data = null;
    status.revision = null;
    status.lastSuccessAt = null;
    status.lastAttemptAt = null;
    status.issues = [];
    status.connection = 'error';
    status.error = 'Versi sumber belum dapat diverifikasi. Muat ulang data; perubahan yang belum pasti memerlukan pemeriksaan administrator.';
    void rm(filename, { force: true }).catch(() => {});
  }
  async function checkFreshness(options = {}) {
    if (!freshness) return true;
    try {
      const latest = await freshness(options);
      options.signal?.throwIfAborted();
      if (!latest || !/^(0|[1-9][0-9]*)$/.test(latest.generation) || typeof latest.blocked !== 'boolean') throw new Error('INVALID_FRESHNESS');
      if (sourceGeneration !== latest.generation) { invalidate(); sourceGeneration = latest.generation; }
      if (latest.blocked) { invalidate(); return false; }
      return true;
    } catch { invalidate(); return false; }
  }
  async function sync(options = {}) {
    if (!await checkFreshness(options)) return snapshot();
    if (pending) return pending;
    if (closed) return snapshot();
    const currentGeneration = generation;
    pendingController = new AbortController();
    const parent = options.signal ? AbortSignal.any([options.signal, pendingController.signal]) : pendingController.signal;
    pending = (async () => {
      status.lastAttemptAt = now().toISOString();
      try {
        await withinBudget(async signal => {
        const workbook = await workbookLoader({ signal });
        signal.throwIfAborted();
        const candidate = await normalizer(workbook);
        signal.throwIfAborted();
        // Bracket the source read: another process can arm/commit while it is in flight.
        if (!await checkFreshness({ signal })) return snapshot();
        if (generation !== currentGeneration) return snapshot();
        status.issues = Array.isArray(candidate?.issues) ? candidate.issues : [];
        if (candidate?.hasFatalIssues) {
          status.connection = 'error';
          status.error = 'Kolom atau tab wajib tidak tersedia. Data terakhir yang valid dipertahankan; perbaiki sumber lalu sinkronkan kembali.';
          return snapshot();
        }
        if (!validData(candidate)) throw new Error('INVALID_NORMALIZED_DATA');
        const succeeded = now().toISOString();
        const temporary = `${filename}.${randomBytes(12).toString('hex')}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify({ version: 1, identity, data: candidate, lastSuccessAt: succeeded }), { mode: 0o600, flag: 'wx' });
          if (generation === currentGeneration && !signal.aborted) await rename(temporary, filename);
        } catch { /* A cache failure does not undo a successful source read. */ }
        finally { await rm(temporary, { force: true }).catch(() => {}); }
        if (!await checkFreshness({ signal })) return snapshot();
        if (generation !== currentGeneration) return snapshot();
        status.revision = createHash('sha256').update(JSON.stringify(workbook)).digest('hex');
        data = candidate;
        status.lastSuccessAt = succeeded;
        status.error = null;
        status.connection = mode === 'demo' ? 'demo' : 'connected';
        }, { timeoutMs: 30000, signal: parent });
      } catch {
        if (generation !== currentGeneration) return snapshot();
        status.connection = 'error';
        status.error = 'Sinkronisasi tidak berhasil. Periksa akses spreadsheet, kredensial server, dan koneksi. Data terakhir yang valid tetap ditampilkan jika tersedia.';
      }
      return snapshot();
    })();
    try { return await pending; } finally { pending = null; pendingController = null; }
  }
  async function forceRefresh(options = {}) {
    invalidate();
    // Do not join an earlier read or let it publish/cache a pre-write snapshot.
    if (pending) await pending.catch(() => {});
    await rm(filename, { force: true }).catch(() => {});
    return sync(options);
  }
  function start() {
    if (timer || closed) return;
    status.nextSyncAt = new Date(now().getTime() + intervalMs).toISOString();
    timer = setInterval(() => {
      status.nextSyncAt = new Date(now().getTime() + intervalMs).toISOString();
      void sync();
    }, intervalMs);
    timer.unref?.();
  }
  async function stop() {
    closed = true;
    pendingController?.abort();
    if (timer) clearInterval(timer);
    timer = null;
    status.nextSyncAt = null;
    if (pending) await pending;
  }
  return { snapshot, sync, forceRefresh, invalidate, checkFreshness, start, stop, isSyncing: () => Boolean(pending) };
}

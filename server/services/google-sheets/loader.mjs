import { GoogleAuth } from 'google-auth-library';
import { setTimeout as wait } from 'node:timers/promises';
import { readGoogleJson, checkGoogleStatus } from './response.mjs';
import { withinBudget, GOOGLE_CALL_MS } from '../deadline.mjs';

export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
export const SHEET_TABS = Object.freeze(['Data Sekolah', 'Data Pic Sekolah', 'Data Tier Sekolah', 'Riwayat Kunjungan']);

function transient(error) {
  const status = Number(error?.response?.status || 0);
  return status === 429 || status >= 500 || ['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'ENOTFOUND'].includes(error?.code) || ['AbortError', 'TimeoutError'].includes(error?.name);
}

export function createGoogleSheetsLoader(config, { auth, credentials, timeoutMs = GOOGLE_CALL_MS, maxAttempts = 3, sleep = wait } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000 || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) throw new Error('Invalid Google read limits.');
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(config.spreadsheetId || '')) throw new Error('GOOGLE_SPREADSHEET_ID is invalid.');
  const google = auth || new GoogleAuth({
    ...(credentials ? { credentials } : { keyFile: config.serviceAccountFile }),
    scopes: [SHEETS_SCOPE],
    clientOptions: { transporterOptions: { timeout: timeoutMs, retry: false } },
  });
  const endpoint = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${config.spreadsheetId}/values:batchGet`);
  for (const tab of SHEET_TABS) endpoint.searchParams.append('ranges', `'${tab}'`);
  endpoint.searchParams.set('majorDimension', 'ROWS');
  endpoint.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
  endpoint.searchParams.set('dateTimeRenderOption', 'SERIAL_NUMBER');
  let clientPromise;
  return async ({ signal: parent } = {}) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const response = await withinBudget(async (signal, timeout) => {
          clientPromise ||= google.getClient();
          const client = await clientPromise;
          signal.throwIfAborted();
          const response = await client.request({ url: endpoint.href, method: 'GET', timeout, signal, retry: false, maxRedirects: 0, responseType: 'stream', validateStatus: () => true });
          checkGoogleStatus(response);
          return { data: await readGoogleJson(response.data, signal) };
        }, { timeoutMs, signal: parent });
        const ranges = response.data?.valueRanges;
        if (!Array.isArray(ranges) || ranges.length !== SHEET_TABS.length) throw new Error('INVALID_RESPONSE');
        return Object.fromEntries(SHEET_TABS.map((tab, index) => [tab, Array.isArray(ranges[index].values) ? ranges[index].values : []]));
      } catch (error) {
        clientPromise = null;
        if (attempt + 1 < maxAttempts && transient(error) && !parent?.aborted) {
          const backoff = 250 * 2 ** attempt + Math.floor(Math.random() * 100);
          await withinBudget(() => sleep(backoff), { timeoutMs: backoff + 100, signal: parent }); continue;
        }
        // Never propagate API bodies, request headers, tokens, key paths or response secrets.
        throw new Error('Google Sheets tidak dapat dibaca. Periksa akses dan kredensial pada server.');
      }
    }
  };
}

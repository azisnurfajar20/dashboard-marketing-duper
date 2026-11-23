import { GoogleAuth } from 'google-auth-library';
import { readGoogleJson, checkGoogleStatus } from './response.mjs';
import { withinBudget, GOOGLE_CALL_MS } from '../deadline.mjs';

export function createSheetsClient(config, { auth, credentials, scope, timeoutMs = GOOGLE_CALL_MS } = {}) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(config.spreadsheetId || '')) throw new Error('GOOGLE_SPREADSHEET_ID is invalid.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000) throw new Error('Invalid Google limits.');
  const google = auth || new GoogleAuth({ ...(credentials ? { credentials } : { keyFile: config.serviceAccountFile }), scopes: [scope], clientOptions: { transporterOptions: { timeout: timeoutMs, retry: false } } });
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${config.spreadsheetId}`;
  let clientPromise;
  async function request(url, { method = 'GET', data, signal: parent } = {}) {
    return withinBudget(async (signal, timeout) => {
      clientPromise ||= google.getClient();
      const client = await clientPromise;
      signal.throwIfAborted();
      const response = await client.request({ url, method, ...(data ? { data } : {}), timeout, signal, retry: false, maxRedirects: 0, responseType: 'stream', validateStatus: () => true });
      checkGoogleStatus(response);
      return { data: await readGoogleJson(response.data, signal) };
    }, { timeoutMs, signal: parent });
  }
  return { base, request };
}

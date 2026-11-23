import { GoogleAuth } from 'google-auth-library';
import { RecordError } from '../../../shared/records.mjs';
import { SHEET_TABS } from './loader.mjs';
import { readGoogleJson, checkGoogleStatus } from './response.mjs';
import { withinBudget, GOOGLE_CALL_MS } from '../deadline.mjs';

export const SHEETS_WRITE_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

export function createGoogleSheetsWriter(config, { auth, credentials, timeoutMs = GOOGLE_CALL_MS } = {}) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(config.spreadsheetId || '')) throw new Error('GOOGLE_SPREADSHEET_ID is invalid.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000) throw new Error('Invalid Google write limits.');
  const google = auth || new GoogleAuth({ ...(credentials ? { credentials } : { keyFile: config.serviceAccountFile }), scopes: [SHEETS_WRITE_SCOPE], clientOptions: { transporterOptions: { timeout: timeoutMs, retry: false } } });
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${config.spreadsheetId}`;
  let clientPromise;
  async function request(url, { method = 'GET', data } = {}) {
    return withinBudget(async (signal, timeout) => {
      clientPromise ||= google.getClient();
      const client = await clientPromise;
      signal.throwIfAborted();
      const response = await client.request({ url, method, ...(data ? { data } : {}), timeout, signal, retry: false, maxRedirects: 0, responseType: 'stream', validateStatus: () => true });
      checkGoogleStatus(response);
      return { data: await readGoogleJson(response.data, signal) };
    }, { timeoutMs });
  }
  return {
    async inspect() {
      try {
        const metadataUrl = new URL(base);
        metadataUrl.searchParams.set('fields', 'sheets(properties(sheetId,title,sheetType,gridProperties(rowCount,columnCount)))');
        const metadata = (await request(metadataUrl.href)).data?.sheets;
        if (!Array.isArray(metadata) || SHEET_TABS.some(tab => metadata.filter(sheet => sheet.properties?.title === tab).length !== 1)) throw new Error('INVALID_METADATA');
        const gridUrl = new URL(base);
        gridUrl.searchParams.set('fields', 'sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue))))');
        for (const tab of SHEET_TABS) gridUrl.searchParams.append('ranges', `'${tab}'`);
        const grids = (await request(gridUrl.href)).data?.sheets;
        if (!Array.isArray(grids) || SHEET_TABS.some(tab => grids.filter(sheet => sheet.properties?.title === tab).length !== 1)) throw new Error('INVALID_GRID');
        const cells = {};
        for (const sheet of grids) {
          const rows = cells[sheet.properties.title] = [];
          for (const block of sheet.data || []) {
            (block.rowData || []).forEach((row, r) => {
              const target = rows[(block.startRow || 0) + r] ||= [];
              (row.values || []).forEach((cell, c) => { target[(block.startColumn || 0) + c] = cell.userEnteredValue || {}; });
            });
          }
        }
        const rawUrl = new URL(`${base}/values:batchGet`);
        for (const tab of SHEET_TABS) rawUrl.searchParams.append('ranges', `'${tab}'`);
        rawUrl.searchParams.set('majorDimension', 'ROWS');
        rawUrl.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
        rawUrl.searchParams.set('dateTimeRenderOption', 'SERIAL_NUMBER');
        const ranges = (await request(rawUrl.href)).data?.valueRanges;
        if (!Array.isArray(ranges) || ranges.length !== SHEET_TABS.length) throw new Error('INVALID_WORKBOOK');
        const workbook = Object.fromEntries(SHEET_TABS.map((tab, index) => [tab, ranges[index].values || []]));
        return { workbook, metadata, cells };
      } catch { throw new RecordError(503, 'SOURCE_UNAVAILABLE', 'Sumber spreadsheet tidak dapat diperiksa. Tidak ada perubahan dikirim.'); }
    },
    async batchUpdate(requests) {
      try {
        await request(`${base}:batchUpdate`, { method: 'POST', data: { requests, includeSpreadsheetInResponse: false } });
      } catch (error) {
        const status = Number(error?.response?.status || 0);
        if (status >= 400 && status < 500) throw new RecordError(503, 'WRITE_REJECTED', 'Google menolak perubahan. Periksa izin Editor dan pengaturan spreadsheet pada server.');
        throw new RecordError(503, 'WRITE_UNCERTAIN', 'Hasil perubahan belum dapat dipastikan. Jangan kirim ulang; muat data terbaru dan hubungi administrator.');
      }
    },
  };
}

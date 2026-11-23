import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

// A sequential, atomic Google batch: validate on a clone, publish all-or-none.
// Metadata filters intersect ALL fields; duplicate IDs reject the entire batch.
export function createFakeSheets(initial) {
  let workbook = structuredClone(initial), cells = {}, developerMetadata = [], technical = [];
  let readFailure = false, nextWriteFailure = null, failRefresh = false;
  let batchCount = 0, controlBatchCount = 0, rawReads = 0;
  const calls = [], tabs = Object.keys(workbook);
  const metadata = () => [...tabs.map((title, sheetId) => ({ properties: { title, sheetId, sheetType: 'GRID', gridProperties: { rowCount: 1000, columnCount: 30 } } })), ...technical.map(({ properties }) => ({ properties }))];
  const workbookLoader = async () => { rawReads++; if (readFailure) throw new Error('Fixture source unavailable'); return structuredClone(workbook); };
  const fail = message => { throw Object.assign(new Error(message), { response: { status: 400 } }); };
  const requestSheets = async options => {
    options.signal?.throwIfAborted();
    const url = new URL(options.url);
    assert.equal(url.origin, 'https://sheets.googleapis.com');
    assert.match(url.pathname, /^\/v4\/spreadsheets\/fixture-records-workbook-2026/);
    calls.push({ method: options.method, url: options.url, data: structuredClone(options.data) });
    if (options.method === 'GET') {
      assert.ok(!/\/developerMetadata\//.test(url.pathname), 'Readonly freshness must use spreadsheets.get');
      if (readFailure) throw new Error('Fixture source unavailable');
      if (url.pathname.endsWith('/values:batchGet')) {
        return { data: { valueRanges: url.searchParams.getAll('ranges').map(range => {
          const title = range.replace(/^'/, '').replace(/'(?:!.*)?$/, '');
          if (tabs.includes(title)) { rawReads++; return { values: structuredClone(workbook[title]) }; }
          const sheet = technical.find(item => item.properties.title === title);
          if (!sheet) fail('Unknown range');
          return { values: structuredClone(sheet.rows) };
        }) } };
      }
      const requested = url.searchParams.getAll('ranges').map(range => range.replace(/^'|'$/g, ''));
      const sheets = metadata().filter(sheet => !requested.length || requested.includes(sheet.properties.title));
      if (url.searchParams.get('fields')?.includes('userEnteredValue')) for (const sheet of sheets) {
        const tab = sheet.properties.title;
        sheet.data = [{ startRow: 0, startColumn: 0, rowData: Array.from(cells[tab] || [], row => ({ values: Array.from(row || [], value => ({ userEnteredValue: value || {} })) })) }];
      }
      return { data: { spreadsheetId: 'fixture-records-workbook-2026', sheets, developerMetadata: structuredClone(developerMetadata).map(entry => ({ ...entry, location: entry.location?.spreadsheet === true ? { ...entry.location, locationType: entry.location.locationType ?? 'SPREADSHEET' } : entry.location })) } };
    }
    assert.equal(options.method, 'POST'); assert.ok(url.pathname.endsWith(':batchUpdate'));
    assert.equal(options.retry, false);
    const business = options.data.requests.some(item => item.updateCells && tabs[item.updateCells.range.sheetId]);
    if (business) batchCount++; else controlBatchCount++;
    const failure = business ? nextWriteFailure : null;
    if (business) nextWriteFailure = null;
    if (failure && !failure.afterCommit) throw Object.assign(new Error('Fixture write failed'), failure.status ? { response: { status: failure.status } } : {});
    const next = structuredClone(workbook), nextCells = structuredClone(cells);
    let nextMetadata = structuredClone(developerMetadata), nextTechnical = structuredClone(technical);
    for (const request of options.data.requests) {
      if (request.deleteDeveloperMetadata) {
        const lookup = request.deleteDeveloperMetadata.dataFilter.developerMetadataLookup;
        const matches = item => Object.entries(lookup).every(([key, value]) => key === 'locationType' ? value === 'SPREADSHEET' && item.location?.spreadsheet === true : key === 'metadataLocation' ? JSON.stringify(value) === JSON.stringify(item.location) : key === 'locationMatchingStrategy' ? value === 'EXACT_LOCATION' : item[key] === value);
        nextMetadata = nextMetadata.filter(item => !matches(item)); continue;
      }
      if (request.createDeveloperMetadata) {
        const entry = request.createDeveloperMetadata.developerMetadata;
        if (!Number.isInteger(entry.metadataId) || entry.metadataId <= 0 || nextMetadata.some(item => item.metadataId === entry.metadataId)) fail('Duplicate/invalid metadata ID');
        if (nextMetadata.reduce((n, item) => n + item.metadataKey.length + item.metadataValue.length, 0) + entry.metadataKey.length + entry.metadataValue.length > 30000) fail('Metadata character quota');
        nextMetadata.push(structuredClone(entry)); continue;
      }
      if (request.addSheet) {
        const properties = request.addSheet.properties;
        if (nextTechnical.some(item => item.properties.sheetId === properties.sheetId || item.properties.title === properties.title) || metadata().some(item => item.properties.sheetId === properties.sheetId || item.properties.title === properties.title)) fail('Sheet collision');
        nextTechnical.push({ properties: { sheetType: 'GRID', ...structuredClone(properties) }, rows: [] }); continue;
      }
      if (request.appendDimension) {
        assert.equal(request.appendDimension.dimension, 'ROWS');
        const sheet = nextTechnical.find(item => item.properties.sheetId === request.appendDimension.sheetId);
        if (sheet) sheet.properties.gridProperties.rowCount += request.appendDimension.length;
        continue;
      }
      const change = request.updateCells; assert.ok(change, 'Only guarded metadata, hidden log and narrow cell mutations are supported');
      assert.equal(change.fields, 'userEnteredValue');
      const { sheetId, startRowIndex: r, endRowIndex: er, startColumnIndex: c, endColumnIndex: ec } = change.range;
      assert.equal(er, r + 1); assert.equal(change.rows.length, 1); assert.equal(change.rows[0].values.length, ec - c);
      const tab = tabs[sheetId], log = nextTechnical.find(item => item.properties.sheetId === sheetId);
      assert.ok(tab || log);
      if (tab) assert.equal(ec, c + 1, 'Business writes stay one cell wide');
      const rows = tab ? next[tab] : log.rows;
      while (rows.length <= r) rows.push([]);
      while (rows[r].length < ec) rows[r].push('');
      change.rows[0].values.forEach((cell, i) => {
        const value = cell.userEnteredValue;
        assert.ok(!value || !Object.hasOwn(value, 'formulaValue'), 'Fixture refuses generated formulas');
        rows[r][c + i] = value?.stringValue ?? value?.numberValue ?? '';
        if (tab) { const row = (nextCells[tab] ||= [])[r] ||= []; row[c + i] = value || {}; }
      });
    }
    workbook = next; cells = nextCells; developerMetadata = nextMetadata; technical = nextTechnical;
    if (business && failRefresh) readFailure = true;
    if (failure?.afterCommit) throw new Error('Fixture response lost after commit');
    return { data: { replies: options.data.requests.map(() => ({})) } };
  };
  const sheetsAuth = { getClient: async () => ({ request: async options => {
    const response = await requestSheets(options);
    return { ...response, data: options.responseType === 'stream' ? Readable.from([JSON.stringify(response.data)]) : response.data };
  } }) };
  return { sheetsAuth, workbookLoader, getWorkbook: () => structuredClone(workbook), controls: {
    setWorkbook(value) { workbook = structuredClone(value); cells = {}; }, changeWorkbook(change) { change(workbook); },
    setFormula(tab, row, column, formula, effective = '') { (((cells[tab] ||= [])[row] ||= []))[column] = { formulaValue: formula }; while (workbook[tab].length <= row) workbook[tab].push([]); workbook[tab][row][column] = effective; },
    failReads(value = true) { readFailure = value; }, failRefreshAfterCommit(value = true) { failRefresh = value; },
    failNextWrite({ status = 0, afterCommit = false } = {}) { nextWriteFailure = { status, afterCommit }; },
    get batchCount() { return batchCount; }, get controlBatchCount() { return controlBatchCount; }, get rawReads() { return rawReads; }, get calls() { return structuredClone(calls); },
    get developerMetadata() { return structuredClone(developerMetadata); }, setMetadata(value) { developerMetadata = structuredClone(value); },
    get technicalSheets() { return structuredClone(technical); }, setTechnicalSheets(value) { technical = structuredClone(value); },
  } };
}

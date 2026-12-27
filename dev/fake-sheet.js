// A small in-memory stand-in for the Google services Code.gs uses, so the real
// Code.gs can run on this computer without touching any real sheet.
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROWS = { Scores: [1000, 20], Matches: [100, 6], Shooters: [100, 4], Stages: [60, 20], Leaderboard: [80, 12] };

function load(snapshot) {
  const tabs = {};
  for (const [name, [rows, cols]] of Object.entries(ROWS)) {
    tabs[name] = Array.from({ length: rows }, () => Array(cols).fill(''));
    (snapshot[name] || []).forEach((r, i) => r.forEach((v, j) => {
      tabs[name][i][j] = name === 'Matches' && j === 1 && i > 0 && v ? serial(v) : v;
    }));
  }
  const text = new Set();
  const sheet = name => ({
    getMaxRows: () => tabs[name].length,
    getRange(r, c, h = 1, w = 1) {
      if (r < 1 || c < 1 || r + h - 1 > tabs[name].length) throw new Error('range out of bounds');
      return {
        getValues: () => tabs[name].slice(r - 1, r - 1 + h).map(x => x.slice(c - 1, c - 1 + w)),
        getValue: () => tabs[name][r - 1][c - 1],
        setNumberFormat(f) { if (f === '@') text.add(`${name}!${r},${c}`); return this; },
        setValue(v) {
          // like Sheets: strings that look like dates or numbers convert unless the cell is text
          if (typeof v === 'string' && !text.has(`${name}!${r},${c}`)) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(v)) v = iso(v); else if (v !== '' && !isNaN(v)) v = Number(v);
          }
          tabs[name][r - 1][c - 1] = v; return this;
        },
        clearContent() { for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) tabs[name][r - 1 + i][c - 1 + j] = ''; return this; },
      };
    },
  });
  const ss = { getName: () => 'MatchScoring (test copy)', getSheetByName: n => sheet(n), getSpreadsheetTimeZone: () => 'America/New_York' };
  const cache = {}, props = { PASSCODE: snapshot.TestPasscode };
  const ctx = vm.createContext({
    Date,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ setMimeType: () => s }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null }) },
    Utilities: { formatDate: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  const plain = x => JSON.parse(JSON.stringify(x));
  const pass = snapshot.TestPasscode;
  return { tabs, props, ctx, api: r => plain(ctx.api(plain(r))), doPost: body => ctx.doPost({ postData: { contents: body } }),
    getState: () => plain(ctx.api({ pass })).state, saveBatch: b => plain(ctx.api(plain({ pass, batch: b }))) };
}
const iso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const serial = v => typeof v === 'number' ? new Date(1899, 11, 30 + v) : iso(v);
module.exports = { load };

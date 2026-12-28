// A small in-memory stand-in for the Google services Code.gs uses, so the real
// Code.gs can run on this computer without touching any real sheet.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert'), crypto = require('crypto');

const ROWS = { Scores: [1000, 20], Matches: [100, 6], Shooters: [100, 4], Stages: [60, 20], Leaderboard: [80, 12], 'Match Day': [60, 6], 'Stage Stats': [45, 10] };

function load(snapshot) {
  const tabs = {};
  for (const [name, [rows, cols]] of Object.entries(ROWS)) {
    tabs[name] = Array.from({ length: rows }, () => Array(cols).fill(''));
    (snapshot[name] || []).forEach((r, i) => r.forEach((v, j) => {
      tabs[name][i][j] = name === 'Matches' && j === 1 && i > 0 && v ? serial(v) : v;
    }));
  }
  const text = new Set();
  let writing = () => {}; // lets a test break a write
  const sheet = name => ({
    getMaxRows: () => tabs[name].length,
    getRangeList(list) {
      assert.ok(list.length, 'empty range list');
      const ranges = list.map(a => { const [, c, r, d, q] = /^([A-Z])(\d+)(?::([A-Z])(\d+))?$/.exec(a), n = x => x.charCodeAt(0) - 64; return sheet(name).getRange(+r, n(c), d ? q - r + 1 : 1, d ? n(d) - n(c) + 1 : 1); });
      const all = f => function (v) { writing(); ranges.forEach(x => x[f](v)); return this; };
      return { setNumberFormat: all('setNumberFormat'), setValue: all('setValue'), clearContent: all('clearContent') };
    },
    getRange(r, c, h = 1, w = 1) {
      if (r < 1 || c < 1 || r + h - 1 > tabs[name].length) throw new Error('range out of bounds');
      return {
        getValues: () => tabs[name].slice(r - 1, r - 1 + h).map(x => x.slice(c - 1, c - 1 + w)),
        getValue: () => tabs[name][r - 1][c - 1],
        setNumberFormat(f) { writing(); if (f === '@') text.add(`${name}!${r},${c}`); return this; },
        setValue(v) {
          // like Sheets: strings that look like dates or numbers convert unless the cell is text
          if (typeof v === 'string' && !text.has(`${name}!${r},${c}`)) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(v)) v = iso(v); else if (v !== '' && !isNaN(v)) v = Number(v);
          }
          tabs[name][r - 1][c - 1] = v; return this;
        },
        setValues(v) {
          writing(); assert.equal(v.length, h); assert.ok(v.every(x => x.length === w), 'wrong width');
          v.forEach((x, i) => x.forEach((y, j) => sheet(name).getRange(r + i, c + j).setValue(y))); return this;
        },
        clearContent() { writing(); for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) tabs[name][r - 1 + i][c - 1 + j] = ''; return this; },
      };
    },
  });
  const ss = { getName: () => 'Test sheet', getSheetByName: n => tabs[n] ? sheet(n) : null, getSpreadsheetTimeZone: () => 'America/New_York' };
  let held = false;
  const cache = {}, looks = { n: 0 }, props = { PASSCODE: snapshot.TestPasscode };
  const ctx = vm.createContext({
    Date,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() { assert.ok(!held, 'lock taken twice'); held = true; }, releaseLock() { held = false; } }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ setMimeType: () => s }) },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => { looks.n++; return { ...props }; }, getProperty: k => { looks.n++; return props[k] ?? null; }, setProperty: (k, v) => { if (!held) throw new Error('changed a setting without the lock'); props[k] = String(v); } }) },
    Utilities: {
      sleep() {}, getUuid: () => crypto.randomUUID(), base64EncodeWebSafe: b => b.toString('base64url'),
      computeHmacSha256Signature: (v, k) => crypto.createHmac('sha256', k).update(v).digest(),
      formatDate: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  const plain = x => JSON.parse(JSON.stringify(x));
  const pass = snapshot.TestPasscode;
  return { tabs, props, cache, looks, ctx, beforeWrite: f => { writing = f; }, api: r => plain(ctx.api(plain(r))), doPost: body => ctx.doPost({ postData: { contents: body } }),
    getState: () => plain(ctx.api({ pass })).state, saveBatch: b => plain(ctx.api(plain({ pass, batch: b }))) };
}
const iso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const serial = v => typeof v === 'number' ? new Date(1899, 11, 30 + v) : iso(v);
module.exports = { load };

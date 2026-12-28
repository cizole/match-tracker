// node dev/test.js [snapshot.json]   Runs the real Code.gs against the fake sheet.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { load } = require('./fake-sheet');
const sample = () => load(JSON.parse(fs.readFileSync(path.join(__dirname, 'sample.json'), 'utf8')));
const s0 = sample;
let seq = 0;
const send = (s, ...ops) => s.saveBatch({ client: 't', seq: ++seq, ops });
const hits = (st, m, n) => (st.scores.find(r => r.match === m && r.shooter === n) || {}).hits;
const signIn = s => s.api({ pass: s.props.PASSCODE }).key;
const edit = (s, e) => s.api({ key: signIn(s), edit: e });
const FALL = { id: 'Fall Match', date: '2026-12-27', course: 'Range', location: 'Club', notes: '' };
const SUMMER = sample().getState().matches[0];
const RANGE = JSON.parse(fs.readFileSync(path.join(__dirname, 'sample.json'), 'utf8')).Stages.filter(r => r[0] === 'Range').map(r => ({ number: r[1], name: r[2], possible: r[3] }));
const tests = {
  'no passcode, no data and no changes'() {
    const s = sample(), before = JSON.stringify(s.tabs), batch = { client: 'z', seq: 1, ops: [{ type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1, value: 1 }] };
    for (const r of [{}, null, { pass: '' }, { pass: 'nope' }, { pass: 'nope', batch }, { batch }]) { const o = s.api(r); assert.equal(o.error, 'passcode'); assert.ok(!o.state); }
    assert.equal(JSON.parse(s.doPost(JSON.stringify({ batch }))).error, 'passcode'); assert.equal(JSON.stringify(s.tabs), before);
  },
  'passcode not set up means locked shut'() { const s = sample(); delete s.props.PASSCODE; for (const p of [undefined, '', 'null', 'undefined']) assert.equal(s.api({ pass: p }).error, 'setup'); s.props.PASSCODE = '12345678901'; delete s.cache.scorerkey; assert.equal(s.api({ pass: '12345678901' }).error, 'setup'); },
  'a signed-in device keeps working through a lockout, until the passcode changes'() {
    const s = sample(), pass = s.props.PASSCODE, key = s.api({ pass }).key;
    assert.ok(key.length >= 43); assert.ok(!key.includes(pass)); assert.equal(s.api({ key }).state.scores.length, 7);
    for (let i = 0; i < 25; i++) s.api({ pass: 'x' + i });
    assert.equal(s.api({ pass }).error, 'locked'); assert.ok(s.api({ key }).state);
    delete s.cache.locked; s.props.MISSES = JSON.stringify({ count: 20, until: Date.now() - 1 }); assert.equal(s.api({ pass }).key, key);
    s.props.PASSCODE = 'a different one'; delete s.cache.scorerkey; assert.equal(s.api({ key }).error, 'passcode');
  },
  'made-up keys are refused'() {
    const s = sample(); assert.equal(s.api({ key: 'undefined' }).error, 'passcode');
    s.api({ pass: s.props.PASSCODE });
    for (const key of ['x', 'null', s.props.PASSCODE, s.props.SECRET, {}, [], true]) { const o = s.api({ key }); assert.equal(o.error, 'passcode'); assert.ok(!o.state); }
  },
  '20 wrong tries locks out guessing'() { const s = sample(); for (let i = 0; i < 20; i++) s.api({ pass: 'x' + i }); assert.equal(s.api({ pass: 'x' }).error, 'locked'); },
  'api is the only function a page can call'() {
    const open = Object.keys(s0().ctx).filter(k => typeof s0().ctx[k] === 'function' && !k.endsWith('_') && k !== 'Date');
    assert.deepEqual(open.sort(), ['api', 'doGet', 'doPost']);
  },
  'page fingerprint is up to date (run dev/build.js)'() {
    const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const sum = require('crypto').createHash('sha256').update(page.match(/<script>([\s\S]*)<\/script>/)[1]).digest('base64');
    assert.ok(page.includes(`'sha256-${sum}'`));
  },
  'bad post gets an error, not a crash'() { assert.equal(JSON.parse(sample().doPost('{oops')).error, 'failed'); },
  'reads the sheet'() {
    const st = sample().getState();
    assert.equal(st.matches[1].date, '2026-12-27'); assert.equal(st.scores.length, 7);
    assert.equal(hits(st, 'Fall Match', 'Ben')[0], 0); assert.equal(hits(st, 'Fall Match', 'Cal')[2], null);
  },
  'changes one score and nothing else'() {
    const s = sample(), before = JSON.stringify(s.tabs.Scores);
    send(s, { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 3, value: 7 });
    assert.equal(s.tabs.Scores[7][4], 7); s.tabs.Scores[7][4] = '';
    assert.equal(JSON.stringify(s.tabs.Scores), before);
  },
  'new shooter in a match gets the first empty row'() {
    const s = sample(), r = send(s, { type: 'score', match: 'Fall Match', shooter: 'Dee', stage: 2, value: 0 });
    assert.deepEqual(s.tabs.Scores[8].slice(0, 5), ['Fall Match', 'Dee', '', 0, '']); assert.equal(r.rejected.length, 0);
  },
  'same batch twice adds one row'() {
    const s = sample(), b = { client: 'x', seq: 5, ops: [{ type: 'score', match: 'Fall Match', shooter: 'Dee', stage: 1, value: 3 }] };
    s.saveBatch(b); assert.equal(s.saveBatch(b).state.scores.length, 8);
  },
  'late old batch cannot undo a newer one'() {
    const s = sample(), op = v => [{ type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1, value: v }];
    s.saveBatch({ client: 'x', seq: 9, ops: op(5) });
    assert.equal(s.saveBatch({ client: 'x', seq: 8, ops: op(1) }).error, 'failed'); assert.equal(hits(s.getState(), 'Fall Match', 'Ann')[0], 5);
  },
  'clearing the last score frees the row'() {
    const s = sample();
    send(s, { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 1, value: null });
    assert.ok(hits(s.getState(), 'Fall Match', 'Cal'));
    send(s, { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 2, value: null });
    assert.equal(hits(s.getState(), 'Fall Match', 'Cal'), undefined); assert.equal(s.tabs.Scores[7].join(''), '');
  },
  'refuses bad scores'() {
    const s = sample(), before = JSON.stringify(s.tabs.Scores), base = { type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 2 };
    const r = send(s, { ...base, value: 10 }, { ...base, value: -1 }, { ...base, value: 2.5 }, { ...base, value: 'x' }, { ...base, stage: 9, value: 1 },
      { ...base, stage: 13, value: 1 }, { ...base, match: 'Nope', value: 1 }, { ...base, shooter: 'Nobody', value: 1 });
    assert.equal(r.rejected.length, 8); assert.equal(JSON.stringify(s.tabs.Scores), before);
  },
  'adds a match and shooter, then scores them, in one batch'() {
    const s = sample(), r = send(s, { type: 'match', id: '9/1', date: '2027-03-06', course: 'Range', location: 'Club' },
      { type: 'shooter', name: '  Hal ', nickname: '' }, { type: 'score', match: '9/1', shooter: 'Hal', stage: 1, value: 12 });
    assert.deepEqual(r.rejected, []); assert.equal(r.state.matches[2].date, '2027-03-06'); assert.equal(hits(r.state, '9/1', 'Hal')[0], 12);
    assert.equal(s.tabs.Shooters[8][2], true);
  },
  'does not duplicate a match or shooter'() {
    const r = send(sample(), { type: 'match', id: 'fall match', date: '2027-01-01', course: 'Range' }, { type: 'shooter', name: 'ANN' });
    assert.equal(r.state.matches.length, 2); assert.equal(r.state.shooters.length, 7);
  },
  'an old score never replaces somebody else\'s newer one'() {
    const s = sample(), op = { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 3 };
    send(s, { ...op, value: 9, was: [null] });
    const late = s.saveBatch({ client: 'other', seq: 1, ops: [{ ...op, value: 4, was: [null] }] });
    assert.match(late.rejected[0].reason, /already has 9/); assert.equal(hits(late.state, 'Fall Match', 'Cal')[2], 9);
    assert.deepEqual(s.saveBatch({ client: 'other', seq: 2, ops: [{ ...op, value: 9, was: [null] }] }).rejected, []);
    assert.equal(hits(send(s, { ...op, value: 5, was: [null, 9] }).state, 'Fall Match', 'Cal')[2], 5);
  },
  'capitals do not matter, and the sheet spelling wins'() {
    const s = sample(), r = send(s, { type: 'score', match: 'fall match', shooter: 'DEE', stage: 1, value: 3 }, { type: 'score', match: 'FALL MATCH', shooter: 'ann', stage: 4, value: 2 });
    assert.deepEqual(r.rejected, []); assert.equal(hits(r.state, 'Fall Match', 'Dee')[0], 3); assert.equal(hits(r.state, 'Fall Match', 'Ann')[3], 2); assert.equal(r.state.scores.length, 8);
  },
  'refuses formulas, wildcards and odd values'() {
    const s = sample(), before = JSON.stringify(s.tabs), sc = { type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1 };
    const bad = [...['=1+1', '+1', '-1', '@x', "'x", '*', 'a?', '<b>', '>1'].map(name => ({ type: 'shooter', name })), { type: 'match', id: '=A1', date: '2027-01-01', course: 'Range' },
      { type: 'match', id: 'Ok', date: '2027-01-01', course: 'Range', location: '=A1' }, { ...sc, value: true }, { ...sc, value: [] }, { ...sc, value: '' }, { ...sc, value: '3' }, { ...sc, stage: '1', value: 3 }, null, 'x', { type: '__proto__' }];
    assert.equal(send(s, ...bad).rejected.length, bad.length); assert.equal(JSON.stringify(s.tabs), before);
    assert.throws(() => s.saveBatch({ client: 'x', seq: 1, ops: 'abc' })); assert.throws(() => s.saveBatch({ client: 'x', seq: 1, ops: Array(101).fill(sc) }));
  },
  'one refused change does not block the rest'() {
    const s = sample(), r = send(s, null, { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 3, value: 8, was: [null] });
    assert.equal(r.rejected.length, 1); assert.equal(hits(r.state, 'Fall Match', 'Cal')[2], 8);
  },
  'a brief Google hiccup is retried, a lasting one is handed back'() {
    const op = { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 3, value: 8, was: [null] };
    for (const [times, left] of [[1, 0], [9, 1]]) {
      const s = sample(); let n = 0; s.ctx.SpreadsheetApp.flush = () => { if (n++ < times) throw new Error('Service error'); };
      const r = send(s, op); assert.equal(r.rejected.length, left); assert.equal(hits(r.state, 'Fall Match', 'Cal')[2], 8);
    }
  },
  'an error between two writes never leaves half a row'() {
    const op = [{ type: 'match', id: 'New', date: '2027-03-06', course: 'Range', location: 'Club' }, { type: 'shooter', name: 'Hal', nickname: 'H' },
      { type: 'score', match: 'New', shooter: 'Hal', stage: 2, value: 4, was: [null] }];
    for (let at = 1; at < 12; at++) {
      const s = sample(); let n = 0; s.beforeWrite(() => { if (++n === at) throw new Error('Service error'); });
      const r = send(s, ...op); assert.deepEqual(r.rejected, []);
      assert.deepEqual(r.state.matches[2], { id: 'New', date: '2027-03-06', course: 'Range', location: 'Club', notes: '' });
      assert.deepEqual(r.state.shooters[7], { name: 'Hal', nickname: 'H', active: true }); assert.equal(hits(r.state, 'New', 'Hal')[1], 4);
    }
  },
  'a missing tab says which one'() {
    const s = sample(); delete s.tabs.Leaderboard; assert.equal(s.getState().dropLowest, 0);
    delete s.tabs.Stages; assert.match(JSON.parse(s.doPost(JSON.stringify({ pass: s.props.PASSCODE }))).message, /no tab called Stages/);
  },
  'a view link reads results and can never change anything'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key, viewer = s.api({ key, link: 'get' }).link, before = JSON.stringify([s.tabs, s.props]);
    assert.match(viewer, /^[0-9a-f]{32}$/); assert.equal(s.api({ key, link: 'get' }).link, viewer);
    const batch = { client: 'v', seq: 1, ops: [{ type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1, value: 1 }, { type: 'shooter', name: 'Eve' }] };
    for (const more of [{}, { batch }, { link: 'new' }, { link: 'get' }, { key, batch }, { pass: s.props.PASSCODE, batch }, { key, link: 'new' }]) {
      const o = s.api({ ...more, viewer }); assert.deepEqual(Object.keys(o), ['state']); assert.equal(o.state.scores.length, 7);
    }
    assert.equal(JSON.stringify([s.tabs, s.props]), before);
    for (const r of [{ key: viewer }, { pass: viewer }, { key: viewer, batch }, { pass: viewer, batch }, { key: viewer, link: 'new' }]) { const o = s.api(r); assert.equal(o.error, 'passcode'); assert.ok(!o.state && !o.link); }
    assert.equal(JSON.stringify(s.tabs), JSON.stringify(sample().tabs));
  },
  'made-up view codes are refused, before and after there is a link'() {
    const s = sample(), codes = ['', 'off', 'null', 'undefined', null, true, 0, {}, [], 'x', '0'.repeat(32), s.props.PASSCODE];
    const check = more => more.concat(codes).forEach(viewer => { const o = s.api({ viewer }); assert.equal(o.error, 'viewer'); assert.ok(!o.state); });
    check([]); assert.equal(s.props.VIEW, undefined); assert.equal(s.props.MISSES, undefined);
    const key = s.api({ pass: s.props.PASSCODE }).key, code = s.api({ key, link: 'get' }).link;
    check([[code], { 0: code }, code.toUpperCase() + ' ', code.slice(0, 31), key, s.props.SECRET]);
  },
  'only a signed-in device can get or replace the view link'() {
    const s = sample(); for (const r of [{ link: 'get' }, { link: 'new' }, { link: 'get', pass: 'nope' }, { link: 'new', key: 'nope' }]) { const o = s.api(r); assert.equal(o.error, 'passcode'); assert.ok(!o.link); }
    assert.equal(s.props.VIEW, undefined);
  },
  'a new view link ends the old one and signs nobody out'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key, old = s.api({ key, link: 'get' }).link; assert.ok(s.api({ viewer: old }).state);
    const now = s.api({ key, link: 'new' }).link; assert.notEqual(now, old);
    assert.equal(s.api({ viewer: old }).error, 'viewer'); assert.ok(s.api({ viewer: now }).state); assert.ok(s.api({ key }).state);
    delete s.props.PASSCODE; delete s.cache.viewcode; assert.equal(s.api({ viewer: now }).error, 'viewer');
  },
  'replacing the link while somebody is viewing never brings the old one back'() {
    for (const when of [1, 2, 3]) { // the moment, during the viewer's request, that the new link is made
      const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key, old = s.api({ key, link: 'get' }).link; delete s.cache.viewcode;
      let n = 0, now; const swap = () => { if (++n === when) now = s.api({ key, link: 'new' }).link; };
      const store = s.ctx.PropertiesService.getScriptProperties(), box = s.ctx.CacheService.getScriptCache();
      s.ctx.PropertiesService.getScriptProperties = () => ({ ...store, getProperties() { const v = store.getProperties(); swap(); return v; } });
      s.ctx.CacheService.getScriptCache = () => ({ ...box, put(k, v) { box.put(k, v); if (k === 'viewcode' && now === undefined) swap(); } });
      s.api({ viewer: old }); assert.ok(now); assert.equal(s.api({ viewer: old }).error, 'viewer', 'moment ' + when); assert.ok(s.api({ viewer: now }).state, 'moment ' + when);
    }
  },
  'a new link is still handed over if Google cannot note it down'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key; s.ctx.CacheService.getScriptCache = () => ({ get: () => null, put() { throw new Error('no'); } });
    assert.equal(s.api({ key, link: 'new' }).link, s.props.VIEW);
  },
  'viewers are not sent locations, nicknames, unused names or matches nobody has shot'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key, viewer = s.api({ key, link: 'get' }).link;
    s.saveBatch({ client: 'x', seq: 1, ops: [{ type: 'match', id: 'Secret Plans', date: '2027-05-05', course: 'Range', location: 'My House' }] });
    const st = s.api({ viewer }).state, all = JSON.stringify(st);
    for (const no of ['Secret Plans', 'My House', 'Club', 'Deadeye', 'location', 'nickname', key, s.props.SECRET, s.props.PASSCODE]) assert.ok(!all.includes(no), no);
    assert.deepEqual(st.matches.map(m => m.id), ['Summer Match', 'Fall Match']); assert.ok(!st.shooters.some(p => p.name === 'Eli'));
  },
  'many viewers share one reading of the sheet, and see new scores after it'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key, viewer = s.api({ key, link: 'get' }).link; s.api({ viewer });
    send(s, { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 3, value: 7 });
    assert.equal(hits(s.api({ viewer }).state, 'Fall Match', 'Cal')[2], null); assert.equal(hits(s.api({ key }).state, 'Fall Match', 'Cal')[2], 7);
    delete s.cache.results; assert.equal(hits(s.api({ viewer }).state, 'Fall Match', 'Cal')[2], 7);
    delete s.cache.results; s.ctx.CacheService.getScriptCache = () => ({ get: k => k === 'results' ? null : s.cache[k], put(k) { if (k === 'results') throw new Error('Argument too large'); } }); assert.ok(s.api({ viewer }).state);
  },
  'viewers cannot use up the daily settings limit, or see Google\'s own errors'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key; s.looks.n = 0;
    for (let i = 0; i < 100; i++) s.api({ viewer: 'x' + i }); assert.equal(s.looks.n, 2);
    const viewer = s.api({ key, link: 'get' }).link; s.looks.n = 0;
    for (let i = 0; i < 100; i++) { assert.ok(s.api({ viewer }).state); delete s.cache.results; } assert.equal(s.looks.n, 0);
    s.ctx.SpreadsheetApp.getActiveSpreadsheet = () => { throw new Error('failed on document with id SECRETID'); };
    const o = s.api({ viewer }); assert.equal(o.error, 'failed'); assert.ok(!JSON.stringify(o).includes('SECRETID'));
  },
  'strangers cannot use up the daily settings limit that saving needs'() {
    const s = sample(), pass = s.props.PASSCODE, key = s.api({ pass }).key;
    for (const junk of [{}, { key: 'x' }, { key: 'x'.repeat(44) }, { key: [key] }, { link: 'new' }]) { s.looks.n = 0; delete s.cache.scorerkey; for (let i = 0; i < 500; i++) assert.equal(s.api(junk).error, 'passcode'); assert.ok(s.looks.n <= 2, JSON.stringify(junk)); }
    s.looks.n = 0; for (let i = 0; i < 500; i++) s.api({ pass: 'x' + i }); assert.ok(s.looks.n <= 40); assert.equal(s.api({ pass }).error, 'locked');
    s.looks.n = 0; for (let i = 0; i < 500; i++) assert.ok(s.api({ key }).state); assert.equal(s.looks.n, 0);
  },
  'a passcode that is not text is refused without touching the settings or the lock'() {
    const s = sample(), pass = s.props.PASSCODE;
    let locks = 0; const real = s.ctx.LockService.getScriptLock; s.ctx.LockService.getScriptLock = () => { locks++; return real(); };
    s.looks.n = 0; for (const junk of [{ toString: 1, valueOf: 1 }, [pass], { 0: pass }, true, 7]) for (let i = 0; i < 100; i++) assert.equal(s.api({ pass: junk }).error, 'passcode');
    assert.equal(JSON.parse(s.doPost('{"pass":' + '['.repeat(9000) + '1' + ']'.repeat(9000) + '}')).error, 'passcode');
    assert.equal(s.looks.n, 0); assert.equal(locks, 0); assert.ok(s.api({ pass }).key); assert.equal(locks, 1);
  },
  'a new passcode signs in at once, ends old keys, and works without Google\'s notes'() {
    const s = sample(), old = s.api({ pass: s.props.PASSCODE }).key; s.props.PASSCODE = 'a different one';
    const now = s.api({ pass: 'a different one' }).key; assert.notEqual(now, old); assert.ok(s.api({ key: now }).state); assert.equal(s.api({ key: old }).error, 'passcode');
    s.ctx.CacheService.getScriptCache = () => ({ get: () => null, put() { throw new Error('no'); }, remove() {} });
    assert.ok(s.api({ key: now }).state); assert.ok(s.api({ pass: 'a different one' }).state); assert.equal(s.api({ key: old }).error, 'passcode');
    for (let i = 0; i < 20; i++) s.api({ pass: 'x' }); assert.equal(s.api({ pass: 'a different one' }).error, 'locked'); assert.ok(s.api({ key: now }).state);
  },
  'viewers get stages only for courses that have been shot'() {
    const s = sample(), key = s.api({ pass: s.props.PASSCODE }).key, viewer = s.api({ key, link: 'get' }).link; s.tabs.Stages[12] = ['Hidden Course', 1, 'Hidden Stage', 10];
    const st = s.api({ viewer }).state; assert.ok(!JSON.stringify(st).includes('Hidden')); assert.equal(st.stages.length, 11); assert.ok(JSON.stringify(s.api({ key }).state).includes('Hidden Stage'));
  },
  'nobody can edit without signing in, and a view link cannot'() {
    const s = sample(), key = signIn(s), viewer = s.api({ key, link: 'get' }).link, before = JSON.stringify([s.tabs, s.props]);
    for (const e of [{ type: 'drop', kind: 'match', name: 'Fall Match', scores: 99 }, { type: 'dropLowest', value: 3, was: 0 }, { type: 'shooter', name: 'Ann', to: { name: 'X', nickname: '', active: true }, was: { name: 'Ann', nickname: '', active: true } }]) {
      for (const who of [{}, { key: 'x' }, { key: viewer }, { pass: [viewer] }]) { const o = s.api({ ...who, edit: e }); assert.equal(o.error, 'passcode'); assert.ok(!o.state); }
      const o = s.api({ viewer, edit: e, key }); assert.deepEqual(Object.keys(o), ['state']); assert.ok(!('renames' in o.state) && !JSON.stringify(o).includes('notes'));
    }
    assert.equal(JSON.stringify([s.tabs, s.props]), before);
  },
  'renaming a match takes its scores and the Match Day tab along, and nothing else'() {
    const s = sample(); s.tabs['Match Day'][1][1] = 'Fall Match'; const r = edit(s, { type: 'match', id: 'Fall Match', to: { ...FALL, id: '9/1', notes: 'Windy' }, was: FALL });
    assert.equal(r.done, true); assert.deepEqual(r.state.matches[1], { ...FALL, id: '9/1', notes: 'Windy' }); assert.equal(r.state.scores.filter(x => x.match === '9/1').length, 3);
    assert.equal(r.state.scores.filter(x => x.match === 'Fall Match').length, 0); assert.equal(s.tabs['Match Day'][1][1], '9/1');
    const was = sample().tabs; s.tabs.Scores.forEach((x, i) => assert.deepEqual(x.slice(1), was.Scores[i].slice(1))); assert.equal(JSON.stringify(s.tabs.Shooters), JSON.stringify(was.Shooters));
  },
  'renaming a shooter takes scores in every match along'() {
    const s = sample(), r = edit(s, { type: 'shooter', name: 'Ann', to: { name: 'Ann Lee', nickname: 'Ace', active: true }, was: { name: 'Ann', nickname: '', active: true } });
    assert.ok(r.done); assert.equal(r.state.scores.filter(x => x.shooter === 'Ann Lee').length, 2); assert.equal(r.state.scores.filter(x => x.shooter === 'Ann').length, 0); assert.equal(r.state.scores.length, 7);
  },
  'scores from a device that missed a rename land in the right place'() {
    const s = sample(); edit(s, { type: 'match', id: 'Fall Match', to: { ...FALL, id: 'Winter' }, was: FALL }); edit(s, { type: 'match', id: 'Winter', to: { ...FALL, id: 'Final' }, was: { ...FALL, id: 'Winter' } });
    edit(s, { type: 'shooter', name: 'Cal', to: { name: 'Calvin', nickname: 'Deadeye', active: true }, was: { name: 'Cal', nickname: 'Deadeye', active: true } });
    const r = send(s, { type: 'score', match: 'Fall Match', shooter: 'Cal', stage: 3, value: 7, was: [null] }, { type: 'score', match: 'Winter', shooter: 'Dee', stage: 1, value: 2, was: [null] });
    assert.deepEqual(r.rejected, []); assert.equal(hits(r.state, 'Final', 'Calvin')[2], 7); assert.equal(hits(r.state, 'Final', 'Dee')[0], 2); assert.equal(r.state.scores.length, 8);
    assert.deepEqual(r.state.renames.map(x => x.from + '>' + x.to), ['Fall Match>Final', 'Winter>Final', 'Cal>Calvin']);
  },
  'renaming back, and using an old name again'() {
    const s = sample(), A = { name: 'Ann', nickname: '', active: true }, B = { ...A, name: 'Zoe' };
    edit(s, { type: 'shooter', name: 'Ann', to: B, was: A }); const r = edit(s, { type: 'shooter', name: 'Zoe', to: A, was: B }); assert.ok(r.done);
    assert.deepEqual(r.state.renames, [{ kind: 'shooter', from: 'Zoe', to: 'Ann' }]); assert.equal(hits(r.state, 'Fall Match', 'Ann')[0], 12);
    const n = send(s, { type: 'shooter', name: 'Zoe' }, { type: 'score', match: 'Fall Match', shooter: 'Zoe', stage: 1, value: 1 }); assert.equal(hits(n.state, 'Fall Match', 'Zoe')[0], 1); assert.equal(hits(n.state, 'Fall Match', 'Ann')[0], 12); assert.deepEqual(n.state.renames, []);
  },
  'the same edit twice is harmless'() {
    const s = sample(), all = [{ type: 'match', id: 'Fall Match', to: { ...FALL, id: 'Winter' }, was: FALL }, { type: 'shooter', name: 'Ann', to: { name: 'Zoe', nickname: '', active: false }, was: { name: 'Ann', nickname: '', active: true } },
      { type: 'course', course: 'Range', to: 'North', stages: RANGE, was: RANGE }, { type: 'course', course: '', to: 'New', stages: [{ number: 1, name: 'One', possible: 5 }] }, { type: 'dropLowest', value: 2, was: 0 },
      { type: 'drop', kind: 'match', name: 'Summer Match', scores: 12, was: SUMMER }, { type: 'drop', kind: 'shooter', name: 'Gus' }];
    for (const e of all) { assert.ok(edit(s, e).done, JSON.stringify(e)); const once = JSON.stringify([s.tabs, s.props]); const again = edit(s, e); assert.ok(again.done, again.problem); assert.equal(JSON.stringify([s.tabs, s.props]), once); }
  },
  'an edit never overwrites somebody else\'s change'() {
    const s = sample(), before = JSON.stringify(s.tabs), no = e => { const o = edit(s, e); assert.match(o.problem, /changed in the sheet/); assert.ok(!o.done && o.state); };
    no({ type: 'match', id: 'Fall Match', to: { ...FALL, id: 'X' }, was: { ...FALL, location: 'Elsewhere' } }); no({ type: 'match', id: 'Fall Match', to: { ...FALL, id: 'X' } });
    no({ type: 'shooter', name: 'Ann', to: { name: 'X', nickname: '', active: true }, was: { name: 'Ann', nickname: 'Old', active: true } });
    no({ type: 'course', course: 'Range', to: 'Range', stages: RANGE.slice(0, 7), was: RANGE.slice(0, 6) }); no({ type: 'dropLowest', value: 3, was: 1 });
    assert.match(edit(s, { type: 'drop', kind: 'match', name: 'Fall Match', scores: 7, was: FALL }).problem, /8 scores now/); assert.match(edit(s, { type: 'drop', kind: 'match', name: 'Fall Match', was: FALL }).problem, /scores now/);
    no({ type: 'drop', kind: 'match', name: 'Fall Match', scores: 8 }); no({ type: 'drop', kind: 'match', name: 'Fall Match', scores: 8, was: { ...FALL, date: '2026-12-26' } });
    assert.equal(JSON.stringify(s.tabs), before);
  },
  'refuses edits that would mix up or lose scores'() {
    const s = sample(), before = JSON.stringify([s.tabs, s.props.RENAMES]), ann = { name: 'Ann', nickname: '', active: true }, no = (e, why) => { const o = edit(s, e); assert.match(o.problem || 'saved', why); };
    no({ type: 'match', id: 'Fall Match', to: { ...FALL, id: 'summer match' }, was: FALL }, /already a match/); no({ type: 'match', id: 'Fall Match', to: { ...FALL, course: 'Woods' }, was: FALL }, /Ann has 12 on stage 1/);
    no({ type: 'match', id: 'Fall Match', to: { ...FALL, course: 'Nowhere' }, was: FALL }, /course/); no({ type: 'match', id: 'Fall Match', to: { ...FALL, date: '' }, was: FALL }, /date/); no({ type: 'match', id: 'Nope', to: FALL, was: FALL }, /no longer/);
    no({ type: 'shooter', name: 'Ann', to: { ...ann, name: 'BEN' }, was: ann }, /already a shooter/); no({ type: 'shooter', name: 'Ann', to: { ...ann, name: 'Zed' }, was: ann }, /already has scores in Summer Match/); no({ type: 'drop', kind: 'shooter', name: 'Ann' }, /has scores/);
    no({ type: 'course', course: 'Range', to: 'Range', stages: RANGE.slice(1), was: RANGE }, /no stage 1/); no({ type: 'course', course: 'Range', to: 'Range', stages: RANGE.map(x => x.number === 1 ? { ...x, possible: 11 } : x), was: RANGE }, /12 on stage 1/);
    no({ type: 'course', course: 'Range', to: 'Range', stages: [], was: RANGE }, /Fall Match/); no({ type: 'course', course: 'Range', to: 'woods', stages: RANGE, was: RANGE }, /already a course/); no({ type: 'course', course: '', to: 'Range', stages: RANGE.slice(1) }, /already a course/);
    no({ type: 'assign', kind: 'shooter', from: 'Zed', to: 'Ann' }, /already has scores/); no({ type: 'assign', kind: 'shooter', from: 'Ben', to: 'Ann' }, /on the list now/); no({ type: 'assign', kind: 'shooter', from: 'Zed', to: 'Nobody' }, /no longer/);
    assert.equal(JSON.stringify([s.tabs, s.props.RENAMES]), before);
  },
  'refuses formulas and junk in edits'() {
    const s = sample(), key = signIn(s), before = JSON.stringify([s.tabs, s.props]), ann = { name: 'Ann', nickname: '', active: true }, S = (x, i = 0) => RANGE.map((g, n) => n === i ? { ...g, ...x } : g), C = stages => ({ type: 'course', course: 'Range', to: 'Range', stages, was: RANGE });
    const bad = [...['id', 'location', 'notes'].map(f => ({ type: 'match', id: 'Fall Match', to: { ...FALL, [f]: '=1+1' }, was: FALL })), ...['name', 'nickname'].map(f => ({ type: 'shooter', name: 'Ann', to: { ...ann, [f]: '=1+1' }, was: ann })), { type: 'match', id: 'Fall Match', to: { ...FALL, date: '=A1' }, was: FALL },
      { type: 'course', course: 'Range', to: '=1', stages: RANGE, was: RANGE }, ...[{ name: '=1' }, { name: '' }, { possible: '9' }, { possible: 0 }, { possible: 51 }, { possible: 2.5 }, { possible: null }, { number: 13 }, { number: 2 }, { number: '1' }].map(x => C(S(x))), C('x'), C([null]), C(Array(13).fill(RANGE[0])), { type: 'course', course: '', to: '*', stages: RANGE },
      ...[-1, 1.5, '2', null, 99].map(value => ({ type: 'dropLowest', value, was: 0 })), 'x', 7, true, [], {}, { type: '__proto__' }, { type: 'drop' }, { type: 'drop', kind: 'course', name: 'Range' }, { type: 'assign', kind: 'x', from: 'Zed', to: 'Ann' }, { type: 'match', id: {}, to: [], was: 3 }];
    for (const e of bad) { const o = s.api({ key, edit: e }); assert.ok(o.problem && !o.done, JSON.stringify(e)); } assert.equal(JSON.stringify([s.tabs, s.props]), before);
  },
  'deleting a match clears only its own rows, and its name can be used again'() {
    const s = sample(), was = sample().tabs, r = edit(s, { type: 'drop', kind: 'match', name: 'Fall Match', scores: 8, was: FALL }); assert.ok(r.done); assert.deepEqual(r.state.matches.map(m => m.id), ['Summer Match']); assert.equal(r.state.scores.length, 4);
    assert.deepEqual(s.tabs.Scores.slice(0, 5), was.Scores.slice(0, 5)); assert.match(send(s, { type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1, value: 1 }).rejected[0].reason, /deleted/);
    assert.deepEqual(send(s, { type: 'match', id: 'Fall Match', date: '2027-01-02', course: 'Woods', location: '' }, { type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1, value: 1 }).rejected, []);
  },
  'courses: add, rename, add and remove stages'() {
    const s = sample(), names = st => [...new Set(st.stages.map(x => x.course))]; let r = edit(s, { type: 'course', course: '', to: 'Quarry', stages: [{ number: 1, name: 'Ledge', possible: 8 }, { number: 2, name: 'Pit', possible: 6 }] }); assert.ok(r.done); assert.deepEqual(names(r.state), ['Woods', 'Range', 'Quarry']);
    const next = [...RANGE.slice(0, 7).map(x => x.number === 2 ? { ...x, name: '9/1', possible: 12 } : x)]; r = edit(s, { type: 'course', course: 'Range', to: 'North', stages: next, was: RANGE }); assert.ok(r.done, r.problem);
    assert.deepEqual(r.state.stages.filter(x => x.course === 'North').map(({ course, ...x }) => x), next); assert.equal(r.state.matches[1].course, 'North'); assert.ok(!names(r.state).includes('Range')); assert.equal(r.state.scores.length, 7);
    assert.deepEqual(send(s, { type: 'match', id: 'Late', date: '2027-01-02', course: 'Range', location: '' }).rejected, []); assert.equal(s.getState().matches[2].course, 'North');
    r = edit(s, { type: 'course', course: 'Quarry', to: 'Quarry', stages: [], was: [{ number: 1, name: 'Ledge', possible: 8 }, { number: 2, name: 'Pit', possible: 6 }] }); assert.ok(r.done); assert.ok(!names(r.state).includes('Quarry'));
    s.tabs.Stages.forEach((x, i) => { if (i && !x[0]) x[0] = 'Full' + i; }); assert.match(edit(s, { type: 'course', course: '', to: 'One more', stages: [{ number: 1, name: 'A', possible: 5 }] }).problem, /full/);
  },
  'scores under a name that is not on the list can be given to somebody who is'() {
    const s = sample(); let r = edit(s, { type: 'assign', kind: 'shooter', from: 'Zed', to: 'Dee' }); assert.ok(r.done); assert.deepEqual(hits(r.state, 'Summer Match', 'Dee').slice(0, 3), [10, 9, 11]);
    s.tabs.Scores[8].splice(0, 3, 'Lost', 'Ann', 5); assert.match(edit(s, { type: 'assign', kind: 'match', from: 'Lost', to: 'Fall Match' }).problem, /already has scores/); s.tabs.Scores[8][1] = 'Gus';
    r = edit(s, { type: 'assign', kind: 'match', from: 'Lost', to: 'Fall Match' }); assert.ok(r.done); assert.equal(hits(r.state, 'Fall Match', 'Gus')[0], 5);
    s.tabs.Scores[1][1] = 'ANN'; r = edit(s, { type: 'assign', kind: 'shooter', from: 'ANN', to: 'Ann' }); assert.ok(r.done); assert.equal(s.tabs.Scores[1][1], 'Ann');
  },
  'a Google error at any moment of a rename or delete can be put right by trying again'() {
    const all = [{ type: 'match', id: 'Fall Match', to: { ...FALL, id: 'Winter' }, was: FALL }, { type: 'shooter', name: 'Ann', to: { name: 'Zoe', nickname: '', active: true }, was: { name: 'Ann', nickname: '', active: true } }, { type: 'drop', kind: 'match', name: 'Fall Match', scores: 8, was: FALL }, { type: 'assign', kind: 'shooter', from: 'Zed', to: 'Dee' }];
    for (const e of all) { const good = sample(); edit(good, e); const want = JSON.stringify(good.getState());
      for (let at = 1; at < 14; at++) for (const long of [1, 99]) { const s = sample(); let n = 0; s.beforeWrite(() => { n++; if (n >= at && n < at + long) throw new Error('Service error'); });
        const r = edit(s, e); s.beforeWrite(() => {}); if (!r.done) assert.ok(edit(s, e).done, e.type + at); assert.equal(JSON.stringify(s.getState()), want, e.type + ' ' + at + ' ' + long); } }
  },
  'the rename list stays small enough for Google, and the old script\'s settings still work'() {
    const s = sample(); let was = { name: 'Gus', nickname: '', active: true }; assert.deepEqual(s.getState().renames, []);
    for (let i = 0; i < 90; i++) { const to = { ...was, name: 'Somebody with a long name ' + i }; assert.ok(edit(s, { type: 'shooter', name: was.name, to, was }).done); was = to; } assert.ok(s.props.RENAMES.length <= 8000);
    for (let i = 0; i < 70; i++) { const to = { ...was, name: String.fromCharCode(0x4e00 + i).repeat(38) + i }; assert.ok(edit(s, { type: 'shooter', name: was.name, to, was }).done); was = to; } assert.ok(Buffer.byteLength(s.props.RENAMES) <= 8000);
    const kept = s.props.RENAMES; s.tabs.Scores[8].splice(0, 3, 'Fall Match', 'q'.repeat(9000), 1); assert.ok(edit(s, { type: 'assign', kind: 'shooter', from: 'q'.repeat(9000), to: 'Dee' }).done); assert.equal(s.props.RENAMES, kept);
    s.looks.n = 0; const key = signIn(s); s.looks.n = 0; for (let i = 0; i < 100; i++) s.api({ key }); assert.ok(s.looks.n <= 2);
  },
  'an add that is sent again after somebody renamed it does not come back'() {
    const s = sample(), M = { type: 'match', id: 'New', date: '2027-01-01', course: 'Range', location: '', tag: 'm1' }, P = { type: 'shooter', name: 'Matt', nickname: '', tag: 'p1' }, sc = (stage, value) => ({ type: 'score', match: 'New', shooter: 'Matt', stage, value, was: [null] });
    const st = send(s, M, P, sc(1, 5)).state; edit(s, { type: 'match', id: 'New', to: { ...st.matches[2], id: 'New Year' }, was: st.matches[2] }); edit(s, { type: 'shooter', name: 'Matt', to: { ...st.shooters[7], name: 'Matt S' }, was: st.shooters[7] });
    const r = send(s, { ...M, sent: true }, { ...P, sent: true }, sc(1, 5), sc(2, 6)); assert.deepEqual(r.rejected, []); assert.deepEqual(r.state.matches.map(m => m.id), ['Summer Match', 'Fall Match', 'New Year']); assert.equal(r.state.shooters.length, 8);
    assert.deepEqual(r.state.scores.filter(x => /^New/.test(x.match)).map(x => [x.match, x.shooter, x.hits[0], x.hits[1]]), [['New Year', 'Matt S', 5, 6]]);
    const again = send(s, { ...M, tag: 'm2' }, { type: 'score', match: 'New', shooter: 'Ann', stage: 1, value: 3, was: [null] }).state; assert.equal(hits(again, 'New', 'Ann')[0], 3); // a new match that really is new
  },
  'an add that failed is tried again, not remembered as done'() {
    const s = sample(), op = { type: 'shooter', name: 'Hal', nickname: '', tag: 'h' }; let n = 0; s.ctx.SpreadsheetApp.flush = () => { if (n++ < 2) { s.tabs.Shooters[8].fill(''); throw new Error('Service error'); } };
    assert.equal(send(s, op).rejected.length, 1); assert.deepEqual(send(s, op).rejected, []); assert.equal(s.getState().shooters[7].name, 'Hal');
  },
  'scores for a name that was refused do not follow an older rename'() {
    const s = sample(); edit(s, { type: 'match', id: 'Fall Match', to: { ...FALL, id: 'Winter' }, was: FALL });
    const r = send(s, { type: 'match', id: 'Fall Match', date: '2027-01-01', course: 'Nowhere' }, { type: 'score', match: 'Fall Match', shooter: 'Dee', stage: 1, value: 9, was: [null] }); assert.equal(r.rejected.length, 2); assert.equal(hits(r.state, 'Winter', 'Dee'), undefined);
  },
  'late scores for a renamed and then deleted match never land in a new one'() {
    const s = sample(), B = { ...FALL, id: 'B' }; edit(s, { type: 'match', id: 'Fall Match', to: B, was: FALL }); assert.match(edit(s, { type: 'drop', kind: 'match', name: 'Fall Match', scores: 8, was: FALL }).problem, /called B now/);
    assert.ok(edit(s, { type: 'drop', kind: 'match', name: 'B', scores: 8, was: B }).done); send(s, { type: 'match', id: 'B', date: '2027-02-01', course: 'Range', location: '' });
    assert.match(send(s, { type: 'score', match: 'Fall Match', shooter: 'Dee', stage: 1, value: 9, was: [null] }).rejected[0].reason, /not in the sheet/);
    send(s, { type: 'score', match: 'B', shooter: 'Dee', stage: 1, value: 9, was: [null] }); assert.match(edit(s, { type: 'drop', kind: 'match', name: 'B', scores: 8, was: B }).problem, /changed/); assert.equal(s.getState().scores.length, 5);
  },
  'a name that is on the list twice is never renamed or deleted'() {
    for (const twin of ['Fall Match', 'fall match']) { const s = sample(); s.tabs.Matches[3].splice(0, 4, twin, new Date(2026, 11, 27), 'Range', 'Club'); const was = { ...FALL, id: twin }, before = JSON.stringify([s.tabs, s.props.RENAMES]);
      for (const e of [{ type: 'drop', kind: 'match', name: twin, scores: 8, was }, { type: 'match', id: twin, to: { ...was, id: 'Winter' }, was }, { type: 'match', id: twin, to: { ...was, id: 'FALL MATCH' }, was }]) assert.match(edit(s, e).problem, /more than once/); assert.equal(JSON.stringify([s.tabs, s.props.RENAMES]), before);
      assert.ok(edit(s, { type: 'match', id: twin, to: { ...was, location: 'Here' }, was }).done); assert.equal(s.getState().scores.filter(x => x.match === 'Fall Match').length, 3); }
    for (const twin of ['Ann', 'ann']) { const s = sample(), was = { name: twin, nickname: '', active: true }; s.tabs.Shooters[8].splice(0, 3, twin, '', true); assert.match(edit(s, { type: 'shooter', name: twin, to: { ...was, name: 'Ann B' }, was }).problem, /more than once/); assert.ok(edit(s, { type: 'shooter', name: twin, to: { ...was, nickname: 'A' }, was }).done); assert.equal(s.getState().scores.filter(x => x.shooter === 'Ann').length, 2); }
    const s = sample(); s.tabs.Shooters[8].splice(0, 3, 'Gus', '', true); assert.match(edit(s, { type: 'drop', kind: 'shooter', name: 'Gus' }).problem, /more than once/);
  },
  'moving scores never gives one shooter two rows in a match'() {
    const s = sample(), no = (from, why) => { const before = JSON.stringify([s.tabs, s.props.RENAMES]); assert.match(edit(s, { type: 'assign', kind: 'shooter', from, to: from ? 'Ann' : 'Gus' }).problem, why); assert.equal(JSON.stringify([s.tabs, s.props.RENAMES]), before); };
    s.tabs.Scores[8].splice(0, 3, 'Fall Match', '', 5); s.tabs.Scores[9].splice(0, 3, 'Fall Match', '', 7); no('', /no name/); s.tabs.Scores[8][1] = 'ann'; no('ann', /already has scores/); s.tabs.Scores[8].splice(0, 3, 'New One', 'Zoe', 5); s.tabs.Scores[9].splice(0, 3, 'new one', 'Zoe', 7); no('Zoe', /twice/);
    s.tabs.Scores[9][0] = 'New One'; assert.match(edit(s, { type: 'assign', kind: 'match', from: 'New One', to: 'Fall Match' }).problem, /twice/);
  },
  'an edit leaves what was typed by hand alone'() {
    const s = sample(), loc = 'Some Rifle Club, 12345 County Road 137, Somewhere, Colorado 80000 (gate on the left)', notes = 'Line one\nLine two ' + 'x'.repeat(600); s.tabs.Matches[2][3] = loc; s.tabs.Matches[2][4] = notes; const was = s.getState().matches[1], flat = x => x.replace(/\s+/g, ' ').trim();
    let r = edit(s, { type: 'match', id: 'Fall Match', to: { ...was, date: '2026-12-28', location: flat(loc), notes: flat(notes) }, was }); assert.ok(r.done, r.problem); assert.deepEqual(r.state.matches[1], { ...was, date: '2026-12-28' });
    r = edit(s, { type: 'match', id: 'Fall Match', to: { ...r.state.matches[1], location: flat(loc).replace('left', 'right') }, was: r.state.matches[1] }); assert.equal(r.state.matches[1].location, loc.replace('left', 'right').slice(0, loc.length));
    s.tabs.Stages[4][3] = 60; s.tabs.Stages[5][2] = 'Tin  Cans '; const old = s.getState().stages.filter(x => x.course === 'Range').map(x => ({ number: x.number, name: x.name, possible: Math.min(x.possible, 50) }));
    r = edit(s, { type: 'course', course: 'Range', to: 'Range', stages: old.map((x, i) => ({ ...x, name: i === 3 ? 'Roof' : flat(x.name) })), was: old }); assert.ok(r.done, r.problem); assert.equal(s.tabs.Stages[4][3], 60); assert.equal(s.tabs.Stages[5][2], 'Tin  Cans '); assert.equal(s.tabs.Stages[7][2], 'Roof');
  },
  'a course spelled with a stray space can be edited, and other capitals are another course'() {
    const s = sample(); s.tabs.Stages.forEach(x => { if (x[0] === 'Range') x[0] = 'Range '; }); s.tabs.Matches[2][2] = 'Range '; const was = { ...FALL, course: 'Range ' }; let r = edit(s, { type: 'match', id: 'Fall Match', to: { ...was, course: 'Range', location: 'X' }, was }); assert.ok(r.done, r.problem); assert.equal(r.state.matches[1].course, 'Range ');
    r = send(s, { type: 'match', id: 'New', date: '2027-01-01', course: 'Range ', location: '' }, { type: 'score', match: 'New', shooter: 'Ann', stage: 1, value: 3, was: [null] }); assert.deepEqual(r.rejected, []); assert.equal(r.state.matches[2].course, 'Range ');
    const t = sample(), one = [{ number: 1, name: 'Oops', possible: 10 }]; t.tabs.Stages[12].splice(0, 4, 'range', 1, 'Oops', 10); r = edit(t, { type: 'course', course: 'range', to: 'Club', stages: one, was: one }); assert.ok(r.done); assert.equal(r.state.matches[1].course, 'Range');
  },
  'sending a finished new course again does not undo a later change'() {
    const s = sample(), add = { type: 'course', course: '', to: 'Quarry', stages: RANGE }; assert.ok(edit(s, add).done); assert.ok(edit(s, { type: 'course', course: 'Quarry', to: 'Quarry', stages: RANGE.slice(0, 7), was: RANGE }).done);
    assert.match(edit(s, add).problem, /already a course/); assert.equal(s.getState().stages.filter(x => x.course === 'Quarry').length, 7);
  },
  'a match set up for scores already there needs a course they fit'() {
    const s = sample(); s.tabs.Matches[2].splice(0, 5, '', '', '', '', ''); const M = { type: 'match', id: 'Fall Match', date: '2027-01-01', location: '' };
    assert.match(send(s, { ...M, course: 'Woods' }).rejected[0].reason, /would/); assert.deepEqual(send(s, { ...M, course: 'Range' }).rejected, []);
  },
  'a Google error at any moment of a course edit can be put right by trying again'() {
    const far = s => { s.tabs.Stages[15] = s.tabs.Stages[11].slice(); s.tabs.Stages[11] = Array(20).fill(''); s.tabs.Stages[11].splice(0, 4, 'Between', 1, 'One', 5); }; // the last stage sits below another course
    const Q = RANGE.map(x => ({ ...x, name: x.name + ' Q' })), all = [{ course: '', to: 'Quarry', stages: Q }, { course: 'Range', to: 'North', stages: RANGE, was: RANGE }, { course: 'Range', to: 'North', stages: Q.slice(0, 5), was: RANGE }, { course: 'Range', to: 'RANGE', stages: Q, was: RANGE }, { course: 'Range', to: 'Range', stages: Q.concat({ number: 9, name: 'Nine', possible: 9 }), was: RANGE }, { course: 'Range', to: 'Range', stages: Q.slice(0, 4), was: RANGE }];
    let broke = 0; for (const split of [false, true]) for (const c of all) { const e = { type: 'course', ...c }, mk = () => { const s = sample(); if (split) far(s); return s; }, good = mk(), first = edit(good, e); assert.ok(first.done, first.problem); const want = JSON.stringify(good.getState());
      for (let at = 1; at < 16; at++) for (const long of [1, 2, 99]) { const s = mk(); let n = 0; s.beforeWrite(() => { n++; if (n >= at && n < at + long) throw new Error('Service error'); });
        const r = edit(s, e); s.beforeWrite(() => {}); if (!r.done) { broke++; const again = edit(s, e); assert.ok(again.done, [split, c.course, c.to, at, long, again.problem].join()); } assert.equal(JSON.stringify(s.getState()), want, [split, c.course, c.to, at, long].join()); } } assert.ok(broke > 20);
  },
  'a full Scores tab says so'() {
    const s = sample(); s.tabs.Scores.forEach((r, i) => { if (i > 7) { r[0] = 'Fall Match'; r[1] = 'q' + i; r[2] = 1; } });
    assert.match(send(s, { type: 'score', match: 'Fall Match', shooter: 'Dee', stage: 1, value: 1 }).rejected[0].reason, /full/);
  },
};
let bad = 0;
for (const [n, f] of Object.entries(tests)) { try { f(); console.log('ok   ' + n); } catch (e) { bad++; console.log('FAIL ' + n + '\n     ' + e.message.split('\n').slice(0, 6).join('\n     ')); } }
process.exit(bad ? 1 : 0);

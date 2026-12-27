// node dev/test.js [snapshot.json]   Runs the real Code.gs against the fake sheet.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { load } = require('./fake-sheet');
const sample = () => load(JSON.parse(fs.readFileSync(path.join(__dirname, 'sample.json'), 'utf8')));
const s0 = sample;
let seq = 0;
const send = (s, ...ops) => s.saveBatch({ client: 't', seq: ++seq, ops });
const hits = (st, m, n) => (st.scores.find(r => r.match === m && r.shooter === n) || {}).hits;
const tests = {
  'no passcode, no data and no changes'() {
    const s = sample(), before = JSON.stringify(s.tabs), batch = { client: 'z', seq: 1, ops: [{ type: 'score', match: 'Fall Match', shooter: 'Ann', stage: 1, value: 1 }] };
    for (const r of [{}, null, { pass: '' }, { pass: 'nope' }, { pass: 'nope', batch }, { batch }]) { const o = s.api(r); assert.equal(o.error, 'passcode'); assert.ok(!o.state); }
    assert.equal(JSON.parse(s.doPost(JSON.stringify({ batch }))).error, 'passcode'); assert.equal(JSON.stringify(s.tabs), before);
  },
  'passcode not set up means locked shut'() { const s = sample(); delete s.props.PASSCODE; for (const p of [undefined, '', 'null', 'undefined']) assert.equal(s.api({ pass: p }).error, 'setup'); s.props.PASSCODE = '1234567'; assert.equal(s.api({ pass: '1234567' }).error, 'setup'); },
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
    assert.equal(hits(s.saveBatch({ client: 'x', seq: 8, ops: op(1) }).state, 'Fall Match', 'Ann')[0], 5);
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
      { type: 'shooter', name: '  =Hal ', nickname: '' }, { type: 'score', match: '9/1', shooter: '=Hal', stage: 1, value: 12 });
    assert.deepEqual(r.rejected, []); assert.equal(r.state.matches[2].date, '2027-03-06'); assert.equal(hits(r.state, '9/1', '=Hal')[0], 12);
    assert.equal(s.tabs.Shooters[8][2], true);
  },
  'does not duplicate a match or shooter'() {
    const r = send(sample(), { type: 'match', id: 'fall match', date: '2027-01-01', course: 'Range' }, { type: 'shooter', name: 'ANN' });
    assert.equal(r.state.matches.length, 2); assert.equal(r.state.shooters.length, 7);
  },
  'a full Scores tab says so'() {
    const s = sample(); s.tabs.Scores.forEach((r, i) => { if (i > 7) { r[0] = 'Fall Match'; r[1] = 'q' + i; r[2] = 1; } });
    assert.match(send(s, { type: 'score', match: 'Fall Match', shooter: 'Dee', stage: 1, value: 1 }).rejected[0].reason, /full/);
  },
};
let bad = 0;
for (const [n, f] of Object.entries(tests)) { try { f(); console.log('ok   ' + n); } catch (e) { bad++; console.log('FAIL ' + n + '\n     ' + e.message.split('\n').slice(0, 6).join('\n     ')); } }
process.exit(bad ? 1 : 0);

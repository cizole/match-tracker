/**
 * Match Tracker: lets the web page read and write this one spreadsheet.
 * Lives inside the match sheet (Extensions > Apps Script), deployed as a web app.
 *
 * SETUP: Project Settings > Script Properties > add PASSCODE (12 or more characters, such
 * as four random words). Until that is set nothing can be read or changed. Change it there any time to
 * sign out every scorer. View-only links have their own code, VIEW.
 *
 * @OnlyCurrentDoc
 */

var STAGES_MAX = 12;       // Scores columns C:N
var FIRST_STAGE_COL = 3;   // column C

/** Opening the link in a browser shows nothing useful. The page uses doPost. */
function doGet() {
  return ContentService.createTextOutput('Match Tracker is running.');
}

/** The page lives on GitHub and posts its requests here. */
function doPost(e) {
  var out;
  try { out = api(JSON.parse(e.postData.contents)); }
  catch (err) { out = { error: 'failed', message: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * The only way in. Nothing is read or changed without the passcode, or the device
 * key that a right passcode earns. A view link can read results and nothing else.
 * request = { pass: '...' } or { key: '...' }, plus batch: {...} to save changes,
 *           or edit: {...} to change the setup, or link: 'get' / 'new' for the view link's code.
 * request = { viewer: '...' } from a view link.
 */
function api(request) {
  request = request || {};
  seen_ = {};
  // Stops here whatever else was sent, so a view link can never reach the code that saves.
  // Viewers get a plain message, because Google's own errors can name the spreadsheet.
  if (request.viewer !== undefined) {
    try { return viewer_(request.viewer); }
    catch (err) { return { error: 'failed', message: 'The results can\'t be read right now.' }; }
  }
  var entry = checkEntry_(request);
  if (entry.error) return entry;
  var out = request.link ? { link: viewCode_(request.link === 'new') } :
    request.edit ? saveEdit_(request.edit) :
    request.batch ? saveBatch_(request.batch) : { state: getState_() };
  if (entry.key) out.key = entry.key;
  return out;
}

/**
 * A device that has signed in sends its key, so strangers guessing passcodes can lock
 * the sign-in screen but never a device that is already scoring. The key is 256 bits, so
 * it cannot be guessed. It is made from the passcode, so a new passcode ends every key within a minute.
 */
function checkEntry_(request) {
  // Google allows so many looks at the settings a day. Strangers must not be able to use
  // them up, so everything but a real try at the passcode goes by a note kept for a minute.
  if (request.key || !request.pass) {
    var good = noted_('scorerkey', keyNow_);
    if (good === 'setup') return setup_();
    if (!request.key) return { error: 'passcode', message: 'Enter the passcode.' };
    if (typeof request.key === 'string' && request.key.length > 40 && request.key === good) return {};
    return { error: 'passcode', message: 'The passcode was changed. Enter the new one.' };
  }

  // The page always sends text. Anything else could fail below before it counted as a miss.
  if (typeof request.pass !== 'string') return { error: 'passcode', message: 'That passcode is not right.' };
  var cache = CacheService.getScriptCache();
  if (cache.get('locked')) return locked_();
  var store = PropertiesService.getScriptProperties(), props = store.getProperties();
  if (passcode_(props).length < 12) return setup_();
  if (misses_(props).count >= 20) return locked_();

  // One guess at a time, so a flood of them cannot slip past the count.
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    props = store.getProperties();
    var real = passcode_(props), misses = misses_(props);
    if (real.length < 12) return setup_();
    if (misses.count >= 20) return locked_();
    if (request.pass !== real) {
      store.setProperty('MISSES', JSON.stringify({ count: misses.count + 1, until: Date.now() + 600000 }));
      if (misses.count + 1 >= 20) note_('locked', 'yes', 600);
      return { error: 'passcode', message: 'That passcode is not right.' };
    }
    var made = props.SECRET;
    if (!made) {
      made = Utilities.getUuid() + Utilities.getUuid();
      store.setProperty('SECRET', made);
    }
    var key = deviceKey_(real, made);
    note_('scorerkey', key, 60);
    return { key: key };
  } finally {
    lock.releaseLock();
  }
}

function passcode_(props) { return String(props.PASSCODE || '').trim(); }

function setup_() {
  return { error: 'setup', message: 'The sheet script needs a passcode of at least 12 characters first.' };
}

/** The key a signed-in device should have right now. */
function keyNow_() {
  var props = PropertiesService.getScriptProperties().getProperties(), real = passcode_(props);
  return real.length < 12 ? 'setup' : props.SECRET ? deviceKey_(real, props.SECRET) : 'none';
}

/** Something from the settings, looked up at most a time or two a minute. */
function noted_(name, look) {
  var cache = CacheService.getScriptCache(), value = cache.get(name);
  if (value) return value;
  var first = look();
  note_(name, first, 60);
  // Look again. If it changed in the meantime, that note may be the old one, so drop it.
  value = look();
  if (value !== first) cache.remove(name);
  return value;
}

/** If Google won't keep the note, everything still works, only with more looking up. */
function note_(name, value, seconds) {
  try { CacheService.getScriptCache().put(name, value, seconds); } catch (err) {}
}

function misses_(props) {
  var m = JSON.parse(props.MISSES || '{}');
  return m.until > Date.now() ? m : { count: 0 };
}

function locked_() {
  return { error: 'locked', message: 'Too many wrong passcodes. Try again in 10 minutes.' };
}

function deviceKey_(passcode, secret) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(passcode, secret));
}

/* ---------------------------------------------------------------- view link */

/** The results for somebody with a view link. It reads the sheet at most about twice a minute, however many are watching. */
function viewer_(code) {
  var cache = CacheService.getScriptCache();
  var real = noted_('viewcode', viewNow_);
  if (typeof code !== 'string' || !/^[0-9a-f]{32}$/.test(code) || code !== real) {
    return { error: 'viewer', message: 'This link doesn\'t work any more. Ask for the new one.' };
  }
  var saved = cache.get('results');
  if (saved) return { state: JSON.parse(saved) };
  var state = onlyResults_(getState_());
  // Google refuses to hold very large answers. Then each viewer just reads the sheet.
  note_('results', JSON.stringify(state), 30);
  return { state: state };
}

function viewNow_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  return passcode_(props).length >= 12 && props.VIEW || 'off';
}

/** Only what the results screens need. No nicknames, no locations, no matches or courses nobody has shot yet. */
function onlyResults_(state) {
  var scores = state.scores.filter(function (r) { return r.hits.some(function (h) { return h !== null; }); });
  var matches = state.matches.filter(function (m) { return scores.some(function (r) { return r.match === m.id; }); });
  return {
    matches: matches.map(function (m) { return { id: m.id, date: m.date, course: m.course }; }),
    shooters: state.shooters.filter(function (s) { return s.active; }).map(function (s) { return { name: s.name, active: true }; }),
    stages: state.stages.filter(function (g) { return matches.some(function (m) { return m.course === g.course; }); }),
    scores: scores,
    dropLowest: state.dropLowest
  };
}

/** The random code inside the view link. A fresh one ends the old link and leaves signed-in devices alone. */
function viewCode_(fresh) {
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var code = props.getProperty('VIEW');
    if (!code || fresh) {
      code = Utilities.getUuid().replace(/-/g, '');
      props.setProperty('VIEW', code);
    }
    note_('viewcode', code, 60);
    return code;
  } finally {
    lock.releaseLock();
  }
}

/** Everything the page shows, as plain strings and numbers. */
function getState_() {
  return readState_(SpreadsheetApp.getActiveSpreadsheet());
}

/**
 * Apply a batch of changes from the page, then return the fresh state.
 * batch = { client: 'abc', seq: 12, ops: [...] }
 *   { type: 'match',   id, date: 'yyyy-mm-dd', course, location }
 *   { type: 'shooter', name, nickname }
 *   { type: 'score',   match, shooter, stage: 1-12, value: number or null, was: [...] }
 * A match or shooter also has a tag, a random text of its own.
 * was lists what the device knew to be in the cell. Anything else there means somebody
 * changed it since, so the score is handed back instead of overwriting theirs.
 * Every op says what the value should BE, so sending a batch twice is harmless.
 */
function saveBatch_(batch) {
  if (!Array.isArray(batch.ops) || batch.ops.length > 100) throw new Error('That is not a list of changes.');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var rejected = [];
    var cache = CacheService.getScriptCache();
    var key = 'seq_' + String(batch.client).slice(0, 40);
    var last = Number(cache.get(key) || 0);

    // A slow request that lands after a newer one must not undo it.
    if (!(Number(batch.seq) >= last)) return { error: 'failed', message: 'A newer change from this device got here first.' };
    cache.put(key, String(batch.seq), 21600);
    batch.ops.forEach(function (op) {
      // An add that already got here must not come back, even if somebody has renamed it since.
      var tag = op && typeof op.tag === 'string' && 'add_' + op.tag.slice(0, 40);
      if (tag && cache.get(tag)) return;
      var problem = tryOp_(ss, op);
      if (!problem) { if (tag) note_(tag, 'yes', 21600); return; }
      rejected.push({ op: op, reason: problem });
      // Scores meant for a name that was refused must not follow an older rename to somewhere else.
      if (op && op.type === 'match') forgetRename_('match', clean_(op.id, 60));
      if (op && op.type === 'shooter') forgetRename_('shooter', clean_(op.name, 40));
    });
    seen_ = {};
    return { state: readState_(ss), rejected: rejected };
  } finally {
    lock.releaseLock();
  }
}

/** One change the sheet will not take must not hold up the rest. Google has brief hiccups, so try twice. */
function tryOp_(ss, op, apply) {
  for (var tries = 1; ; tries++) {
    try {
      var problem = (apply || applyOp_)(ss, op);
      SpreadsheetApp.flush();
      return problem;
    } catch (err) {
      if (tries === 2) return 'The sheet refused it: ' + String(err && err.message || err);
      seen_ = {};
      Utilities.sleep(500);
    }
  }
}

function applyOp_(ss, op) {
  if (op.type === 'match') return addMatch_(ss, op);
  if (op.type === 'shooter') return addShooter_(ss, op);
  if (op.type === 'score') return setScore_(ss, op);
  return 'Unknown change.';
}

function addMatch_(ss, op) {
  var id = clean_(op.id, 60);
  var course = String(op.course), listed = function (c) { return readStages_(ss).some(function (s) { return s.course === c; }); };
  if (!listed(course)) course = clean_(course, 60);
  if (!listed(course)) course = renamed_('course', course) || course;
  if (!id) return 'The match needs a name.';
  if (unsafe_(id) || unsafe_(clean_(op.location, 60))) return UNSAFE_NAME;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(op.date || '')) return 'The match needs a date.';
  if (!listed(course)) {
    return 'That course is not on the Stages tab.';
  }
  if (readMatches_(ss).some(function (m) { return same_(m.id, id); })) return null;
  var problem = misfit_(ss, [id], course, readStages_(ss)); // scores can be there before the match is
  if (problem) return problem;

  var sh = ss.getSheetByName('Matches');
  var row = firstEmptyRow_(sh, 1);
  if (!row) return 'The Matches tab is full.';
  putRow_(sh, row, [1, 3, 4], [id, op.date, course, clean_(op.location, 60)]);
  forgetRename_('match', id);
  seen_ = {};
  return null;
}

function addShooter_(ss, op) {
  var name = clean_(op.name, 40);
  if (!name) return 'The shooter needs a name.';
  if (unsafe_(name) || unsafe_(clean_(op.nickname, 40))) return UNSAFE_NAME;
  if (readShooters_(ss).some(function (s) { return same_(s.name, name); })) return null;

  var sh = ss.getSheetByName('Shooters');
  var row = firstEmptyRow_(sh, 1);
  if (!row) return 'The Shooters tab is full.';
  putRow_(sh, row, [1, 2], [name, clean_(op.nickname, 40), true]);
  forgetRename_('shooter', name);
  seen_ = {};
  return null;
}

function setScore_(ss, op) {
  var stage = op.stage, value = op.value, blank = value === null;
  if (typeof stage !== 'number' || !blank && typeof value !== 'number') return 'That is not a score.';
  if (stage % 1 !== 0 || stage < 1 || stage > STAGES_MAX) return 'That stage does not exist.';

  var match = find_(readMatches_(ss), 'id', op.match) || find_(readMatches_(ss), 'id', renamed_('match', op.match));
  if (!match) return 'The match "' + op.match + '" is not in the sheet. It may have been deleted, or renamed there by hand.';
  var shooter = find_(readShooters_(ss), 'name', op.shooter) ? op.shooter : renamed_('shooter', op.shooter) || op.shooter;
  var info = readStages_(ss).filter(function (s) {
    return s.course === match.course && s.number === stage;
  })[0];
  if (!info) return match.course + ' has no stage ' + stage + '.';
  if (!blank && (value % 1 !== 0 || value < 0 || value > info.possible)) {
    return info.name + ' only has ' + info.possible + ' possible.';
  }

  var sh = ss.getSheetByName('Scores');
  var rows = sh.getRange(2, 1, sh.getMaxRows() - 1, 2 + STAGES_MAX).getValues();
  var at = -1, free = -1;
  for (var i = 0; i < rows.length; i++) {
    if (same_(rows[i][0], match.id) && same_(rows[i][1], shooter)) { at = i; break; }
    if (free < 0 && rows[i].join('') === '') free = i;
  }

  var now = at < 0 ? '' : rows[at][1 + stage];
  if (typeof now !== 'number') now = null;
  if (now === value) return null;
  if (Array.isArray(op.was) && op.was.indexOf(now) < 0) {
    return now === null ? 'Somebody has cleared that score in the sheet.' : 'The sheet already has ' + now + '.';
  }

  if (at < 0) {
    if (blank) return null;
    var known = find_(readShooters_(ss), 'name', shooter);
    if (!known) return op.shooter + ' is not on the Shooters tab.';
    if (free < 0) return 'The Scores tab is full.';
    var row = [match.id, known.name];
    while (row.length < 1 + stage) row.push('');
    putRow_(sh, free + 2, [1, 2], row.concat(value));
    return null;
  }

  var cell = sh.getRange(at + 2, FIRST_STAGE_COL + stage - 1);
  if (!blank) { cell.setValue(value); return null; }
  rows[at][1 + stage] = '';
  // A row with no scores left would still count as a match shot, so free the whole row.
  if (rows[at].slice(2).join('') === '') sh.getRange(at + 2, 1, 1, 2 + STAGES_MAX).clearContent();
  else cell.clearContent();
  return null;
}

/* ---------------------------------------------------------------- editing the setup */

/**
 * One change to the setup, made while the device has signal. Then the fresh state.
 *   { type: 'match',    id, to: { id, date, course, location, notes }, was: {...} }
 *   { type: 'shooter',  name, to: { name, nickname, active }, was: {...} }
 *   { type: 'course',   course ('' for a new one), to, stages: [{ number, name, possible }], was: [...] }
 *                       no stages removes the course
 *   { type: 'assign',   kind: 'match' or 'shooter', from, to }   scores under a name that isn't on the list
 *   { type: 'drop',     kind: 'match' or 'shooter', name, was: {...}, scores: how many the person was told about }
 *   { type: 'dropLowest', value, was }
 * was is what the device showed. If the sheet has something else by now, nothing is changed.
 * Sending the same edit twice is harmless, in case only the answer got lost.
 */
function saveEdit_(edit) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var problem = tryOp_(ss, edit, applyEdit_);
    CacheService.getScriptCache().remove('results');
    seen_ = {};
    var out = { state: readState_(ss) };
    if (problem) out.problem = problem; else out.done = true;
    if (!problem) CacheService.getScriptCache().remove('adding');
    return out;
  } finally {
    lock.releaseLock();
  }
}

function applyEdit_(ss, e) {
  if (!e || typeof e !== 'object') return 'Unknown change.';
  if (e.type === 'match') return editMatch_(ss, e, e.to || {}, e.was || {});
  if (e.type === 'shooter') return editShooter_(ss, e, e.to || {}, e.was || {});
  if (e.type === 'course') return editCourse_(ss, e);
  if (e.type === 'assign') return assign_(ss, e);
  if (e.type === 'drop' && e.kind === 'match') return dropMatch_(ss, e);
  if (e.type === 'drop' && e.kind === 'shooter') return dropShooter_(ss, e);
  if (e.type === 'dropLowest') return dropLowest_(ss, e);
  return 'Unknown change.';
}

var CHANGED = 'It was changed in the sheet since you opened it. Look at it again, then make your change.';

function editMatch_(ss, e, to, was) {
  var old = String(e.id), next = { id: keep_(to.id, was.id, 60), date: String(to.date || ''), course: keep_(to.course, was.course, 60), location: keep_(to.location, was.location, 60), notes: keep_(to.notes, was.notes, 500) };
  if (!next.id.trim()) return 'The match needs a name.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date)) return 'The match needs a date.';
  var row = rowOf_(ss, 'Matches', 5, old) || (renamed_('match', old) === next.id && rowOf_(ss, 'Matches', 5, next.id));
  if (!row) return 'That match is no longer in the sheet.';
  var now = matchFrom_(ss, body_(ss, 'Matches', 5)[row - 2]), fields = ['id', 'date', 'course', 'location', 'notes'];
  if (!alike_(now, was, fields) && !alike_(now, next, fields)) return CHANGED;
  if (next.id !== now.id && unsafe_(next.id) || next.location !== now.location && unsafe_(next.location)) return UNSAFE_NAME;
  if (next.notes !== now.notes && /^[=+\-@']/.test(next.notes)) return 'Notes can\'t start with = + - @ or \'';
  if (!readStages_(ss).some(function (s) { return s.course === next.course; })) return 'That course is not on the Stages tab.';
  var there = rowOf_(ss, 'Matches', 5, next.id);
  if (there && there !== row && !same_(next.id, now.id)) return 'There is already a match called ' + next.id + '.';
  var problem = next.id !== old && twins_(ss, 'Matches', 5, old) || clash_(ss, 0, old, next.id);
  if (!problem && next.course !== now.course) problem = misfit_(ss, [old, now.id], next.course, readStages_(ss));
  if (problem) return problem;

  if (next.id !== old) addRename_('match', old, next.id);
  putRow_(ss.getSheetByName('Matches'), row, [1, 3, 4, 5], [next.id, next.date, next.course, next.location, next.notes]);
  if (next.id !== old) renameCells_(ss, 'Scores', 0, old, next.id);
  retarget_(ss, 'Match Day', old, next.id);
  return null;
}

function editShooter_(ss, e, to, was) {
  var old = String(e.name), next = { name: keep_(to.name, was.name, 40), nickname: keep_(to.nickname, was.nickname, 40), active: to.active === true };
  if (!next.name.trim()) return 'The shooter needs a name.';
  var row = rowOf_(ss, 'Shooters', 3, old) || (renamed_('shooter', old) === next.name && rowOf_(ss, 'Shooters', 3, next.name));
  if (!row) return 'That shooter is no longer in the sheet.';
  var now = shooterFrom_(body_(ss, 'Shooters', 3)[row - 2]), fields = ['name', 'nickname', 'active'];
  if (!alike_(now, was, fields) && !alike_(now, next, fields)) return CHANGED;
  if (next.name !== now.name && unsafe_(next.name) || next.nickname !== now.nickname && unsafe_(next.nickname)) return UNSAFE_NAME;
  var there = rowOf_(ss, 'Shooters', 3, next.name);
  if (there && there !== row && !same_(next.name, now.name)) return 'There is already a shooter called ' + next.name + '.';
  var problem = next.name !== old && twins_(ss, 'Shooters', 3, old) || clash_(ss, 1, old, next.name);
  if (problem) return problem;

  if (next.name !== old) addRename_('shooter', old, next.name);
  putRow_(ss.getSheetByName('Shooters'), row, [1, 2], [next.name, next.nickname, next.active]);
  if (next.name !== old) renameCells_(ss, 'Scores', 1, old, next.name);
  retarget_(ss, 'Stage Stats', old, next.name);
  return null;
}

function editCourse_(ss, e) {
  var old = String(e.course || ''), was = old && Array.isArray(e.was) ? e.was.filter(Boolean) : [];
  if (!Array.isArray(e.stages) || e.stages.length > STAGES_MAX) return 'A course can have up to ' + STAGES_MAX + ' stages.';
  var next = e.stages.map(function (s) {
    s = s || {};
    var before = was.filter(function (w) { return w.number === s.number; })[0] || {};
    return { number: s.number, name: keep_(s.name, before.name, 60), possible: s.possible };
  });
  var to = next.length ? keep_(e.to, old, 60) : old;
  if (!to.trim()) return 'The course needs a name.';
  var all = readStages_(ss), listed = function (c) { return all.filter(function (s) { return s.course === c; }); };
  // A rename that Google cut short leaves stages under both names. Trying again finishes it.
  var moving = old && to !== old && (same_(old, to) || renamed_('course', old) === to);
  if (old && !listed(old).length && !(moving && listed(to).length)) return next.length ? 'That course is no longer in the sheet.' : null;
  var now = !old ? listed(to) : moving ? listed(old).concat(listed(to)) : listed(old);
  var adding = JSON.stringify([to, next]), finished = alikeStages_(now, next);
  var expected = finished || (old ? alikeStages_(now, was) || was.length && halfway_(now, was, next, old, to) :
    !now.length || CacheService.getScriptCache().get('adding') === adding && now.every(function (s) { return next.some(function (n) { return alikeStage_(s, n); }); }));
  var taken = 'There is already a course called ' + to + '.';
  if (to !== old && all.some(function (s) { return s.course !== old && s.course !== to && same_(s.course, to); })) return taken;
  if (old && to !== old && listed(to).length && !(moving && expected)) return taken;
  if (!expected) return old ? CHANGED : taken;
  if (to !== old && !listed(to).length && unsafe_(to)) return UNSAFE_NAME;
  var before = {}, used = {}, problem = null;
  now.forEach(function (s) { before[s.number] = s; });
  next.forEach(function (s) {
    var had = before[s.number];
    if (typeof s.number !== 'number' || s.number % 1 !== 0 || s.number < 1 || s.number > STAGES_MAX || used[s.number]) problem = problem || 'The stage numbers must run from 1 to ' + STAGES_MAX + '.';
    else if (!s.name.trim()) problem = problem || 'Stage ' + s.number + ' needs a name.';
    else if (unsafe_(s.name) && !(had && had.name === s.name)) problem = problem || UNSAFE_NAME;
    else if (typeof s.possible !== 'number' || s.possible % 1 !== 0 || s.possible < 1 || s.possible > 50) problem = problem || 'Stage ' + s.number + ' needs between 1 and 50 possible.';
    // The page shows at most 50, so 50 may stand for a bigger number typed in the sheet.
    else if (had && s.possible === 50 && had.possible > 50) s.possible = had.possible;
    used[s.number] = s;
  });
  if (problem) return problem;

  var matches = readMatches_(ss).filter(function (m) { return old && m.course === old || moving && m.course === to; }).map(function (m) { return m.id; });
  if (!next.length && matches.length) return 'It is the course for ' + matches[0] + '. Give that match another course first.';
  // Only stages that were taken away or made smaller can stop fitting the scores already there.
  var tighter = now.filter(function (s) { return !used[s.number] || used[s.number].possible < s.possible; }).map(function (s) { return s.number; });
  problem = tighter.length && misfit_(ss, matches, to, next.map(function (s) { return { course: to, number: s.number, name: s.name, possible: s.possible }; }), tighter);
  if (problem) return problem;
  if (!old && finished) return null;

  // Work out every row first, so a full tab is noticed before anything is written.
  var plan = {}, at = {}, free = [];
  body_(ss, 'Stages', 4).forEach(function (r, i) {
    if (r.join('').trim() === '') return free.push(i + 2);
    var course = String(r[0]), n = Number(r[1]);
    if (!(old && course === old) && !((moving || !old) && course === to)) return;
    if (used[n] && !at[n]) at[n] = i + 2; else if (n >= 1 && n <= STAGES_MAX) plan[i + 2] = ['', '', '', ''];
  });
  // A new course goes below the others, so the tab stays in groups while there is room.
  next.forEach(function (s) {
    if (!at[s.number]) at[s.number] = free.shift();
    if (at[s.number]) plan[at[s.number]] = [to, s.number, s.name, s.possible]; else problem = 'The Stages tab is full.';
  });
  if (problem) return problem;

  if (!old) note_('adding', adding, 600);
  if (old && to !== old) addRename_('course', old, to);
  putRows_(ss.getSheetByName('Stages'), plan);
  if (!old) forgetRename_('course', to);
  if (old && to !== old) renameCells_(ss, 'Matches', 2, old, to, true);
  return null;
}

/** True if every stage is either still as it was or already as it will be, with none missing that should be in both. */
function halfway_(now, was, next, old, to) {
  var has = function (list, s) { return list.some(function (x) { return alikeStage_(s, x); }); }, seen = {};
  return now.every(function (s) {
    if (seen[s.number]) return false;
    seen[s.number] = true;
    return (to === old || s.course === old) && has(was, s) || s.course === to && has(next, s);
  }) && was.every(function (w) { return seen[w.number] || !next.some(function (n) { return n.number === w.number; }); });
}

/** Scores under a name that isn't on the list, moved to one that is. */
function assign_(ss, e) {
  var col = e.kind === 'match' ? 0 : e.kind === 'shooter' ? 1 : -1, tab = col ? 'Shooters' : 'Matches', cols = col ? 3 : 5;
  if (col < 0) return 'Unknown change.';
  var from = String(e.from), row = rowOf_(ss, tab, cols, e.to);
  if (!from.trim()) return 'Those scores have no name. Fill it in on the Scores tab of the sheet.';
  if (!row) return 'That name is no longer in the sheet.';
  var own = rowOf_(ss, tab, cols, from);
  if (own && own !== row) return from + ' is on the list now, so nothing was moved.';
  var to = String(body_(ss, tab, cols)[row - 2][0]), problem = clash_(ss, col, from, to), seen = {};
  scoreRows_(ss, col, from).forEach(function (s) {
    var other = (col ? s.match : s.shooter).toLowerCase();
    if (seen['x' + other]) problem = problem || (col ? from + ' is in ' + s.match : s.shooter + ' is in ' + from) + ' twice. Take one of the rows out on the Scores tab first.';
    seen['x' + other] = true;
  });
  if (!problem && !col) problem = misfit_(ss, [from], String(body_(ss, tab, cols)[row - 2][2]), readStages_(ss));
  if (problem) return problem;
  addRename_(e.kind, from, to);
  renameCells_(ss, 'Scores', col, from, to);
  return null;
}

function dropMatch_(ss, e) {
  var row = rowOf_(ss, 'Matches', 5, e.name), rows = scoreRows_(ss, 0, e.name), n = 0, newer = renamed_('match', e.name);
  if (!row) return newer ? 'It is called ' + newer + ' now, so nothing was deleted.' : null;
  var problem = twins_(ss, 'Matches', 5, e.name);
  if (problem) return problem;
  // Pressing Delete again must not hit a new match that was given the same name.
  if (!alike_(matchFrom_(ss, body_(ss, 'Matches', 5)[row - 2]), e.was || {}, ['id', 'date', 'course'])) return CHANGED;
  rows.forEach(function (r) { r.hits.forEach(function (h) { if (h !== null) n++; }); });
  if (typeof e.scores !== 'number' || n > e.scores) return 'It has ' + n + ' scores now, more than when you opened it. Look at it again first.';
  // The scores go first. If Google stops halfway, the match is still there to delete again.
  if (rows.length) ss.getSheetByName('Scores').getRangeList(rows.map(function (r) { return 'A' + r.row + ':N' + r.row; })).clearContent();
  forgetRename_('match', e.name, 'to');
  ss.getSheetByName('Matches').getRange(row, 1, 1, 5).clearContent();
  return null;
}

function dropShooter_(ss, e) {
  var row = rowOf_(ss, 'Shooters', 3, e.name), newer = renamed_('shooter', e.name);
  if (!row) return newer ? 'They are called ' + newer + ' now, so nobody was removed.' : null;
  if (scoreRows_(ss, 1, e.name).length) return e.name + ' has scores, so they can\'t be removed. Take them out of the season standings instead.';
  var problem = twins_(ss, 'Shooters', 3, e.name);
  if (problem) return problem;
  forgetRename_('shooter', e.name, 'to');
  ss.getSheetByName('Shooters').getRange(row, 1, 1, 3).clearContent();
  return null;
}

function dropLowest_(ss, e) {
  var sh = ss.getSheetByName('Leaderboard');
  if (!sh) return 'The sheet has no tab called Leaderboard.';
  if (typeof e.value !== 'number' || e.value % 1 !== 0 || e.value < 0 || e.value > 20) return 'That is not a number of matches.';
  var now = readDrop_(ss);
  if (now === e.value) return null;
  if (now !== e.was) return CHANGED;
  sh.getRange(2, 2).setValue(e.value);
  return null;
}

/** The sheet row with this name in the first column, spelled exactly or failing that in other capitals. 0 if none. */
function rowOf_(ss, tab, cols, name) {
  var rows = body_(ss, tab, cols), i;
  for (i = 0; i < rows.length; i++) if (hasFirst_(rows[i]) && String(rows[i][0]) === String(name)) return i + 2;
  for (i = 0; i < rows.length; i++) if (hasFirst_(rows[i]) && same_(rows[i][0], name)) return i + 2;
  return 0;
}

/** With the same name on the list twice there is no telling whose scores are whose. */
function twins_(ss, tab, cols, name) {
  var n = body_(ss, tab, cols).filter(function (r) { return hasFirst_(r) && same_(r[0], name); }).length;
  return n > 1 ? name + ' is on the ' + tab + ' tab more than once. Take the extra one out in the sheet first.' : null;
}

/** Rows of the Scores tab for a match (col 0) or a shooter (col 1). */
function scoreRows_(ss, col, name) {
  var out = [];
  body_(ss, 'Scores', 2 + STAGES_MAX).forEach(function (r, i) {
    if (hasFirst_(r) && same_(r[col], name)) out.push({ row: i + 2, match: String(r[0]), shooter: String(r[1]), hits: r.slice(2).map(function (v) { return typeof v === 'number' ? v : null; }) });
  });
  return out;
}

/** Two rows for the same shooter in the same match would count twice. */
function clash_(ss, col, from, to) {
  if (from === to) return null;
  var mine = col ? 'shooter' : 'match', other = col ? 'match' : 'shooter', rows = scoreRows_(ss, col, from);
  if (!same_(from, to)) rows = rows.concat(scoreRows_(ss, col, to));
  var both = rows.filter(function (a) { return rows.some(function (b) { return a[mine] !== b[mine] && same_(a[other], b[other]); }); })[0];
  return both ? (col ? to + ' already has scores in ' + both.match : both.shooter + ' already has scores in ' + to) + ', so the two can\'t be put together.' : null;
}

/** The first score in these matches that this course has no room for. only limits it to some stage numbers. */
function misfit_(ss, matches, course, stages, only) {
  var by = {}, problem = null;
  stages.forEach(function (s) { if (s.course === course) by[s.number] = s; });
  body_(ss, 'Scores', 2 + STAGES_MAX).forEach(function (r) {
    if (problem || !hasFirst_(r) || !matches.some(function (m) { return same_(m, r[0]); })) return;
    r.slice(2).forEach(function (v, i) {
      if (problem || typeof v !== 'number' || only && only.indexOf(i + 1) < 0) return;
      if (!by[i + 1]) problem = r[1] + ' has a score on stage ' + (i + 1) + ' in ' + r[0] + ', and ' + course + ' would have no stage ' + (i + 1) + '.';
      else if (v > by[i + 1].possible) problem = r[1] + ' has ' + v + ' on stage ' + (i + 1) + ' in ' + r[0] + ', and only ' + by[i + 1].possible + ' would be possible.';
    });
  });
  return problem;
}

/** Change a name everywhere in one column, touching only the cells that hold it. */
function renameCells_(ss, tab, col, from, to, exact) {
  var letter = 'ABCDE'.charAt(col), cells = [];
  body_(ss, tab, tab === 'Scores' ? 2 + STAGES_MAX : 5).forEach(function (r, i) {
    if (hasFirst_(r) && (exact ? String(r[col]) === from : same_(r[col], from)) && String(r[col]) !== to) cells.push(letter + (i + 2));
  });
  if (cells.length) ss.getSheetByName(tab).getRangeList(cells).setNumberFormat('@').setValue(to);
}

/** Match Day and Stage Stats have a name picked in B2. It follows a rename. */
function retarget_(ss, tab, from, to) {
  var sh = ss.getSheetByName(tab);
  if (!sh || from === to || !same_(sh.getRange(2, 2).getValue(), from)) return;
  sh.getRange(2, 2).setNumberFormat('@').setValue(to);
}

function alike_(a, b, fields) { return fields.every(function (f) { return a[f] === b[f]; }); }

function alikeStages_(a, b) {
  return a.length === b.length && a.every(function (s) { return b.some(function (t) { return alikeStage_(s, t); }); });
}

function alikeStage_(a, b) { return alike_(a, b, ['number', 'name']) && Math.min(a.possible, 50) === Math.min(b.possible, 50); }

/** What was typed, tidied up. If it only differs from what was there in spaces, the cell keeps what it has. */
function keep_(typed, was, max) {
  var had = typeof was === 'string' ? was : '';
  return clean_(typed, 5000) === clean_(had, 5000) ? had : clean_(typed, Math.max(max, had.length));
}

/**
 * New names for old ones. A device that was offline during a rename still sends the old
 * name, and its scores must go to the right place.
 */
function renames_() { return JSON.parse(noted_('renames', renamesNow_)); }

function renamesNow_() { return PropertiesService.getScriptProperties().getProperty('RENAMES') || '[]'; }

function renamed_(kind, name) {
  var r = renames_().filter(function (x) { return x.kind === kind && same_(x.from, name); })[0];
  return r ? r.to : '';
}

/** Call only while holding the lock. */
function addRename_(kind, from, to) {
  if (same_(from, to) || !from.trim() || from.length > 200) return;
  var list = JSON.parse(renamesNow_()).filter(function (r) { return r.kind !== kind || !same_(r.from, from) && !same_(r.from, to); });
  list.forEach(function (r) { if (r.kind === kind && same_(r.to, from)) r.to = to; });
  list.push({ kind: kind, from: from, to: to });
  // Google allows 9 KB here. The oldest go first.
  while (list.length > 60 || JSON.stringify(list).replace(/[^\x00-\x7f]/g, '123').length > 8000) list.shift();
  var text = JSON.stringify(list);
  PropertiesService.getScriptProperties().setProperty('RENAMES', text);
  note_('renames', text, 60);
}

/** A name that is in use again no longer points anywhere else. With end 'to': nothing points to this name any more. */
function forgetRename_(kind, name, end) {
  var hit = function (r) { return r.kind === kind && same_(r[end || 'from'], name); };
  if (!renames_().some(hit)) return;
  var text = JSON.stringify(JSON.parse(renamesNow_()).filter(function (r) { return !hit(r); }));
  PropertiesService.getScriptProperties().setProperty('RENAMES', text);
  note_('renames', text, 60);
}

/* ---------------------------------------------------------------- reading */

function readState_(ss) {
  return {
    matches: readMatches_(ss),
    shooters: readShooters_(ss),
    stages: readStages_(ss),
    scores: readScores_(ss),
    dropLowest: readDrop_(ss),
    renames: renames_()
  };
}

function readDrop_(ss) {
  var board = ss.getSheetByName('Leaderboard');
  return Math.max(0, Math.floor(Number(board && board.getRange(2, 2).getValue()) || 0));
}

function readMatches_(ss) {
  return body_(ss, 'Matches', 5).filter(hasFirst_).map(function (r) { return matchFrom_(ss, r); });
}

function matchFrom_(ss, r) {
  return {
    id: String(r[0]),
    date: r[1] instanceof Date ? Utilities.formatDate(r[1], ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd') : '',
    course: String(r[2]),
    location: String(r[3]),
    notes: String(r[4])
  };
}

function readShooters_(ss) {
  return body_(ss, 'Shooters', 3).filter(hasFirst_).map(shooterFrom_);
}

function shooterFrom_(r) { return { name: String(r[0]), nickname: String(r[1]), active: r[2] === true }; }

function readStages_(ss) {
  return body_(ss, 'Stages', 4).filter(hasFirst_).map(function (r) {
    return { course: String(r[0]), number: Number(r[1]), name: String(r[2]), possible: Number(r[3]) || 0 };
  }).filter(function (s) { return s.number >= 1 && s.number <= STAGES_MAX; });
}

function readScores_(ss) {
  return body_(ss, 'Scores', 2 + STAGES_MAX).filter(hasFirst_).map(function (r) {
    return {
      match: String(r[0]),
      shooter: String(r[1]),
      hits: r.slice(2).map(function (v) { return typeof v === 'number' ? v : null; })
    };
  });
}

/* ---------------------------------------------------------------- helpers */

/** Tabs already read during this request, so a batch does not read the same ones over and over. */
var seen_ = {};
function body_(ss, tab, cols) {
  if (seen_[tab]) return seen_[tab];
  var sh = ss.getSheetByName(tab);
  if (!sh) throw new Error('The sheet has no tab called ' + tab + '.');
  return seen_[tab] = sh.getRange(2, 1, sh.getMaxRows() - 1, cols).getValues();
}

function hasFirst_(r) { return String(r[0]).trim() !== ''; }

function firstEmptyRow_(sh, col) {
  var v = sh.getRange(2, col, sh.getMaxRows() - 1, 1).getValues();
  for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim() === '') return i + 2;
  return 0;
}

/**
 * Fill a row in one go, so a Google error can never leave half of it behind.
 * The columns in textCols are plain text, so a name like "9/1" stays exactly as typed.
 */
function putRow_(sh, row, textCols, values) {
  textCols.forEach(function (col) { sh.getRange(row, col).setNumberFormat('@'); });
  sh.getRange(row, 1, 1, values.length).setValues([values]);
}

/** The same for several rows of the Stages tab, { row: values }. Rows next to each other go in one write. */
function putRows_(sh, plan) {
  var rows = Object.keys(plan).map(Number).sort(function (a, b) { return a - b; });
  for (var i = 0, n; i < rows.length; i += n) {
    for (n = 1; rows[i + n] === rows[i] + n; ) n++;
    [1, 3].forEach(function (col) { sh.getRange(rows[i], col, n, 1).setNumberFormat('@'); });
    sh.getRange(rows[i], 1, n, 4).setValues(rows.slice(i, i + n).map(function (r) { return plan[r]; }));
  }
}

function clean_(v, max) {
  return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

function same_(a, b) { return String(a).toLowerCase() === String(b).toLowerCase(); }

/** The item spelled exactly like this, or failing that in different capitals. */
function find_(list, field, name) {
  return list.filter(function (x) { return x[field] === name; })[0] ||
    list.filter(function (x) { return same_(x[field], name); })[0];
}

/** Names that Sheets would run as a formula, or that its totals would read as a wildcard. */
var UNSAFE_NAME = 'Names can\'t start with = + - @ < > or \', or contain * ? ~';
function unsafe_(name) { return /^[=+\-@<>']|[*?~]/.test(name); }

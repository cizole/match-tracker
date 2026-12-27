/**
 * Match Tracker: lets the web page read and write this one spreadsheet.
 * Lives inside the match sheet (Extensions > Apps Script), deployed as a web app.
 *
 * SETUP: Project Settings > Script Properties > add PASSCODE (12 or more characters, such
 * as four random words). Until that is set nothing can be read or changed. Change it there any time to lock everyone out.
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
 * key that a right passcode earns.
 * request = { pass: '...' } or { key: '...' }, plus batch: {...} to save changes.
 */
function api(request) {
  request = request || {};
  seen_ = {};
  var entry = checkEntry_(request);
  if (entry.error) return entry;
  var out = request.batch ? saveBatch_(request.batch) : { state: getState_() };
  if (entry.key) out.key = entry.key;
  return out;
}

/**
 * A device that has signed in sends its key, so strangers guessing passcodes can lock
 * the sign-in screen but never a device that is already scoring. The key is 256 bits, so
 * it cannot be guessed. It is made from the passcode, so a new passcode ends every key.
 */
function checkEntry_(request) {
  var props = PropertiesService.getScriptProperties();
  var real = String(props.getProperty('PASSCODE') || '').trim();
  if (real.length < 12) return { error: 'setup', message: 'The sheet script needs a passcode of at least 12 characters first.' };

  if (request.key) {
    var secret = props.getProperty('SECRET');
    if (secret && String(request.key) === deviceKey_(real, secret)) return {};
    return { error: 'passcode', message: 'The passcode was changed. Enter the new one.' };
  }
  if (!request.pass) return { error: 'passcode', message: 'Enter the passcode.' };
  if (misses_(props).count >= 20) return locked_();

  // One guess at a time, so a flood of them cannot slip past the count.
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var misses = misses_(props);
    if (misses.count >= 20) return locked_();
    if (String(request.pass) !== real) {
      props.setProperty('MISSES', JSON.stringify({ count: misses.count + 1, until: Date.now() + 600000 }));
      return { error: 'passcode', message: 'That passcode is not right.' };
    }
    var made = props.getProperty('SECRET');
    if (!made) {
      made = Utilities.getUuid() + Utilities.getUuid();
      props.setProperty('SECRET', made);
    }
    return { key: deviceKey_(real, made) };
  } finally {
    lock.releaseLock();
  }
}

function misses_(props) {
  var m = JSON.parse(props.getProperty('MISSES') || '{}');
  return m.until > Date.now() ? m : { count: 0 };
}

function locked_() {
  return { error: 'locked', message: 'Too many wrong passcodes. Try again in 10 minutes.' };
}

function deviceKey_(passcode, secret) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(passcode, secret));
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
      var problem = tryOp_(ss, op);
      if (problem) rejected.push({ op: op, reason: problem });
    });
    seen_ = {};
    return { state: readState_(ss), rejected: rejected };
  } finally {
    lock.releaseLock();
  }
}

/** One change the sheet will not take must not hold up the rest. Google has brief hiccups, so try twice. */
function tryOp_(ss, op) {
  for (var tries = 1; ; tries++) {
    try {
      var problem = applyOp_(ss, op);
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
  var course = clean_(op.course, 60);
  if (!id) return 'The match needs a name.';
  if (unsafe_(id) || unsafe_(clean_(op.location, 60))) return UNSAFE_NAME;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(op.date || '')) return 'The match needs a date.';
  if (!readStages_(ss).some(function (s) { return s.course === course; })) {
    return 'That course is not on the Stages tab.';
  }
  if (readMatches_(ss).some(function (m) { return same_(m.id, id); })) return null;

  var sh = ss.getSheetByName('Matches');
  var row = firstEmptyRow_(sh, 1);
  if (!row) return 'The Matches tab is full.';
  putRow_(sh, row, [1, 3, 4], [id, op.date, course, clean_(op.location, 60)]);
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
  seen_ = {};
  return null;
}

function setScore_(ss, op) {
  var stage = op.stage, value = op.value, blank = value === null;
  if (typeof stage !== 'number' || !blank && typeof value !== 'number') return 'That is not a score.';
  if (stage % 1 !== 0 || stage < 1 || stage > STAGES_MAX) return 'That stage does not exist.';

  var match = find_(readMatches_(ss), 'id', op.match);
  if (!match) return 'The match "' + op.match + '" is not on the Matches tab. If it was renamed there, change the name back first.';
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
    if (same_(rows[i][0], match.id) && same_(rows[i][1], op.shooter)) { at = i; break; }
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
    var known = find_(readShooters_(ss), 'name', op.shooter);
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

/* ---------------------------------------------------------------- reading */

function readState_(ss) {
  var board = ss.getSheetByName('Leaderboard');
  return {
    matches: readMatches_(ss),
    shooters: readShooters_(ss),
    stages: readStages_(ss),
    scores: readScores_(ss),
    dropLowest: Math.max(0, Math.floor(Number(board && board.getRange(2, 2).getValue()) || 0))
  };
}

function readMatches_(ss) {
  var tz = ss.getSpreadsheetTimeZone();
  return body_(ss, 'Matches', 4).filter(hasFirst_).map(function (r) {
    return {
      id: String(r[0]),
      date: r[1] instanceof Date ? Utilities.formatDate(r[1], tz, 'yyyy-MM-dd') : '',
      course: String(r[2]),
      location: String(r[3])
    };
  });
}

function readShooters_(ss) {
  return body_(ss, 'Shooters', 3).filter(hasFirst_).map(function (r) {
    return { name: String(r[0]), nickname: String(r[1]), active: r[2] === true };
  });
}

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

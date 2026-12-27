/**
 * Match Tracker: lets the web page read and write this one spreadsheet.
 * Lives inside the match sheet (Extensions > Apps Script), deployed as a web app.
 *
 * SETUP: Project Settings > Script Properties > add PASSCODE (8 or more characters). Until
 * that is set nothing can be read or changed. Change it there any time to lock everyone out.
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
 * The only way in. Nothing is read or changed without the passcode.
 * request = { pass: '...', batch: {...} }   Leave out batch to just read.
 */
function api(request) {
  var wrong = checkPass_(request && request.pass);
  if (wrong) return wrong;
  return request.batch ? saveBatch_(request.batch) : { state: getState_() };
}

function checkPass_(given) {
  var real = PropertiesService.getScriptProperties().getProperty('PASSCODE');
  if (!real || real.length < 8) return { error: 'setup', message: 'The sheet script needs a passcode of at least 8 characters first.' };
  var cache = CacheService.getScriptCache();
  var misses = Number(cache.get('misses') || 0);
  if (misses >= 20) return { error: 'locked', message: 'Too many wrong passcodes. Try again in 10 minutes.' };
  if (String(given || '') === real) return null;
  if (given) cache.put('misses', String(misses + 1), 600);
  return { error: 'passcode', message: 'That passcode is not right.' };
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
 *   { type: 'score',   match, shooter, stage: 1-12, value: number or null }
 * Every op says what the value should BE, so sending a batch twice is harmless.
 */
function saveBatch_(batch) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var rejected = [];
    var cache = CacheService.getScriptCache();
    var key = 'seq_' + String(batch.client).slice(0, 40);
    var last = Number(cache.get(key) || 0);

    // A slow request that lands after a newer one must not undo it.
    if (Number(batch.seq) >= last) {
      cache.put(key, String(batch.seq), 21600);
      (batch.ops || []).forEach(function (op) {
        var problem = applyOp_(ss, op);
        if (problem) rejected.push({ op: op, reason: problem });
      });
      SpreadsheetApp.flush();
    }
    return { state: readState_(ss), rejected: rejected };
  } finally {
    lock.releaseLock();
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(op.date || '')) return 'The match needs a date.';
  if (!readStages_(ss).some(function (s) { return s.course === course; })) {
    return 'That course is not on the Stages tab.';
  }
  if (readMatches_(ss).some(function (m) { return same_(m.id, id); })) return null;

  var sh = ss.getSheetByName('Matches');
  var row = firstEmptyRow_(sh, 1);
  if (!row) return 'The Matches tab is full.';
  putText_(sh, row, 1, id);
  sh.getRange(row, 2).setValue(op.date);
  putText_(sh, row, 3, course);
  putText_(sh, row, 4, clean_(op.location, 60));
  return null;
}

function addShooter_(ss, op) {
  var name = clean_(op.name, 40);
  if (!name) return 'The shooter needs a name.';
  if (readShooters_(ss).some(function (s) { return same_(s.name, name); })) return null;

  var sh = ss.getSheetByName('Shooters');
  var row = firstEmptyRow_(sh, 1);
  if (!row) return 'The Shooters tab is full.';
  putText_(sh, row, 1, name);
  putText_(sh, row, 2, clean_(op.nickname, 40));
  sh.getRange(row, 3).setValue(true);
  return null;
}

function setScore_(ss, op) {
  var stage = Number(op.stage);
  var blank = op.value === null || op.value === '';
  var value = Number(op.value);
  if (stage % 1 !== 0 || stage < 1 || stage > STAGES_MAX) return 'That stage does not exist.';

  var match = readMatches_(ss).filter(function (m) { return m.id === op.match; })[0];
  if (!match) return 'The match "' + op.match + '" is not on the Matches tab.';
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
    if (String(rows[i][0]) === op.match && String(rows[i][1]) === op.shooter) { at = i; break; }
    if (free < 0 && rows[i].join('') === '') free = i;
  }

  if (at < 0) {
    if (blank) return null;
    var known = readShooters_(ss).some(function (s) { return s.name === op.shooter; });
    if (!known) return op.shooter + ' is not on the Shooters tab.';
    if (free < 0) return 'The Scores tab is full.';
    putText_(sh, free + 2, 1, op.match);
    putText_(sh, free + 2, 2, op.shooter);
    sh.getRange(free + 2, FIRST_STAGE_COL + stage - 1).setValue(value);
    return null;
  }

  var cell = sh.getRange(at + 2, FIRST_STAGE_COL + stage - 1);
  if (!blank) { cell.setValue(value); return null; }
  cell.clearContent();
  rows[at][1 + stage] = '';
  // A row with no scores left would still count as a match shot, so free it.
  if (rows[at].slice(2).join('') === '') sh.getRange(at + 2, 1, 1, 2).clearContent();
  return null;
}

/* ---------------------------------------------------------------- reading */

function readState_(ss) {
  return {
    title: ss.getName(),
    matches: readMatches_(ss),
    shooters: readShooters_(ss),
    stages: readStages_(ss),
    scores: readScores_(ss),
    dropLowest: Math.max(0, Math.floor(Number(ss.getSheetByName('Leaderboard').getRange(2, 2).getValue()) || 0))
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

function body_(ss, tab, cols) {
  var sh = ss.getSheetByName(tab);
  return sh.getRange(2, 1, sh.getMaxRows() - 1, cols).getValues();
}

function hasFirst_(r) { return String(r[0]).trim() !== ''; }

function firstEmptyRow_(sh, col) {
  var v = sh.getRange(2, col, sh.getMaxRows() - 1, 1).getValues();
  for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim() === '') return i + 2;
  return 0;
}

/** Plain-text cell, so a name like "9/1" or "=Tim" stays exactly as typed. */
function putText_(sh, row, col, text) {
  sh.getRange(row, col).setNumberFormat('@').setValue(text);
}

function clean_(v, max) {
  return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

function same_(a, b) { return a.toLowerCase() === b.toLowerCase(); }

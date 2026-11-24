'use strict';
// UserPromptSubmit (a client without hook events runs it from its plugin per prompt): one line with the local time and
// the time since the session started, plus the busy orphans sweep.js queued since the last prompt.
const fs = require('fs');
const lib = require('./boot').loadLib('user-prompt-submit', 'context');
const { formatBusyReports } = require('./proc');

// older entries may name processes that have exited (or PIDs reused) since
const BUSY_REPORT_MAX_AGE_MS = 60 * 60 * 1000;
const BYPASS_MODE = 'bypassPermissions';
const BYPASS_NOTE = 'mode bypassPermissions: ask-first items are approved\n';

// The queue is taken by renaming it to a name of this process first, then read and deleted: a sweep that writes a new
// queue meanwhile creates a fresh file, which this prompt neither reads nor deletes. (The name matches the sweep's
// 7-day cleanup of leftover busy-orphans temp files.)
function takeBusyReports() {
  let reports = [];
  const taken = `${lib.BUSY_ORPHANS_FILE}.${process.pid}.tmp`;
  try {
    fs.renameSync(lib.BUSY_ORPHANS_FILE, taken);
  } catch {
    return [];
  }
  try {
    const fresh = Date.now() - fs.statSync(taken).mtimeMs < BUSY_REPORT_MAX_AGE_MS;
    if (fresh) reports = JSON.parse(fs.readFileSync(taken, 'utf8'));
    // an unshown queue must not leave its processes marked as reported: the next sweep reports them again
    else fs.rmSync(lib.SEEN_BUSY_FILE, { force: true });
  } catch {
    // an unreadable queue is dropped
  }
  fs.rmSync(taken, { force: true });
  return Array.isArray(reports) ? reports : [];
}

lib.main('user-prompt-submit', input => {
  const now = new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const sessionId = lib.field(input, 'session_id');
  const startFile = lib.startFilePath(sessionId);
  let startSeconds = nowSeconds;
  // a session in use keeps its files from the sweep's cleanup of files untouched for 7 days
  lib.touchSessionFiles(sessionId);
  if (startFile) {
    if (fs.existsSync(startFile)) {
      const stored = lib.readStartSeconds(startFile);
      if (stored !== null) startSeconds = stored;
    } else {
      lib.writeFileAtomic(startFile, String(nowSeconds));
    }
  }
  const elapsedSeconds = Math.max(0, nowSeconds - startSeconds);
  lib.writeOut(`now ${lib.localIso(now)} | session elapsed (wall clock, incl. idle) ${lib.formatDuration(elapsedSeconds)}\n`);
  // the global rules' ask-first items count as approved while this line shows
  if (lib.field(input, 'permission_mode') === BYPASS_MODE) lib.writeOut(BYPASS_NOTE);
  const reports = takeBusyReports();
  if (reports.length > 0) lib.writeOut(`${formatBusyReports(reports)}\n`);
});

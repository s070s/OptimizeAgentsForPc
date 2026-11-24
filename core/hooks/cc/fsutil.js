'use strict';
// File writes the hooks share: atomic replacement and keeping a live session's files from the sweep.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

// For files other hooks may read or write at the same moment: the new content goes to a file of its own first and
// then replaces the old one, so a reader sees the old or the new content, never a part.
// Antivirus or a reader can hold the target open for a moment; Windows then refuses the rename with one of these.
const RENAME_BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 50;

function pauseMs(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function writeFileAtomic(file, text) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text);
  try {
    for (let attempt = 1; ; attempt += 1) {
      try {
        fs.renameSync(temporary, file);
        return;
      } catch (error) {
        if (!RENAME_BUSY_CODES.has(error.code) || attempt >= RENAME_ATTEMPTS) throw error;
        pauseMs(RENAME_RETRY_MS * attempt);
      }
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

// Sets a file's times to now, so the sweep keeps it; nothing happens when it does not exist (yet).
function touchFile(file) {
  try {
    const now = new Date();
    fs.utimesSync(file, now, now);
  } catch {
    // not written yet, or gone meanwhile
  }
}

// Marks a live session's start, attributed and per-repo snapshot files as in use: the sweep deletes them only after
// 7 days untouched. The snapshots are session-<id>-<hash of the repo top>.snapshot, beside the start file.
function touchSessionFiles(sessionId) {
  const startFile = paths.startFilePath(sessionId);
  if (!startFile) return;
  touchFile(startFile);
  touchFile(startFile.replace(/\.start$/, '.attributed'));
  const snapshotPrefix = `${path.basename(startFile, '.start')}-`;
  let names = [];
  try {
    names = fs.readdirSync(paths.TEMP_DIR);
  } catch {
    // no temp folder yet
  }
  for (const name of names) {
    // the hash is hex, so another session whose id starts with this one's id plus a dash is not matched
    if (name.startsWith(snapshotPrefix) && /^[0-9a-f]+\.snapshot$/.test(name.slice(snapshotPrefix.length))) touchFile(path.join(paths.TEMP_DIR, name));
  }
}

// The module at this path, or null when it cannot be loaded (a missing file, a syntax error, a Node too old to require it).
function requireOrNull(file) {
  try {
    return require(file);
  } catch {
    return null;
  }
}

module.exports = {
  requireOrNull,
  touchFile,
  touchSessionFiles,
  writeFileAtomic,
};

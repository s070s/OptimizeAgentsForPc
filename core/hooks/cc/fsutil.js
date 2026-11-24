'use strict';
// File writes the hooks share: atomic replacement and keeping a live session's files from the sweep.
const fs = require('fs');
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
  try {
    fs.writeFileSync(temporary, text);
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

// Marks a live session's start, snapshot, attributed and post-edit files as in use: the sweep deletes them only after 7 days untouched.
function touchSessionFiles(sessionId) {
  const now = new Date();
  const startFile = paths.startFilePath(sessionId);
  const attributedFile = startFile ? startFile.replace(/\.start$/, '.attributed') : null;
  const postEditFile = startFile ? startFile.replace(/\.start$/, '.post-edit.json') : null;
  for (const file of [startFile, paths.snapshotFilePath(sessionId), attributedFile, postEditFile]) {
    try {
      if (file) fs.utimesSync(file, now, now);
    } catch {
      // not written yet
    }
  }
}

module.exports = {
  touchSessionFiles,
  writeFileAtomic,
};

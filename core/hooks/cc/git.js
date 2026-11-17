'use strict';
// Reading git state: `git status --porcelain -z` entries and the dirty paths of a repo with their size and mtime.
const fs = require('fs');
const path = require('path');
const proc = require('./proc');

// Parses `git status --porcelain -z` output: NUL-separated "XY path" entries, unquoted;
// a rename or copy is followed by one extra entry holding the old path, which is skipped.
function parsePorcelainZ(text) {
  const entries = text.split('\0');
  const parsed = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length < 4) continue;
    const state = entry.slice(0, 2);
    parsed.push({ state, filePath: entry.slice(3) });
    if (/[RC]/.test(state)) index++;
  }
  return parsed;
}

// Dirty paths of the repo below cwd: status plus size and mtime, so a re-edited file differs from its snapshot.
// -uall lists each untracked file, so an edit inside an untracked folder is seen too.
function dirtySignatures(cwd, topLevel) {
  // GIT_OPTIONAL_LOCKS=0: a read-only status must not take index.lock away from the user's own git commands
  const status = proc.run('git', ['-C', cwd, 'status', '--porcelain', '-z', '-uall', '--', '.'],
    { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const signatures = {};
  if (status.status !== 0) return signatures;
  for (const { state, filePath } of parsePorcelainZ(status.stdout)) {
    let fileState = '';
    try {
      const stats = fs.statSync(path.join(topLevel, filePath.replace(/\/$/, '')));
      fileState = `${stats.size}:${stats.mtimeMs}`;
    } catch {
      // deleted or unreadable: the status alone identifies it
    }
    signatures[filePath] = `${state}|${fileState}`;
  }
  return signatures;
}

module.exports = {
  dirtySignatures,
  parsePorcelainZ,
};

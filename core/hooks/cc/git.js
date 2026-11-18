'use strict';
// Reading git state: `git status --porcelain -z` entries and the dirty paths of a repo with their size and mtime,
// and where a session keeps its snapshot of them per repo.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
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

// Dirty paths of the whole repo cwd is in (not only below cwd): status plus size and mtime, so a re-edited file
// differs from its snapshot. -uall lists each untracked file, so an edit inside an untracked folder is seen too.
// The paths are relative to the top level whatever the cwd, so snapshots taken in different subfolders compare.
function dirtySignatures(cwd, topLevel) {
  // GIT_OPTIONAL_LOCKS=0: a read-only status must not take index.lock away from the user's own git commands
  const status = proc.run('git', ['-C', cwd, 'status', '--porcelain', '-z', '-uall'],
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

// Hex characters of the top level's hash in a snapshot file name: enough to tell a session's repos apart.
const TOP_LEVEL_HASH_LENGTH = 12;

// The session's snapshot of one repo: session-<id>-<hash of the top level>.snapshot beside the start file, so a
// session that works in several repos keeps one baseline per repo. Paths compare case-insensitively on Windows.
function repoSnapshotFilePath(sessionId, topLevel) {
  const sessionSnapshot = paths.snapshotFilePath(sessionId);
  if (!sessionSnapshot) return null;
  const resolved = path.resolve(topLevel);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, TOP_LEVEL_HASH_LENGTH);
  return sessionSnapshot.replace(/\.snapshot$/, `-${hash}.snapshot`);
}

module.exports = {
  dirtySignatures,
  parsePorcelainZ,
  repoSnapshotFilePath,
};

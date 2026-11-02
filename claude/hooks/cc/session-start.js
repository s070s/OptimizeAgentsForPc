'use strict';
// SessionStart: time, git state and task list into context; records the session start time.
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

const MAX_LINES = 60;
const COMPACT_NOTE = "Context was compacted: read wip.md in Claude's project memory folder before continuing.";
const JUSTFILE_NAMES = ['justfile', 'Justfile', '.justfile'];
const MISE_FILE_NAMES = ['mise.toml', '.mise.toml'];

function outputLines(result) {
  if (result.status !== 0) return [];
  return result.stdout.replace(/\s+$/, '').split(/\r?\n/).filter(line => line !== '');
}

function hasAnyFile(directory, names) {
  return names.some(name => fs.existsSync(path.join(directory, name)));
}

lib.main('session-start', input => {
  const source = lib.field(input, 'source');
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const now = new Date();
  const lines = [`now ${lib.localIso(now)} local | ${now.toISOString().slice(0, 19)}Z UTC`];

  // kept when it exists, so a resumed session keeps its original start
  const sessionId = lib.field(input, 'session_id');
  const startFile = lib.startFilePath(sessionId);
  if (startFile && !fs.existsSync(startFile)) fs.writeFileSync(startFile, String(Math.floor(now.getTime() / 1000)));
  if (source === 'compact') lines.push(COMPACT_NOTE);

  const topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  if (topLevel.status === 0) {
    // what is already uncommitted now, so the Stop hook only blocks for changes made later
    const snapshotFile = lib.snapshotFilePath(sessionId);
    if (source !== 'compact' && snapshotFile && !fs.existsSync(snapshotFile)) {
      fs.writeFileSync(snapshotFile, JSON.stringify(lib.dirtySignatures(cwd, topLevel.stdout.trim())));
    }
    lines.push('$ git status -sb', ...outputLines(lib.run('git', ['-C', cwd, '-c', 'color.ui=never', 'status', '-sb'])));
    lines.push('$ git log --oneline -n 10', ...outputLines(lib.run('git', ['-C', cwd, 'log', '--oneline', '-n', '10'])));
    const just = lib.resolveCommand('just');
    if (just && hasAnyFile(cwd, JUSTFILE_NAMES)) {
      lines.push('$ just --list', ...outputLines(lib.run(just, ['--list'], { cwd })));
    }
    const mise = lib.resolveCommand('mise');
    if (mise && hasAnyFile(cwd, MISE_FILE_NAMES)) {
      lines.push('$ mise tasks', ...outputLines(lib.run(mise, ['tasks'], { cwd })));
    }
  }

  lib.writeOut(lines.slice(0, MAX_LINES).join('\n') + '\n');
});

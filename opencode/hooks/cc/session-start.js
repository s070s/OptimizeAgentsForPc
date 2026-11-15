'use strict';
// Session start: time, git state and task list into context; records the session start time. The plugin runs it on
// the first chat.message of a primary agent and adds its output to the system prompt.
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

const MAX_LINES = 60;
const COMPACT_NOTE = "Context was compacted: read wip.md in the OpenCode memory folder (<config>/projects/<project slug>/memory/) before continuing.";
const JUSTFILE_NAMES = ['justfile', 'Justfile', '.justfile'];
const MISE_FILE_NAMES = ['mise.toml', '.mise.toml'];
const BYTES_PER_GB = 1024 ** 3;
// bootstrap rounds the RAM it reads; allow for that rounding
const RAM_TOLERANCE_GB = 1;

function outputLines(result) {
  if (result.status !== 0) return [];
  return result.stdout.replace(/\s+$/, '').split(/\r?\n/).filter(line => line !== '');
}

function hasAnyFile(directory, names) {
  return names.some(name => fs.existsSync(path.join(directory, name)));
}

// One line when the CPU threads or RAM differ from what bootstrap.ps1 recorded, so its limits get refreshed.
function hardwareNotice() {
  const profile = lib.readPcProfile();
  if (!profile) return 'no pc-profile.json: run bootstrap.ps1 so limits fit this PC';
  const threads = os.cpus().length;
  const ramGb = Math.round(os.totalmem() / BYTES_PER_GB);
  const threadsChanged = Number.isInteger(profile.threads) && profile.threads !== threads;
  const ramChanged = typeof profile.ramGb === 'number' && Math.abs(profile.ramGb - ramGb) > RAM_TOLERANCE_GB;
  if (!threadsChanged && !ramChanged) return null;
  return `hardware changed since bootstrap (${profile.threads} -> ${threads} threads, ${profile.ramGb} -> ${ramGb} GB): `
    + 'run bootstrap.ps1 -SkipToolkit -SkipPlugins';
}

lib.main('session-start', input => {
  const source = lib.field(input, 'source');
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const now = new Date();
  const lines = [`now ${lib.localIso(now)} local | ${now.toISOString().slice(0, 19)}Z UTC`];

  // kept when it exists, so a resumed session keeps its original start; touched, so the sweep keeps it
  const sessionId = lib.field(input, 'session_id');
  const startFile = lib.startFilePath(sessionId);
  lib.touchSessionFiles(sessionId);
  if (startFile && !fs.existsSync(startFile)) lib.writeFileAtomic(startFile, String(Math.floor(now.getTime() / 1000)));
  if (source === 'compact') lines.push(COMPACT_NOTE);
  const notice = hardwareNotice();
  if (notice) lines.push(notice);

  const topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  if (topLevel.status === 0) {
    // what is already uncommitted now, so the Stop hook only blocks for changes made later
    const snapshotFile = lib.snapshotFilePath(sessionId);
    if (source !== 'compact' && snapshotFile && !fs.existsSync(snapshotFile)) {
      lib.writeFileAtomic(snapshotFile, JSON.stringify(lib.dirtySignatures(cwd, topLevel.stdout.trim())));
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

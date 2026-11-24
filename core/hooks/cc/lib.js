'use strict';
// Shared helpers for the hooks in this folder (Node built-ins only), gathered from the modules that hold them:
// client.js (client.json), paths.js, proc.js, fsutil.js, git.js (on first use) and timefmt.js. The hooks, scripts/heavy.mjs,
// scripts/land.mjs and the tests require this file. The hooks speak one hook protocol (a JSON payload on stdin; exit
// code 2 plus a message on stderr blocks); a client without hook events runs them from its plugin as child processes
// with a payload of that shape.
const client = require('./client');
const paths = require('./paths');
const proc = require('./proc');
const fsutil = require('./fsutil');
const timefmt = require('./timefmt');
// here, so boot.js turns a missing foreign.js or secrets.js into a refusal like any other missing module
const foreign = require('./foreign');
const secrets = require('./secrets');

module.exports = {
  BUSY_ORPHANS_FILE: paths.BUSY_ORPHANS_FILE,
  BUSY_ORPHANS_NOTE: paths.BUSY_ORPHANS_NOTE,
  HOOK_TIME_BUDGETS_MS: proc.HOOK_TIME_BUDGETS_MS,
  SEEN_BUSY_FILE: paths.SEEN_BUSY_FILE,
  TEMP_DIR: paths.TEMP_DIR,
  block: proc.block,
  client,
  configDir: paths.configDir,
  describeRunFailure: proc.describeRunFailure,
  // git.js is loaded on first use: the guards (pre-bash, pre-read, pre-edit-write) never need it
  get dirtySignatures() {
    return require('./git').dirtySignatures;
  },
  ensureTempDir: paths.ensureTempDir,
  field: proc.field,
  findGitBash: proc.findGitBash,
  foreign,
  formatBusyReports: proc.formatBusyReports,
  formatDuration: timefmt.formatDuration,
  localIso: timefmt.localIso,
  log: proc.log,
  main: proc.main,
  normalizeSlashes: paths.normalizeSlashes,
  readPcProfile: paths.readPcProfile,
  readStartSeconds: timefmt.readStartSeconds,
  remainingMs: proc.remainingMs,
  requireOrNull: fsutil.requireOrNull,
  resolveCommand: proc.resolveCommand,
  run: proc.run,
  secrets,
  snapshotFilePath: paths.snapshotFilePath,
  startFilePath: paths.startFilePath,
  startTimeBudget: proc.startTimeBudget,
  touchFile: fsutil.touchFile,
  touchSessionFiles: fsutil.touchSessionFiles,
  writeFileAtomic: fsutil.writeFileAtomic,
  writeErr: proc.writeErr,
  writeOut: proc.writeOut,
};

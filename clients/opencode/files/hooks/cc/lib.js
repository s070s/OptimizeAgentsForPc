'use strict';
// Shared helpers for the guard scripts in this folder (Node built-ins only). The OpenCode plugin plugins/guards.js
// runs them as child processes with a JSON payload on stdin in the shape Claude Code hooks use; exit code 2 plus a
// message on stderr means "block".
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');

const TEMP_DIR = path.join(os.tmpdir(), 'claude');
const LOG_FILE = path.join(TEMP_DIR, 'hooks.log');
// sweep.js queues busy orphans it may not stop here; user-prompt-submit.js shows them once
const BUSY_ORPHANS_FILE = path.join(TEMP_DIR, 'busy-orphans.json');
const SEEN_BUSY_FILE = path.join(TEMP_DIR, 'busy-orphans.seen');
const BUSY_ORPHANS_NOTE = 'busy orphaned processes left running (not a known leftover, so not stopped; tell the user their PID and name)';
const DEFAULT_RUN_TIMEOUT_MS = 30000;
// Each script's time budget (script name plus mode flag): run() ends child processes before the plugin would kill the
// script, which lets the call through and can leave the children running. tests/hook-lib.test.mjs keeps these equal
// to HOOK_TIMEOUTS_MS in hooks/guard-core.mjs, the timeouts the plugin gives each script.
const HOOK_TIME_BUDGETS_MS = {
  'session-start.js': 20000,
  'sweep.js --report': 30000,
  'user-prompt-submit.js': 10000,
  'pre-bash.js': 10000,
  'sweep.js --quick': 10000,
  'pre-edit-write.js': 10000,
  'post-edit-write.js': 60000,
  'stop.js': 20000,
  'sweep.js': 60000,
  // started detached by --quick, so no plugin timeout applies; bounded all the same
  'sweep.js --orphans': 60000,
};
// node start-up, output and exit after the last child ends
const BUDGET_MARGIN_MS = 2000;
// a child given less time than this could not do anything useful
const MIN_RUN_MS = 200;
let deadlineMs = Infinity;

// The hook's time ends `budgetMs` after this process started, less the margin.
function startTimeBudget(budgetMs) {
  const processStartMs = Date.now() - process.uptime() * 1000;
  deadlineMs = processStartMs + budgetMs - BUDGET_MARGIN_MS;
}

function remainingMs() {
  return deadlineMs - Date.now();
}

// 'sweep.js --report' for node sweep.js --report: the script name and its mode flags.
function budgetKey(argv) {
  const modes = argv.slice(2).filter(arg => arg.startsWith('--'));
  return [path.basename(argv[1] || ''), ...modes].join(' ');
}

function ensureTempDir() {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

function readInput() {
  let text = '';
  try {
    text = fs.readFileSync(0, 'utf8');
  } catch {
    text = '';
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.trim() === '') return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

// Optional fields are null when absent, never undefined.
function field(object, name) {
  if (!object || typeof object !== 'object') return null;
  return Object.prototype.hasOwnProperty.call(object, name) ? object[name] : null;
}

function writeOut(text) {
  fs.writeSync(1, text);
}

function writeErr(text) {
  fs.writeSync(2, text);
}

function log(hookName, message) {
  try {
    ensureTempDir();
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${hookName}: ${message}\n`);
  } catch {
    // logging must never break a hook
  }
}

function block(hookName, rule, replacement) {
  writeErr(`hook ${hookName}: ${rule}. Use: ${replacement}.\n`);
  process.exit(2);
}

// cmd expands %NAME% even inside quotes; a % outside them, escaped with ^, reaches the program as a plain %
// ("100"^%"" is 100%), and the % never pairs with another into a variable name.
function quoteForCmd(argument) {
  if (!/[\s"&|<>^()%]/.test(argument)) return argument;
  return `"${argument.replace(/"/g, '""').replace(/%/g, '"^%"')}"`;
}

// Runs a program without a shell; .cmd/.bat files need one, so they get shell: true and quoted arguments.
// The timeout never reaches past the hook's own (see HOOK_TIME_BUDGETS_MS); without time left nothing runs.
function run(command, args, options = {}) {
  // spawnSync takes whole milliseconds only
  const timeout = Math.floor(Math.min(options.timeout || DEFAULT_RUN_TIMEOUT_MS, remainingMs()));
  if (timeout < MIN_RUN_MS) return { status: -1, stdout: '', stderr: 'no time left in the hook\'s timeout' };
  const spawnOptions = {
    encoding: 'utf8',
    timeout,
    cwd: options.cwd,
    env: options.env || process.env,
    windowsHide: true,
  };
  const isBatchFile = /\.(cmd|bat)$/i.test(command);
  const result = isBatchFile
    ? childProcess.spawnSync([command, ...args].map(quoteForCmd).join(' '), { ...spawnOptions, shell: true })
    : childProcess.spawnSync(command, args, spawnOptions);
  return {
    status: result.status === null ? -1 : result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

// Finds an executable on PATH the way a shell would; null when it does not resolve.
function resolveCommand(name) {
  const pathText = process.env.PATH || process.env.Path || '';
  const directories = pathText.split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(extension => extension.toLowerCase()).concat([''])
    : [''];
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

// OpenCode's global config dir: the plugin passes its own parent folder; else XDG_CONFIG_HOME/opencode, else
// ~/.config/opencode (the Windows default, shown by `opencode debug paths`).
function configDir() {
  if (process.env.OPENCODE_GUARDS_CONFIG_DIR) return process.env.OPENCODE_GUARDS_CONFIG_DIR;
  if (process.env.XDG_CONFIG_HOME) return path.join(process.env.XDG_CONFIG_HOME, 'opencode');
  return path.join(os.homedir(), '.config', 'opencode');
}

// The PC profile bootstrap.ps1 writes (hardware, heavy slots, RAM floor); null when missing or unreadable.
function readPcProfile() {
  try {
    const text = fs.readFileSync(path.join(configDir(), 'pc-profile.json'), 'utf8').replace(/^﻿/, '');
    const profile = JSON.parse(text);
    return profile && typeof profile === 'object' ? profile : null;
  } catch {
    return null;
  }
}

function normalizeSlashes(text) {
  return String(text).replace(/\\/g, '/');
}

function startFilePath(sessionId) {
  const safeId = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '');
  return safeId ? path.join(TEMP_DIR, `session-${safeId}.start`) : null;
}

function snapshotFilePath(sessionId) {
  const startFile = startFilePath(sessionId);
  return startFile ? startFile.replace(/\.start$/, '.snapshot') : null;
}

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

// Marks a live session's start and snapshot files as in use: the sweep deletes them only after 7 days untouched.
function touchSessionFiles(sessionId) {
  const now = new Date();
  for (const file of [startFilePath(sessionId), snapshotFilePath(sessionId)]) {
    try {
      if (file) fs.utimesSync(file, now, now);
    } catch {
      // not written yet
    }
  }
}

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
  const status = run('git', ['-C', cwd, 'status', '--porcelain', '-z', '-uall', '--', '.']);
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

// The start file holds epoch seconds; an older run stored a date text, which is parsed as a fallback.
function readStartSeconds(startFile) {
  const content = fs.readFileSync(startFile, 'utf8').trim();
  if (/^\d+$/.test(content)) return Number.parseInt(content, 10);
  const parsed = Date.parse(content);
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

function pad(number) {
  return String(number).padStart(2, '0');
}

function localIso(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

// Runs a hook body; any error is logged and the hook exits 0 (fail open).
function main(hookName, handler) {
  try {
    const budgetMs = HOOK_TIME_BUDGETS_MS[budgetKey(process.argv)];
    if (budgetMs) startTimeBudget(budgetMs);
    ensureTempDir();
    handler(readInput());
    process.exit(0);
  } catch (error) {
    log(hookName, `error: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    process.exit(0);
  }
}

module.exports = {
  BUSY_ORPHANS_FILE,
  BUSY_ORPHANS_NOTE,
  HOOK_TIME_BUDGETS_MS,
  SEEN_BUSY_FILE,
  TEMP_DIR,
  block,
  configDir,
  dirtySignatures,
  field,
  formatDuration,
  localIso,
  log,
  main,
  normalizeSlashes,
  readPcProfile,
  readStartSeconds,
  remainingMs,
  resolveCommand,
  run,
  snapshotFilePath,
  startFilePath,
  startTimeBudget,
  touchSessionFiles,
  writeFileAtomic,
  writeErr,
  writeOut,
};

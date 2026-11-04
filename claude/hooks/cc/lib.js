'use strict';
// Shared helpers for the Claude Code hooks in this folder (Node built-ins only).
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

function quoteForCmd(argument) {
  return /[\s"&|<>^()]/.test(argument) ? `"${argument.replace(/"/g, '""')}"` : argument;
}

// Runs a program without a shell; .cmd/.bat files need one, so they get shell: true and quoted arguments.
function run(command, args, options = {}) {
  const spawnOptions = {
    encoding: 'utf8',
    timeout: options.timeout || DEFAULT_RUN_TIMEOUT_MS,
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

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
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
  resolveCommand,
  run,
  snapshotFilePath,
  startFilePath,
  writeErr,
  writeOut,
};

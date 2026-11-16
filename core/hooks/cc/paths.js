'use strict';
// The folders and files the hooks share: the client's temp folder (<temp>/<tempName>), its log and busy files, the
// session start and snapshot files, and the client's config dir with its pc-profile.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const client = require('./client');

const TEMP_DIR = path.join(os.tmpdir(), client.tempName);
const LOG_FILE = path.join(TEMP_DIR, 'hooks.log');
// sweep.js queues busy orphans it may not stop here; user-prompt-submit.js shows them once
const BUSY_ORPHANS_FILE = path.join(TEMP_DIR, 'busy-orphans.json');
const SEEN_BUSY_FILE = path.join(TEMP_DIR, 'busy-orphans.seen');
const BUSY_ORPHANS_NOTE = 'busy orphaned processes left running (not a known leftover, so not stopped; tell the user their PID and name)';
// "$NAME/rest" in a configDirDefault entry: the value of environment variable NAME, then the rest
const ENV_PREFIX = /^\$([A-Za-z_][A-Za-z0-9_]*)(?=\/|$)/;
const HOME_PREFIX = /^~(?=\/|$)/;

function ensureTempDir() {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

// One configDirDefault entry as a path ("~/" is the home folder); null when it starts with an environment variable
// that is unset or empty.
function expandConfigCandidate(candidate) {
  const variable = ENV_PREFIX.exec(candidate);
  let base = null;
  let rest = candidate;
  if (variable) {
    base = process.env[variable[1]];
    if (!base) return null;
    rest = candidate.slice(variable[0].length);
  } else if (HOME_PREFIX.test(candidate)) {
    base = os.homedir();
    rest = candidate.slice(1);
  }
  if (base === null) return candidate;
  return path.join(base, ...rest.split('/').filter(Boolean));
}

// The client's config dir: its own environment variable when set, else the first configDirDefault entry that applies.
function configDir() {
  if (process.env[client.configDirEnv]) return process.env[client.configDirEnv];
  for (const candidate of client.configDirDefault) {
    const expanded = expandConfigCandidate(candidate);
    if (expanded) return expanded;
  }
  throw new Error('client.json: no configDirDefault entry applies');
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

module.exports = {
  BUSY_ORPHANS_FILE,
  BUSY_ORPHANS_NOTE,
  LOG_FILE,
  SEEN_BUSY_FILE,
  TEMP_DIR,
  configDir,
  ensureTempDir,
  normalizeSlashes,
  readPcProfile,
  snapshotFilePath,
  startFilePath,
};

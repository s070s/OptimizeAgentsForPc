'use strict';
// The quick sweep of shell calls: at most every few minutes, one shell call starts a detached orphans-only sweep run
// (sweep.js --orphans), so stale find.exe from killed commands, other agents or scripts are stopped during a long
// session too. Deciding takes one file create or one stat, so no shell call pays a hook process for it: the Copilot and
// Codex adapters and the OpenCode plugin call quickRunDue() in their own process and start the run themselves, and
// Claude Code's `sweep.js --quick` hook ends in runQuickHook() before sweep.js loads lib.js (audit3 Z1-01, L4-03).
// Node built-ins only at load time; paths.js (which reads client.json) loads at the first claim, so a broken client.json
// costs only the sweep, never the caller.
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const QUICK_INTERVAL_MS = 5 * 60 * 1000;
const MARKER_NAME = 'sweep.last';
const SWEEP_SCRIPT = path.join(__dirname, 'sweep.js');
const ORPHANS_ARGS = ['--orphans'];

function markerFile() {
  const paths = require('./paths');
  paths.ensureTempDir();
  return path.join(paths.TEMP_DIR, MARKER_NAME);
}

function sweptRecently(marker) {
  try {
    return Date.now() - fs.statSync(marker).mtimeMs < QUICK_INTERVAL_MS;
  } catch {
    return false;
  }
}

function createMarker(marker) {
  try {
    fs.writeFileSync(marker, '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

// Parallel shell calls claim at the same moment: only the one that creates the marker file starts a run.
// An outdated marker goes to whoever renames it away first.
function claimQuickRun() {
  const marker = markerFile();
  if (createMarker(marker)) return true;
  if (sweptRecently(marker)) return false;
  const claimed = `${marker}.${process.pid}`;
  try {
    fs.renameSync(marker, claimed);
  } catch {
    return false;
  }
  fs.rmSync(claimed, { force: true });
  return createMarker(marker);
}

// True when this call claimed the interval's run, so the caller starts `sweep.js --orphans` detached. Never throws: a
// failure only skips this round. Tests set AGENT_SWEEP_NO_CHILD=1 to check the claim without a detached run that could
// outlive their temp folder.
function quickRunDue() {
  try {
    return claimQuickRun() && process.env.AGENT_SWEEP_NO_CHILD !== '1';
  } catch {
    return false;
  }
}

// Claude Code's PreToolUse hook `sweep.js --quick`: reads the hook input (the client writes it whatever the hook does),
// starts the orphans-only run when due, and ends this process with exit 0, since the sweep never holds up a call.
function runQuickHook() {
  try {
    fs.readFileSync(0);
  } catch {
    // no input
  }
  try {
    if (quickRunDue()) {
      const child = childProcess.spawn(process.execPath, [SWEEP_SCRIPT, ...ORPHANS_ARGS], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    }
  } catch {
    // the next shell call after the interval tries again
  }
  process.exit(0);
}

module.exports = { quickRunDue, runQuickHook };

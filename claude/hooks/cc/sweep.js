'use strict';
// SessionStart (--report) and SessionEnd: stops orphaned test browsers, find.exe and MCP helpers left by
// closed or crashed sessions, and deletes stale browser-profile folders. Never blocks.
// PreToolUse of shell calls (--quick): at most every few minutes, starts a detached orphans-only run (--orphans), so
// stale find.exe from killed commands or other agents (OpenCode, scripts) are stopped during a long session too.
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

const HOOK = 'sweep';
// bootstrap.ps1 derives the heavy slots from this PC's CPU; without its profile, assume the safest value.
const FALLBACK_HEAVY_SLOTS = 1;
const STALE_AFTER_MS = 60 * 60 * 1000;
// a find that runs this long scans a huge tree or hangs on a pipe; no real search here takes that long
const FIND_MAX_AGE_MS = 30 * 60 * 1000;
const QUICK_INTERVAL_MS = 5 * 60 * 1000;
const LAST_QUICK_FILE = path.join(lib.TEMP_DIR, 'sweep.last');
const LOGGED_COMMAND_CHARS = 200;
const PERSISTENT_FOLDER = 'persistent';
const OLD_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_FILE_PATTERN = /^session-.*\.(start|snapshot)$/;
const HEAVY_LOG_PATTERN = /\.log$/;
const REPORT_BUDGET_MS = 15000;
const END_BUDGET_MS = 50000;
const QUERY_TIMEOUT_MS = 20000;
const BYTES_PER_GB_IN_KB = 1024 * 1024;
const BROWSER_NAMES = new Set(['chrome.exe', 'chrome-headless-shell.exe', 'msedge.exe']);
const TEMP_PROFILE_PATTERNS = [/^playwright_chromiumdev_profile-/i, /^lighthouse\./i, /^HeadlessChrome/i];
const PROCESS_QUERY = [
  '$procs = Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ i = $_.ProcessId; pp = $_.ParentProcessId; n = $_.Name; p = $_.ExecutablePath; c = $_.CommandLine; t = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) } }',
  '$cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average',
  '$os = Get-CimInstance Win32_OperatingSystem',
  '[pscustomobject]@{ procs = @($procs); cpu = $cpu; freeKB = $os.FreePhysicalMemory } | ConvertTo-Json -Compress -Depth 4',
].join('; ');

function heavySlotsText() {
  const profile = lib.readPcProfile();
  if (profile && Number.isInteger(profile.heavySlots) && profile.heavySlots > 0) return String(profile.heavySlots);
  return `${FALLBACK_HEAVY_SLOTS} (no pc-profile.json: run bootstrap.ps1)`;
}

function readSystemState() {
  // tests pass a fixed process list instead of this PC's
  if (process.env.CLAUDE_SWEEP_STATE_FILE) return JSON.parse(fs.readFileSync(process.env.CLAUDE_SWEEP_STATE_FILE, 'utf8'));
  for (const shell of ['pwsh', 'powershell.exe']) {
    const result = lib.run(shell, ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY], { timeout: QUERY_TIMEOUT_MS });
    if (result.status === 0 && result.stdout.trim() !== '') return JSON.parse(result.stdout);
  }
  return null;
}

// Every spelling of %TEMP% a command line may contain: long and 8.3 form, either slash, lower case.
function tempSpellings() {
  const spellings = new Set();
  for (const temp of [os.tmpdir(), process.env.TEMP, process.env.TMP].filter(Boolean)) {
    const forms = [temp];
    try {
      forms.push(fs.realpathSync.native(temp));
    } catch {
      // keep the given form
    }
    for (const form of forms) {
      spellings.add(lib.normalizeSlashes(form).toLowerCase());
      spellings.add(form.replace(/\//g, '\\').toLowerCase());
    }
  }
  return [...spellings];
}

function ownAncestors(processesById) {
  const ancestors = new Set([process.pid]);
  let current = processesById.get(process.pid);
  while (current && !ancestors.has(current.pp)) {
    ancestors.add(current.pp);
    current = processesById.get(current.pp);
  }
  return ancestors;
}

function isOrphan(processInfo, processesById) {
  const parent = processesById.get(processInfo.pp);
  if (!parent) return true;
  // a parent created after its child means the parent PID was reused
  return Boolean(parent.t && processInfo.t && parent.t > processInfo.t);
}

function isSweepTarget(processInfo, temps) {
  const name = String(processInfo.n || '').toLowerCase();
  const commandLine = String(processInfo.c || '').toLowerCase();
  if (name === 'find.exe') return true;
  if (BROWSER_NAMES.has(name)) {
    const profile = /--user-data-dir[= ]"?([^"]+?)"?(\s--|$)/.exec(commandLine);
    const profileUnderTemp = profile && temps.some(temp => profile[1].startsWith(temp));
    return commandLine.includes('--headless') || Boolean(profileUnderTemp);
  }
  if (name === 'node.exe') return commandLine.includes('@playwright/mcp') || commandLine.includes('lighthouse');
  return false;
}

// A find.exe whose parent is still alive is stale too once it has run too long (a hung shell keeps the parent).
function isOverdueFind(processInfo) {
  const isFind = String(processInfo.n || '').toLowerCase() === 'find.exe';
  return isFind && processInfo.t > 0 && Date.now() - processInfo.t > FIND_MAX_AGE_MS;
}

// Path and command line in the log show which program started it, so the source can be fixed.
function describe(target) {
  const commandLine = String(target.c || '').replace(/\s+/g, ' ').slice(0, LOGGED_COMMAND_CHARS);
  return `${target.i} ${target.n} (${target.p || 'path unknown'}) ${commandLine}`;
}

function stopStaleProcesses(processes, dryRun) {
  const processesById = new Map(processes.map(processInfo => [processInfo.i, processInfo]));
  const protectedIds = ownAncestors(processesById);
  const temps = tempSpellings();
  const targets = processes.filter(processInfo => !protectedIds.has(processInfo.i)
    && isSweepTarget(processInfo, temps) && (isOrphan(processInfo, processesById) || isOverdueFind(processInfo)));
  let stopped = 0;
  for (const target of targets) {
    if (dryRun) {
      lib.writeOut(`would stop ${target.i} ${target.n}\n`);
      continue;
    }
    try {
      process.kill(target.i);
      stopped++;
      lib.log(HOOK, `stopped ${describe(target)}`);
    } catch (error) {
      lib.log(HOOK, `could not stop ${target.i} ${target.n}: ${error.code || error.message}`);
    }
  }
  return stopped;
}

function profileFolders() {
  const profileRoot = process.env.CLAUDE_SWEEP_ROOT || path.join(lib.TEMP_DIR, 'browser-profiles');
  const folders = [];
  const addChildren = (root, filter) => {
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && filter(entry.name)) folders.push(path.join(root, entry.name));
      }
    } catch {
      // root missing: nothing to sweep there
    }
  };
  // browser-profiles/persistent/<project>-<purpose> holds the profiles CLAUDE.md says to reuse
  addChildren(profileRoot, name => name.toLowerCase() !== PERSISTENT_FOLDER);
  addChildren(os.tmpdir(), name => TEMP_PROFILE_PATTERNS.some(pattern => pattern.test(name)));
  return folders;
}

function deleteOldFiles(folder, pattern, label) {
  let names = [];
  try {
    names = fs.readdirSync(folder).filter(fileName => pattern.test(fileName));
  } catch (error) {
    if (error.code !== 'ENOENT') lib.log(HOOK, `${label}: ${error.code || error.message}`);
  }
  // one file that cannot be read or deleted must not stop the others
  for (const name of names) {
    const file = path.join(folder, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > OLD_FILE_MAX_AGE_MS) fs.rmSync(file, { force: true });
    } catch (error) {
      lib.log(HOOK, `${label} ${name}: ${error.code || error.message}`);
    }
  }
}

// Session start/snapshot files and the logs of scripts/heavy.mjs.
function deleteOldSessionFiles() {
  deleteOldFiles(process.env.CLAUDE_SWEEP_SESSION_DIR || lib.TEMP_DIR, SESSION_FILE_PATTERN, 'session file');
  deleteOldFiles(path.join(lib.TEMP_DIR, 'logs'), HEAVY_LOG_PATTERN, 'heavy log');
}

function deleteStaleProfiles(processes, deadline) {
  const commandLines = processes.map(processInfo => lib.normalizeSlashes(processInfo.c || '').toLowerCase()).join('\n');
  let deleted = 0;
  let locked = 0;
  for (const folder of profileFolders()) {
    if (Date.now() > deadline) break;
    let modified;
    try {
      modified = fs.statSync(folder).mtimeMs;
    } catch {
      continue;
    }
    const inUse = commandLines.includes(lib.normalizeSlashes(folder).toLowerCase());
    if (Date.now() - modified < STALE_AFTER_MS || inUse) continue;
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 2000 });
    } catch (error) {
      lib.log(HOOK, `locked ${folder}: ${error.code || error.message}`);
    }
    if (fs.existsSync(folder)) locked++;
    else deleted++;
  }
  return { deleted, locked };
}

function sweptRecently() {
  try {
    return Date.now() - fs.statSync(LAST_QUICK_FILE).mtimeMs < QUICK_INTERVAL_MS;
  } catch {
    return false;
  }
}

// Returns at once: the process query takes a second or two, which no tool call should wait for.
function startQuickSweep() {
  if (sweptRecently()) return;
  fs.writeFileSync(LAST_QUICK_FILE, '');
  const child = childProcess.spawn(process.execPath, [__filename, '--orphans'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

lib.main(HOOK, () => {
  if (process.argv.includes('--quick')) {
    startQuickSweep();
    return;
  }
  const report = process.argv.includes('--report');
  const orphansOnly = process.argv.includes('--orphans');
  const deadline = Date.now() + (report ? REPORT_BUDGET_MS : END_BUDGET_MS);
  if (!orphansOnly) deleteOldSessionFiles();
  const state = readSystemState();
  const processes = state && Array.isArray(state.procs) ? state.procs : null;
  let stopped = 0;
  let profiles = { deleted: 0, locked: 0 };
  // without a process list nothing is provably orphaned or unused: do nothing
  if (processes) {
    stopped = stopStaleProcesses(processes, process.env.CLAUDE_SWEEP_DRY === '1');
    if (!orphansOnly) profiles = deleteStaleProfiles(processes, deadline);
  }
  if (!report) return;
  const cpu = state && state.cpu !== null && state.cpu !== undefined ? Math.round(state.cpu) : '?';
  const freeGb = state && state.freeKB ? (state.freeKB / BYTES_PER_GB_IN_KB).toFixed(1) : '?';
  lib.writeOut(`load: cpu ${cpu} % | free RAM ${freeGb} GB | heavy slots ${heavySlotsText()} | stale processes stopped ${stopped} | profiles deleted ${profiles.deleted}, still locked ${profiles.locked} (restart Windows frees them)\n`);
});

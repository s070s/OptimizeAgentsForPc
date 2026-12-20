'use strict';
// SessionStart (--report) and SessionEnd: stops orphaned test browsers, Git's find.exe, wait-loop shells, MCP helpers and lighthouse runs
// of this tooling left by closed or crashed sessions, and deletes stale browser-profile folders. Never blocks.
// The quick sweep of shell calls: quick-sweep.js claims the throttle in the caller's own process (pre-bash.js on Claude
// Code, the adapters and the plugin on the others) and, at most every few minutes, starts a detached orphans-only run
// (--orphans).
// Orphaned node CPU burners, heavy.mjs runs and test runs of the client's own temp test folders are stopped with their
// children (see isOwnToolProcess in procscan.js, which holds the process checks).
// Any other orphan (parent gone) that keeps a CPU core busy: stopped when it is one of Git's Unix tools (usr\bin)
// left behind by a killed shell, only reported otherwise (the user's own program, or a job started with & or nohup
// on purpose); the next prompt shows each reported one once.
// Git Bash programs are judged from Git Bash's own process table: Windows lists a program started by a live Git
// Bash with a parent that has already exited.
// Scope by owner (every agent client runs its own sweep): a test browser or lighthouse run is stopped only when its
// profile is in this client's own temp folder (%TEMP%\<tempName>); another client's, or one in %TEMP% itself (no
// known owner), is reported, and only this client's own profile folders are deleted. Orphans with no traceable owner
// stay PC-level, so any client's sweep may stop them: Git's Unix tools left by a killed shell, wait-loop shells (and
// the shells and Git tools below them) whose launcher has exited, and Playwright MCP servers whose client has exited.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = 'sweep';
const lib = require('./boot').loadLib(HOOK, 'note');
// the process list, the orphan checks and the stop by PID, shared with the stop-stale-processes skill
const {
  PROFILE_ROOT_NAME, comparablePath, coreSharePercent, describe, isTestBrowser, isUnderAny, ownAncestors, processKey,
  readMsysTable, readSystemState, stopIfUnchanged, tempScope, verdict, withToolDescendants, withWaitLoopChildren,
} = require('./procscan');
// install.ps1 derives the heavy slots from this PC's CPU; without its profile, assume the safest value.
const FALLBACK_HEAVY_SLOTS = 1;
const STALE_AFTER_MS = 60 * 60 * 1000;
const QUEUE_WRITE_ATTEMPTS = 3;
const PERSISTENT_FOLDER = 'persistent';
const OLD_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// with the <name>.<pid>.tmp a killed lib.writeFileAtomic may leave behind, also next to the busy-orphan files, the
// compaction marker of a client that crashed before its next prompt (<client>-compacted-<id>) and the transcript stand-ins
// of a hook that was killed mid-run (<client>-transcript-<id>[-<pid>].jsonl), and the hooks.log.<pid>.rotating of a hook
// killed while it rotated the log, the session-<id>.post-edit.json of the post-edit guard and the <client>-allowed-<id>.json
// remembered calls of a Copilot session that ended without sessionEnd
const SESSION_FILE_PATTERN = /^(session-.*\.(start|snapshot|attributed|post-edit\.json)(\.\d+\.tmp)?|busy-orphans\.(json|seen)\.\d+\.tmp|[a-z]+-compacted-[\w-]+|[a-z]+-transcript-[\w-]+\.jsonl|[a-z]+-allowed-[\w-]+\.json|hooks\.log\.\d+\.rotating)$/;
const HEAVY_LOG_PATTERN = /\.log$/;
// What the tests set to give the sweep a fixed process list, a dry run, no detached run or a short query time: a run that
// sees one says so in hooks.log, so one left set in a client's environment is not silent (audit3 L4-08).
const TEST_SWITCHES = ['AGENT_SWEEP_STATE_FILE', 'AGENT_SWEEP_MSYS_FILE', 'AGENT_SWEEP_DRY', 'AGENT_SWEEP_NO_CHILD',
  'AGENT_SWEEP_QUERY_TIMEOUT_MS'];
const REPORT_BUDGET_MS = 15000;
const END_BUDGET_MS = 50000;
// the longest a locked profile folder can hold up its rmSync (maxRetries x retryDelay) after the deadline check
const PROFILE_DELETE_RETRIES = 3;
const PROFILE_DELETE_RETRY_DELAY_MS = 2000;
const PROFILE_DELETE_RESERVE_MS = PROFILE_DELETE_RETRIES * PROFILE_DELETE_RETRY_DELAY_MS + 1000;
const BYTES_PER_GB = 1024 * 1024 * 1024;
// two samples of the CPU counters this far apart give the load
const CPU_SAMPLE_MS = 250;
const TEMP_PROFILE_PATTERNS = [/^playwright_chromiumdev_profile-/i, /^lighthouse\./i, /^HeadlessChrome/i];

// null when the PC profile gives the slots (rules/machine.md says them already); else the safe value with the way to fix it
function heavySlotsFallbackText() {
  const profile = lib.readPcProfile();
  if (profile && Number.isInteger(profile.heavySlots) && profile.heavySlots > 0) return null;
  return `${FALLBACK_HEAVY_SLOTS} (no pc-profile.json: run install.ps1)`;
}

// A path override from the environment, only when it lies inside this client's own temp folder: a leftover variable
// must not make every client delete stale folders in one shared place. Else null, with one log line.
function ownTempOverride(variableName) {
  const value = process.env[variableName];
  if (!value) return null;
  const resolved = path.resolve(value);
  const ownTemps = [lib.TEMP_DIR];
  try {
    ownTemps.push(fs.realpathSync.native(lib.TEMP_DIR));
  } catch {
    // keep the given form
  }
  // strictly below the temp folder: the folder itself would make the sweep delete its other contents
  const comparable = comparablePath(resolved);
  const comparableTemps = ownTemps.map(comparablePath);
  if (isUnderAny(comparable, comparableTemps) && !comparableTemps.includes(comparable)) return resolved;
  lib.log(HOOK, `${variableName} ignored: ${value} is outside ${lib.TEMP_DIR}`);
  return null;
}

// Each busy orphan is reported (and logged) once; keys of processes that have exited are dropped so the file stays
// small. user-prompt-submit.js deletes this file with a queue too old to show, so those get reported again.
// Writes nothing: the caller saves the queue first and then this file's text (seenText), so a failed or killed run in
// between loses no report (the key is marked seen only once its report is queued).
function firstReports(candidates, processes, scope) {
  let seen = [];
  try {
    seen = fs.readFileSync(lib.SEEN_BUSY_FILE, 'utf8').split('\n').filter(Boolean);
  } catch {
    // nothing reported yet
  }
  const seenKeys = new Set(seen);
  const liveKeys = new Set(processes.map(processKey));
  const fresh = candidates.filter(candidate => !seenKeys.has(processKey(candidate)));
  const kept = seen.filter(key => liveKeys.has(key));
  const seenText = [...kept, ...fresh.map(processKey)].join('\n');
  for (const candidate of fresh) lib.log(HOOK, `busy orphan left running ${describe(candidate)}`);
  const reports = fresh.map(candidate => {
    const owner = isTestBrowser(candidate, scope) ? ', test browser not of this agent client' : '';
    return `${candidate.i} ${candidate.n} ${coreSharePercent(candidate)} % of a core${owner} (${candidate.p})`;
  });
  return { reports, seenText };
}

// The queue file's modification time, null without a file: a change between reading and writing means another run or
// the prompt hook got there first.
function queueSignature() {
  try {
    return fs.statSync(lib.BUSY_ORPHANS_FILE).mtimeMs;
  } catch {
    return null;
  }
}

// The next prompt shows them (user-prompt-submit.js); entries it has not shown yet are kept, duplicates dropped.
// Read, merge and write again when the file changed in between (another sweep wrote, or the prompt took the queue).
function queueReports(reports) {
  for (let attempt = 1; attempt <= QUEUE_WRITE_ATTEMPTS; attempt++) {
    const signature = queueSignature();
    let queued = [];
    try {
      queued = JSON.parse(fs.readFileSync(lib.BUSY_ORPHANS_FILE, 'utf8'));
    } catch {
      // no queue yet
    }
    if (!Array.isArray(queued)) queued = [];
    const merged = JSON.stringify([...new Set([...queued, ...reports])]);
    if (attempt < QUEUE_WRITE_ATTEMPTS && queueSignature() !== signature) continue;
    lib.writeFileAtomic(lib.BUSY_ORPHANS_FILE, merged);
    return;
  }
}

function stopStaleProcesses(processes, dryRun) {
  const processesById = new Map(processes.map(processInfo => [processInfo.i, processInfo]));
  const protectedIds = ownAncestors(processesById);
  const scope = tempScope();
  const msysTable = readMsysTable();
  const candidates = processes.filter(processInfo => !protectedIds.has(processInfo.i));
  const verdicts = new Map(candidates.map(processInfo => [processInfo, verdict(processInfo, processesById, msysTable, scope)]));
  const targets = withToolDescendants(
    withWaitLoopChildren(candidates.filter(processInfo => verdicts.get(processInfo) === 'stop'), candidates, msysTable), candidates, scope);
  const busyOthers = candidates.filter(processInfo => verdicts.get(processInfo) === 'report');
  const { reports, seenText } = firstReports(busyOthers, processes, scope);
  if (dryRun) {
    for (const target of targets) lib.writeOut(`would stop ${target.i} ${target.n}\n`);
    return { stopped: 0, reports, seenText };
  }
  if (targets.length === 0) return { stopped: 0, reports, seenText };
  const stoppedIds = stopIfUnchanged(targets);
  if (!stoppedIds) {
    lib.log(HOOK, `could not run PowerShell to stop ${targets.length} process(es)`);
    return { stopped: 0, reports, seenText };
  }
  for (const target of targets) {
    const outcome = stoppedIds.has(target.i) ? 'stopped' : 'not stopped (exited, PID reused, or access denied)';
    lib.log(HOOK, `${outcome} ${describe(target)}`);
  }
  return { stopped: stoppedIds.size, reports, seenText };
}

function childFolders(root, filter) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && filter(entry.name))
      .map(entry => path.join(root, entry.name));
  } catch {
    // root missing: nothing to sweep there
    return [];
  }
}

// This client's own profile folders; browser-profiles/persistent/<project>-<purpose> holds the profiles the global
// rules say to reuse.
function ownProfileFolders() {
  const profileRoot = ownTempOverride('AGENT_SWEEP_ROOT') || path.join(lib.TEMP_DIR, PROFILE_ROOT_NAME);
  return childFolders(profileRoot, name => name.toLowerCase() !== PERSISTENT_FOLDER);
}

// Profile folders in %TEMP% itself: any client's tooling, or the user's, may have left them, so they are only counted.
function tempRootProfileFolders() {
  return childFolders(os.tmpdir(), name => TEMP_PROFILE_PATTERNS.some(pattern => pattern.test(name)));
}

// Unused for an hour and named by no running process.
function isStaleProfile(folder, commandLines) {
  let modified;
  try {
    modified = fs.statSync(folder).mtimeMs;
  } catch {
    return false;
  }
  const inUse = commandLines.includes(lib.normalizeSlashes(folder).toLowerCase());
  return Date.now() - modified >= STALE_AFTER_MS && !inUse;
}

// Entries of folder whose name matches pattern and that were last changed more than 7 days ago.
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
  const sessionFolder = ownTempOverride('AGENT_SWEEP_SESSION_DIR') || lib.TEMP_DIR;
  deleteOldFiles(sessionFolder, SESSION_FILE_PATTERN, 'session file');
  deleteOldFiles(path.join(lib.TEMP_DIR, 'logs'), HEAVY_LOG_PATTERN, 'heavy log');
}

function logTestSwitches() {
  const setSwitches = TEST_SWITCHES.filter(name => process.env[name]);
  if (setSwitches.length > 0) lib.log(HOOK, `test switches set: ${setSwitches.join(', ')} (they change what this run does)`);
}

function deleteStaleProfiles(processes, deadline) {
  const commandLines = processes.map(processInfo => lib.normalizeSlashes(processInfo.c || '').toLowerCase()).join('\n');
  let deleted = 0;
  let locked = 0;
  for (const folder of ownProfileFolders()) {
    if (Date.now() > deadline) break;
    if (!isStaleProfile(folder, commandLines)) continue;
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: PROFILE_DELETE_RETRIES, retryDelay: PROFILE_DELETE_RETRY_DELAY_MS });
    } catch (error) {
      lib.log(HOOK, `locked ${folder}: ${error.code || error.message}`);
    }
    if (fs.existsSync(folder)) locked++;
    else deleted++;
  }
  const leftInTemp = tempRootProfileFolders().filter(folder => isStaleProfile(folder, commandLines)).length;
  return { deleted, locked, leftInTemp };
}

function saveSeenReports(swept) {
  if (swept.seenText !== null) lib.writeFileAtomic(lib.SEEN_BUSY_FILE, swept.seenText);
}

// CPU load in percent over a short sample of node's own counters (no WMI query, which takes a second); '?' without one.
function cpuLoadPercent() {
  const before = os.cpus();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, CPU_SAMPLE_MS);
  const after = os.cpus();
  let totalDelta = 0;
  let idleDelta = 0;
  after.forEach((cpu, index) => {
    const earlier = before[index];
    if (!earlier) return;
    const sum = times => Object.values(times).reduce((total, value) => total + value, 0);
    totalDelta += sum(cpu.times) - sum(earlier.times);
    idleDelta += cpu.times.idle - earlier.times.idle;
  });
  return totalDelta > 0 ? Math.round(((totalDelta - idleDelta) / totalDelta) * 100) : '?';
}

// Only what the agent can use: load and free RAM always, the rest only when it is not zero. Heavy slots sit in the
// always-loaded rules/machine.md, so they show only without pc-profile.json.
function loadLine(swept, profiles) {
  const parts = [`cpu ${cpuLoadPercent()} %`, `free RAM ${(os.freemem() / BYTES_PER_GB).toFixed(1)} GB`];
  const fallbackSlots = heavySlotsFallbackText();
  if (fallbackSlots) parts.push(`heavy slots ${fallbackSlots}`);
  if (swept.stopped > 0) parts.push(`stale processes stopped ${swept.stopped}`);
  const profileParts = [];
  if (profiles.deleted > 0) profileParts.push(`profiles deleted ${profiles.deleted}`);
  if (profiles.locked > 0) profileParts.push(`still locked ${profiles.locked} (restart Windows frees them)`);
  if (profiles.leftInTemp > 0) profileParts.push(`${profiles.leftInTemp} old in %TEMP% itself left alone (no known owner)`);
  if (profileParts.length > 0) parts.push(profileParts.join(', '));
  if (swept.reports.length > 0) parts.push(lib.formatBusyReports(swept.reports));
  return `load: ${parts.join(' | ')}`;
}

lib.main(HOOK, () => {
  logTestSwitches();
  const report = process.argv.includes('--report');
  const orphansOnly = process.argv.includes('--orphans');
  // the last folder may still retry after the deadline: that time must fit in the hook's own timeout too
  const deadline = Date.now() + Math.min(report ? REPORT_BUDGET_MS : END_BUDGET_MS, lib.remainingMs() - PROFILE_DELETE_RESERVE_MS);
  if (!orphansOnly) deleteOldSessionFiles();
  const state = readSystemState(HOOK);
  const processes = state && Array.isArray(state.procs) ? state.procs : null;
  let swept = { stopped: 0, reports: [], seenText: null };
  let profiles = { deleted: 0, locked: 0, leftInTemp: 0 };
  // without a process list nothing is provably orphaned or unused: do nothing
  if (processes) {
    swept = stopStaleProcesses(processes, process.env.AGENT_SWEEP_DRY === '1');
    if (!orphansOnly) profiles = deleteStaleProfiles(processes, deadline);
  }
  if (!report) {
    // the queue first: a run that fails or is killed in between then reports again instead of losing the report
    if (swept.reports.length > 0) queueReports(swept.reports);
    saveSeenReports(swept);
    return;
  }
  lib.writeOut(`${loadLine(swept, profiles)}\n`);
  saveSeenReports(swept);
});

// Finds the processes agent sessions left running on this PC (closed sessions and open ones) and, when asked, stops
// them by exact PID, children before parents, each only while its start time still matches.
// Usage: node stale-processes.mjs [--stop] [--stop-ids <pid,pid>] [--min-age-minutes <n>]
//   no option       lists only: STOP lines (sure leftovers) and ASK lines (unsure: the user decides)
//   --stop          stops every STOP process
//   --stop-ids      stops the listed lines the user approved, by the PID that starts the line (an ASK line takes the
//                   processes below it along); a PID that starts no current line is refused and nothing is stopped
//   --min-age-minutes  how old a background job of an open session must be to count (default 120)
// Exit codes: 0 done, 1 a stop failed or the process list could not be read, 2 bad arguments or a refused PID.
// STOP: an orphan (its starter is gone, judged as hooks/cc/sweep.js does, with Git Bash's own process table) that is a
// known leftover of agent tooling, a Git tool or agent-kind program a killed shell left behind, or a shell in the form
// this client's shell tool starts, with everything below it; and a background job of an open session (a shell-tool process under a live
// client process, client.json shellToolForms and clientProcessNames) that is old enough, used no CPU and started
// nothing during the sample, listens on no port and runs no wait loop.
// ASK: any other orphan of a kind agents start (node, python, dotnet build servers, Godot, PowerShell, test browsers
// of unknown owner, jobs started with nohup or &), and an old background job of an open session that is busy, listens
// on a port, waits in a loop, follows a file (tail -f) or holds a heavy.mjs job (it may wait in line for a slot).
// Never listed: Windows' own programs, the user's apps, terminals, the helpers of an open session (MCP servers), young
// jobs, and this run's own parent chain.
// Tests: AGENT_SWEEP_STATE_FILE and AGENT_SWEEP_MSYS_FILE give a fixed process list and Git Bash table (as for the
// sweep), AGENT_SWEEP_SECOND_STATE_FILE the second CPU sample, AGENT_SWEEP_NETSTAT_FILE a saved `netstat -ano`, and
// AGENT_SWEEP_DRY=1 prints "would stop <pid>" instead of stopping.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HOOKS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'hooks', 'cc');
const lib = require(path.join(HOOKS_DIR, 'lib.js'));
const scan = require(path.join(HOOKS_DIR, 'procscan.js'));

const LOG_NAME = 'stale-processes';
const EXIT_DONE = 0;
const EXIT_FAILED = 1;
const EXIT_BAD_ARGUMENTS = 2;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DEFAULT_MIN_AGE_MINUTES = 120;
// the CPU sample of open-session jobs: this long, and idle means at most this much CPU time in all of a job's processes
const SAMPLE_MS = 10000;
const IDLE_CPU_MS = 100;
const SHOWN_COMMAND_CHARS = 160;
const MAX_TREE_STEPS = 64;
// programs agents start that may be left parentless without any proof of who started them: asked about, never stopped unasked
const AGENT_KIND_NAMES = new Set(['node.exe', 'python.exe', 'pythonw.exe', 'py.exe', 'uv.exe', 'dotnet.exe', 'msbuild.exe',
  'vbcscompiler.exe', 'pwsh.exe', 'powershell.exe']);
const GODOT_NAME = /^godot.*\.exe$/;
// a console host ends with the programs in its console
const CONSOLE_HOST_NAME = 'conhost.exe';
const PLAYWRIGHT_MCP = '@playwright/mcp';
// a monitor that follows a file (tail -f, tail --follow, Get-Content -Wait) is idle until the line it waits for comes
const FOLLOW_PATTERN = /\btail(?:\.exe)?"?\s+(?:[^|;&]*\s)?-(?:[A-Za-z]*[fF]\b|-follow\b)|\bGet-Content\b[^|;]*\s-Wait\b/i;
// a listening socket's foreign address ends in ":0" (the word LISTENING is translated by Windows)
const LISTENING_SOCKET = /^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)/i;
const USAGE = 'Usage: node stale-processes.mjs [--stop] [--stop-ids <pid,pid>] [--min-age-minutes <n>]';

const lowerName = processInfo => String(processInfo.n || '').toLowerCase();

function usageError(message) {
  // written at once: process.exit does not wait for a pipe
  lib.writeErr(`${message}\n${USAGE}\n`);
  process.exit(EXIT_BAD_ARGUMENTS);
}

function readIdList(text) {
  const parts = String(text ?? '').split(',').map(part => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some(part => !/^\d+$/.test(part))) usageError('--stop-ids needs PIDs separated by commas');
  return parts.map(Number);
}

function readArguments(argv) {
  const options = { stop: false, stopIds: [], minAgeMs: DEFAULT_MIN_AGE_MINUTES * MINUTE_MS };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--stop') {
      options.stop = true;
    } else if (argument === '--stop-ids') {
      options.stopIds = readIdList(argv[++index]);
    } else if (argument === '--min-age-minutes') {
      const minutes = Number(argv[++index]);
      if (!Number.isFinite(minutes) || minutes <= 0) usageError('--min-age-minutes needs a number above 0');
      options.minAgeMs = minutes * MINUTE_MS;
    } else {
      usageError(`unknown argument ${argument}`);
    }
  }
  return options;
}

// Everything the checks need about the process list read at the start.
function buildContext(processes) {
  const byId = new Map(processes.map(processInfo => [processInfo.i, processInfo]));
  const protectedIds = scan.ownAncestors(byId);
  return {
    byId,
    msysTable: scan.readMsysTable(),
    scope: scan.tempScope(),
    candidates: processes.filter(processInfo => !protectedIds.has(processInfo.i)),
  };
}

const clientForms = (lib.client.shellToolForms || []).map(text => new RegExp(text, 'i'));
const clientNames = new Set((lib.client.clientProcessNames || []).map(name => name.toLowerCase()));

// The command line this client's shell tool starts (client.json shellToolForms).
function isShellToolProcess(processInfo) {
  const commandLine = String(processInfo.c || '');
  return clientForms.some(form => form.test(commandLine));
}

function isAgentKind(processInfo) {
  const name = lowerName(processInfo);
  return AGENT_KIND_NAMES.has(name) || GODOT_NAME.test(name);
}

function leftoverKind(processInfo, scope) {
  if (scan.isOwnToolProcess(processInfo, scope)) return 'test run, heavy.mjs job or load generator';
  if (scan.isWaitLoopShell(processInfo)) return 'wait loop';
  if (scan.isBrowser(processInfo)) return 'test browser';
  if (scan.isLighthouse(processInfo)) return 'lighthouse run';
  if (String(processInfo.c || '').toLowerCase().includes(PLAYWRIGHT_MCP)) return 'Playwright MCP server';
  return 'Git tool';
}

// { verdict, reason } for an orphan, or null when it is none of this tooling's business.
// Sure: what the sweep stops, a Git tool or agent-kind program a killed shell left behind (the shell an agent's stopped
// background task ran in), and a shell in this client's shell-tool form whose client process is gone.
function judgeOrphan(processInfo, context) {
  const sweepVerdict = scan.verdict(processInfo, context.byId, context.msysTable, context.scope);
  if (sweepVerdict === 'stop') return { verdict: 'STOP', reason: `${leftoverKind(processInfo, context.scope)} whose starter is gone` };
  const viaGitBash = Boolean(scan.msysEntryOf(processInfo, context.msysTable));
  const leftBehind = viaGitBash && scan.leftByKilledShell(processInfo, context.byId, context.msysTable);
  const knownKind = scan.isLeftoverTool(processInfo) || isAgentKind(processInfo);
  if (leftBehind && knownKind) return { verdict: 'STOP', reason: 'left behind by a killed shell' };
  if (!viaGitBash && isShellToolProcess(processInfo)) return { verdict: 'STOP', reason: 'shell of a session that is gone' };
  const reason = orphanAskReason(processInfo, sweepVerdict, { viaGitBash, leftBehind, knownKind });
  return reason ? { verdict: 'ASK', reason } : null;
}

// Why an orphan that is no sure leftover is still worth asking about, or null.
function orphanAskReason(processInfo, sweepVerdict, { viaGitBash, leftBehind, knownKind }) {
  if (!scan.isReportable(processInfo)) return null;
  if (sweepVerdict === 'report' && scan.isBusy(processInfo)) return `parentless and busy (${scan.coreSharePercent(processInfo)} % of a core)`;
  if (sweepVerdict === 'report') return 'parentless test browser, lighthouse run or wait loop of unknown owner';
  if (leftBehind) return 'left behind by a killed shell, not a known agent tool';
  if (viaGitBash) return knownKind ? 'started to outlive its shell (nohup or &)' : null;
  return isAgentKind(processInfo) ? 'parentless, no proof an agent session started it' : null;
}

// True when the candidate runs below a process of the tree: by its Windows parent (a child that started before its
// parent holds a reused PID), or by its Git Bash parent or session leader (Windows lists a program started by a live Git
// Bash with a parent that has exited). Never a console host, nor a Git Bash job started with nohup.
function runsBelow(candidate, treeIds, context) {
  if (lowerName(candidate) === CONSOLE_HOST_NAME) return false;
  const msysEntry = scan.msysEntryOf(candidate, context.msysTable);
  if (msysEntry && msysEntry.ignoresHangup) return false;
  const msysRelatives = msysEntry ? [msysEntry.parentPid, msysEntry.sessionPid].map(pid => context.msysTable.byPid.get(pid)) : [];
  if (msysRelatives.some(relative => relative && relative.windowsPid !== candidate.i && treeIds.has(relative.windowsPid))) return true;
  const parent = context.byId.get(candidate.pp);
  return Boolean(parent) && treeIds.has(parent.i) && !(parent.t && candidate.t && candidate.t < parent.t);
}

// The processes below root, each after its parent.
function processesBelow(root, context) {
  const treeIds = new Set([root.i]);
  const below = [];
  let grew = true;
  for (let step = 0; grew && step < MAX_TREE_STEPS; step++) {
    const found = context.candidates.filter(candidate => !treeIds.has(candidate.i) && runsBelow(candidate, treeIds, context));
    for (const candidate of found) treeIds.add(candidate.i);
    below.push(...found);
    grew = found.length > 0;
  }
  return below;
}

// One listed line: the root, why, and what stopping it stops (children first, the root last).
function makeItem(verdict, root, reason, context, claimedIds) {
  const below = processesBelow(root, context).filter(processInfo => !claimedIds.has(processInfo.i));
  const members = [...below.reverse(), root];
  for (const member of members) claimedIds.add(member.i);
  return { verdict, root, reason, members };
}

function orphanItems(context, claimedIds) {
  const judged = context.candidates
    .filter(processInfo => scan.isOrphan(processInfo, context.byId, context.msysTable))
    .map(processInfo => ({ processInfo, finding: judgeOrphan(processInfo, context) }))
    .filter(entry => entry.finding);
  // the sure ones first, so a process below a sure leftover is never asked about
  return ['STOP', 'ASK'].flatMap(verdict => judged
    .filter(entry => entry.finding.verdict === verdict && !claimedIds.has(entry.processInfo.i))
    .map(entry => makeItem(verdict, entry.processInfo, entry.finding.reason, context, claimedIds)));
}

// The shell-tool processes of live client processes that are old enough to be judged.
function openSessionRoots(context, minAgeMs) {
  if (clientForms.length === 0 || clientNames.size === 0) return [];
  return context.candidates.filter(processInfo => {
    const parent = context.byId.get(processInfo.pp);
    const underLiveClient = Boolean(parent) && clientNames.has(lowerName(parent)) && !scan.windowsParentGone(processInfo, context.byId);
    return underLiveClient && isShellToolProcess(processInfo) && processInfo.t > 0 && Date.now() - processInfo.t >= minAgeMs;
  });
}

function sleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, milliseconds);
}

// The process list a little later, or null when it cannot be read. Tests give it as a file (or get the first list again).
function readSecondSample(firstProcesses) {
  if (process.env.AGENT_SWEEP_STATE_FILE) {
    const file = process.env.AGENT_SWEEP_SECOND_STATE_FILE;
    return file ? JSON.parse(fs.readFileSync(file, 'utf8')).procs : firstProcesses;
  }
  sleep(SAMPLE_MS);
  const state = scan.readSystemState(LOG_NAME);
  return state && Array.isArray(state.procs) ? state.procs : null;
}

// What the job did between the two samples: CPU time used by its processes, and whether it started a new process.
function sampleActivity(members, firstIds, secondProcesses) {
  if (!secondProcesses) return null;
  const later = new Map(secondProcesses.map(processInfo => [scan.processKey(processInfo), processInfo]));
  const memberIds = new Set(members.map(member => member.i));
  const cpuMs = members.reduce((total, member) => {
    const after = later.get(scan.processKey(member));
    return total + (after ? Math.max(0, (Number(after.k) || 0) - (Number(member.k) || 0)) : 0);
  }, 0);
  const startedProcess = secondProcesses.some(processInfo => memberIds.has(processInfo.pp) && !firstIds.has(processInfo.i));
  return { cpuMs, startedProcess };
}

// PID -> the TCP ports it listens on.
function readListeningPorts() {
  let text = '';
  if (process.env.AGENT_SWEEP_NETSTAT_FILE) text = fs.readFileSync(process.env.AGENT_SWEEP_NETSTAT_FILE, 'utf8');
  else if (process.platform === 'win32') text = spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: scan.QUERY_TIMEOUT_MS }).stdout || '';
  const ports = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(LISTENING_SOCKET);
    if (!match) continue;
    const pid = Number(match[2]);
    if (!ports.has(pid)) ports.set(pid, new Set());
    ports.get(pid).add(Number(match[1]));
  }
  return ports;
}

function ageText(processInfo) {
  return `${((Date.now() - processInfo.t) / HOUR_MS).toFixed(1)} h`;
}

// 'STOP' with its reason when the job is provably idle, else 'ASK' with what it still does.
function judgeOpenSessionJob(root, members, activity, listeningPorts) {
  const ports = [...new Set(members.flatMap(member => [...(listeningPorts.get(member.i) || [])]))].sort((left, right) => left - right);
  const stillDoes = [];
  if (!activity) stillDoes.push('CPU use unknown');
  else if (activity.cpuMs > IDLE_CPU_MS || activity.startedProcess) stillDoes.push(`still working (${activity.cpuMs} ms CPU in ${SAMPLE_MS / 1000} s)`);
  if (ports.length > 0) stillDoes.push(`listens on port ${ports.join(', ')}`);
  if (members.some(member => scan.isWaitLoopShell(member) || FOLLOW_PATTERN.test(String(member.c || '')))) stillDoes.push('wait or monitor loop');
  // idle while it waits in line for a heavy slot, which is still useful
  if (members.some(member => scan.HEAVY_RUN_PATTERN.test(String(member.c || '')))) stillDoes.push('heavy.mjs job (waits for a slot or runs)');
  const what = `background job of an open session, ${ageText(root)} old`;
  if (stillDoes.length > 0) return { verdict: 'ASK', reason: `${what}: ${stillDoes.join(', ')}` };
  return { verdict: 'STOP', reason: `idle ${what}: no CPU in ${SAMPLE_MS / 1000} s, no port` };
}

function openSessionItems(context, processes, minAgeMs, claimedIds) {
  const roots = openSessionRoots(context, minAgeMs).filter(root => !claimedIds.has(root.i));
  if (roots.length === 0) return [];
  const firstIds = new Set(processes.map(processInfo => processInfo.i));
  const secondProcesses = readSecondSample(processes);
  const listeningPorts = readListeningPorts();
  return roots.map(root => {
    const members = [root, ...processesBelow(root, context)];
    const { verdict, reason } = judgeOpenSessionJob(root, members, sampleActivity(members, firstIds, secondProcesses), listeningPorts);
    return makeItem(verdict, root, reason, context, claimedIds);
  });
}

function processLine(verdict, processInfo, reason) {
  const command = scan.redactCommandLine(String(processInfo.c || '')).slice(0, SHOWN_COMMAND_CHARS);
  const cpuSeconds = Math.round((Number(processInfo.k) || 0) / 1000);
  return `${verdict.padEnd(4)}  ${processInfo.i}  ${processInfo.n}  age=${ageText(processInfo)}  cpu=${cpuSeconds} s  ${reason}  | ${command}`;
}

function printItems(items) {
  const byRootId = (left, right) => left.root.i - right.root.i;
  for (const item of items.filter(entry => entry.verdict === 'STOP').sort(byRootId)) {
    console.log(processLine('STOP', item.root, item.reason));
    for (const member of item.members.slice(0, -1)) console.log(processLine('STOP', member, `below ${item.root.i}`));
  }
  for (const item of items.filter(entry => entry.verdict === 'ASK').sort(byRootId)) {
    const belowCount = item.members.length - 1;
    console.log(processLine('ASK', item.root, belowCount > 0 ? `${item.reason} (+${belowCount} below)` : item.reason));
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// Stops the targets in the given order; returns false when one that should have stopped still runs.
function stopProcesses(targets) {
  if (process.env.AGENT_SWEEP_DRY === '1') {
    for (const target of targets) console.log(`would stop ${target.i} ${target.n}`);
    return true;
  }
  const stoppedIds = scan.stopIfUnchanged(targets);
  if (!stoppedIds) {
    console.log('PowerShell could not be run: nothing was stopped');
    return false;
  }
  let allStopped = true;
  for (const target of targets) {
    if (stoppedIds.has(target.i)) {
      console.log(`stopped ${target.i} ${target.n}`);
      lib.log(LOG_NAME, `stopped ${scan.describe(target)}`);
    } else if (!isRunning(target.i)) {
      console.log(`gone ${target.i} ${target.n} (ended by itself)`);
    } else {
      console.log(`not stopped ${target.i} ${target.n} (access denied, or the ID now belongs to another program)`);
      lib.log(LOG_NAME, `not stopped ${scan.describe(target)}`);
      allStopped = false;
    }
  }
  console.log(`stopped ${stoppedIds.size} of ${targets.length}`);
  return allStopped;
}

// The processes to stop for the options, children first; null (after a message) when an approved PID starts no line.
function chosenTargets(items, options) {
  const chosen = options.stop ? items.filter(item => item.verdict === 'STOP') : [];
  for (const id of options.stopIds) {
    const item = items.find(entry => entry.root.i === id);
    if (!item) {
      console.log(`refused: ${id} starts no STOP or ASK line of the current list (nothing was stopped)`);
      return null;
    }
    if (!chosen.includes(item)) chosen.push(item);
  }
  return chosen.flatMap(item => item.members);
}

function main() {
  const options = readArguments(process.argv.slice(2));
  lib.ensureTempDir();
  if (process.env.AGENT_SWEEP_STATE_FILE) console.error('note: a test process list is in use (AGENT_SWEEP_STATE_FILE)');
  const state = scan.readSystemState(LOG_NAME);
  const processes = state && Array.isArray(state.procs) ? state.procs : null;
  if (!processes) {
    console.log('the process list could not be read: nothing was checked or stopped');
    return EXIT_FAILED;
  }
  const context = buildContext(processes);
  const claimedIds = new Set();
  const items = [...orphanItems(context, claimedIds), ...openSessionItems(context, processes, options.minAgeMs, claimedIds)];
  printItems(items);
  const sureCount = items.filter(item => item.verdict === 'STOP').reduce((total, item) => total + item.members.length, 0);
  console.log(`sure: ${sureCount}  unsure: ${items.filter(item => item.verdict === 'ASK').length}`);
  if (!options.stop && options.stopIds.length === 0) {
    console.log('nothing was stopped (list only): --stop stops the STOP lines, --stop-ids <pid,pid> the lines the user approved');
    return EXIT_DONE;
  }
  const targets = chosenTargets(items, options);
  if (!targets) return EXIT_BAD_ARGUMENTS;
  if (targets.length === 0) {
    console.log('nothing to stop');
    return EXIT_DONE;
  }
  return stopProcesses(targets) ? EXIT_DONE : EXIT_FAILED;
}

process.exitCode = main();

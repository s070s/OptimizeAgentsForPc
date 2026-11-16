// Checks opencode/scripts/heavy.mjs and the hardware notice of opencode/hooks/cc/session-start.js. Everything lives in
// <tmp>/opencode/test-<random>: TEMP/TMP (locks, logs, durations) and OPENCODE_GUARDS_CONFIG_DIR (pc-profile.json) point
// there, so the real OpenCode config dir and %TEMP%\opencode are never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEAVY = path.join(REPO_DIR, 'opencode', 'scripts', 'heavy.mjs');
const SESSION_START = path.join(REPO_DIR, 'opencode', 'hooks', 'cc', 'session-start.js');
const RUN_TIMEOUT_MS = 60000;
const NO_SLOT_EXIT_CODE = 75;
const DEAD_PID = 999991;
const USAGE_EXIT_CODE = 2;
const START_FAILED_EXIT_CODE = 127;
const HOUR_MS = 60 * 60 * 1000;
const MAX_DURATION_LINES = 2000;

const OTHER_HEAVY_PID = 999001;

let testDir;
let tempDir;
let configDir;
let emptyProcessList;

before(() => {
  testDir = path.join(os.tmpdir(), 'opencode', `test-${crypto.randomBytes(6).toString('hex')}`);
  tempDir = path.join(testDir, 'tmp');
  configDir = path.join(testDir, 'config');
  fs.mkdirSync(path.join(tempDir, 'opencode'), { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  emptyProcessList = writeProcessList('no-other-jobs', []);
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function writeProfile(fields) {
  fs.writeFileSync(path.join(configDir, 'pc-profile.json'), JSON.stringify(fields));
}

// A fixed process list for heavy.mjs (HEAVY_PROCESS_LIST_FILE), so the heavy jobs this PC runs meanwhile never count.
function writeProcessList(name, processes) {
  const listPath = path.join(testDir, `${name}.processes.json`);
  fs.writeFileSync(listPath, JSON.stringify(processes));
  return listPath;
}

// a 0 GB RAM floor and a CPU limit above 100 % so the load of the other test files never blocks a test
function testEnvironment(extra = {}) {
  return {
    ...process.env,
    TEMP: tempDir,
    TMP: tempDir,
    OPENCODE_GUARDS_CONFIG_DIR: configDir,
    HEAVY_POLL_MS: '500',
    HEAVY_MAX_WAIT_MS: '5000',
    HEAVY_CPU_LIMIT_PERCENT: '101',
    HEAVY_PROCESS_LIST_FILE: emptyProcessList,
    ...extra,
  };
}

function runHeavy(args, extra) {
  return spawnSync(process.execPath, [HEAVY, ...args], { env: testEnvironment(extra), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

function lockDir() {
  return path.join(tempDir, 'opencode', 'heavy');
}

test('heavy: passes the exit code through and prints only the tail', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const result = runHeavy(['--', 'for i in $(seq 1 30); do echo line$i; done; exit 3']);
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /heavy: exit 3 after/);
  assert.match(result.stdout, /line30/);
  assert.doesNotMatch(result.stdout, /line10\b/);
  const logPath = result.stdout.match(/log (.+\.log)/)[1];
  assert.match(fs.readFileSync(logPath, 'utf8'), /line1\b/);
  const durations = fs.readFileSync(path.join(tempDir, 'opencode', 'durations.jsonl'), 'utf8').trim().split('\n');
  assert.equal(JSON.parse(durations.at(-1)).exitCode, 3);
});

test('heavy: runs PowerShell with --pwsh', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const result = runHeavy(['--pwsh', '--', 'Write-Output ok-from-pwsh']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok-from-pwsh/);
});

test('heavy: keeps quoted words as passed', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const result = runHeavy(['--', 'printf', '[%s]\\n', 'a  b', 'c;d', "it's"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\[a {2}b\]\n\[c;d\]\n\[it's\]/);
});

test('heavy: removes stale locks and leaves none behind', async () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), `${DEAD_PID}.lock`), JSON.stringify({ ownerPid: DEAD_PID, takenAt: 1 }));
  // a PID Windows reused for an unrelated program (here cmd.exe) must not hold the slot
  const unrelated = spawn('cmd', ['/c', 'ping -n 6 127.0.0.1 > nul'], { stdio: 'ignore', windowsHide: true });
  const unrelatedDone = new Promise(resolve => unrelated.on('close', resolve));
  try {
    fs.writeFileSync(path.join(lockDir(), `${unrelated.pid}.lock`), JSON.stringify({ ownerPid: unrelated.pid, takenAt: 2 }));
    const result = runHeavy(['--', 'echo ran'], { HEAVY_MAX_WAIT_MS: '3000' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fs.readdirSync(lockDir()), []);
  } finally {
    spawnSync('taskkill', ['/PID', String(unrelated.pid), '/T', '/F'], { stdio: 'ignore' });
    await unrelatedDone;
  }
});

// A node process that only waits, standing in for an unrelated node program that got a dead job's PID.
function startIdleNode(seconds) {
  const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${seconds * 1000})`], { stdio: 'ignore', windowsHide: true });
  const done = new Promise(resolve => child.on('close', resolve));
  return { child, done };
}

test('heavy: a lock whose PID now belongs to another node process does not hold the slot', async () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  fs.mkdirSync(lockDir(), { recursive: true });
  const idle = startIdleNode(30);
  try {
    // the dead owner started long before this node process did
    const lockPath = path.join(lockDir(), `${idle.child.pid}.lock`);
    fs.writeFileSync(lockPath, JSON.stringify({ ownerPid: idle.child.pid, startedAt: Date.now() - HOUR_MS, takenAt: 1, running: true }));
    const result = runHeavy(['--', 'echo ran'], { HEAVY_MAX_WAIT_MS: '3000' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(!fs.existsSync(lockPath), 'the stale lock should be removed');
  } finally {
    idle.child.kill();
    await idle.done;
  }
});

test('heavy: a lock whose owner started up slowly (antivirus) still holds the slot', async () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  fs.mkdirSync(lockDir(), { recursive: true });
  const spawnedAt = Date.now();
  const idle = startIdleNode(30);
  try {
    // the owner wrote a start time 10 s after Windows started its process
    const lockPath = path.join(lockDir(), `${idle.child.pid}.lock`);
    fs.writeFileSync(lockPath, JSON.stringify({ ownerPid: idle.child.pid, startedAt: spawnedAt + 10000, takenAt: 1, running: true }));
    const result = runHeavy(['--', 'echo ran'], { HEAVY_MAX_WAIT_MS: '1000' });
    assert.equal(result.status, NO_SLOT_EXIT_CODE, result.stdout + result.stderr);
    assert.ok(fs.existsSync(lockPath), 'the live lock should stay');
  } finally {
    idle.child.kill();
    await idle.done;
  }
});

test('heavy: a durations lock a killed job left is cleared, and the run is still recorded', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const durationsPath = path.join(tempDir, 'opencode', 'durations.jsonl');
  const durationsLock = `${durationsPath}.lock`;
  fs.writeFileSync(durationsLock, '');
  const longAgo = new Date(Date.now() - HOUR_MS);
  fs.utimesSync(durationsLock, longAgo, longAgo);
  const result = runHeavy(['--', 'echo', 'recorded-run']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(!fs.existsSync(durationsLock), 'the stale durations lock should be removed');
  assert.equal(JSON.parse(fs.readFileSync(durationsPath, 'utf8').trim().split('\n').at(-1)).program, 'echo');
});

test('heavy: a second job waits for the only slot, and gives up with 75 after the wait limit', async () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const first = spawn(process.execPath, [HEAVY, '--', 'sleep 8'], { env: testEnvironment(), stdio: 'ignore' });
  const firstDone = new Promise(resolve => first.on('close', resolve));
  try {
    await new Promise(resolve => setTimeout(resolve, 2500));
    const second = runHeavy(['--', 'echo never'], { HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(second.status, NO_SLOT_EXIT_CODE, second.stdout + second.stderr);
    assert.match(second.stdout, /heavy slot\(s\) in use/);
  } finally {
    assert.equal(await firstDone, 0);
  }
});

// A heavy.mjs of another agent client as the process list shows it (its locks live in its own temp folder): started
// ageMs ago (negative: after the job under test), with a Git Bash child while its job runs, else only its PowerShell
// helper.
function otherClientJob(ageMs, running) {
  const startedAt = Date.now() - ageMs;
  const heavy = { i: OTHER_HEAVY_PID, pp: OTHER_HEAVY_PID - 1, n: 'node.exe', c: '"C:\\Program Files\\nodejs\\node.exe" C:\\other-client\\scripts\\heavy.mjs --cache -- npm test', t: startedAt };
  const child = running
    ? { i: OTHER_HEAVY_PID + 1, pp: OTHER_HEAVY_PID, n: 'bash.exe', c: '', t: startedAt + 1000 }
    : { i: OTHER_HEAVY_PID + 1, pp: OTHER_HEAVY_PID, n: 'pwsh.exe', c: 'pwsh -NoProfile -NonInteractive -Command $heavyHelper = 1; Get-CimInstance Win32_Process', t: startedAt + 1000 };
  return [heavy, child];
}

test('heavy: an older heavy.mjs of another agent client takes a slot, a newer one does not (PC-wide slots)', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const older = writeProcessList('older-other', otherClientJob(HOUR_MS, true));
  const waits = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: older, HEAVY_MAX_WAIT_MS: '1500' });
  assert.equal(waits.status, NO_SLOT_EXIT_CODE, waits.stdout + waits.stderr);
  assert.match(waits.stdout, /all 1 heavy slot\(s\) in use, 1 of them by heavy\.mjs jobs of other agent clients/);
  const newer = writeProcessList('newer-other', otherClientJob(-HOUR_MS, false));
  const runs = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: newer });
  assert.equal(runs.status, 0, runs.stdout + runs.stderr);
  assert.match(runs.stdout, /ran/);
});

test('heavy: its own parent chain and other node scripts never take a slot', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const longAgo = Date.now() - HOUR_MS;
  // this test process starts heavy.mjs: listed as a heavy.mjs job, as when a heavy job runs heavy.mjs again
  const parent = { i: process.pid, pp: process.ppid, n: 'node.exe', c: 'node C:\\x\\scripts\\heavy.mjs -- node --test', t: longAgo };
  const lookAlikes = [
    { i: OTHER_HEAVY_PID, pp: 4, n: 'node.exe', c: 'node --test tests/heavy.test.mjs', t: longAgo },
    { i: OTHER_HEAVY_PID + 1, pp: 4, n: 'node.exe', c: 'node C:\\x\\myheavy.mjs -- x', t: longAgo },
    { i: OTHER_HEAVY_PID + 2, pp: 4, n: 'bash.exe', c: 'bash C:\\x\\heavy.mjs', t: longAgo },
    // heavy.mjs only as an argument of another script
    { i: OTHER_HEAVY_PID + 3, pp: 4, n: 'node.exe', c: '"C:\\Program Files\\nodejs\\node.exe" C:\\x\\scan.mjs C:\\x\\scripts\\heavy.mjs', t: longAgo },
  ];
  const list = writeProcessList('own-chain', [parent, ...lookAlikes]);
  const result = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: list, HEAVY_MAX_WAIT_MS: '1500' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('heavy: a running job of another agent client lifts the CPU check, a waiting one does not', () => {
  writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
  // a 0 % limit: every CPU sample counts as busy
  const busyPc = { HEAVY_CPU_LIMIT_PERCENT: '0', HEAVY_MAX_WAIT_MS: '1500' };
  const waiting = writeProcessList('waiting-other', otherClientJob(HOUR_MS, false));
  const held = runHeavy(['--', 'echo never'], { ...busyPc, HEAVY_PROCESS_LIST_FILE: waiting });
  assert.equal(held.status, NO_SLOT_EXIT_CODE, held.stdout + held.stderr);
  assert.match(held.stdout, /CPU at/);
  const running = writeProcessList('running-other', otherClientJob(HOUR_MS, true));
  const runs = runHeavy(['--', 'echo ran'], { ...busyPc, HEAVY_PROCESS_LIST_FILE: running });
  assert.equal(runs.status, 0, runs.stdout + runs.stderr);
});

test('heavy: an unreadable process list counts only this client\'s jobs and says so', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const broken = path.join(testDir, 'broken.processes.json');
  fs.writeFileSync(broken, '{not json');
  const result = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: broken });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /could not read the process list; counting only this client's heavy jobs/);
});

// Runs heavy.mjs without waiting for it, so the test knows its PID.
function startHeavy(args) {
  const child = spawn(process.execPath, [HEAVY, ...args], { env: testEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const done = new Promise(resolve => child.on('close', code => resolve({ code, output })));
  return { pid: child.pid, done };
}

test('heavy: names each log after its own job, so jobs started together never share one', async () => {
  writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
  const jobs = [startHeavy(['--', 'echo first']), startHeavy(['--', 'echo second'])];
  const logPaths = [];
  for (const job of jobs) {
    const { code, output } = await job.done;
    assert.equal(code, 0, output);
    const logPath = output.match(/log (.+\.log)/)[1];
    assert.match(path.basename(logPath), new RegExp(`-${job.pid}-echo\\.log$`));
    logPaths.push(logPath);
  }
  assert.notEqual(logPaths[0], logPaths[1]);
  assert.match(fs.readFileSync(logPaths[0], 'utf8'), /first/);
  assert.match(fs.readFileSync(logPaths[1], 'utf8'), /second/);
});

// Waits until a heavy job's lock says its job runs.
async function waitForRunningLock(pid) {
  const lockPath = path.join(lockDir(), `${pid}.lock`);
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).running === true) return;
    } catch {
      // not written yet
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`the job of heavy.mjs ${pid} never started`);
}

test('heavy: the CPU check holds a job back only while no other heavy job runs', async () => {
  writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
  // a 0 % limit: every CPU sample counts as busy
  const busyPc = { HEAVY_CPU_LIMIT_PERCENT: '0', HEAVY_MAX_WAIT_MS: '1500' };
  const alone = runHeavy(['--', 'echo never'], busyPc);
  assert.equal(alone.status, NO_SLOT_EXIT_CODE, alone.stdout + alone.stderr);
  assert.match(alone.stdout, /CPU at/);
  const first = startHeavy(['--', 'sleep 6']);
  try {
    await waitForRunningLock(first.pid);
    const second = runHeavy(['--', 'echo second-ran'], busyPc);
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /second-ran/);
  } finally {
    const { code, output } = await first.done;
    assert.equal(code, 0, output);
  }
});

test('heavy: an unknown option or a missing -- is a usage error, not part of the command', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  for (const args of [['--pwsh', 'Write-Output', 'x'], ['--bogus', '--', 'echo hi'], ['--'], []]) {
    const result = runHeavy(args);
    assert.equal(result.status, USAGE_EXIT_CODE, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /usage: node heavy\.mjs/);
  }
});

test('heavy: a shell that cannot start gives exit 127 and says why', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const emptyBin = path.join(testDir, 'empty-bin');
  fs.mkdirSync(emptyBin, { recursive: true });
  // Windows names it Path; drop every spelling so pwsh cannot be found
  const env = Object.fromEntries(Object.entries(testEnvironment()).filter(([name]) => name.toUpperCase() !== 'PATH'));
  env.Path = emptyBin;
  const result = spawnSync(process.execPath, [HEAVY, '--pwsh', '--', 'Write-Output never'], { env, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  assert.equal(result.status, START_FAILED_EXIT_CODE, result.stdout + result.stderr);
  assert.match(result.stdout, /could not start pwsh/);
});

test('heavy: durations.jsonl keeps the last lines and no command line', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const durationsPath = path.join(tempDir, 'opencode', 'durations.jsonl');
  // lines as an older heavy.mjs wrote them, with the whole command line
  const olderLine = JSON.stringify({ at: '2026-01-01T00:00:00.000Z', command: 'deploy --token=older-secret-value', seconds: 1, exitCode: 0 });
  fs.writeFileSync(durationsPath, `${olderLine}\n`.repeat(MAX_DURATION_LINES + 5));
  const result = runHeavy(['--', 'echo', 'newer-secret-value']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const text = fs.readFileSync(durationsPath, 'utf8');
  assert.doesNotMatch(text, /secret-value/);
  const lines = text.trim().split('\n');
  assert.equal(lines.length, MAX_DURATION_LINES);
  assert.equal(JSON.parse(lines[0]).program, 'deploy');
  const newest = JSON.parse(lines.at(-1));
  assert.equal(newest.program, 'echo');
  assert.match(newest.commandHash, /^[0-9a-f]{12}$/);
  assert.equal(newest.exitCode, 0);
});

test('heavy: leaves alone a lock another job is still writing (its temporary name)', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  fs.mkdirSync(lockDir(), { recursive: true });
  // an empty file: the moment between creating the file and writing it
  const halfWritten = path.join(lockDir(), `${DEAD_PID}.lock.tmp`);
  fs.writeFileSync(halfWritten, '');
  try {
    const result = runHeavy(['--', 'echo ran']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(fs.existsSync(halfWritten), 'a lock being written must not be removed');
    assert.deepEqual(fs.readdirSync(lockDir()), [path.basename(halfWritten)]);
  } finally {
    fs.rmSync(halfWritten, { force: true });
  }
});

// --cache: a scratch git checkout per test; each job appends to a count file outside the checkout, so a test sees
// how often the command really ran without making the tree dirty.
function git(cwd, ...args) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
}

function makeCheckout(name) {
  const checkout = path.join(testDir, name);
  fs.mkdirSync(path.join(checkout, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(checkout, 'sub', 'b.txt'), 'two\n');
  git(checkout, 'init', '-q');
  git(checkout, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '.');
  git(checkout, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'one');
  return { checkout, countFile: path.join(testDir, `${name}.count`) };
}

function runHeavyIn(cwd, args, extra) {
  return spawnSync(process.execPath, [HEAVY, ...args], { cwd, env: testEnvironment(extra), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

function runCount(countFile) {
  return fs.existsSync(countFile) ? fs.readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length : 0;
}

function countingCommand(countFile, exitCode = 0) {
  return `echo ran >> '${countFile.split(path.sep).join('/')}'; echo suite-tail-line; exit ${exitCode}`;
}

test('heavy --cache: a pass on a clean tree is reused, with its tail, without running again', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const { checkout, countFile } = makeCheckout('cache-hit');
  const first = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const second = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(runCount(countFile), 1, 'the second run must come from the cache');
  assert.match(second.stdout, /cached: this command passed on the same clean tree/);
  assert.match(second.stdout, /suite-tail-line/);
  // without --cache the command always runs
  const plain = runHeavyIn(checkout, ['--', countingCommand(countFile)]);
  assert.equal(plain.status, 0);
  assert.equal(runCount(countFile), 2);
});

test('heavy --cache: a new commit, another cwd or another command runs again', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const { checkout, countFile } = makeCheckout('cache-miss');
  runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  runHeavyIn(path.join(checkout, 'sub'), ['--cache', '--', countingCommand(countFile)]);
  runHeavyIn(checkout, ['--cache', '--', `${countingCommand(countFile)} # other`]);
  assert.equal(runCount(countFile), 3);
  fs.writeFileSync(path.join(checkout, 'a.txt'), 'changed\n');
  git(checkout, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-am', 'two');
  const afterCommit = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  assert.equal(afterCommit.status, 0);
  assert.equal(runCount(countFile), 4, 'a changed tree is new code: it must run');
});

test('heavy --cache: uncommitted or untracked files, a failure, an expired entry or HEAVY_NO_CACHE=1 never reuse a result', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const { checkout, countFile } = makeCheckout('cache-off');
  fs.writeFileSync(path.join(checkout, 'new.txt'), 'untracked\n');
  const dirty = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  assert.match(dirty.stdout, /cache off for this run \(uncommitted or untracked files\)/);
  runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  assert.equal(runCount(countFile), 2);
  fs.rmSync(path.join(checkout, 'new.txt'));

  const failing = countingCommand(countFile, 4);
  assert.equal(runHeavyIn(checkout, ['--cache', '--', failing]).status, 4);
  assert.equal(runHeavyIn(checkout, ['--cache', '--', failing]).status, 4);
  assert.equal(runCount(countFile), 4, 'a failure is never stored');

  runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)], { HEAVY_NO_CACHE: '1' });
  runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)], { HEAVY_CACHE_MAX_AGE_MS: '0' });
  assert.equal(runCount(countFile), 7);
});

test('heavy --cache: an untracked file is seen even when the repo hides untracked files from git status', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const { checkout, countFile } = makeCheckout('cache-hidden-untracked');
  git(checkout, 'config', 'status.showUntrackedFiles', 'no');
  fs.writeFileSync(path.join(checkout, 'new.txt'), 'untracked\n');
  const run = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
  assert.match(run.stdout, /cache off for this run \(uncommitted or untracked files\)/);
});

test('heavy --cache: a job that changes a tracked file is not cached, and outside git the cache is off', () => {
  writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
  const { checkout, countFile } = makeCheckout('cache-edit');
  const editing = `${countingCommand(countFile).replace(/; exit 0$/, '')}; echo edited >> a.txt; exit 0`;
  const first = runHeavyIn(checkout, ['--cache', '--', editing]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /pass not cached/);
  const outside = path.join(testDir, 'not-a-checkout');
  fs.mkdirSync(outside, { recursive: true });
  const noGit = runHeavyIn(outside, ['--cache', '--', 'echo ok'], { GIT_CEILING_DIRECTORIES: testDir });
  assert.equal(noGit.status, 0);
  assert.match(noGit.stdout, /cache off for this run \(not inside a git checkout\)/);
});

function runSessionStart() {
  const input = JSON.stringify({ source: 'startup', cwd: testDir });
  return spawnSync(process.execPath, [SESSION_START], { input, env: testEnvironment(), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

test('session-start: says when the hardware differs from pc-profile.json', () => {
  writeProfile({ threads: os.cpus().length + 4, ramGb: 1 });
  assert.match(runSessionStart().stdout, /hardware changed since bootstrap/);
});

test('session-start: silent when the hardware matches', () => {
  writeProfile({ threads: os.cpus().length, ramGb: Math.round(os.totalmem() / 1024 ** 3) });
  assert.doesNotMatch(runSessionStart().stdout, /hardware changed|pc-profile/);
});

test('session-start: says when pc-profile.json is missing', () => {
  fs.rmSync(path.join(configDir, 'pc-profile.json'), { force: true });
  assert.match(runSessionStart().stdout, /no pc-profile\.json/);
});

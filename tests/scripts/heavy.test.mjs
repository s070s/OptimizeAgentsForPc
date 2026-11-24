// Checks scripts/heavy.mjs. Everything lives in a scratch
// folder: TEMP/TMP (locks, logs, durations) and the client's config-dir variable (pc-profile.json) point there, so
// no real config dir or temp folder is touched. It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient, fullRunTest } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const HEAVY = path.join(target.treeDir, 'scripts', 'heavy.mjs');
  // every test runs against the full-run render; the others run only the tests of what differs between clients
  const fullTest = fullRunTest(target);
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
    testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
    tempDir = path.join(testDir, 'tmp');
    configDir = path.join(testDir, 'config');
    fs.mkdirSync(path.join(tempDir, target.tempName), { recursive: true });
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

  // a 0 GB RAM floor and a CPU limit above 100 % so the load of the other test files never blocks a test; without the
  // HEAVY_PARENT_PID of the heavy.mjs this suite may run in, so the jobs under test queue like jobs of their own
  function testEnvironment(extra = {}) {
    const inherited = { ...process.env };
    delete inherited.HEAVY_PARENT_PID;
    return {
      ...inherited,
      TEMP: tempDir,
      TMP: tempDir,
      [target.configDirEnv]: configDir,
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
    return path.join(tempDir, target.tempName, 'heavy');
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
    const durations = fs.readFileSync(path.join(tempDir, target.tempName, 'durations.jsonl'), 'utf8').trim().split('\n');
    assert.equal(JSON.parse(durations.at(-1)).exitCode, 3);
  });

  fullTest('heavy: runs PowerShell with --pwsh', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const result = runHeavy(['--pwsh', '--', 'Write-Output ok-from-pwsh']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /ok-from-pwsh/);
  });

  // R1-02: PowerShell reads a quoted first word as a string, so the words after it need the call operator
  fullTest('heavy: --pwsh runs a first word that needs quoting (a backslash path) with more words after it', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const whereExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe');
    const result = runHeavy(['--pwsh', '--', whereExe, 'where']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /where\.exe/i);
  });

  // R1-03: a progress meter redraws one line with \r; its tail line must not hold every redraw
  fullTest('heavy: a carriage-return progress line and a very long line stay short in the tail, the log keeps all', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const result = runHeavy(['--', 'for i in $(seq 1 2000); do printf "%05d x\\r" $i >&2; done; head -c 5000 /dev/zero | tr "\\0" "y"; echo; echo ok']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.length < 2000, `stdout has ${result.stdout.length} characters`);
    assert.match(result.stdout, /ok/);
    const logPath = result.stdout.match(/log (.+\.log)/)[1];
    assert.ok(fs.readFileSync(logPath, 'utf8').length > 10000, 'the log keeps the full output');
  });

  // R1-10: a pass prints the last 10 lines (the runner's summary), a failure the last 20
  fullTest('heavy: a pass prints the last 10 tail lines, a failure the last 20', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const passed = runHeavy(['--', 'for i in $(seq 1 30); do echo line$i; done']);
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.match(passed.stdout, /line21\b/);
    assert.doesNotMatch(passed.stdout, /line20\b/);
    const failed = runHeavy(['--', 'for i in $(seq 1 30); do echo line$i; done; exit 1']);
    assert.match(failed.stdout, /line11\b/);
    assert.doesNotMatch(failed.stdout, /line10\b/);
  });

  fullTest('heavy: keeps quoted words as passed', () => {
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

  fullTest('heavy: a lock whose PID now belongs to another node process does not hold the slot', async () => {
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

  fullTest('heavy: a lock whose owner started up slowly (antivirus) still holds the slot', async () => {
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

  fullTest('heavy: a durations lock a killed job left is cleared, and the run is still recorded', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const durationsPath = path.join(tempDir, target.tempName, 'durations.jsonl');
    const durationsLock = `${durationsPath}.lock`;
    fs.writeFileSync(durationsLock, '');
    const longAgo = new Date(Date.now() - HOUR_MS);
    fs.utimesSync(durationsLock, longAgo, longAgo);
    const result = runHeavy(['--', 'echo', 'recorded-run']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(!fs.existsSync(durationsLock), 'the stale durations lock should be removed');
    assert.equal(JSON.parse(fs.readFileSync(durationsPath, 'utf8').trim().split('\n').at(-1)).program, 'echo');
  });

  // A job command that holds its slot until the test creates releasePath (never a fixed sleep: on a slow PC the second
  // heavy.mjs could start after a fixed window ended). Its own 2-minute deadline leaves no job behind a failed test.
  function holdUntilReleased(releasePath) {
    const posixPath = releasePath.replaceAll('\\', '/');
    return `n=0; while [ ! -f "${posixPath}" ] && [ $n -lt 600 ]; do sleep 0.2; n=$((n+1)); done`;
  }

  fullTest('heavy: a second job waits for the only slot, and gives up with 75 after the wait limit', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const releasePath = path.join(tempDir, 'release-second-waits');
    const first = spawn(process.execPath, [HEAVY, '--', holdUntilReleased(releasePath)], { env: testEnvironment(), stdio: 'ignore' });
    const firstDone = new Promise(resolve => first.on('close', resolve));
    try {
      await waitForRunningLock(first.pid);
      const second = runHeavy(['--', 'echo never'], { HEAVY_MAX_WAIT_MS: '1500' });
      assert.equal(second.status, NO_SLOT_EXIT_CODE, second.stdout + second.stderr);
      assert.match(second.stdout, /heavy slot\(s\) in use/);
    } finally {
      fs.writeFileSync(releasePath, '');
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

  fullTest('heavy: an older heavy.mjs of another agent client takes a slot, a newer one does not (PC-wide slots)', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const older = writeProcessList('older-other', otherClientJob(HOUR_MS, true));
    const waits = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: older, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(waits.status, NO_SLOT_EXIT_CODE, waits.stdout + waits.stderr);
    assert.match(waits.stdout, /all 1 heavy slot\(s\) in use, 1 of them by heavy\.mjs jobs seen only in the process list/);
    const newer = writeProcessList('newer-other', otherClientJob(-HOUR_MS, false));
    const runs = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: newer });
    assert.equal(runs.status, 0, runs.stdout + runs.stderr);
    assert.match(runs.stdout, /ran/);
    // a node option's value (here a --require preload) is not taken for the script
    const [preloaded, preloadedChild] = otherClientJob(HOUR_MS, true);
    preloaded.c = 'node --require C:\\other-client\\hook.cjs -r C:\\x.cjs C:\\other-client\\scripts\\heavy.mjs -- npm test';
    const withPreload = writeProcessList('preloaded-other', [preloaded, preloadedChild]);
    const waitsToo = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: withPreload, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(waitsToo.status, NO_SLOT_EXIT_CODE, waitsToo.stdout + waitsToo.stderr);
  });

  fullTest('heavy --gate: a gate goes ahead of older waiting jobs, never ahead of a running one, and waits longer', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    // an older job of another client that is still waiting: a plain job queues behind it and names its place
    const olderWaiting = writeProcessList('gate-older-waiting', otherClientJob(HOUR_MS, false));
    const plain = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: olderWaiting, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(plain.status, NO_SLOT_EXIT_CODE, plain.stdout + plain.stderr);
    assert.match(plain.stdout, /all 1 heavy slot\(s\) in use, 1 of them by heavy\.mjs jobs seen only in the process list; place 2 in line\)/);
    const gate = runHeavy(['--gate', '--', 'echo gate-ran'], { HEAVY_PROCESS_LIST_FILE: olderWaiting, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
    assert.match(gate.stdout, /gate-ran/);
    // an older waiting gate of another client (seen by its --gate in the process list) stays ahead of a newer gate
    const [otherGate, otherGateChild] = otherClientJob(HOUR_MS, false);
    otherGate.c = 'node C:\\other-client\\scripts\\heavy.mjs --gate --cache -- npm test';
    const olderGate = writeProcessList('gate-older-gate', [otherGate, otherGateChild]);
    const newerGate = runHeavy(['--gate', '--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: olderGate, HEAVY_MAX_WAIT_MS: '500', HEAVY_GATE_MAX_WAIT_MS: '1500' });
    assert.equal(newerGate.status, NO_SLOT_EXIT_CODE, newerGate.stdout + newerGate.stderr);
    assert.match(newerGate.stdout, /place 2 in line, 1 waiting gate\(s\) ahead\)/);
    assert.match(newerGate.stdout, /not started after 2 s/, 'a gate waits HEAVY_GATE_MAX_WAIT_MS, not HEAVY_MAX_WAIT_MS');
    // a running job keeps its slot; a --gate after the -- is the command's, not heavy.mjs's
    const running = writeProcessList('gate-running', otherClientJob(HOUR_MS, true));
    const blocked = runHeavy(['--gate', '--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: running, HEAVY_GATE_MAX_WAIT_MS: '1500' });
    assert.equal(blocked.status, NO_SLOT_EXIT_CODE, blocked.stdout + blocked.stderr);
    const [commandGate, commandGateChild] = otherClientJob(HOUR_MS, false);
    commandGate.c = 'node C:\\other-client\\scripts\\heavy.mjs -- npm test --gate';
    const notAGate = runHeavy(['--gate', '--', 'echo command-gate-ran'], { HEAVY_PROCESS_LIST_FILE: writeProcessList('gate-in-command', [commandGate, commandGateChild]) });
    assert.equal(notAGate.status, 0, notAGate.stdout + notAGate.stderr);
  });

  // A heavy.mjs P that runs its job (a Git Bash child), and the test process as a process of that job: a heavy.mjs the
  // test starts then runs inside P's job, like a suite that runs heavy.mjs again.
  function runningOuterJob(startedAt, chained = true) {
    const outer = { i: OTHER_HEAVY_PID + 10, pp: 4, n: 'node.exe', c: 'node C:\\x\\scripts\\heavy.mjs -- node --test', t: startedAt };
    const shell = { i: OTHER_HEAVY_PID + 11, pp: outer.i, n: 'bash.exe', c: '', t: startedAt + 1000 };
    const testProcess = { i: process.pid, pp: chained ? shell.i : 4, n: 'node.exe', c: 'node --test', t: startedAt + 2000 };
    return [outer, shell, testProcess];
  }

  fullTest('heavy: a heavy.mjs inside a running heavy job runs in its slot, even with an older job waiting, and counts once', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const twoHoursAgo = Date.now() - 2 * HOUR_MS;
    // W started after P but before the nested job, and waits for P
    const waiting = otherClientJob(HOUR_MS, false);
    const nested = writeProcessList('nested', [...runningOuterJob(twoHoursAgo), ...waiting]);
    const inside = runHeavy(['--', 'echo nested-ran'], { HEAVY_PROCESS_LIST_FILE: nested, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(inside.status, 0, inside.stdout + inside.stderr);
    assert.match(inside.stdout, /nested-ran/);
    // the chain broken (P's shell not followed): HEAVY_PARENT_PID still names P
    const broken = writeProcessList('nested-broken', [...runningOuterJob(twoHoursAgo, false), ...waiting]);
    const parentPid = String(OTHER_HEAVY_PID + 10);
    const named = runHeavy(['--', 'echo named-ran'], { HEAVY_PROCESS_LIST_FILE: broken, HEAVY_PARENT_PID: parentPid, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(named.status, 0, named.stdout + named.stderr);
    // an outsider with 2 slots counts P once, not P and the heavy.mjs inside its job
    writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
    const [outer, shell] = runningOuterJob(twoHoursAgo);
    const inner = { i: OTHER_HEAVY_PID + 12, pp: shell.i, n: 'node.exe', c: 'node C:\\x\\scripts\\heavy.mjs -- npm test', t: twoHoursAgo + 3000 };
    const outsider = writeProcessList('outsider', [outer, shell, inner]);
    const runs = runHeavy(['--', 'echo outsider-ran'], { HEAVY_PROCESS_LIST_FILE: outsider, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(runs.status, 0, runs.stdout + runs.stderr);
  });

  fullTest('heavy: a heavy.mjs ancestor that runs no job (a node shim) gives no slot', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const shim = { i: process.pid, pp: process.ppid, n: 'node.exe', c: 'node C:\\shim\\scripts\\heavy.mjs -- echo never', t: Date.now() - HOUR_MS };
    const list = writeProcessList('shim', [shim, ...otherClientJob(2 * HOUR_MS, false)]);
    const result = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: list, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(result.status, NO_SLOT_EXIT_CODE, result.stdout + result.stderr);
  });

  fullTest('heavy: a job started through a node shim takes the shim\'s place in line, the one the others see', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    // X started after the shim but before the real heavy.mjs: X waits for the shim, so the real one must not wait for X
    const shim = { i: process.pid, pp: process.ppid, n: 'node.exe', c: 'node C:\\shim\\scripts\\heavy.mjs -- echo ran', t: Date.now() - 2 * HOUR_MS };
    const list = writeProcessList('shim-rank', [shim, ...otherClientJob(HOUR_MS, false)]);
    const result = runHeavy(['--', 'echo shim-ran'], { HEAVY_PROCESS_LIST_FILE: list, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /shim-ran/);
  });

  fullTest('heavy: a shim whose real heavy.mjs runs a job counts as running, so it lifts the CPU check', () => {
    writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
    const startedAt = Date.now() - HOUR_MS;
    const shim = { i: OTHER_HEAVY_PID + 30, pp: 4, n: 'node.exe', c: 'node C:\\shim\\scripts\\heavy.mjs -- npm test', t: startedAt };
    const real = { i: OTHER_HEAVY_PID + 31, pp: shim.i, n: 'node.exe', c: 'node C:\\other-client\\scripts\\heavy.mjs -- npm test', t: startedAt + 500 };
    const shell = { i: OTHER_HEAVY_PID + 32, pp: real.i, n: 'bash.exe', c: '', t: startedAt + 1000 };
    const list = writeProcessList('shim-running', [shim, real, shell]);
    // a 0 % limit: every CPU sample counts as busy
    const result = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: list, HEAVY_CPU_LIMIT_PERCENT: '0', HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });

  fullTest('heavy: a lock owner the process list shows is judged from the list, with no lookup of its own', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    fs.mkdirSync(lockDir(), { recursive: true });
    // no such process exists: only the list can keep its lock alive
    const listedPid = OTHER_HEAVY_PID + 20;
    const startedAt = Date.now() - HOUR_MS;
    const lockPath = path.join(lockDir(), `${listedPid}.lock`);
    fs.writeFileSync(lockPath, JSON.stringify({ ownerPid: listedPid, startedAt, takenAt: 1, running: true }));
    try {
      const listed = writeProcessList('listed-owner', [{ i: listedPid, pp: 4, n: 'node.exe', c: 'node C:\\x\\scripts\\heavy.mjs -- x', t: startedAt }]);
      const result = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: listed, HEAVY_MAX_WAIT_MS: '1000' });
      assert.equal(result.status, NO_SLOT_EXIT_CODE, result.stdout + result.stderr);
      assert.ok(fs.existsSync(lockPath), 'the listed owner\'s lock should stay');
    } finally {
      fs.rmSync(lockPath, { force: true });
    }
  });

  fullTest('heavy: an unreadable lock stays while the node process its name gives lives, however old, and goes once it has ended', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    fs.mkdirSync(lockDir(), { recursive: true });
    const idle = startIdleNode(30);
    const ownerAlive = path.join(lockDir(), `${idle.child.pid}.lock`);
    const ownerGone = path.join(lockDir(), `${DEAD_PID}.lock`);
    const longAgo = new Date(Date.now() - HOUR_MS);
    for (const lockPath of [ownerAlive, ownerGone]) {
      fs.writeFileSync(lockPath, '{half');
      fs.utimesSync(lockPath, longAgo, longAgo);
    }
    try {
      const result = runHeavy(['--', 'echo ran']);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.ok(fs.existsSync(ownerAlive), 'a lock of a live job, unreadable for a moment, should stay');
      assert.ok(!fs.existsSync(ownerGone), 'an unreadable lock of an ended job should be removed');
    } finally {
      idle.child.kill();
      await idle.done;
      fs.rmSync(ownerAlive, { force: true });
    }
  });

  // Waits until the check returns true, polling every 100 ms; false after timeoutMs.
  async function eventually(check, timeoutMs) {
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
      if (check()) return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return check();
  }

  fullTest('heavy: a waiting job puts back its own lock when another job removed it', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const busy = writeProcessList('busy-for-own-lock', otherClientJob(HOUR_MS, true));
    const environment = testEnvironment({ HEAVY_PROCESS_LIST_FILE: busy, HEAVY_POLL_MS: '300', HEAVY_MAX_WAIT_MS: '20000' });
    const waiting = spawn(process.execPath, [HEAVY, '--', 'echo never'], { env: environment, stdio: 'ignore' });
    const done = new Promise(resolve => waiting.on('close', resolve));
    try {
      const ownLockPath = path.join(lockDir(), `${waiting.pid}.lock`);
      // 15 s each: a cold node start on a slow, loaded PC can take several seconds; the 20 s wait leaves room for both
      assert.ok(await eventually(() => fs.existsSync(ownLockPath), 15000), 'the waiting job should write its lock');
      fs.rmSync(ownLockPath, { force: true });
      assert.ok(await eventually(() => fs.existsSync(ownLockPath), 15000), 'the waiting job should put its lock back');
      assert.equal(JSON.parse(fs.readFileSync(ownLockPath, 'utf8')).ownerPid, waiting.pid);
    } finally {
      assert.equal(await done, NO_SLOT_EXIT_CODE);
    }
  });

  fullTest('heavy: its own parent chain and other node scripts never take a slot', () => {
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

  fullTest('heavy: a running job of another agent client lifts the CPU check, a waiting one does not', () => {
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

  fullTest('heavy: an unreadable process list counts only this client\'s jobs and says so', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const broken = path.join(testDir, 'broken.processes.json');
    fs.writeFileSync(broken, '{not json');
    const result = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: broken });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /could not read the process list; counting only this client's heavy jobs/);
    // a list that hides node command lines (as a sandbox may) cannot show other clients' jobs either
    const hidden = writeProcessList('hidden-command-lines', [{ i: OTHER_HEAVY_PID, pp: 4, n: 'node.exe', c: null, t: Date.now() - HOUR_MS }]);
    const blind = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: hidden });
    assert.equal(blind.status, 0, blind.stdout + blind.stderr);
    assert.match(blind.stdout, /could not read the process list \(node command lines hidden\); counting only this client's heavy jobs/);
    // one elevated node process hiding its own command line is no sandbox
    const visible = { i: OTHER_HEAVY_PID + 1, pp: 4, n: 'node.exe', c: 'node server.js', t: Date.now() - HOUR_MS };
    const oneHidden = writeProcessList('one-hidden-command-line', [{ i: OTHER_HEAVY_PID, pp: 4, n: 'node.exe', c: null, t: Date.now() - HOUR_MS }, visible]);
    const seeing = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: oneHidden });
    assert.equal(seeing.status, 0, seeing.stdout + seeing.stderr);
    assert.doesNotMatch(seeing.stdout, /could not read/);
  });

  // Runs heavy.mjs without waiting for it, so the test knows its PID.
  function startHeavy(args, extra, cwd) {
    const child = spawn(process.execPath, [HEAVY, ...args], { cwd, env: testEnvironment(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const done = new Promise(resolve => child.on('close', code => resolve({ code, output })));
    return { pid: child.pid, done };
  }

  fullTest('heavy: names each log after its own job, so jobs started together never share one', async () => {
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

  fullTest('heavy: the CPU check holds a job back only while no other heavy job runs', async () => {
    writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
    // a 0 % limit: every CPU sample counts as busy
    const busyPc = { HEAVY_CPU_LIMIT_PERCENT: '0', HEAVY_MAX_WAIT_MS: '1500' };
    const alone = runHeavy(['--', 'echo never'], busyPc);
    assert.equal(alone.status, NO_SLOT_EXIT_CODE, alone.stdout + alone.stderr);
    assert.match(alone.stdout, /CPU at/);
    const releasePath = path.join(tempDir, 'release-cpu-check');
    const first = startHeavy(['--', holdUntilReleased(releasePath)]);
    try {
      await waitForRunningLock(first.pid);
      const second = runHeavy(['--', 'echo second-ran'], busyPc);
      assert.equal(second.status, 0, second.stdout + second.stderr);
      assert.match(second.stdout, /second-ran/);
    } finally {
      fs.writeFileSync(releasePath, '');
      const { code, output } = await first.done;
      assert.equal(code, 0, output);
    }
  });

  fullTest('heavy: an unknown option or a missing -- is a usage error, not part of the command', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    for (const args of [['--pwsh', 'Write-Output', 'x'], ['--bogus', '--', 'echo hi'], ['--'], []]) {
      const result = runHeavy(args);
      assert.equal(result.status, USAGE_EXIT_CODE, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /usage: node heavy\.mjs/);
    }
  });

  fullTest('heavy: a shell that cannot start gives exit 127 and says why', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const emptyBin = path.join(testDir, 'empty-bin');
    fs.mkdirSync(emptyBin, { recursive: true });
    // Windows names it Path; drop every spelling so pwsh cannot be found
    const env = Object.fromEntries(Object.entries(testEnvironment()).filter(([name]) => name.toUpperCase() !== 'PATH'));
    env.Path = emptyBin;
    const result = spawnSync(process.execPath, [HEAVY, '--pwsh', '--', 'Write-Output never'], { env, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, START_FAILED_EXIT_CODE, result.stdout + result.stderr);
    assert.match(result.stdout, /could not start pwsh/);
    // R1-08: a missing pwsh is found before the wait for a slot, not after it
    const busy = writeProcessList('no-pwsh-busy', otherClientJob(HOUR_MS, true));
    const started = Date.now();
    const waiting = spawnSync(process.execPath, [HEAVY, '--pwsh', '--', 'Write-Output never'], { env: { ...env, HEAVY_PROCESS_LIST_FILE: busy, HEAVY_MAX_WAIT_MS: '20000' }, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(waiting.status, START_FAILED_EXIT_CODE, waiting.stdout + waiting.stderr);
    assert.match(waiting.stdout, /could not start pwsh: not found on PATH/);
    assert.ok(Date.now() - started < 15000, 'it did not wait for the busy slot');
  });

  fullTest('heavy: durations.jsonl keeps the last lines and no command line', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const durationsPath = path.join(tempDir, target.tempName, 'durations.jsonl');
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

  fullTest('heavy: leaves alone a lock another job is still writing (its temporary name)', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    fs.mkdirSync(lockDir(), { recursive: true });
    // an empty file: the moment between creating the file and writing it; its writer (this test process) is alive
    const halfWritten = path.join(lockDir(), `${process.pid}.lock.tmp`);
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

  fullTest('heavy: removes a temporary lock file whose writer is gone', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    fs.mkdirSync(lockDir(), { recursive: true });
    const leftover = path.join(lockDir(), `${DEAD_PID}.lock.tmp`);
    fs.writeFileSync(leftover, '');
    const result = runHeavy(['--', 'echo ran']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(!fs.existsSync(leftover), 'a leftover temporary lock should be pruned');
  });

  fullTest('heavy: a background process that keeps the output pipes open does not hold the slot after the job ended', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const pidFile = path.join(testDir, 'sleeper.pid');
    fs.rmSync(pidFile, { force: true });
    const sleeperCode = `require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 25000)`;
    const posixPidFile = pidFile.split(path.sep).join('/');
    const command = `'${process.execPath.split(path.sep).join('/')}' -e "${sleeperCode}" '${posixPidFile}' & sleep 1; echo job-done`;
    const startedAt = Date.now();
    const job = startHeavy(['--', command]);
    try {
      const { code, output } = await job.done;
      assert.equal(code, 0, output);
      assert.match(output, /job-done/);
      assert.ok(Date.now() - startedAt < 15000, `heavy.mjs waited for the background process (${Date.now() - startedAt} ms)`);
      assert.ok(!fs.existsSync(path.join(lockDir(), `${job.pid}.lock`)), 'the slot lock should be released');
    } finally {
      if (fs.existsSync(pidFile)) spawnSync('taskkill', ['/PID', fs.readFileSync(pidFile, 'utf8').trim(), '/T', '/F'], { stdio: 'ignore' });
    }
  });

  test('heavy: an internal error exits 70, not the 1 of a failing job', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const brokenTemp = path.join(testDir, 'broken-temp');
    fs.mkdirSync(brokenTemp, { recursive: true });
    // a file where the temp folder of the client should be, so the lock folder cannot be created
    fs.writeFileSync(path.join(brokenTemp, target.tempName), '');
    const result = runHeavy(['--', 'echo never'], { TEMP: brokenTemp, TMP: brokenTemp });
    assert.equal(result.status, 70, result.stdout + result.stderr);
    assert.match(result.stderr, /heavy: internal error/);
  });

  fullTest('heavy: leading NAME=value words and env are not the program name', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const result = runHeavy(['--', 'API_TOKEN=s3cret env OTHER=1 echo hi']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const logPath = result.stdout.match(/log (.+\.log)/)[1];
    assert.match(path.basename(logPath), /-echo\.log$/);
    assert.doesNotMatch(path.basename(logPath), /s3cret/);
    const durations = fs.readFileSync(path.join(tempDir, target.tempName, 'durations.jsonl'), 'utf8').trim().split('\n');
    assert.equal(JSON.parse(durations.at(-1)).program, 'echo');
  });

  fullTest('heavy: quoted and $env: assignments are not the program name', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const cases = [
      { args: ['--pwsh', '--', "$env:TOKEN='abc'; echo hi"], word: 'abc' },
      { args: ['--pwsh', '--', '$env:TOKEN=abc; echo hi'], word: 'abc' },
      { args: ['--', 'TOKEN="a b" echo hi'], word: 'a' },
    ];
    for (const { args, word } of cases) {
      const result = runHeavy(args);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const logPath = result.stdout.match(/log (.+\.log)/)[1];
      assert.match(path.basename(logPath), /-echo\.log$/, args.join(' '));
      assert.ok(!path.basename(logPath).includes(word), args.join(' '));
      const durations = fs.readFileSync(path.join(tempDir, target.tempName, 'durations.jsonl'), 'utf8').trim().split('\n');
      assert.equal(JSON.parse(durations.at(-1)).program, 'echo');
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

  fullTest('heavy --cache: a pass on a clean tree is reused, with its tail, without running again', () => {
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

  fullTest('heavy --cache: a new commit, another cwd or another command runs again', () => {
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

  fullTest('heavy --cache: uncommitted or untracked files, a failure, an expired entry or HEAVY_NO_CACHE=1 never reuse a result', () => {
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

  fullTest('heavy --cache: an untracked file is seen even when the repo hides untracked files from git status', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const { checkout, countFile } = makeCheckout('cache-hidden-untracked');
    git(checkout, 'config', 'status.showUntrackedFiles', 'no');
    fs.writeFileSync(path.join(checkout, 'new.txt'), 'untracked\n');
    const run = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
    assert.match(run.stdout, /cache off for this run \(uncommitted or untracked files\)/);
  });

  fullTest('heavy --cache: skip-worktree or assume-unchanged files turn the cache off, since git status hides their edits', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    for (const [name, flag] of [['cache-skip-worktree', '--skip-worktree'], ['cache-assume-unchanged', '--assume-unchanged']]) {
      const { checkout, countFile } = makeCheckout(name);
      git(checkout, 'update-index', flag, 'a.txt');
      fs.writeFileSync(path.join(checkout, 'a.txt'), 'hidden edit\n');
      const first = runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
      assert.match(first.stdout, /cache off for this run \(files hidden from git status/, `${flag}: ${first.stdout}`);
      runHeavyIn(checkout, ['--cache', '--', countingCommand(countFile)]);
      assert.equal(runCount(countFile), 2, `${flag}: a result must be neither stored nor reused`);
    }
  });

  fullTest('heavy --cache: a job that changes a tracked file is not cached, and outside git the cache is off', () => {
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

  // A floor above this PC's whole RAM: the free RAM is always below it.
  const UNREACHABLE_FLOOR_GB = 1000000;

  fullTest('heavy: the free-RAM floor holds a job back only while another heavy job runs; alone it runs and says so', () => {
    writeProfile({ heavySlots: 2, freeRamFloorGb: UNREACHABLE_FLOOR_GB });
    const alone = runHeavy(['--', 'echo ran-alone']);
    assert.equal(alone.status, 0, alone.stdout + alone.stderr);
    assert.match(alone.stdout, /heavy: free RAM \d+(\.\d+)? GB below the 1000000 GB floor; running anyway \(no other heavy job\)/);
    assert.match(alone.stdout, /ran-alone/);
    const running = writeProcessList('floor-other-running', otherClientJob(HOUR_MS, true));
    const stacked = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: running, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(stacked.status, NO_SLOT_EXIT_CODE, stacked.stdout + stacked.stderr);
    assert.match(stacked.stdout, /heavy: waiting \(free RAM \d+(\.\d+)? GB below the 1000000 GB floor\)/);
    assert.doesNotMatch(stacked.stdout, /running anyway/);
  });
  // The environment for a Git Bash lookup: no configured Git Bash, and Git's default install folder moved to an empty one,
  // so only the git on PATH can lead to it.
  function gitBashLookupEnvironment(pathValue) {
    const emptyProgramFiles = path.join(testDir, 'no-program-files');
    fs.mkdirSync(emptyProgramFiles, { recursive: true });
    const base = Object.fromEntries(Object.entries(testEnvironment()).filter(([name]) => !/^(path|programfiles|programw6432|agent_git_bash_path|\w+_GIT_BASH_PATH)$/i.test(name)));
    return { ...base, Path: pathValue, ProgramFiles: emptyProgramFiles, ProgramW6432: emptyProgramFiles };
  }

  fullTest('heavy: finds Git Bash beside the git on PATH, and never falls back to a bare bash (WSL) when there is none', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const found = spawnSync(process.execPath, [HEAVY, '--', 'echo bash-via-git'], { env: gitBashLookupEnvironment(process.env.PATH || process.env.Path), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(found.status, 0, found.stdout + found.stderr);
    assert.match(found.stdout, /bash-via-git/);
    const emptyBin = path.join(testDir, 'empty-bin-for-bash');
    fs.mkdirSync(emptyBin, { recursive: true });
    const missing = spawnSync(process.execPath, [HEAVY, '--', 'echo never'], { env: gitBashLookupEnvironment(emptyBin), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(missing.status, START_FAILED_EXIT_CODE, missing.stdout + missing.stderr);
    assert.match(missing.stdout, /Git Bash not found/);
    assert.doesNotMatch(missing.stdout, /never\n/);
  });

  fullTest('heavy: a heavy.mjs inside a running heavy job runs below the free-RAM floor too, and says so', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: UNREACHABLE_FLOOR_GB });
    const nested = writeProcessList('floor-nested', runningOuterJob(Date.now() - 2 * HOUR_MS));
    const inside = runHeavy(['--', 'echo nested-floor-ran'], { HEAVY_PROCESS_LIST_FILE: nested, HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(inside.status, 0, inside.stdout + inside.stderr);
    assert.match(inside.stdout, /running anyway \(inside a running heavy job\)/);
    assert.match(inside.stdout, /nested-floor-ran/);
  });

  fullTest('heavy: a missing Git Bash gives exit 127 at once, not after the wait for a slot', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const emptyBin = path.join(testDir, 'empty-bin-before-slot');
    fs.mkdirSync(emptyBin, { recursive: true });
    const busy = writeProcessList('no-bash-busy', otherClientJob(HOUR_MS, true));
    const started = Date.now();
    const result = spawnSync(process.execPath, [HEAVY, '--', 'echo never'], {
      env: { ...gitBashLookupEnvironment(emptyBin), HEAVY_PROCESS_LIST_FILE: busy, HEAVY_MAX_WAIT_MS: '20000' }, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, START_FAILED_EXIT_CODE, result.stdout + result.stderr);
    assert.match(result.stdout, /Git Bash not found/);
    assert.ok(Date.now() - started < 15000, 'it did not wait for the busy slot');
  });

  // A caller that ends (TaskStop) must take its job with it: here a node starts heavy.mjs, whose job is a node that
  // reports its PID, and exits; heavy.mjs and the job have to go. detached: Node on Windows ends the programs it
  // started (not their children) when it ends itself, which would kill heavy.mjs before it could end its job; a Git Bash
  // caller (timeout, bash) does not, so the test starts heavy.mjs the way that caller does.
  test('heavy: ends its job tree and exits when the process that started it is gone', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const jobScript = path.join(testDir, 'orphan-job.cjs');
    const jobPidFile = path.join(testDir, 'orphan-job.pid');
    fs.rmSync(jobPidFile, { force: true });
    fs.writeFileSync(jobScript, `console.log('marker-before-stop'); require('fs').writeFileSync(${JSON.stringify(jobPidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    const parentScript = `
      const { spawn } = require('child_process');
      const heavy = spawn(process.execPath, [${JSON.stringify(HEAVY)}, '--', 'node ' + ${JSON.stringify(jobScript.split(path.sep).join('/'))}], { stdio: 'ignore', windowsHide: true, detached: true });
      console.log(heavy.pid);
      const fs = require('fs');
      const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(jobPidFile)})) process.exit(0); }, 100);
      setTimeout(() => process.exit(1), 30000);
    `;
    const isAlive = pid => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const parent = spawnSync(process.execPath, ['-e', parentScript], { env: testEnvironment({ HEAVY_PARENT_POLL_MS: '300' }), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    const heavyPid = Number(parent.stdout.trim());
    let jobPid = null;
    try {
      assert.equal(parent.status, 0, parent.stdout + parent.stderr);
      jobPid = Number(fs.readFileSync(jobPidFile, 'utf8'));
      for (let waited = 0; (isAlive(heavyPid) || isAlive(jobPid)) && waited < 20000; waited += 200) await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(isAlive(heavyPid), false, 'heavy.mjs exited');
      assert.equal(isAlive(jobPid), false, 'its job ended');
      // R1-07: the log of the stopped job still holds its output
      const logsDir = path.join(tempDir, target.tempName, 'logs');
      const logText = fs.readdirSync(logsDir).filter(name => name.includes(`-${heavyPid}-`)).map(name => fs.readFileSync(path.join(logsDir, name), 'utf8')).join('');
      assert.match(logText, /marker-before-stop/);
      assert.deepEqual(fs.existsSync(lockDir()) ? fs.readdirSync(lockDir()).filter(name => name.endsWith('.lock')) : [], [], 'no lock left');
    } finally {
      for (const pid of [heavyPid, jobPid]) if (pid && isAlive(pid)) process.kill(pid);
    }
  });

  // R1-04 and R1-06: a waiting run says each cause once, and wakes when a lock of its own client goes away
  fullTest('heavy: a waiting run prints one waiting line per cause and starts at once when the slot is freed', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const releasePath = path.join(tempDir, 'release-wake');
    const first = startHeavy(['--', holdUntilReleased(releasePath)]);
    let second = null;
    try {
      await waitForRunningLock(first.pid);
      // a poll of 30 s: only the lock folder change can start the second run within the test's time
      second = startHeavy(['--', 'echo second-ran'], { HEAVY_POLL_MS: '30000', HEAVY_MAX_WAIT_MS: '120000' });
      await new Promise(resolve => setTimeout(resolve, 3000));
    } finally {
      fs.writeFileSync(releasePath, '');
      assert.equal((await first.done).code, 0);
    }
    const releasedAt = Date.now();
    const { code, output } = await second.done;
    assert.equal(code, 0, output);
    assert.match(output, /second-ran/);
    assert.ok(Date.now() - releasedAt < 15000, 'the second run waited for its poll');
    assert.equal(output.match(/heavy: waiting/g).length, 1);
  });

  fullTest('heavy: the same waiting cause is printed once over many polls', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const busy = writeProcessList('waiting-many-polls', otherClientJob(HOUR_MS, true));
    const result = runHeavy(['--', 'echo never'], { HEAVY_PROCESS_LIST_FILE: busy, HEAVY_POLL_MS: '100', HEAVY_MAX_WAIT_MS: '1500' });
    assert.equal(result.status, NO_SLOT_EXIT_CODE, result.stdout + result.stderr);
    assert.equal(result.stdout.match(/heavy: waiting/g).length, 1);
    assert.match(result.stdout, /not started after/);
  });

  // Z10-03: the same --cache command passed while this run waited for its slot
  fullTest('heavy --cache: a run that waited for a slot reuses the pass another run stored meanwhile', async () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const { checkout, countFile } = makeCheckout('cache-waited');
    const slow = `${countingCommand(countFile).replace(/; exit 0$/, '')}; sleep 2`;
    const first = startHeavy(['--cache', '--', slow], {}, checkout);
    await waitForRunningLock(first.pid);
    const second = startHeavy(['--cache', '--', slow], { HEAVY_MAX_WAIT_MS: '60000' }, checkout);
    assert.equal((await first.done).code, 0);
    const waited = await second.done;
    assert.equal(waited.code, 0, waited.output);
    assert.match(waited.output, /cached: this command passed on the same clean tree/);
    assert.equal(runCount(countFile), 1, 'the second run must not run the suite again');
  });

  // Z10-04: a file at its cap is not rewritten by every run
  fullTest('heavy: durations.jsonl is trimmed in steps, not by every run at its cap', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const durationsPath = path.join(tempDir, target.tempName, 'durations.jsonl');
    const line = JSON.stringify({ at: '2026-01-01T00:00:00.000Z', program: 'old', commandHash: '0123456789ab', seconds: 1, exitCode: 0 });
    fs.writeFileSync(durationsPath, `${line}\n`.repeat(MAX_DURATION_LINES));
    assert.equal(runHeavy(['--', 'echo', 'one']).status, 0);
    assert.equal(fs.readFileSync(durationsPath, 'utf8').trim().split('\n').length, MAX_DURATION_LINES + 1, 'no rewrite at the cap');
    fs.writeFileSync(durationsPath, `${line}\n`.repeat(MAX_DURATION_LINES + 600));
    assert.equal(runHeavy(['--', 'echo', 'two']).status, 0);
    assert.equal(fs.readFileSync(durationsPath, 'utf8').trim().split('\n').length, MAX_DURATION_LINES, 'trimmed back to the cap');
    assert.deepEqual(fs.readdirSync(path.join(tempDir, target.tempName)).filter(name => name.endsWith('.tmp')), []);
  });

  // Z10-05: two runs storing one key together
  fullTest('heavy --cache: two runs of one command finishing together both store without a clash and leave no temporary file', async () => {
    writeProfile({ heavySlots: 2, freeRamFloorGb: 0 });
    const { checkout, countFile } = makeCheckout('cache-twins');
    const command = `${countingCommand(countFile).replace(/; exit 0$/, '')}; sleep 1`;
    const twins = [startHeavy(['--cache', '--', command], {}, checkout), startHeavy(['--cache', '--', command], {}, checkout)];
    for (const twin of twins) {
      const { code, output } = await twin.done;
      assert.equal(code, 0, output);
      assert.doesNotMatch(output, /pass not cached/);
    }
    const cacheDir = path.join(tempDir, target.tempName, 'heavy-cache');
    const names = fs.readdirSync(cacheDir);
    assert.ok(names.some(name => name.endsWith('.json')), 'an entry is stored');
    assert.deepEqual(names.filter(name => name.endsWith('.tmp')), []);
    for (const name of names) assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(cacheDir, name), 'utf8')));
  });

  // Z6-07: another Windows user's node processes show no command line
  fullTest('heavy: says once when node processes of other Windows sessions hide their command lines', () => {
    writeProfile({ heavySlots: 1, freeRamFloorGb: 0 });
    const visible = { i: OTHER_HEAVY_PID + 1, pp: 4, n: 'node.exe', c: 'node server.js', t: Date.now() - HOUR_MS, s: 1 };
    // the run's parent is this test process: its session is the run's own
    const ownParent = { i: process.pid, pp: 4, n: 'node.exe', c: 'node --test', t: Date.now() - HOUR_MS, s: 1 };
    const otherUser = { i: OTHER_HEAVY_PID, pp: 4, n: 'node.exe', c: '', t: Date.now() - HOUR_MS, s: 3 };
    const other = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: writeProcessList('other-session-hidden', [visible, ownParent, otherUser]) });
    assert.equal(other.status, 0, other.stdout + other.stderr);
    assert.match(other.stdout, /1 node process\(es\) of other Windows sessions hide their command lines/);
    const same = runHeavy(['--', 'echo ran'], { HEAVY_PROCESS_LIST_FILE: writeProcessList('own-session-hidden', [visible, ownParent, { ...otherUser, s: 1 }]) });
    assert.doesNotMatch(same.stdout, /other Windows sessions/);
  });
});

// Checks which processes claude/hooks/cc/sweep.js stops, and the throttle of its --quick mode. It runs dry
// (CLAUDE_SWEEP_DRY) on a fixed process list (CLAUDE_SWEEP_STATE_FILE) with TEMP in <tmp>/claude/test-<random>,
// so no real process is stopped and the real %TEMP%\claude is never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SWEEP = path.join(REPO_DIR, 'claude', 'hooks', 'cc', 'sweep.js');
const RUN_TIMEOUT_MS = 30000;
const MINUTE_MS = 60 * 1000;
const MISSING_PARENT = 999991;

let testDir;
let stateFile;

before(() => {
  testDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(path.join(testDir, 'claude'), { recursive: true });
  stateFile = path.join(testDir, 'state.json');
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function runSweep(args) {
  const env = { ...process.env, TEMP: testDir, TMP: testDir, CLAUDE_SWEEP_DRY: '1', CLAUDE_SWEEP_STATE_FILE: stateFile };
  return spawnSync(process.execPath, [SWEEP, ...args], { input: '{}', env, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

function processInfo(id, parentId, name, ageMs) {
  return { i: id, pp: parentId, n: name, p: `C:\\x\\${name}`, c: name, t: Date.now() - ageMs };
}

function stoppedIds(stdout) {
  return [...stdout.matchAll(/would stop (\d+)/g)].map(match => Number(match[1])).sort((left, right) => left - right);
}

test('sweep: stops orphaned and overdue find.exe, keeps young ones with a live parent and other programs', () => {
  const procs = [
    processInfo(200, MISSING_PARENT, 'bash.exe', 60 * MINUTE_MS),
    processInfo(101, MISSING_PARENT, 'find.exe', MINUTE_MS),
    processInfo(102, 200, 'find.exe', 31 * MINUTE_MS),
    processInfo(103, 200, 'find.exe', MINUTE_MS),
    processInfo(104, MISSING_PARENT, 'notepad.exe', 90 * MINUTE_MS),
    // parent 201 started after its child: the PID was reused, so the find is an orphan
    processInfo(201, MISSING_PARENT, 'bash.exe', 0),
    processInfo(105, 201, 'find.exe', MINUTE_MS),
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ procs, cpu: 5, freeKB: 1 }));
  const result = runSweep(['--orphans']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(stoppedIds(result.stdout), [101, 102, 105]);
});

test('sweep: --quick starts at most one run per interval', () => {
  fs.writeFileSync(stateFile, JSON.stringify({ procs: [], cpu: 5, freeKB: 1 }));
  const lastFile = path.join(testDir, 'claude', 'sweep.last');
  fs.rmSync(lastFile, { force: true });
  const first = runSweep(['--quick']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, '');
  assert.ok(fs.existsSync(lastFile), 'the first call records its run');
  const oldTime = new Date(Date.now() - MINUTE_MS);
  fs.utimesSync(lastFile, oldTime, oldTime);
  runSweep(['--quick']);
  assert.equal(fs.statSync(lastFile).mtimeMs, oldTime.getTime(), 'a call within the interval starts nothing');
});

// tools/run-tests.mjs: the file concurrency it picks from the cores and the free RAM, and its override.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TEST_GLOB, expandTestFiles, pickConcurrency, pickTestTimeout, removeDeadScratchParents } from '../../tools/run-tests.mjs';
import { SCRATCH_BASE } from '../support/rendered-clients.mjs';

const GB = 1024 ** 3;

test('a PC with plenty of RAM runs one file per core less one', () => {
  assert.equal(pickConcurrency(6, 32 * GB, undefined), 5);
});

test('little free RAM lowers the number below the cores', () => {
  assert.equal(pickConcurrency(8, 2.3 * GB, undefined), 2);
});

test('almost no free RAM or a single core still runs one file', () => {
  assert.equal(pickConcurrency(8, 0.1 * GB, undefined), 1);
  assert.equal(pickConcurrency(8, 0, undefined), 1);
  assert.equal(pickConcurrency(1, 32 * GB, undefined), 1);
});

test('an empty override is no override', () => {
  assert.equal(pickConcurrency(6, 32 * GB, ''), 5);
});

test('a positive integer override wins over the PC, as text', () => {
  assert.equal(pickConcurrency(6, 0.1 * GB, '4'), 4);
  assert.equal(pickConcurrency(2, 32 * GB, ' 12 '), 12);
});

test('a bad override throws instead of falling back', () => {
  for (const bad of ['0', '-1', '1.5', 'abc', '2x', '0x4', '1e2']) {
    assert.throws(() => pickConcurrency(6, 32 * GB, bad), /AGENTS_TEST_CONCURRENCY must be a positive integer/, bad);
  }
});

test('the test timeout is ten minutes unless a positive integer override says otherwise', () => {
  assert.equal(pickTestTimeout(undefined), 600000);
  assert.equal(pickTestTimeout(''), 600000);
  assert.equal(pickTestTimeout(' 2000 '), 2000);
  for (const bad of ['0', '-1', '1.5', 'abc']) {
    assert.throws(() => pickTestTimeout(bad), /AGENTS_TEST_TIMEOUT_MS must be a positive integer/, bad);
  }
});

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'run-tests.mjs');
const RUN_TIMEOUT_MS = 120000;
const USAGE_EXIT_CODE = 2;
const scratch = fs.mkdtempSync(path.join(SCRATCH_BASE, 'run-tests-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));

function runRunner(args, env = {}) {
  // a runner started inside `node --test` must not think it is a child of that run
  const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
  return spawnSync(process.execPath, [RUNNER, ...args], { cwd: scratch, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: { ...cleanEnv, ...env } });
}

test('expandTestFiles gives absolute paths for a path and a glob, and names an argument that matches nothing', () => {
  fs.mkdirSync(path.join(scratch, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'sub', 'a.test.mjs'), '');
  fs.writeFileSync(path.join(scratch, 'sub', 'b.test.mjs'), '');
  const { files, unmatched } = expandTestFiles(['sub/a.test.mjs', 'sub/*.test.mjs', 'sub/typo/*.test.mjs'], scratch);
  assert.deepEqual(files, [path.join(scratch, 'sub', 'a.test.mjs'), path.join(scratch, 'sub', 'b.test.mjs')]);
  assert.deepEqual(unmatched, ['sub/typo/*.test.mjs']);
});

test('an argument that matches no test file exits 2 instead of a green "tests 0"', () => {
  const run = runRunner(['tests/hook/*.test.mjs']);
  assert.equal(run.status, USAGE_EXIT_CODE, run.stdout + run.stderr);
  assert.match(run.stderr, /run-tests: no test files match tests\/hook\/\*\.test\.mjs/);
});

test('a node --test option passes through instead of being read as a file', () => {
  const named = path.join(scratch, 'named.test.mjs');
  fs.writeFileSync(named, "import { test } from 'node:test';\ntest('wanted one', () => {});\ntest('other one', () => { throw new Error('must be filtered out'); });\n");
  const run = runRunner(['--test-name-pattern=wanted', named]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('a test that never ends fails with its name after AGENTS_TEST_TIMEOUT_MS instead of hanging the run', () => {
  const hanging = path.join(scratch, 'hang.test.mjs');
  fs.writeFileSync(hanging, "import { test } from 'node:test';\ntest('hang', () => new Promise(() => {}));\n");
  const run = runRunner([hanging], { AGENTS_TEST_TIMEOUT_MS: '2000' });
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /timed out after 2000ms/);
});

const TEST_FILE_EXTENSIONS = /\.(?:[cm]?js|ts)$/;
const TEST_LOOKING_NAME = /\.(?:test|spec)\.[cm]?[jt]s$/;
const REPO_ROOT = path.join(path.dirname(RUNNER), '..');

// FEEDBACK.md item 4: a test file the default glob misses is never run, and nothing shows it.
test('every tracked test file under tests/ is matched by the runner\'s default glob', () => {
  const listing = spawnSync('git', ['-C', REPO_ROOT, 'ls-files', '-z', 'tests'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  assert.equal(listing.status, 0, listing.stderr);
  const tracked = listing.stdout.split('\0').filter(file => TEST_FILE_EXTENSIONS.test(file));
  const matched = new Set(expandTestFiles([DEFAULT_TEST_GLOB], REPO_ROOT).files.map(file => path.relative(REPO_ROOT, file).split(path.sep).join('/')));
  const texts = new Map(tracked.map(file => [file, fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')]));
  const missed = tracked.filter(file => {
    if (matched.has(file)) return false;
    if (TEST_LOOKING_NAME.test(file)) return true;
    // a file that imports node:test but is no test file must be a helper some other file loads
    if (!texts.get(file).includes('node:test')) return false;
    const importedName = `/${path.posix.basename(file)}'`;
    return ![...texts].some(([other, text]) => other !== file && text.includes(importedName));
  });
  assert.deepEqual(missed, [], 'these files use the test names or node:test but the runner never runs them: rename to *.test.mjs');
});

// audit3 LIVE-11: a killed test run leaves one parent folder, test-run-<pid>-XXXXXX, which the next run removes
test('the start of a run removes the scratch parents of dead processes, and only those', () => {
  const base = path.join(scratch, 'parents');
  const dead = 2 ** 22 - 1; // above any pid this PC hands out
  const names = { dead: `test-run-${dead}-Ab12Cd`, alive: `test-run-${process.pid}-Ab12Cd`, other: 'test-run-notapid-Ab12Cd', foreign: 'hook-lib-temp-Ab12Cd' };
  for (const name of Object.values(names)) {
    fs.mkdirSync(path.join(base, name, 'inner'), { recursive: true });
    fs.writeFileSync(path.join(base, name, 'inner', 'file.txt'), 'x');
  }
  assert.deepEqual(removeDeadScratchParents(base), [names.dead]);
  assert.deepEqual(fs.readdirSync(base).sort(), [names.alive, names.foreign, names.other].sort());
  assert.deepEqual(removeDeadScratchParents(path.join(scratch, 'missing')), []);
});

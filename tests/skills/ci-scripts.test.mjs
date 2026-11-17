// Checks the overall deadline of the two CI watchers: gated-ship's ci-check.mjs and gate-and-ci-verdict's ci_watch.sh.
// A fake gh stands in for the real one (a Node script named by GH_BIN for ci-check, a shell script first on PATH for
// ci_watch), so no network or sign-in is used.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const CI_CHECK = path.join(target.treeDir, 'skills', 'gated-ship', 'scripts', 'ci-check.mjs');
  const CI_WATCH = path.join(target.treeDir, 'skills', 'gate-and-ci-verdict', 'scripts', 'ci_watch.sh');
  const TIMED_OUT_EXIT_CODE = 3;
  const TINY_TIMEOUT_MINUTES = '0.04'; // 2.4 seconds
  const TEST_LIMIT_MS = 30000; // a watcher without a deadline would run into this and fail the test

  let scratchDir;
  let bash;

  function findBash() {
    if (process.platform !== 'win32') return 'bash';
    const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim();
    if (!execPath) return null;
    const candidate = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe');
    return fs.existsSync(candidate) ? candidate : null;
  }

  // Found while the tests are defined, not in before(): each test's skip option reads it then.
  bash = findBash();

  before(() => {
    scratchDir = path.join(SCRATCH_BASE, `ci-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(scratchDir, { recursive: true });
  });

  after(() => {
    fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  const forwardSlashes = (text) => text.replace(/\\/g, '/');

  // Answers "run list" with one run and hangs forever on "run watch" (a queued run that never starts).
  const HANGING_GH = `
const args = process.argv.slice(2);
if (args[0] === 'run' && args[1] === 'list') {
  console.log(JSON.stringify([{ databaseId: 1, workflowName: 'ci', status: 'queued', conclusion: '' }]));
} else if (args[0] === 'run' && args[1] === 'watch') {
  setInterval(() => {}, 1000);
} else {
  console.log('{}');
}
`;

  test('ci-check.mjs ends with "CI unchecked: timed out" and exit 3 when gh run watch never finishes', () => {
    const fakeGh = path.join(scratchDir, 'hanging-gh.mjs');
    fs.writeFileSync(fakeGh, HANGING_GH);
    const result = spawnSync(process.execPath, [CI_CHECK, '--repo', 'o/r', '--sha', 'abc', '--timeout', TINY_TIMEOUT_MINUTES], {
      encoding: 'utf8', timeout: TEST_LIMIT_MS, env: { ...process.env, GH_BIN: fakeGh, CI_CHECK_WAIT_MS: '50' },
    });
    assert.equal(result.status, TIMED_OUT_EXIT_CODE, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /CI unchecked: timed out/);
  });

  test('ci-check.mjs rejects a --timeout that is not a positive number', () => {
    const result = spawnSync(process.execPath, [CI_CHECK, '--repo', 'o/r', '--sha', 'abc', '--timeout', 'soon'], { encoding: 'utf8', timeout: TEST_LIMIT_MS });
    assert.equal(result.status, 2);
  });

  test('ci_watch.sh ends with "CI UNCHECKED: timed out" and exit 3 when the run stays queued', { skip: bash ? false : 'Git Bash was not found next to git' }, () => {
    const shimDir = path.join(scratchDir, 'shim');
    fs.mkdirSync(shimDir, { recursive: true });
    // "gh auth status" succeeds; "gh api" lists one queued run as tab-separated id, name, status, conclusion, created_at.
    const fakeGh = '#!/usr/bin/env bash\nif [ "$1" = api ]; then printf \'1\\tci\\tqueued\\t-\\t2026-01-01\\n\'; fi\nexit 0\n';
    fs.writeFileSync(path.join(shimDir, 'gh'), fakeGh, { mode: 0o755 });
    const environment = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` };
    const result = spawnSync(bash, [forwardSlashes(CI_WATCH), 'o/r', 'abc', '1', '600', '2'], { encoding: 'utf8', timeout: TEST_LIMIT_MS, env: environment, cwd: scratchDir });
    assert.equal(result.status, TIMED_OUT_EXIT_CODE, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /CI UNCHECKED: timed out/);
  });

  test('ci_watch.sh reports a failed gh api call as GH_API_FAILED (exit 2), not as "no run", and asks for 100 runs', { skip: bash ? false : 'Git Bash was not found next to git' }, () => {
    const shimDir = path.join(scratchDir, 'shim-api-fail');
    fs.mkdirSync(shimDir, { recursive: true });
    const argumentLog = forwardSlashes(path.join(scratchDir, 'api-args.txt'));
    const fakeGh = `#!/usr/bin/env bash\nif [ "$1" = api ]; then echo "$2" >> "${argumentLog}"; echo "HTTP 502 bad gateway" >&2; exit 1; fi\nexit 0\n`;
    fs.writeFileSync(path.join(shimDir, 'gh'), fakeGh, { mode: 0o755 });
    const environment = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` };
    const result = spawnSync(bash, [forwardSlashes(CI_WATCH), 'o/r', 'abc', '1', '600', '60'], { encoding: 'utf8', timeout: TEST_LIMIT_MS, env: environment, cwd: scratchDir });
    assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /GH_API_FAILED/);
    assert.match(result.stdout, /502/);
    assert.doesNotMatch(result.stdout, /no run for/);
    assert.match(fs.readFileSync(path.join(scratchDir, 'api-args.txt'), 'utf8'), /per_page=100/);
  });

  // Fake gh whose api call fails the first <failures> times (counted in a file), then lists one completed run.
  function runWatchWithFailingApi(name, failures) {
    const shimDir = path.join(scratchDir, name);
    fs.mkdirSync(shimDir, { recursive: true });
    const counter = forwardSlashes(path.join(shimDir, 'count.txt'));
    const fakeGh = `#!/usr/bin/env bash\nif [ "$1" = api ]; then\n  case "$2" in\n    *actions/runs?head_sha*)\n      n=$(cat "${counter}" 2>/dev/null || echo 0); echo $((n+1)) > "${counter}"\n      if [ "$n" -lt ${failures} ]; then echo "HTTP 502" >&2; exit 1; fi\n      printf '1\\tci\\tcompleted\\tsuccess\\t2026-01-01\\n';;\n  esac\nfi\nexit 0\n`;
    fs.writeFileSync(path.join(shimDir, 'gh'), fakeGh, { mode: 0o755 });
    const environment = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` };
    return spawnSync(bash, [forwardSlashes(CI_WATCH), 'o/r', 'abc', '1', '600', '60'], { encoding: 'utf8', timeout: TEST_LIMIT_MS, env: environment, cwd: scratchDir });
  }

  test('ci_watch.sh gives up with GH_API_FAILED after 3 failed gh api calls in a row', { skip: bash ? false : 'Git Bash was not found next to git' }, () => {
    const result = runWatchWithFailingApi('shim-fail-3', 3);
    assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /GH_API_FAILED/);
  });

  test('ci_watch.sh keeps going after one failed gh api call', { skip: bash ? false : 'Git Bash was not found next to git' }, () => {
    const result = runWatchWithFailingApi('shim-fail-1', 1);
    assert.doesNotMatch(result.stdout, /GH_API_FAILED/);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  });
});

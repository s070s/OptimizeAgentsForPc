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

  // A fake gh for one finished run. <script> picks the answers: the options below are plain data written into the stub.
  function writeFakeGh(name, settings) {
    const file = path.join(scratchDir, `${name}.mjs`);
    const counterFile = path.join(scratchDir, `${name}.count.json`);
    fs.writeFileSync(file, `
import fs from 'node:fs';
const settings = ${JSON.stringify(settings)};
const counterFile = ${JSON.stringify(counterFile)};
const counts = fs.existsSync(counterFile) ? JSON.parse(fs.readFileSync(counterFile, 'utf8')) : {};
const args = process.argv.slice(2);
const key = args.slice(0, 2).join(' ');
counts[key] = (counts[key] ?? 0) + 1;
fs.writeFileSync(counterFile, JSON.stringify(counts));
if (key === 'run list') {
  console.log(JSON.stringify([{ databaseId: 1, workflowName: 'ci', status: 'completed', conclusion: settings.conclusion, createdAt: '2020-01-01T00:00:00Z' }]));
} else if (key === 'run watch') {
  process.exit(settings.watchExit ?? 0);
} else if (key === 'run view' && args.includes('--log-failed')) {
  console.log(settings.failedLog ?? '');
} else if (key === 'run view' && args.includes('--log')) {
  console.log(settings.fullLog ?? '');
} else if (key === 'run view') {
  const unfinished = counts[key] <= (settings.unfinishedViews ?? 0);
  console.log(JSON.stringify({ conclusion: unfinished ? '' : settings.conclusion, status: unfinished ? 'in_progress' : 'completed', attempt: 1, jobs: settings.jobs ?? [] }));
} else {
  console.log('{}');
}
`);
    return file;
  }

  function runCiCheck(fakeGh, extraArguments = [], extraEnvironment = {}) {
    const started = Date.now();
    const result = spawnSync(process.execPath, [CI_CHECK, '--repo', 'o/r', '--sha', 'abc', ...extraArguments], {
      encoding: 'utf8', timeout: TEST_LIMIT_MS, env: { ...process.env, GH_BIN: fakeGh, ...extraEnvironment },
    });
    const jsonStart = result.stdout.indexOf('{\n');
    return { ...result, elapsedMs: Date.now() - started, summary: jsonStart >= 0 ? JSON.parse(result.stdout.slice(jsonStart)) : null };
  }

  const TWO_JOBS = [
    { name: 'build', conclusion: 'success', startedAt: '2026-01-01T10:00:00Z', completedAt: '2026-01-01T10:01:30Z' },
    { name: 'smoke', conclusion: 'failure', startedAt: '2026-01-01T10:00:00Z', completedAt: '2026-01-01T10:47:00Z' },
  ];

  // R5-04 and R5-07
  test('ci-check.mjs prints each job with its seconds, takes the last summary lines, and does not wait to settle on old completed runs', () => {
    const fakeGh = writeFakeGh('durations', { conclusion: 'success', jobs: TWO_JOBS, fullLog: 'job\tstep\t2026-01-01T10:00:00.1Z suite(s): 3 passed\nnoise\njob\tstep\t2026-01-01T10:00:01.1Z suite(s): 5 passed, 0 failed' });
    const result = runCiCheck(fakeGh, ['--summary-re', 'suite\\(s\\):']);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /job build: success 90s/);
    assert.match(result.stdout, /job smoke: failure 2820s/);
    assert.deepEqual(result.summary.results[0].jobs[0], { name: 'build', conclusion: 'success', seconds: 90 });
    assert.deepEqual(result.summary.results[0].summary, ['job\tstep\tsuite(s): 3 passed', 'job\tstep\tsuite(s): 5 passed, 0 failed']);
    assert.ok(result.elapsedMs < 8000, `the settle wait (10 s before) was skipped: ${result.elapsedMs} ms`);
  });

  // R5-06
  test('ci-check.mjs watches again when gh run watch returns while the run is still going', () => {
    const fakeGh = writeFakeGh('early-watch', { conclusion: 'success', watchExit: 1, unfinishedViews: 1 });
    const result = runCiCheck(fakeGh, [], { CI_CHECK_WAIT_MS: '20' });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^PASS /m);
  });

  // R5-05
  test('ci-check.mjs keeps the LAST error lines of a failed run, without timestamps and cut at 300 characters', () => {
    const noise = Array.from({ length: 40 }, (_, index) => `job\tstep\t2026-01-01T10:00:${String(index).padStart(2, '0')}.0Z error: noise ${index} ${'x'.repeat(400)}`);
    const failedLog = [...noise, 'job\tstep\t2026-01-01T10:59:59.0Z AssertionError: expected 1 to equal 2'].join('\n');
    const fakeGh = writeFakeGh('tail', { conclusion: 'failure', failedLog, jobs: TWO_JOBS });
    const result = runCiCheck(fakeGh);
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    const tail = result.summary.results[0].logTail;
    assert.equal(tail.length, 25);
    assert.match(tail.at(-1), /AssertionError: expected 1 to equal 2$/);
    assert.ok(tail.every((line) => line.length <= 300 && !/\d{4}-\d\d-\d\dT/.test(line)), 'every line is short and has no timestamp');
    assert.deepEqual(result.summary.results[0].failedJobs, ['smoke']);
  });

  // R5-18
  test('ci-check.mjs accepts a flag value that starts with -- and refuses a value that is another flag', () => {
    const fakeGh = writeFakeGh('flag-values', { conclusion: 'success' });
    assert.equal(runCiCheck(fakeGh, ['--flaky', '--foo']).status, 0);
    assert.equal(runCiCheck(fakeGh, ['--flaky', '--no-rerun']).status, 2);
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

  // R5-10: one progress line per status change, and a log that cannot be fetched is said, not hidden.
  test('ci_watch.sh prints a progress line only when a status changes and says when a job log was not fetched', { skip: bash ? false : 'Git Bash was not found next to git' }, () => {
    const shimDir = path.join(scratchDir, 'shim-quiet');
    fs.mkdirSync(shimDir, { recursive: true });
    const counter = forwardSlashes(path.join(shimDir, 'count.txt'));
    const fakeGh = [
      '#!/usr/bin/env bash',
      'if [ "$1" = api ]; then',
      '  case "$2" in',
      '    *actions/runs?head_sha*)',
      `      n=$(cat "${counter}" 2>/dev/null || echo 0); echo $((n+1)) > "${counter}"`,
      '      if [ "$n" -lt 3 ]; then printf \'1\\tci\\tqueued\\t-\\t2026-01-01\\n\'; else printf \'1\\tci\\tcompleted\\tsuccess\\t2026-01-01\\n\'; fi;;',
      '    */jobs) case "$*" in *select*) echo 7;; *) echo "  JOB b: success";; esac;;',
      '  esac',
      '  exit 0',
      'fi',
      'if [ "$1" = run ]; then exit 1; fi',
      'exit 0',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(shimDir, 'gh'), fakeGh, { mode: 0o755 });
    const environment = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}`, CI_SUMMARY_RE: 'suite' };
    const result = spawnSync(bash, [forwardSlashes(CI_WATCH), 'o/r', 'abc', '1', '600', '60'], { encoding: 'utf8', timeout: TEST_LIMIT_MS, env: environment, cwd: scratchDir });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.split('\n').filter((line) => /ci=queued/.test(line)).length, 1, result.stdout);
    assert.match(result.stdout, /LOG summary log not fetched for job 7/);
  });

  test('ci_watch.sh keeps going after one failed gh api call',{ skip: bash ? false : 'Git Bash was not found next to git' }, () => {
    const result = runWatchWithFailingApi('shim-fail-1', 1);
    assert.doesNotMatch(result.stdout, /GH_API_FAILED/);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  });
});

// Checks claude/scripts/browser-gate.mjs against local file:// pages under <tmp>/claude/test-gate-<random>. The script
// runs with TEMP/TMP pointed at that folder, so its browser profiles land there and a leftover browser process or
// profile folder can be found afterwards. Needs an installed Playwright (see the script header); no network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_DIR, 'claude', 'scripts', 'browser-gate.mjs');
const RUN_TIMEOUT_MS = 90000;
const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const BROWSER_NAME_PATTERN = 'chrome|headless|msedge';

let testDir;
let scriptTemp;

before(() => {
  testDir = path.join(os.tmpdir(), 'claude', `test-gate-${crypto.randomBytes(6).toString('hex')}`);
  scriptTemp = path.join(testDir, 'tmp');
  fs.mkdirSync(scriptTemp, { recursive: true });
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function writePage(name, html) {
  const file = path.join(testDir, name);
  fs.writeFileSync(file, html);
  return pathToFileURL(file).href;
}

function gate(args, env = {}) {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    env: { ...process.env, TEMP: scriptTemp, TMP: scriptTemp, ...env },
  });
  const lines = run.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 1, `expected one stdout line, got: ${run.stdout} / stderr: ${run.stderr}`);
  return { status: run.status, json: JSON.parse(lines[0]), stderr: run.stderr };
}

// Count of browser processes whose command line mentions this test's folder.
function browserProcessesLeft() {
  const command = `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -match '${BROWSER_NAME_PATTERN}' `
    + `-and $_.CommandLine -like '*${path.basename(testDir)}*' }).Count`;
  const run = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
  return Number(run.stdout.trim());
}

const PASSING_PAGE = `<!doctype html><title>t</title><script>
  alert('a dialog the gate must accept');
  setTimeout(() => { window.READY = true; }, 200);
  window.runTests = async () => {
    await new Promise(resolve => setTimeout(resolve, 100));
    return [{ name: 'one', pass: true, detail: '' }, { name: 'two', pass: true, detail: '' }];
  };
</script>`;

test('all pass: one JSON summary, exit 0, a dialog on the page is accepted', () => {
  const url = writePage('pass.html', PASSING_PAGE);
  const { status, json } = gate(['--url', url, '--ready', 'window.READY === true', '--run', 'window.runTests()']);
  assert.equal(status, 0, JSON.stringify(json));
  assert.equal(json.ok, true);
  assert.equal(json.total, 2);
  assert.equal(json.pass, 2);
  assert.deepEqual(json.failures, []);
});

test('a failing test: exit 1 with the failing name and detail', () => {
  const url = writePage('fail.html', `<script>
    window.runTests = () => [{ name: 'good', pass: true }, { name: 'bad one', pass: false, detail: 'expected 3 got 4' }];
  </script>`);
  const { status, json } = gate(['--url', url, '--ready', 'true', '--run', 'window.runTests()']);
  assert.equal(status, FAILED_EXIT_CODE);
  assert.equal(json.ok, false);
  assert.equal(json.total, 2);
  assert.equal(json.pass, 1);
  assert.deepEqual(json.failures, [{ name: 'bad one', detail: 'expected 3 got 4' }]);
});

test('--summary turns a custom result shape into the summary; --viewport sets the window size', () => {
  const url = writePage('custom.html', '<p>x</p>');
  const run = '({ checks: 4, broken: [{ name: "w", why: innerWidth + "x" + innerHeight }] })';
  const summary = 'r => ({ total: r.checks, pass: r.checks - r.broken.length, failures: r.broken.map(b => ({ name: b.name, detail: b.why })) })';
  const { status, json } = gate(['--url', url, '--ready', 'true', '--run', run, '--summary', summary, '--viewport', '800x600']);
  assert.equal(status, FAILED_EXIT_CODE);
  assert.equal(json.total, 4);
  assert.equal(json.pass, 3);
  assert.deepEqual(json.failures, [{ name: 'w', detail: '800x600' }]);
});

test('ready timeout: exit 1, the failed stage is named, no hang past the timeout', () => {
  const url = writePage('never-ready.html', '<p>never ready</p>');
  const started = Date.now();
  const { status, json } = gate(['--url', url, '--ready', 'window.NEVER === true', '--run', '[]', '--timeout', '3']);
  assert.equal(status, FAILED_EXIT_CODE);
  assert.equal(json.ok, false);
  assert.equal(json.stage, 'ready');
  assert.match(json.error, /timed out/);
  assert.ok(Date.now() - started < 60000);
});

test('a page that throws: the run error and the page error are reported, exit 1', () => {
  const url = writePage('throws.html', '<script>throw new Error("page blew up");</script>');
  const { status, json } = gate(['--url', url, '--ready', 'true', '--run', '(() => { throw new Error("run blew up"); })()']);
  assert.equal(status, FAILED_EXIT_CODE);
  assert.equal(json.ok, false);
  assert.equal(json.stage, 'run');
  assert.match(json.error, /run blew up/);
  assert.ok(json.pageErrors.some(message => message.includes('page blew up')), JSON.stringify(json.pageErrors));
});

test('results that are not an array and no --summary: exit 1 with a clear error', () => {
  const url = writePage('shape.html', '<p>x</p>');
  const { status, json } = gate(['--url', url, '--ready', 'true', '--run', '({ nope: 1 })']);
  assert.equal(status, FAILED_EXIT_CODE);
  assert.equal(json.stage, 'summary');
});

test('usage: missing --url is exit 2; an unusable PLAYWRIGHT_CORE_DIR is a clear error naming it', () => {
  const missing = gate(['--ready', 'true', '--run', '[]']);
  assert.equal(missing.status, USAGE_EXIT_CODE);
  const nowhere = path.join(testDir, 'no-such-playwright');
  const noPlaywright = gate(['--url', 'about:blank', '--ready', 'true', '--run', '[]'], { PLAYWRIGHT_CORE_DIR: nowhere });
  assert.equal(noPlaywright.status, FAILED_EXIT_CODE);
  assert.equal(noPlaywright.json.stage, 'playwright');
  assert.ok(noPlaywright.json.error.includes(nowhere));
});

test('no browser process and no profile folder is left after all runs above (also after the timeout and throw runs)', () => {
  assert.equal(browserProcessesLeft(), 0);
  const profiles = path.join(scriptTemp, 'claude', 'browser-profiles');
  const leftovers = fs.existsSync(profiles) ? fs.readdirSync(profiles) : [];
  assert.deepEqual(leftovers, []);
  assert.ok(fs.existsSync(profiles), 'the script created <temp>/claude/browser-profiles');
});

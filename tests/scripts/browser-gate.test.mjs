// Checks scripts/browser-gate.mjs against local file:// pages in a scratch folder. The script
// runs with TEMP/TMP pointed at that folder, so its browser profiles land there and a leftover browser process or
// profile folder can be found afterwards. The tests that need a browser skip with the gate's own reason when it finds no
// Playwright with a matching Chromium (see the script header); no network.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient, fullRunTest } from '../support/rendered-clients.mjs';

// The gate's Playwright lookup is the same code in every render, so the first render's probe answers for all of them:
// '' when a browser is usable, else the skip reason.
let missingBrowserReasonOfPc;

describeEachClient(ALL_CLIENTS, target => {
  const SCRIPT = path.join(target.treeDir, 'scripts', 'browser-gate.mjs');
  // every test runs against the full-run render; the others run only the tests of what differs between clients
  const fullTest = fullRunTest(target);
  const RUN_TIMEOUT_MS = 90000;
  const FAILED_EXIT_CODE = 1;
  const USAGE_EXIT_CODE = 2;
  const BROWSER_NAME_PATTERN = 'chrome|headless|msedge';

  let testDir;
  let scriptTemp;

  // The gate's own Playwright lookup decides which tests can run: one real run of the script on a blank page, at
  // registration, because skip values must be known then. A Playwright-stage error means no usable Chromium on this PC.
  function findMissingBrowserReason() {
    const probeDir = fs.mkdtempSync(path.join(SCRATCH_BASE, 'probe-gate-'));
    try {
      const run = spawnSync(process.execPath, [SCRIPT, '--url', 'about:blank', '--ready', 'true', '--run', '[]'], {
        encoding: 'utf8',
        timeout: RUN_TIMEOUT_MS,
        env: { ...process.env, TEMP: probeDir, TMP: probeDir },
      });
      // a killed probe (Windows ends only the gate's node) may leave its browser running in probeDir
      if (run.error || run.signal) {
        throw new Error(`browser-gate probe did not finish (${run.error ? run.error.message : run.signal}); a browser may be left under ${probeDir}`);
      }
      const lastLine = run.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      const result = lastLine ? JSON.parse(lastLine) : {};
      return result.stage === 'playwright' ? `no usable Playwright Chromium on this PC: ${result.error}` : '';
    } finally {
      try {
        fs.rmSync(probeDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
      } catch {
        // a browser left by a killed probe holds the folder; the error above names it
      }
    }
  }

  missingBrowserReasonOfPc ??= findMissingBrowserReason();
  const missingBrowserReason = missingBrowserReasonOfPc;
  // the tests that need a real headless browser skip with the reason when the gate finds none
  const browserTest = missingBrowserReason ? (name, body) => test(name, { skip: missingBrowserReason }, body) : test;
  const fullBrowserTest = fullTest === test ? browserTest : fullTest;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-gate-${crypto.randomBytes(6).toString('hex')}`);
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
  // true only when the gate accepts the dialog: Playwright dismisses a dialog nobody handles
  window.READY = confirm('a dialog the gate must accept');
  window.runTests = async () => {
    await new Promise(resolve => setTimeout(resolve, 100));
    return [{ name: 'one', pass: true, detail: '' }, { name: 'two', pass: true, detail: '' }];
  };
</script>`;

  browserTest('all pass: one JSON summary, exit 0, a dialog on the page is accepted', () => {
    const url = writePage('pass.html', PASSING_PAGE);
    const { status, json } = gate(['--url', url, '--ready', 'window.READY === true', '--run', 'window.runTests()']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.ok, true);
    assert.equal(json.total, 2);
    assert.equal(json.pass, 2);
    assert.deepEqual(json.failures, []);
    assert.equal(json.pageErrorCount, 0);
  });

  fullBrowserTest('a failing test: exit 1 with the failing name and detail', () => {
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

  fullBrowserTest('a truthy pass that is not true (a string, a number) counts as a failure', () => {
    const url = writePage('truthy.html', `<script>
    window.runTests = () => [{ name: 'real', pass: true }, { name: 'string', pass: 'no' }, { name: 'number', pass: 1 }];
  </script>`);
    const { status, json } = gate(['--url', url, '--ready', 'true', '--run', 'window.runTests()']);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.pass, 1);
    assert.deepEqual(json.failures.map(failure => failure.name), ['string', 'number']);
  });

  fullBrowserTest('a page whose CSP forbids eval still runs the --ready and --run strings', () => {
    const url = writePage('csp.html', `<!doctype html>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
    <script>
      window.runTests = () => [{ name: 'csp', pass: true, detail: '' }];
      // ready later, so the gate polls: Playwright's polling compiles the --ready string inside the page
      setTimeout(() => { window.READY = true; }, 300);
    </script>`);
    const { status, json } = gate(['--url', url, '--ready', 'window.READY === true', '--run', 'window.runTests()']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.total, 1);
    assert.equal(json.pass, 1);
  });

  fullBrowserTest('--summary turns a custom result shape into the summary; --viewport sets the window size', () => {
    const url = writePage('custom.html', '<p>x</p>');
    const run = '({ checks: 4, broken: [{ name: "w", why: innerWidth + "x" + innerHeight }] })';
    const summary = 'r => ({ total: r.checks, pass: r.checks - r.broken.length, failures: r.broken.map(b => ({ name: b.name, detail: b.why })) })';
    const { status, json } = gate(['--url', url, '--ready', 'true', '--run', run, '--summary', summary, '--viewport', '800x600']);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.total, 4);
    assert.equal(json.pass, 3);
    assert.deepEqual(json.failures, [{ name: 'w', detail: '800x600' }]);
  });

  fullBrowserTest('ready timeout: exit 1, the failed stage is named, no hang past the timeout', () => {
    const url = writePage('never-ready.html', '<p>never ready</p>');
    const started = Date.now();
    const { status, json } = gate(['--url', url, '--ready', 'window.NEVER === true', '--run', '[]', '--timeout', '3']);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.ok, false);
    assert.equal(json.stage, 'ready');
    assert.match(json.error, /timed out/);
    assert.ok(Date.now() - started < 60000);
  });

  fullBrowserTest('a page that throws: the run error and the page error are reported, exit 1', () => {
    const url = writePage('throws.html', '<script>throw new Error("page blew up");</script>');
    const { status, json } = gate(['--url', url, '--ready', 'true', '--run', '(() => { throw new Error("run blew up"); })()']);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.ok, false);
    assert.equal(json.stage, 'run');
    assert.match(json.error, /run blew up/);
    assert.ok(json.pageErrors.some(message => message.includes('page blew up')), JSON.stringify(json.pageErrors));
    assert.equal(json.pageErrorCount, json.pageErrors.length);
    assert.ok(json.pageErrorCount >= 1);
  });

  fullBrowserTest('results that are not an array and no --summary: exit 1 with a clear error', () => {
    const url = writePage('shape.html', '<p>x</p>');
    const { status, json } = gate(['--url', url, '--ready', 'true', '--run', '({ nope: 1 })']);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.stage, 'summary');
  });

  fullTest('usage: missing --url is exit 2; an unusable PLAYWRIGHT_CORE_DIR is a clear error naming it', () => {
    const missing = gate(['--ready', 'true', '--run', '[]']);
    assert.equal(missing.status, USAGE_EXIT_CODE);
    const nowhere = path.join(testDir, 'no-such-playwright');
    const noPlaywright = gate(['--url', 'about:blank', '--ready', 'true', '--run', '[]'], { PLAYWRIGHT_CORE_DIR: nowhere });
    assert.equal(noPlaywright.status, FAILED_EXIT_CODE);
    assert.equal(noPlaywright.json.stage, 'playwright');
    assert.ok(noPlaywright.json.error.includes(nowhere));
  });

  // Z7-05
  fullTest('PLAYWRIGHT_CORE (the name the Playwright skills use) is used alone, like PLAYWRIGHT_CORE_DIR', () => {
    const nowhere = path.join(testDir, 'no-such-core');
    const run = gate(['--url', 'about:blank', '--ready', 'true', '--run', '[]'], { PLAYWRIGHT_CORE_DIR: '', PLAYWRIGHT_CORE: nowhere });
    assert.equal(run.status, FAILED_EXIT_CODE);
    assert.equal(run.json.stage, 'playwright');
    assert.ok(run.json.error.includes(`PLAYWRIGHT_CORE ${nowhere}`), run.json.error);
  });

  // R234-11
  fullTest('a usable playwright-core in the current folder is taken without asking npm for the global root', () => {
    const projectDir = path.join(testDir, 'project');
    const coreDir = path.join(projectDir, 'node_modules', 'playwright-core');
    fs.mkdirSync(coreDir, { recursive: true });
    fs.writeFileSync(path.join(coreDir, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(coreDir, 'index.js'), 'exports.chromium = { launch: async () => { throw new Error("fake launch"); } };\n');
    fs.writeFileSync(path.join(coreDir, 'browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium-headless-shell', revision: '1' }] }));
    const browsers = path.join(testDir, 'project-browsers');
    fs.mkdirSync(path.join(browsers, 'chromium_headless_shell-1'), { recursive: true });
    // a fake npm first on PATH leaves a marker when it is run
    const fakeBin = path.join(testDir, 'fake-npm-bin');
    const marker = path.join(testDir, 'npm-was-run.txt');
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(path.join(fakeBin, 'npm.cmd'), `@echo off\r\necho x> "${marker}"\r\necho ${path.join(testDir, 'no-global-root')}\r\n`);
    fs.writeFileSync(path.join(fakeBin, 'npm'), `#!/bin/sh\necho x > "${marker}"\necho "${path.join(testDir, 'no-global-root')}"\n`);
    fs.chmodSync(path.join(fakeBin, 'npm'), 0o755);
    const run = spawnSync(process.execPath, [SCRIPT, '--url', 'about:blank', '--ready', 'true', '--run', '[]'], {
      cwd: projectDir,
      encoding: 'utf8',
      timeout: RUN_TIMEOUT_MS,
      env: { ...process.env, TEMP: scriptTemp, TMP: scriptTemp, PLAYWRIGHT_CORE_DIR: '', PLAYWRIGHT_CORE: '', PLAYWRIGHT_BROWSERS_PATH: browsers, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
    });
    const json = JSON.parse(run.stdout.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.notEqual(json.stage, 'playwright', run.stdout + run.stderr);
    assert.equal(fs.existsSync(marker), false, 'npm root -g ran although the current folder had a usable copy');
  });

  fullTest('a Playwright copy whose Chromium revision is installed only as full chromium (no headless shell) is not usable', () => {
    const fakeCore = path.join(testDir, 'fake-core');
    fs.mkdirSync(fakeCore, { recursive: true });
    fs.writeFileSync(path.join(fakeCore, 'browsers.json'), JSON.stringify({ browsers: [
      { name: 'chromium', revision: '1' }, { name: 'chromium-headless-shell', revision: '1' },
    ] }));
    const fakeBrowsers = path.join(testDir, 'fake-browsers');
    fs.mkdirSync(path.join(fakeBrowsers, 'chromium-1'), { recursive: true });
    const { status, json } = gate(['--url', 'about:blank', '--ready', 'true', '--run', '[]'],
      { PLAYWRIGHT_CORE_DIR: fakeCore, PLAYWRIGHT_BROWSERS_PATH: fakeBrowsers });
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.stage, 'playwright');
    assert.match(json.error, /no matching Chromium/);
  });

  browserTest('TEMP that already ends in browser-profiles is used as it is, not nested again', () => {
    const profiles = path.join(testDir, 'own', 'browser-profiles');
    fs.mkdirSync(profiles, { recursive: true });
    const url = writePage('already.html', '<p>x</p>');
    const { status } = gate(['--url', url, '--ready', 'true', '--run', '[{"name":"a","pass":true}]'], { TEMP: profiles, TMP: profiles });
    assert.equal(status, 0);
    assert.equal(fs.existsSync(path.join(profiles, target.tempName)), false, 'no nested claude/browser-profiles folder');
    // Node's own compile cache may sit in TEMP; a browser profile folder is named playwright_*.
    assert.deepEqual(fs.readdirSync(profiles).filter(name => name.startsWith('playwright')), [], 'no profile folder left');
  });

  browserTest('no browser process and no profile folder is left after all runs above (also after the timeout and throw runs)', () => {
    assert.equal(browserProcessesLeft(), 0);
    const profiles = path.join(scriptTemp, target.tempName, 'browser-profiles');
    const leftovers = fs.existsSync(profiles) ? fs.readdirSync(profiles) : [];
    assert.deepEqual(leftovers, []);
    assert.ok(fs.existsSync(profiles), 'the script created <temp>/claude/browser-profiles');
  });
});

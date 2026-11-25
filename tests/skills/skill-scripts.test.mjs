// Checks the helper scripts of the skills that can run without a browser or a network: the browser launch options
// (TEMP/TMP of the browser and, while it launches, of this process), the Chrome candidates, the sitemap reader, the
// page-compare comparison, serve-static, wait-live, repo-fingerprint, contrast-scan (one real page), text_health.py,
// gdrive_tree.py's title sanitizing and listing,
// verdict.sh's 0-test failure and repeat_run.sh's stop of noise copies with their children, in a
// scratch folder. Tests that need python or a POSIX bash skip with a reason when it is missing.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SKILLS_DIR = path.join(target.treeDir, 'skills');
  const SAFE_DEPLOY_SCRIPTS = path.join(SKILLS_DIR, 'visual-safe-deploy', 'scripts');
  const QUALITY_AUDIT_SCRIPTS = path.join(SKILLS_DIR, 'web-quality-audit', 'scripts');
  const TEXT_HEALTH = path.join(SKILLS_DIR, 'windows-agent-traps', 'scripts', 'text_health.py');
  const GDRIVE_TREE_DIR = path.join(SKILLS_DIR, 'licensed-asset-sourcing', 'scripts');
  const VERDICT = path.join(SKILLS_DIR, 'gate-and-ci-verdict', 'scripts', 'verdict.sh');
  const REPEAT_RUN = path.join(SKILLS_DIR, 'flake-triage', 'scripts', 'repeat_run.sh');
  const RUN_TIMEOUT_MS = 60000;
  // The sleeper must start (bash, then node) and record its pid before this limit stops the run; the run always lasts
  // the whole limit, so it is sized for a cold, loaded PC (several seconds per process start), not for a desktop.
  const NOISE_TIMEOUT_SECONDS = 12;

  let scratchDir;
  let bashPath;
  let pythonPath;

  // Git Bash, never the WSL bash.exe that PATH may find first on Windows.
  function findBash() {
    if (process.platform !== 'win32') return 'bash';
    const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS }).stdout?.trim();
    if (!execPath) return null;
    const candidate = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe');
    return fs.existsSync(candidate) ? candidate : null;
  }

  function findPython() {
    const candidates = ['python', 'python3'];
    return candidates.find((candidate) => spawnSync(candidate, ['-I', '-c', 'pass'], { timeout: RUN_TIMEOUT_MS }).status === 0);
  }

  function run(command, args, options = {}) {
    return spawnSync(command, args, { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, ...options });
  }

  function runPython(args, options = {}) {
    // -B: no .pyc files next to the repo's scripts when gdrive_tree.py is imported (-I ignores PYTHONDONTWRITEBYTECODE).
    return run(pythonPath, ['-I', '-B', '-X', 'utf8', ...args], options);
  }

  function makeFolder(name) {
    const folder = path.join(scratchDir, name);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }

  function restoreVariable(name, value) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  before(() => {
    // One mkdtemp folder straight under the scratch base, so removing it leaves no empty parent behind.
    scratchDir = fs.mkdtempSync(path.join(SCRATCH_BASE, 'skill-scripts-'));
    bashPath = findBash();
    pythonPath = findPython();
  });

  after(() => {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  });

  // ---- browser launch options -------------------------------------------------------------------------------------

  for (const scriptsDir of [SAFE_DEPLOY_SCRIPTS, QUALITY_AUDIT_SCRIPTS]) {
    const skillName = path.basename(path.dirname(scriptsDir));

    test(`${skillName}: the browser gets TEMP and TMP in browser-profiles, this process keeps its own`, async () => {
      const { browserLaunchOptions } = await import(pathToFileURL(path.join(scriptsDir, 'browser.mjs')).href);
      // os.tmpdir() reads TEMP/TMP at call time: point them at the scratch folder so the profiles folder the script
      // creates never lands in the real %TEMP%\<client>.
      const savedTemp = process.env.TEMP;
      const savedTmp = process.env.TMP;
      const scratchTemp = makeFolder(`temp-${skillName}`);
      process.env.TEMP = scratchTemp;
      process.env.TMP = scratchTemp;
      try {
        const options = browserLaunchOptions({ ...process.env, CHROME_PATH: 'fake-chrome', TEMP: 'C:/somewhere/else' });
        const expected = path.join(scratchTemp, target.tempName, 'browser-profiles');
        assert.equal(options.env.TEMP, expected);
        assert.equal(options.env.TMP, expected);
        assert.ok(fs.statSync(expected).isDirectory(), 'the profiles folder is created');
        assert.equal(process.env.TEMP, scratchTemp, 'the parent TEMP is unchanged');
      } finally {
        restoreVariable('TEMP', savedTemp);
        restoreVariable('TMP', savedTmp);
      }
    });
  }

  for (const scriptsDir of [SAFE_DEPLOY_SCRIPTS, QUALITY_AUDIT_SCRIPTS]) {
    const skillName = path.basename(path.dirname(scriptsDir));

    test(`${skillName}: while the browser launches this process uses the profiles folder as TEMP/TMP, then gets its own back`, async () => {
      const { withBrowserTemp } = await import(pathToFileURL(path.join(scriptsDir, 'browser.mjs')).href);
      const savedTemp = process.env.TEMP;
      const savedTmp = process.env.TMP;
      const scratchTemp = makeFolder(`temp-launch-${skillName}`);
      process.env.TEMP = scratchTemp;
      process.env.TMP = scratchTemp;
      const expected = path.join(scratchTemp, target.tempName, 'browser-profiles');
      try {
        await withBrowserTemp(async () => {
          assert.equal(process.env.TEMP, expected);
          assert.equal(process.env.TMP, expected);
          assert.equal(os.tmpdir(), expected, 'a profile folder made now lands in browser-profiles');
        });
        assert.equal(process.env.TEMP, scratchTemp);
        assert.equal(process.env.TMP, scratchTemp);
        await assert.rejects(withBrowserTemp(async () => { throw new Error('launch failed'); }), /launch failed/);
        assert.equal(process.env.TEMP, scratchTemp, 'restored after an error too');
      } finally {
        restoreVariable('TEMP', savedTemp);
        restoreVariable('TMP', savedTmp);
      }
    });

    test(`${skillName}: Chrome and Edge are looked for under the ProgramFiles of this Windows first, the C: folders last`, async () => {
      const { chromeCandidates } = await import(pathToFileURL(path.join(scriptsDir, 'browser.mjs')).href);
      const candidates = chromeCandidates({ ProgramFiles: 'D:/Program Files', 'ProgramFiles(x86)': 'D:/Program Files (x86)', LOCALAPPDATA: 'D:/Users/me/AppData/Local' });
      const at = (...parts) => candidates.indexOf(path.join(...parts));
      assert.ok(at('D:/Program Files', 'Google/Chrome/Application/chrome.exe') >= 0, 'machine-wide Chrome on D:');
      assert.ok(at('D:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe') >= 0, 'Edge (x86) on D:');
      assert.ok(at('D:/Users/me/AppData/Local', 'Google/Chrome/Application/chrome.exe') >= 0, 'per-user Chrome');
      assert.ok(at('D:/Program Files', 'Google/Chrome/Application/chrome.exe') < at('C:/Program Files', 'Google/Chrome/Application/chrome.exe'), 'the C: fallback comes after');
      assert.ok(at('C:/Program Files', 'Microsoft/Edge/Application/msedge.exe') >= 0, 'the C: literals stay as a fallback');
    });

    test(`${skillName}: a sitemap index gives the pages of its child sitemaps, and an unreadable child fails`, async () => {
      const { sitemapPaths } = await import(pathToFileURL(path.join(scriptsDir, 'browser.mjs')).href);
      const folder = makeFolder(`sitemaps-${skillName}`);
      const urlSet = (...paths) => `<urlset>${paths.map((page) => `<url><loc>https://live.example${page}</loc></url>`).join('')}</urlset>`;
      fs.writeFileSync(path.join(folder, 'sitemap-0.xml'), urlSet('/a', '/b'));
      fs.writeFileSync(path.join(folder, 'sitemap-1.xml'), urlSet('/b', '/el/c'));
      const index = path.join(folder, 'sitemap.xml');
      fs.writeFileSync(index, '<sitemapindex><sitemap><loc>https://live.example/sitemap-0.xml</loc></sitemap><sitemap><loc>https://live.example/sitemap-1.xml</loc></sitemap></sitemapindex>');
      assert.deepEqual(await sitemapPaths(index), ['/a', '/b', '/el/c']);
      assert.deepEqual(await sitemapPaths(index, '/el'), ['/el/c']);
      fs.mkdirSync(path.join(folder, 'sitemap'));
      fs.writeFileSync(path.join(folder, 'sitemap', '0.xml'), urlSet('/deep'));
      fs.writeFileSync(path.join(folder, 'nested-index.xml'), '<sitemapindex><sitemap><loc>https://live.example/sitemap/0.xml</loc></sitemap></sitemapindex>');
      assert.deepEqual(await sitemapPaths(path.join(folder, 'nested-index.xml')), ['/deep'], 'a child in a subfolder is read from there');
      fs.writeFileSync(path.join(folder, 'broken.xml'), '<sitemapindex><sitemap><loc>https://live.example/missing.xml</loc></sitemap></sitemapindex>');
      await assert.rejects(sitemapPaths(path.join(folder, 'broken.xml')), /file not found/);
      fs.writeFileSync(path.join(folder, 'plain.xml'), urlSet('/only'));
      assert.deepEqual(await sitemapPaths(path.join(folder, 'plain.xml')), ['/only'], 'a plain sitemap is unchanged');
    });
  }

  test('both browser.mjs copies stay identical', () => {
    const safeDeploy = fs.readFileSync(path.join(SAFE_DEPLOY_SCRIPTS, 'browser.mjs'), 'utf8');
    const qualityAudit = fs.readFileSync(path.join(QUALITY_AUDIT_SCRIPTS, 'browser.mjs'), 'utf8');
    assert.equal(safeDeploy, qualityAudit);
  });

  test('every script that launches a browser closes it in a finally block', () => {
    const launchers = [];
    for (const scriptsDir of [SAFE_DEPLOY_SCRIPTS, QUALITY_AUDIT_SCRIPTS]) {
      for (const file of fs.readdirSync(scriptsDir)) {
        const text = fs.readFileSync(path.join(scriptsDir, file), 'utf8');
        if (file !== 'browser.mjs' && text.includes('await launchBrowser()')) launchers.push({ file, text });
      }
    }
    assert.ok(launchers.length >= 7, 'the launcher scripts were found');
    for (const { file, text } of launchers) {
      assert.match(text, /\} finally \{\r?\n\s+await browser\.close\(\);/, `${file} closes the browser in finally`);
    }
  });

  // ---- page-compare comparison ------------------------------------------------------------------------------------

  const row = (key, overrides = {}) => ({ key, visible: true, props: { color: 'rgb(0, 0, 0)' }, box: 'x0 y0 w100', ...overrides });
  const snapshot = (overrides = {}) => ({
    status: 200, title: 'Home', bodyBg: 'white', htmlBg: 'white', height: 1000, rootVariables: {},
    lines: ['One', 'Two', 'Three'], attributes: ['a:one||', 'a:two||'], rows: [row('p|One'), row('p|Two')], ...overrides,
  });

  test('page-compare: two different paths never share a cache or screenshot file name', async () => {
    const { safeName } = await import(pathToFileURL(path.join(SAFE_DEPLOY_SCRIPTS, 'compare.mjs')).href);
    assert.notEqual(safeName('/a-b'), safeName('/a/b'));
    assert.equal(safeName('/a/b'), safeName('/a/b'));
    assert.match(safeName('/'), /^_-[0-9a-f]{8}$/);
    assert.match(safeName(''), /^root-[0-9a-f]{8}$/);
  });

  test('page-compare: equal snapshots are identical', async () => {
    const { compare } = await import(pathToFileURL(path.join(SAFE_DEPLOY_SCRIPTS, 'compare.mjs')).href);
    assert.equal(compare('/', 1280, snapshot(), snapshot()).identical, true);
  });

  test('page-compare: reordered, repeated or dropped text and attributes are differences', async () => {
    const { compare } = await import(pathToFileURL(path.join(SAFE_DEPLOY_SCRIPTS, 'compare.mjs')).href);
    const base = snapshot();
    const differing = [
      snapshot({ lines: ['Two', 'One', 'Three'] }),
      snapshot({ lines: ['One', 'Two', 'Three', 'Three'] }),
      snapshot({ lines: ['One', 'Two'] }),
      snapshot({ attributes: ['a:two||', 'a:one||'] }),
      snapshot({ attributes: ['a:one||', 'a:two||', 'a:two||'] }),
    ];
    for (const other of differing) assert.equal(compare('/', 1280, base, other).identical, false, JSON.stringify(other));
  });

  test('page-compare: a visible element with no partner on either side is a difference', async () => {
    const { compare } = await import(pathToFileURL(path.join(SAFE_DEPLOY_SCRIPTS, 'compare.mjs')).href);
    const withExtra = snapshot({ rows: [row('p|One'), row('p|Two'), row('p|Extra')] });
    assert.equal(compare('/', 1280, snapshot(), withExtra).identical, false, 'only on the local side');
    assert.equal(compare('/', 1280, withExtra, snapshot()).identical, false, 'only on the live side');
    const hiddenExtra = snapshot({ rows: [row('p|One'), row('p|Two'), row('p|Extra', { visible: false })] });
    assert.equal(compare('/', 1280, snapshot(), hiddenExtra).identical, true, 'a hidden extra element is not visible');
  });

  test('page-compare: a changed y position is a layout difference, unless layout is off', async () => {
    const { compare } = await import(pathToFileURL(path.join(SAFE_DEPLOY_SCRIPTS, 'compare.mjs')).href);
    const moved = snapshot({ rows: [row('p|One'), row('p|Two', { box: 'x0 y40 w100' })] });
    assert.equal(compare('/', 1280, snapshot(), moved).identical, false);
    assert.equal(compare('/', 1280, snapshot(), moved, { layout: false }).identical, true);
  });

  test('page-compare: a huge changed block is reported without building the full table', async () => {
    const { sequenceDiff } = await import(pathToFileURL(path.join(SAFE_DEPLOY_SCRIPTS, 'compare.mjs')).href);
    const before = Array.from({ length: 20000 }, (_, index) => `old ${index}`);
    const after = Array.from({ length: 20000 }, (_, index) => `new ${index}`);
    const started = Date.now();
    const result = sequenceDiff(before, after);
    assert.ok(Date.now() - started < 1000, 'finished within a second');
    assert.equal(result.onlyBefore.length, 20000);
    assert.equal(result.onlyAfter.length, 20000);
    assert.deepEqual(sequenceDiff(['a', 'b', 'c'], ['a', 'x', 'c']), { onlyBefore: ['b'], onlyAfter: ['x'] }, 'small pages still get the exact diff');
  });

  // ---- serve-static, wait-live, repo-fingerprint, contrast-scan ----------------------------------------------------

  function freePort() {
    return new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.on('error', reject);
      probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    });
  }

  // Starts serve-static on a folder; stop() ends the server by its handle (its pid).
  async function startServeStatic(root) {
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(SAFE_DEPLOY_SCRIPTS, 'serve-static.mjs'), '--root', root, '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('serve-static did not start')), RUN_TIMEOUT_MS);
      child.stdout.on('data', (chunk) => { if (String(chunk).includes('serving')) { clearTimeout(timer); resolve(); } });
      child.on('error', reject);
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`serve-static exited with ${code}`)); });
    });
    return { base: `http://127.0.0.1:${port}`, stop: () => { child.removeAllListeners('exit'); child.kill(); } };
  }

  test('serve-static sends module scripts, wasm, maps, pdf and fonts with their own content types', async () => {
    const root = makeFolder('static-types');
    const expected = { 'a.mjs': 'text/javascript', 'a.wasm': 'application/wasm', 'a.js.map': 'application/json', 'a.pdf': 'application/pdf', 'a.otf': 'font/otf', 'a.csv': 'text/csv; charset=utf-8', 'a.unknown': 'application/octet-stream' };
    for (const name of Object.keys(expected)) fs.writeFileSync(path.join(root, name), 'x');
    const server = await startServeStatic(root);
    try {
      for (const [name, type] of Object.entries(expected)) {
        const response = await fetch(`${server.base}/${name}`);
        assert.equal(response.headers.get('content-type'), type, name);
        await response.arrayBuffer();
      }
    } finally {
      server.stop();
    }
  });

  test('wait-live refuses an interval or timeout that is not a number of seconds, at once', () => {
    const WAIT_LIVE = path.join(SAFE_DEPLOY_SCRIPTS, 'wait-live.mjs');
    for (const extra of [['--interval', '20s'], ['--interval', 'abc'], ['--timeout', '15m'], ['--interval', '0'], ['--timeout', '-5']]) {
      const result = run(process.execPath, [WAIT_LIVE, '--url', 'http://127.0.0.1:9/version.json', '--expect', 'abcdef1', ...extra], { timeout: 20000 });
      assert.equal(result.status, 2, `${extra.join(' ')}: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /positive numbers of seconds/);
    }
  });

  test('repo-fingerprint --repo . names its files after the folder, not "."', () => {
    const repo = makeFolder('fingerprint-repo');
    const gitIn = (...args) => run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: repo });
    assert.equal(gitIn('init', '-q').status, 0);
    fs.writeFileSync(path.join(repo, 'file.txt'), 'x\n');
    assert.equal(gitIn('add', 'file.txt').status, 0);
    assert.equal(gitIn('commit', '-q', '-m', 'one').status, 0);
    const out = path.join(scratchDir, 'fingerprint-out');
    const result = run(process.execPath, [path.join(SAFE_DEPLOY_SCRIPTS, 'repo-fingerprint.mjs'), '--repo', '.', '--out', out], { cwd: repo });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fs.readdirSync(out).sort(), ['fingerprint-repo-git.txt', 'fingerprint-repo-sha256.txt']);
  });

  test('contrast-scan measures text at its opacity, scrolls first, and counts hidden text', async (t) => {
    const root = makeFolder('contrast-site');
    fs.writeFileSync(path.join(root, 'index.html'), [
      '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff">',
      '<p id="faded" style="opacity:.5;color:#595959">Faded paragraph</p>',
      '<div style="height:3000px"></div>',
      '<p id="reveal" style="opacity:0;color:#cccccc">Revealed on scroll</p>',
      '<p style="display:none">Hidden menu text</p>',
      '<div style="opacity:0"><p style="color:#000">Inactive slide</p></div>',
      '<p id="group" style="opacity:.5;background:#808080;color:#000;font-size:30px;margin:0">Faded group</p>',
      '<script>addEventListener("scroll", () => { document.getElementById("reveal").style.opacity = 1; });</script>',
    ].join('\n'));
    const server = await startServeStatic(root);
    try {
      const result = run(process.execPath, [path.join(QUALITY_AUDIT_SCRIPTS, 'contrast-scan.mjs'), '--base', server.base, '--paths', '/index.html', '--widths', '800'], { env: { ...process.env, TEMP: scratchDir, TMP: scratchDir } });
      if (/playwright-core not found|no Chrome\/Edge found/.test(result.stderr)) return t.skip('no playwright-core or Chrome here');
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /#acacac on #ffffff/, 'the faded #595959 is measured as #acacac, not at full strength');
      assert.match(result.stdout, /#cccccc on #ffffff/, 'the text revealed by scrolling is measured');
      assert.match(result.stdout, /hidden or zero-size text \(not judged\) 2;/, 'display:none text and text inside an opacity:0 ancestor');
      assert.doesNotMatch(result.stdout, / 1:1 /, 'no invented 1:1 failure for the inactive slide');
      assert.match(result.stdout, /2\.1[67]:1 < WCAG AA 3:1 \(large text\)/, 'a faded element with its own background fades as one group');
    } finally {
      server.stop();
    }
  });

  // ---- text_health.py ---------------------------------------------------------------------------------------------

  const MOJIBAKE_TEXT = 'caf\u00c3\u00a9\n';

  test('text_health --ext accepts the space form and the = form, and skips only .git and node_modules', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const folder = makeFolder('ext');
    const mixedEndings = 'a\r\nb\n';
    for (const file of ['a.md', 'b.txt', '.github/c.md', 'node_modules/d.md', '.git/e.md']) {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), mixedEndings);
    }
    for (const extArgs of [['--ext', '.md'], ['--ext=.md']]) {
      const output = runPython([TEXT_HEALTH, folder, ...extArgs]).stdout;
      assert.match(output, /a\.md/, extArgs.join(' '));
      assert.doesNotMatch(output, /b\.txt/, `${extArgs.join(' ')}: the filter applies`);
      assert.match(output, /\.github[\\/]c\.md/, '.github is checked');
      assert.doesNotMatch(output, /node_modules/, 'node_modules is skipped');
      assert.doesNotMatch(output, /[\\/]\.git[\\/]e\.md/, '.git is skipped');
    }
  });

  test('text_health --staged checks staged names with spaces and non-ASCII, and fails on an empty staged file', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const repo = makeFolder('staged');
    const git = (...args) => run('git', args, { cwd: repo });
    assert.equal(git('init', '-q').status, 0);
    const names = ['has space.md', 'h\u00e9llo \u00fcn\u00ef.md'];
    for (const name of names) fs.writeFileSync(path.join(repo, name), MOJIBAKE_TEXT);
    assert.equal(git('add', '--', ...names).status, 0);
    const result = runPython([TEXT_HEALTH, '--staged'], { cwd: repo });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    for (const name of names) assert.match(result.stdout, new RegExp(`BAD .*${name.replace('.', '\\.')}`), name);

    fs.writeFileSync(path.join(repo, 'empty.md'), '');
    assert.equal(git('reset', '-q').status, 0);
    assert.equal(git('add', '--', 'empty.md').status, 0);
    const emptyResult = runPython([TEXT_HEALTH, '--staged'], { cwd: repo });
    assert.equal(emptyResult.status, 0, `an empty staged file (.gitkeep) is ok: ${emptyResult.stdout}`);
    assert.doesNotMatch(emptyResult.stdout, /BAD/);
  });

  test('text_health exits 2 for a missing path and for no path at all, and prints one total line', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const missing = runPython([TEXT_HEALTH, path.join(scratchDir, 'no-such-folder')]);
    assert.equal(missing.status, 2, missing.stdout + missing.stderr);
    assert.match(missing.stderr, /path does not exist/);
    const nothing = runPython([TEXT_HEALTH]);
    assert.equal(nothing.status, 2, nothing.stdout + nothing.stderr);
    const folder = makeFolder('health-clean');
    fs.writeFileSync(path.join(folder, 'a.md'), 'fine\n');
    const clean = runPython([TEXT_HEALTH, folder]);
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.equal(clean.stdout.trim(), 'checked 1 text files, 0 with problems', 'no per-file line without --verbose');
    assert.match(runPython([TEXT_HEALTH, folder, '--verbose']).stdout, /^ok {2}LF {3}.*a\.md/m);
  });

  test('text_health skips binary files and build folders, and does not flag its own skill folder', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const folder = makeFolder('health-binary');
    fs.writeFileSync(path.join(folder, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]));
    fs.writeFileSync(path.join(folder, 'a.md'), 'fine\n');
    for (const skipped of ['dist', 'build', '.next']) {
      fs.mkdirSync(path.join(folder, skipped));
      fs.writeFileSync(path.join(folder, skipped, 'bad.txt'), 'a\r\nb\n');
    }
    const result = runPython([TEXT_HEALTH, folder]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim(), 'checked 1 text files, 0 with problems, 1 binary skipped');
    const ownFolder = runPython([TEXT_HEALTH, path.dirname(path.dirname(TEXT_HEALTH))]);
    assert.equal(ownFolder.status, 0, ownFolder.stdout + ownFolder.stderr);
  });

  test('text_health --staged looks only at the staged files under the given paths', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const repo = makeFolder('staged-paths');
    const git = (...args) => run('git', args, { cwd: repo });
    assert.equal(git('init', '-q').status, 0);
    fs.mkdirSync(path.join(repo, 'src'));
    fs.mkdirSync(path.join(repo, 'docs'));
    fs.writeFileSync(path.join(repo, 'src', 'bad.md'), MOJIBAKE_TEXT);
    fs.writeFileSync(path.join(repo, 'docs', 'good.md'), 'fine\n');
    assert.equal(git('add', '-A').status, 0);
    assert.equal(runPython([TEXT_HEALTH, '--staged'], { cwd: repo }).status, 1);
    const docsOnly = runPython([TEXT_HEALTH, '--staged', 'docs'], { cwd: repo });
    assert.equal(docsOnly.status, 0, docsOnly.stdout + docsOnly.stderr);
    assert.equal(docsOnly.stdout.trim(), 'checked 1 text files, 0 with problems');
  });

  // ---- gdrive_tree.py ---------------------------------------------------------------------------------------------

  test('gdrive_tree turns remote titles into one safe path component', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(GDRIVE_TREE_DIR)})`,
      'import gdrive_tree',
      'titles = json.loads(sys.stdin.read())',
      'print(json.dumps([gdrive_tree.safe_component(title) for title in titles]))',
    ].join('\n');
    const titles = ['..', '.', 'a/b', 'a\\b', '..\\..\\evil', 'CON', 'nul.txt', 'COM1', 'lpt9', 'x:y*z?"<>|', 'ctl\u0001\u001fname', ' trailing. ', '', 'Photo 01.jpg'];
    const result = runPython(['-c', script], { input: JSON.stringify(titles) });
    assert.equal(result.status, 0, result.stderr);
    const safe = JSON.parse(result.stdout);
    assert.equal(safe.length, titles.length);
    const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
    safe.forEach((name, index) => {
      const label = JSON.stringify(titles[index]);
      assert.doesNotMatch(name, /[/\\:*?"<>|\u0000-\u001f]/, label);
      assert.doesNotMatch(name, /^[. ]|[. ]$/, `${label} has no leading or trailing dot or space`);
      assert.doesNotMatch(name, reserved, `${label} is no device name`);
      assert.ok(name.length > 0, label);
    });
    assert.equal(safe.at(-1), 'Photo 01.jpg', 'a normal title is kept');
  });

  // Runs gdrive_tree's main() with fetch() returning one fixed page per folder id; entries are [id, link kind, title].
  function runGdriveTree(pages, extraArguments = []) {
    const entry = ([id, kind, title]) => `<div class="flip-entry" id="entry-${id}"><a href="https://drive.google.com/${kind}/${id}/view"><div class="flip-entry-title">${title}</div></a></div>`;
    const rendered = Object.fromEntries(Object.entries(pages).map(([id, entries]) => [id, entries.map(entry).join('')]));
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(GDRIVE_TREE_DIR)})`,
      'import gdrive_tree',
      'given = json.loads(sys.stdin.read())',
      'gdrive_tree.fetch = lambda folder_id: given["pages"].get(folder_id, "")',
      'gdrive_tree.time.sleep = lambda seconds: None',
      'sys.argv = ["gdrive_tree.py", "top"] + given["arguments"]',
      'gdrive_tree.main()',
    ].join('\n');
    return runPython(['-c', script], { input: JSON.stringify({ pages: rendered, arguments: extraArguments }) });
  }

  test('gdrive_tree gives files with the same path different paths, and warns about an empty or too deep folder', (t) => {
    if (!pythonPath) return t.skip('python is not available');
    const duplicates = runGdriveTree({ top: [['AAAAAA111', 'file/d', 'Same.fbx'], ['BBBBBB222', 'file/d', 'Same.fbx'], ['CCCCCC333', 'file/d', 'same.FBX'], ['DDDDDD444', 'file/d', 'a/b'], ['EEEEEE555', 'file/d', 'a_b']] });
    assert.equal(duplicates.status, 0, duplicates.stderr);
    const paths = duplicates.stdout.trim().split('\n').map((line) => line.split('\t')[0]);
    assert.equal(paths.length, 5);
    assert.equal(new Set(paths.map((entryPath) => entryPath.toLowerCase())).size, 5, `unique paths: ${paths}`);
    assert.deepEqual(paths.slice(0, 2), ['Same.fbx', 'Same~BBBBBB.fbx']);

    const empty = runGdriveTree({ top: [] });
    assert.equal(empty.status, 3, empty.stdout + empty.stderr);
    assert.match(empty.stderr, /no file found/);

    const deep = runGdriveTree({ top: [['F1', 'drive/folders', 'one']], F1: [['F2', 'drive/folders', 'two']], F2: [['FILE1', 'file/d', 'x.txt']] }, ['--max-depth', '1']);
    assert.match(deep.stderr, /--max-depth 1 reached, skipped folder one\/two\//);
  });

  // ---- verdict.sh and repeat_run.sh -------------------------------------------------------------------------------

  function verdict(t, args) {
    if (!bashPath) return t.skip('bash is not available');
    return run(bashPath, [VERDICT, ...args], { env: { ...process.env, TMPDIR: scratchDir } });
  }

  test('verdict.sh fails a run that exits 0 but ran 0 tests, unless -z', (t) => {
    for (const line of ['# tests 0', 'Ran 0 tests in 0.000s', 'collected 0 items', 'No tests found', 'Tests:       0 total']) {
      const result = verdict(t, ['--', 'echo', line]);
      if (!result) return;
      assert.equal(result.status, 1, `${line}: ${result.stdout}`);
      assert.match(result.stdout, /VERDICT FAIL .*0 tests/);
    }
    const allowed = verdict(t, ['-z', '--', 'echo', '# tests 0']);
    assert.equal(allowed.status, 0, allowed.stdout);
  });

  test('verdict.sh keeps passing runs that ran tests and keeps -p and -e working', (t) => {
    const passing = verdict(t, ['--', 'echo', '# tests 12']);
    if (!passing) return;
    assert.equal(passing.status, 0, passing.stdout);
    assert.equal(verdict(t, ['--', 'echo', '10 passed in 1s']).status, 0, '10 is not 0');
    assert.equal(verdict(t, ['--', 'echo', 'test result: ok. 0 passed; 0 failed']).status, 0, 'cargo targets without tests');
    const goPackages = 'ok  example.com/a 0.2s\nok  example.com/b 0.01s [no tests to run]';
    assert.equal(verdict(t, ['--', 'printf', '%s\\n', goPackages]).status, 0, 'go test -run: packages without a match');
    assert.equal(verdict(t, ['-p', '^ok$', '--', 'echo', 'ok']).status, 0);
    assert.equal(verdict(t, ['-p', '^ok$', '--', 'echo', 'nope']).status, 1);
    assert.equal(verdict(t, ['-e', 'boom', '--', 'echo', 'boom']).status, 1);
    assert.equal(verdict(t, ['--', 'false']).status, 1);
  });

  // R5-12: a run over several packages prints "0 passed" or "no tests" for an empty one and a positive count for the rest.
  test('verdict.sh passes a run whose empty package prints 0 passed next to a positive pass count, and still fails a real zero', (t) => {
    const mixed = verdict(t, ['--', 'printf', '%s\\n', 'pkg a: 0 passed\npkg b: 12 passed']);
    if (!mixed) return;
    assert.equal(mixed.status, 0, mixed.stdout);
    const noTestIsAvailable = verdict(t, ['--', 'printf', '%s\\n', 'No test is available in x.dll\nPassed: 20']);
    assert.equal(noTestIsAvailable.status, 0, noTestIsAvailable.stdout);
    assert.equal(verdict(t, ['--', 'printf', '%s\\n', '# tests 0\n# pass 0']).status, 1, 'node --test with no tests');
    assert.equal(verdict(t, ['--', 'printf', '%s\\n', 'pkg a: 0 passed\npkg b: 0 passed']).status, 1, 'zero everywhere');
  });

  // R5-13 and R5-11: the default log is in this client's <temp>/logs, and the ANSI-stripped copy is removed.
  test('verdict.sh logs under <temp>/<client>/logs by default and leaves no .clean copy', (t) => {
    const logsFolder = path.join(scratchDir, target.tempName, 'logs');
    const logCount = () => (fs.existsSync(logsFolder) ? fs.readdirSync(logsFolder).filter((name) => /^verdict\..*\.log$/.test(name)).length : 0);
    const logsBefore = logCount();
    const result = verdict(t, ['--', 'echo', '12 passed']);
    if (!result) return;
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /logs[\\/]verdict\.[A-Za-z0-9]+\.log/);
    assert.equal(logCount(), logsBefore + 1);
    assert.deepEqual(fs.readdirSync(logsFolder).filter((name) => name.endsWith('.clean')), []);
  });

  test('repeat_run.sh leaves no noise copy or child process of it running', (t) => {
    if (!bashPath) return t.skip('bash is not available');
    const folder = makeFolder('repeat');
    const pidFolder = path.join(folder, 'pids');
    fs.mkdirSync(pidFolder);
    // A native child (node) that outlives a plain kill of its parent shell, recording its own pid.
    const sleeper = path.join(folder, 'sleeper.mjs');
    fs.writeFileSync(sleeper, [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      `fs.writeFileSync(path.join(${JSON.stringify(pidFolder)}, String(process.pid)), '');`,
      'setTimeout(() => {}, 60000);',
    ].join('\n'));
    const nodeCommand = `node ${JSON.stringify(sleeper.replaceAll('\\', '/'))} & wait`;
    const started = Date.now();
    const result = run(bashPath, [REPEAT_RUN, '1', '-P', '1', '--', 'bash', '-c', nodeCommand], {
      env: { ...process.env, TMPDIR: folder, VERDICT_TIMEOUT: String(NOISE_TIMEOUT_SECONDS) },
    });
    const recorded = fs.readdirSync(pidFolder).map(Number);
    const survivors = recorded.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    survivors.forEach((pid) => { try { process.kill(pid); } catch { /* already gone */ } }); // clean up what the test started
    // -P 1: the measured run and one noise copy; the noise copy is the one this test is about
    assert.equal(recorded.length, 2, `the measured run and the noise copy did not both record a pid within ${NOISE_TIMEOUT_SECONDS} s: ${result.stdout}${result.stderr}`);
    assert.deepEqual(survivors, [], 'no sleeper survived');
    assert.ok(Date.now() - started < 45000, 'the run ended without waiting for the 60 s sleepers');
  });
});

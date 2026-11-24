// Runs a page's in-browser self-test in headless Chromium and prints one JSON summary. Usage:
//   node {{agents:config-dir}}/scripts/browser-gate.mjs --url <url> --ready "<js expr>" --run "<js expr, may return a promise>"
//     [--summary "<js fn(results) -> {total, pass, failures:[{name, detail}]}>"] [--viewport 1280x720] [--timeout <s>]
// --ready is polled in the page until truthy; --run is then evaluated in the page; without --summary its result must be an
// array of {name, pass, detail}. Dialogs are accepted. --timeout (default 60 s) covers load, ready and run together; the
// summary function runs in this process. Exit: 0 everything passed, 1 a failure, a timeout or a throw inside --run,
// 2 usage error. Uncaught page errors are listed under pageErrors (first 10) with their number in pageErrorCount, but
// they do not fail the gate: the self-test result decides.
// The browser always closes in finally (also on timeout, Ctrl+C and SIGTERM); a close that takes longer than 10 s is
// followed by killing that browser process (the one this script started, by its handle). TEMP/TMP point to
// <temp>/{{agents:temp-name}}/browser-profiles, created first, so Chromium's profile folders never land anywhere else; a TEMP that
// already ends in browser-profiles is used as it is.
// Playwright is not a dependency of this repo: it is found, in order, at $PLAYWRIGHT_CORE_DIR or $PLAYWRIGHT_CORE (the
// playwright-core folder, the name the Playwright skills use too; used alone when set), from the current folder, in `npm root -g`, then in the npx cache. A candidate counts only
// when the headless shell of the Chromium revision it wants is installed under %PLAYWRIGHT_BROWSERS_PATH% (default
// %LOCALAPPDATA%\ms-playwright); a headless launch needs it, the full Chromium alone is not enough.
// When none qualifies the gate fails with stage "playwright" and installs nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const SIGINT_EXIT_CODE = 130;
const DEFAULT_TIMEOUT_SECONDS = 60;
const DEFAULT_VIEWPORT = '1280x720';
const READY_POLL_MS = 100;
const DETAIL_MAX_CHARS = 200;
const PAGE_ERRORS_MAX = 10;
const EXIT_FALLBACK_MS = 5000;
const CLOSE_TIMEOUT_MS = 10000;
const PROFILES_FOLDER_NAME = 'browser-profiles';
const USAGE_TEXT = 'usage: node browser-gate.mjs --url <url> --ready "<js expr>" --run "<js expr>" '
  + '[--summary "<js fn>"] [--viewport 1280x720] [--timeout <seconds>]';

// A failed stage of the gate (usage, playwright, load, ready, run, summary) with its message.
class GateError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}

function short(value) {
  const text = String(value ?? '');
  return text.length > DETAIL_MAX_CHARS ? `${text.slice(0, DETAIL_MAX_CHARS)}...` : text;
}

function parseArgs(argv) {
  const options = { viewport: DEFAULT_VIEWPORT, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS };
  const valueFlags = { '--url': 'url', '--ready': 'ready', '--run': 'run', '--summary': 'summary', '--viewport': 'viewport', '--timeout': 'timeoutSeconds' };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (!valueFlags[flag] || index + 1 >= argv.length) throw new GateError('usage', `unknown option or missing value: ${flag}. ${USAGE_TEXT}`);
    options[valueFlags[flag]] = argv[++index];
  }
  for (const required of ['url', 'ready', 'run']) {
    if (!options[required]) throw new GateError('usage', `missing --${required}. ${USAGE_TEXT}`);
  }
  const size = /^(\d+)x(\d+)$/.exec(options.viewport);
  if (!size) throw new GateError('usage', `--viewport must look like 1280x720, got ${options.viewport}`);
  options.viewportSize = { width: Number(size[1]), height: Number(size[2]) };
  options.timeoutSeconds = Number(options.timeoutSeconds);
  if (!(options.timeoutSeconds > 0)) throw new GateError('usage', '--timeout must be a positive number of seconds');
  return options;
}

function browsersRoot() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
}

// True when the headless shell of the Chromium revision the playwright-core folder wants is installed.
function hasMatchingBrowser(coreDir) {
  let browsers;
  try {
    browsers = JSON.parse(fs.readFileSync(path.join(coreDir, 'browsers.json'), 'utf8')).browsers;
  } catch {
    return false;
  }
  const headlessShell = browsers.find(entry => entry.name === 'chromium-headless-shell');
  return Boolean(headlessShell) && fs.existsSync(path.join(browsersRoot(), `chromium_headless_shell-${headlessShell.revision}`));
}

function globalNpmRoot() {
  // One command string: npm is a .cmd on Windows (needs the shell), and args next to shell: true are deprecated (DEP0190).
  const run = spawnSync('npm root -g', { shell: true, encoding: 'utf8', timeout: 30000 });
  return run.status === 0 ? run.stdout.trim() : null;
}

function npxCacheDirs() {
  const cacheRoots = [path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx'), path.join(os.homedir(), '.npm', '_npx')];
  const dirs = [];
  for (const cacheRoot of cacheRoots) {
    if (!fs.existsSync(cacheRoot)) continue;
    for (const entry of fs.readdirSync(cacheRoot)) {
      const coreDir = path.join(cacheRoot, entry, 'node_modules', 'playwright-core');
      if (fs.existsSync(coreDir)) dirs.push({ coreDir, modifiedMs: fs.statSync(coreDir).mtimeMs });
    }
  }
  return dirs.sort((first, second) => second.modifiedMs - first.modifiedMs).map(entry => entry.coreDir);
}

function* candidateDirs() {
  try {
    yield path.dirname(createRequire(path.join(process.cwd(), 'noop.js')).resolve('playwright-core/package.json'));
  } catch {
    // not installed for the current folder
  }
  const globalRoot = globalNpmRoot();
  if (globalRoot) yield path.join(globalRoot, 'playwright-core');
  yield* npxCacheDirs();
}

// The candidates in order, one at a time: the slow ones (npm root -g, the npx cache) run only when the earlier ones fail.
function findUsableDir(candidateSource) {
  const seen = [];
  for (const dir of candidateSource) {
    if (!fs.existsSync(dir)) continue;
    seen.push(dir);
    if (hasMatchingBrowser(dir)) return { usable: dir, candidates: seen };
  }
  return { usable: null, candidates: seen };
}

function loadChromium() {
  const explicitName = ['PLAYWRIGHT_CORE_DIR', 'PLAYWRIGHT_CORE'].find(name => process.env[name]);
  const explicit = explicitName ? process.env[explicitName] : '';
  if (explicit && !fs.existsSync(explicit)) throw new GateError('playwright', `${explicitName} ${explicit} does not exist`);
  const { usable, candidates } = findUsableDir(explicit ? [explicit] : candidateDirs());
  if (!usable) {
    const seen = candidates.length > 0 ? `found playwright-core at ${candidates.join(', ')} but no matching Chromium in ${browsersRoot()}` : 'no playwright-core found (current folder, npm root -g, npx cache)';
    throw new GateError('playwright', `${seen}. Install one (ask first): npx playwright install chromium, or set PLAYWRIGHT_CORE_DIR (or PLAYWRIGHT_CORE)`);
  }
  return createRequire(import.meta.url)(usable).chromium;
}

// Runs the promise-returning step against the shared deadline; the stage names the timeout.
async function withDeadline(stage, deadlineMs, step) {
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) throw new GateError(stage, `${stage} timed out`);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new GateError(stage, `${stage} timed out`)), remainingMs);
  });
  try {
    return await Promise.race([step(remainingMs), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function summarize(results, summaryFunction) {
  if (summaryFunction) {
    try {
      return new Function(`return (${summaryFunction});`)()(results);
    } catch (error) {
      throw new GateError('summary', `--summary failed: ${short(error.message)}`);
    }
  }
  if (!Array.isArray(results)) throw new GateError('summary', 'the run result is not an array of {name, pass, detail}; pass --summary');
  const failures = results.filter(entry => entry?.pass !== true).map(entry => ({ name: short(entry?.name), detail: short(entry?.detail) }));
  return { total: results.length, pass: results.length - failures.length, failures };
}

async function runInPage(page, options, pageErrors, countPageError) {
  const deadlineMs = Date.now() + options.timeoutSeconds * 1000;
  page.on('dialog', dialog => dialog.accept().catch(() => {}));
  page.on('pageerror', error => {
    countPageError();
    if (pageErrors.length < PAGE_ERRORS_MAX) pageErrors.push(short(error.message));
  });
  await withDeadline('load', deadlineMs, remainingMs => page.goto(options.url, { timeout: remainingMs })).catch(error => {
    throw error instanceof GateError ? error : new GateError('load', short(error.message));
  });
  await withDeadline('ready', deadlineMs, remainingMs => page.waitForFunction(options.ready, undefined, { timeout: remainingMs, polling: READY_POLL_MS }))
    .catch(error => {
      throw error instanceof GateError ? error : new GateError('ready', /Timeout/.test(error.message) ? 'ready timed out' : short(error.message));
    });
  const results = await withDeadline('run', deadlineMs, () => page.evaluate(`(${options.run})`)).catch(error => {
    throw error instanceof GateError ? error : new GateError('run', short(error.message));
  });
  return summarize(results, options.summary);
}

// Kept at module level so the signal handlers see the browser once it has launched.
let activeServer = null;

async function main() {
  const pageErrors = [];
  let pageErrorCount = 0;
  const startedMs = Date.now();
  let server = null;
  let outcome;
  try {
    const options = parseArgs(process.argv.slice(2));
    const chromium = loadChromium();
    // Chromium's profile folders go to os.tmpdir(): keep them in the browser-profiles folder, created first.
    const profilesDir = path.basename(os.tmpdir()) === PROFILES_FOLDER_NAME ? os.tmpdir() : path.join(os.tmpdir(), '{{agents:temp-name}}', PROFILES_FOLDER_NAME);
    fs.mkdirSync(profilesDir, { recursive: true });
    process.env.TEMP = profilesDir;
    process.env.TMP = profilesDir;
    process.once('SIGINT', closeAndExit);
    process.once('SIGTERM', closeAndExit);
    // A server handle gives the browser process itself, so a hung close can be followed by a kill of exactly that process.
    // host pinned: older Playwright copies listen on every address by default (firewall prompt, exposed browser).
    server = await chromium.launchServer({ headless: true, host: '127.0.0.1', env: { ...process.env, TEMP: profilesDir, TMP: profilesDir } });
    activeServer = server;
    const browser = await chromium.connect(server.wsEndpoint());
    // bypassCSP: --ready and --run are strings Playwright evaluates, which a page's CSP without 'unsafe-eval' refuses.
    const context = await browser.newContext({ viewport: options.viewportSize, bypassCSP: true });
    const page = await context.newPage();
    const summary = await runInPage(page, options, pageErrors, () => { pageErrorCount++; });
    const passed = summary.total > 0 && summary.pass === summary.total && (summary.failures || []).length === 0;
    outcome = { ok: passed, total: summary.total, pass: summary.pass, failures: summary.failures || [] };
    if (summary.total === 0) outcome.error = 'no tests ran';
  } catch (error) {
    const stage = error instanceof GateError ? error.stage : 'browser';
    outcome = { ok: false, stage, error: short(error.message) };
  } finally {
    await closeBrowser(server);
  }
  outcome.pageErrors = pageErrors;
  outcome.pageErrorCount = pageErrorCount;
  outcome.seconds = Math.round((Date.now() - startedMs) / 100) / 10;
  console.log(JSON.stringify(outcome));
  if (outcome.stage === 'usage') return USAGE_EXIT_CODE;
  return outcome.ok ? 0 : FAILED_EXIT_CODE;
}

// Closes the browser; when that takes longer than CLOSE_TIMEOUT_MS the browser process is killed.
async function closeBrowser(server) {
  if (!server) return;
  const closed = server.close().then(() => true, () => true);
  const timedOut = new Promise(resolve => setTimeout(() => resolve(false), CLOSE_TIMEOUT_MS).unref());
  if (await Promise.race([closed, timedOut])) return;
  await server.kill().catch(() => {});
}

// Ctrl+C or a stop request: close the browser first, then leave.
function closeAndExit() {
  closeBrowser(activeServer).finally(() => process.exit(SIGINT_EXIT_CODE));
}

process.exitCode = await main();
// A leftover handle must not keep the process alive after the summary.
setTimeout(() => process.exit(), EXIT_FALLBACK_MS).unref();

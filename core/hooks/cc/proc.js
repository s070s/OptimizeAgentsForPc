'use strict';
// The hook process: its time budget, its input and output, running other programs inside that budget, and main().
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const client = require('./client');
const paths = require('./paths');

const DEFAULT_RUN_TIMEOUT_MS = 30000;
// a big `git status` overflows node's default 1 MB buffer (ENOBUFS)
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// Each hook's timeout (script name plus mode flag), from client.json: run() ends child processes before the client
// would kill the hook, which lets the call through and can leave the children running. The hook-lib tests keep these
// equal to the client's own timeouts (its hook settings, or the timeouts of the plugin that runs the hooks).
// 'sweep.js --orphans' is started detached by --quick, so no client timeout applies; it is bounded all the same.
const HOOK_TIME_BUDGETS_MS = client.hookBudgetsMs;
// node start-up, output and exit after the last child ends
const BUDGET_MARGIN_MS = 2000;
// a child given less time than this could not do anything useful
const MIN_RUN_MS = 200;
let deadlineMs = Infinity;

// The hook's time ends `budgetMs` after this process started, less the margin.
function startTimeBudget(budgetMs) {
  const processStartMs = Date.now() - process.uptime() * 1000;
  deadlineMs = processStartMs + budgetMs - BUDGET_MARGIN_MS;
}

// An adapter that runs the hook as a child (Codex, Copilot) kills it at its own deadline, which can come before the
// table's budget (the later files of one edit event); it names that moment, in epoch milliseconds, in this variable,
// and the hook ends its children before it, so none is left running when the adapter kills the hook.
const ADAPTER_DEADLINE_VARIABLE = 'AGENT_HOOK_DEADLINE_MS';

function limitToAdapterDeadline() {
  const adapterDeadlineMs = Number(process.env[ADAPTER_DEADLINE_VARIABLE]);
  if (!Number.isFinite(adapterDeadlineMs) || adapterDeadlineMs <= 0) return;
  deadlineMs = Math.min(deadlineMs, adapterDeadlineMs - BUDGET_MARGIN_MS);
}

function remainingMs() {
  return deadlineMs - Date.now();
}

// 'sweep.js --report' for node sweep.js --report: the script name and its mode flags.
function budgetKey(argv) {
  const modes = argv.slice(2).filter(arg => arg.startsWith('--'));
  return [path.basename(argv[1] || ''), ...modes].join(' ');
}

function readInput() {
  let text = '';
  try {
    text = fs.readFileSync(0, 'utf8');
  } catch {
    text = '';
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.trim() === '') return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

// Optional fields are null when absent, never undefined.
function field(object, name) {
  if (!object || typeof object !== 'object') return null;
  return Object.prototype.hasOwnProperty.call(object, name) ? object[name] : null;
}

function writeOut(text) {
  fs.writeSync(1, text);
}

function writeErr(text) {
  fs.writeSync(2, text);
}

// hooks.log is renamed to hooks.log.1 (replacing the old one) once it is over this size
const MAX_LOG_BYTES = 5 * 1024 * 1024;

// The log is first renamed to a name only this process uses, and its size is checked there: a hook that saw the old size
// while another hook had already rotated would otherwise rename the new, small log over the archive.
function rotateLog() {
  try {
    if (fs.statSync(paths.LOG_FILE).size <= MAX_LOG_BYTES) return;
  } catch {
    return; // no log yet
  }
  const claimedFile = `${paths.LOG_FILE}.${process.pid}.rotating`;
  try {
    fs.renameSync(paths.LOG_FILE, claimedFile);
  } catch {
    return; // another hook rotated it first; the append below goes on
  }
  try {
    if (fs.statSync(claimedFile).size > MAX_LOG_BYTES) {
      fs.renameSync(claimedFile, `${paths.LOG_FILE}.1`);
      return;
    }
    // the log was already rotated: this is the new one, so its lines go back
    fs.appendFileSync(paths.LOG_FILE, fs.readFileSync(claimedFile));
    fs.rmSync(claimedFile, { force: true });
  } catch {
    // logging must never break a hook
  }
}

function log(hookName, message) {
  try {
    paths.ensureTempDir();
    rotateLog();
    fs.appendFileSync(paths.LOG_FILE, `${new Date().toISOString()} ${hookName}: ${message}\n`);
  } catch {
    // logging must never break a hook
  }
}

function block(hookName, rule, replacement) {
  writeErr(`hook ${hookName}: ${rule}. Use: ${replacement}.\n`);
  process.exit(2);
}

// cmd expands %NAME% even inside quotes; a % outside them, escaped with ^, reaches the program as a plain %
// ("100"^%"" is 100%), and the % never pairs with another into a variable name.
function quoteForCmd(argument) {
  if (argument === '') return '""'; // an empty argument would vanish from the command line and shift the ones after it
  if (!/[\s"&|<>^()%]/.test(argument)) return argument;
  // backslashes before the closing quote are doubled, or the program reads the last one as an escaped quote
  const withDoubledTrailingBackslashes = argument.replace(/(\\+)$/, '$1$1');
  return `"${withDoubledTrailingBackslashes.replace(/"/g, '""').replace(/%/g, '"^%"')}"`;
}

// A .cmd/.bat tool needs a shell, and ending a shell at a timeout ends only its cmd.exe: the program it started runs on,
// and `taskkill /T` cannot follow a parent that is gone (Windows keeps no usable parent link, and a search for orphans
// is too slow on a loaded PC). So the tree must be ended with `taskkill /T /F` while cmd.exe still lives, by whoever
// owns the timeout. A helper process cannot own it: node puts every child it spawns in a job object that ends them when
// that node process ends, while the programs cmd.exe starts are not in it. A helper that reaches its timer late on a
// loaded PC is ended by run()'s own timeout first, which ends its cmd.exe too and leaves the tool's child running
// (measured 2026-11-24 with a node supervisor: 4 of 28 loaded test runs).
// So a worker thread of the hook spawns the shell and hands its PID over through shared memory at once, and the hook's
// main thread, the only clock, waits for the result and ends the tree at the timeout. The worker costs less than the
// node start-up the supervisor did (the PID arrives about 110 ms after the call on a fully loaded PC here).
// Accepted: a grandchild that cmd.exe starts after taskkill took its snapshot of the tree survives, and so does the tree
// of a shell whose spawn call has not returned TREE_END_MS after the timeout, and a program the shell left running in
// the background after the shell itself exited (`start /b`: its parent is gone, so taskkill /T cannot find it).
// The runner's state (set by the worker; CANCELLED by run() when its timeout comes before the worker spawned anything)
// and the shell's PID, in the shared memory cells RUNNER_CELLS.
const RUNNER_STATES = { WAITING: 0, SPAWNING: 1, RUNNING: 2, OVERFLOW: 3, DONE: 4, CANCELLED: 5 };
const RUNNER_CELLS = { STATE: 0, PID: 1 };
// After the timeout or too much output: time to get the shell's PID, start taskkill and collect what the tool wrote.
// It comes out of the hook's BUDGET_MARGIN_MS.
const TREE_END_MS = 1000;

// The worker thread's code, run from its source text (so it uses only what it requires itself): spawns the shell unless
// run() gave up first, publishes its PID, collects its output up to the limit and posts a spawnSync-shaped result.
function shellRunner() {
  const { workerData } = require('worker_threads');
  const { spawn } = require('child_process');
  const { shared, port, commandLine, shellOptions, maxBytes, STATES, CELLS } = workerData;
  const cells = new Int32Array(shared);
  const setState = state => {
    Atomics.store(cells, CELLS.STATE, state);
    Atomics.notify(cells, CELLS.STATE);
  };
  let isFinished = false;
  const finish = result => {
    if (isFinished) return;
    isFinished = true;
    port.postMessage(result);
    port.close();
    setState(STATES.DONE);
  };
  // run()'s main thread cannot see a worker's 'error' event while it waits, so a throw here would leave it waiting for
  // the whole timeout
  process.on('uncaughtException', () => finish({ status: null, stdout: '', stderr: '', error: { code: 'ERR_RUNNER' } }));
  if (Atomics.compareExchange(cells, CELLS.STATE, STATES.WAITING, STATES.SPAWNING) !== STATES.WAITING) {
    port.close();
    return; // run()'s timeout came first
  }
  let child;
  try {
    child = spawn(commandLine, { ...shellOptions, stdio: 'pipe' });
  } catch (error) {
    finish({ status: null, stdout: '', stderr: '', error: { code: error.code || 'ERR_SPAWN' } });
    return;
  }
  Atomics.store(cells, CELLS.PID, child.pid || 0);
  // a program the shell started in the background can hold the output open after the shell exits: the shell's PID can
  // then be reused by another program, which taskkill /T /F must never hit
  child.on('exit', () => Atomics.store(cells, CELLS.PID, 0));
  setState(STATES.RUNNING);
  const chunks = { stdout: [], stderr: [] };
  const sizes = { stdout: 0, stderr: 0 };
  let errorCode = null;
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', chunk => {
      if (errorCode === 'ENOBUFS') return;
      chunks[name].push(chunk);
      sizes[name] += chunk.length;
      if (sizes[name] <= maxBytes) return;
      errorCode = 'ENOBUFS'; // run() ends the tree, as spawnSync's maxBuffer would
      setState(STATES.OVERFLOW);
    });
  }
  child.stdin.on('error', () => {}); // a tool that exits at once closes its end first
  child.stdin.end();
  child.on('error', error => {
    errorCode = errorCode || error.code;
  });
  child.on('close', status => finish({
    status: errorCode ? null : status,
    stdout: Buffer.concat(chunks.stdout).toString('utf8'),
    stderr: Buffer.concat(chunks.stderr).toString('utf8'),
    error: errorCode ? { code: errorCode } : null,
  }));
}

// Blocks until the runner's state passes isWanted or the deadline passes; returns the state it saw last.
function waitForRunner(cells, isWanted, deadlineMs) {
  for (;;) {
    const state = Atomics.load(cells, RUNNER_CELLS.STATE);
    const leftMs = deadlineMs - Date.now();
    if (isWanted(state) || leftMs <= 0) return state;
    Atomics.wait(cells, RUNNER_CELLS.STATE, state, leftMs);
  }
}

// taskkill runs detached, outside the hook's job object, so it finishes even when the hook exits before it does.
function endProcessTree(pid) {
  const killer = childProcess.spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { detached: true, stdio: 'ignore', windowsHide: true });
  killer.on('error', () => {}); // no taskkill: nothing more can be done
  killer.unref();
}

function takeRunnerResult(port) {
  const { receiveMessageOnPort } = require('worker_threads');
  const received = receiveMessageOnPort(port);
  return received ? received.message : { status: null, stdout: '', stderr: '', error: { code: 'ERR_RUNNER' } };
}

// The timeout or the output limit was reached after the worker began to spawn: ends the shell's tree and returns what
// it wrote, with errorCode as the error.
function endShellTree(cells, port, errorCode) {
  const endByMs = Date.now() + TREE_END_MS;
  const started = waitForRunner(cells, state => state !== RUNNER_STATES.SPAWNING, endByMs);
  if (started === RUNNER_STATES.DONE) return takeRunnerResult(port); // it ended on its own meanwhile
  const pid = Atomics.load(cells, RUNNER_CELLS.PID);
  if (started !== RUNNER_STATES.SPAWNING && pid > 0) endProcessTree(pid);
  const ended = waitForRunner(cells, state => state === RUNNER_STATES.DONE, endByMs);
  const partial = ended === RUNNER_STATES.DONE ? takeRunnerResult(port) : { stdout: '', stderr: '' };
  return { status: null, stdout: partial.stdout, stderr: partial.stderr, error: { code: errorCode } };
}

// Runs a shell command line in a worker thread (see RUNNER_STATES) within spawnOptions.timeout; returns a
// spawnSync-shaped result.
function runShellInWorker(commandLine, spawnOptions) {
  const { MessageChannel, Worker } = require('worker_threads'); // only .cmd runs need it, so the other hooks skip the load
  const deadlineMs = Date.now() + spawnOptions.timeout;
  const shared = new SharedArrayBuffer(Object.keys(RUNNER_CELLS).length * Int32Array.BYTES_PER_ELEMENT);
  const cells = new Int32Array(shared);
  const { port1, port2 } = new MessageChannel();
  // the shell is named here: a worker's process.env is case-sensitive, so node would not find ComSpec there and would
  // start whichever cmd.exe comes first on PATH
  const shell = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const shellOptions = { cwd: spawnOptions.cwd, env: { ...spawnOptions.env }, windowsHide: true, shell };
  const worker = new Worker(`(${shellRunner})()`, {
    eval: true,
    workerData: { shared, port: port2, commandLine, shellOptions, maxBytes: spawnOptions.maxBuffer, STATES: RUNNER_STATES, CELLS: RUNNER_CELLS },
    transferList: [port2],
  });
  worker.on('error', () => {}); // a crashed worker never reports DONE, so the timeout path handles it
  worker.unref();
  try {
    const state = waitForRunner(cells, current => current === RUNNER_STATES.DONE || current === RUNNER_STATES.OVERFLOW, deadlineMs);
    if (state === RUNNER_STATES.DONE) return takeRunnerResult(port1);
    const wasWaiting = Atomics.compareExchange(cells, RUNNER_CELLS.STATE, RUNNER_STATES.WAITING, RUNNER_STATES.CANCELLED);
    if (wasWaiting === RUNNER_STATES.WAITING) return { status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } };
    return endShellTree(cells, port1, state === RUNNER_STATES.OVERFLOW ? 'ENOBUFS' : 'ETIMEDOUT');
  } finally {
    worker.terminate();
    port1.close();
  }
}

// Runs a program without a shell; .cmd/.bat files need one, so they get quoted arguments and, on Windows, a worker
// thread that runs the shell while run() owns the timeout (see runShellInWorker); a plain shell: true elsewhere.
// The timeout never reaches past the hook's own (see HOOK_TIME_BUDGETS_MS); without time left nothing runs.
function run(command, args, options = {}) {
  // spawnSync takes whole milliseconds only
  const timeout = Math.floor(Math.min(options.timeout || DEFAULT_RUN_TIMEOUT_MS, remainingMs()));
  if (timeout < MIN_RUN_MS) return { status: -1, stdout: '', stderr: 'no time left in the hook\'s timeout' };
  const spawnOptions = {
    encoding: 'utf8',
    timeout,
    maxBuffer: MAX_OUTPUT_BYTES,
    cwd: options.cwd,
    env: options.env || process.env,
    windowsHide: true,
  };
  const isBatchFile = /\.(cmd|bat)$/i.test(command);
  if (!isBatchFile) return toRunResult(childProcess.spawnSync(command === 'git' ? realGitCommand() : command, args, spawnOptions));
  const commandLine = [command, ...args].map(quoteForCmd).join(' ');
  if (process.platform !== 'win32') return toRunResult(childProcess.spawnSync(commandLine, { ...spawnOptions, shell: true }));
  return toRunResult(runShellInWorker(commandLine, spawnOptions));
}

// errorCode: spawnSync's error code (ETIMEDOUT, ENOENT, ...) when the program did not run to its end, else undefined.
function toRunResult(result) {
  return {
    status: result.status === null ? -1 : result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    errorCode: result.error ? result.error.code : undefined,
  };
}

// Git for Windows puts a small git.exe in <git>\cmd (and <git>\bin) that starts the real one from <git>\<mingw64|ucrt64|clangarm64>\bin
// as its child; spawnSync's timeout ends only the wrapper, and the real git (with whatever it started) keeps running.
const GIT_TOOL_FOLDERS = ['mingw64', 'ucrt64', 'clangarm64'];
let realGitLookup = null; // { pathText, command } for the PATH it was found with

// The git to run: the real git.exe behind Git's cmd\git.exe wrapper, else plain 'git'.
function realGitCommand() {
  if (process.platform !== 'win32') return 'git';
  const pathText = process.env.PATH || process.env.Path || '';
  if (!realGitLookup || realGitLookup.pathText !== pathText) realGitLookup = { pathText, command: findRealGit() };
  return realGitLookup.command;
}

// <git>\cmd\git.exe and <git>\bin\git.exe are the same wrapper; <git>\bin is told from the real <git>\mingw64\bin by the
// <git>\usr\bin folder next to it.
function isGitWrapper(gitExe) {
  const folderName = path.basename(path.dirname(gitExe)).toLowerCase();
  if (folderName === 'cmd') return true;
  return folderName === 'bin' && fs.existsSync(path.join(path.dirname(path.dirname(gitExe)), 'usr', 'bin'));
}

function findRealGit() {
  const found = resolveCommand('git');
  if (!found || !isGitWrapper(found)) return 'git';
  const gitRoot = path.dirname(path.dirname(found));
  const candidates = GIT_TOOL_FOLDERS.map(folder => path.join(gitRoot, folder, 'bin', 'git.exe'));
  return candidates.find(candidate => fs.existsSync(candidate)) || 'git';
}

// On Windows only these programs start: a script without an extension (or an x.js) earlier on PATH would win over a
// later x.exe and then fail to start.
const WINDOWS_PROGRAM_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd'];

// A Store app execution alias (WindowsApps\pwsh.exe) is a reparse point that statSync refuses with EACCES or UNKNOWN,
// though it starts fine.
function isProgramFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch (error) {
    if (error.code !== 'EACCES' && error.code !== 'UNKNOWN') return false;
  }
  try {
    return !fs.lstatSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

// Finds an executable on PATH the way a shell would; null when it does not resolve.
function resolveCommand(name) {
  const pathText = process.env.PATH || process.env.Path || '';
  const directories = pathText.split(path.delimiter).filter(Boolean);
  let extensions = [''];
  if (process.platform === 'win32') {
    const hasProgramExtension = WINDOWS_PROGRAM_EXTENSIONS.includes(path.extname(name).toLowerCase());
    extensions = hasProgramExtension ? [...WINDOWS_PROGRAM_EXTENSIONS, ''] : WINDOWS_PROGRAM_EXTENSIONS;
  }
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      if (isProgramFile(candidate)) return candidate;
    }
  }
  return null;
}

// Why a run() result is no success, in a few words for a log line (lib.run reports a timeout and a program that could
// not start alike, as status -1; errorCode tells them apart).
function describeRunFailure(result) {
  if (result.errorCode === 'ETIMEDOUT') return 'timeout';
  if (result.errorCode) return `error ${result.errorCode}`;
  if (result.status === -1) return 'timeout or no time left';
  return result.status === 0 ? 'empty output' : `exit ${result.status}`;
}

const GIT_EXEC_PATH_TIMEOUT_MS = 3000;

// Git's own bash on Windows, never a bare `bash` (on a PC with WSL that is System32\bash.exe, which runs Linux): the
// first existing of the profile's gitBash, this client's environment variables, the bash next to the git on PATH
// (git --exec-path is <git>\<mingw64|ucrt64|clangarm64>\libexec\git-core) and Git's default install folder. Null when there is none.
function findGitBash() {
  const profile = paths.readPcProfile();
  const fromEnvironment = client.gitBashEnv.map(name => process.env[name]);
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const defaultPath = path.join(programFiles, 'Git', 'bin', 'bash.exe');
  const fixed = [profile && profile.gitBash, ...fromEnvironment].find(candidate => candidate && fs.existsSync(candidate));
  if (fixed) return fixed;
  const execPath = run('git', ['--exec-path'], { timeout: GIT_EXEC_PATH_TIMEOUT_MS }).stdout.trim();
  const besideGit = execPath ? path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe') : '';
  return [besideGit, defaultPath].find(candidate => candidate && fs.existsSync(candidate)) || null;
}

// A module that cannot be found or parsed: the install is partial, and rephrasing the command cannot help.
function isBrokenInstall(error) {
  return Boolean(error) && (error.code === 'MODULE_NOT_FOUND' || error instanceof SyntaxError);
}

// The note on busy orphaned processes for the session-start line (sweep.js) and the prompt note
// (user-prompt-submit.js): the first few reports; every one is in hooks.log already.
const REPORTED_IN_LINE = 3;

function formatBusyReports(reports) {
  const more = reports.length > REPORTED_IN_LINE ? `; ${reports.length - REPORTED_IN_LINE} more in hooks.log` : '';
  return `${paths.BUSY_ORPHANS_NOTE}: ${reports.slice(0, REPORTED_IN_LINE).join('; ')}${more}`;
}

// Runs a hook body; any error is logged. The hook then exits 0 (fail open), or, with `failClosed` (the guards that
// refuse a call), refuses with exit 2 so that a crash never lets the call through.
function main(hookName, handler, options = {}) {
  try {
    const budgetMs = HOOK_TIME_BUDGETS_MS[budgetKey(process.argv)];
    if (budgetMs) startTimeBudget(budgetMs);
    limitToAdapterDeadline();
    handler(readInput());
    process.exit(0);
  } catch (error) {
    log(hookName, `error: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    if (options.failClosed) {
      try {
        if (isBrokenInstall(error)) {
          block(hookName, `hooks folder incomplete or unusable (${error.message}), so the guard refuses this to stay safe`, 'reinstall this client');
        }
        block(hookName, 'the guard hit an internal error, so it refuses this to stay safe', 'rephrase or split the command');
      } catch {
        process.exit(2); // a block() that throws (a closed stderr) must still refuse, never end in exit 1
      }
    }
    process.exit(0);
  }
}

module.exports = {
  HOOK_TIME_BUDGETS_MS,
  block,
  describeRunFailure,
  field,
  findGitBash,
  formatBusyReports,
  log,
  main,
  quoteForCmd,
  readInput,
  remainingMs,
  resolveCommand,
  run,
  startTimeBudget,
  writeErr,
  writeOut,
};

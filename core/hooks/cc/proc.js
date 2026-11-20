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

function rotateLog() {
  try {
    if (fs.statSync(paths.LOG_FILE).size <= MAX_LOG_BYTES) return;
  } catch {
    return; // no log yet
  }
  try {
    fs.renameSync(paths.LOG_FILE, `${paths.LOG_FILE}.1`);
  } catch {
    // another hook rotated it first; the append below goes on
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
  if (!/[\s"&|<>^()%]/.test(argument)) return argument;
  // backslashes before the closing quote are doubled, or the program reads the last one as an escaped quote
  const withDoubledTrailingBackslashes = argument.replace(/(\\+)$/, '$1$1');
  return `"${withDoubledTrailingBackslashes.replace(/"/g, '""').replace(/%/g, '"^%"')}"`;
}

// A .cmd/.bat tool needs a shell, and the timeout of a shell: true call ends only its cmd.exe: the program it started
// runs on, and `taskkill /T` cannot follow a parent that is gone (Windows keeps no usable parent link, and a search for
// orphans is too slow on a loaded PC). So a small node supervisor runs the shell and, at its limit, ends the tree
// with `taskkill /T /F` while cmd.exe still lives. It tells run() through fd 3 why it ended ('timeout', or 'error' when
// the shell did not start or was ended by a signal).
// The limit is an absolute time (ms since the epoch), so the supervisor's own node start-up, which can be slow on a loaded
// PC, does not push it past run()'s timeout. Accepted: a grandchild that cmd.exe starts after taskkill took its snapshot
// of the tree survives.
// Every .cmd call pays this one extra node start-up (85 ms -> 304 ms per call measured here, e.g. for the formatter
// run of post-edit-write); that is accepted, as a tree left running after a timeout costs more.
// node -e puts the first argument at argv[1]: the deadline, then the command line.
const SUPERVISOR_SOURCE = [
  "const { spawn, spawnSync } = require('child_process');",
  "const reportAndExit = (reason, text) => { if (text) process.stderr.write(text + '\\n'); require('fs').writeSync(3, reason); process.exit(1); };",
  "const child = spawn(process.argv[2], { shell: true, stdio: 'inherit', windowsHide: true });",
  "child.on('error', error => reportAndExit('error', String(error.message)));",
  "child.on('exit', code => (code === null ? reportAndExit('error') : process.exit(code)));",
  'setTimeout(() => {',
  "  spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });",
  "  reportAndExit('timeout');",
  '}, Math.max(0, Number(process.argv[1]) - Date.now()));',
].join('\n');
// time for taskkill and the supervisor's exit before run()'s own timeout would end the supervisor
const SUPERVISOR_EXIT_MS = 500;
const SUPERVISOR_FAILURE_MARKS = ['timeout', 'error'];
// Run()'s own timeout is only a backstop for a supervisor that hangs, and lies this long after its deadline: ending the
// supervisor from outside also ends the cmd.exe it started (measured: its PID is gone by then), after which the tree can
// no longer be followed. So a supervisor that reaches its timer late under load (up to this much past the timeout) still
// gets to run taskkill. It comes out of the hook's BUDGET_MARGIN_MS.
const SUPERVISOR_BACKSTOP_MS = 1000;

// Runs a program without a shell; .cmd/.bat files need one, so they get quoted arguments and a supervisor on Windows
// (see SUPERVISOR_SOURCE), a plain shell: true elsewhere.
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
  if (!isBatchFile) return toRunResult(childProcess.spawnSync(command, args, spawnOptions));
  const commandLine = [command, ...args].map(quoteForCmd).join(' ');
  if (process.platform !== 'win32') return toRunResult(childProcess.spawnSync(commandLine, { ...spawnOptions, shell: true }));
  const limitMs = timeout - SUPERVISOR_EXIT_MS;
  if (limitMs < MIN_RUN_MS) return { status: -1, stdout: '', stderr: 'no time left in the hook\'s timeout' };
  const result = childProcess.spawnSync(process.execPath, ['-e', SUPERVISOR_SOURCE, String(Date.now() + limitMs), commandLine], {
    ...spawnOptions,
    timeout: timeout + SUPERVISOR_BACKSTOP_MS,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const markOutput = result.output && result.output[3];
  if (result.error && result.error.code === 'ETIMEDOUT') return { ...toRunResult(result), status: -1 };
  if (markOutput && SUPERVISOR_FAILURE_MARKS.includes(String(markOutput))) return { ...toRunResult(result), status: -1 };
  return toRunResult(result);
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

// Finds an executable on PATH the way a shell would; null when it does not resolve.
function resolveCommand(name) {
  const pathText = process.env.PATH || process.env.Path || '';
  const directories = pathText.split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(extension => extension.toLowerCase()).concat([''])
    : [''];
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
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

// Runs a hook body; any error is logged. The hook then exits 0 (fail open), or, with `failClosed` (the guards that
// refuse a call), refuses with exit 2 so that a crash never lets the call through.
function main(hookName, handler, options = {}) {
  try {
    const budgetMs = HOOK_TIME_BUDGETS_MS[budgetKey(process.argv)];
    if (budgetMs) startTimeBudget(budgetMs);
    paths.ensureTempDir();
    handler(readInput());
    process.exit(0);
  } catch (error) {
    log(hookName, `error: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    if (options.failClosed) {
      try {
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

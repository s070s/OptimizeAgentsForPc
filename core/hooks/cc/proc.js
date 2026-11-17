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
  return `"${argument.replace(/"/g, '""').replace(/%/g, '"^%"')}"`;
}

// The timeout of a shell: true call ends only its cmd.exe; the program it started runs on, and `taskkill /T` cannot
// follow a parent that is gone. So the children still naming the dead cmd.exe as their parent are found first and
// each is ended with its whole tree. Windows never clears ParentProcessId and reuses PIDs, so only a process created
// between `startedAt` and `endedAt` (the span the cmd.exe ran in) counts as its child.
const CHILD_SEARCH_MAX_MS = 5000;
// leaves the hook time to end its own work after the search
const CHILD_SEARCH_RESERVE_MS = 500;

function killOrphanedTree(parentPid, startedAt, endedAt) {
  const asUtc = date => `[DateTimeOffset]::Parse('${date.toISOString()}', [Globalization.CultureInfo]::InvariantCulture).UtcDateTime`;
  const inWindow = `$_.CreationDate.ToUniversalTime() -ge ${asUtc(startedAt)} -and $_.CreationDate.ToUniversalTime() -le ${asUtc(endedAt)}`;
  const script = `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${Number(parentPid)}' | Where-Object { ${inWindow} } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }`;
  const timeout = Math.max(MIN_RUN_MS, Math.min(CHILD_SEARCH_MAX_MS, remainingMs() + BUDGET_MARGIN_MS - CHILD_SEARCH_RESERVE_MS));
  childProcess.spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout });
}

// Runs a program without a shell; .cmd/.bat files need one, so they get shell: true and quoted arguments.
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
  const startedAt = new Date();
  const result = isBatchFile
    ? childProcess.spawnSync([command, ...args].map(quoteForCmd).join(' '), { ...spawnOptions, shell: true })
    : childProcess.spawnSync(command, args, spawnOptions);
  const endedAt = new Date();
  if (isBatchFile && result.error && result.error.code === 'ETIMEDOUT' && process.platform === 'win32' && result.pid) {
    killOrphanedTree(result.pid, startedAt, endedAt);
  }
  return {
    status: result.status === null ? -1 : result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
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
  field,
  killOrphanedTree,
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

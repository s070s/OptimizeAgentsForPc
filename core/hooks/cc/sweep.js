'use strict';
// SessionStart (--report) and SessionEnd: stops orphaned test browsers, Git's find.exe, wait-loop shells, MCP helpers and lighthouse runs
// of this tooling left by closed or crashed sessions, and deletes stale browser-profile folders. Never blocks.
// PreToolUse of shell calls (--quick, Claude Code only): quick-sweep.js claims the throttle and, at most every few
// minutes, starts a detached orphans-only run (--orphans); the other clients claim it in their own process.
// Orphaned node CPU burners, heavy.mjs runs and test runs of the client's own temp test folders are stopped with their
// children (see isOwnToolProcess).
// Any other orphan (parent gone) that keeps a CPU core busy: stopped when it is one of Git's Unix tools (usr\bin)
// left behind by a killed shell, only reported otherwise (the user's own program, or a job started with & or nohup
// on purpose); the next prompt shows each reported one once.
// Git Bash programs are judged from Git Bash's own process table: Windows lists a program started by a live Git
// Bash with a parent that has already exited.
// Scope by owner (every agent client runs its own sweep): a test browser or lighthouse run is stopped only when its
// profile is in this client's own temp folder (%TEMP%\<tempName>); another client's, or one in %TEMP% itself (no
// known owner), is reported, and only this client's own profile folders are deleted. Orphans with no traceable owner
// stay PC-level, so any client's sweep may stop them: Git's Unix tools left by a killed shell, wait-loop shells (and
// the shells and Git tools below them) whose launcher has exited, and Playwright MCP servers whose client has exited.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = 'sweep';
// --quick runs beside pre-bash.js on every Claude Code shell call and only claims the throttle: runQuickHook() ends the
// process here, before lib.js and its modules load (audit3 Z1-01, L4-03)
if (process.argv.includes('--quick')) require('./quick-sweep').runQuickHook();
const lib = require('./boot').loadLib(HOOK, 'note');
const waitloop = require('./waitloop');
// install.ps1 derives the heavy slots from this PC's CPU; without its profile, assume the safest value.
const FALLBACK_HEAVY_SLOTS = 1;
const STALE_AFTER_MS = 60 * 60 * 1000;
const LOGGED_COMMAND_CHARS = 200;
// masking rarely lengthens a command line, so the first 1000 characters hold the 200 that are logged
const REDACTED_INPUT_CHARS = 1000;
// the value after a flag naming a password, token, secret, key or credential (--access-token, --client-secret,
// --private-key …) or after an Authorization header
const SECRET_VALUE_PATTERN = /((?:^|\s)--?[\w-]*(?:password|passwd|pass|token|secret|key|credential)s?(?:=|\s+)|authorization[:=]\s*(?:(?:bearer|basic|token)\s+)?)("[^"]*"|'[^']*'|\S+)/gi;
// mysql's -pVALUE: lower-case and attached only, so -p 3000, mkdir -p and -Path stay readable
const ATTACHED_PASSWORD_PATTERN = /((?:^|\s)-p)(?=[^\s-])(\S+)/g;
// the password of a user:password@host URL (the lookbehind, unlike \b, keeps long dotted words fast)
const URL_PASSWORD_PATTERN = /((?<![\w+.-])[a-z][\w+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi;
// NAME=value (PGPASSWORD=..., set API_KEY=..., /p:Password=...) where NAME holds a secret-like word
const ASSIGNED_SECRET_PATTERN = /((?:^|[\s&|;:"'?])[\w.-]*(?:password|passwd|pwd|token|secret|(?:api|access|private|client|secret|account|subscription|ssh)[_.-]?key|credential)[\w.-]*\s*=\s*)("[^"]*"|'[^']*'|[^\s&|;"']+)/gi;
// a JSON member named like a secret ("password":"x", also with the quotes escaped as in a shell argument)
const JSON_SECRET_PATTERN = /(\\?"[\w.-]*(?:password|passwd|pwd|token|secret|api[_-]?key|credential)[\w.-]*\\?"\s*:\s*)(\\?"[^"]*"|'[^']*')/gi;
// ConvertTo-SecureString "x" -AsPlainText: the plain text sits in front of the switch
const SECURE_STRING_PATTERN = /(ConvertTo-SecureString\s+(?:-String\s+)?)("[^"]*"|'[^']*'|[^\s"']+)(?=\s+-AsPlainText)/gi;
// a header value after a header name ending in key, token, auth or cookie (X-Api-Key: ..., X-Auth-Token: ..., Cookie: ...)
const HEADER_SECRET_PATTERN = /((?:^|[\s"'=])[\w-]*(?:(?:api|access|private|client|secret|account|subscription|ssh)[_.-]?key|key-id|token|auth|cookie):\s*(?:(?:bearer|basic|token)\s+)?)("[^"]*"|'[^']*'|[^\s"']+)/gi;
// a Cookie header holds several name=value pairs: everything up to the closing quote or the line end goes
const COOKIE_HEADER_PATTERN = /((?:^|[\s"'=])cookie:\s*)[^"'\r\n]+/gi;
// a quoted -u "user:pass word": the whole password up to the closing quote goes
const QUOTED_USER_PASSWORD_PATTERN = /((?:^|\s)(?:-u\s*|--user(?:=|\s+))(["'])[^"':]*:)[^"']*(?=\2)/g;
// curl's -u user:password and --user user:password (a URL after -u is not one)
const USER_PASSWORD_PATTERN = /((?:^|\s)(?:-u\s*|--user(?:=|\s+))[^\s:]+:)(?!\/\/)("[^"]*"|'[^']*'|\S+)/g;
// sqlcmd and bcp: -P VALUE
const SQL_PASSWORD_PATTERN = /(\b(?:sqlcmd|bcp)\b[^|&;]*?\s-P\s*)("[^"]*"|'[^']*'|\S+)/gi;
// az, docker, npm, gh ... login -p VALUE / --password VALUE (not login.js or --login)
const LOGIN_PASSWORD_PATTERN = /((?<![\w.-])login(?![\w.-])[^|&;]*?\s(?:-p|--password)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi;
// raw control characters other than tab, line feed and carriage return, which make JSON.parse throw
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const LONG_WORD_PATTERN = /[A-Za-z0-9+=_-]{32,}/g;
// a base64 secret may hold slashes (an AWS secret access key does)
const LONG_WORD_WITH_SLASH_PATTERN = /[A-Za-z0-9+/=_-]{32,}/g;
// a run that starts with a slash or follows one of these is a path (/usr/lib/..., C:/Users/..., ./src/..., ~/x), not a key
const PATH_PRECEDING_CHARACTERS = '.:\\~';
const MASK = '***';
// busy = at least a minute of CPU time, averaging a quarter of one core or more since it started
const BUSY_MIN_CPU_MS = 60 * 1000;
const BUSY_CORE_SHARE = 0.25;
// Git's Unix tools (bash, find, grep, sed, xargs, ...) only ever run under a shell, so an orphan there is a leftover.
// Not mise or WinGet: their node.exe or an agent's executable may be the user's dev server or session; not mingw64
// (git gc).
const TOOL_FOLDER_PATTERNS = ['\\git\\usr\\bin\\'];
const GIT_BIN_FOLDER = '\\bin\\';
const GIT_BASH_NAME = 'bash.exe';
// the user's terminal windows and key agents, which outlive their launcher on purpose
const NEVER_STOPPED_NAMES = new Set(['mintty.exe', 'ssh-agent.exe', 'gpg-agent.exe']);
const QUEUE_WRITE_ATTEMPTS = 3;
const MSYS_PATH_PATTERN = '\\usr\\bin\\';
// one line per Git Bash process: its Git Bash PID, Windows PID, parent, session leader and ignored-signal mask (hex),
// read with bash builtins only (fast)
const MSYS_TABLE_SCRIPT = 'for d in /proc/[0-9]*; do read -r w < "$d/winpid" && read -r p < "$d/ppid" && read -r s < "$d/sid" || continue; g=0; while read -r k v; do [ "$k" = "SigIgn:" ] && { g=$v; break; }; done < "$d/status"; echo "${d#/proc/} $w $p $s $g"; done 2>/dev/null; true';
// a shell that exits normally hands its jobs to init; a force-killed one leaves them pointing at itself
const MSYS_INIT_PID = 1;
const SIGHUP_IGNORED_BIT = 1;
const MAX_ANCESTOR_STEPS = 64;
// both start times come from the same Windows value; the margin only absorbs rounding
const START_TIME_TOLERANCE_MS = 100;
const PERSISTENT_FOLDER = 'persistent';
const PROFILE_ROOT_NAME = 'browser-profiles';
const OLD_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// with the <name>.<pid>.tmp a killed lib.writeFileAtomic may leave behind, also next to the busy-orphan files, the
// compaction marker of a client that crashed before its next prompt (<client>-compacted-<id>) and the transcript stand-ins
// of a hook that was killed mid-run (<client>-transcript-<id>[-<pid>].jsonl), and the hooks.log.<pid>.rotating of a hook
// killed while it rotated the log
const SESSION_FILE_PATTERN = /^(session-.*\.(start|snapshot|attributed)(\.\d+\.tmp)?|busy-orphans\.(json|seen)\.\d+\.tmp|[a-z]+-compacted-[\w-]+|[a-z]+-transcript-[\w-]+\.jsonl|hooks\.log\.\d+\.rotating)$/;
const HEAVY_LOG_PATTERN = /\.log$/;
// The scratch folders this repo's tests make in the folder of tests/support/rendered-clients.mjs SCRATCH_BASE (Claude
// Code's temp folder) and remove only at their end, so a killed test run leaves them (audit3 LIVE-11): hook-lib-<word>-XXXXXX (tests/hooks/hook-lib.test.mjs) and pre-bash-temp-[<client>-<n>-]XXXXXX
// (tests/hooks/pre-bash.test.mjs), XXXXXX being mkdtemp's six letters and digits.
const TEST_SCRATCH_PATTERN = /^(hook-lib-[a-z]+(-[a-z]+)*|pre-bash-temp(-[a-z]+-\d+)?)-[A-Za-z0-9]{6}$/;
// What the tests set to give the sweep a fixed process list, a dry run, no detached run or a short query time: a run that
// sees one says so in hooks.log, so one left set in a client's environment is not silent (audit3 L4-08).
const TEST_SWITCHES = ['AGENT_SWEEP_STATE_FILE', 'AGENT_SWEEP_MSYS_FILE', 'AGENT_SWEEP_DRY', 'AGENT_SWEEP_NO_CHILD',
  'AGENT_SWEEP_QUERY_TIMEOUT_MS'];
const REPORT_BUDGET_MS = 15000;
const END_BUDGET_MS = 50000;
// the longest a locked profile folder can hold up its rmSync (maxRetries x retryDelay) after the deadline check
const PROFILE_DELETE_RETRIES = 3;
const PROFILE_DELETE_RETRY_DELAY_MS = 2000;
const PROFILE_DELETE_RESERVE_MS = PROFILE_DELETE_RETRIES * PROFILE_DELETE_RETRY_DELAY_MS + 1000;
// lib.run cuts each query short when less of the hook's own timeout is left
// (AGENT_SWEEP_QUERY_TIMEOUT_MS: tests shorten it)
const QUERY_TIMEOUT_MS = Number(process.env.AGENT_SWEEP_QUERY_TIMEOUT_MS) || 20000;
const BYTES_PER_GB = 1024 * 1024 * 1024;
// two samples of the CPU counters this far apart give the load
const CPU_SAMPLE_MS = 250;
const BROWSER_NAMES = new Set(['chrome.exe', 'chrome-headless-shell.exe', 'msedge.exe']);
const GIT_SHELL_NAMES = new Set(['bash.exe', 'sh.exe']);
const POWERSHELL_NAMES = new Set(['pwsh.exe', 'powershell.exe']);
// Git's own shells only: WSL's System32\bash.exe and others are the user's.
const GIT_SHELL_FOLDERS = ['\\git\\bin\\', '\\git\\usr\\bin\\'];
// A loop keyword (until/while, PowerShell do { } and for (;;)) and, later, a wait that starts a statement (the words of
// pre-bash's wait-loop check), so a search for the text 'while.*sleep' is no loop.
// The statement start and the wait words are pre-bash's (waitloop.js), so while sleep 5, (sleep 5), command sleep,
// /usr/bin/sleep and [Threading.Thread]::Sleep count too. The loop keyword is only looked at, not consumed: a loop
// condition that is itself the wait (while sleep 5) still starts a statement.
const WAIT_LOOP_PATTERN = new RegExp(String.raw`(?:(?:^|[\s;{(&|'"])(?=(?:until|while)\b)|\bdo(?=\s*\{)|\bfor\s*\(\(?\s*;\s*;)[\s\S]*?`
  + `${waitloop.STATEMENT_START}(?:${waitloop.WAIT_COMMANDS}|${waitloop.THREAD_SLEEP_CALL_START})`, 'i');
// The command line an agent's shell tool starts (docs/CLIENT-FACTS.md): Git Bash with -c; PowerShell in a form that
// client.json agentWaitLoopForms names (each client lists the forms its sweep may stop, so Codex's plain `pwsh.exe
// -Command '...'` counts only where Codex is installed). A wait loop in any other form may be the user's own: reported,
// never stopped.
const GIT_SHELL_SCRIPT = /\s-c\s/i;
// Processes this set-up's agents leave behind (2026-11-24: TaskStop ends only the outer shell, so timeout -> heavy.mjs ->
// bash -> node --test chains and `node -e "for(;;){}"` load generators run on): a node CPU burner, a heavy.mjs run, and
// any node process (a node --test run and its workers) whose command line names a test folder of this client's own
// temp folder (<temp>/<tempName>/test-*). Stopped only when orphaned, with their children first.
const BURNER_PATTERN = /\s(?:-e|--eval|-p|--print)\s[\s\S]*?(?:for\s*\(\s*;\s*;\s*\)|while\s*\(\s*(?:true|1)\s*\))/i;
const HEAVY_RUN_PATTERN = /^(?:"[^"]*"|\S+)\s+(?:-\S+\s+)*(?:"[^"]*[\\/]heavy\.mjs"|\S*[\\/]heavy\.mjs)(?:\s|$)/i;
const TEST_FOLDER_PREFIX = 'test-';
const TEMP_PROFILE_PATTERNS = [/^playwright_chromiumdev_profile-/i, /^lighthouse\./i, /^HeadlessChrome/i];
// pwsh and Windows PowerShell write in the console's code page (437 here) unless told otherwise: a non-ASCII user
// folder would come back as question marks and match none of the own-folder checks. Only the process list is asked for;
// the load line (--report) gets its CPU and RAM from node.
const UTF8_OUTPUT = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)';
const PROCESS_QUERY = [
  UTF8_OUTPUT,
  '$procs = Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ i = $_.ProcessId; pp = $_.ParentProcessId; n = $_.Name; p = $_.ExecutablePath; c = $_.CommandLine; k = [long](($_.KernelModeTime + $_.UserModeTime) / 10000); t = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) } }',
  '[pscustomobject]@{ procs = @($procs) } | ConvertTo-Json -Compress -Depth 4',
].join('; ');

// null when the PC profile gives the slots (rules/machine.md says them already); else the safe value with the way to fix it
function heavySlotsFallbackText() {
  const profile = lib.readPcProfile();
  if (profile && Number.isInteger(profile.heavySlots) && profile.heavySlots > 0) return null;
  return `${FALLBACK_HEAVY_SLOTS} (no pc-profile.json: run install.ps1)`;
}

// null (one log line) when the text is not JSON even without its control characters: only the process part is skipped.
function parseSystemState(text) {
  try {
    return JSON.parse(text.replace(CONTROL_CHARACTER_PATTERN, ' '));
  } catch (error) {
    lib.log(HOOK, `process list unreadable, skipping the process part: ${error.message}`);
    return null;
  }
}

function readSystemState() {
  // tests pass a fixed process list instead of this PC's
  if (process.env.AGENT_SWEEP_STATE_FILE) return parseSystemState(fs.readFileSync(process.env.AGENT_SWEEP_STATE_FILE, 'utf8'));
  const failures = [];
  for (const shell of ['pwsh', 'powershell.exe']) {
    const result = lib.run(shell, ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY], { timeout: QUERY_TIMEOUT_MS });
    if (result.status === 0 && result.stdout.trim() !== '') return parseSystemState(result.stdout);
    failures.push(`${shell}: ${lib.describeRunFailure(result)}`);
  }
  // lib.run reports a timeout and a program that could not start alike (status -1): without this line the sweep would
  // silently do nothing on a loaded PC
  lib.log(HOOK, `process query failed (${failures.join('; ')}), no process list`);
  return null;
}

function parseMsysTable(text) {
  const byWindowsPid = new Map();
  const byPid = new Map();
  for (const line of text.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    const [pid, windowsPid, parentPid, sessionPid] = fields.slice(0, 4).map(Number);
    if (!Number.isInteger(windowsPid) || windowsPid <= 0) continue;
    // only the lowest bit (SIGHUP) matters, and the full 64-bit mask does not fit a JavaScript number
    const ignoresHangup = (parseInt(String(fields[4] || '0').slice(-1), 16) & SIGHUP_IGNORED_BIT) !== 0;
    const entry = { pid, windowsPid, parentPid, sessionPid, ignoresHangup };
    byWindowsPid.set(windowsPid, entry);
    byPid.set(pid, entry);
  }
  return { byWindowsPid, byPid, livePids: new Set(byPid.keys()) };
}

let gitBashLookup;

// Looked up once per run (it may ask git); null when there is none.
function gitBashPath() {
  if (gitBashLookup === undefined) gitBashLookup = lib.findGitBash();
  return gitBashLookup;
}

// The folders of Git's own programs: the usual install folders, plus those of the Git Bash this PC uses (Scoop,
// PortableGit or another folder: <root>\bin\bash.exe or <root>\usr\bin\bash.exe), in the form executablePath gives.
let gitFolders;

function gitProgramFolders() {
  if (gitFolders) return gitFolders;
  const bash = gitBashPath();
  const normalized = bash ? path.win32.normalize(bash).toLowerCase() : '';
  const suffix = [`${MSYS_PATH_PATTERN}${GIT_BASH_NAME}`, `${GIT_BIN_FOLDER}${GIT_BASH_NAME}`].find(candidate => normalized.endsWith(candidate));
  // the root keeps its closing backslash
  const root = suffix ? normalized.slice(0, normalized.length - suffix.length + 1) : null;
  gitFolders = {
    toolFolders: root ? [...TOOL_FOLDER_PATTERNS, `${root}usr${GIT_BIN_FOLDER}`] : TOOL_FOLDER_PATTERNS,
    shellFolders: root ? [...GIT_SHELL_FOLDERS, `${root}${GIT_BIN_FOLDER.slice(1)}`, `${root}usr${GIT_BIN_FOLDER}`] : GIT_SHELL_FOLDERS,
  };
  return gitFolders;
}

// null when it cannot be read; then no Git Bash program counts as orphaned.
function readMsysTable() {
  if (process.env.AGENT_SWEEP_MSYS_FILE) {
    // tests: a missing file stands for a table that could not be read
    if (!fs.existsSync(process.env.AGENT_SWEEP_MSYS_FILE)) return null;
    return parseMsysTable(fs.readFileSync(process.env.AGENT_SWEEP_MSYS_FILE, 'utf8'));
  }
  const bash = gitBashPath();
  if (!bash) return null;
  const result = lib.run(bash, ['--noprofile', '--norc', '-c', MSYS_TABLE_SCRIPT], { timeout: QUERY_TIMEOUT_MS });
  return result.status === 0 ? parseMsysTable(result.stdout) : null;
}

// A path as the checks compare it: resolved . and .., forward slashes, lower case, one trailing slash, so a prefix
// check never takes a sibling such as <own temp folder>-x for the own temp folder.
function comparablePath(filePath) {
  return `${lib.normalizeSlashes(path.win32.normalize(filePath)).toLowerCase().replace(/\/+$/, '')}/`;
}

// Every spelling of %TEMP% a command line may contain (long and 8.3 form), and of this client's own temp folder in it.
function tempScope() {
  const temps = new Set();
  for (const temp of [os.tmpdir(), process.env.TEMP, process.env.TMP].filter(Boolean)) {
    temps.add(comparablePath(temp));
    try {
      temps.add(comparablePath(fs.realpathSync.native(temp)));
    } catch {
      // keep the given form
    }
  }
  const ownTemps = [...temps].map(temp => comparablePath(`${temp}${lib.client.tempName}`));
  return { temps: [...temps], ownTemps };
}

// A path override from the environment, only when it lies inside this client's own temp folder: a leftover variable
// must not make every client delete stale folders in one shared place. Else null, with one log line.
function ownTempOverride(variableName) {
  const value = process.env[variableName];
  if (!value) return null;
  const resolved = path.resolve(value);
  const ownTemps = [lib.TEMP_DIR];
  try {
    ownTemps.push(fs.realpathSync.native(lib.TEMP_DIR));
  } catch {
    // keep the given form
  }
  // strictly below the temp folder: the folder itself would make the sweep delete its other contents
  const comparable = comparablePath(resolved);
  const comparableTemps = ownTemps.map(comparablePath);
  if (isUnderAny(comparable, comparableTemps) && !comparableTemps.includes(comparable)) return resolved;
  lib.log(HOOK, `${variableName} ignored: ${value} is outside ${lib.TEMP_DIR}`);
  return null;
}

function isUnderAny(comparable, prefixes) {
  return prefixes.some(prefix => comparable.startsWith(prefix));
}

function ownAncestors(processesById) {
  const ancestors = new Set([process.pid]);
  let current = processesById.get(process.pid);
  while (current && !ancestors.has(current.pp)) {
    ancestors.add(current.pp);
    current = processesById.get(current.pp);
  }
  return ancestors;
}

function windowsParentGone(processInfo, processesById) {
  const parent = processesById.get(processInfo.pp);
  if (!parent) return true;
  // a parent created after its child means the parent PID was reused
  return Boolean(parent.t && processInfo.t && parent.t > processInfo.t);
}

function msysEntryOf(processInfo, msysTable) {
  return msysTable ? msysTable.byWindowsPid.get(processInfo.i) : undefined;
}

// A Git Bash program started by a Windows program (an agent, pwsh, node) leads its own session.
// Its Windows parent can be a Git Bash stub that is not in the table (the shell that replaced itself with the
// program): look past those to the Windows program that started it.
function launcherGone(processInfo, processesById, msysTable) {
  let current = processInfo;
  for (let step = 0; step < MAX_ANCESTOR_STEPS; step++) {
    if (windowsParentGone(current, processesById)) return true;
    const parent = processesById.get(current.pp);
    const isStub = executablePath(parent).includes(MSYS_PATH_PATTERN) && !msysEntryOf(parent, msysTable);
    if (!isStub) return false;
    current = parent;
  }
  return false;
}

// A Git Bash program is orphaned when the shell that ran the command (its session leader) is gone. A force-killed
// shell leaves its children with the dead shell as parent (taskkill /T misses them: their Windows parent has already
// exited), and a program under a surviving middle one (timeout, xargs) shares the leader too. A session leader is
// orphaned when the Windows program that started it is gone. A Git Bash program missing from the table (unreadable,
// or another Git install) never counts.
function isOrphan(processInfo, processesById, msysTable) {
  const msysEntry = msysEntryOf(processInfo, msysTable);
  if (msysEntry) {
    if (msysEntry.sessionPid !== msysEntry.pid) return !msysTable.livePids.has(msysEntry.sessionPid);
    if (msysEntry.parentPid !== MSYS_INIT_PID) return !msysTable.livePids.has(msysEntry.parentPid);
    return launcherGone(processInfo, processesById, msysTable);
  }
  if (executablePath(processInfo).includes(MSYS_PATH_PATTERN)) return false;
  return windowsParentGone(processInfo, processesById);
}

// Left behind by a killed shell or crashed launcher, not started to outlive it: walking up, the first ancestor whose
// parent is gone still points at that dead parent (a shell that exits normally hands its jobs to init), or is a
// session leader whose Windows launcher is gone; and nothing on the way ignores hang-ups (nohup). A job started with
// a trailing & or nohup is the caller's on purpose: reported, never stopped.
function leftByKilledShell(processInfo, processesById, msysTable) {
  let entry = msysEntryOf(processInfo, msysTable);
  for (let step = 0; entry && step < MAX_ANCESTOR_STEPS; step++) {
    if (entry.ignoresHangup) return false;
    if (entry.parentPid === MSYS_INIT_PID) {
      const leader = entry.sessionPid === entry.pid && processesById.get(entry.windowsPid);
      return Boolean(leader) && launcherGone(leader, processesById, msysTable);
    }
    const parent = msysTable.byPid.get(entry.parentPid);
    if (!parent) return true;
    entry = parent;
  }
  return false;
}

function isFind(processInfo) {
  return String(processInfo.n || '').toLowerCase() === 'find.exe';
}

function isLighthouse(processInfo) {
  return String(processInfo.n || '').toLowerCase() === 'node.exe' && String(processInfo.c || '').toLowerCase().includes('lighthouse');
}

// Lighthouse run the way the global rules ask (TEMP under this client's browser-profiles) names that folder in its own
// command line or in its Chrome's --user-data-dir; any other lighthouse may be the user's or another client's.
function isOwnLighthouse(processInfo, processesById, scope) {
  const ownProfileRoots = scope.ownTemps.map(ownTemp => `${ownTemp}${PROFILE_ROOT_NAME}`);
  const mentionsProfiles = candidate => {
    const commandLine = lib.normalizeSlashes(candidate.c || '').toLowerCase();
    return ownProfileRoots.some(root => commandLine.includes(root));
  };
  if (mentionsProfiles(processInfo)) return true;
  return [...processesById.values()].some(child => child.pp === processInfo.i && mentionsProfiles(child));
}

function isBrowser(processInfo) {
  return BROWSER_NAMES.has(String(processInfo.n || '').toLowerCase());
}

// The --user-data-dir of a browser's command line, comparable; null without one.
function browserProfile(processInfo) {
  const profile = /--user-data-dir[= ]"?([^"]+?)"?(\s--|$)/.exec(String(processInfo.c || '').toLowerCase());
  return profile ? comparablePath(profile[1]) : null;
}

// A browser some tooling started for a test: headless, or with its profile anywhere in %TEMP%.
function isTestBrowser(processInfo, scope) {
  if (!isBrowser(processInfo)) return false;
  const profile = browserProfile(processInfo);
  return String(processInfo.c || '').toLowerCase().includes('--headless') || Boolean(profile && isUnderAny(profile, scope.temps));
}

function isOwnBrowser(processInfo, scope) {
  const profile = browserProfile(processInfo);
  return Boolean(profile && isUnderAny(profile, scope.ownTemps));
}

// A Git Bash or PowerShell shell whose command is a sleep-based wait loop (until/while … sleep, PowerShell while …
// Start-Sleep): it only waits for some text, so once the program that started it is gone nothing reads what it finds,
// and one whose text never comes runs on for good. (A loop under a live client is that client's: its stop check
// covers it, see client.json backgroundTasks; 2026-11-18 one ran 11 h after its agent ended.)
function isWaitLoopShell(processInfo) {
  const name = String(processInfo.n || '').toLowerCase();
  const isGitShell = GIT_SHELL_NAMES.has(name) && gitProgramFolders().shellFolders.some(folder => executablePath(processInfo).includes(folder));
  return (isGitShell || POWERSHELL_NAMES.has(name)) && WAIT_LOOP_PATTERN.test(String(processInfo.c || ''));
}

let powershellForms = null;

// client.json agentWaitLoopForms as case-blind expressions, matched against the command line with a space in front. An
// entry that is no expression, or that matches a blank command line (so every loop), is logged and left out; without
// the field no PowerShell wait loop counts as an agent's (each is reported only).
function powershellWaitLoopForms() {
  if (powershellForms) return powershellForms;
  const texts = Array.isArray(lib.client.agentWaitLoopForms) ? lib.client.agentWaitLoopForms : [];
  powershellForms = [];
  for (const text of texts) {
    let form = null;
    try {
      form = typeof text === 'string' ? new RegExp(text, 'i') : null;
    } catch {
      form = null;
    }
    if (form && !form.test(' ')) powershellForms.push(form);
    else lib.log(HOOK, `client.json agentWaitLoopForms: left out ${JSON.stringify(text)} (no expression, or it matches every command line)`);
  }
  return powershellForms;
}

// A wait loop in the form an agent's shell tool starts it, as opposed to one the user may have started on purpose.
function isAgentWaitLoop(processInfo) {
  if (!isWaitLoopShell(processInfo)) return false;
  const commandLine = ` ${String(processInfo.c || '')}`;
  if (GIT_SHELL_NAMES.has(String(processInfo.n || '').toLowerCase())) return GIT_SHELL_SCRIPT.test(commandLine);
  return powershellWaitLoopForms().some(form => form.test(commandLine));
}

// Git's find (usr\bin) only: Windows' own find.exe (System32) and others may be the user's.
function isGitFind(processInfo) {
  return isFind(processInfo) && executablePath(processInfo).includes(MSYS_PATH_PATTERN);
}

function isOwnToolProcess(processInfo, scope) {
  if (String(processInfo.n || '').toLowerCase() !== 'node.exe') return false;
  const commandLine = String(processInfo.c || '');
  if (BURNER_PATTERN.test(commandLine) || HEAVY_RUN_PATTERN.test(commandLine)) return true;
  const comparableLine = lib.normalizeSlashes(commandLine).toLowerCase();
  return scope.ownTemps.some(ownTemp => comparableLine.includes(`${ownTemp}${TEST_FOLDER_PREFIX}`));
}

// The orphans this sweep stops: Git's find, agent-started wait-loop shells (Git's bash.exe launcher, PowerShell), this client's own
// test browsers and lighthouse runs, and Playwright MCP servers (their command line names no owner, and their client
// has exited).
function isSweepTarget(processInfo, scope, processesById) {
  const name = String(processInfo.n || '').toLowerCase();
  const commandLine = String(processInfo.c || '').toLowerCase();
  if (isFind(processInfo)) return isGitFind(processInfo);
  if (isWaitLoopShell(processInfo)) return isAgentWaitLoop(processInfo);
  if (isBrowser(processInfo)) return isOwnBrowser(processInfo, scope);
  if (isLighthouse(processInfo)) return isOwnLighthouse(processInfo, processesById, scope);
  if (name === 'node.exe') return commandLine.includes('@playwright/mcp');
  return false;
}

// hooks.log stays on disk: the value after a password or token flag, a NAME=value secret, a key/token/Authorization
// header, curl's -u user:password or a login command's -p is masked, and so is any long word mixing letters and digits (a token, key or hash).
function redactCommandLine(commandLine) {
  // cut before masking: the patterns must not run over a 32k-character word, and the log keeps only the first 200
  return commandLine.replace(/\s+/g, ' ').slice(0, REDACTED_INPUT_CHARS)
    .replace(SECRET_VALUE_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(JSON_SECRET_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(SECURE_STRING_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(ATTACHED_PASSWORD_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(ASSIGNED_SECRET_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(COOKIE_HEADER_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(HEADER_SECRET_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(QUOTED_USER_PASSWORD_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(USER_PASSWORD_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(SQL_PASSWORD_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(LOGIN_PASSWORD_PATTERN, (match, prefix) => `${prefix}${MASK}`)
    .replace(URL_PASSWORD_PATTERN, (match, prefix) => `${prefix}${MASK}@`)
    .replace(LONG_WORD_WITH_SLASH_PATTERN, maskLongWord);
}

// A long run mixing letters and digits is a token, key or hash. A run with slashes is masked only when it is no path;
// a path still gets its slash-free pieces masked (a long key inside a path).
function maskLongWord(word, offset, commandLine) {
  const isPath = word.includes('/') && (word.startsWith('/') || PATH_PRECEDING_CHARACTERS.includes(commandLine[offset - 1]));
  if (isPath) return word.replace(LONG_WORD_PATTERN, maskLongPiece);
  return maskLongPiece(word);
}

function maskLongPiece(word) {
  return /\d/.test(word) && /[A-Za-z]/.test(word) ? MASK : word;
}

// Path and the start of the command line in the log show which program started it, so the source can be fixed.
function describe(target) {
  const commandLine = redactCommandLine(String(target.c || '')).slice(0, LOGGED_COMMAND_CHARS);
  return `${target.i} ${target.n} (${target.p || 'path unknown'}) ${commandLine}`;
}

function coreSharePercent(processInfo) {
  const ageMs = processInfo.t > 0 ? Date.now() - processInfo.t : 0;
  return ageMs > 0 ? Math.round(((Number(processInfo.k) || 0) / ageMs) * 100) : 0;
}

function isBusy(processInfo) {
  return (Number(processInfo.k) || 0) >= BUSY_MIN_CPU_MS && coreSharePercent(processInfo) >= BUSY_CORE_SHARE * 100;
}

// Normalized: Windows lists the shells Git's launcher starts as ...\Git\bin\..\usr\bin\bash.exe.
function executablePath(processInfo) {
  const executable = String(processInfo.p || '');
  return executable === '' ? '' : path.win32.normalize(executable).toLowerCase();
}

function isLeftoverTool(processInfo) {
  const name = String(processInfo.n || '').toLowerCase();
  return !NEVER_STOPPED_NAMES.has(name) && gitProgramFolders().toolFolders.some(pattern => executablePath(processInfo).includes(pattern));
}

// Windows' own programs, and ones whose path cannot be read (system, other users), are never reported.
function isReportable(processInfo) {
  const windowsFolder = `${(process.env.SystemRoot || 'C:\\Windows').toLowerCase()}\\`;
  const executable = executablePath(processInfo);
  return executable !== '' && !executable.startsWith(windowsFolder);
}

// 'stop', 'report' or null.
// Git Bash programs: a find, wait-loop shell or busy Unix tool a killed shell left behind is stopped; one started on
// purpose, or any other busy one, is reported. Other programs: the known leftovers are stopped, other busy ones,
// lighthouse runs and test browsers that are not this client's reported.
function verdict(processInfo, processesById, msysTable, scope) {
  if (!isOrphan(processInfo, processesById, msysTable)) return null;
  if (isOwnToolProcess(processInfo, scope)) return 'stop';
  const busy = isBusy(processInfo);
  if (msysEntryOf(processInfo, msysTable)) {
    const leftover = leftByKilledShell(processInfo, processesById, msysTable);
    if (leftover && (isGitFind(processInfo) || isAgentWaitLoop(processInfo) || (busy && isLeftoverTool(processInfo)))) return 'stop';
    const reportable = busy || (leftover && isWaitLoopShell(processInfo));
    return reportable && isReportable(processInfo) ? 'report' : null;
  }
  if (isSweepTarget(processInfo, scope, processesById)) return 'stop';
  // an orphaned lighthouse, test browser or wait loop that is not provably ours is the user's (or its own client's)
  const othersLeftover = isLighthouse(processInfo) || isTestBrowser(processInfo, scope) || isWaitLoopShell(processInfo);
  if ((busy || othersLeftover) && isReportable(processInfo)) return 'report';
  return null;
}

// The process list is a few seconds old by now: a target that exited may have handed its PID to a new program, so
// each is stopped only while its start time still matches. Returns the IDs stopped, or null when PowerShell failed.
function stopIfUnchanged(targets) {
  const pairs = targets.map(target => `'${Number(target.i)}:${Number(target.t)}'`).join(',');
  const script = [
    UTF8_OUTPUT,
    `@(${pairs}) | ForEach-Object {`,
    '$id, $start = $_ -split ":"',
    '$p = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue',
    `if ($p -and [Math]::Abs(([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() - [long]$start) -le ${START_TIME_TOLERANCE_MS}) {`,
    'try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; "stopped $id" } catch { "failed $id" } } }',
  ].join('; ');
  for (const shell of ['pwsh', 'powershell.exe']) {
    const result = lib.run(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: QUERY_TIMEOUT_MS });
    if (result.status === 0) return new Set([...result.stdout.matchAll(/stopped (\d+)/g)].map(match => Number(match[1])));
  }
  return null;
}

// PID plus start time, so a reused PID counts as a new process.
function processKey(processInfo) {
  return `${processInfo.i}:${processInfo.t}`;
}

// Each busy orphan is reported (and logged) once; keys of processes that have exited are dropped so the file stays
// small. user-prompt-submit.js deletes this file with a queue too old to show, so those get reported again.
// Writes nothing: the caller saves the queue first and then this file's text (seenText), so a failed or killed run in
// between loses no report (the key is marked seen only once its report is queued).
function firstReports(candidates, processes, scope) {
  let seen = [];
  try {
    seen = fs.readFileSync(lib.SEEN_BUSY_FILE, 'utf8').split('\n').filter(Boolean);
  } catch {
    // nothing reported yet
  }
  const seenKeys = new Set(seen);
  const liveKeys = new Set(processes.map(processKey));
  const fresh = candidates.filter(candidate => !seenKeys.has(processKey(candidate)));
  const kept = seen.filter(key => liveKeys.has(key));
  const seenText = [...kept, ...fresh.map(processKey)].join('\n');
  for (const candidate of fresh) lib.log(HOOK, `busy orphan left running ${describe(candidate)}`);
  const reports = fresh.map(candidate => {
    const owner = isTestBrowser(candidate, scope) ? ', test browser not of this agent client' : '';
    return `${candidate.i} ${candidate.n} ${coreSharePercent(candidate)} % of a core${owner} (${candidate.p})`;
  });
  return { reports, seenText };
}

// The queue file's modification time, null without a file: a change between reading and writing means another run or
// the prompt hook got there first.
function queueSignature() {
  try {
    return fs.statSync(lib.BUSY_ORPHANS_FILE).mtimeMs;
  } catch {
    return null;
  }
}

// The next prompt shows them (user-prompt-submit.js); entries it has not shown yet are kept, duplicates dropped.
// Read, merge and write again when the file changed in between (another sweep wrote, or the prompt took the queue).
function queueReports(reports) {
  for (let attempt = 1; attempt <= QUEUE_WRITE_ATTEMPTS; attempt++) {
    const signature = queueSignature();
    let queued = [];
    try {
      queued = JSON.parse(fs.readFileSync(lib.BUSY_ORPHANS_FILE, 'utf8'));
    } catch {
      // no queue yet
    }
    if (!Array.isArray(queued)) queued = [];
    const merged = JSON.stringify([...new Set([...queued, ...reports])]);
    if (attempt < QUEUE_WRITE_ATTEMPTS && queueSignature() !== signature) continue;
    lib.writeFileAtomic(lib.BUSY_ORPHANS_FILE, merged);
    return;
  }
}

// A stopped wait loop takes the shells and Git tools below it along (the Git Bash shell under Git's launcher, its
// sleep), which still have a live parent in this list; one started with nohup stays, a Git Bash program stays when
// Git Bash's table is unreadable (nohup cannot be told), and a child that started before its parent holds a reused PID.
function withWaitLoopChildren(targets, candidates, msysTable) {
  const result = new Set(targets);
  const parents = new Map(targets.filter(isAgentWaitLoop).map(target => [target.i, target]));
  for (let step = 0; parents.size > 0 && step < MAX_ANCESTOR_STEPS; step++) {
    const children = candidates.filter(candidate => {
      const parent = parents.get(candidate.pp);
      if (!parent || result.has(candidate) || (parent.t && candidate.t && candidate.t < parent.t)) return false;
      if (!msysTable && executablePath(candidate).includes(MSYS_PATH_PATTERN)) return false;
      const msysEntry = msysEntryOf(candidate, msysTable);
      if (msysEntry && msysEntry.ignoresHangup) return false;
      return isWaitLoopShell(candidate) || isLeftoverTool(candidate);
    });
    parents.clear();
    for (const child of children) {
      result.add(child);
      parents.set(child.i, child);
    }
  }
  return [...result];
}

// What a stopped test run, heavy.mjs or burner started (its test workers, its job shells), children before parents; a
// child that started before its parent holds a reused PID. Stopped by PID, one by one: a parent's death ends no child.
function withToolDescendants(targets, candidates, scope) {
  const known = new Set(targets);
  const descendants = [];
  let parents = targets.filter(target => isOwnToolProcess(target, scope));
  for (let step = 0; parents.length > 0 && step < MAX_ANCESTOR_STEPS; step++) {
    const children = candidates.filter(candidate => !known.has(candidate)
      && parents.some(parent => parent.i === candidate.pp && !(parent.t && candidate.t && candidate.t < parent.t)));
    for (const child of children) known.add(child);
    descendants.push(...children);
    parents = children;
  }
  return [...descendants.reverse(), ...targets];
}

function stopStaleProcesses(processes, dryRun) {
  const processesById = new Map(processes.map(processInfo => [processInfo.i, processInfo]));
  const protectedIds = ownAncestors(processesById);
  const scope = tempScope();
  const msysTable = readMsysTable();
  const candidates = processes.filter(processInfo => !protectedIds.has(processInfo.i));
  const verdicts = new Map(candidates.map(processInfo => [processInfo, verdict(processInfo, processesById, msysTable, scope)]));
  const targets = withToolDescendants(
    withWaitLoopChildren(candidates.filter(processInfo => verdicts.get(processInfo) === 'stop'), candidates, msysTable), candidates, scope);
  const busyOthers = candidates.filter(processInfo => verdicts.get(processInfo) === 'report');
  const { reports, seenText } = firstReports(busyOthers, processes, scope);
  if (dryRun) {
    for (const target of targets) lib.writeOut(`would stop ${target.i} ${target.n}\n`);
    return { stopped: 0, reports, seenText };
  }
  if (targets.length === 0) return { stopped: 0, reports, seenText };
  const stoppedIds = stopIfUnchanged(targets);
  if (!stoppedIds) {
    lib.log(HOOK, `could not run PowerShell to stop ${targets.length} process(es)`);
    return { stopped: 0, reports, seenText };
  }
  for (const target of targets) {
    const outcome = stoppedIds.has(target.i) ? 'stopped' : 'not stopped (exited, PID reused, or access denied)';
    lib.log(HOOK, `${outcome} ${describe(target)}`);
  }
  return { stopped: stoppedIds.size, reports, seenText };
}

function childFolders(root, filter) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && filter(entry.name))
      .map(entry => path.join(root, entry.name));
  } catch {
    // root missing: nothing to sweep there
    return [];
  }
}

// This client's own profile folders; browser-profiles/persistent/<project>-<purpose> holds the profiles the global
// rules say to reuse.
function ownProfileFolders() {
  const profileRoot = ownTempOverride('AGENT_SWEEP_ROOT') || path.join(lib.TEMP_DIR, PROFILE_ROOT_NAME);
  return childFolders(profileRoot, name => name.toLowerCase() !== PERSISTENT_FOLDER);
}

// Profile folders in %TEMP% itself: any client's tooling, or the user's, may have left them, so they are only counted.
function tempRootProfileFolders() {
  return childFolders(os.tmpdir(), name => TEMP_PROFILE_PATTERNS.some(pattern => pattern.test(name)));
}

// Unused for an hour and named by no running process.
function isStaleProfile(folder, commandLines) {
  let modified;
  try {
    modified = fs.statSync(folder).mtimeMs;
  } catch {
    return false;
  }
  const inUse = commandLines.includes(lib.normalizeSlashes(folder).toLowerCase());
  return Date.now() - modified >= STALE_AFTER_MS && !inUse;
}

// Entries of folder whose name matches pattern and that were last changed more than 7 days ago; folders = true
// deletes matching folders with what they hold.
function deleteOldFiles(folder, pattern, label, folders = false) {
  let names = [];
  try {
    names = fs.readdirSync(folder).filter(fileName => pattern.test(fileName));
  } catch (error) {
    if (error.code !== 'ENOENT') lib.log(HOOK, `${label}: ${error.code || error.message}`);
  }
  // one file that cannot be read or deleted must not stop the others
  for (const name of names) {
    const file = path.join(folder, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > OLD_FILE_MAX_AGE_MS) fs.rmSync(file, { force: true, recursive: folders });
    } catch (error) {
      lib.log(HOOK, `${label} ${name}: ${error.code || error.message}`);
    }
  }
}

// Session start/snapshot files, the scratch folders of killed test runs and the logs of scripts/heavy.mjs.
function deleteOldSessionFiles() {
  const sessionFolder = ownTempOverride('AGENT_SWEEP_SESSION_DIR') || lib.TEMP_DIR;
  deleteOldFiles(sessionFolder, SESSION_FILE_PATTERN, 'session file');
  deleteOldFiles(sessionFolder, TEST_SCRATCH_PATTERN, 'test scratch folder', true);
  deleteOldFiles(path.join(lib.TEMP_DIR, 'logs'), HEAVY_LOG_PATTERN, 'heavy log');
}

function logTestSwitches() {
  const setSwitches = TEST_SWITCHES.filter(name => process.env[name]);
  if (setSwitches.length > 0) lib.log(HOOK, `test switches set: ${setSwitches.join(', ')} (they change what this run does)`);
}

function deleteStaleProfiles(processes, deadline) {
  const commandLines = processes.map(processInfo => lib.normalizeSlashes(processInfo.c || '').toLowerCase()).join('\n');
  let deleted = 0;
  let locked = 0;
  for (const folder of ownProfileFolders()) {
    if (Date.now() > deadline) break;
    if (!isStaleProfile(folder, commandLines)) continue;
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: PROFILE_DELETE_RETRIES, retryDelay: PROFILE_DELETE_RETRY_DELAY_MS });
    } catch (error) {
      lib.log(HOOK, `locked ${folder}: ${error.code || error.message}`);
    }
    if (fs.existsSync(folder)) locked++;
    else deleted++;
  }
  const leftInTemp = tempRootProfileFolders().filter(folder => isStaleProfile(folder, commandLines)).length;
  return { deleted, locked, leftInTemp };
}

function saveSeenReports(swept) {
  if (swept.seenText !== null) lib.writeFileAtomic(lib.SEEN_BUSY_FILE, swept.seenText);
}

// CPU load in percent over a short sample of node's own counters (no WMI query, which takes a second); '?' without one.
function cpuLoadPercent() {
  const before = os.cpus();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, CPU_SAMPLE_MS);
  const after = os.cpus();
  let totalDelta = 0;
  let idleDelta = 0;
  after.forEach((cpu, index) => {
    const earlier = before[index];
    if (!earlier) return;
    const sum = times => Object.values(times).reduce((total, value) => total + value, 0);
    totalDelta += sum(cpu.times) - sum(earlier.times);
    idleDelta += cpu.times.idle - earlier.times.idle;
  });
  return totalDelta > 0 ? Math.round(((totalDelta - idleDelta) / totalDelta) * 100) : '?';
}

// Only what the agent can use: load and free RAM always, the rest only when it is not zero. Heavy slots sit in the
// always-loaded rules/machine.md, so they show only without pc-profile.json.
function loadLine(swept, profiles) {
  const parts = [`cpu ${cpuLoadPercent()} %`, `free RAM ${(os.freemem() / BYTES_PER_GB).toFixed(1)} GB`];
  const fallbackSlots = heavySlotsFallbackText();
  if (fallbackSlots) parts.push(`heavy slots ${fallbackSlots}`);
  if (swept.stopped > 0) parts.push(`stale processes stopped ${swept.stopped}`);
  const profileParts = [];
  if (profiles.deleted > 0) profileParts.push(`profiles deleted ${profiles.deleted}`);
  if (profiles.locked > 0) profileParts.push(`still locked ${profiles.locked} (restart Windows frees them)`);
  if (profiles.leftInTemp > 0) profileParts.push(`${profiles.leftInTemp} old in %TEMP% itself left alone (no known owner)`);
  if (profileParts.length > 0) parts.push(profileParts.join(', '));
  if (swept.reports.length > 0) parts.push(lib.formatBusyReports(swept.reports));
  return `load: ${parts.join(' | ')}`;
}

lib.main(HOOK, () => {
  logTestSwitches();
  const report = process.argv.includes('--report');
  const orphansOnly = process.argv.includes('--orphans');
  // the last folder may still retry after the deadline: that time must fit in the hook's own timeout too
  const deadline = Date.now() + Math.min(report ? REPORT_BUDGET_MS : END_BUDGET_MS, lib.remainingMs() - PROFILE_DELETE_RESERVE_MS);
  if (!orphansOnly) deleteOldSessionFiles();
  const state = readSystemState();
  const processes = state && Array.isArray(state.procs) ? state.procs : null;
  let swept = { stopped: 0, reports: [], seenText: null };
  let profiles = { deleted: 0, locked: 0, leftInTemp: 0 };
  // without a process list nothing is provably orphaned or unused: do nothing
  if (processes) {
    swept = stopStaleProcesses(processes, process.env.AGENT_SWEEP_DRY === '1');
    if (!orphansOnly) profiles = deleteStaleProfiles(processes, deadline);
  }
  if (!report) {
    // the queue first: a run that fails or is killed in between then reports again instead of losing the report
    if (swept.reports.length > 0) queueReports(swept.reports);
    saveSeenReports(swept);
    return;
  }
  lib.writeOut(`${loadLine(swept, profiles)}\n`);
  saveSeenReports(swept);
});

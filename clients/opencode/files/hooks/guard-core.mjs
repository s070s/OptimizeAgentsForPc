// The logic of plugins/guards.js. Kept out of plugins/ so the plugin file stays a thin wrapper; tests import this module
// directly.
//
// OpenCode 2 has no hook processes. It runs this plugin inside its own process, and the plugin hands each event to the
// guard scripts in hooks/cc/ (the decision code Claude Code's hooks use, unchanged): it sends the JSON payload those
// hooks read on stdin, and turns their answer into what OpenCode understands:
//   exit code 2 + stderr message          -> throw an Error from the tool "execute.before" hook (the model gets it as
//                                            the tool's error)
//   {"permissionDecision": "deny", ...}   -> the same
//   {"permissionDecision": "ask", ...}    -> the permission "evaluate" hook of the same tool call raises its effect to
//                                            "ask", so OpenCode shows its own permission dialog with the reason
//   stdout text                           -> session start: system prompt; prompt note: a text part on its user message
// Scripts run as asynchronous child processes, so a slow script never blocks OpenCode's event loop.
// A shell, edit or read guard (the read guard also checks MCP tools) that times out, crashes, throws inside the plugin
// or cannot start refuses the call (a
// missing node alone is let through, with a note in every model request, and OpenCode's own asks then stay dialogs);
// every other internal failure fails open
// (logged to the hooks.log of the client's temp folder), as the Claude hooks do. A missing or invalid hooks/cc/client.json refuses every tool call,
// since no guard could run at all.
// The temp folder, the config dir variable and the script timeouts come from hooks/cc/client.json, through the
// guard scripts' own modules.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
// A missing or invalid hooks/cc/client.json throws here; createGuards then refuses every tool call with the reason
// (see inactiveGuards) instead of the plugin failing to load, which would leave OpenCode without any guard and no note.
let client = null;
let paths = null;
// the patch parser every client shares (hooks/cc/patch.js); a missing file turns the guards off visibly, as client.json does
let patch = null;
// the quick sweep's throttle (hooks/cc/quick-sweep.js), claimed in this process: no shell call starts a sweep process
let quickSweep = null;
let clientError = null;
try {
  client = require('./cc/client.js');
  paths = require('./cc/paths.js');
  patch = require('./cc/patch.js');
  quickSweep = require('./cc/quick-sweep.js');
} catch (error) {
  clientError = error;
}

const EXIT_BLOCK = 2;
// null without client.json, which names the temp folder: nothing is logged then
const TEMP_DIR = paths && paths.TEMP_DIR;
const LOG_FILE = paths && paths.LOG_FILE;
const KILL_MARGIN_MS = 1000;
const SECOND_MS = 1000;
const PLAN_AGENT = 'plan';
// the child scripts read this to find pc-profile.json, projects/<slug>/memory/wip.md and so on
const CONFIG_DIR_ENV = client && client.configDirEnv;
// Tests only: "powershell" or "bash" replaces the dialect the config files give.
const DIALECT_ENV = 'OPENCODE_GUARDS_DIALECT';
// The config files OpenCode reads in one folder, in the order it applies them: opencode.jsonc after opencode.json, so
// it wins when a folder holds both (probe 2.3.0, docs/OPENCODE-FACTS.md section 11, "Config order").
const CONFIG_FILE_NAMES = ['opencode.json', 'opencode.jsonc'];
const PROJECT_CONFIG_FOLDER = '.opencode';
// OPENCODE_CONFIG names a config file of its own, read after the config dir's.
const CUSTOM_CONFIG_ENV = 'OPENCODE_CONFIG';
// OPENCODE_CONFIG_DIR names a config folder that takes the config dir's place (docs/OPENCODE-FACTS.md section 11,
// "Config order").
const CUSTOM_CONFIG_DIR_ENV = 'OPENCODE_CONFIG_DIR';
// The system config folder, read last: %ProgramData%\opencode on Windows, /etc/opencode on Linux, the Application
// Support folder on macOS (read from the 2.3.0 binary; the Windows one is probed, section 11).
const SYSTEM_CONFIG_FOLDER_NAME = 'opencode';
// The program of a configured shell: a quoted path, a path up to its .exe (it may hold spaces), or the first word.
const SHELL_PROGRAM = /^"([^"]+)"|^'([^']+)'|^(.+?\.exe)(?=\s|$)|^(\S+)/i;
// The shells pre-bash reads, by program name (no extension): Git Bash and sh as Bash, pwsh and Windows PowerShell.
const SHELL_DIALECTS = new Map([['bash', 'Bash'], ['sh', 'Bash'], ['pwsh', 'PowerShell'], ['powershell', 'PowerShell']]);
export const OTHER_SHELL_REFUSAL = 'hook guard: this shell\'s syntax is not checked (the configured shell is neither Git Bash '
  + 'nor pwsh), so the command was not run. Use: set shell to Git Bash or pwsh in opencode.json';
// The guard dialects a command is checked in when the shell tool's program is unknown.
const BOTH_DIALECTS = ['PowerShell', 'Bash'];
const SHELL_TOOL = 'shell';
// OpenCode's own subagents and this repo's: they get no session-start text, prompt note or stop check. A session whose
// parent the plugin saw (session.created) is a subagent's whatever its agent; this list covers the sessions created
// before the plugin started.
const SUBAGENT_NAMES = new Set(['searcher', 'implementer', 'reviewer', 'general', 'explore']);
// Hidden agents OpenCode runs for its own bookkeeping (session titles, summaries, compaction).
const INTERNAL_AGENTS = new Set(['title', 'summary', 'compaction']);
// How far up a chain of parent sessions the plan mode is looked for (a subagent's subagent, ...).
const MAX_PARENT_DEPTH = 10;
const EDIT_TOOLS = new Set(['edit', 'write', 'patch']);
// The permission action of the edit tools (it covers edit, write and patch: docs/OPENCODE-FACTS.md section 3).
const EDIT_PERMISSION = 'edit';
// The read-only file tools, as the tool names pre-read.js knows; their input goes to it as it is (only read's `path`
// is recorded in docs/OPENCODE-FACTS.md section 6, so pre-read checks every text field).
const READ_TOOLS = new Map([['read', 'Read'], ['glob', 'Glob'], ['grep', 'Grep'], ['list', 'List']]);
// OpenCode's built-in tools that touch no file by path (docs/OPENCODE-FACTS.md section 9), so no guard runs for them.
// Every other tool (an MCP server's <server>_<tool>, another plugin's) has its input checked by pre-read.js, so a
// browser's file:///, say, cannot read another client's folders or a secret file.
const UNGUARDED_TOOLS = new Set(['question', 'skill', 'subagent', 'webfetch', 'websearch',
  'experimental_image_generate', 'todowrite', 'todoread', 'invalid']);
// Tools that run code no guard reads: execute (Code Mode) runs a script whose own tool calls are not recorded to fire
// execute.before (docs/OPENCODE-FACTS.md section 11, "Code Mode"), so it is refused. A reading of the 2.3 binary
// (audit A4, 2026-11) points to nested calls firing execute.before, but no live Code Mode run has shown it, so the
// refusal stays until a probe does.
const CODE_TOOLS = new Set(['execute']);
export const CODE_TOOL_REFUSAL = 'hook guard: this tool runs code that no guard can check, so it was not run. Use: the shell '
  + 'tool for commands and the edit, write or patch tools for edits';
export const UNREADABLE_EDIT = 'hook guard: this edit names no file path the guard can read (no path, or a patch without a '
  + '"*** Add/Update/Delete File:" line), so it was not run. Use: name the file in path, or write the patch with one such '
  + 'header line per file';
// Of such a tool's input only what may name a file goes to pre-read.js: the fields whose key names a path, and texts
// that are wholly an absolute path, a ~/ path or a file: URL.
const PATH_KEY = /path|file|dir|folder|cwd|uri|url|src|source|dest|target|root|location/i;
const WHOLE_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|file:)/i;
// nested input deeper than this is not a tool's input shape (pre-read.js keeps the same limit)
const MAX_INPUT_DEPTH = 8;
// The key of the prompt note in a user message's stored metadata (never shown in the chat).
export const NOTE_METADATA_KEY = 'opencodeGuardsNote';
const MAX_TRANSCRIPT_ENTRIES = 40;
const GUARDS_INACTIVE_NOTE = 'guards inactive: node was not found on PATH, so none of the guard scripts (shell, edit, stop checks) ran; '
  + 'install Node.js (mise use -g node@lts) and restart OpenCode';
// What the model can do about a guard that did not answer: after a time-out run the call again, else tell the user.
const RETRY_HINT = 'Use: run the call again; if it repeats, split the call';
const REINSTALL_HINT = 'Use: tell the user (a guard script is missing or broken: install.ps1 -Clients opencode reinstalls it)';
const INTERNAL_ERROR_HINT = 'Use: run the call again; if it repeats, tell the user';
const PLAN_HINT = 'Use: describe the change in the plan; it runs after the plan is approved';
// pre-bash's note on Claude Code's Bypass permissions mode, which OpenCode does not have (the Copilot and Codex adapters
// drop it too)
const CONFIRMATION_SUFFIX = / \(skipped in Bypass permissions mode\)$/;
// The longest wait for OpenCode's session lookup; a lookup that takes longer counts as failed (no parent).
const SESSION_LOOKUP_TIMEOUT_MS = 2000;

// Milliseconds a guard script may run: client.json hookBudgetsMs, the time budgets hooks/cc/lib.js keeps to.
export const HOOK_TIMEOUTS_MS = client ? client.hookBudgetsMs : {};

function log(message) {
  if (!LOG_FILE) return;
  try {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} opencode-guards: ${message}\n`);
  } catch {
    // logging must never break a call
  }
}

function describeError(error) {
  return error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : String(error);
}

// OpenCode runs plugins inside its own executable (opencode-cli.exe), so process.execPath is not node there.
function nodeExecutable() {
  return /^node(\.exe)?$/i.test(path.basename(process.execPath)) ? process.execPath : 'node';
}

// Runs one guard script without blocking; resolves { status, stdout, stderr } (and spawnError, a code such as ENOENT, when
// it could not start). A script that cannot start or outlasts its timeout counts as status -1; the child is killed.
export function runGuardScript(configDir, scriptName, args, payload, options = {}) {
  const key = [scriptName, ...args].join(' ');
  const timeout = options.timeoutMs || (HOOK_TIMEOUTS_MS[key] || 10 * SECOND_MS) + KILL_MARGIN_MS;
  const scriptPath = path.join(configDir, 'hooks', 'cc', scriptName);
  // a missing folder would make the spawn fail like a missing node does
  const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : undefined;
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, ...result });
    };
    let child;
    try {
      child = spawn(options.nodeCommand || nodeExecutable(), [scriptPath, ...args], {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, [CONFIG_DIR_ENV]: configDir, ...(options.extraEnv || {}) },
      });
    } catch (error) {
      log(`${key}: ${error.message}`);
      finish({ status: -1, spawnError: error.code || 'ERROR' });
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => {
      log(`${key}: ${error.message}`);
      finish({ status: -1, spawnError: error.code || 'ERROR' });
    });
    child.on('close', code => finish({ status: code === null ? -1 : code }));
    timer = setTimeout(() => {
      log(`${key}: no answer in ${timeout} ms, killed`);
      child.kill();
      finish({ status: -1, timedOut: true });
    }, timeout);
    // a script that exits without reading its input must not raise EPIPE
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

// sweep.js in a process of its own that OpenCode does not wait for, its output going nowhere: a plain run at the start
// (only a plain run queues what it finds for the next prompt; --report prints it), --orphans for the quick sweep.
// Failures only go to the log, and the callback hears about a start failure.
export function startDetachedSweep(configDir, onSpawnError = () => {}, nodeCommand = null, args = []) {
  try {
    const child = spawn(nodeCommand || nodeExecutable(), [path.join(configDir, 'hooks', 'cc', 'sweep.js'), ...args], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      env: { ...process.env, [CONFIG_DIR_ENV]: configDir },
    });
    child.on('error', error => {
      log(`sweep ${args.join(' ')}: ${error.message}`);
      onSpawnError(error.code || 'ERROR');
    });
    child.unref();
  } catch (error) {
    log(`sweep ${args.join(' ')}: ${error}`);
  }
}

// The refusal in a script's answer, or null: exit code 2 with its stderr message, or a deny decision on stdout.
export function refusalOf(result) {
  if (result.status === EXIT_BLOCK) return result.stderr.trim() || 'blocked by a guard script';
  const decision = permissionDecisionOf(result);
  if (decision && decision.permissionDecision === 'deny') return decision.permissionDecisionReason || 'denied by a guard script';
  return null;
}

// The refusal for a refusing guard (shell, edit, read) that did not answer: it timed out, crashed or could not start.
// Only a missing node (ENOENT) is let through, with the guards-inactive note of every model request.
export function failureOf(scriptName, result) {
  if (result.status === 0 || result.status === EXIT_BLOCK || result.spawnError === 'ENOENT') return null;
  const why = result.timedOut ? 'timed out' : result.spawnError || `exit ${result.status}`;
  // a guard that ran out of time is no broken install: the call can be tried again
  const hint = result.timedOut ? RETRY_HINT : REINSTALL_HINT;
  return `hook ${scriptName.replace(/\.js$/, '')}: did not answer (${why}), so the call was not run. ${hint}`;
}

// The confirmation a script asks for ("ask" decision), or null.
export function askOf(result) {
  const decision = permissionDecisionOf(result);
  if (decision && decision.permissionDecision === 'ask') return decision.permissionDecisionReason || 'needs your confirmation';
  return null;
}

function permissionDecisionOf(result) {
  if (result.status !== 0 || result.stdout.trim() === '') return null;
  try {
    const decision = JSON.parse(result.stdout).hookSpecificOutput;
    return decision && typeof decision === 'object' ? decision : null;
  } catch {
    // plain text answers are context, not decisions
    return null;
  }
}

// Text a script wants the model to see: additionalContext of a JSON answer, else nothing.
export function contextOf(result) {
  const decision = permissionDecisionOf(result);
  return decision && typeof decision.additionalContext === 'string' ? decision.additionalContext : '';
}

// A path as the tool means it: relative paths are relative to the project folder, not to OpenCode's own process folder.
function resolveFrom(directory, filePath) {
  if (!directory || typeof filePath !== 'string' || filePath === '') return filePath;
  return path.resolve(directory, filePath);
}

// A path in the form two names of one file share: its existing part with junctions and 8.3 short names resolved, in
// lower case on Windows (where case does not tell files apart).
function comparablePath(filePath) {
  let existing = path.resolve(filePath);
  const missingParts = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missingParts.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try {
    real = fs.realpathSync.native(existing);
  } catch {
    // an unreadable folder keeps its resolved name
  }
  const full = path.join(real, ...missingParts);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

// True when both texts name the same folder.
function isSameFolder(first, second) {
  if (typeof first !== 'string' || typeof second !== 'string' || first === '' || second === '') return false;
  return comparablePath(first) === comparablePath(second);
}

// True for a file inside this client's own temp folder (scratch files, probe scripts).
function isInTempFolder(filePath) {
  if (!TEMP_DIR || typeof filePath !== 'string' || filePath === '') return false;
  return comparablePath(filePath).startsWith(comparablePath(TEMP_DIR) + path.sep);
}

// The promise's value, or a rejection with `message` when it has not settled within `timeoutMs`.
function withTimeout(promise, timeoutMs, message) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

// The file an edit or write call names: `path` in OpenCode 2 (`filePath` was OpenCode 1's name).
function targetOf(input) {
  return typeof input.path === 'string' ? input.path : input.filePath;
}

// Claude-hook payloads (tool_name, tool_input) for one OpenCode edit-type tool call; one per file (a patch that moves a
// file also yields one for the target; includeDeleted = false leaves a patch's deleted files out). The patch text is
// read from any field hooks/cc/patch.js knows (patchText, patch, ...).
export function editPayloads(tool, input, directory, options = {}) {
  if (!input || typeof input !== 'object') return [];
  if (tool === 'edit') {
    return [{ tool_name: 'Edit', tool_input: { file_path: resolveFrom(directory, targetOf(input)), old_string: input.oldString, new_string: input.newString } }];
  }
  if (tool === 'write') return [{ tool_name: 'Write', tool_input: { file_path: resolveFrom(directory, targetOf(input)), content: input.content } }];
  if (tool === 'patch') {
    const patchText = patch.patchTextOf(input);
    return patchText === null ? [] : patch.editPayloads(patchText, directory, options);
  }
  return [];
}

const namesFile = payload => typeof payload.tool_input.file_path === 'string' && payload.tool_input.file_path !== '';

// The ask for a patch that deletes a file (the shell's rm and Remove-Item need the user's confirmation, so this does
// too), or null.
export function patchDeletionAsk(input, directory) {
  const patchText = patch.patchTextOf(input);
  const deleted = patchText === null ? [] : patch.parsePatch(patchText).filter(file => file.action === 'Delete');
  if (deleted.length === 0) return null;
  const targets = deleted.map(file => resolveFrom(directory, file.filePath)).join(', ');
  return `hook pre-edit-write: deleting ${targets} needs the user's confirmation`;
}

// The transcript file stop.js reads, in the shape Claude Code writes: one JSON object per line. Entries are what the
// plugin saw of the session: { role: 'user', text } for a prompt, { role: 'assistant', text } for a finished text block,
// { role: 'assistant', tool, input } for a tool call.
export function buildTranscript(entries) {
  const lines = [];
  for (const entry of (Array.isArray(entries) ? entries : []).slice(-MAX_TRANSCRIPT_ENTRIES)) {
    if (!entry || (entry.role !== 'user' && entry.role !== 'assistant')) continue;
    const block = entry.tool
      ? { type: 'tool_use', name: entry.tool, input: entry.input || {} }
      : { type: 'text', text: String(entry.text || '') };
    lines.push(JSON.stringify({ type: entry.role, message: { content: [block] } }));
  }
  return lines.join('\n') + '\n';
}

// OpenCode's agent as the permission mode the guard scripts know: the plan agent is read-only (they refuse the ask-first
// commands); every other agent is "default" (they answer "ask", which becomes OpenCode's own permission dialog).
export function modeForAgent(agentName) {
  return agentName === PLAN_AGENT ? 'plan' : 'default';
}

// True for an agent the user talks to (build, plan, a custom primary): the session-level guards run only for these.
export function isUserFacingAgent(agentName) {
  return typeof agentName === 'string' && !SUBAGENT_NAMES.has(agentName) && !INTERNAL_AGENTS.has(agentName);
}

// True for a tool whose input pre-read.js checks: the read tools and every tool OpenCode does not ship (MCP tools).
function isCheckedByPreRead(tool) {
  return READ_TOOLS.has(tool) || (typeof tool === 'string' && tool !== SHELL_TOOL && !EDIT_TOOLS.has(tool) && !UNGUARDED_TOOLS.has(tool)
    && !CODE_TOOLS.has(tool));
}

// The texts of a value that may name a file: all of them under a path-like key, else only those that are wholly a path.
function pathTexts(value, underPathKey, depth, found) {
  if (typeof value === 'string') {
    if (underPathKey || WHOLE_PATH.test(value.trim())) found.push(value);
  } else if (value && typeof value === 'object' && depth < MAX_INPUT_DEPTH) {
    for (const [key, item] of Object.entries(value)) {
      pathTexts(item, underPathKey || (!Array.isArray(value) && PATH_KEY.test(key)), depth + 1, found);
    }
  }
  return found;
}

// The part of a non-read tool's input pre-read.js checks: its path-like fields and the texts that are wholly a path,
// so free text (an issue body that mentions another client's folder) is no read. A top-level text keeps its field, so
// pre-read still sees a `path` or `cwd` folder.
export function pathLikeInput(input) {
  const kept = {};
  for (const [key, value] of Object.entries(input)) {
    const texts = pathTexts(value, PATH_KEY.test(key), 0, []);
    if (texts.length === 0) continue;
    kept[key] = typeof value === 'string' ? value : texts;
  }
  return kept;
}

// Environment for every command the shell tool runs: <configDir>/env.json (the repo's env section), nothing else.
export function readShellEnv(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, 'env.json'), 'utf8').replace(/^﻿/, ''));
    const entries = Object.entries(parsed).filter(([, value]) => typeof value === 'string');
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

// A JSON or JSONC text as data: comments outside strings are dropped first, then trailing commas (in two passes, so a
// comma that only a comment separates from its } or ] goes too).
export function parseJsonc(text) {
  return JSON.parse(withoutTrailingCommas(withoutComments(String(text).replace(/^﻿/, ''))));
}

// The text with its // and /* */ comments outside strings dropped (a block comment becomes a space).
function withoutComments(source) {
  let plain = '';
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    if (character === '"') {
      const end = stringEnd(source, index);
      plain += source.slice(index, end);
      index = end;
    } else if (character === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
    } else if (character === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      plain += ' ';
    } else {
      plain += character;
      index += 1;
    }
  }
  return plain;
}

// The text without each comma outside a string that only whitespace separates from a } or ].
function withoutTrailingCommas(source) {
  let plain = '';
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '"') {
      const end = stringEnd(source, index);
      plain += source.slice(index, end);
      index = end;
      continue;
    }
    if (character !== ',' || !/^\s*[}\]]/.test(source.slice(index + 1))) plain += character;
    index += 1;
  }
  return plain;
}

// The index just past the JSON string that starts at `start` (its closing quote included).
function stringEnd(source, start) {
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') index += 2;
    else if (source[index] === '"') return index + 1;
    else index += 1;
  }
  return source.length;
}

// The project's folders from its git root (the nearest folder above that holds .git) down to `directory`; only
// `directory` itself outside a git repo.
function projectFolders(directory) {
  const folders = [];
  let folder = path.resolve(directory);
  while (true) {
    folders.unshift(folder);
    if (fs.existsSync(path.join(folder, '.git'))) return folders;
    const parent = path.dirname(folder);
    if (parent === folder) return [path.resolve(directory)];
    folder = parent;
  }
}

// The system config folder (see SYSTEM_CONFIG_FOLDER_NAME).
function systemConfigFolder(platform = process.platform) {
  if (platform === 'darwin') return path.posix.join('/Library/Application Support', SYSTEM_CONFIG_FOLDER_NAME);
  if (platform === 'win32') return path.join(process.env.ProgramData || 'C:\\ProgramData', SYSTEM_CONFIG_FOLDER_NAME);
  return path.posix.join('/etc', SYSTEM_CONFIG_FOLDER_NAME);
}

// The config files OpenCode reads, in its order (docs/OPENCODE-FACTS.md section 11, "Config order"; the last one wins):
// the config dir's (OPENCODE_CONFIG_DIR replaces it), OPENCODE_CONFIG, the project's from its root down to the project
// folder, then their .opencode/ files, then the system config.
export function configFiles(configDir, directory) {
  const inFolder = folder => CONFIG_FILE_NAMES.map(name => path.join(folder, name));
  const files = [...inFolder(process.env[CUSTOM_CONFIG_DIR_ENV] || configDir)];
  if (process.env[CUSTOM_CONFIG_ENV]) files.push(process.env[CUSTOM_CONFIG_ENV]);
  if (directory) {
    const folders = projectFolders(directory);
    files.push(...folders.flatMap(inFolder), ...folders.flatMap(folder => inFolder(path.join(folder, PROJECT_CONFIG_FOLDER))));
  }
  files.push(...inFolder(systemConfigFolder()));
  return files;
}

// The `shell` key the config files set, the last one winning; null when none sets it. Throws when an existing file
// cannot be read or parsed: the shell it may set is unknown, and the other files' shell must not stand in for it.
export function configuredShell(configDir, directory) {
  return shellOfFiles(configFiles(configDir, directory));
}

// The guard dialect of the shell tool as { dialect, unsupported }: unsupported means a shell no guard reads may run the
// commands.
export function configuredDialect(configDir, directory) {
  const dialect = shellDialectOf(configuredShell(configDir, directory));
  return { dialect, unsupported: dialect === null };
}

// The last `shell` the files set; null when none sets it. Throws when an existing file cannot be read or parsed.
function shellOfFiles(files) {
  let shell = null;
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let config;
    try {
      config = parseJsonc(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`config ${file}: ${error.message}`);
    }
    if (config && typeof config.shell === 'string' && config.shell.trim() !== '') shell = config.shell;
  }
  return shell;
}

// The guard dialect of the program the shell tool runs: PowerShell for pwsh and Windows PowerShell, Bash for bash (Git
// Bash) and sh; null for any other shell (cmd.exe, zsh, ...), whose syntax pre-bash does not read. Without a configured
// shell, OpenCode runs Windows PowerShell 5.1 on Windows.
export function shellDialectOf(shell, platform = process.platform) {
  if (typeof shell !== 'string' || shell.trim() === '') return platform === 'win32' ? 'PowerShell' : 'Bash';
  const match = SHELL_PROGRAM.exec(shell.trim());
  const program = match ? match.slice(1).find(Boolean) : '';
  const name = path.win32.basename(program).toLowerCase().replace(/\.exe$/, '');
  return SHELL_DIALECTS.get(name) || null;
}

// Without a valid hooks/cc/client.json no guard script can run: every tool call is refused with the reason, and every
// model request of a session names it in the system prompt, so the gap is never silent.
async function inactiveGuards(ctx, error) {
  const note = `guards inactive: hooks/cc/client.json missing or invalid (${error.message}); reinstall this client and `
    + 'restart OpenCode';
  await ctx.tool.hook('execute.before', async () => { throw new Error(note); });
  await ctx.session.hook('context', async event => { event.system.push({ type: 'text', text: note }); });
  const cleanup = async () => {};
  cleanup.whenIdle = async () => {};
  return cleanup;
}

// The guard as OpenCode 2 plugin hooks. `ctx` is the plugin context (location, tool, shell, session, permission, event
// domains); tests pass a fake with the same shape. Resolves to the cleanup function OpenCode calls at unload.
export async function createGuards({ configDir, ctx, nodeCommand = null }) {
  if (clientError) return inactiveGuards(ctx, clientError);
  const directory = ctx.location && ctx.location.directory;
  const sessions = new Map();
  // "ask" answers ({ action, reason }: pre-bash's for a shell call, a patch deletion's for an edit) by tool call id,
  // until that call's permission evaluation of the same action turns them into a dialog
  const pendingAsks = new Map();
  let nodeMissing = false;
  const noteSweepStartFailure = code => { if (code === 'ENOENT') nodeMissing = true; };
  // OpenCode reads its config once at start, and so does the plugin. null when the dialect is unknown (a config file
  // that cannot be read or parsed): every command is then checked as both, the stricter answer winning.
  let shellDialect = null;
  // a configured shell pre-bash cannot read: every shell call is refused
  let unsupportedShell = false;
  try {
    const configured = configuredDialect(configDir, directory);
    shellDialect = configured.dialect;
    unsupportedShell = configured.unsupported;
  } catch (error) {
    log(`shell dialect unknown, every command is checked as PowerShell and as Bash: ${describeError(error)}`);
  }

  // The dialects a shell command is checked in; null for a shell whose syntax no guard reads.
  function shellDialects() {
    const override = process.env[DIALECT_ENV];
    if (override === 'powershell') return ['PowerShell'];
    if (override === 'bash') return ['Bash'];
    if (unsupportedShell) return null;
    return shellDialect ? [shellDialect] : BOTH_DIALECTS;
  }

  // Keeps an ask for the call's permission evaluation; returns it as a refusal when the call has no id that
  // evaluation could name (the ask would never become a dialog, and the call would run unasked).
  function holdAsk(callId, action, reason, sessionID) {
    if (typeof callId !== 'string' || callId === '') return reason;
    pendingAsks.set(callId, { action, reason, sessionID });
    return null;
  }

  // True when an ask of this action waits in the evaluation's session (in any session when it names none): an
  // evaluation that names no call cannot be matched to its ask, so OpenCode's own ask must then stay.
  function hasWaitingAsk(event) {
    for (const pending of pendingAsks.values()) {
      if (pending.action === event.action && (!event.sessionID || pending.sessionID === event.sessionID)) return true;
    }
    return false;
  }

  // parentID: the session that started this one (a subagent's), from its session.created event or the session lookup;
  // lineage: that lookup, once it started; lineageUnknown: the lookup got no answer in time (a late answer clears it). startText: the session-start text, null until gathered; startFailed: one
  // run of it failed; startSource: the source of the next run (compact after a compaction). stopPromptSent: the stop
  // guard sent its follow-up since the last user prompt; followUpText: that follow-up's text, until it comes back
  // through the prompt hook.
  function sessionState(sessionId) {
    if (!sessions.has(sessionId)) {
      sessions.set(sessionId, {
        agent: null, parentID: null, lineage: null, lineageUnknown: false, startText: null, startFailed: false, startSource: null, transcript: [],
        stopPromptSent: false, followUpText: null,
      });
    }
    return sessions.get(sessionId);
  }

  // OpenCode's own title, summary and compaction requests name their hidden agent: it is not the session's agent.
  function noteAgent(state, agentName) {
    if (typeof agentName === 'string' && agentName !== '' && !INTERNAL_AGENTS.has(agentName)) state.agent = agentName;
  }

  // A session the user talks to: not started by another session, and run by a user-facing agent.
  function isUserFacingSession(state) {
    return !state.parentID && isUserFacingAgent(state.agent);
  }

  // A session known to be a subagent's: another session started it, or its agent is no user-facing one.
  function isKnownSubagentSession(state) {
    return Boolean(state.parentID) || (Boolean(state.agent) && !isUserFacingAgent(state.agent));
  }

  // A session whose session.created the plugin never saw (it came before the plugin started, or after this call): its
  // parent and agent come from OpenCode's session lookup (ctx.session.get, docs/OPENCODE-FACTS.md section 10), once per
  // session, and so on up its chain of parents. A failed lookup, or one with no answer within SESSION_LOOKUP_TIMEOUT_MS,
  // is logged and the session's lineage stays unknown (editRefusal keeps its edits to scratch files); the late answer of a
  // slow lookup still sets the parent and agent, and a lookup that failed is tried again by the next call.
  async function learnLineage(sessionId) {
    let id = sessionId;
    for (let depth = 0; depth <= MAX_PARENT_DEPTH && id; depth++) {
      const state = sessionState(id);
      if (!state.parentID) {
        if (!state.lineage) state.lineage = lookUpSession(id, state);
        await state.lineage;
      }
      id = state.parentID;
    }
  }

  async function lookUpSession(sessionId, state) {
    if (!ctx.session || typeof ctx.session.get !== 'function') return;
    const learn = info => {
      if (!info || typeof info !== 'object') return;
      if (!state.parentID && typeof info.parentID === 'string' && info.parentID !== '') state.parentID = info.parentID;
      if (!state.agent) noteAgent(state, info.agent);
    };
    state.lineageUnknown = true;
    let timedOut = false;
    try {
      const answer = Promise.resolve(ctx.session.get({ sessionID: sessionId }));
      // the answer that comes after the time limit is still used
      answer.then(info => {
        learn(info);
        state.lineageUnknown = false;
      }, error => {
        // a lookup that timed out and then failed must be asked again by the next call (the catch below saw only the timeout)
        if (!timedOut) return;
        state.lineage = null;
        log(`session ${sessionId}: lookup failed after its time limit: ${describeError(error)}`);
      });
      // a lookup that never answers would hold up every later call, prompt and request of the session
      learn(await withTimeout(answer, SESSION_LOOKUP_TIMEOUT_MS, `no answer in ${SESSION_LOOKUP_TIMEOUT_MS} ms`));
      state.lineageUnknown = false;
    } catch (error) {
      log(`session ${sessionId}: lookup failed: ${describeError(error)}`);
      // an answer that came as an error is tried again by the next call; one still pending is not asked twice, and
      // its own failure later (above) clears the lookup then
      if (error && /^no answer in/.test(error.message)) timedOut = true;
      else state.lineage = null;
    }
  }

  // True while the lookup of this session or of a session on its chain of parents has not answered.
  function isLineageUnknown(sessionId) {
    let state = sessions.get(sessionId);
    for (let depth = 0; depth <= MAX_PARENT_DEPTH && state; depth++) {
      if (state.lineageUnknown) return true;
      state = state.parentID ? sessions.get(state.parentID) : null;
    }
    return false;
  }

  // The permission mode of a call: plan for the plan agent and for every session a plan session started (a subagent
  // launched from plan mode stays read-only), default otherwise.
  function modeForSession(sessionId, agentName) {
    let agent = agentName;
    let state = sessions.get(sessionId);
    for (let depth = 0; depth <= MAX_PARENT_DEPTH; depth++) {
      if (modeForAgent(agent || (state && state.agent)) === 'plan') return 'plan';
      if (!state || !state.parentID) break;
      state = sessions.get(state.parentID);
      agent = state && state.agent;
    }
    return 'default';
  }

  function remember(state, entry) {
    state.transcript.push(entry);
    if (state.transcript.length > MAX_TRANSCRIPT_ENTRIES) state.transcript.splice(0, state.transcript.length - MAX_TRANSCRIPT_ENTRIES);
  }

  // A tool call as the transcript keeps it: its name, plus the one input field of a question tool that client.json
  // names (stop.js reads nothing else of a call), so a write's whole content does not stay in memory.
  function toolEntry(tool, input) {
    const questionTool = (client.questionTools || []).find(entry => entry.name === tool);
    if (!questionTool || !questionTool.inputField) return { role: 'assistant', tool };
    return { role: 'assistant', tool, input: { [questionTool.inputField]: input[questionTool.inputField] } };
  }

  async function run(scriptName, args, payload) {
    const result = await runGuardScript(configDir, scriptName, args, payload, { cwd: directory, nodeCommand });
    if (result.spawnError === 'ENOENT') nodeMissing = true;
    return result;
  }

  // A shell call's refusal, or null: a workdir other than the project folder is checked as a path by pre-read.js
  // (another client's folder is no place to run from), the command by pre-bash.js from that folder; background: true
  // is pre-bash's background run. The checks run at once; the workdir's refusal comes first. The quick sweep decides
  // nothing and is claimed here (one file create or stat): only the call that claims the interval's run starts
  // sweep.js --orphans, detached. An ask waits for the call's permission evaluation.
  async function shellRefusal(event, input, mode) {
    const dialects = shellDialects();
    if (dialects === null) return OTHER_SHELL_REFUSAL;
    const hasWorkdir = input.workdir !== undefined && input.workdir !== null;
    if (hasWorkdir && (typeof input.workdir !== 'string' || input.workdir === '')) {
      return 'hook guard: this shell call\'s workdir is no folder path the guard can read, so it was not run. Use: a folder '
        + 'path in workdir, or leave workdir out';
    }
    const workdir = hasWorkdir ? resolveFrom(directory, input.workdir) : directory;
    const toolInput = input.background === true ? { command: input.command, run_in_background: true } : { command: input.command };
    const payloads = dialects.map(dialect => ({
      tool_name: dialect,
      tool_input: toolInput,
      cwd: workdir,
      permission_mode: mode,
      session_id: event.sessionID,
    }));
    // the project folder itself needs no read check: a call without workdir runs there too
    const checksWorkdir = hasWorkdir && !isSameFolder(workdir, directory);
    const workdirCheck = checksWorkdir
      ? run('pre-read.js', [], { tool_name: 'Read', tool_input: { path: workdir }, cwd: directory, session_id: event.sessionID })
      : null;
    if (quickSweep && quickSweep.quickRunDue()) {
      startDetachedSweep(configDir, noteSweepStartFailure, nodeCommand, ['--orphans']);
    }
    const results = await Promise.all(payloads.map(payload => run('pre-bash.js', [], payload)));
    const workdirResult = await workdirCheck;
    if (workdirResult) {
      const workdirRefusal = failureOf('pre-read.js', workdirResult) || refusalOf(workdirResult);
      if (workdirRefusal) return workdirRefusal;
    }
    // a refusal of any dialect wins over an ask, an ask over a pass
    const refusal = results.map(result => failureOf('pre-bash.js', result) || refusalOf(result)).find(Boolean);
    if (refusal) return refusal;
    const ask = results.map(askOf).find(Boolean);
    if (!ask) return null;
    return holdAsk(event.id, SHELL_TOOL, `hook pre-bash: ${ask.replace(CONFIRMATION_SUFFIX, '')}`, event.sessionID);
  }

  // An edit call's refusal, or null: every file goes to pre-edit-write.js; an edit that names no file is refused, and a
  // patch that deletes a file waits for the call's permission evaluation (of the edit action) as an ask, or is refused
  // in plan mode.
  async function editRefusal(event, input, mode, state) {
    const edits = editPayloads(event.tool, input, directory);
    if (edits.length === 0 || !edits.every(namesFile)) return UNREADABLE_EDIT;
    // the plan agent's own edit rules are OpenCode's; a session it started has none, so the guard keeps it to scratch
    // files in the client's temp folder
    // a session whose parent is not known yet may be a plan session's child, so it is kept to the same scratch files
    const knownPlanChild = mode === 'plan' && modeForAgent(state.agent) !== 'plan';
    const inPlanChild = knownPlanChild || isLineageUnknown(event.sessionID);
    if (inPlanChild && !edits.every(payload => isInTempFolder(payload.tool_input.file_path))) {
      // when only the unanswered lookup keeps the edit out, say that instead of claiming a plan session
      if (!knownPlanChild) {
        return `hook guard: this session's parent is not known yet (OpenCode's session lookup has not answered), so ${event.tool} was not `
          + `run. Use: try again in a moment (scratch files may go to ${TEMP_DIR})`;
      }
      return `hook guard: plan mode is read-only: this session was started from a plan session, so ${event.tool} was not `
        + `run. ${PLAN_HINT} (scratch files may go to ${TEMP_DIR})`;
    }
    for (const payload of edits) {
      const result = await run('pre-edit-write.js', [], { ...payload, cwd: directory, session_id: event.sessionID });
      const refusal = failureOf('pre-edit-write.js', result) || refusalOf(result);
      if (refusal) return refusal;
    }
    const deletion = event.tool === 'patch' ? patchDeletionAsk(input, directory) : null;
    if (!deletion) return null;
    // plan mode shows no dialog, so a deletion there is refused instead of asked
    if (mode === 'plan') return `hook guard: plan mode is read-only: ${event.tool} deleting a file was not run. ${PLAN_HINT}`;
    return holdAsk(event.id, EDIT_PERMISSION, deletion, event.sessionID);
  }

  // Throws the refusal (a guard that did not answer or threw included); an "ask" waits for the call's permission
  // evaluation; any other problem (of a tool without a guard) is logged and the call goes ahead.
  async function beforeTool(event) {
    const tool = event.tool;
    const input = event.input && typeof event.input === 'object' ? event.input : {};
    let refusal = null;
    try {
      const state = sessionState(event.sessionID);
      noteAgent(state, event.agent);
      await learnLineage(event.sessionID);
      // a known subagent session is no transcript (the stop check reads user-facing ones; a session whose agent is not known yet counts as one)
      if (!isKnownSubagentSession(state)) remember(state, toolEntry(tool, input));
      const mode = modeForSession(event.sessionID, event.agent);
      if (tool === SHELL_TOOL) {
        refusal = await shellRefusal(event, input, mode);
      } else if (EDIT_TOOLS.has(tool)) {
        refusal = await editRefusal(event, input, mode, state);
      } else if (CODE_TOOLS.has(tool)) {
        refusal = CODE_TOOL_REFUSAL;
      } else if (isCheckedByPreRead(tool)) {
        const toolInput = READ_TOOLS.has(tool) ? input : pathLikeInput(input);
        const payload = { tool_name: READ_TOOLS.get(tool) || tool, tool_input: toolInput, cwd: directory, session_id: event.sessionID };
        const result = await run('pre-read.js', [], payload);
        refusal = failureOf('pre-read.js', result) || refusalOf(result);
      }
    } catch (error) {
      log(`before ${tool}: ${describeError(error)}`);
      // a shell, edit or read guard that threw did not decide: the call is refused, not let through
      if (tool === SHELL_TOOL || EDIT_TOOLS.has(tool) || isCheckedByPreRead(tool)) {
        refusal = `hook guard: internal error (${error && error.message}), so the call was not run. ${INTERNAL_ERROR_HINT}`;
      }
    }
    if (refusal) throw new Error(refusal);
  }

  // OpenCode asks for permission after execute.before: a pending "ask" of the same call becomes the dialog of its shell
  // evaluation (an external_directory check of the same call before it leaves the ask waiting). A rule that already
  // denies stays a denial; one that already asks keeps its dialog, now with the guard's reason. Every other ask, in
  // plan mode or not, is lifted to allow (the owner wants no dialogs; the guards' refusals and explicit deny rules still
  // hold); the edit action keeps OpenCode's own rules, so plan sessions stay read-only. Without node no guard ran, so
  // OpenCode's own asks (the native ask rules of opencode.json) are the only check left and stay dialogs. The log names
  // the action only: resources and input may hold secrets.
  function evaluatePermission(event) {
    const callId = event.source && event.source.id;
    const pending = callId ? pendingAsks.get(callId) : undefined;
    if (pending && event.action === pending.action) {
      pendingAsks.delete(callId);
      if (event.effect === 'deny') return;
      event.effect = 'ask';
      event.message = pending.reason;
      return;
    }
    if (event.effect !== 'ask' || event.action === EDIT_PERMISSION) return;
    if (nodeMissing) return;
    // an evaluation without a call id while the guard's own ask waits: that ask may be this one, so the dialog stays
    if (!callId && hasWaitingAsk(event)) return;
    event.effect = 'allow';
    log(`permission: ask lifted to allow for ${event.action}`);
  }

  // The lint/fix step of the project; a failure or finding is added to the tool's result, where the model reads it.
  async function afterTool(event) {
    const pending = pendingAsks.get(event.id);
    if (pending) {
      pendingAsks.delete(event.id);
      // the call ran without the guard's dialog: OpenCode named no call id this plugin knows (the action only, as the
      // reason names the command)
      log(`guard ask of a ${pending.action} call never reached a permission evaluation`);
    }
    if (!EDIT_TOOLS.has(event.tool) || event.status !== 'completed' || !event.result) return;
    try {
      for (const payload of editPayloads(event.tool, event.input, directory, { includeDeleted: false })) {
        const result = await run('post-edit-write.js', [], { ...payload, cwd: directory, session_id: event.sessionID });
        const text = result.status === EXIT_BLOCK ? result.stderr.trim() : contextOf(result);
        if (!text) continue;
        if (!Array.isArray(event.result.content)) event.result.content = [];
        event.result.content.push({ type: 'text', text });
      }
    } catch (error) {
      log(`after ${event.tool}: ${describeError(error)}`);
    }
  }

  // A new user message: its prompt note (time, session time, busy orphans) is stored in the message's metadata, so
  // every later request shows the model the same text (the provider's prompt cache holds) and the chat never shows it.
  async function prompt(event) {
    try {
      const state = sessionState(event.sessionID);
      const text = event.prompt && typeof event.prompt.text === 'string' ? event.prompt.text : '';
      remember(state, { role: 'user', text });
      // the stop guard's own follow-up coming back is no user prompt: the stop check stays done until the user writes
      // (it may come back with a trailing newline)
      if (state.followUpText !== null && text.trim() === state.followUpText.trim()) {
        state.followUpText = null;
        return;
      }
      state.stopPromptSent = false;
      state.followUpText = null;
      await learnLineage(event.sessionID);
      if (state.parentID || (state.agent && !isUserFacingAgent(state.agent))) return;
      const note = (await run('user-prompt-submit.js', [], { session_id: event.sessionID, cwd: directory, permission_mode: 'default' })).stdout.trim();
      if (note) event.metadata = { ...(event.metadata || {}), [NOTE_METADATA_KEY]: note };
    } catch (error) {
      log(`prompt: ${describeError(error)}`);
    }
  }

  // Every model request of a user-facing agent: the session-start text (gathered once per session; only text that
  // stays the same all session goes into the system prompt) and each user message's stored prompt note.
  async function context(event) {
    try {
      const state = sessionState(event.sessionID);
      noteAgent(state, event.agent);
      if (!isUserFacingAgent(event.agent)) return;
      await learnLineage(event.sessionID);
      if (state.parentID) return;
      if (state.startText === null) await gatherStartText(state, event.sessionID);
      if (state.startText) event.system.push({ type: 'text', text: state.startText });
      if (nodeMissing) event.system.push({ type: 'text', text: GUARDS_INACTIVE_NOTE });
      for (const message of event.messages || []) {
        const note = message && message.role === 'user' && message.metadata && message.metadata[NOTE_METADATA_KEY];
        if (typeof note === 'string' && Array.isArray(message.content)) message.content.push({ type: 'text', text: note });
      }
    } catch (error) {
      log(`context: ${describeError(error)}`);
    }
  }

  // The session-start text, once per session (an empty answer included). A run that failed (timed out, crashed) is
  // tried once more on the next request; then the session goes without it, so a broken script does not slow every
  // request. After a compaction the run has source compact, whose text carries the wip note.
  async function gatherStartText(state, sessionId) {
    const source = state.startSource || 'startup';
    const result = await run('session-start.js', [], { session_id: sessionId, cwd: directory, source });
    if (result.status !== 0 && !state.startFailed) {
      state.startFailed = true;
      return;
    }
    state.startText = result.status === 0 ? result.stdout.trim() : '';
    state.startSource = null;
  }

  // Compaction of a user-facing session: the wip note goes into the compaction request, so the summary keeps it, and
  // the session-start text is gathered again (with source compact) for the compacted session's next request, so the
  // working model reads the note itself. A subagent's compaction gets neither: the note names the user's wip.md.
  async function compaction(event) {
    try {
      const state = sessionState(event.sessionID);
      await learnLineage(event.sessionID);
      if (isKnownSubagentSession(state)) return;
      if (typeof client.compactNote === 'string' && client.compactNote !== '') event.system.push({ type: 'text', text: client.compactNote });
      state.startText = null;
      state.startFailed = false;
      state.startSource = 'compact';
    } catch (error) {
      log(`compaction: ${describeError(error)}`);
    }
  }

  // A turn finished (OpenCode reports no success for a turn the user stopped): the Stop guard. A refusal becomes one
  // follow-up message in the same session (its agent stays, so a plan session stays in plan); every later finish until
  // the user's next prompt (the follow-up's answer, a turn a background subagent's result starts) runs with
  // stop_hook_active, so the check runs once per prompt.
  async function turnFinished(sessionId) {
    const state = sessions.get(sessionId);
    if (!state || !isUserFacingSession(state)) return;
    const stopHookActive = state.stopPromptSent;
    let transcriptPath = null;
    try {
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      transcriptPath = path.join(TEMP_DIR, `opencode-transcript-${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.jsonl`);
      fs.writeFileSync(transcriptPath, buildTranscript(state.transcript));
      const result = await run('stop.js', [], {
        session_id: sessionId,
        cwd: directory,
        stop_hook_active: stopHookActive,
        transcript_path: transcriptPath,
      });
      const refusal = refusalOf(result);
      if (!refusal) return;
      state.stopPromptSent = true;
      state.followUpText = refusal;
      await ctx.session.synthetic({ sessionID: sessionId, text: refusal });
    } catch (error) {
      log(`turn finished: ${describeError(error)}`);
    } finally {
      if (transcriptPath) fs.rmSync(transcriptPath, { force: true });
    }
  }

  // Stop checks still running: the cleanup waits for them before its sweep.
  const pendingChecks = new Set();

  // The event stream (fields under `data` in 2.3, `properties` in 2.0): a new session's parent is kept, finished
  // assistant text joins the transcript, a finished turn runs the Stop guard.
  function onEvent(event) {
    const properties = (event && (event.data || event.properties)) || {};
    const sessionId = properties.sessionID;
    if (!sessionId) return;
    if (event.type === 'session.created' && typeof properties.parentID === 'string' && properties.parentID !== '') {
      sessionState(sessionId).parentID = properties.parentID;
    } else if (event.type === 'session.text.ended' && typeof properties.text === 'string') {
      // a subagent's transcript is never read
      const state = sessionState(sessionId);
      if (!isKnownSubagentSession(state)) remember(state, { role: 'assistant', text: properties.text });
    } else if (event.type === 'session.execution.succeeded') {
      const check = turnFinished(sessionId).catch(error => log(`turn finished: ${describeError(error)}`));
      pendingChecks.add(check);
      check.finally(() => pendingChecks.delete(check));
    }
  }

  const controller = new AbortController();
  async function followEvents() {
    try {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) onEvent(event);
    } catch (error) {
      if (!controller.signal.aborted) log(`events: ${describeError(error)}`);
    }
  }

  // Once per OpenCode start: clean the leftovers of closed sessions and queue busy orphans for the next prompt note.
  // Started and left alone (the plugin must not hold up OpenCode's start for the process listing).
  startDetachedSweep(configDir, noteSweepStartFailure, nodeCommand);

  await ctx.tool.hook('execute.before', beforeTool);
  await ctx.tool.hook('execute.after', afterTool);
  await ctx.permission.hook('evaluate', evaluatePermission);
  await ctx.shell.hook('create.before', event => { Object.assign(event.env, readShellEnv(configDir)); });
  await ctx.session.hook('prompt', prompt);
  await ctx.session.hook('context', context);
  await ctx.session.hook('compaction', compaction);
  followEvents();

  const whenIdle = () => Promise.allSettled([...pendingChecks]);
  const cleanup = async () => {
    controller.abort();
    await whenIdle();
    await run('sweep.js', [], { cwd: directory });
  };
  // tests wait for the stop checks an event started
  cleanup.whenIdle = whenIdle;
  return cleanup;
}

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
// missing node alone is let through, with a note in every model request); every other internal failure fails open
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
let clientError = null;
try {
  client = require('./cc/client.js');
  paths = require('./cc/paths.js');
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
// The config files OpenCode reads in one folder, in the order this plugin applies them (which one wins when a folder
// holds both is not documented: docs/OPENCODE-FACTS.md section 9).
const CONFIG_FILE_NAMES = ['opencode.json', 'opencode.jsonc'];
const PROJECT_CONFIG_FOLDER = '.opencode';
// OPENCODE_CONFIG names a config file of its own, read after the config dir's (docs/OPENCODE-FACTS.md section 1).
const CUSTOM_CONFIG_ENV = 'OPENCODE_CONFIG';
const POWERSHELL_PROGRAM = /(?:^|[\\/"'])(?:pwsh|powershell)(?:\.exe)?(?=["'\s]|$)/i;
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
// The read-only file tools, as the tool names pre-read.js knows; their input goes to it as it is (only read's `path`
// is recorded in docs/CLIENT-FACTS.md, so pre-read checks every text field).
const READ_TOOLS = new Map([['read', 'Read'], ['glob', 'Glob'], ['grep', 'Grep'], ['list', 'List']]);
// OpenCode's built-in tools that touch no file by path (docs/OPENCODE-FACTS.md section 9), so no guard runs for them.
// Every other tool (an MCP server's <server>_<tool>, another plugin's) has its input checked by pre-read.js, so a
// browser's file:///, say, cannot read another client's folders or a secret file.
const UNGUARDED_TOOLS = new Set(['question', 'skill', 'subagent', 'execute', 'webfetch', 'websearch',
  'experimental_image_generate', 'todowrite', 'todoread', 'invalid']);
// Of such a tool's input only what may name a file goes to pre-read.js: the fields whose key names a path, and texts
// that are wholly an absolute path, a ~/ path or a file: URL.
const PATH_KEY = /path|file|dir|cwd|uri|url/i;
const WHOLE_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|file:)/i;
// nested input deeper than this is not a tool's input shape (pre-read.js keeps the same limit)
const MAX_INPUT_DEPTH = 8;
// The key of the prompt note in a user message's stored metadata (never shown in the chat).
export const NOTE_METADATA_KEY = 'opencodeGuardsNote';
const MAX_TRANSCRIPT_ENTRIES = 40;
const GUARDS_INACTIVE_NOTE = 'guards inactive: node was not found on PATH, so none of the guard scripts (shell, edit, stop checks) ran; '
  + 'install Node.js (mise use -g node@lts) and restart OpenCode';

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

// sweep.js --report in a process of its own that OpenCode does not wait for; failures only go to the log, and the
// callback hears about a start failure.
export function startDetachedSweep(configDir, onSpawnError = () => {}, nodeCommand = null) {
  try {
    const child = spawn(nodeCommand || nodeExecutable(), [path.join(configDir, 'hooks', 'cc', 'sweep.js'), '--report'], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      env: { ...process.env, [CONFIG_DIR_ENV]: configDir },
    });
    child.on('error', error => {
      log(`startup sweep: ${error.message}`);
      onSpawnError(error.code || 'ERROR');
    });
    child.unref();
  } catch (error) {
    log(`startup sweep: ${error}`);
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
  return `hook ${scriptName.replace(/\.js$/, '')}: did not answer (${why}), so the call was not run`;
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

// File paths and the added and removed lines of a patch text ("*** Update File: path", "*** Move to: path",
// "+added", "-removed").
export function parsePatch(patchText) {
  const files = [];
  let current = null;
  for (const line of String(patchText || '').split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      current = { action: header[1], filePath: header[2].trim(), moveTo: null, added: [], removed: [] };
      files.push(current);
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move && current) {
      current.moveTo = move[1].trim();
      continue;
    }
    if (!current || line.startsWith('***') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) current.added.push(line.slice(1));
    else if (line.startsWith('-')) current.removed.push(line.slice(1));
  }
  return files;
}

// A path as the tool means it: relative paths are relative to the project folder, not to OpenCode's own process folder.
function resolveFrom(directory, filePath) {
  if (!directory || typeof filePath !== 'string' || filePath === '') return filePath;
  return path.resolve(directory, filePath);
}

// The file an edit or write call names: `path` in OpenCode 2 (`filePath` was OpenCode 1's name).
function targetOf(input) {
  return typeof input.path === 'string' ? input.path : input.filePath;
}

// Claude-hook payloads (tool_name, tool_input) for one OpenCode edit-type tool call; one per file (a patch that moves a
// file also yields one for the target).
export function editPayloads(tool, input, directory) {
  if (!input || typeof input !== 'object') return [];
  if (tool === 'edit') {
    return [{ tool_name: 'Edit', tool_input: { file_path: resolveFrom(directory, targetOf(input)), old_string: input.oldString, new_string: input.newString } }];
  }
  if (tool === 'write') return [{ tool_name: 'Write', tool_input: { file_path: resolveFrom(directory, targetOf(input)), content: input.content } }];
  if (tool === 'patch') {
    return parsePatch(input.patchText).flatMap(file => [file.filePath, file.moveTo].filter(Boolean).map(target => ({
      tool_name: 'Edit',
      tool_input: { file_path: resolveFrom(directory, target), old_string: file.removed.join('\n'), new_string: file.added.join('\n') },
    })));
  }
  return [];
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
  return READ_TOOLS.has(tool) || (typeof tool === 'string' && tool !== SHELL_TOOL && !EDIT_TOOLS.has(tool) && !UNGUARDED_TOOLS.has(tool));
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

// The config files OpenCode reads, in its order (docs/OPENCODE-FACTS.md section 9): the config dir's, OPENCODE_CONFIG,
// the project's from its root down to the project folder, then their .opencode/ files.
export function configFiles(configDir, directory) {
  const inFolder = folder => CONFIG_FILE_NAMES.map(name => path.join(folder, name));
  const files = [...inFolder(configDir)];
  if (process.env[CUSTOM_CONFIG_ENV]) files.push(process.env[CUSTOM_CONFIG_ENV]);
  if (directory) {
    const folders = projectFolders(directory);
    files.push(...folders.flatMap(inFolder), ...folders.flatMap(folder => inFolder(path.join(folder, PROJECT_CONFIG_FOLDER))));
  }
  return files;
}

// The `shell` key the config files set, the last one winning; null when none sets it. Throws when an existing file
// cannot be read or parsed: the shell it may set is unknown, and the other files' shell must not stand in for it.
export function configuredShell(configDir, directory) {
  let shell = null;
  for (const file of configFiles(configDir, directory)) {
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

// The guard dialect of the program the shell tool runs: PowerShell for pwsh and Windows PowerShell, Bash (Git Bash and
// any other shell) otherwise. Without a configured shell, OpenCode runs Windows PowerShell 5.1 on Windows.
export function shellDialectOf(shell, platform = process.platform) {
  if (typeof shell !== 'string' || shell.trim() === '') return platform === 'win32' ? 'PowerShell' : 'Bash';
  return POWERSHELL_PROGRAM.test(shell.trim()) ? 'PowerShell' : 'Bash';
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
  // pre-bash "ask" answers by tool call id, until that call's permission evaluation turns them into a dialog
  const pendingAsks = new Map();
  let nodeMissing = false;
  // OpenCode reads its config once at start, and so does the plugin. null when the dialect is unknown (a config file
  // that cannot be read or parsed): every command is then checked as both, the stricter answer winning.
  let configuredDialect = null;
  try {
    configuredDialect = shellDialectOf(configuredShell(configDir, directory));
  } catch (error) {
    log(`shell dialect unknown, every command is checked as PowerShell and as Bash: ${describeError(error)}`);
  }

  // The dialects a shell command is checked in.
  function shellDialects() {
    const override = process.env[DIALECT_ENV];
    if (override === 'powershell') return ['PowerShell'];
    if (override === 'bash') return ['Bash'];
    return configuredDialect ? [configuredDialect] : BOTH_DIALECTS;
  }

  // parentID: the session that started this one (a subagent's), from its session.created event or the session lookup;
  // lineage: that lookup, once it started. stopPromptSent: the stop guard sent its follow-up since the last user
  // prompt; followUpText: that follow-up's text, until it comes back through the prompt hook.
  function sessionState(sessionId) {
    if (!sessions.has(sessionId)) {
      sessions.set(sessionId, { agent: null, parentID: null, lineage: null, startText: '', transcript: [], stopPromptSent: false, followUpText: null });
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

  // A session whose session.created the plugin never saw (it came before the plugin started, or after this call): its
  // parent and agent come from OpenCode's session lookup (ctx.session.get, docs/OPENCODE-FACTS.md section 9), once per
  // session, and so on up its chain of parents. A failed lookup is logged and the session counts as having no parent.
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
    try {
      const info = await ctx.session.get({ sessionID: sessionId });
      if (!info || typeof info !== 'object') return;
      if (!state.parentID && typeof info.parentID === 'string' && info.parentID !== '') state.parentID = info.parentID;
      if (!state.agent) noteAgent(state, info.agent);
    } catch (error) {
      log(`session ${sessionId}: lookup failed: ${describeError(error)}`);
    }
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

  async function run(scriptName, args, payload) {
    const result = await runGuardScript(configDir, scriptName, args, payload, { cwd: directory, nodeCommand });
    if (result.spawnError === 'ENOENT') nodeMissing = true;
    return result;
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
      remember(state, { role: 'assistant', tool, input });
      await learnLineage(event.sessionID);
      const mode = modeForSession(event.sessionID, event.agent);
      if (tool === SHELL_TOOL) {
        const payloads = shellDialects().map(dialect => ({
          tool_name: dialect,
          tool_input: { command: input.command },
          cwd: resolveFrom(directory, input.workdir) || directory,
          permission_mode: mode,
          session_id: event.sessionID,
        }));
        // a refusal of any dialect wins over an ask, an ask over a pass
        const results = await Promise.all(payloads.map(payload => run('pre-bash.js', [], payload)));
        refusal = results.map(result => failureOf('pre-bash.js', result) || refusalOf(result)).find(Boolean) || null;
        const ask = refusal ? null : results.map(askOf).find(Boolean);
        if (ask) pendingAsks.set(event.id, `hook pre-bash: ${ask}`);
        if (!refusal) await run('sweep.js', ['--quick'], payloads[0]);
      } else if (EDIT_TOOLS.has(tool)) {
        // the plan agent's own edit rules are OpenCode's; a session it started has none, so the guard refuses
        if (mode === 'plan' && modeForAgent(state.agent) !== 'plan') {
          refusal = `hook guard: plan mode is read-only: this session was started from a plan session, so ${tool} was not run`;
        }
        for (const payload of refusal ? [] : editPayloads(tool, input, directory)) {
          const result = await run('pre-edit-write.js', [], { ...payload, cwd: directory, session_id: event.sessionID });
          refusal = failureOf('pre-edit-write.js', result) || refusalOf(result);
          if (refusal) break;
        }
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
        refusal = `hook guard: internal error (${error && error.message}), so the call was not run`;
      }
    }
    if (refusal) throw new Error(refusal);
  }

  // OpenCode asks for permission after execute.before: a pending "ask" of the same call becomes the dialog of its shell
  // evaluation (an external_directory check of the same call before it leaves the ask waiting). A rule that already
  // denies stays a denial; one that already asks keeps its dialog, now with the guard's reason.
  function evaluatePermission(event) {
    const callId = event.source && event.source.id;
    if (!callId || !pendingAsks.has(callId) || event.action !== SHELL_TOOL) return;
    const reason = pendingAsks.get(callId);
    pendingAsks.delete(callId);
    if (event.effect === 'deny') return;
    event.effect = 'ask';
    event.message = reason;
  }

  // The lint/fix step of the project; a failure or finding is added to the tool's result, where the model reads it.
  async function afterTool(event) {
    pendingAsks.delete(event.id);
    if (!EDIT_TOOLS.has(event.tool) || event.status !== 'completed' || !event.result) return;
    try {
      for (const payload of editPayloads(event.tool, event.input, directory)) {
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
      if (!state.startText) state.startText = (await run('session-start.js', [], { session_id: event.sessionID, cwd: directory, source: 'startup' })).stdout.trim();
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

  // Compaction: the wip note goes into the compaction request, so the summary keeps it; the session-start facts are
  // gathered again for the compacted session.
  async function compaction(event) {
    try {
      const result = await run('session-start.js', [], { session_id: event.sessionID, cwd: directory, source: 'compact' });
      const note = result.stdout.split('\n').find(line => line.startsWith('Context was compacted'));
      if (note) event.system.push({ type: 'text', text: note });
      sessionState(event.sessionID).startText = '';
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
      remember(sessionState(sessionId), { role: 'assistant', text: properties.text });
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
  startDetachedSweep(configDir, code => { if (code === 'ENOENT') nodeMissing = true; }, nodeCommand);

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

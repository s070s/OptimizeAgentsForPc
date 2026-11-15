// The logic of plugins/guards.js. Kept out of plugins/ because OpenCode calls every export of a plugin file as a
// plugin; tests import this module directly.
//
// OpenCode (1.19.5) has no hook processes. It runs this plugin inside its own process, and the plugin hands each event to
// the guard scripts in hooks/cc/ (the decision code Claude Code's hooks use, unchanged): it sends the JSON payload those
// hooks read on stdin, and turns their answer into what OpenCode understands:
//   exit code 2 + stderr message          -> throw an Error from tool.execute.before (OpenCode shows it to the model)
//   {"permissionDecision": "deny", ...}   -> the same
//   {"permissionDecision": "ask", ...}    -> nothing when opencode.json's own `ask` patterns cover the command (OpenCode shows
//                                            its dialog), else a thrown Error: without a dialog the ask would be lost
//   stdout text                           -> session start: system prompt; prompt note: a text part on the user message
// Scripts run as asynchronous child processes, so a slow script never blocks OpenCode's event loop.
// Every internal failure fails open (logged to <temp>/claude/hooks.log), as the Claude hooks do.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXIT_BLOCK = 2;
const TEMP_DIR = path.join(os.tmpdir(), 'claude');
const LOG_FILE = path.join(TEMP_DIR, 'hooks.log');
const KILL_MARGIN_MS = 1000;
const SECOND_MS = 1000;
const PLAN_AGENT = 'plan';
const ABORTED_ERROR = 'MessageAbortedError';
// the child scripts read this to find pc-profile.json, projects/<slug>/memory/wip.md and so on
const CONFIG_DIR_ENV = 'OPENCODE_GUARDS_CONFIG_DIR';
const DIALECT_ENV = 'OPENCODE_GUARDS_DIALECT';
const SUBAGENT_NAMES = new Set(['searcher', 'implementer', 'reviewer', 'general', 'explore']);
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'apply_patch', 'patch']);
const MAX_TRANSCRIPT_MESSAGES = 12;
const GUARDS_INACTIVE_NOTE = 'guards inactive: node was not found on PATH, so none of the guard scripts (shell, edit, stop checks) ran; '
  + 'install Node.js (mise use -g node@lts) and restart OpenCode';

// Seconds a guard script may run: the same numbers as the timeouts hooks/cc/lib.js knows (tests/hook-lib.test.mjs).
export const HOOK_TIMEOUTS_MS = {
  'session-start.js': 20 * SECOND_MS,
  'sweep.js --report': 30 * SECOND_MS,
  'user-prompt-submit.js': 10 * SECOND_MS,
  'pre-bash.js': 10 * SECOND_MS,
  'sweep.js --quick': 10 * SECOND_MS,
  'pre-edit-write.js': 10 * SECOND_MS,
  'post-edit-write.js': 60 * SECOND_MS,
  'stop.js': 20 * SECOND_MS,
  'sweep.js': 60 * SECOND_MS,
};

function log(message) {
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

// OpenCode runs plugins inside its own executable, so process.execPath is not node there.
function nodeExecutable() {
  return /^node(\.exe)?$/i.test(path.basename(process.execPath)) ? process.execPath : 'node';
}

// Runs one guard script without blocking; resolves { status, stdout, stderr } (and spawnError, a code such as ENOENT, when
// it could not start). A script that cannot start or outlasts its timeout counts as status -1 (fail open); the child is killed.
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

// OpenCode's wildcard test for permission patterns (1.19.5): backslashes count as slashes, `*` is any text, `?` one
// character, a pattern ending in " *" also matches the bare command, case-insensitive, `.` matches line breaks.
export function wildcardMatches(text, pattern) {
  const value = String(text).replace(/\\/g, '/');
  const source = String(pattern).replace(/\\/g, '/');
  let escaped = source.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  if (escaped.endsWith(' .*')) escaped = `${escaped.slice(0, -3)}( .*)?`;
  return new RegExp(`^${escaped}$`, 'si').test(value);
}

// The bash rules of the live opencode.json as [pattern, action] pairs in file order; [] when unreadable.
export function loadBashRules(configDir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8').replace(/^﻿/, ''));
    const bash = config.permission && config.permission.bash;
    if (typeof bash === 'string') return [['*', bash]];
    return bash && typeof bash === 'object' ? Object.entries(bash) : [];
  } catch {
    return [];
  }
}

// What OpenCode would do with a command under these rules: the last matching pattern wins; null without a match.
export function effectiveBashAction(command, rules) {
  let action = null;
  for (const [pattern, value] of rules) if (wildcardMatches(command, pattern)) action = value;
  return action;
}

const SKIPPED_FIRST_WORDS = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'push-location']);
// First words that make a segment shell syntax (blocks, loops, functions, negation, timing, tests) instead of a plain
// command: OpenCode's parser builds other nodes for these, so the splitter does not try to match them.
const SYNTAX_FIRST_WORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'case', 'esac', 'select', 'function',
  'time', 'coproc', '!', '[[', ']]',
]);
// Unquoted characters that start syntax the splitter does not model: groups and subshells, command substitution,
// process substitution.
const UNMODELLED_CHARACTERS = new Set(['(', ')', '{', '}', '`']);

// True when the `#` at `index` starts a comment: it begins a word (start of text, after a space or an operator).
function startsComment(text, index) {
  return text[index] === '#' && (index === 0 || /[\s;&|]/.test(text[index - 1]));
}

// True when the `&` at `index` belongs to a redirection (`2>&1`, `>&2`, `&>`), not a separator.
function isRedirectionAmpersand(text, index) {
  return text[index - 1] === '>' || text[index - 1] === '<' || text[index + 1] === '>';
}

// The index just after the `}` that closes the `${` starting at `index`; -1 when it never closes or holds quotes,
// escapes or nested expansions (bash keeps those inside the one word, the splitter does not model them).
function parameterEnd(text, index) {
  const close = text.indexOf('}', index + 2);
  if (close === -1) return -1;
  return /["'`\\${]/.test(text.slice(index + 2, close)) ? -1 : close + 1;
}

function isPowershell() {
  return process.env[DIALECT_ENV] === 'powershell';
}

const UNMODELLED = Symbol('unmodelled shell syntax');

// The finished segment unless it only changes the directory (null), or the syntax marker when it is shell syntax.
// OpenCode compares the first word in lower case only for PowerShell (and cmd), as written for bash.
function segmentOf(text) {
  const segment = text.trim();
  if (!segment) return null;
  const firstWord = segment.split(/\s+/)[0];
  if (SYNTAX_FIRST_WORDS.has(firstWord)) return UNMODELLED;
  const comparedWord = isPowershell() ? firstWord.toLowerCase() : firstWord;
  return SKIPPED_FIRST_WORDS.has(comparedWord) ? null : segment;
}

// Why: OpenCode 1.19.5 checks its bash permission patterns once per command node of the parsed command line (not on the
// whole text) and skips directory changes; a dialog shows if any one of them resolves to `ask`. This splits a plain
// command line the same way: at unquoted `&&`, `||`, `;`, `|`, `&` (not the `&` of `2>&1`) and line breaks; quoted
// text (as in `bash -c "npm install x"`) stays inside its segment, as an argument. Anything it does not model exactly
// (groups, subshells, `$( )`, backticks, comments, heredocs and here-strings, block keywords) returns [] instead: no
// segment asks, so a command that pre-bash asks about is refused rather than guessed (fail closed). Earlier attempts to
// model that syntax each let a command through that OpenCode runs without a dialog.
export function commandSegments(command) {
  const text = String(command);
  const segments = [];
  let current = '';
  let index = 0;
  const finishSegment = () => {
    const segment = segmentOf(current);
    current = '';
    if (segment === UNMODELLED) return false;
    if (segment) segments.push(segment);
    return true;
  };
  while (index < text.length) {
    const char = text[index];
    if (UNMODELLED_CHARACTERS.has(char) || startsComment(text, index)) return [];
    if (char === '<' && text[index + 1] === '<') return [];
    // `$( )` substitutes a command; `$' '` quoting has its own escapes (`\'` does not end it).
    if (char === '$' && (text[index + 1] === '(' || text[index + 1] === "'")) return [];
    // A bare carriage return is whitespace to the bash parser, not a line break.
    if (char === '\r' && text[index + 1] !== '\n') return [];
    // PowerShell: `\` is a plain character and `&` the call operator, which this splitter does not model.
    if (isPowershell() && (char === '\\' || char === '&')) return [];
    if (char === '\r') {
      index += 1;
    } else if (char === '|' && text[index - 1] === '>') {
      // `>|` is one redirection (overwrite even with noclobber), not a pipe.
      current += char;
      index += 1;
    } else if (char === '$' && text[index + 1] === '{') {
      const end = parameterEnd(text, index);
      if (end === -1) return [];
      current += text.slice(index, end);
      index = end;
    } else if (char === '\\') {
      current += text.slice(index, index + 2);
      index += 2;
    } else if (char === "'") {
      const end = text.indexOf("'", index + 1);
      const stop = end === -1 ? text.length : end + 1;
      current += text.slice(index, stop);
      index = stop;
    } else if (char === '"') {
      const stop = doubleQuotedEnd(text, index);
      if (stop === -1) return [];
      current += text.slice(index, stop);
      index = stop;
    } else if (char === '&' && isRedirectionAmpersand(text, index)) {
      current += char;
      index += 1;
    } else if (char === '&' || char === '|' || char === ';' || char === '\n') {
      if (!finishSegment()) return [];
      index += 1;
    } else {
      current += char;
      index += 1;
    }
  }
  return finishSegment() ? segments : [];
}

// The index just after the `"` that closes the double-quoted text starting at `index`; -1 when the text holds a command
// substitution (`$(` or a backtick), a `${` expansion the splitter does not model, or (PowerShell) a backslash.
function doubleQuotedEnd(text, index) {
  let position = index + 1;
  while (position < text.length && text[position] !== '"') {
    if (text[position] === '`' || (text[position] === '$' && text[position + 1] === '(')) return -1;
    if (text[position] === '\\' && isPowershell()) return -1;
    if (text[position] === '$' && text[position + 1] === '{') {
      const end = parameterEnd(text, position);
      if (end === -1) return -1;
      position = end;
      continue;
    }
    position += text[position] === '\\' ? 2 : 1;
  }
  return Math.min(position + 1, text.length);
}

// True when OpenCode would show its dialog for at least one command of the command line.
export function anySegmentAsks(command, rules) {
  return commandSegments(command).some(segment => effectiveBashAction(segment, rules) === 'ask');
}

// File paths and the added and removed lines of an apply_patch text ("*** Update File: path", "*** Move to: path",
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

// Claude-hook payloads (tool_name, tool_input) for one OpenCode edit-type tool call; one per file (a patch that moves a
// file also yields one for the target).
export function editPayloads(tool, args, directory) {
  if (!args || typeof args !== 'object') return [];
  if (tool === 'edit') {
    return [{ tool_name: 'Edit', tool_input: { file_path: resolveFrom(directory, args.filePath), old_string: args.oldString, new_string: args.newString } }];
  }
  if (tool === 'write') return [{ tool_name: 'Write', tool_input: { file_path: resolveFrom(directory, args.filePath), content: args.content } }];
  if (tool === 'multiedit') {
    const edits = (Array.isArray(args.edits) ? args.edits : []).map(edit => ({ old_string: edit && edit.oldString, new_string: edit && edit.newString }));
    return [{ tool_name: 'MultiEdit', tool_input: { file_path: resolveFrom(directory, args.filePath), edits } }];
  }
  if (tool === 'apply_patch' || tool === 'patch') {
    return parsePatch(args.patchText).flatMap(file => [file.filePath, file.moveTo].filter(Boolean).map(target => ({
      tool_name: 'Edit',
      tool_input: { file_path: resolveFrom(directory, target), old_string: file.removed.join('\n'), new_string: file.added.join('\n') },
    })));
  }
  return [];
}

// The transcript file stop.js reads, in the shape Claude Code writes: one JSON object per line.
export function buildTranscript(messages) {
  const entries = [];
  for (const message of (Array.isArray(messages) ? messages : []).slice(-MAX_TRANSCRIPT_MESSAGES)) {
    const role = message && message.info && message.info.role;
    const content = [];
    for (const part of (message && message.parts) || []) {
      if (!part) continue;
      if (part.type === 'text' && !part.synthetic) content.push({ type: 'text', text: String(part.text || '') });
      if (part.type === 'tool') content.push({ type: 'tool_use', name: part.tool, input: (part.state && part.state.input) || {} });
    }
    if (role === 'user' || role === 'assistant') entries.push({ type: role, message: { content } });
  }
  return entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
}

// OpenCode's agent as the permission mode the guard scripts know: the plan agent is read-only (they refuse the ask-first
// commands); every other agent is "default" (they answer "ask", which becomes OpenCode's own dialog or a refusal).
export function modeForAgent(agentName) {
  return agentName === PLAN_AGENT ? 'plan' : 'default';
}

// Environment for every command the bash tool runs: <configDir>/env.json (the repo's env section), nothing else.
export function readShellEnv(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, 'env.json'), 'utf8').replace(/^﻿/, ''));
    const entries = Object.entries(parsed).filter(([, value]) => typeof value === 'string');
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

function lastWithRole(messages, role) {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index] && messages[index].info && messages[index].info.role === role) return messages[index];
  }
  return null;
}

// The ask text for a command OpenCode's own `ask` patterns do not cover.
function uncoveredAskMessage(reason) {
  return `hook pre-bash: ${reason}. OpenCode shows no dialog for this form of the command (opencode.json asks only for plain `
    + 'forms), so it is refused here: rerun it as a plain top-level command (no bash -c or pwsh -Command wrapper, no xargs, '
    + 'no git -C or -c, no env prefix) and the confirmation dialog appears.';
}

// The hooks object of the plugin. `client` is OpenCode's SDK client (null in tests that need none).
export function createGuards({ configDir, directory, client, nodeCommand = null }) {
  const sessions = new Map();
  let lastSessionId = null;
  let nodeMissing = false;

  function sessionState(sessionId) {
    if (!sessions.has(sessionId)) sessions.set(sessionId, { agent: null, startText: '', notes: new Map(), stopPromptSent: false });
    return sessions.get(sessionId);
  }

  async function run(scriptName, args, payload) {
    const result = await runGuardScript(configDir, scriptName, args, payload, { cwd: directory, nodeCommand });
    if (result.spawnError === 'ENOENT') nodeMissing = true;
    return result;
  }

  // Throws the refusal; any other problem is logged and the call goes ahead.
  async function beforeTool(input, output) {
    const tool = input.tool;
    let refusal = null;
    try {
      const state = sessionState(input.sessionID);
      if (tool === 'bash') {
        const command = output.args && output.args.command;
        const dialect = process.env[DIALECT_ENV] === 'powershell' ? 'PowerShell' : 'Bash';
        const payload = {
          tool_name: dialect,
          tool_input: { command },
          cwd: resolveFrom(directory, output.args && output.args.workdir) || directory,
          permission_mode: modeForAgent(state.agent),
        };
        const result = await run('pre-bash.js', [], payload);
        refusal = refusalOf(result);
        const ask = refusal ? null : askOf(result);
        if (ask && !anySegmentAsks(String(command), loadBashRules(configDir))) refusal = uncoveredAskMessage(ask);
        if (!refusal) await run('sweep.js', ['--quick'], payload);
      } else if (EDIT_TOOLS.has(tool)) {
        for (const payload of editPayloads(tool, output.args, directory)) {
          refusal = refusalOf(await run('pre-edit-write.js', [], { ...payload, cwd: directory }));
          if (refusal) break;
        }
      }
    } catch (error) {
      log(`before ${tool}: ${describeError(error)}`);
    }
    if (refusal) throw new Error(refusal);
  }

  // The lint/fix step of the project; a failure or finding is added to the tool's output, where the model reads it.
  async function afterTool(input, output) {
    if (!EDIT_TOOLS.has(input.tool)) return;
    try {
      for (const payload of editPayloads(input.tool, input.args, directory)) {
        const result = await run('post-edit-write.js', [], { ...payload, cwd: directory });
        const text = result.status === EXIT_BLOCK ? result.stderr.trim() : contextOf(result);
        if (text) output.output = `${output.output || ''}\n${text}`;
      }
    } catch (error) {
      log(`after ${input.tool}: ${describeError(error)}`);
    }
  }

  // A new user message: remember the agent; a primary agent's first message gathers the session-start context, and each
  // message gets its prompt note (time), kept per message id so the history the model sees never changes afterwards.
  async function chatMessage(input, output) {
    try {
      const sessionId = input.sessionID;
      lastSessionId = sessionId;
      const state = sessionState(sessionId);
      state.agent = input.agent || state.agent;
      if (SUBAGENT_NAMES.has(state.agent)) return;
      const base = { session_id: sessionId, cwd: directory };
      if (!state.startText) state.startText = (await run('session-start.js', [], { ...base, source: 'startup' })).stdout.trim();
      const messageId = (output && output.message && output.message.id) || input.messageID;
      const note = (await run('user-prompt-submit.js', [], { ...base, permission_mode: 'default' })).stdout.trim();
      if (messageId && note) state.notes.set(messageId, note);
    } catch (error) {
      log(`chat.message: ${describeError(error)}`);
    }
  }

  // Only text that stays the same all session goes into the system prompt, so the provider's prompt cache holds.
  async function systemTransform(input, output) {
    const state = sessions.get((input && input.sessionID) || lastSessionId);
    if (state && state.startText) output.system.push(state.startText);
    if (nodeMissing) output.system.push(GUARDS_INACTIVE_NOTE);
  }

  // The per-prompt note (time, busy orphans) rides on its user message as a text part.
  async function messagesTransform(_input, output) {
    for (const message of output.messages || []) {
      const info = message && message.info;
      if (!info || info.role !== 'user' || !Array.isArray(message.parts)) continue;
      const state = sessions.get(info.sessionID);
      const note = state && state.notes.get(info.id);
      const partId = `prt_guardnote_${info.id}`;
      if (!note || message.parts.some(part => part && part.id === partId)) continue;
      message.parts.push({ id: partId, sessionID: info.sessionID, messageID: info.id, type: 'text', text: note, synthetic: true });
    }
  }

  async function compacting(input, output) {
    try {
      const result = await run('session-start.js', [], { session_id: input.sessionID, cwd: directory, source: 'compact' });
      const note = result.stdout.split('\n').find(line => line.startsWith('Context was compacted'));
      if (note) output.context.push(note);
      // the compacted session keeps its start-of-session facts out of the new summary: gather them again next prompt
      sessionState(input.sessionID).startText = '';
    } catch (error) {
      log(`compacting: ${describeError(error)}`);
    }
  }

  // The session went idle: the Stop guard. A refusal becomes one follow-up prompt (in the agent and model of the newest
  // user message, so a plan session stays in plan); the next idle runs with stop_hook_active, so the check runs once.
  // A turn the user ended with Esc also goes idle: it is left alone.
  async function sessionIdle(sessionId) {
    const state = sessions.get(sessionId);
    if (!state || SUBAGENT_NAMES.has(state.agent) || !client) return;
    const stopHookActive = state.stopPromptSent;
    state.stopPromptSent = false;
    let transcriptPath = null;
    try {
      const listed = await client.session.messages({ path: { id: sessionId }, query: { limit: MAX_TRANSCRIPT_MESSAGES } });
      const messages = (listed && listed.data) || [];
      const assistant = lastWithRole(messages, 'assistant');
      const assistantInfo = assistant && assistant.info;
      if (assistantInfo && ((assistantInfo.error && assistantInfo.error.name === ABORTED_ERROR) || !(assistantInfo.time && assistantInfo.time.completed))) return;
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      transcriptPath = path.join(TEMP_DIR, `opencode-transcript-${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.jsonl`);
      fs.writeFileSync(transcriptPath, buildTranscript(messages));
      const result = await run('stop.js', [], {
        session_id: sessionId,
        cwd: directory,
        stop_hook_active: stopHookActive,
        transcript_path: transcriptPath,
      });
      const refusal = refusalOf(result);
      if (!refusal) return;
      state.stopPromptSent = true;
      const userInfo = (lastWithRole(messages, 'user') || {}).info || {};
      const body = { parts: [{ type: 'text', text: refusal }] };
      if (userInfo.agent) body.agent = userInfo.agent;
      if (userInfo.model) body.model = userInfo.model;
      await client.session.promptAsync({ path: { id: sessionId }, body });
    } catch (error) {
      log(`session.idle: ${describeError(error)}`);
    } finally {
      if (transcriptPath) fs.rmSync(transcriptPath, { force: true });
    }
  }

  // Once per OpenCode start: clean the leftovers of closed sessions and queue busy orphans for the next prompt note.
  // Started and left alone (the plugin must not hold up OpenCode's start for the process listing).
  startDetachedSweep(configDir, code => { if (code === 'ENOENT') nodeMissing = true; }, nodeCommand);

  return {
    'shell.env': async (_input, output) => {
      Object.assign(output.env, readShellEnv(configDir));
    },
    'chat.message': chatMessage,
    'experimental.chat.system.transform': systemTransform,
    'experimental.chat.messages.transform': messagesTransform,
    'experimental.session.compacting': compacting,
    'tool.execute.before': beforeTool,
    'tool.execute.after': afterTool,
    event: async ({ event }) => {
      if (event && event.type === 'session.idle') await sessionIdle(event.properties.sessionID);
    },
    dispose: async () => {
      await run('sweep.js', [], { cwd: directory });
    },
  };
}

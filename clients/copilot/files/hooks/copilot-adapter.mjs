// GitHub Copilot CLI hook adapter: hooks/optimize-agents.json runs `node <config dir>/hooks/copilot-adapter.mjs <event>`
// for each hook event, and this file hands the payload to the guard scripts in hooks/cc/ (the decision code every
// client shares, unchanged), then turns their answer into what Copilot understands (docs/CLIENT-FACTS.md, Copilot):
//   pre-tool     PreToolUse (Claude-shaped payload: tool_name Bash/Read/Edit/Grep/Glob, tool_input). Shell commands go
//                to pre-bash.js (then sweep.js --quick), edits to pre-edit-write.js (one payload per file; an Edit may
//                carry a whole patch text), reads and searches to pre-read.js. A refusal (exit 2 + stderr, or a deny
//                decision) becomes stdout {"permissionDecision":"deny","permissionDecisionReason":...} with exit 0:
//                Copilot does not forward the stderr of an exit 2 to the model. An "ask" becomes a deny with a hint,
//                since Copilot cannot show a hook's question (in -p and autopilot an ask is a deny anyway).
//   post-tool    PostToolUse of an edit: post-edit-write.js; its report goes back as additionalContext.
//   session-start  SessionStart: session-start.js, the workflow line and this PC's rules/machine.md as
//                {"additionalContext":...}; a startup also starts sweep.js --report in a process of its own.
//   prompt       UserPromptSubmit: user-prompt-submit.js's note as {"additionalContext":...}.
//   stop         Stop: stop.js on the session's events.jsonl turned into the transcript shape stop.js reads; a refusal
//                becomes {"decision":"block","reason":...}, which makes Copilot continue the turn.
//   session-end  sessionEnd: sweep.js.
// camelCase payloads (sessionId, toolName, toolArgs) are read too. Every internal failure fails open (exit 0, no
// output, a line in the hooks.log of the client's temp folder), as the guard scripts do; a missing or invalid
// hooks/cc/client.json makes the guard scripts themselves refuse, and that refusal is passed on.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HOOKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GUARDS_DIR = path.join(HOOKS_DIR, 'cc');
export const CONFIG_DIR = path.dirname(HOOKS_DIR);
const OWN_CONFIG_DIR_ENV = 'COPILOT_HOME';

let client = null;
let paths = null;
try {
  client = require('./cc/client.js');
  paths = require('./cc/paths.js');
} catch {
  // the guard scripts report a missing or invalid client.json themselves (they refuse every guarded call)
}

const EXIT_BLOCK = 2;
const KILL_MARGIN_MS = 1000;
const DEFAULT_BUDGET_MS = 10000;
const DEFAULT_MODE = 'default';
const EVENTS_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_TRANSCRIPT_ENTRIES = 200;
const CONFIRMATION_SUFFIX = / \(skipped in Bypass permissions mode\)$/;
export const ASK_HINT = 'Copilot cannot show this hook\'s question, so the command was not run. Use: ask the user in chat; '
  + 'after a yes the user runs it at the Copilot prompt (a lone $ opens a shell), then go on';
// Copilot's tool names (PascalCase events map some of them to Claude's names); compared in lower case.
const SHELL_TOOL = /^(write_)?(bash|powershell|pwsh|shell)$/;
const EDIT_TOOLS = new Set(['edit', 'create', 'write', 'multiedit', 'str_replace', 'str_replace_editor', 'apply_patch', 'notebookedit']);
const READ_TOOLS = new Map([['read', 'Read'], ['view', 'Read'], ['glob', 'Glob'], ['grep', 'Grep'], ['search', 'Grep'],
  ['rg', 'Grep'], ['ls', 'List'], ['list', 'List']]);
const PATCH_START = '*** Begin Patch';
// session-start.js knows Claude's sources; Copilot names a new session "new"
const SOURCE_NAMES = { new: 'startup' };

function log(message) {
  if (!paths) return;
  try {
    paths.ensureTempDir();
    fs.appendFileSync(paths.LOG_FILE, `${new Date().toISOString()} copilot-adapter: ${message}\n`);
  } catch {
    // logging must never break a hook
  }
}

function describeError(error) {
  return error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : String(error);
}

const isText = value => typeof value === 'string' && value !== '';
const firstText = (...values) => values.find(isText);

// The payload in Claude's field names, whichever casing Copilot sent.
export function normalizePayload(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  let toolInput = input.tool_input ?? input.toolArgs;
  if (typeof toolInput === 'string' && !toolInput.startsWith(PATCH_START)) {
    try { toolInput = JSON.parse(toolInput); } catch { /* a patch text or other plain text stays as it is */ }
  }
  return {
    session_id: firstText(input.session_id, input.sessionId) || '',
    cwd: firstText(input.cwd) || process.cwd(),
    tool_name: firstText(input.tool_name, input.toolName) || '',
    tool_input: toolInput,
    source: firstText(input.source) || '',
    prompt: firstText(input.prompt, input.initial_prompt) || '',
    transcript_path: firstText(input.transcript_path, input.transcriptPath) || '',
    stop_hook_active: input.stop_hook_active === true || input.stopHookActive === true,
  };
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

function resolveFrom(directory, filePath) {
  if (!isText(filePath)) return filePath;
  return path.resolve(directory, filePath);
}

function patchTextOf(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return null;
  return [toolInput.input, toolInput.patch, toolInput.patchText, toolInput.command].find(value => isText(value) && value.includes('*** '))
    ?? null;
}

// Claude-hook payloads (tool_name, tool_input) for one Copilot edit-type call; one per file (a patch that moves a file
// also yields one for the target). Deleted files: includeDeleted = false leaves them out (nothing to lint after).
export function editPayloads(toolInput, directory, { includeDeleted = true } = {}) {
  const patchText = patchTextOf(toolInput);
  if (patchText !== null) {
    return parsePatch(patchText)
      .filter(file => includeDeleted || file.action !== 'Delete')
      .flatMap(file => [file.filePath, file.moveTo].filter(Boolean).map(target => ({
        tool_name: 'Edit',
        tool_input: { file_path: resolveFrom(directory, target), old_string: file.removed.join('\n'), new_string: file.added.join('\n') },
      })));
  }
  if (!toolInput || typeof toolInput !== 'object') return [];
  const filePath = firstText(toolInput.path, toolInput.file_path, toolInput.filePath);
  if (!filePath) return [];
  const content = firstText(toolInput.file_text, toolInput.content);
  if (content !== undefined && toolInput.old_str === undefined && toolInput.old_string === undefined) {
    return [{ tool_name: 'Write', tool_input: { file_path: resolveFrom(directory, filePath), content } }];
  }
  return [{
    tool_name: 'Edit',
    tool_input: {
      file_path: resolveFrom(directory, filePath),
      old_string: toolInput.old_str ?? toolInput.old_string ?? toolInput.oldString ?? '',
      new_string: toolInput.new_str ?? toolInput.new_string ?? toolInput.newString ?? '',
    },
  }];
}

// The kind of guard a tool needs: 'shell', 'edit', 'read' or null.
export function toolKind(toolName) {
  const name = String(toolName || '').toLowerCase();
  if (SHELL_TOOL.test(name)) return 'shell';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (READ_TOOLS.has(name)) return 'read';
  return null;
}

function shellCommandOf(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return '';
  return firstText(toolInput.command, toolInput.input) || '';
}

function budgetMs(key) {
  return (client && client.hookBudgetsMs[key]) || DEFAULT_BUDGET_MS;
}

function childEnvironment() {
  return { ...process.env, [(client && client.configDirEnv) || OWN_CONFIG_DIR_ENV]: CONFIG_DIR };
}

// Runs one guard script and waits for it: { status, stdout, stderr }. A script that cannot start or outlasts its
// budget counts as status -1 (fail open), as the guard scripts' own time budget does.
export function runGuard(scriptName, args, payload, cwd) {
  const key = [scriptName, ...args].join(' ');
  const result = spawnSync(process.execPath, [path.join(GUARDS_DIR, scriptName), ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
    env: childEnvironment(),
    timeout: budgetMs(key) + KILL_MARGIN_MS,
    windowsHide: true,
  });
  if (result.error) log(`${key}: ${result.error.message}`);
  return { status: result.status === null ? -1 : result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function hookDecision(result) {
  if (result.status !== 0 || result.stdout.trim() === '') return null;
  try {
    const output = JSON.parse(result.stdout).hookSpecificOutput;
    return output && typeof output === 'object' ? output : null;
  } catch {
    return null;
  }
}

// The refusal text of a guard's answer, or null: exit 2 with its stderr, a deny decision, or an ask (with the hint).
export function refusalOf(result) {
  if (result.status === EXIT_BLOCK) return result.stderr.trim() || 'refused by a guard script';
  const decision = hookDecision(result);
  if (!decision) return null;
  if (decision.permissionDecision === 'deny') return decision.permissionDecisionReason || 'refused by a guard script';
  if (decision.permissionDecision === 'ask') {
    const reason = String(decision.permissionDecisionReason || 'this command needs the user\'s confirmation').replace(CONFIRMATION_SUFFIX, '');
    return `hook pre-bash: ${reason}. ${ASK_HINT}.`;
  }
  return null;
}

function contextOf(result) {
  const decision = hookDecision(result);
  return decision && isText(decision.additionalContext) ? decision.additionalContext : '';
}

const deny = reason => ({ permissionDecision: 'deny', permissionDecisionReason: reason });

function preTool(payload) {
  const kind = toolKind(payload.tool_name);
  const base = { cwd: payload.cwd, session_id: payload.session_id, permission_mode: DEFAULT_MODE };
  if (kind === 'shell') {
    const command = shellCommandOf(payload.tool_input);
    if (command.trim() === '') return null;
    const shellPayload = { ...base, tool_name: 'PowerShell', tool_input: { command } };
    const refusal = refusalOf(runGuard('pre-bash.js', [], shellPayload, payload.cwd));
    if (refusal) return deny(refusal);
    runGuard('sweep.js', ['--quick'], shellPayload, payload.cwd);
    return null;
  }
  if (kind === 'edit') {
    for (const edit of editPayloads(payload.tool_input, payload.cwd)) {
      const refusal = refusalOf(runGuard('pre-edit-write.js', [], { ...base, ...edit }, payload.cwd));
      if (refusal) return deny(refusal);
    }
    return null;
  }
  if (kind === 'read' && payload.tool_input && typeof payload.tool_input === 'object') {
    const readName = READ_TOOLS.get(String(payload.tool_name).toLowerCase());
    const refusal = refusalOf(runGuard('pre-read.js', [], { ...base, tool_name: readName, tool_input: payload.tool_input }, payload.cwd));
    if (refusal) return deny(refusal);
  }
  return null;
}

function postTool(payload) {
  if (toolKind(payload.tool_name) !== 'edit') return null;
  const notes = [];
  for (const edit of editPayloads(payload.tool_input, payload.cwd, { includeDeleted: false })) {
    const result = runGuard('post-edit-write.js', [], { cwd: payload.cwd, session_id: payload.session_id, ...edit }, payload.cwd);
    const text = result.status === EXIT_BLOCK ? result.stderr.trim() : contextOf(result);
    if (text) notes.push(text);
  }
  if (notes.length === 0) return null;
  const text = notes.join('\n');
  return { additionalContext: text, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
}

// sweep.js --report in a process of its own that Copilot does not wait for.
function startDetachedSweep() {
  try {
    const child = spawn(process.execPath, [path.join(GUARDS_DIR, 'sweep.js'), '--report'], {
      stdio: 'ignore', detached: true, windowsHide: true, env: childEnvironment(),
    });
    child.on('error', error => log(`startup sweep: ${error.message}`));
    child.unref();
  } catch (error) {
    log(`startup sweep: ${describeError(error)}`);
  }
}

// The active workflow settings as one line (scripts/workflow.mjs line), '' when it has none.
function workflowLine(cwd) {
  const script = path.join(CONFIG_DIR, 'scripts', 'workflow.mjs');
  if (!fs.existsSync(script)) return '';
  const result = spawnSync(process.execPath, [script, 'line', '--config-dir', CONFIG_DIR], {
    encoding: 'utf8', cwd: cwd && fs.existsSync(cwd) ? cwd : undefined, timeout: DEFAULT_BUDGET_MS, windowsHide: true,
  });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
}

// This PC's machine rules (install.ps1 writes rules/machine.md): Copilot loads only instructions/, so they come here.
function machineRules() {
  try {
    return fs.readFileSync(path.join(CONFIG_DIR, 'rules', 'machine.md'), 'utf8').replace(/^﻿/, '').trim();
  } catch {
    return '';
  }
}

function sessionStart(payload) {
  const source = SOURCE_NAMES[payload.source] || payload.source || 'startup';
  const startText = runGuard('session-start.js', [], { session_id: payload.session_id, cwd: payload.cwd, source }, payload.cwd).stdout.trim();
  if (source === 'startup') startDetachedSweep();
  const parts = [startText, workflowLine(payload.cwd), machineRules()].filter(Boolean);
  return parts.length > 0 ? { additionalContext: parts.join('\n') } : null;
}

function prompt(payload) {
  const note = runGuard('user-prompt-submit.js', [], {
    session_id: payload.session_id, cwd: payload.cwd, permission_mode: DEFAULT_MODE, prompt: payload.prompt,
  }, payload.cwd).stdout.trim();
  return note ? { additionalContext: note } : null;
}

// The tail of Copilot's events.jsonl as parsed events; partial and non-JSON lines are skipped.
function readEvents(eventsPath) {
  const descriptor = fs.openSync(eventsPath, 'r');
  try {
    const size = fs.fstatSync(descriptor).size;
    const start = Math.max(0, size - EVENTS_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(descriptor, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split(/\r?\n/);
    if (start > 0) lines.shift();
    return lines.flatMap(line => {
      try {
        const event = JSON.parse(line);
        return event && typeof event === 'object' ? [event] : [];
      } catch {
        return [];
      }
    });
  } finally {
    fs.closeSync(descriptor);
  }
}

// Copilot's session events as the transcript lines stop.js reads (Claude's shape): user.message -> a user text,
// assistant.message -> its text and its tool calls (toolRequests: name, arguments) as tool_use blocks.
export function transcriptFromEvents(events) {
  const lines = [];
  for (const event of events) {
    const data = event && event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'user.message') {
      lines.push({ type: 'user', message: { content: [{ type: 'text', text: String(data.content ?? '') }] } });
    } else if (event.type === 'assistant.message') {
      const blocks = [];
      if (isText(data.content)) blocks.push({ type: 'text', text: data.content });
      for (const request of Array.isArray(data.toolRequests) ? data.toolRequests : []) {
        if (request && isText(request.name)) blocks.push({ type: 'tool_use', name: request.name, input: request.arguments ?? {} });
      }
      if (blocks.length > 0) lines.push({ type: 'assistant', message: { content: blocks } });
    }
  }
  return lines.slice(-MAX_TRANSCRIPT_ENTRIES);
}

// Without a readable transcript stop.js cannot tell whether the turn ended with a question: a turn that ends with one
// makes it skip the wip and uncommitted checks, so only the attribution check runs (the safe side: no false block
// while the user is being asked).
const UNREADABLE_TRANSCRIPT = [
  { type: 'user', message: { content: [{ type: 'text', text: '(transcript unreadable)' }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'transcript unreadable: attribution check only?' }] } },
];

function transcriptLines(eventsPath) {
  try {
    const lines = transcriptFromEvents(readEvents(eventsPath));
    if (lines.some(line => line.type === 'assistant')) return lines;
  } catch (error) {
    log(`stop: transcript ${eventsPath}: ${error.message}`);
  }
  return UNREADABLE_TRANSCRIPT;
}

function stop(payload) {
  if (!paths) return null;
  paths.ensureTempDir();
  const safeId = String(payload.session_id).replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  const transcriptPath = path.join(paths.TEMP_DIR, `copilot-transcript-${safeId}.jsonl`);
  try {
    const lines = isText(payload.transcript_path) ? transcriptLines(payload.transcript_path) : UNREADABLE_TRANSCRIPT;
    fs.writeFileSync(transcriptPath, `${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
    const result = runGuard('stop.js', [], {
      session_id: payload.session_id, cwd: payload.cwd, stop_hook_active: payload.stop_hook_active, transcript_path: transcriptPath,
    }, payload.cwd);
    const refusal = result.status === EXIT_BLOCK ? result.stderr.trim() : '';
    return refusal ? { decision: 'block', reason: refusal } : null;
  } finally {
    fs.rmSync(transcriptPath, { force: true });
  }
}

function sessionEnd(payload) {
  runGuard('sweep.js', [], { session_id: payload.session_id, cwd: payload.cwd }, payload.cwd);
  return null;
}

const HANDLERS = { 'pre-tool': preTool, 'post-tool': postTool, 'session-start': sessionStart, prompt, stop, 'session-end': sessionEnd };

// The answer for one event: the object to print on stdout, or null. Throws for an unknown event.
export function handleEvent(eventName, rawPayload) {
  const handler = HANDLERS[eventName];
  if (!handler) throw new Error(`unknown event ${eventName}; known: ${Object.keys(HANDLERS).join(', ')}`);
  return handler(normalizePayload(rawPayload));
}

function main() {
  const eventName = process.argv[2];
  let answer = null;
  try {
    const text = fs.readFileSync(0, 'utf8').replace(/^﻿/, '');
    answer = handleEvent(eventName, text.trim() === '' ? {} : JSON.parse(text));
  } catch (error) {
    log(`${eventName}: ${describeError(error)}`);
  }
  if (answer) fs.writeSync(1, JSON.stringify(answer));
  process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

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
// A shell, edit or read guard that times out, crashes, throws inside the plugin or cannot start refuses the call (a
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
const DIALECT_ENV = 'OPENCODE_GUARDS_DIALECT';
const SHELL_TOOL = 'shell';
// OpenCode's own subagents and this repo's: they get no session-start text, prompt note or stop check.
const SUBAGENT_NAMES = new Set(['searcher', 'implementer', 'reviewer', 'general', 'explore']);
// Hidden agents OpenCode runs for its own bookkeeping (session titles, summaries, compaction).
const INTERNAL_AGENTS = new Set(['title', 'summary', 'compaction']);
const EDIT_TOOLS = new Set(['edit', 'write', 'patch']);
// The read-only file tools, as the tool names pre-read.js knows; their input goes to it as it is (only read's `path`
// is recorded in docs/CLIENT-FACTS.md, so pre-read checks every text field).
const READ_TOOLS = new Map([['read', 'Read'], ['glob', 'Glob'], ['grep', 'Grep'], ['list', 'List']]);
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

  function sessionState(sessionId) {
    if (!sessions.has(sessionId)) sessions.set(sessionId, { agent: null, startText: '', transcript: [], stopPromptSent: false });
    return sessions.get(sessionId);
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
      state.agent = event.agent || state.agent;
      remember(state, { role: 'assistant', tool, input });
      if (tool === SHELL_TOOL) {
        const dialect = process.env[DIALECT_ENV] === 'powershell' ? 'PowerShell' : 'Bash';
        const payload = {
          tool_name: dialect,
          tool_input: { command: input.command },
          cwd: resolveFrom(directory, input.workdir) || directory,
          permission_mode: modeForAgent(event.agent),
          session_id: event.sessionID,
        };
        const result = await run('pre-bash.js', [], payload);
        refusal = failureOf('pre-bash.js', result) || refusalOf(result);
        const ask = refusal ? null : askOf(result);
        if (ask) pendingAsks.set(event.id, `hook pre-bash: ${ask}`);
        if (!refusal) await run('sweep.js', ['--quick'], payload);
      } else if (EDIT_TOOLS.has(tool)) {
        for (const payload of editPayloads(tool, input, directory)) {
          const result = await run('pre-edit-write.js', [], { ...payload, cwd: directory, session_id: event.sessionID });
          refusal = failureOf('pre-edit-write.js', result) || refusalOf(result);
          if (refusal) break;
        }
      } else if (READ_TOOLS.has(tool)) {
        const payload = { tool_name: READ_TOOLS.get(tool), tool_input: input, cwd: directory, session_id: event.sessionID };
        const result = await run('pre-read.js', [], payload);
        refusal = failureOf('pre-read.js', result) || refusalOf(result);
      }
    } catch (error) {
      log(`before ${tool}: ${describeError(error)}`);
      // a shell, edit or read guard that threw did not decide: the call is refused, not let through
      if (tool === SHELL_TOOL || EDIT_TOOLS.has(tool) || READ_TOOLS.has(tool)) {
        refusal = `hook guard: internal error (${error && error.message}), so the call was not run`;
      }
    }
    if (refusal) throw new Error(refusal);
  }

  // OpenCode asks for permission after execute.before: a pending "ask" of the same call becomes its dialog. A rule that
  // already denies stays a denial; one that already asks keeps its dialog, now with the guard's reason.
  function evaluatePermission(event) {
    const callId = event.source && event.source.id;
    if (!callId || !pendingAsks.has(callId)) return;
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
      state.stopPromptSent = false;
      if (state.agent && !isUserFacingAgent(state.agent)) return;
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
      state.agent = event.agent || state.agent;
      if (!isUserFacingAgent(event.agent)) return;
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
  // follow-up message in the same session (its agent stays, so a plan session stays in plan); the next finish runs with
  // stop_hook_active, so the check runs once.
  async function turnFinished(sessionId) {
    const state = sessions.get(sessionId);
    if (!state || !isUserFacingAgent(state.agent)) return;
    const stopHookActive = state.stopPromptSent;
    state.stopPromptSent = false;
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
      await ctx.session.synthetic({ sessionID: sessionId, text: refusal });
    } catch (error) {
      log(`turn finished: ${describeError(error)}`);
    } finally {
      if (transcriptPath) fs.rmSync(transcriptPath, { force: true });
    }
  }

  // Stop checks still running: the cleanup waits for them before its sweep.
  const pendingChecks = new Set();

  // The event stream: finished assistant text joins the transcript; a finished turn runs the Stop guard.
  function onEvent(event) {
    const properties = (event && (event.properties || event.data)) || {};
    const sessionId = properties.sessionID;
    if (!sessionId) return;
    if (event.type === 'session.text.ended' && typeof properties.text === 'string') {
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

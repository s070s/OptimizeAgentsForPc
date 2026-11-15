// The logic of plugins/guards.js. Kept out of plugins/ because OpenCode calls every export of a plugin file as a
// plugin; tests import this module directly.
//
// OpenCode (1.19.5) has no hook processes. It runs this plugin inside its own process, and the plugin hands each event to
// the guard scripts in hooks/cc/ (the decision code Claude Code's hooks use, unchanged): it sends the JSON payload those
// hooks read on stdin, and turns their answer into what OpenCode understands:
//   exit code 2 + stderr message          -> throw an Error from tool.execute.before (OpenCode shows it to the model)
//   {"permissionDecision": "deny", ...}   -> the same
//   stdout text                           -> added to the system prompt (session start, prompt note)
// Every internal failure fails open (logged to <temp>/claude/hooks.log), as the Claude hooks do.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXIT_BLOCK = 2;
const TEMP_DIR = path.join(os.tmpdir(), 'claude');
const LOG_FILE = path.join(TEMP_DIR, 'hooks.log');
const KILL_MARGIN_MS = 1000;
const SECOND_MS = 1000;
const PLAN_AGENT = 'plan';
// the child scripts read this to find pc-profile.json, projects/<slug>/memory/wip.md and so on
const CONFIG_DIR_ENV = 'OPENCODE_GUARDS_CONFIG_DIR';
const DIALECT_ENV = 'OPENCODE_GUARDS_DIALECT';
const SUBAGENT_NAMES = new Set(['searcher', 'implementer', 'reviewer', 'general', 'explore']);
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'apply_patch', 'patch']);
const MAX_TRANSCRIPT_MESSAGES = 12;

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

// OpenCode runs plugins inside its own executable, so process.execPath is not node there.
function nodeExecutable() {
  return /^node(\.exe)?$/i.test(path.basename(process.execPath)) ? process.execPath : 'node';
}

// Runs one guard script; { status, stdout, stderr }. A script that cannot start counts as status -1 (fail open).
export function runGuardScript(configDir, scriptName, args, payload, extraEnv = {}) {
  const key = [scriptName, ...args].join(' ');
  const timeout = (HOOK_TIMEOUTS_MS[key] || 10 * SECOND_MS) + KILL_MARGIN_MS;
  const scriptPath = path.join(configDir, 'hooks', 'cc', scriptName);
  const result = spawnSync(nodeExecutable(), [scriptPath, ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    env: { ...process.env, [CONFIG_DIR_ENV]: configDir, ...extraEnv },
  });
  if (result.error) log(`${key}: ${result.error.message}`);
  return {
    status: result.status === null ? -1 : result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

// sweep.js --report in a process of its own that OpenCode does not wait for; failures only go to the log.
export function startDetachedSweep(configDir) {
  try {
    const child = spawn(nodeExecutable(), [path.join(configDir, 'hooks', 'cc', 'sweep.js'), '--report'], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      env: { ...process.env, [CONFIG_DIR_ENV]: configDir },
    });
    child.on('error', error => log(`startup sweep: ${error.message}`));
    child.unref();
  } catch (error) {
    log(`startup sweep: ${error}`);
  }
}

// The refusal in a script's answer, or null: exit code 2 with its stderr message, or a deny decision on stdout.
export function refusalOf(result) {
  if (result.status === EXIT_BLOCK) return result.stderr.trim() || 'blocked by a guard script';
  if (result.status !== 0 || result.stdout.trim() === '') return null;
  try {
    const decision = JSON.parse(result.stdout).hookSpecificOutput;
    if (decision && decision.permissionDecision === 'deny') return decision.permissionDecisionReason || 'denied by a guard script';
  } catch {
    // plain text answers are context, not decisions
  }
  return null;
}

// Text a script wants the model to see: additionalContext of a JSON answer, else nothing.
export function contextOf(result) {
  if (result.status !== 0 || result.stdout.trim() === '') return '';
  try {
    const decision = JSON.parse(result.stdout).hookSpecificOutput;
    return decision && typeof decision.additionalContext === 'string' ? decision.additionalContext : '';
  } catch {
    return '';
  }
}

// File paths and the added and removed lines of an apply_patch text ("*** Update File: path", "+added", "-removed").
export function parsePatch(patchText) {
  const files = [];
  let current = null;
  for (const line of String(patchText || '').split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      current = { action: header[1], filePath: header[2].trim(), added: [], removed: [] };
      files.push(current);
      continue;
    }
    if (!current || line.startsWith('***') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) current.added.push(line.slice(1));
    else if (line.startsWith('-')) current.removed.push(line.slice(1));
  }
  return files;
}

// Claude-hook payloads (tool_name, tool_input) for one OpenCode edit-type tool call; one per file.
export function editPayloads(tool, args) {
  if (!args || typeof args !== 'object') return [];
  if (tool === 'edit') {
    return [{ tool_name: 'Edit', tool_input: { file_path: args.filePath, old_string: args.oldString, new_string: args.newString } }];
  }
  if (tool === 'write') return [{ tool_name: 'Write', tool_input: { file_path: args.filePath, content: args.content } }];
  if (tool === 'multiedit') {
    const edits = (Array.isArray(args.edits) ? args.edits : []).map(edit => ({ old_string: edit && edit.oldString, new_string: edit && edit.newString }));
    return [{ tool_name: 'MultiEdit', tool_input: { file_path: args.filePath, edits } }];
  }
  if (tool === 'apply_patch' || tool === 'patch') {
    return parsePatch(args.patchText).map(file => ({
      tool_name: 'Edit',
      tool_input: { file_path: file.filePath, old_string: file.removed.join('\n'), new_string: file.added.join('\n') },
    }));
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

// OpenCode's permission mode names, as the guard scripts know them: the plan agent is read-only, every other agent
// runs with OpenCode's own permission dialogs (opencode.json permission), which `opencode --auto` approves.
export function modeForAgent(agentName) {
  return agentName === PLAN_AGENT ? 'plan' : 'bypassPermissions';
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

// The hooks object of the plugin. `client` is OpenCode's SDK client (null in tests that need none).
export function createGuards({ configDir, directory, client }) {
  const sessions = new Map();
  let lastSessionId = null;

  function sessionState(sessionId) {
    if (!sessions.has(sessionId)) sessions.set(sessionId, { agent: null, startText: '', promptNote: '', stopPromptSent: false });
    return sessions.get(sessionId);
  }

  function run(scriptName, args, payload) {
    return runGuardScript(configDir, scriptName, args, payload);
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
          cwd: (output.args && output.args.workdir) || directory,
          permission_mode: modeForAgent(state.agent),
        };
        refusal = refusalOf(run('pre-bash.js', [], payload));
        if (!refusal) run('sweep.js', ['--quick'], payload);
      } else if (EDIT_TOOLS.has(tool)) {
        for (const payload of editPayloads(tool, output.args)) {
          refusal = refusalOf(run('pre-edit-write.js', [], { ...payload, cwd: directory }));
          if (refusal) break;
        }
      }
    } catch (error) {
      log(`before ${tool}: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    }
    if (refusal) throw new Error(refusal);
  }

  // The lint/fix step of the project; a failure or finding is added to the tool's output, where the model reads it.
  async function afterTool(input, output) {
    if (!EDIT_TOOLS.has(input.tool)) return;
    try {
      for (const payload of editPayloads(input.tool, input.args)) {
        const result = run('post-edit-write.js', [], { ...payload, cwd: directory });
        const text = result.status === EXIT_BLOCK ? result.stderr.trim() : contextOf(result);
        if (text) output.output = `${output.output || ''}\n${text}`;
      }
    } catch (error) {
      log(`after ${input.tool}: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    }
  }

  // A new user message: remember the agent, and on a primary agent's first message gather the session-start context.
  async function chatMessage(input) {
    try {
      const sessionId = input.sessionID;
      lastSessionId = sessionId;
      const state = sessionState(sessionId);
      state.agent = input.agent || state.agent;
      if (SUBAGENT_NAMES.has(state.agent)) return;
      const base = { session_id: sessionId, cwd: directory };
      if (!state.startText) state.startText = run('session-start.js', [], { ...base, source: 'startup' }).stdout.trim();
      state.promptNote = run('user-prompt-submit.js', [], { ...base, permission_mode: 'default' }).stdout.trim();
    } catch (error) {
      log(`chat.message: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    }
  }

  async function systemTransform(input, output) {
    const state = sessions.get((input && input.sessionID) || lastSessionId);
    if (!state) return;
    for (const text of [state.startText, state.promptNote]) if (text) output.system.push(text);
  }

  async function compacting(input, output) {
    try {
      const result = run('session-start.js', [], { session_id: input.sessionID, cwd: directory, source: 'compact' });
      const note = result.stdout.split('\n').find(line => line.startsWith('Context was compacted'));
      if (note) output.context.push(note);
      // the compacted session keeps its start-of-session facts out of the new summary: gather them again next prompt
      sessionState(input.sessionID).startText = '';
    } catch (error) {
      log(`compacting: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    }
  }

  // The session went idle: the Stop guard. A refusal becomes one follow-up prompt; the next idle runs with
  // stop_hook_active, so the check runs once, as in Claude Code.
  async function sessionIdle(sessionId) {
    const state = sessions.get(sessionId);
    if (!state || SUBAGENT_NAMES.has(state.agent) || !client) return;
    const stopHookActive = state.stopPromptSent;
    state.stopPromptSent = false;
    let transcriptPath = null;
    try {
      const listed = await client.session.messages({ path: { id: sessionId }, query: { limit: MAX_TRANSCRIPT_MESSAGES } });
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      transcriptPath = path.join(TEMP_DIR, `opencode-transcript-${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')}.jsonl`);
      fs.writeFileSync(transcriptPath, buildTranscript(listed && listed.data));
      const result = run('stop.js', [], {
        session_id: sessionId,
        cwd: directory,
        stop_hook_active: stopHookActive,
        transcript_path: transcriptPath,
      });
      const refusal = refusalOf(result);
      if (!refusal) return;
      state.stopPromptSent = true;
      await client.session.promptAsync({ path: { id: sessionId }, body: { parts: [{ type: 'text', text: refusal }] } });
    } catch (error) {
      log(`session.idle: ${error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : error}`);
    } finally {
      if (transcriptPath) fs.rmSync(transcriptPath, { force: true });
    }
  }

  // Once per OpenCode start: clean the leftovers of closed sessions and queue busy orphans for the next prompt note.
  // Started and left alone (the plugin must not hold up OpenCode's start for the process listing).
  startDetachedSweep(configDir);

  return {
    'shell.env': async (_input, output) => {
      Object.assign(output.env, readShellEnv(configDir));
    },
    'chat.message': chatMessage,
    'experimental.chat.system.transform': systemTransform,
    'experimental.session.compacting': compacting,
    'tool.execute.before': beforeTool,
    'tool.execute.after': afterTool,
    event: async ({ event }) => {
      if (event && event.type === 'session.idle') await sessionIdle(event.properties.sessionID);
    },
    dispose: async () => {
      run('sweep.js', [], { cwd: directory });
    },
  };
}

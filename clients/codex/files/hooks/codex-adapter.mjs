// OpenAI Codex CLI hook adapter: hooks.json runs `node '<config dir>/hooks/codex-adapter.mjs' <event>` (Codex starts
// each hook command with `pwsh -NoProfile -Command`) and this file hands the payload to the guard scripts in hooks/cc/
// (the decision code every client shares, unchanged), then turns their answer into what Codex understands
// (docs/CLIENT-FACTS.md, Codex):
//   pre-tool       PreToolUse. The shell tool (tool_name "Bash", tool_input.command = the PowerShell script) goes to
//                  pre-bash.js as a PowerShell command (then sweep.js --quick); apply_patch (tool_input.command = the
//                  patch text) goes to pre-edit-write.js once per patched file; view_image to pre-read.js. A refusal
//                  becomes stdout {"hookSpecificOutput":{"permissionDecision":"deny",...}} with exit 0 (Codex's pwsh
//                  wrapper turns exit 2 into 1). Codex has no "ask" answer for hooks (it would run the command), so an
//                  ask is left to Codex only when one of the prompt rules in rules/optimize-agents.rules covers the
//                  command (codex-asks.mjs); any other form is refused with a hint. An adapter failure refuses too
//                  (a module that cannot load, an edit with no file path, a shell call with no command text), and
//                  hooks.json's pre-tool command prints a refusal itself when node fails to run this file. A guard that is
//                  missing, crashes or is not run because the event's time (the hook timeout minus a margin) ran out refuses
//                  too; so does a patch that deletes a file, and a tty shell call that starts a bare interactive shell or
//                  REPL (its later write_stdin keystrokes would skip the guards); write_stdin text is checked like a command.
//   post-tool      PostToolUse of apply_patch: post-edit-write.js; its report goes back as additionalContext.
//   session-start  SessionStart: plain text into the context: the "guards: active" line, session-start.js and the
//                  workflow line; a startup also starts sweep.js --report in a process of its own.
//   prompt         UserPromptSubmit: user-prompt-submit.js's note as additionalContext.
//   stop           Stop: stop.js on a transcript made of last_assistant_message; a refusal becomes
//                  {"decision":"block","reason":...}, which makes Codex continue the turn.
//   session-end    SessionEnd (Codex waits at most 3 s): sweep.js in a process of its own.
// Every other internal failure fails open (exit 0, no output, a line in the hooks.log of the client's temp folder), as
// the guard scripts do; a missing or invalid hooks/cc/client.json makes the guard scripts themselves refuse.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HOOKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GUARDS_DIR = path.join(HOOKS_DIR, 'cc');
export const CONFIG_DIR = path.dirname(HOOKS_DIR);
const OWN_CONFIG_DIR_ENV = 'CODEX_HOME';
// The rules file name, for the hint (codex-asks.mjs holds the same name; this one is here so the hint exists even when
// that module cannot load).
const RULES_FILE_NAME = 'rules/optimize-agents.rules';

// The patch parser and the ask coverage are loaded here, not imported, so a missing or broken file makes every
// pre-tool call fail closed (answerText refuses it) instead of crashing before any answer, which Codex would read as
// "run the tool".
let patch = null;
let asks = null;
let loadError = null;
try {
  patch = require('./cc/patch.js');
  asks = await import('./codex-asks.mjs');
} catch (error) {
  loadError = error;
}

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
// timeout of the PreToolUse hook in codex-hooks.json (the adapter test keeps the two equal); the deadline is this minus
// a margin for node's start and Codex's own overhead
export const PRE_TOOL_TIMEOUT_SEC = 30;
const DEADLINE_MARGIN_MS = 3000;
const OUT_OF_TIME = "the hook event's time ran out";
const DEFAULT_BUDGET_MS = 10000;
const DEFAULT_MODE = 'default';
// Codex sends Claude's permission mode names; anything else is read as the default mode.
const PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']);
const CONFIRMATION_SUFFIX = / \(skipped in Bypass permissions mode\)$/;
export const ACTIVE_LINE = 'guards: active (OptimizeAgentsForPc hooks for Codex)';
export const ASK_HINT = 'Codex asks before an ask-first command only when it runs as a plain top-level command spelled as '
  + `in ${RULES_FILE_NAME} (words of letters, digits and _ . / - : = only, commands joined only by ;; no `
  + 'variables, quotes, wildcards, redirects, backslashes, wrappers, && || | or line breaks), so this form was not run. Use: that plain form on its own, so '
  + 'Codex asks the user; or ask the user in chat and let them run it';
const SHELL_TOOLS = new Set(['bash', 'shell', 'local_shell', 'exec_command', 'unified_exec', 'container.exec', 'powershell', 'pwsh', 'write_stdin']);
// write_stdin types its chars into a running tty session: only plain text and line breaks can be checked as a command
const STDIN_TOOL = 'write_stdin';
const UNCHECKABLE_INPUT = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;
// a program that opens an interactive shell or REPL when it gets no script or command
const INTERACTIVE_PROGRAM = /^(?:.*[\\/])?(pwsh|powershell|cmd|bash|sh|node|python|python3|wsl)(?:\.exe)?$/i;
const COMMAND_FLAG = /^[-/](c|command|commandwithargs|cwa|f|file|e|ec|encodedcommand|eval|p|print|m|r)$/i;
const SCRIPT_FILE = /^[^-/].*\.[a-z0-9]{1,5}$/i;
const EDIT_TOOLS = new Set(['apply_patch', 'edit', 'write']);
const READ_TOOLS = new Set(['view_image']);
// a turn without its prompt: stop.js only needs the closing text of the last answer
const TURN_PLACEHOLDER = '(this turn)';

function log(message) {
  if (!paths) return;
  try {
    paths.ensureTempDir();
    fs.appendFileSync(paths.LOG_FILE, `${new Date().toISOString()} codex-adapter: ${message}\n`);
  } catch {
    // logging must never break a hook
  }
}

function describeError(error) {
  return error && error.stack ? error.stack.split('\n').slice(0, 2).join(' | ') : String(error);
}

const isText = value => typeof value === 'string' && value !== '';
const firstText = (...values) => values.find(isText);

// The fields this adapter reads, with defaults.
export function normalizePayload(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    session_id: firstText(input.session_id) || '',
    cwd: firstText(input.cwd) || process.cwd(),
    tool_name: firstText(input.tool_name) || '',
    tool_input: input.tool_input,
    permission_mode: PERMISSION_MODES.has(input.permission_mode) ? input.permission_mode : DEFAULT_MODE,
    source: firstText(input.source) || 'startup',
    prompt: firstText(input.prompt) || '',
    last_assistant_message: typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '',
    stop_hook_active: input.stop_hook_active === true,
  };
}

// The kind of guard a tool needs: 'shell', 'edit', 'read' or null.
export function toolKind(toolName) {
  const name = String(toolName || '').toLowerCase();
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (READ_TOOLS.has(name)) return 'read';
  return null;
}

// True when a tool input carries anything (a non-empty text, or an object with a field).
const hasInput = toolInput => (typeof toolInput === 'string' ? toolInput.trim() !== ''
  : Boolean(toolInput) && typeof toolInput === 'object' && Object.keys(toolInput).length > 0);

// The script of a shell call: tool_input.command as a text, or an argument list joined with spaces.
export function shellCommandOf(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return '';
  const command = toolInput.command ?? toolInput.cmd;
  if (Array.isArray(command)) return command.map(String).join(' ');
  return isText(command) ? command : '';
}

// Claude-hook edit payloads for an edit-type call: one per patched file, or the call's own file_path.
export function editPayloads(toolInput, directory, options = {}) {
  const patchText = patch.patchTextOf(toolInput);
  if (patchText !== null) return patch.editPayloads(patchText, directory, options);
  if (!toolInput || typeof toolInput !== 'object' || !isText(toolInput.file_path)) return [];
  return [{ tool_name: 'Edit', tool_input: { ...toolInput, file_path: path.resolve(directory, toolInput.file_path) } }];
}

// The text a shell tool runs: for write_stdin the chars (line breaks separate commands); null when the chars hold a
// control key (Ctrl-C, Tab, Escape ...), which would make the shell run other text than the hook checks.
export function shellTextOf(toolName, toolInput) {
  if (String(toolName || '').toLowerCase() !== STDIN_TOOL) return shellCommandOf(toolInput);
  const chars = toolInput && typeof toolInput === 'object' && typeof toolInput.chars === 'string' ? toolInput.chars : '';
  return UNCHECKABLE_INPUT.test(chars) ? null : chars.replace(/\r\n?/g, '\n');
}

const isListCommand = toolInput => Boolean(toolInput) && typeof toolInput === 'object' && Array.isArray(toolInput.command ?? toolInput.cmd);

// True when a script starts a bare interactive shell or REPL: no command flag and no script file argument. A flag's
// value (pwsh -ExecutionPolicy Bypass) is no script, so only a word with a file extension counts as one.
export function startsBareInteractive(script) {
  return String(script).split(/;|&&|\|\||\||\n/).some(part => {
    const words = part.trim().replace(/^&\s*/, '').split(/\s+/).map(word => word.replace(/^["']|["']$/g, ''));
    if (!INTERACTIVE_PROGRAM.test(words[0])) return false;
    return !words.slice(1).some(word => COMMAND_FLAG.test(word) || SCRIPT_FILE.test(word));
  });
}

// The deadline of the event's guards (Date.now() milliseconds); handleEvent sets it for pre-tool.
let eventDeadline = Infinity;
const timeLeftMs = () => eventDeadline - Date.now();

function budgetMs(key) {
  return (client && client.hookBudgetsMs[key]) || DEFAULT_BUDGET_MS;
}

function childEnvironment() {
  return { ...process.env, [(client && client.configDirEnv) || OWN_CONFIG_DIR_ENV]: CONFIG_DIR };
}

const workingDirectory = cwd => (cwd && fs.existsSync(cwd) ? cwd : undefined);

// Runs one guard script and waits for it, at most its budget and never past the event's deadline:
// { status, stdout, stderr, error }. A script that cannot start, outlasts its time or is not run because the event's
// time ran out counts as status -1 (pre-tool verdicts refuse it; the other events carry on without it).
export function runGuard(scriptName, args, payload, cwd) {
  const key = [scriptName, ...args].join(' ');
  const timeLeft = timeLeftMs();
  if (timeLeft <= 0) {
    log(`${key}: not run, ${OUT_OF_TIME}`);
    return { status: -1, stdout: '', stderr: '', error: OUT_OF_TIME };
  }
  const result = spawnSync(process.execPath, [path.join(GUARDS_DIR, scriptName), ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd: workingDirectory(cwd),
    env: childEnvironment(),
    timeout: Math.min(budgetMs(key) + KILL_MARGIN_MS, timeLeft),
    windowsHide: true,
  });
  if (result.error) log(`${key}: ${result.error.message}`);
  return {
    status: result.status === null ? -1 : result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error ? result.error.message : '',
  };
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

// A guard's answer as { kind: 'allow' | 'deny' | 'ask', reason }: exit 2 with its stderr or a deny decision refuses, and
// so does a guard that did not answer (any status other than 0 and 2: missing, crashed, killed, out of time).
export function verdictOf(result, scriptName = 'guard') {
  if (result.status !== 0 && result.status !== EXIT_BLOCK) {
    const firstStderrLine = String(result.stderr || '').split(/\r?\n/).map(line => line.trim()).find(Boolean);
    const why = firstStderrLine || result.error || `exit ${result.status}`;
    return { kind: 'deny', reason: `hook ${scriptName.replace(/\.js$/, '')}: did not answer (${why}), so the call was not run` };
  }
  if (result.status === EXIT_BLOCK) return { kind: 'deny', reason: result.stderr.trim() || 'refused by a guard script' };
  const decision = hookDecision(result);
  if (decision && decision.permissionDecision === 'deny') return { kind: 'deny', reason: decision.permissionDecisionReason || 'refused by a guard script' };
  if (decision && decision.permissionDecision === 'ask') {
    const reason = String(decision.permissionDecisionReason || 'this command needs the user\'s confirmation').replace(CONFIRMATION_SUFFIX, '');
    return { kind: 'ask', reason };
  }
  return { kind: 'allow', reason: '' };
}

function contextOf(result) {
  const decision = hookDecision(result);
  return decision && isText(decision.additionalContext) ? decision.additionalContext : '';
}

const deny = reason => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

// An ask of pre-bash: nothing when Codex's own prompt rules cover the script (Codex then asks), else a refusal.
export function askAnswer(command, reason, prefixes) {
  if (asks.isCovered(command, prefixes)) return null;
  const spelling = asks.caseOnlyMatch(command, prefixes);
  const caseHint = spelling ? ` (Codex compares the exact letters: write \`${spelling}\`)` : '';
  return deny(`hook pre-bash: ${reason}${caseHint}. ${ASK_HINT}.`);
}

const UNREADABLE_EDIT = 'the Codex guard adapter found no file path in this edit (no "*** Add/Update/Delete File:" line '
  + 'and no file_path), so it was not run: write the patch with one such header line per file';
const TTY_SHELL_REFUSAL = 'hook codex-adapter: this tty call starts an interactive shell or REPL, whose later input (write_stdin) '
  + 'the guards could not check, so it was not run. Use: run each command as its own call, without a bare shell';
const UNCHECKABLE_INPUT_REFUSAL = 'hook codex-adapter: this input holds a control key (Ctrl-C, Tab, Escape ...), so the text the '
  + 'shell would run is unknown and it was not sent. Use: plain text and line breaks only';
const UNREADABLE_SHELL = 'the Codex guard adapter found no command text in this shell call (tool_input.command or cmd), '
  + 'so it was not run: tell the user, the Codex tool input may have changed';

// An apply_patch run through the shell: the patch text after the command name.
const SHELL_PATCH = /(^|[\s;&|(])apply_patch\b/;

// Codex cannot ask about a patch, so a patch that deletes a file is refused: Remove-Item as a plain command makes it ask.
function patchDeletion(patchText, directory) {
  const deleted = patchText === null ? null : patch.parsePatch(patchText).find(file => file.action === 'Delete');
  if (!deleted) return null;
  const target = path.resolve(directory, deleted.filePath);
  return deny(`hook pre-edit-write: deleting ${target} needs the user's confirmation, and Codex cannot ask about a patch, so `
    + `it was not run. Use: run \`Remove-Item ${target}\` as a plain command so Codex asks the user`);
}

function checkEdits(edits, base, cwd, patchText = null) {
  const deletion = patchDeletion(patchText, cwd);
  if (deletion) return deletion;
  if (edits.length === 0) return deny(UNREADABLE_EDIT);
  for (const edit of edits) {
    const verdict = verdictOf(runGuard('pre-edit-write.js', [], { ...base, ...edit }, cwd), 'pre-edit-write.js');
    if (verdict.kind !== 'allow') return deny(verdict.reason);
  }
  return null;
}

function preShell(payload, base) {
  const command = shellTextOf(payload.tool_name, payload.tool_input);
  if (command === null) return deny(UNCHECKABLE_INPUT_REFUSAL);
  const isStdin = String(payload.tool_name).toLowerCase() === STDIN_TOOL;
  if (command.trim() === '') return hasInput(payload.tool_input) && !isStdin ? deny(UNREADABLE_SHELL) : null;
  if (payload.tool_input.tty === true && startsBareInteractive(command)) return deny(TTY_SHELL_REFUSAL);
  // a patch written through the shell (apply_patch <<'EOF') is checked like the apply_patch tool; a patch text that
  // only appears in another command (rg "*** Begin Patch") is left to pre-bash
  if (patch.hasPatch(command)) {
    const edits = patch.editPayloads(patch.patchTextOf(command), payload.cwd);
    const refusal = edits.length > 0 || SHELL_PATCH.test(command) ? checkEdits(edits, base, payload.cwd, patch.patchTextOf(command)) : null;
    if (refusal) return refusal;
  }
  const shellPayload = { ...base, tool_name: 'PowerShell', tool_input: { command } };
  const verdict = verdictOf(runGuard('pre-bash.js', [], shellPayload, payload.cwd), 'pre-bash.js');
  if (verdict.kind === 'deny') return deny(verdict.reason);
  if (verdict.kind === 'ask') {
    // Codex matches no prompt rule for an argv list, so no rule covers it
    const prefixes = isListCommand(payload.tool_input) ? [] : asks.installedPrefixes(CONFIG_DIR);
    const answer = askAnswer(command, verdict.reason, prefixes);
    if (answer) return answer;
  }
  runGuard('sweep.js', ['--quick'], shellPayload, payload.cwd);
  return null;
}

function preTool(payload) {
  const kind = toolKind(payload.tool_name);
  const base = { cwd: payload.cwd, session_id: payload.session_id, permission_mode: payload.permission_mode };
  if (kind === 'shell') return preShell(payload, base);
  if (kind === 'edit') return checkEdits(editPayloads(payload.tool_input, payload.cwd), base, payload.cwd, patch.patchTextOf(payload.tool_input));
  if (kind === 'read' && payload.tool_input && isText(payload.tool_input.path)) {
    const readPayload = { ...base, tool_name: 'Read', tool_input: { file_path: path.resolve(payload.cwd, payload.tool_input.path) } };
    const verdict = verdictOf(runGuard('pre-read.js', [], readPayload, payload.cwd), 'pre-read.js');
    if (verdict.kind !== 'allow') return deny(verdict.reason);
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
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notes.join('\n') } };
}

// A guard script in a process of its own that Codex does not wait for.
function startDetached(scriptName, args) {
  try {
    const child = spawn(process.execPath, [path.join(GUARDS_DIR, scriptName), ...args], {
      stdio: 'ignore', detached: true, windowsHide: true, env: childEnvironment(),
    });
    child.on('error', error => log(`${scriptName} ${args.join(' ')}: ${error.message}`));
    child.unref();
  } catch (error) {
    log(`${scriptName} ${args.join(' ')}: ${describeError(error)}`);
  }
}

// The active workflow settings as one line (scripts/workflow.mjs line), '' when it has none.
function workflowLine(cwd) {
  const script = path.join(CONFIG_DIR, 'scripts', 'workflow.mjs');
  if (!fs.existsSync(script)) return '';
  const result = spawnSync(process.execPath, [script, 'line', '--config-dir', CONFIG_DIR], {
    encoding: 'utf8', cwd: workingDirectory(cwd), timeout: DEFAULT_BUDGET_MS, windowsHide: true,
  });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
}

// Plain text: Codex adds a SessionStart hook's stdout to the context.
function sessionStart(payload) {
  const startText = runGuard('session-start.js', [], { session_id: payload.session_id, cwd: payload.cwd, source: payload.source }, payload.cwd).stdout.trim();
  if (payload.source === 'startup') startDetached('sweep.js', ['--report']);
  return [ACTIVE_LINE, startText, workflowLine(payload.cwd)].filter(Boolean).join('\n');
}

function prompt(payload) {
  const note = runGuard('user-prompt-submit.js', [], {
    session_id: payload.session_id, cwd: payload.cwd, permission_mode: payload.permission_mode, prompt: payload.prompt,
  }, payload.cwd).stdout.trim();
  return note ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } } : null;
}

// The transcript lines stop.js reads (Claude's shape) for a turn that ended with this answer. Without the answer
// stop.js cannot tell whether the turn ended with a question: a turn that ends with one makes it skip the wip and
// uncommitted checks, so only the attribution check runs (the safe side: no false block while the user is asked).
export function transcriptFor(lastAssistantMessage) {
  const text = isText(lastAssistantMessage) && lastAssistantMessage.trim() !== '' ? lastAssistantMessage : 'answer unknown: attribution check only?';
  return [
    { type: 'user', message: { content: [{ type: 'text', text: TURN_PLACEHOLDER }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
  ];
}

function stop(payload) {
  if (!paths) return null;
  paths.ensureTempDir();
  const safeId = String(payload.session_id).replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  const transcriptPath = path.join(paths.TEMP_DIR, `codex-transcript-${safeId}-${process.pid}.jsonl`);
  try {
    fs.writeFileSync(transcriptPath, `${transcriptFor(payload.last_assistant_message).map(line => JSON.stringify(line)).join('\n')}\n`);
    const result = runGuard('stop.js', [], {
      session_id: payload.session_id, cwd: payload.cwd, stop_hook_active: payload.stop_hook_active, transcript_path: transcriptPath,
    }, payload.cwd);
    const refusal = result.status === EXIT_BLOCK ? result.stderr.trim() : '';
    return refusal ? { decision: 'block', reason: refusal } : null;
  } finally {
    fs.rmSync(transcriptPath, { force: true });
  }
}

function sessionEnd() {
  startDetached('sweep.js', []);
  return null;
}

const HANDLERS = { 'pre-tool': preTool, 'post-tool': postTool, 'session-start': sessionStart, prompt, stop, 'session-end': sessionEnd };

// The answer for one event: a text or an object to print on stdout, or null. Throws for an unknown event.
// `startedAt` is when Codex started the hook (Date.now() milliseconds): pre-tool's deadline counts from there.
export function handleEvent(eventName, rawPayload, startedAt = Date.now()) {
  const handler = HANDLERS[eventName];
  if (!handler) throw new Error(`unknown event ${eventName}; known: ${Object.keys(HANDLERS).join(', ')}`);
  if (loadError) throw loadError;
  eventDeadline = eventName === 'pre-tool' ? startedAt + PRE_TOOL_TIMEOUT_SEC * 1000 - DEADLINE_MARGIN_MS : Infinity;
  return handler(normalizePayload(rawPayload));
}

// The stdout text for an event: a failing pre-tool refuses the call (a guard that cannot run must not let it through),
// any other failing event prints nothing.
export function answerText(eventName, stdinText, startedAt = Date.now()) {
  try {
    const text = String(stdinText || '').replace(/^﻿/, '');
    const answer = handleEvent(eventName, text.trim() === '' ? {} : JSON.parse(text), startedAt);
    if (answer === null || answer === '') return '';
    return typeof answer === 'string' ? answer : JSON.stringify(answer);
  } catch (error) {
    log(`${eventName}: ${describeError(error)}`);
    if (eventName !== 'pre-tool') return '';
    return JSON.stringify(deny(`the Codex guard adapter failed (${error.message}), so the call was not run; the details are in hooks.log in the client's temp folder: tell the user`));
  }
}

function main() {
  let stdinText = '';
  try {
    stdinText = fs.readFileSync(0, 'utf8');
  } catch (error) {
    log(`stdin: ${describeError(error)}`);
  }
  const output = answerText(process.argv[2], stdinText, Date.now() - process.uptime() * 1000);
  if (output) fs.writeSync(1, output);
  process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

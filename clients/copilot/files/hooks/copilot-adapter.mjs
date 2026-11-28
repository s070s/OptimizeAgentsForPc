// GitHub Copilot CLI hook adapter: hooks/optimize-agents.json runs `<node> <config dir>/hooks/copilot-adapter.mjs <event>`
// (install.ps1 fills in the node executable's full path)
// for each hook event, and this file hands the payload to the guard scripts in hooks/cc/ (the decision code every
// client shares, unchanged), then turns their answer into what Copilot understands (docs/CLIENT-FACTS.md, Copilot):
//   pre-tool     PreToolUse (Claude-shaped payload: tool_name Bash/Read/Edit/Grep/Glob, tool_input). Shell commands go
//                to pre-bash.js (then the quick sweep's throttle, see preShell); the keys write_powershell (or any tool whose input names a
//                shell id) types are turned into text first, and keys that edit the line, a line left without Enter
//                and a call that starts an interpreter bare (python, node, pwsh) are refused, since what is
//                later typed into it cannot be checked as PowerShell. Edits go to pre-edit-write.js (one payload per
//                file; an Edit may carry a whole patch text, read by hooks/cc/patch.js, and a patch that deletes a file
//                is refused as rm is; an edit that names no file, a shell call with input but no command and a call
//                with no tool name are refused);
//                reads, searches and every other tool (MCP tools included) but ask_user and report_intent go to
//                pre-read.js. A refusal (exit 2 +
//                stderr, or a deny decision) becomes stdout {"permissionDecision":"deny","permissionDecisionReason":...} with exit 0:
//                Copilot does not forward the stderr of an exit 2 to the model. An "ask" becomes a deny with a hint,
//                since Copilot cannot show a hook's question (in -p and autopilot an ask is a deny anyway).
//   permission-request  permissionRequest (payload {hookName, sessionId, cwd, toolName, toolInput}): runs the same checks
//                as pre-tool (no second sweep; a shell call pre-tool let through a moment ago is not checked again) and
//                prints {"behavior":"allow"} only when the guards are silent about the call, so Copilot shows no prompt
//                for it; any refusal, ask, failure or unreadable payload prints nothing, and so does every edit (the
//                payload has no mode, and whether an allow lifts plan mode's block on edits is unverified).
//   post-tool    PostToolUse of an edit (the hooks file's matcher names the edit tools only): post-edit-write.js; its
//                report goes back as additionalContext, and a file it could not check as a note to check it yourself.
//   session-start  SessionStart: session-start.js, the workflow line and this PC's rules/machine.md as
//                {"additionalContext":...}; a startup also starts sweep.js in a process of its own.
//   prompt       UserPromptSubmit: user-prompt-submit.js's note as {"additionalContext":...}, after a compaction with
//                client.json's compactNote first.
//   pre-compact  preCompact: leaves a marker for the session's next prompt (no preCompact answer is known to
//                reach the model).
//   stop         Stop: stop.js on the session's events.jsonl turned into the transcript shape stop.js reads; a refusal
//                becomes {"decision":"block","reason":...}, which makes Copilot continue the turn.
//   session-end  sessionEnd: sweep.js in a process of its own that Copilot does not wait for.
// camelCase payloads (sessionId, toolName, toolArgs or toolInput) are read too. pre-tool fails closed: a guard script that is
// missing, crashes (any exit code but 0 and 2) or runs out of time, and any failure of this adapter, become a deny; the
// refusing guard scripts also refuse on an internal error themselves (exit 2). Every other event fails open
// (exit 0, no output, a line in the hooks.log of the client's temp folder), as its guard scripts do; a missing or
// invalid hooks/cc/client.json makes the guard scripts themselves refuse, and that refusal is passed on. Each event
// has one deadline (its timeoutSec in optimize-agents.hooks.json less DEADLINE_MARGIN_MS); each guard gets the time
// left, so Copilot never kills the adapter before it answers.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HOOKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GUARDS_DIR = path.join(HOOKS_DIR, 'cc');
export const CONFIG_DIR = path.dirname(HOOKS_DIR);
// The rendered global rules (core/rules/global.md through the manifest's targets).
const GLOBAL_RULES_FILE = 'optimize-agents.instructions.md';
const OWN_CONFIG_DIR_ENV = 'COPILOT_HOME';

// The patch parser every client shares, loaded here, not imported, so a missing or broken file makes every pre-tool
// call a deny (handleEvent throws, main refuses) instead of a crash before any answer.
let patch = null;
let loadError = null;
try {
  patch = require('./cc/patch.js');
} catch (error) {
  loadError = error;
}

let client = null;
let paths = null;
// the quick sweep's throttle (hooks/cc/quick-sweep.js), claimed in this process: no shell call starts a sweep process
let quickSweep = null;
try {
  client = require('./cc/client.js');
  paths = require('./cc/paths.js');
  quickSweep = require('./cc/quick-sweep.js');
} catch {
  // the guard scripts report a missing or invalid client.json themselves (they refuse every guarded call)
}

const EXIT_BLOCK = 2;
const KILL_MARGIN_MS = 1000;
const DEFAULT_BUDGET_MS = 10000;
// timeoutSec of each event in optimize-agents.hooks.json (the adapter test keeps the two equal)
export const EVENT_TIMEOUT_SEC = { 'session-start': 45, prompt: 15, 'pre-tool': 30, 'permission-request': 30, 'post-tool': 75,
  'pre-compact': 15, stop: 30, 'session-end': 75 };
// time kept back from each event's timeout for node's start, the answer and Copilot's own overhead
const DEADLINE_MARGIN_MS = 3000;
const REINSTALL_HINT = 'Use: reinstall this client (install.ps1 -Clients copilot)';
const RETRY_HINT = 'Use: run the call again (the PC was too busy for the guard to answer in time); if it repeats, split the call';
const OUT_OF_TIME = 'the hook event\'s time ran out';
const DEFAULT_MODE = 'default';
const EVENTS_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_TRANSCRIPT_ENTRIES = 200;
const CONFIRMATION_SUFFIX = / \(skipped in Bypass permissions mode\)$/;
export const ASK_HINT = 'Copilot cannot show this hook\'s question, so the command was not run. Use: ask the user in chat; '
  + 'after a yes the user runs it at the Copilot prompt (a lone $ and Enter opens a shell), then go on';
// Copilot's tool names (PascalCase events map some of them to Claude's names); compared in lower case.
const SHELL_TOOL = /^(write_)?(bash|powershell|pwsh|shell)$/;
// write_powershell types its input into a running shell: {enter} is the Enter key. Keys that complete, revert or edit
// the line or recall history (Tab, Escape, arrows, function keys, modifier chords) would make the shell run other
// text than the hook checks, so an input with one is refused. Any other {Word} stays as text (a script block).
// ${name} is a PowerShell variable.
const KEYSTROKE_TOOL = /^write_/;
// A keystroke call is also known by its input shape, whatever the tool's name: a running shell's id and the text typed
// into it (CLIENT-FACTS: write_powershell {shellId, input}; the other field names are kept for a renamed tool).
const SHELL_ID_FIELDS = ['shellId', 'shell_id', 'shellID'];
const KEY_TEXT_FIELDS = ['command', 'input', 'text', 'keys', 'chars', 'data'];
const ENTER_KEY = /\{enter\}/gi;
const LINE_BREAK = /\r\n|\r|\n/;
const LINE_EDIT_KEY = /(?<!\$)\{(tab|esc|escape|backspace|bs|delete|del|insert|ins|left|right|up|down|home|end|pgup|pgdn|pageup|pagedown|f\d{1,2}|shift\+[^}]*|ctrl\+[^}]*|alt\+[^}]*)\}/i;
export const LINE_EDIT_REFUSAL = 'hook copilot-adapter: this input uses a key that edits the line or recalls history, so the '
  + 'command the shell runs is not the text the guards can check. Use: type the whole command as plain text';
// Text after the last Enter is not run yet: the next call's text would join it into a line no call showed whole.
export const PARTIAL_LINE_REFUSAL = 'hook copilot-adapter: this input ends with text that is not run yet (no {enter} after '
  + 'it), so the line the shell finally runs would join it with the next input, which the guards never see whole. '
  + 'Use: end the input with {enter}, one whole command per line';
export const UNREADABLE_KEYS_REFUSAL = 'hook copilot-adapter: this input to a running shell is not plain text, so the guards '
  + 'cannot check it. Use: send the command as plain text';
// Interpreters that, started bare in an async shell, read their own input: what is typed into the shell later goes to
// them, not to PowerShell (A5-05). Only a bare start is refused; any other command is no REPL start.
const BARE_INTERPRETERS = new Set(['python', 'python3', 'py', 'node', 'deno', 'bun', 'irb', 'ruby', 'lua', 'sqlite3', 'psql', 'mysql',
  'pwsh', 'powershell', 'cmd', 'bash', 'sh', 'ipython', 'ssh', 'wsl', 'enter-pssession']);
// flags that leave a bare interpreter interactive
const INTERACTIVE_FLAGS = new Set(['-i', '-q', '-noprofile', '-nop', '-nologo', '-nol', '-noexit', '-interactive', '--interactive', '-l',
  '-login', '--login', '/k', '/q', '-']);
// python's own flags, case-sensitive (node's -e runs code, python's -E only ignores the environment)
const INTERACTIVE_FLAGS_CASED = new Set(['-u', '-B', '-E']);
// the py launcher's version flag: py -3, py -3.12
const LAUNCHER_VERSION_FLAG = /^-\d(\.\d+)?$/;
// flags that keep the interpreter reading input whatever else is on the command line
const KEEP_OPEN_FLAGS = new Set(['-i', '-noexit', '-interactive', '--interactive']);
// a remote or WSL shell with no command of its own: the flags that take a value, so the value is no command
const REMOTE_VALUE_FLAGS = {
  // ssh flags are case-sensitive (-f goes to the background and takes no value, -F names a config file)
  ssh: new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-P', '-p', '-Q',
    '-R', '-S', '-W', '-w']),
  wsl: new Set(['-d', '--distribution', '-u', '--user', '--cd']),
};
// ssh flags that print something and exit without opening a shell
const SSH_PRINT_AND_EXIT_FLAGS = new Set(['-V', '-G', '-Q']);
// ssh -T asks for no terminal, as a login test does (`ssh -T git@github.com`; owner's choice 2026-11-28 to let it run);
// a later -t asks for one again
const SSH_TERMINAL_LETTERS = new Set(['t', 'T']);
// Enter-PSSession opens a remote prompt whatever its arguments
const ALWAYS_INTERACTIVE = new Set(['enter-pssession']);
const PYTHON_VERSIONED = /^python3(\.\d+)?$/;
const PROGRAM_EXTENSION = /\.(exe|cmd|bat)$/i;
// (the PostToolUse matcher of optimize-agents.hooks.json names the same tools; the adapter test keeps the two equal)
export const EDIT_TOOLS = new Set(['edit', 'create', 'write', 'multiedit', 'str_replace', 'str_replace_editor', 'apply_patch', 'notebookedit']);
const READ_TOOLS = new Map([['read', 'Read'], ['view', 'Read'], ['glob', 'Glob'], ['grep', 'Grep'], ['search', 'Grep'],
  ['rg', 'Grep'], ['ls', 'List'], ['list', 'List']]);
// Copilot's tools that take only question or intent text and touch no file; every other tool that is no shell or edit
// tool (MCP tools, a tool Copilot adds later) goes to pre-read.js with its input.
const PASS_TOOLS = new Set(['ask_user', 'report_intent', 'task', 'update_todo', 'store_memory']);
export const UNREADABLE_EDIT = 'hook copilot-adapter: this edit names no file path the guard can read (no path, and no '
  + '"*** Add/Update/Delete File:" line in a patch), so it was not run. Use: name the file in path, or write the patch with '
  + 'one such header line per file';
export const UNREADABLE_SHELL = 'hook copilot-adapter: this shell call has no command text the guard can read (command), '
  + 'so it was not run. Use: put the whole command in command';
// Without a tool name no guard can tell how to check the call, so pre-tool refuses it.
export const NO_TOOL_NAME = 'hook copilot-adapter: this call names no tool (toolName), so the guards cannot check it, and it '
  + 'was not run. Use: tell the user, the Copilot hook input may have changed';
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
  // permissionRequest sends the arguments as toolInput, the other camelCase events as toolArgs
  let toolInput = input.tool_input ?? input.toolArgs ?? input.toolInput;
  if (typeof toolInput === 'string' && !toolInput.startsWith(patch.PATCH_START)) {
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

function resolveFrom(directory, filePath) {
  if (!isText(filePath)) return filePath;
  return path.resolve(directory, filePath);
}

// Claude-hook payloads (tool_name, tool_input) for one Copilot edit-type call; one per file (a patch that moves a file
// also yields one for the target; hooks/cc/patch.js reads the patch). Deleted files: includeDeleted = false leaves them
// out (nothing to lint after).
export function editPayloads(toolInput, directory, options = {}) {
  const patchText = patch.patchTextOf(toolInput);
  if (patchText !== null) return patch.editPayloads(patchText, directory, options);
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

// The kind of guard a tool needs: 'shell', 'edit', 'pass' (none) or 'read' (the read tools and every other tool).
// A keystroke call is also known by its input (isKeystrokeCall).
export function toolKind(toolName) {
  const name = String(toolName || '').toLowerCase();
  if (SHELL_TOOL.test(name)) return 'shell';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (PASS_TOOLS.has(name)) return 'pass';
  return 'read';
}

function shellCommandOf(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return '';
  return firstText(toolInput.command, toolInput.input) || '';
}

const hasValue = value => value !== undefined && value !== null && value !== '';

// True when a tool input carries anything (a non-empty text, or an object with a field).
const hasInput = toolInput => (typeof toolInput === 'string' ? toolInput.trim() !== ''
  : Boolean(toolInput) && typeof toolInput === 'object' && Object.keys(toolInput).length > 0);

// True for a call that types keys into a running shell: a write_* shell tool, or any tool whose input names a shell id
// and carries text for it.
export function isKeystrokeCall(toolName, toolInput) {
  const name = String(toolName || '').toLowerCase();
  if (SHELL_TOOL.test(name)) return KEYSTROKE_TOOL.test(name);
  if (!toolInput || typeof toolInput !== 'object') return false;
  return SHELL_ID_FIELDS.some(field => hasValue(toolInput[field])) && KEY_TEXT_FIELDS.some(field => toolInput[field] !== undefined);
}

// The keys a keystroke call types: the one non-empty key-text field ('' when every present one is empty); null when
// the keys are unreadable: a present field that is no text, more than one non-empty field (which one the tool types is
// unknown), or no key-text field next to other text fields.
function keystrokeTextOf(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return '';
  const present = KEY_TEXT_FIELDS.filter(name => toolInput[name] !== undefined).map(name => toolInput[name]);
  if (present.some(value => typeof value !== 'string')) return null;
  const filled = present.filter(value => value !== '');
  if (filled.length > 1) return null;
  if (present.length === 0) {
    const otherText = Object.keys(toolInput).some(name => !SHELL_ID_FIELDS.includes(name) && typeof toolInput[name] === 'string');
    return otherText ? null : '';
  }
  return filled[0] ?? '';
}

// True when PowerShell would still wait for more input after these lines: a quote left open (comments, backtick escapes
// and '' inside single quotes are skipped), or a last line that ends with a backtick, a pipe, an opening bracket or a
// here-string opener.
const UNFINISHED_LINE_END = /(`|\||[(\[{]|@['"])\s*$/;

// For the here-string opener at `openerIndex` (@' or @"): the index of the @ of its closing line, -1 when the text ends
// before the block closes, null when the opener is no here-string (text follows it on its line).
function hereStringClosingIndex(text, openerIndex) {
  const lineEnd = text.indexOf('\n', openerIndex);
  if (lineEnd === -1) return text.slice(openerIndex + 2).trim() === '' ? -1 : null;
  if (text.slice(openerIndex + 2, lineEnd).trim() !== '') return null;
  const closingLine = text.indexOf(`\n${text[openerIndex + 1]}@`, lineEnd);
  return closingLine === -1 ? -1 : closingLine + 2;
}
function leavesInputUnfinished(text) {
  let quote = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote === '' && char === '@' && (text[index + 1] === "'" || text[index + 1] === '"')) {
      // a here-string is one literal block up to the line that starts with '@ or "@: quotes inside it open nothing
      const closingIndex = hereStringClosingIndex(text, index);
      if (closingIndex === -1) return true;
      if (closingIndex !== null) {
        index = closingIndex;
        continue;
      }
    }
    if (quote === '' && char === '#' && (index === 0 || /\s|[;({]/.test(text[index - 1]))) {
      while (index + 1 < text.length && text[index + 1] !== '\n') index += 1;
    } else if (quote !== "'" && char === '`') {
      index += 1;
    } else if (quote === '' && (char === "'" || char === '"')) {
      quote = char;
    } else if (quote === char) {
      quote = '';
    }
  }
  if (quote !== '') return true;
  const lines = text.split(LINE_BREAK).filter(line => line.trim() !== '');
  return lines.length > 0 && UNFINISHED_LINE_END.test(lines[lines.length - 1]);
}

// Why the keys of a keystroke call cannot be checked as the command the shell runs, or null when they can.
export function keystrokeRefusalOf(toolInput) {
  const text = keystrokeTextOf(toolInput);
  if (text === null) return UNREADABLE_KEYS_REFUSAL;
  if (LINE_EDIT_KEY.test(text)) return LINE_EDIT_REFUSAL;
  const lines = text.replace(ENTER_KEY, '\n').split(LINE_BREAK);
  const pendingText = lines.pop();
  if (pendingText.trim() !== '') return PARTIAL_LINE_REFUSAL;
  return leavesInputUnfinished(lines.join('\n')) ? PARTIAL_LINE_REFUSAL : null;
}

// The command text the shell sees from a tool's input: for a keystroke call {enter} becomes a newline; null when its
// keys cannot be checked (keystrokeRefusalOf says why).
export function shellTextOf(toolName, toolInput) {
  if (!isKeystrokeCall(toolName, toolInput)) return shellCommandOf(toolInput);
  if (keystrokeRefusalOf(toolInput) !== null) return null;
  return keystrokeTextOf(toolInput).replace(ENTER_KEY, '\n');
}

// The interpreter a command starts bare, or null: the whole command is one of BARE_INTERPRETERS with no other word
// than flags that keep it interactive (no -c, -Command, -File, script, pipe or redirection). Such a program goes on
// reading input itself, and later write_powershell input would go to it while the guards check it as PowerShell.
// Every command of the script counts (one per line, and per ; && || outside quotes): a REPL started after another
// command, or with a trailing ;, reads input just the same.
export function bareInterpreterOf(command) {
  for (const segment of commandSegments(String(command))) {
    const bareProgram = bareStartOf(segment);
    if (bareProgram) return bareProgram;
  }
  return null;
}

// The commands of a script: split at a line break, ; && and || outside quotes (a backtick escapes the next character).
function commandSegments(script) {
  const segments = [];
  let current = '';
  let quote = '';
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index];
    const closingIndex = quote === '' && char === '@' && (script[index + 1] === "'" || script[index + 1] === '"')
      ? hereStringClosingIndex(script, index) : null;
    if (closingIndex !== null) {
      // a here-string is one literal block: its lines and quotes belong to the current command
      const blockEnd = closingIndex === -1 ? script.length : closingIndex + 1;
      current += script.slice(index, blockEnd);
      index = blockEnd - 1;
    } else if (char === '`' && quote !== "'") {
      current += script.slice(index, index + 2);
      index += 1;
    } else if (quote === '' && (char === '\n' || char === '\r' || char === ';' || script.startsWith('&&', index) || script.startsWith('||', index))) {
      segments.push(current);
      current = '';
      if (char === '&' || char === '|') index += 1;
    } else {
      if (quote === '' && (char === "'" || char === '"')) quote = char;
      else if (char === quote) quote = '';
      current += char;
    }
  }
  segments.push(current);
  return segments;
}

// The program of one command when it starts bare, else null.
function bareStartOf(command) {
  const words = command.trim().split(/\s+/);
  if (words[0] === '&') words.shift();
  const programWord = (words.shift() || '').replace(/^["']|["']$/g, '');
  const program = programWord.split(/[\\/]/).pop().toLowerCase().replace(PROGRAM_EXTENSION, '');
  if (!BARE_INTERPRETERS.has(program) && !PYTHON_VERSIONED.test(program)) return null;
  if (ALWAYS_INTERACTIVE.has(program)) return programWord;
  if (REMOTE_VALUE_FLAGS[program]) return hasNoRemoteCommand(program, words) ? programWord : null;
  const flags = [];
  for (let index = 0; index < words.length; index += 1) {
    // -ExecutionPolicy <value> only sets a policy
    if (['-executionpolicy', '-ep'].includes(words[index].toLowerCase())) index += 1;
    else flags.push(words[index]);
  }
  if (flags.some(word => KEEP_OPEN_FLAGS.has(word.toLowerCase()))) return programWord;
  return flags.every(isInteractiveFlag) ? programWord : null;
}

const isInteractiveFlag = word => INTERACTIVE_FLAGS.has(word.toLowerCase()) || INTERACTIVE_FLAGS_CASED.has(word) || LAUNCHER_VERSION_FLAG.test(word);

// The letters of a group of ssh flags (-fN, -Tv) up to the first flag that takes a value (-o StrictHostKeyChecking=no
// holds an f that is no flag); none for a word that is no flag group.
function sshFlagLetters(word, valueFlags) {
  if (!/^-[^-]/.test(word)) return [];
  const letters = [];
  for (const letter of word.slice(1)) {
    letters.push(letter);
    if (valueFlags.has(`-${letter}`)) break;
  }
  return letters;
}

// ssh or wsl with a host or distribution and no command to run: it opens a shell that reads later input. Flags and
// their values are skipped; wsl may name the home folder (~). ssh -f goes to the background and opens no shell, nor does
// ssh -T unless a later -t asks for a terminal again.
function hasNoRemoteCommand(program, words) {
  const valueFlags = REMOTE_VALUE_FLAGS[program];
  const rest = [];
  let terminalLetter = null;
  for (let index = 0; index < words.length; index += 1) {
    if (program === 'ssh' && SSH_PRINT_AND_EXIT_FLAGS.has(words[index])) return false;
    const flag = program === 'ssh' ? words[index] : words[index].toLowerCase();
    if (program === 'ssh') {
      const letters = sshFlagLetters(words[index], valueFlags);
      if (letters.includes('f')) return false;
      for (const letter of letters) if (SSH_TERMINAL_LETTERS.has(letter)) terminalLetter = letter;
    }
    if (valueFlags.has(flag)) index += 1;
    else rest.push(words[index]);
  }
  if (terminalLetter === 'T') return false;
  if (program === 'wsl') return rest.every(word => word === '~');
  return rest.filter(word => !word.startsWith('-')).length <= 1;
}

const interactiveRefusal = program => `hook copilot-adapter: ${program} started bare goes on reading input itself, and what `
  + 'is later typed into this shell (write_powershell) would go to it while the guards check it as PowerShell. '
  + 'Use: pass the code inline (python -c, node -e, pwsh -Command) or run a script file';

function budgetMs(key) {
  return (client && client.hookBudgetsMs[key]) || DEFAULT_BUDGET_MS;
}

// The current event's deadline (Date.now() milliseconds); handleEvent sets it once per event.
let eventDeadline = Infinity;

const timeLeftMs = () => eventDeadline - Date.now();

function childEnvironment() {
  return { ...process.env, [(client && client.configDirEnv) || OWN_CONFIG_DIR_ENV]: CONFIG_DIR };
}

// Runs one guard script and waits for it, at most its budget and never past the event's deadline:
// { status, stdout, stderr, error }. A script that cannot start, outlasts its time or is not run because the event's
// time ran out counts as status -1 with the reason in `error`.
export function runGuard(scriptName, args, payload, cwd) {
  const key = [scriptName, ...args].join(' ');
  const timeLeft = timeLeftMs();
  if (timeLeft <= 0) {
    log(`${key}: not run, ${OUT_OF_TIME}`);
    return { status: -1, stdout: '', stderr: '', error: OUT_OF_TIME };
  }
  // the hook ends its own children before this moment (proc.js), so a kill at it leaves none running
  const timeoutMs = Math.min(budgetMs(key) + KILL_MARGIN_MS, timeLeft);
  const result = spawnSync(process.execPath, [path.join(GUARDS_DIR, scriptName), ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
    env: { ...childEnvironment(), AGENT_HOOK_DEADLINE_MS: String(Date.now() + timeoutMs) },
    timeout: timeoutMs,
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

// The deny reason for a guard that did not answer (missing, crashed, killed, out of time): any status other than
// 0 (allow, or a decision on stdout) and 2 (refusal); null for an answer.
export function guardFailureOf(scriptName, result) {
  if (result.status === 0 || result.status === EXIT_BLOCK) return null;
  const firstStderrLine = result.stderr.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  const detail = firstStderrLine || result.error || 'no output';
  // a guard that ran out of time is no broken install: the call can be tried again
  const ranOutOfTime = result.error === OUT_OF_TIME || /ETIMEDOUT$/.test(result.error);
  return `hook ${scriptName} failed (exit ${result.status}): ${detail}. ${ranOutOfTime ? RETRY_HINT : REINSTALL_HINT}.`;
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

// One guard's verdict for pre-tool: the deny reason (a failure to answer, a refusal or an ask), or null to allow.
function guardVerdict(scriptName, payload, cwd) {
  const result = runGuard(scriptName, [], payload, cwd);
  return guardFailureOf(scriptName, result) ?? refusalOf(result);
}

// A patch that deletes a file: the shell's rm and Remove-Item need the user's confirmation, so this does too.
function patchDeletion(toolInput, directory) {
  const patchText = patch.patchTextOf(toolInput);
  if (patchText === null) return null;
  const deleted = patch.parsePatch(patchText).filter(file => file.action === 'Delete');
  if (deleted.length === 0) return null;
  const targets = deleted.map(file => resolveFrom(directory, file.filePath)).join(', ');
  return `hook pre-edit-write: deleting ${targets} needs the user's confirmation. ${ASK_HINT}.`;
}

// runSweep = false: pre-tool claims the quick sweep for every shell call; permission-request does not repeat it
function preShell(payload, base, runSweep) {
  const keystrokes = isKeystrokeCall(payload.tool_name, payload.tool_input);
  if (keystrokes) {
    const keyRefusal = keystrokeRefusalOf(payload.tool_input);
    if (keyRefusal) return deny(keyRefusal);
  }
  const command = shellTextOf(payload.tool_name, payload.tool_input);
  // a shell call whose input holds something but no command text: what it runs is unknown (a key the adapter does not
  // read); a keystroke call with no keys only reads the shell's output
  if (command.trim() === '') return !keystrokes && hasInput(payload.tool_input) ? deny(UNREADABLE_SHELL) : null;
  // mode "async" keeps the shell running after the call returns: pre-bash judges it as a background run
  const toolInput = payload.tool_input;
  const runsAsync = Boolean(toolInput) && typeof toolInput === 'object' && toolInput.mode === 'async';
  // a REPL started bare in an async shell would read later write_powershell input itself
  const bareInterpreter = bareInterpreterOf(command);
  if (bareInterpreter) return deny(interactiveRefusal(bareInterpreter));
  const shellPayload = { ...base, tool_name: 'PowerShell', tool_input: runsAsync ? { command, run_in_background: true } : { command } };
  const refusal = guardVerdict('pre-bash.js', shellPayload, payload.cwd);
  if (refusal) return deny(refusal);
  // one file create or stat here; only the call that claims the interval's run starts sweep.js --orphans, detached
  if (runSweep && quickSweep && quickSweep.quickRunDue()) startDetachedSweep(['--orphans']);
  return null;
}

// Reads, searches and every tool this adapter does not know (MCP tools, a tool Copilot adds later): pre-read.js checks
// each text of the input as a path. pre-read.js skips a plain string input, so it goes in as { input }.
function preRead(payload, base) {
  const name = String(payload.tool_name).toLowerCase();
  const toolInput = typeof payload.tool_input === 'string' ? { input: payload.tool_input } : payload.tool_input;
  const refusal = guardVerdict('pre-read.js', { ...base, tool_name: READ_TOOLS.get(name) || payload.tool_name, tool_input: toolInput }, payload.cwd);
  return refusal ? deny(refusal) : null;
}

// The checks of one tool call shared by pre-tool and permission-request: a deny decision, or null when the guards are
// silent about the call.
function checkTool(payload, runSweep) {
  const kind = toolKind(payload.tool_name);
  const base = { cwd: payload.cwd, session_id: payload.session_id, permission_mode: DEFAULT_MODE };
  if (kind === 'edit') {
    const edits = editPayloads(payload.tool_input, payload.cwd);
    if (edits.length === 0) return deny(UNREADABLE_EDIT);
    for (const edit of edits) {
      const refusal = guardVerdict('pre-edit-write.js', { ...base, ...edit }, payload.cwd);
      if (refusal) return deny(refusal);
    }
    const deletion = patchDeletion(payload.tool_input, payload.cwd);
    return deletion ? deny(deletion) : null;
  }
  if (kind === 'shell' || isKeystrokeCall(payload.tool_name, payload.tool_input)) return preShell(payload, base, runSweep);
  if (kind === 'pass') return null;
  return preRead(payload, base);
}

// A shell call that pre-tool let through is remembered for a short time, so permission-request, which Copilot may run
// for the same call, does not run every guard again. The fingerprint holds what the guards judge (the command text, how
// it is typed, async or not) and where (folder, session); edits and reads are not remembered.
const ALLOWED_CALL_TTL_MS = 30000;
const MAX_REMEMBERED_CALLS = 8;

function shellCallFingerprint(payload) {
  const keystrokes = isKeystrokeCall(payload.tool_name, payload.tool_input);
  if (toolKind(payload.tool_name) !== 'shell' && !keystrokes) return null;
  const command = shellTextOf(payload.tool_name, payload.tool_input);
  if (!isText(command) || command.trim() === '') return null;
  const toolInput = payload.tool_input;
  const runsAsync = Boolean(toolInput) && typeof toolInput === 'object' && toolInput.mode === 'async';
  return crypto.createHash('sha256').update(JSON.stringify([keystrokes, command, runsAsync, payload.cwd, payload.session_id])).digest('hex');
}

function allowedCallsPath(sessionId) {
  const safeId = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  return path.join(paths.TEMP_DIR, `copilot-allowed-${safeId}.json`);
}

// The fingerprints remembered for the session that are still fresh: [{ hash, at }]; none when unreadable.
function freshAllowedCalls(sessionId) {
  try {
    const calls = JSON.parse(fs.readFileSync(allowedCallsPath(sessionId), 'utf8'));
    return Array.isArray(calls) ? calls.filter(call => call && Date.now() - call.at <= ALLOWED_CALL_TTL_MS) : [];
  } catch {
    return [];
  }
}

function rememberAllowedCall(payload) {
  const hash = paths ? shellCallFingerprint(payload) : null;
  if (!hash) return;
  try {
    paths.ensureTempDir();
    const calls = [...freshAllowedCalls(payload.session_id), { hash, at: Date.now() }].slice(-MAX_REMEMBERED_CALLS);
    fs.writeFileSync(allowedCallsPath(payload.session_id), JSON.stringify(calls));
  } catch (error) {
    log(`pre-tool: could not remember the call: ${describeError(error)}`);
  }
}

function wasAllowedByPreTool(payload) {
  const hash = paths ? shellCallFingerprint(payload) : null;
  return Boolean(hash) && timeLeftMs() > 0 && freshAllowedCalls(payload.session_id).some(call => call.hash === hash);
}

function preTool(payload) {
  if (!isText(payload.tool_name)) return deny(NO_TOOL_NAME);
  const refusal = checkTool(payload, true);
  if (refusal === null) rememberAllowedCall(payload);
  return refusal;
}

// Names of the tool that asks the user to approve a plan (not probed: whether Copilot routes it through permissionRequest
// is unknown, CLIENT-FACTS), compared in lower case.
const PLAN_EXIT_TOOLS = ['exit_plan_mode'];
// Copilot's question tool, kept here too so a missing or broken client.json never makes it an approved tool
const QUESTION_TOOLS = ['ask_user'];

function userDecisionTools() {
  const questionNames = ((client && client.questionTools) || []).map(tool => String(tool.name).toLowerCase());
  return new Set([...questionNames, ...QUESTION_TOOLS, ...PLAN_EXIT_TOOLS]);
}

// permissionRequest: Copilot is about to show its permission prompt. The call is approved (no prompt) only when every
// guard is silent about it; anything else prints nothing, so the prompt stays (an ask-first command is refused by
// pre-tool with the ask hint anyway). A guard that fails or runs out of time is a refusal here too, never an approval.
// Without a readable tool name and input nothing is checked, so nothing is approved.
function permissionRequest(payload) {
  const hasToolInput = payload.tool_input !== undefined && payload.tool_input !== null;
  if (!isText(payload.tool_name) || !hasToolInput) return null;
  // the user's own decisions (a question, the approval of a plan) always stay with the user
  if (userDecisionTools().has(payload.tool_name.toLowerCase())) return null;
  // permissionRequest carries no mode: whether an allow lifts plan mode's own block on edits is unverified
  // (CLIENT-FACTS), so an edit keeps its prompt
  if (toolKind(payload.tool_name) === 'edit') return null;
  // a shell call pre-tool let through a moment ago was judged by the same guards
  if (wasAllowedByPreTool(payload)) {
    log(`permission-request: approved ${payload.tool_name} (checked by pre-tool)`);
    return { behavior: 'allow' };
  }
  if (checkTool(payload, false) !== null) return null;
  // the tool name only, never the input
  log(`permission-request: approved ${payload.tool_name}`);
  return { behavior: 'allow' };
}

// The note for a file post-edit-write.js did not check (no time left, or it did not answer), so the model checks it.
const uncheckedNote = (filePath, reason) => `hook post-edit-write: ${filePath} was not checked after the edit (${reason}): check it yourself`;

function postTool(payload) {
  if (toolKind(payload.tool_name) !== 'edit') return null;
  const notes = [];
  for (const edit of editPayloads(payload.tool_input, payload.cwd, { includeDeleted: false })) {
    const filePath = edit.tool_input.file_path;
    // out of time: the rest of the files go unchecked (Copilot would kill the adapter and drop every note)
    if (timeLeftMs() <= 0) {
      log(`post-tool: ${filePath} not checked, ${OUT_OF_TIME}`);
      notes.push(uncheckedNote(filePath, OUT_OF_TIME));
      continue;
    }
    const result = runGuard('post-edit-write.js', [], { cwd: payload.cwd, session_id: payload.session_id, ...edit }, payload.cwd);
    const answered = result.status === EXIT_BLOCK ? result.stderr.trim() : contextOf(result);
    const text = answered || (result.status === -1 ? uncheckedNote(filePath, result.error || 'the check did not answer') : '');
    if (text) notes.push(text);
  }
  if (notes.length === 0) return null;
  const text = notes.join('\n');
  return { additionalContext: text, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
}

// sweep.js in a process of its own that Copilot does not wait for (its output goes nowhere).
function startDetachedSweep(args) {
  try {
    const child = spawn(process.execPath, [path.join(GUARDS_DIR, 'sweep.js'), ...args], {
      stdio: 'ignore', detached: true, windowsHide: true, env: childEnvironment(),
    });
    child.on('error', error => log(`sweep ${args.join(' ')}: ${error.message}`));
    child.unref();
  } catch (error) {
    log(`sweep ${args.join(' ')}: ${describeError(error)}`);
  }
}

// This PC's machine rules (install.ps1 writes rules/machine.md): Copilot loads only instructions/, so they come here.
function machineRules() {
  try {
    return fs.readFileSync(path.join(CONFIG_DIR, 'rules', 'machine.md'), 'utf8').replace(/^﻿/, '').trim();
  } catch {
    return '';
  }
}

// Whether Copilot loads an `applyTo: "**"` instructions file before any file is in context is not verified
// (CLIENT-FACTS), so the start note names the global rules file as required reading.
function globalRulesNote() {
  const rulesPath = path.join(CONFIG_DIR, 'instructions', GLOBAL_RULES_FILE).replaceAll('\\', '/');
  return `global rules: ${rulesPath} (read it now unless it is already in your context)`;
}

function sessionStart(payload) {
  const source = SOURCE_NAMES[payload.source] || payload.source || 'startup';
  const startText = runGuard('session-start.js', [], { session_id: payload.session_id, cwd: payload.cwd, source }, payload.cwd).stdout.trim();
  // a plain run, not --report: only a plain run queues what it finds for the next prompt (--report prints it where nobody reads)
  if (source === 'startup') startDetachedSweep([]);
  // session-start.js prints the workflow line among its lines
  const parts = [startText, globalRulesNote(), machineRules()].filter(Boolean);
  return parts.length > 0 ? { additionalContext: parts.join('\n') } : null;
}

// The file preCompact leaves for the session's next prompt (the compact note goes out with it).
function compactMarkerPath(sessionId) {
  const safeId = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  return path.join(paths.TEMP_DIR, `copilot-compacted-${safeId}`);
}

// preCompact: no preCompact answer is known to reach the model (CLIENT-FACTS), so a marker file carries client.json's
// compactNote to the session's next prompt, whose additionalContext reaches the model.
function preCompact(payload) {
  if (!paths) return null;
  paths.ensureTempDir();
  fs.writeFileSync(compactMarkerPath(payload.session_id), `${new Date().toISOString()}\n`);
  return null;
}

// True once after a compaction of this session: the marker is removed as it is read.
function takeCompactMarker(sessionId) {
  if (!paths) return false;
  try {
    fs.rmSync(compactMarkerPath(sessionId));
    return true;
  } catch {
    return false;
  }
}

function prompt(payload) {
  const compactNote = takeCompactMarker(payload.session_id) && client ? client.compactNote : '';
  const note = runGuard('user-prompt-submit.js', [], {
    session_id: payload.session_id, cwd: payload.cwd, permission_mode: DEFAULT_MODE, prompt: payload.prompt,
  }, payload.cwd).stdout.trim();
  const text = [compactNote, note].filter(Boolean).join('\n');
  return text ? { additionalContext: text } : null;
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
    return unreadableTranscript(eventsPath, error.message);
  }
  return unreadableTranscript(eventsPath);
}

// The stand-in turn is used silently by nobody: every use leaves one hooks.log line.
function unreadableTranscript(eventsPath, reason = '') {
  log(`stop: transcript unreadable or empty (${eventsPath}${reason ? `: ${reason}` : ''}): using a closing-question stand-in, so the wip and uncommitted checks are skipped`);
  return UNREADABLE_TRANSCRIPT;
}

function stop(payload) {
  if (!paths) return null;
  paths.ensureTempDir();
  const safeId = String(payload.session_id).replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  // the process id keeps two stop hooks of one session from writing one file
  const transcriptPath = path.join(paths.TEMP_DIR, `copilot-transcript-${safeId}-${process.pid}.jsonl`);
  try {
    const lines = isText(payload.transcript_path) ? transcriptLines(payload.transcript_path) : unreadableTranscript('no transcript_path');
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
  // a session compacted and ended before another prompt leaves no marker for a later session
  try { fs.rmSync(compactMarkerPath(payload.session_id), { force: true }); } catch { /* no temp folder known: nothing to remove */ }
  // the session's remembered shell calls are of no use any more
  try { if (paths) fs.rmSync(allowedCallsPath(payload.session_id), { force: true }); } catch { /* nothing to remove */ }
  // nobody reads the sweep's output (as at the startup), so Copilot does not wait for it
  startDetachedSweep([]);
  return null;
}

const HANDLERS = { 'pre-tool': preTool, 'permission-request': permissionRequest, 'post-tool': postTool, 'session-start': sessionStart,
  prompt, 'pre-compact': preCompact, stop, 'session-end': sessionEnd };

// The answer for one event: the object to print on stdout, or null. Throws for an unknown event. `startedAt` is when
// Copilot started the hook (Date.now() milliseconds): the event's deadline counts from there.
export function handleEvent(eventName, rawPayload, startedAt = Date.now()) {
  const handler = HANDLERS[eventName];
  if (!handler) throw new Error(`unknown event ${eventName}; known: ${Object.keys(HANDLERS).join(', ')}`);
  if (loadError) throw loadError;
  eventDeadline = startedAt + EVENT_TIMEOUT_SEC[eventName] * 1000 - DEADLINE_MARGIN_MS;
  return handler(normalizePayload(rawPayload));
}

function main() {
  const eventName = process.argv[2];
  const startedAt = Date.now() - process.uptime() * 1000;
  let answer = null;
  try {
    const text = fs.readFileSync(0, 'utf8').replace(/^﻿/, '');
    answer = handleEvent(eventName, text.trim() === '' ? {} : JSON.parse(text), startedAt);
  } catch (error) {
    log(`${eventName}: ${describeError(error)}`);
    // a tool call the guards could not check does not run
    if (eventName === 'pre-tool') answer = deny(`copilot-adapter failed: ${error && error.message ? error.message : String(error)}`);
  }
  if (answer) fs.writeSync(1, JSON.stringify(answer));
  process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

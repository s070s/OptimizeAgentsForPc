// GitHub Copilot CLI hook adapter: hooks/optimize-agents.json runs `<node> <config dir>/hooks/copilot-adapter.mjs <event>`
// (install.ps1 fills in the node executable's full path)
// for each hook event, and this file hands the payload to the guard scripts in hooks/cc/ (the decision code every
// client shares, unchanged), then turns their answer into what Copilot understands (docs/CLIENT-FACTS.md, Copilot):
//   pre-tool     PreToolUse (Claude-shaped payload: tool_name Bash/Read/Edit/Grep/Glob, tool_input). Shell commands go
//                to pre-bash.js (then sweep.js --quick); the keys write_powershell (or any tool whose input names a
//                shell id) types are turned into text first, and keys that edit the line, a line left without Enter
//                and a command that starts a REPL (python, node, pwsh without -Command) are refused, since what is
//                later typed into it cannot be checked as PowerShell. Edits go to pre-edit-write.js (one payload per
//                file; an Edit may carry a whole patch text, and a patch that deletes a file is refused as rm is);
//                reads, searches and every other tool (MCP tools included) but ask_user and report_intent go to
//                pre-read.js. A refusal (exit 2 +
//                stderr, or a deny decision) becomes stdout {"permissionDecision":"deny","permissionDecisionReason":...} with exit 0:
//                Copilot does not forward the stderr of an exit 2 to the model. An "ask" becomes a deny with a hint,
//                since Copilot cannot show a hook's question (in -p and autopilot an ask is a deny anyway).
//   post-tool    PostToolUse of an edit: post-edit-write.js; its report goes back as additionalContext.
//   session-start  SessionStart: session-start.js, the workflow line and this PC's rules/machine.md as
//                {"additionalContext":...}; a startup also starts sweep.js --report in a process of its own.
//   prompt       UserPromptSubmit: user-prompt-submit.js's note as {"additionalContext":...}, after a compaction with
//                client.json's compactNote first.
//   pre-compact  preCompact: leaves a marker for the session's next prompt (no preCompact answer is known to
//                reach the model).
//   stop         Stop: stop.js on the session's events.jsonl turned into the transcript shape stop.js reads; a refusal
//                becomes {"decision":"block","reason":...}, which makes Copilot continue the turn.
//   session-end  sessionEnd: sweep.js.
// camelCase payloads (sessionId, toolName, toolArgs) are read too. pre-tool fails closed: a guard script that is
// missing, crashes (any exit code but 0 and 2) or runs out of time, and any failure of this adapter, become a deny; the
// refusing guard scripts also refuse on an internal error themselves (exit 2). Every other event fails open
// (exit 0, no output, a line in the hooks.log of the client's temp folder), as its guard scripts do; a missing or
// invalid hooks/cc/client.json makes the guard scripts themselves refuse, and that refusal is passed on. Each event
// has one deadline (its timeoutSec in optimize-agents.hooks.json less DEADLINE_MARGIN_MS); each guard gets the time
// left, so Copilot never kills the adapter before it answers.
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
// timeoutSec of each event in optimize-agents.hooks.json (the adapter test keeps the two equal)
export const EVENT_TIMEOUT_SEC = { 'session-start': 45, prompt: 15, 'pre-tool': 30, 'post-tool': 75, 'pre-compact': 15, stop: 30,
  'session-end': 75 };
// time kept back from each event's timeout for node's start, the answer and Copilot's own overhead
const DEADLINE_MARGIN_MS = 3000;
const REINSTALL_HINT = 'Use: reinstall this client (install.ps1 -Clients copilot)';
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
// Programs that read their own input after they start (a REPL or an interactive shell): text later typed into the
// shell goes to them, and the guards would check it as PowerShell. Per program: runFlags make it run given code and
// exit, interactiveFlags keep it reading input anyway, minWords is how many plain words (a script, a host and command)
// make it run and exit (Infinity: none do), valueFlags take the next word as their value, replWords are subcommands
// that start a REPL; wordFlags: flags are words that may be shortened (PowerShell), slashFlags: /c style (cmd).
const INFO_FLAGS = new Set(['-v', '-V', '--version', '-version', '-h', '--help', '-help', '-?', '/?']);
const POWERSHELL_RULES = {
  runFlags: ['-c', '-command', '-f', '-file', '-e', '-encodedcommand', '-ec', '-commandwithargs', '-cwa'],
  interactiveFlags: ['-noexit', '-noe'],
  valueFlags: ['-executionpolicy', '-ep', '-ex', '-workingdirectory', '-wd', '-outputformat', '-of', '-o', '-inputformat', '-if', '-in',
    '-windowstyle', '-w', '-configurationname', '-settingsfile', '-custompipename'],
  minWords: 1,
  wordFlags: true,
};
const INTERPRETERS = {
  python: { runFlags: ['-c', '-m'], interactiveFlags: ['-i'], minWords: 1 },
  node: { runFlags: ['-e', '--eval', '-p', '--print', '--test', '--check', '-c'], interactiveFlags: ['-i', '--interactive'], minWords: 1 },
  deno: { runFlags: [], interactiveFlags: [], minWords: 1, replWords: ['repl'] },
  bun: { runFlags: [], interactiveFlags: [], minWords: 0, replWords: ['repl'] },
  // a plain word is pwsh's script (-File) and Windows PowerShell's command (-Command): either runs and exits
  pwsh: POWERSHELL_RULES,
  powershell: POWERSHELL_RULES,
  cmd: { runFlags: ['/c', '/r'], interactiveFlags: ['/k'], minWords: Infinity, slashFlags: true },
  bash: { runFlags: ['-c'], interactiveFlags: ['-i'], minWords: 1 },
  wsl: { runFlags: ['-e', '--exec', '--', '-l', '--list', '--status', '--shutdown', '--install', '--update'], interactiveFlags: [], minWords: 1 },
  ruby: { runFlags: ['-e'], interactiveFlags: [], minWords: 1 },
  irb: { runFlags: [], interactiveFlags: [], minWords: Infinity },
  perl: { runFlags: ['-e', '-E'], interactiveFlags: [], minWords: 1 },
  lua: { runFlags: ['-e'], interactiveFlags: ['-i'], minWords: 1 },
  julia: { runFlags: ['-e', '-E', '--eval'], interactiveFlags: ['-i'], minWords: 1 },
  ghci: { runFlags: ['-e'], interactiveFlags: [], minWords: Infinity },
  ssh: { runFlags: [], interactiveFlags: [], minWords: 2, valueFlags: ['-p', '-i', '-l', '-o', '-J', '-F'] },
  psql: { runFlags: ['-c', '--command', '-f', '--file', '-l', '--list'], interactiveFlags: [], minWords: Infinity },
  mysql: { runFlags: ['-e', '--execute'], interactiveFlags: [], minWords: Infinity },
  sqlite3: { runFlags: [], interactiveFlags: [], minWords: 2 },
};
const INTERPRETER_ALIASES = { python3: 'python', py: 'python', sh: 'bash', zsh: 'bash' };
const PROGRAM_EXTENSION = /\.(exe|cmd|bat)$/i;
// PowerShell's statement and block boundaries (outside quotes): each piece starts a command of its own
const SEGMENT_BREAK = new Set([';', '|', '{', '}', '(', ')', '\n', '\r']);
const LINE_CONTINUATION = new Set(['`', '\\']);
const EDIT_TOOLS = new Set(['edit', 'create', 'write', 'multiedit', 'str_replace', 'str_replace_editor', 'apply_patch', 'notebookedit']);
const READ_TOOLS = new Map([['read', 'Read'], ['view', 'Read'], ['glob', 'Glob'], ['grep', 'Grep'], ['search', 'Grep'],
  ['rg', 'Grep'], ['ls', 'List'], ['list', 'List']]);
// Copilot's tools that take only question or intent text and touch no file; every other tool that is no shell or edit
// tool (MCP tools, a tool Copilot adds later) goes to pre-read.js with its input.
const PASS_TOOLS = new Set(['ask_user', 'report_intent']);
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

// True for a call that types keys into a running shell: a write_* shell tool, or any tool whose input names a shell id
// and carries text for it.
export function isKeystrokeCall(toolName, toolInput) {
  const name = String(toolName || '').toLowerCase();
  if (SHELL_TOOL.test(name) && KEYSTROKE_TOOL.test(name)) return true;
  if (!toolInput || typeof toolInput !== 'object') return false;
  return SHELL_ID_FIELDS.some(field => hasValue(toolInput[field])) && KEY_TEXT_FIELDS.some(field => toolInput[field] !== undefined);
}

// The keys a keystroke call types: its first text field ('' when it has none); null when that field is no text.
function keystrokeTextOf(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return '';
  const field = KEY_TEXT_FIELDS.find(name => toolInput[name] !== undefined && toolInput[name] !== null);
  if (field === undefined) return '';
  return typeof toolInput[field] === 'string' ? toolInput[field] : null;
}

// Why the keys of a keystroke call cannot be checked as the command the shell runs, or null when they can.
export function keystrokeRefusalOf(toolInput) {
  const text = keystrokeTextOf(toolInput);
  if (text === null) return UNREADABLE_KEYS_REFUSAL;
  if (LINE_EDIT_KEY.test(text)) return LINE_EDIT_REFUSAL;
  const pendingText = text.replace(ENTER_KEY, '\n').split(LINE_BREAK).pop();
  return pendingText.trim() === '' ? null : PARTIAL_LINE_REFUSAL;
}

// The command text the shell sees from a tool's input: for a keystroke call {enter} becomes a newline; null when its
// keys cannot be checked (keystrokeRefusalOf says why).
export function shellTextOf(toolName, toolInput) {
  if (!isKeystrokeCall(toolName, toolInput)) return shellCommandOf(toolInput);
  if (keystrokeRefusalOf(toolInput) !== null) return null;
  return keystrokeTextOf(toolInput).replace(ENTER_KEY, '\n');
}

// A PowerShell command text cut at statement and block boundaries outside quotes: [{ words, piped }], where the words
// have their quotes removed and piped tells that the piece reads the pipe before it ("x" | python).
export function commandPieces(command) {
  const pieces = [];
  let words = [];
  let word = '';
  let quote = '';
  let piped = false;
  const endWord = () => {
    if (word !== '') words.push(word);
    word = '';
  };
  const endPiece = separator => {
    endWord();
    const isEmpty = words.length === 0;
    if (!isEmpty) pieces.push({ words, piped });
    words = [];
    // a pipe at a line's end carries on to the next line
    piped = separator === '|' || (isEmpty && piped && (separator === '\n' || separator === '\r'));
  };
  for (const character of String(command).replace(/\r\n/g, '\n')) {
    if ((character === '\n' || character === '\r') && !quote && LINE_CONTINUATION.has(word)) {
      // a line that ends with ` (PowerShell) or \ (sh) goes on in the next line
      word = '';
    } else if (quote) {
      if (character === quote) quote = '';
      else word += character;
    } else if (character === '\'' || character === '"') {
      quote = character;
    } else if (SEGMENT_BREAK.has(character) || character === '&') {
      // && and || end a piece; a lone & is the call operator, which starts one
      endPiece(character);
    } else if (/\s/.test(character)) {
      endWord();
    } else {
      word += character;
    }
  }
  endPiece('');
  return pieces;
}

// A program's flags as the forms its rules list: -lc is -l and -c (not for PowerShell's word flags), up to a flag that
// takes the rest as its value (-mpip is -m pip); cmd's /cgit is /c.
// Short flags keep their case (python -I is no -i); PowerShell's and cmd's flags are compared in lower case.
function flagForms(rules, word) {
  if (rules.slashFlags) return [word.toLowerCase().replace(/^\/+/, '/').slice(0, 2)];
  if (rules.wordFlags) return [word.toLowerCase()];
  if (!/^-[a-z]{2,}/i.test(word)) return [word];
  const forms = [];
  for (const letter of word.slice(1)) {
    const form = `-${letter}`;
    forms.push(form);
    if (rules.runFlags.includes(form) || (rules.valueFlags || []).includes(form) || !/[a-z]/i.test(letter)) break;
  }
  return forms;
}

// True when one of the flags is in the list; PowerShell also takes a flag's start (-Comm for -Command).
function hasFlag(rules, flags, list) {
  return flags.some(flag => list.includes(flag) || (rules.wordFlags && flag.length >= 3 && list.some(name => name.startsWith(flag))));
}

// A piece's arguments as { flags, plainWords }; the value after a flag in valueFlags is neither.
function argumentsOf(rules, argumentWords) {
  const isFlag = word => word.startsWith('-') || (rules.slashFlags === true && word.startsWith('/'));
  const flags = [];
  const plainWords = [];
  for (let index = 0; index < argumentWords.length; index += 1) {
    const word = argumentWords[index];
    if (!isFlag(word)) {
      plainWords.push(word);
      continue;
    }
    const forms = flagForms(rules, word);
    flags.push(...forms);
    if (rules.valueFlags && !/[=:]/.test(word) && hasFlag(rules, forms, rules.valueFlags)) index += 1;
  }
  return { flags, plainWords };
}

// The interpreter one piece starts and leaves reading its own input, or null. Its input read from the pipe before
// it or a redirection (<, <<, <<<) is no input typed later.
function interactiveProgramOf(piece) {
  if (piece.piped) return null;
  const programWord = piece.words[0];
  const baseName = programWord.split(/[\\/]/).pop().toLowerCase().replace(PROGRAM_EXTENSION, '');
  const program = INTERPRETER_ALIASES[baseName] || baseName;
  const rules = Object.hasOwn(INTERPRETERS, program) ? INTERPRETERS[program] : null;
  if (!rules) return null;
  // PowerShell reads an en dash, em dash or horizontal bar before a flag as a hyphen
  const argumentWords = piece.words.slice(1).map(word => word.replace(/^[–—―]/, '-'));
  if (argumentWords.some(word => word.startsWith('<'))) return null;
  const { flags, plainWords } = argumentsOf(rules, argumentWords);
  if (hasFlag(rules, flags, rules.interactiveFlags)) return programWord;
  if (hasFlag(rules, flags, rules.runFlags) || argumentWords.some(word => INFO_FLAGS.has(word))) return null;
  if (rules.replWords && rules.replWords.includes(String(plainWords[0]).toLowerCase())) return programWord;
  return plainWords.length >= rules.minWords ? null : programWord;
}

// The first interpreter a command starts that goes on reading input itself (python, node, pwsh without -Command, ...),
// or null.
export function interactiveProgramIn(command) {
  for (const piece of commandPieces(command)) {
    const program = interactiveProgramOf(piece);
    if (program) return program;
  }
  return null;
}

const interactiveRefusal = program => `hook copilot-adapter: ${program} here goes on reading input itself, and what is later `
  + 'typed into this shell (write_powershell) would go to it while the guards check it as PowerShell. '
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
  const result = spawnSync(process.execPath, [path.join(GUARDS_DIR, scriptName), ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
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

// The deny reason for a guard that did not answer (missing, crashed, killed, out of time): any status other than
// 0 (allow, or a decision on stdout) and 2 (refusal); null for an answer.
export function guardFailureOf(scriptName, result) {
  if (result.status === 0 || result.status === EXIT_BLOCK) return null;
  const firstStderrLine = result.stderr.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  const detail = firstStderrLine || result.error || 'no output';
  return `hook ${scriptName} failed (exit ${result.status}): ${detail}. ${REINSTALL_HINT}.`;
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
  const patchText = patchTextOf(toolInput);
  if (patchText === null) return null;
  const deleted = parsePatch(patchText).find(file => file.action === 'Delete');
  if (!deleted) return null;
  return `hook pre-edit-write: deleting ${resolveFrom(directory, deleted.filePath)} needs the user's confirmation. ${ASK_HINT}.`;
}

function preShell(payload, base) {
  const keystrokes = isKeystrokeCall(payload.tool_name, payload.tool_input);
  if (keystrokes) {
    const keyRefusal = keystrokeRefusalOf(payload.tool_input);
    if (keyRefusal) return deny(keyRefusal);
  }
  const command = shellTextOf(payload.tool_name, payload.tool_input);
  if (command.trim() === '') return null;
  // a REPL started by a call (or typed into a running shell) would read later write_powershell input itself
  const interactiveProgram = interactiveProgramIn(command);
  if (interactiveProgram) return deny(interactiveRefusal(interactiveProgram));
  // mode "async" keeps the shell running after the call returns: pre-bash judges it as a background run
  const toolInput = payload.tool_input;
  const runsAsync = Boolean(toolInput) && typeof toolInput === 'object' && toolInput.mode === 'async';
  const shellPayload = { ...base, tool_name: 'PowerShell', tool_input: runsAsync ? { command, run_in_background: true } : { command } };
  const refusal = guardVerdict('pre-bash.js', shellPayload, payload.cwd);
  if (refusal) return deny(refusal);
  runGuard('sweep.js', ['--quick'], shellPayload, payload.cwd);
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

function preTool(payload) {
  const kind = toolKind(payload.tool_name);
  const base = { cwd: payload.cwd, session_id: payload.session_id, permission_mode: DEFAULT_MODE };
  if (kind === 'edit') {
    for (const edit of editPayloads(payload.tool_input, payload.cwd)) {
      const refusal = guardVerdict('pre-edit-write.js', { ...base, ...edit }, payload.cwd);
      if (refusal) return deny(refusal);
    }
    const deletion = patchDeletion(payload.tool_input, payload.cwd);
    return deletion ? deny(deletion) : null;
  }
  if (kind === 'shell' || isKeystrokeCall(payload.tool_name, payload.tool_input)) return preShell(payload, base);
  if (kind === 'pass') return null;
  return preRead(payload, base);
}

function postTool(payload) {
  if (toolKind(payload.tool_name) !== 'edit') return null;
  const notes = [];
  for (const edit of editPayloads(payload.tool_input, payload.cwd, { includeDeleted: false })) {
    // out of time: the rest of the files go unchecked (Copilot would kill the adapter and drop every note)
    if (timeLeftMs() <= 0) {
      log(`post-tool: ${edit.tool_input.file_path} not checked, ${OUT_OF_TIME}`);
      break;
    }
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
  // session-start.js prints the workflow line among its lines
  const parts = [startText, machineRules()].filter(Boolean);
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
  const transcriptPath = path.join(paths.TEMP_DIR, `copilot-transcript-${safeId}.jsonl`);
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
  runGuard('sweep.js', [], { session_id: payload.session_id, cwd: payload.cwd }, payload.cwd);
  return null;
}

const HANDLERS = { 'pre-tool': preTool, 'post-tool': postTool, 'session-start': sessionStart, prompt, 'pre-compact': preCompact, stop,
  'session-end': sessionEnd };

// The answer for one event: the object to print on stdout, or null. Throws for an unknown event. `startedAt` is when
// Copilot started the hook (Date.now() milliseconds): the event's deadline counts from there.
export function handleEvent(eventName, rawPayload, startedAt = Date.now()) {
  const handler = HANDLERS[eventName];
  if (!handler) throw new Error(`unknown event ${eventName}; known: ${Object.keys(HANDLERS).join(', ')}`);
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

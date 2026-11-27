// OpenAI Codex CLI hook adapter: hooks.json runs `node '<config dir>/hooks/codex-adapter.mjs' <event>` (Codex starts
// each hook command with `pwsh -NoProfile -Command`) and this file hands the payload to the guard scripts in hooks/cc/
// (the decision code every client shares, unchanged), then turns their answer into what Codex understands
// (docs/CLIENT-FACTS.md, Codex):
//   pre-tool       PreToolUse. The shell tool (tool_name "Bash", tool_input.command = the PowerShell script) goes to
//                  pre-bash.js as a PowerShell command (then the quick sweep's throttle, see preShell), run from its workdir when the input
//                  names one (after pre-read.js checked another folder than the session's); a shell other than
//                  PowerShell, an apply_patch through the shell whose patch is not in the command or sits in an expanding
//                  string with $ or a backtick (apply_patch as a word of rg, grep or git log/show/commit is no call),
//                  and js_repl (code no guard reads) are refused;
//                  apply_patch (tool_input.command = the patch text) goes to pre-edit-write.js once per patched file;
//                  the read tools, MCP tools and any tool this file does not know go to pre-read.js with their input as
//                  it is (every text checked as a path; the file tools grep_files, list_dir and read_file under the
//                  names Grep, List and Read, so a search without a path is checked as one of the working directory);
//                  Codex's own plan and agent tools pass; a call without a
//                  tool_name is refused. A refusal
//                  becomes stdout {"hookSpecificOutput":{"permissionDecision":"deny",...}} with exit 0 (Codex's pwsh
//                  wrapper turns exit 2 into 1). Codex has no "ask" answer for hooks (it would run the command), so an
//                  ask is left to Codex only when one of the prompt rules in rules/optimize-agents.rules covers the
//                  command (codex-asks.mjs); any other form is refused with a hint. An adapter failure refuses too
//                  (a module that cannot load, an edit with no file path, a shell call with no command text), and
//                  hooks.json's pre-tool command prints a refusal itself when node fails to run this file. A guard that is
//                  missing, crashes or is not run because the event's time (the hook timeout minus a margin) ran out refuses
//                  too; so does a patch that deletes a file and every tty shell call (its later write_stdin text would
//                  get no prompt rule); write_stdin text is checked like a command, whole lines only, and every ask refused.
//                  The probed shell payload holds only command: workdir, shell and tty (exec_command's fields) are
//                  checked when Codex sends them (docs/CLIENT-FACTS.md, Codex).
//   permission-request  PermissionRequest (Codex is about to ask for approval): answers {"decision":{"behavior":"allow"}}
//                  (no prompt) only when the guards are silent about the call (pre-bash allows a shell command, no ask
//                  and no refusal; an edit passes outside plan mode; pre-read passes any other tool); else it prints
//                  nothing and Codex's prompt stays. It fails silent, so the prompt stays when the adapter fails.
//   post-tool      PostToolUse of apply_patch: post-edit-write.js per file, all within the hook's timeout minus a
//                  margin; its report goes back as additionalContext, with a line for each file it had no time for.
//   session-start  SessionStart: plain text into the context: the "guards: active" line, session-start.js and the
//                  workflow line; a startup also starts sweep.js in a process of its own.
//   prompt         UserPromptSubmit: user-prompt-submit.js's note as additionalContext, after a compaction with
//                  client.json's compactNote first.
//   pre-compact    PreCompact: leaves a marker for the session's next prompt (no PreCompact answer is known to reach
//                  the model; whether Codex fires it is not probed: docs/CLIENT-FACTS.md, Codex).
//   stop           Stop: stop.js on a transcript made of last_assistant_message; a refusal becomes
//                  {"decision":"block","reason":...}, which makes Codex continue the turn.
//   session-end    SessionEnd (Codex waits at most 3 s): sweep.js in a process of its own; a compaction marker no
//                  prompt took is removed.
// The other events fail open when they fail (exit 0, no output, a line in the hooks.log of the client's temp folder),
// as their guard scripts do; the refusing guard scripts (pre-bash, pre-read, pre-edit-write) refuse on an internal
// error themselves (exit 2), and verdictOf turns any other exit code into a deny. A missing or invalid hooks/cc/client.json makes the guard scripts themselves refuse.
// hooks.json runs post-tool only for the edit tools (its matcher); pre-tool runs for every tool, so a tool this file
// does not know is still checked.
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
// timeouts of the PreToolUse, PermissionRequest and PostToolUse hooks in codex-hooks.json (the adapter test keeps them equal); the
// deadline of an event's guards is its timeout minus a margin for node's start and Codex's own overhead
export const PRE_TOOL_TIMEOUT_SEC = 30;
export const POST_TOOL_TIMEOUT_SEC = 75;
export const PERMISSION_REQUEST_TIMEOUT_SEC = 30;
const EVENT_TIMEOUTS_SEC = { 'pre-tool': PRE_TOOL_TIMEOUT_SEC, 'permission-request': PERMISSION_REQUEST_TIMEOUT_SEC, 'post-tool': POST_TOOL_TIMEOUT_SEC };
const DEADLINE_MARGIN_MS = 3000;
const OUT_OF_TIME = "the hook event's time ran out";
// what the model can do about a guard that did not answer: after a time-out run the call again, else tell the user
const RETRY_HINT = 'Use: run the call again; if it repeats, split the call';
const REINSTALL_HINT = 'Use: tell the user (a guard script is missing or broken: install.ps1 -Clients codex reinstalls it)';
const DEFAULT_BUDGET_MS = 10000;
const DEFAULT_MODE = 'default';
// Codex sends Claude's permission mode names; anything else is read as the default mode. bypassPermissions is read
// as the default too: Codex reports it for the danger-full-access sandbox, which says nothing about approvals, so an
// ask-first command no prompt rule covers is refused in every mode (docs/CLIENT-FACTS.md, Codex).
const PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'dontAsk']);
const CONFIRMATION_SUFFIX = / \(skipped in Bypass permissions mode\)$/;
export const ACTIVE_LINE = 'guards: active (OptimizeAgentsForPc hooks for Codex)';
export const ASK_HINT = 'Codex asks before an ask-first command only when it runs as a plain top-level command spelled as '
  + `in ${RULES_FILE_NAME} (words of letters, digits and _ . / - : = only, commands joined only by ;; no `
  + 'variables, quotes, wildcards, redirects, backslashes, wrappers, && || | or line breaks), so this form was not run. Use: that plain form on its own, so '
  + 'Codex asks the user; or ask the user in chat and let them run it';
// A plain command no prompt rule starts like (rsync --delete, robocopy /MIR, node land.mjs): its plain form is refused
// again, so the hint sends the agent to the user at once.
export const NO_RULE_HINT = `no Codex prompt rule (${RULES_FILE_NAME}) covers this command in any spelling, so it was not run. Use: ask the user in chat and let them run it`;
const SHELL_TOOLS = new Set(['bash', 'shell', 'shell_command', 'local_shell', 'exec_command', 'unified_exec', 'container.exec', 'powershell',
  'pwsh', 'write_stdin']);
// write_stdin types its chars into a running tty session: only plain text and line breaks can be checked as a command
const STDIN_TOOL = 'write_stdin';
// where write_stdin's text may be (chars is Codex's name: docs/CLIENT-FACTS.md, Codex), and its fields that hold none
const STDIN_TEXT_FIELDS = ['chars', 'input', 'text'];
const STDIN_KNOWN_FIELDS = new Set([...STDIN_TEXT_FIELDS, 'session_id', 'yield_time_ms', 'max_output_tokens']);
const UNCHECKABLE_INPUT = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;
export const EDIT_TOOLS = new Set(['apply_patch', 'edit', 'write']);
// tools that run code no guard reads (js_repl: JavaScript in a node process with file and process access)
const CODE_TOOLS = new Set(['js_repl']);
// Codex's own tools that take plan or agent text and touch no file; every other tool (read_file, view_image, MCP
// tools, a tool Codex adds later) goes to pre-read.js
const PASS_TOOLS = new Set(['update_plan', 'spawn_agent', 'send_input', 'wait', 'wait_agent', 'close_agent', 'resume_agent',
  'request_user_input', 'web_search', 'js_repl_reset']);
// the shells whose scripts pre-bash reads: client.json's shellDialect is powershell
const POWERSHELL_NAMES = new Set(['pwsh', 'powershell']);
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
    raw_permission_mode: typeof input.permission_mode === 'string' ? input.permission_mode : '',
    source: firstText(input.source) || 'startup',
    prompt: firstText(input.prompt) || '',
    last_assistant_message: typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '',
    stop_hook_active: input.stop_hook_active === true,
  };
}

// The kind of guard a tool needs: 'shell', 'edit', 'code' (refused), 'pass' (none), 'read' (any other tool) or null
// (no tool name).
export function toolKind(toolName) {
  const name = String(toolName || '').trim().toLowerCase();
  if (name === '') return null;
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (CODE_TOOLS.has(name)) return 'code';
  if (PASS_TOOLS.has(name)) return 'pass';
  return 'read';
}

// The folder a shell call runs in: its workdir (relative to the session's folder), else the session's folder.
export function shellDirectory(toolInput, cwd) {
  const workdir = toolInput && typeof toolInput === 'object' ? firstText(toolInput.workdir) : undefined;
  return workdir ? path.resolve(cwd, workdir) : cwd;
}

// True when two paths name the same folder: Windows compares paths without regard to letter case.
export const isSameFolder = (first, second) => path.resolve(first).toLowerCase() === path.resolve(second).toLowerCase();

// True when a shell call runs PowerShell: no shell field, or a pwsh or powershell program (a path to it too).
export function runsPowerShell(toolInput) {
  const shell = toolInput && typeof toolInput === 'object' ? toolInput.shell : undefined;
  if (shell === undefined || shell === null || shell === '') return true;
  if (typeof shell !== 'string') return false;
  const program = path.win32.basename(shell.trim().replace(/^["']|["']$/g, '')).toLowerCase().replace(/\.exe$/, '');
  return POWERSHELL_NAMES.has(program);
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

// The text write_stdin types: chars (Codex's name), else input or text (a renamed field); undefined when none is set.
const stdinTextOf = toolInput => (toolInput && typeof toolInput === 'object'
  ? STDIN_TEXT_FIELDS.map(name => toolInput[name]).find(value => value !== undefined && value !== null) : undefined);

// True when a write_stdin call carries a field that is neither a text the adapter reads nor one of Codex's own
// non-text fields: its text may be there, under a name no guard reads.
const hasUnreadStdinField = toolInput => Boolean(toolInput) && typeof toolInput === 'object'
  && Object.entries(toolInput).some(([name, value]) => !STDIN_KNOWN_FIELDS.has(name) && hasInput(value));

// The text a shell tool runs: for write_stdin the chars (line breaks separate commands); null when the chars hold a
// control key (Ctrl-C, Tab, Escape ...), which would make the shell run other text than the hook checks, are no text,
// or are missing while another field carries something.
export function shellTextOf(toolName, toolInput) {
  if (String(toolName || '').toLowerCase() !== STDIN_TOOL) return shellCommandOf(toolInput);
  const chars = stdinTextOf(toolInput);
  if (chars === undefined) return hasUnreadStdinField(toolInput) ? null : '';
  if (typeof chars !== 'string') return null;
  return UNCHECKABLE_INPUT.test(chars) ? null : chars.replace(/\r\n?/g, '\n');
}

const isListCommand = toolInput => Boolean(toolInput) && typeof toolInput === 'object' && Array.isArray(toolInput.command ?? toolInput.cmd);

// The deadline of the event's guards (Date.now() milliseconds); handleEvent sets it for pre-tool, permission-request and post-tool.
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
  // the hook ends its own children before this moment (proc.js), so a kill at it leaves none running
  const timeoutMs = Math.min(budgetMs(key) + KILL_MARGIN_MS, timeLeft);
  const result = spawnSync(process.execPath, [path.join(GUARDS_DIR, scriptName), ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd: workingDirectory(cwd),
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
    // status -1: not started, killed or not run for lack of time; any other status: the script failed
    const hint = result.status === -1 ? RETRY_HINT : REINSTALL_HINT;
    return { kind: 'deny', reason: `hook ${scriptName.replace(/\.js$/, '')}: did not answer (${why}), so the call was not run. ${hint}` };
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
  const hasNoRule = !spelling && prefixes.length > 0 && asks.scriptCommands(command) && !asks.startsLikeRule(command, prefixes);
  const hint = hasNoRule ? NO_RULE_HINT : ASK_HINT;
  return deny(`hook pre-bash: ${reason}${caseHint}. ${hint}.`);
}

const UNREADABLE_EDIT = 'the Codex guard adapter found no file path in this edit (no "*** Add/Update/Delete File:" line '
  + 'and no file_path), so it was not run: write the patch with one such header line per file';
// Any tty program can read later write_stdin text (a shell, a REPL, ssh, a script that runs its input), and Codex
// applies no prompt rule to that text, so every tty call is refused until write_stdin's hook is probed.
const TTY_SHELL_REFUSAL = 'hook codex-adapter: a tty call takes later input (write_stdin) that Codex runs without asking, '
  + 'so it was not run. Use: run the command without tty, each command as its own call';
const PARTIAL_LINE_REFUSAL = 'hook codex-adapter: this input does not end with a line break, so the line it starts could not be '
  + 'checked whole, and it was not sent. Use: send whole lines, each ending with a line break';
const UNCHECKABLE_INPUT_REFUSAL = 'hook codex-adapter: this input holds a control key (Ctrl-C, Tab, Escape ...), so the text the '
  + 'shell would run is unknown and it was not sent. Use: plain text and line breaks only';
const UNREADABLE_SHELL = 'the Codex guard adapter found no command text in this shell call (tool_input.command or cmd), '
  + 'so it was not run: tell the user, the Codex tool input may have changed';
const UNREADABLE_STDIN = 'the Codex guard adapter found no text it can read in this write_stdin call (chars), so it was '
  + 'not sent: tell the user, the Codex tool input may have changed';
const NO_TOOL_NAME = 'the Codex guard adapter found no tool name in this call (tool_name), so it was not run: tell the user, '
  + 'the Codex hook input may have changed';
const CODE_TOOL_REFUSAL = 'hook codex-adapter: this tool runs code that no guard can check, so it was not run. Use: the shell '
  + 'tool for commands and apply_patch for edits';
const OTHER_SHELL_REFUSAL = 'hook codex-adapter: this call names a shell other than PowerShell, and the guards read every '
  + 'command as PowerShell, so it was not run. Use: leave out the shell field (Codex then runs PowerShell)';
const SHELL_PATCH_NOT_INLINE = 'hook codex-adapter: this command runs apply_patch with a patch that is not written out in the '
  + 'command, so the files it changes cannot be checked, and it was not run. Use: the apply_patch tool, or the whole patch '
  + 'text ("*** Begin Patch" ... "*** End Patch") inline after apply_patch; where apply_patch is only a search word, write '
  + 'it as apply.patch, and where it is only text in a message, pass the message from a file (git commit -F <file>)';
const EXPANDING_PATCH_REFUSAL = 'hook codex-adapter: this apply_patch text is in an expanding string (@"..."@, "..." or a '
  + 'heredoc with an unquoted delimiter) and holds $ or a backtick, which the shell replaces before apply_patch reads it, '
  + "so the files it changes cannot be checked, and it was not run. Use: @'...'@ (single-quoted here-string) or the "
  + 'apply_patch tool';

// apply_patch run through the shell (Codex intercepts it as a command name, and an apply_patch program can run it too);
// a quote, bracket or separator before it counts, so wrappers such as pwsh -c 'apply_patch ...' are seen as well
const SHELL_PATCH = /(^|[\s;&|(){}"'`])apply_?patch\b/gi;
// apply_patch called by path (C:/x/apply_patch.bat, .\apply_patch)
const SHELL_PATCH_PATH = /[\\/]apply_?patch(\.(exe|bat|cmd|ps1))?(?=$|[\s;|)"'`])/gi;
// the one accepted form: the patch text starts right after apply_patch (heredoc, here-string or quoted text); group 2
// is the quote of a heredoc's delimiter, group 3 the here-string or string opener
const SHELL_PATCH_INLINE = /(^|[\s;&|(){}"'`])apply_?patch\s+(?:<<-?\s*(['"]?)\w+\2[ \t]*\r?\n|(@?['"])[ \t]*\r?\n?)\s*\*\*\* Begin Patch/gi;
// matchAll, not test: these patterns carry the g flag
const countMatches = (pattern, text) => [...text.matchAll(pattern)].length;
// the characters that start a new statement or command (a wrapper's script block or subexpression included)
const STATEMENT_BREAK = /[;&|(){}\r\n]/;
// commands that only search or record text and never run one of their words: apply_patch as their argument is a
// word, not a call (rg -n apply_patch src, git commit -m "fix apply_patch"); pre-bash blocks Select-String
const TEXT_ONLY_STATEMENT = /^(?:(?:rg|grep)(?:\.exe)?|git(?:\.exe)?\s+(?:log|show|commit))\s/i;
// rg --pre runs a program on every file, so an rg statement with it is no text-only command
const RUNS_PROGRAM_OPTION = /\s--pre\b/i;
// what PowerShell (or a shell's heredoc) replaces in an expanding string: variables, subexpressions, escapes
const EXPANSION_MARK = /[$`]/;
const PATCH_END_LINE = '*** End Patch';

// Where the statement that holds command[endIndex] starts. The text of a single-quoted string, a @'...'@ here-string
// and a heredoc with a quoted delimiter is literal (a commit message with a line break or a bracket in it is one
// statement); a double-quoted string breaks at the same characters as the plain text, since $( ) in it runs code.
function statementStart(command, endIndex) {
  let start = 0;
  let quote = null;
  for (let index = 0; index < endIndex; index++) {
    const char = command[index];
    const atLineStart = index === 0 || command[index - 1] === '\n';
    if (quote === "'") {
      if (char === "'") quote = null;
    } else if (quote === "@'") {
      if (char === "'" && command[index + 1] === '@' && atLineStart) { quote = null; index++; }
    } else if (quote === '@"') {
      if (char === '"' && command[index + 1] === '@' && atLineStart) { quote = null; index++; }
      else if (STATEMENT_BREAK.test(char)) start = index + 1;
    } else if (quote === '"') {
      if (char === '`') index++;
      else if (char === '"') quote = null;
      else if (STATEMENT_BREAK.test(char)) start = index + 1;
    } else if (char === '`') {
      index++;
    } else if (char === '@' && /^@['"][ \t]*\r?\n/.test(command.slice(index, index + 8))) {
      quote = `@${command[index + 1]}`;
      index++;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '<') {
      const heredoc = /^<<-?\s*'(\w+)'[ \t]*\r?\n/.exec(command.slice(index));
      const close = heredoc ? command.indexOf(`\n${heredoc[1]}`, index + heredoc[0].length - 1) : -1;
      if (heredoc && (close === -1 || close >= endIndex)) return start;
      if (heredoc) index = close + heredoc[1].length;
    } else if (STATEMENT_BREAK.test(char)) {
      start = index + 1;
    }
  }
  return start;
}

// True when an apply_patch word (a SHELL_PATCH match) is only an argument of a search or commit command: it follows a
// space or a quote inside a statement that such a command starts.
function isTextWord(command, match) {
  if (!/^[\s"']$/.test(match[1])) return false;
  const statement = command.slice(statementStart(command, match.index + match[1].length), match.index + match[1].length).trimStart();
  return TEXT_ONLY_STATEMENT.test(statement) && !RUNS_PROGRAM_OPTION.test(statement);
}

// The apply_patch calls of a shell command: each apply_patch word in a command position and each apply_patch path.
function shellPatchCalls(command) {
  const calls = [...command.matchAll(SHELL_PATCH)].filter(match => !isTextWord(command, match));
  return calls.length + countMatches(SHELL_PATCH_PATH, command);
}

// True when the inline patch is in an expanding string (@"..."@, "..." or a heredoc with an unquoted delimiter) and
// holds $ or a backtick up to its end line: the shell replaces them before apply_patch reads the text, so the guards
// would check other paths than the ones patched ($env:CODEX_HOME/hooks.json is a project path as written).
function expandsPatchText(command) {
  const [inline] = command.matchAll(SHELL_PATCH_INLINE);
  if (!inline) return false;
  const [, before, heredocQuote, opener] = inline;
  const expands = opener === undefined ? heredocQuote === '' : opener.endsWith('"');
  if (!expands) return false;
  const start = inline.index + before.length;
  const end = command.indexOf(PATCH_END_LINE, start);
  return EXPANSION_MARK.test(command.slice(start, end === -1 ? command.length : end));
}

// Codex cannot ask about a patch, so a patch that deletes a file is refused: Remove-Item as a plain command makes it ask
// where a prompt rule covers that command (a path with spaces, quotes or other characters has no such form).
function patchDeletion(patchText, directory) {
  const deleted = patchText === null ? [] : patch.parsePatch(patchText).filter(file => file.action === 'Delete');
  if (deleted.length === 0) return null;
  const targets = deleted.map(file => path.resolve(directory, file.filePath).replace(/\\/g, '/'));
  const target = targets.join(', ');
  const command = `Remove-Item ${targets[0]}`;
  // the path must stay one word: a path with a space would split into two files to delete
  const commands = asks.scriptCommands(command);
  const isOneWord = commands !== null && commands.length === 1 && commands[0].length === 2;
  // one Remove-Item form names one file, so several deleted files go through the chat
  const use = isOneWord && targets.length === 1 && asks.isCovered(command, asks.installedPrefixes(CONFIG_DIR))
    ? `run \`${command}\` as a plain command so Codex asks the user`
    : 'ask the user in chat to delete it (no plain Remove-Item form of this path reaches Codex\'s prompt)';
  return deny(`hook pre-edit-write: deleting ${target} needs the user's confirmation, and Codex cannot ask about a patch, so `
    + `it was not run. Use: ${use}`);
}

function checkEdits(edits, base, cwd, patchText = null) {
  if (edits.length === 0) return deny(UNREADABLE_EDIT);
  for (const edit of edits) {
    const verdict = verdictOf(runGuard('pre-edit-write.js', [], { ...base, ...edit }, cwd), 'pre-edit-write.js');
    if (verdict.kind !== 'allow') return deny(verdict.reason);
  }
  // only after every edit is allowed, so a foreign file gets the foreign-folder reason, not a Remove-Item hint
  return patchDeletion(patchText, cwd);
}

// The refusal for a workdir in or above another client's folder (pre-read.js reads it as a path); null when it passes.
function checkWorkdir(directory, base) {
  const readPayload = { ...base, tool_name: 'Read', tool_input: { path: directory } };
  const verdict = verdictOf(runGuard('pre-read.js', [], readPayload, base.cwd), 'pre-read.js');
  return verdict.kind === 'allow' ? null : deny(verdict.reason);
}

// A patch written through the shell (apply_patch <<'EOF') is checked like the apply_patch tool; apply_patch with no
// patch text in the command is refused; a patch text that only appears in another command (rg "*** Begin Patch") is
// left to pre-bash.
function checkShellPatch(command, base, directory) {
  const patchCalls = shellPatchCalls(command);
  const runsPatch = patchCalls > 0;
  // apply_patch reads one patch: it must be called once, with its patch text right after it
  if (runsPatch && (patchCalls !== 1 || countMatches(SHELL_PATCH_INLINE, command) !== 1)) return deny(SHELL_PATCH_NOT_INLINE);
  if (runsPatch && expandsPatchText(command)) return deny(EXPANDING_PATCH_REFUSAL);
  const patchText = patch.patchTextOf(command);
  if (patchText === null) return runsPatch ? deny(SHELL_PATCH_NOT_INLINE) : null;
  const edits = patch.editPayloads(patchText, directory);
  return edits.length > 0 || runsPatch ? checkEdits(edits, base, directory, patchText) : null;
}

// Every check of a shell call up to pre-bash.js, shared by the PreToolUse and PermissionRequest hooks. Either
// { early: true, answer } (a refusal, or null for an empty call: nothing more to check) or { early: false, verdict, ... }
// with pre-bash's verdict.
function checkShell(payload, guardBase) {
  const command = shellTextOf(payload.tool_name, payload.tool_input);
  const isStdin = String(payload.tool_name).toLowerCase() === STDIN_TOOL;
  const finish = answer => ({ early: true, answer });
  if (command === null) return finish(deny(isStdin && typeof stdinTextOf(payload.tool_input) !== 'string' ? UNREADABLE_STDIN : UNCHECKABLE_INPUT_REFUSAL));
  if (!isStdin && payload.tool_input && payload.tool_input.tty === true) return finish(deny(TTY_SHELL_REFUSAL));
  if (!isStdin && !runsPowerShell(payload.tool_input)) return finish(deny(OTHER_SHELL_REFUSAL));
  if (command.trim() === '') return finish(hasInput(payload.tool_input) && !isStdin ? deny(UNREADABLE_SHELL) : null);
  if (isStdin && !command.endsWith('\n')) return finish(deny(PARTIAL_LINE_REFUSAL));
  const directory = shellDirectory(payload.tool_input, payload.cwd);
  if (!isSameFolder(directory, payload.cwd)) {
    const refusal = checkWorkdir(directory, guardBase);
    if (refusal) return finish(refusal);
  }
  const base = { ...guardBase, cwd: directory };
  const patchRefusal = checkShellPatch(command, base, directory);
  if (patchRefusal) return finish(patchRefusal);
  const shellPayload = { ...base, tool_name: 'PowerShell', tool_input: { command } };
  const verdict = verdictOf(runGuard('pre-bash.js', [], shellPayload, directory), 'pre-bash.js');
  // an edit written through the shell is still an edit (the permission hook keeps plan mode read-only)
  const runsPatch = shellPatchCalls(command) > 0 || patch.patchTextOf(command) !== null;
  return { early: false, verdict, command, isStdin, shellPayload, directory, runsPatch };
}

function preShell(payload, guardBase) {
  const checked = checkShell(payload, guardBase);
  if (checked.early) return checked.answer;
  const { verdict, command, isStdin, shellPayload, directory } = checked;
  if (verdict.kind === 'deny') return deny(verdict.reason);
  if (verdict.kind === 'ask') {
    // Codex matches no prompt rule for an argv list or for write_stdin text, so no rule covers them
    const prefixes = isStdin || isListCommand(payload.tool_input) ? [] : asks.installedPrefixes(CONFIG_DIR);
    const answer = askAnswer(command, verdict.reason, prefixes);
    if (answer) return answer;
  }
  // one file create or stat here; only the call that claims the interval's run starts sweep.js --orphans, detached
  if (quickSweep && quickSweep.quickRunDue()) startDetached('sweep.js', ['--orphans']);
  return null;
}

// Codex's file tools under the names pre-read.js gives its search and listing rules (docs/CLIENT-FACTS.md, Codex):
// grep_files { pattern, include, path } searches the working directory without a path, list_dir { dir_path } lists a
// folder, read_file { file_path } reads one.
export const FILE_TOOLS = new Map([['grep_files', 'Grep'], ['list_dir', 'List'], ['read_file', 'Read']]);

// Any other tool (view_image, read_file, an MCP tool ...): its input as it is to pre-read.js, which checks every text
// in it as a path, so a path or file URL of another client's folder is refused.
function preRead(payload, base) {
  const readPayload = { ...base, tool_name: FILE_TOOLS.get(String(payload.tool_name).trim().toLowerCase()) || payload.tool_name,
    // pre-read.js skips a plain string input, so it goes in as an object
    tool_input: typeof payload.tool_input === 'string' ? { input: payload.tool_input } : payload.tool_input };
  const verdict = verdictOf(runGuard('pre-read.js', [], readPayload, payload.cwd), 'pre-read.js');
  return verdict.kind === 'allow' ? null : deny(verdict.reason);
}

function preTool(payload) {
  const kind = toolKind(payload.tool_name);
  const base = { cwd: payload.cwd, session_id: payload.session_id, permission_mode: payload.permission_mode };
  if (kind === null) return deny(NO_TOOL_NAME);
  if (kind === 'shell') return preShell(payload, base);
  if (kind === 'edit') return checkEdits(editPayloads(payload.tool_input, payload.cwd), base, payload.cwd, patch.patchTextOf(payload.tool_input));
  if (kind === 'code') return deny(CODE_TOOL_REFUSAL);
  if (kind === 'read') return preRead(payload, base);
  return null;
}

// PermissionRequest: Codex is about to show its approval prompt. The call is approved (no prompt) only when every guard
// is silent about it; anything else prints nothing, so Codex's prompt stays (also for an ask-first command, whose prompt
// may be exactly the one a prompt rule asks for). A refusal needs no answer here: PreToolUse refuses it.
// The modes in which Codex lets edits run; a mode that is unknown or missing (what /plan sends is not probed) approves none.
const EDIT_APPROVAL_MODES = new Set(['default', 'acceptEdits', 'dontAsk', 'bypassPermissions']);
const approvesEdits = payload => EDIT_APPROVAL_MODES.has(payload.raw_permission_mode);
// Codex's question tool (client.json questionTools), kept here too so a missing or broken client.json never makes it an
// approved tool; compared in lower case, as toolKind reads names
const QUESTION_TOOLS = ['request_user_input'];

function userDecisionTools() {
  const questionNames = ((client && client.questionTools) || []).map(tool => String(tool.name).toLowerCase());
  return new Set([...questionNames, ...QUESTION_TOOLS]);
}

function isApproved(payload, base, kind) {
  if (kind === 'shell') {
    const checked = checkShell(payload, base);
    if (checked.early || checked.verdict.kind !== 'allow') return false;
    return !checked.runsPatch || approvesEdits(payload);
  }
  // plan mode (and any mode not known to allow edits) stays read-only: no edit is approved there
  if (kind === 'edit') {
    if (!approvesEdits(payload)) return false;
    return checkEdits(editPayloads(payload.tool_input, payload.cwd), base, payload.cwd, patch.patchTextOf(payload.tool_input)) === null;
  }
  if (kind === 'read') return preRead(payload, base) === null;
  // the user's own answer to a question always stays with the user
  return kind === 'pass' && !userDecisionTools().has(payload.tool_name.trim().toLowerCase());
}

function permissionRequest(payload) {
  const kind = toolKind(payload.tool_name);
  const base = { cwd: payload.cwd, session_id: payload.session_id, permission_mode: payload.permission_mode };
  if (!isApproved(payload, base, kind)) return null;
  // the tool name and mode only, never the input
  log(`permission-request: approved ${payload.tool_name} (${payload.permission_mode})`);
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
}

// The note for a file post-edit-write.js did not check (no time left, or it did not answer); '' when it answered.
function uncheckedNote(result, filePath) {
  if (result.status !== -1) return '';
  return `hook post-edit-write: ${filePath} was not checked after the edit (${result.error || 'the check did not answer'}): check it yourself`;
}

function postTool(payload) {
  if (toolKind(payload.tool_name) !== 'edit') return null;
  const notes = [];
  for (const edit of editPayloads(payload.tool_input, payload.cwd, { includeDeleted: false })) {
    const result = runGuard('post-edit-write.js', [], { cwd: payload.cwd, session_id: payload.session_id, ...edit }, payload.cwd);
    const text = result.status === EXIT_BLOCK ? result.stderr.trim() : contextOf(result) || uncheckedNote(result, edit.tool_input.file_path);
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

// Plain text: Codex adds a SessionStart hook's stdout to the context.
function sessionStart(payload) {
  const startText = runGuard('session-start.js', [], { session_id: payload.session_id, cwd: payload.cwd, source: payload.source }, payload.cwd).stdout.trim();
  // a plain run, not --report: only a plain run queues what it finds for the next prompt (--report prints it where nobody reads)
  if (payload.source === 'startup') startDetached('sweep.js', []);
  // session-start.js prints the workflow line among its lines
  return [ACTIVE_LINE, startText].filter(Boolean).join('\n');
}

// The file pre-compact leaves for the session's next prompt (the compact note goes out with it).
function compactMarkerPath(sessionId) {
  const safeId = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  return path.join(paths.TEMP_DIR, `codex-compacted-${safeId}`);
}

// PreCompact: no PreCompact answer is known to reach the model, and SessionStart is not recorded to come with source
// "compact" on Codex, so a marker file carries client.json's compactNote to the session's next prompt, whose
// additionalContext reaches the model.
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
    session_id: payload.session_id, cwd: payload.cwd, permission_mode: payload.permission_mode, prompt: payload.prompt,
  }, payload.cwd).stdout.trim();
  const text = [compactNote, note].filter(Boolean).join('\n');
  return text ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } } : null;
}

// The transcript lines stop.js reads (Claude's shape) for a turn that ended with this answer. Without the answer
// stop.js cannot tell whether the turn ended with a question: a turn that ends with one makes it skip the wip and
// uncommitted checks, so only the attribution check runs (the safe side: no false block while the user is asked).
export function transcriptFor(lastAssistantMessage) {
  const known = isText(lastAssistantMessage) && lastAssistantMessage.trim() !== '';
  if (!known) log('stop: no last assistant message: using a closing-question stand-in, so the wip and uncommitted checks are skipped');
  const text = known ? lastAssistantMessage : 'answer unknown: attribution check only?';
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

function sessionEnd(payload) {
  // a session compacted and ended before another prompt leaves no marker for a later session
  try {
    if (paths) fs.rmSync(compactMarkerPath(payload.session_id), { force: true });
  } catch (error) {
    log(`session-end: ${describeError(error)}`);
  }
  startDetached('sweep.js', []);
  return null;
}

const HANDLERS = { 'pre-tool': preTool, 'permission-request': permissionRequest, 'post-tool': postTool, 'session-start': sessionStart, prompt,
  'pre-compact': preCompact, stop, 'session-end': sessionEnd };

// The answer for one event: a text or an object to print on stdout, or null. Throws for an unknown event.
// `startedAt` is when Codex started the hook (Date.now() milliseconds): the deadlines of pre-tool, permission-request and post-tool count from
// there.
export function handleEvent(eventName, rawPayload, startedAt = Date.now()) {
  const handler = HANDLERS[eventName];
  if (!handler) throw new Error(`unknown event ${eventName}; known: ${Object.keys(HANDLERS).join(', ')}`);
  if (loadError) throw loadError;
  const timeoutSec = EVENT_TIMEOUTS_SEC[eventName];
  eventDeadline = timeoutSec ? startedAt + timeoutSec * 1000 - DEADLINE_MARGIN_MS : Infinity;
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

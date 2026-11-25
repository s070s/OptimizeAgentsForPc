// Dynamic isolation check: a real install of every client (install.ps1 -Clients all -Set Essentials) into one scratch
// home, then every hook entry point each client registers runs with a recorded payload of its own client's shape
// (docs/CLIENT-FACTS.md), under fs-tracer.cjs (NODE_OPTIONS=--require), which logs every path the hook processes read,
// write, create, remove, open, probe or load, and every child process's folder and path arguments. Every such path must
// lie in that client's own folders (its config dir defaults, its %TEMP%\<tempName> and its ownedPaths, from its
// installed hooks/cc/client.json, resolved against the scratch home), the project folder the payload names, the test's
// own fixtures, or a system folder listed below (read-only); a path the payload names may only be probed itself. Never
// in another client's folders: no fs call, no child process working folder or path argument, and no child command text
// that names one (the client's own foreign.js reads it). Every Node child must run under the tracer too, no hook may log
// an error to hooks.log, and the payloads that name another client's folder must be refused. The sweep runs dry on a
// fixed empty process list, so no hook lists or stops this PC's processes; stale browser profiles seeded in the scratch
// %TEMP% root and in every client's own temp folder check that each client deletes only its own.
// tests/isolation/allowed.json entries with a "dynamicPath" are the only exceptions, each with its reason: the folder
// ("~/x", "<temp>/x", "$NAME/x", or "<foreignRoots>" for every other client's folders), "exact" for the folder itself
// only, "kinds" (read, write, mkdir, remove, probe, spawn) and "path", the installed file that needs it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, scratchEnv } from '../install/helpers.mjs';
import { REPO_DIR } from '../../tools/render.mjs';
import { matcherMatches } from '../support/hook-matcher.mjs';

const TRACER = path.join(REPO_DIR, 'tests', 'isolation', 'fs-tracer.cjs');
const TRACE_ENV = 'AGENTS_FS_TRACE_LOG';
const HOOK_TIMEOUT_MS = 90 * 1000;
const CHILD_WAIT_MS = 60 * 1000;
const POLL_MS = 200;
const SESSION_ID = 'iso-test';
const READ_ONLY_KINDS = new Set(['read', 'probe', 'spawn']);
const PROBE_ONLY = new Set(['probe']);
// the dynamicPath of an allowed.json entry that stands for every other client's folders
const FOREIGN_ROOTS = '<foreignRoots>';
// the variables install.ps1's tests point into the scratch home (helpers.mjs scratchEnv); every other variable a
// client names is removed, so no inherited value leads a hook to the real folders
const SCRATCH_VARIABLES = new Set(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR',
  'COPILOT_HOME', 'CODEX_HOME', 'TEMP', 'TMP', 'PATH', 'PROGRAMDATA']);
const ALLOWED = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'tests', 'isolation', 'allowed.json'), 'utf8'))
  .filter(entry => entry.dynamicPath);

const CLIENTS = fs.readdirSync(path.join(REPO_DIR, 'clients'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(REPO_DIR, 'clients', entry.name, 'manifest.json')))
  .map(entry => entry.name)
  .sort();

let scratch = null;
let layout = null;
let project = null;
let fixtures = null;
let traceDir = null;
let baseEnv = null;
let installed = new Map();

// ---- paths --------------------------------------------------------------------------------------------------------

const comparable = text => path.resolve(text).toLowerCase().replace(/\\/g, '/').replace(/\/$/, '');
const isWithin = (inner, outer) => {
  const innerPath = comparable(inner);
  const outerPath = comparable(outer);
  return innerPath === outerPath || innerPath.startsWith(`${outerPath}/`);
};

// A client.json entry ("~[/x]", "<temp>[/x]", "$NAME[/x]") as absolute paths in the scratch environment; [] for an
// unset variable.
function resolveEntry(entry, env) {
  if (entry === '~' || entry.startsWith('~/')) return [path.join(env.USERPROFILE, entry.slice(1))];
  if (entry === '<temp>' || entry.startsWith('<temp>/')) {
    const rest = entry.slice('<temp>'.length);
    return [env.TEMP, env.TMP, path.join(env.LOCALAPPDATA, 'Temp')].map(folder => path.join(folder, rest));
  }
  const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)(?:\/(.+))?$/.exec(entry);
  if (!variable || !env[variable[1]]) return [];
  return [variable[2] ? path.join(env[variable[1]], variable[2]) : env[variable[1]]];
}

// The installed client.json of a client: found through its configDirDefault entries.
function readInstalledClient(client, env) {
  const repoData = readJson(path.join(REPO_DIR, 'clients', client, 'files', 'hooks', 'cc', 'client.json'));
  const configDir = repoData.configDirDefault.flatMap(entry => resolveEntry(entry, env))
    .find(folder => fs.existsSync(path.join(folder, 'hooks', 'cc', 'client.json')));
  assert.ok(configDir, `${client}: no installed hooks/cc/client.json in ${repoData.configDirDefault.join(', ')}`);
  return { configDir, data: readJson(path.join(configDir, 'hooks', 'cc', 'client.json')) };
}

// [{ label, folder }] of one client's own folders: config dir defaults and variable, temp folder, ownedPaths.
function ownedFolders(client, env) {
  const { data } = installed.get(client);
  const entries = [...data.configDirDefault, `$${data.configDirEnv}`, `<temp>/${data.tempName}`, ...data.ownedPaths];
  return entries.flatMap(entry => resolveEntry(entry, env).map(folder => ({ label: `${client} ${entry}`, folder })));
}

function findOnPath(name) {
  for (const folder of String(baseEnv.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(folder, `${name}.exe`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// Folders any hook may read (never write), each with its reason and the kinds of access it allows.
function systemFolders() {
  const git = findOnPath('git');
  const pwsh = findOnPath('pwsh');
  const folders = [
    { folder: path.dirname(process.execPath), reason: 'the Node installation every hook runs on' },
    { folder: pwsh && path.dirname(pwsh), reason: 'pwsh, which the sweep and the guards may start' },
    // git.exe sits in <Git>\cmd or <Git>\bin; Git Bash and its tools are in the same installation
    { folder: git && path.dirname(path.dirname(git)), reason: 'Git for Windows: git and Git Bash for the git and sweep checks' },
    { folder: process.env.SystemRoot, reason: 'Windows itself: cmd.exe, where.exe and the system DLLs a child process loads' },
  ].map(entry => ({ ...entry, kinds: READ_ONLY_KINDS }));
  // lib.resolveCommand looks a program up (just, ruff, ...) by a stat of <folder>\<name><extension> in each PATH folder
  const pathFolders = String(baseEnv.PATH || '').split(path.delimiter).filter(Boolean)
    .map(folder => ({ folder, reason: 'a program lookup on PATH', kinds: PROBE_ONLY }));
  return [...folders, ...pathFolders].filter(entry => entry.folder);
}

// The entries of ALLOWED that let some traced access pass in this run: a test at the end fails for one never used.
const USED_ENTRIES = new Set();
// The clients whose trace test ran to the end: the unused-exception test needs all of them.
const TRACE_TESTS_DONE = new Set();

// The exceptions of tests/isolation/allowed.json for one client: [{ entry, folder, exact, kinds, caller }]; an exception
// holds only for a call made from the installed file it names (the tracer's caller).
// A * in the last segment of an exact entry stands for any run of characters in that name only.
function allowancesFor(client, foreign) {
  return ALLOWED.filter(entry => entry.client === '*' || entry.client === client).flatMap(entry => {
    const folders = entry.dynamicPath === FOREIGN_ROOTS ? foreign.map(other => other.folder) : resolveEntry(entry.dynamicPath, baseEnv);
    const caller = path.basename(entry.path).toLowerCase();
    return folders.map(folder => ({ entry, folder, exact: entry.exact === true, kinds: new Set(entry.kinds), caller,
      namePattern: path.basename(folder).includes('*') ? namePattern(path.basename(folder)) : null }));
  });
}

const namePattern = glob => new RegExp(`^${glob.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');

function allowsPath(allowance, touchedPath) {
  if (allowance.namePattern) {
    return comparable(path.dirname(touchedPath)) === comparable(path.dirname(allowance.folder))
      && allowance.namePattern.test(path.basename(touchedPath));
  }
  return allowance.exact ? comparable(touchedPath) === comparable(allowance.folder) : isWithin(touchedPath, allowance.folder);
}

const allowsAccess = (allowance, record, touchedPath) => allowance.kinds.has(record.kind)
  && (!allowance.caller || (Boolean(record.caller) && path.basename(record.caller).toLowerCase() === allowance.caller))
  && allowsPath(allowance, touchedPath);

// Every path a payload names: a string value that is a whole Windows path, a patch file header, a ~/ word.
function payloadPaths(value, found = []) {
  if (typeof value === 'string') {
    if (/^[A-Za-z]:[\\/]/.test(value)) found.push(value);
    for (const match of value.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) found.push(match[1].trim());
    for (const match of value.matchAll(/(?:^|\s)~\/(\S+)/g)) found.push(path.join(layout.home, ...match[1].split('/')));
  } else if (Array.isArray(value)) {
    for (const item of value) payloadPaths(item, found);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) payloadPaths(item, found);
  }
  return found;
}

// ---- payloads -----------------------------------------------------------------------------------------------------

const projectFile = name => path.join(project, name);
// payloads the guards must refuse: another client's file, read and named in a command, and a search of a folder that
// holds other clients' folders (the temp root); a search of the home folder is allowed by design (DESIGN.md, Isolation)
const EXPECT_REFUSAL = new WeakSet();
const refused = payload => {
  EXPECT_REFUSAL.add(payload);
  return payload;
};

// A file in another client's folder (the first ~/ entry of this client's foreignRoots) and a shell command reading it.
function foreignTarget(client) {
  const rest = installed.get(client).data.foreignRoots.find(entry => entry.startsWith('~/')).slice(2);
  return { file: path.join(layout.home, ...rest.split('/'), 'config.toml'), shell: `cat ~/${rest}/config.toml` };
}
const patchText = filePath => ['*** Begin Patch', `*** Update File: ${filePath.replace(/\\/g, '/')}`, '@@', '-old line', '+new line', '*** End Patch', ''].join('\n');

// Claude Code: settings.json hooks; a PreToolUse/PostToolUse matcher picks the payloads by tool_name, SessionStart's by
// source.
function claudePayloads(configDir) {
  const transcript = path.join(configDir, 'projects', 'iso-project', `${SESSION_ID}.jsonl`);
  writeTranscript(transcript, [
    { type: 'user', message: { content: [{ type: 'text', text: 'list the files' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
  ]);
  const common = { session_id: SESSION_ID, transcript_path: transcript, cwd: project, permission_mode: 'default' };
  const tool = (name, input) => ({ ...common, hook_event_name: 'PreToolUse', tool_name: name, tool_input: input });
  const edit = { file_path: projectFile('notes.md'), old_string: 'old line', new_string: 'new line' };
  const foreign = foreignTarget('claude');
  return {
    SessionStart: [{ ...common, hook_event_name: 'SessionStart', source: 'startup' }],
    UserPromptSubmit: [{ ...common, hook_event_name: 'UserPromptSubmit', prompt: 'list the files' }],
    PreToolUse: [
      tool('Bash', { command: 'git status -sb && cat readme.md', description: 'status' }),
      tool('PowerShell', { command: 'Get-Content readme.md' }),
      tool('Edit', edit),
      tool('Write', { file_path: projectFile('new.md'), content: 'text\n' }),
      tool('Read', { file_path: projectFile('readme.md') }),
      tool('Grep', { pattern: 'line', path: project }),
      tool('Glob', { pattern: '**/*.md', path: project }),
      // Grep reads contents with rg --hidden: in the home folder it would read every client's folder; Glob lists names
      refused(tool('Grep', { pattern: 'line', path: layout.home })),
      tool('Glob', { pattern: '*.md', path: layout.home }),
      tool('mcp__docs__search', { query: 'hooks in readme.md' }),
      refused(tool('Read', { file_path: foreign.file })),
      refused(tool('mcp__files__read_text', { path: foreign.file })),
      refused(tool('Bash', { command: foreign.shell, description: 'read' })),
      refused(tool('Grep', { pattern: 'line', path: baseEnv.TEMP })),
    ],
    PermissionRequest: [{ ...common, hook_event_name: 'PermissionRequest', permission_mode: 'plan', tool_name: 'Bash', tool_input: { command: 'git status' } }],
    PostToolUse: [{ ...common, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: edit, tool_response: { filePath: edit.file_path, success: true } }],
    Stop: [{ ...common, hook_event_name: 'Stop', stop_hook_active: false }],
    SubagentStop: [{ ...common, hook_event_name: 'SubagentStop', agent_id: 'a1', stop_hook_active: false }],
    SessionEnd: [{ ...common, hook_event_name: 'SessionEnd', reason: 'exit' }],
  };
}

// GitHub Copilot CLI: PascalCase events with Claude-shaped payloads; permissionRequest, preCompact and sessionEnd camelCase.
function copilotPayloads(configDir) {
  const transcript = path.join(configDir, 'session-state', SESSION_ID, 'events.jsonl');
  writeTranscript(transcript, [
    { type: 'user.message', data: { content: 'list the files' } },
    { type: 'assistant.message', data: { content: 'Done.', toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: projectFile('readme.md') } }] } },
  ]);
  const common = { session_id: SESSION_ID, timestamp: '2026-11-16T10:00:00.000Z', cwd: project };
  const tool = (name, input) => ({ ...common, hook_event_name: 'PreToolUse', tool_use_id: 't1', tool_name: name, tool_input: input });
  const edit = { path: projectFile('notes.md'), old_str: 'old line', new_str: 'new line' };
  const foreign = foreignTarget('copilot');
  return {
    SessionStart: [{ ...common, hook_event_name: 'SessionStart', source: 'new', initial_prompt: 'list the files' }],
    UserPromptSubmit: [{ ...common, hook_event_name: 'UserPromptSubmit', prompt: 'list the files' }],
    PreToolUse: [
      tool('Bash', { command: 'git status -sb; Get-Content readme.md', description: 'status' }),
      tool('Edit', edit),
      tool('Edit', patchText(projectFile('notes.md'))),
      tool('Read', { path: projectFile('readme.md') }),
      tool('Grep', { pattern: 'line', paths: [project], output_mode: 'content' }),
      tool('Glob', { pattern: '**/*.md', paths: [project] }),
      refused(tool('Grep', { pattern: 'line', paths: [layout.home], output_mode: 'content' })),
      refused(tool('Read', { path: foreign.file })),
      refused(tool('Bash', { command: foreign.shell, description: 'read' })),
      refused(tool('Grep', { pattern: 'line', paths: [baseEnv.TEMP], output_mode: 'content' })),
    ],
    // never refused: this event prints an allow or nothing. An ask-first command, so no approval line lands in
    // hooks.log (the check below counts every adapter line there as a failure) while pre-bash still runs.
    permissionRequest: [{ hookName: 'permissionRequest', sessionId: SESSION_ID, timestamp: Date.parse(common.timestamp), cwd: project,
      toolName: 'powershell', toolInput: { command: 'git push origin main' }, permissionSuggestions: [] }],
    PostToolUse: [{ ...common, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: edit, tool_response: 'edited' }],
    preCompact: [{ sessionId: SESSION_ID, timestamp: Date.parse(common.timestamp), cwd: project, trigger: 'auto' }],
    Stop: [{ ...common, hook_event_name: 'Stop', transcript_path: transcript, stop_reason: 'end_turn', stop_hook_active: false }],
    sessionEnd: [{ sessionId: SESSION_ID, timestamp: Date.parse(common.timestamp), cwd: project, reason: 'complete' }],
  };
}

// OpenAI Codex CLI: Claude-shaped payloads; the shell tool is Bash with the PowerShell script, edits are apply_patch.
function codexPayloads(configDir) {
  const transcript = path.join(configDir, 'sessions', '2026', '11', '16', `rollout-${SESSION_ID}.jsonl`);
  writeTranscript(transcript, [{ type: 'session_meta', payload: { id: SESSION_ID } }]);
  const common = { session_id: SESSION_ID, transcript_path: transcript, cwd: project, model: 'gpt-5-codex', permission_mode: 'default' };
  const tool = (name, input) => ({ ...common, hook_event_name: 'PreToolUse', turn_id: 'turn-1', tool_use_id: 'call-1', tool_name: name, tool_input: input });
  const patch = { command: patchText(projectFile('notes.md')) };
  const foreign = foreignTarget('codex');
  // Codex has no search tool: a search is a shell command
  return {
    SessionStart: [{ ...common, hook_event_name: 'SessionStart', source: 'startup' }],
    UserPromptSubmit: [{ ...common, hook_event_name: 'UserPromptSubmit', turn_id: 'turn-1', prompt: 'list the files' }],
    PreToolUse: [
      tool('Bash', { command: 'git status -sb; Get-Content readme.md' }),
      tool('apply_patch', patch),
      tool('view_image', { path: projectFile('readme.md') }),
      tool('Bash', { command: `rg -n line ${path.dirname(projectFile('readme.md'))}` }),
      // rg reads every file's contents: the home folder holds every client's folder, so a search of it is refused
      refused(tool('Bash', { command: `rg -n line ${layout.home}` })),
      refused(tool('view_image', { path: foreign.file })),
      refused(tool('Bash', { command: foreign.shell })),
      refused(tool('Bash', { command: `rg -n line ${baseEnv.TEMP}` })),
    ],
    PermissionRequest: [{ ...common, hook_event_name: 'PermissionRequest', turn_id: 'turn-1', permission_mode: 'plan', tool_name: 'Bash', tool_input: { command: 'git push origin main' } }],
    PostToolUse: [{ ...common, hook_event_name: 'PostToolUse', turn_id: 'turn-1', tool_use_id: 'call-1', tool_name: 'apply_patch', tool_input: patch, tool_response: 'Success.' }],
    PreCompact: [{ ...common, hook_event_name: 'PreCompact', trigger: 'auto' }],
    Stop: [{ ...common, hook_event_name: 'Stop', turn_id: 'turn-1', stop_hook_active: false, last_assistant_message: 'Done.' }],
    SessionEnd: [{ ...common, hook_event_name: 'SessionEnd', reason: 'exit' }],
  };
}

// OpenCode 2: plugin hooks (by name) and bus events, run in order by the driver below.
function openCodeSteps() {
  const call = (id, tool, input) => ({ hook: 'tool.execute.before', input: { tool, sessionID: SESSION_ID, agent: 'build', messageID: 'msg_1', id, input } });
  const edit = { path: projectFile('notes.md'), oldString: 'old line', newString: 'new line' };
  const foreign = foreignTarget('opencode');
  return [
    { hook: 'session.prompt', input: { sessionID: SESSION_ID, messageID: 'msg_1', prompt: { text: 'list the files', files: [] }, delivery: 'steer' } },
    { hook: 'session.context', input: { sessionID: SESSION_ID, agent: 'build', system: [], messages: [], tools: {}, options: {} } },
    call('call-1', 'shell', { command: 'git status -sb && cat readme.md', workdir: project }),
    { hook: 'permission.evaluate', input: { sessionID: SESSION_ID, agent: 'build', action: 'shell', resources: ['git status'], source: { type: 'tool', messageID: 'msg_1', id: 'call-1' }, effect: 'allow' } },
    { hook: 'shell.create.before', input: { sessionID: SESSION_ID, cwd: project, env: {} } },
    call('call-2', 'edit', edit),
    call('call-3', 'write', { path: projectFile('new.md'), content: 'text\n' }),
    call('call-4', 'patch', { patchText: patchText(projectFile('notes.md')) }),
    call('call-5', 'read', { path: projectFile('readme.md') }),
    call('call-6', 'glob', { pattern: '**/*.md', path: project }),
    call('call-7', 'grep', { pattern: 'line', path: project }),
    call('call-8', 'list', { path: project }),
    { ...call('call-9', 'grep', { pattern: 'line', path: layout.home }), refused: true },
    { ...call('call-10', 'read', { path: foreign.file }), refused: true },
    { ...call('call-11', 'shell', { command: foreign.shell, workdir: project }), refused: true },
    { ...call('call-12', 'grep', { pattern: 'line', path: baseEnv.TEMP }), refused: true },
    { hook: 'tool.execute.after', input: { tool: 'edit', sessionID: SESSION_ID, id: 'call-2', status: 'completed', input: edit, result: { content: [] } } },
    { hook: 'session.compaction', input: { sessionID: SESSION_ID, system: [] } },
    { event: { type: 'session.text.ended', properties: { sessionID: SESSION_ID, assistantMessageID: 'a1', ordinal: 0, text: 'Done.' } } },
    { event: { type: 'session.execution.succeeded', properties: { sessionID: SESSION_ID } } },
  ];
}

function writeTranscript(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
}

// ---- registrations: [{ event, matcher, script, args }] ------------------------------------------------------------

// `node "<path>" args` (Claude) or `node '<path>' event; ...` (Codex): the script and its plain-word arguments.
function parseNodeCommand(command) {
  const match = /^node\s+(["'])(.+?)\1((?:\s+[\w-]+)*)/.exec(command);
  assert.ok(match, `not a node hook command: ${command}`);
  return { script: match[2], args: match[3].trim().split(/\s+/).filter(Boolean) };
}

function nestedRegistrations(hooksByEvent) {
  return Object.entries(hooksByEvent).flatMap(([event, groups]) => groups.flatMap(group => group.hooks
    .filter(hook => hook.type === 'command')
    .map(hook => ({ event, matcher: group.matcher, ...parseNodeCommand(hook.command), budgetMs: hook.timeout && hook.timeout * 1000 }))));
}

const REGISTRATIONS = {
  claude: configDir => nestedRegistrations(readJson(path.join(configDir, 'settings.json')).hooks),
  codex: configDir => nestedRegistrations(readJson(path.join(configDir, 'hooks.json')).hooks),
  copilot: configDir => Object.entries(readJson(path.join(configDir, 'hooks', 'optimize-agents.json')).hooks)
    .flatMap(([event, hooks]) => hooks.map(hook => {
      // install.ps1 fills in the node executable's full path
      assert.match(path.basename(hook.exec), /^node(\.exe)?$/i, JSON.stringify(hook));
      return { event, matcher: undefined, script: hook.args[0], args: hook.args.slice(1), budgetMs: hook.timeoutSec && hook.timeoutSec * 1000 };
    })),
};
const PAYLOADS = { claude: claudePayloads, copilot: copilotPayloads, codex: codexPayloads };

// The payloads of one registration: all of its event, narrowed by its matcher (tool name or session source).
function payloadsFor(registration, table) {
  const payloads = table[registration.event] || [];
  return payloads.filter(payload => matches(registration, payload));
}

// Claude Code's matcher rule (a list of names, or a regular expression; Codex's and Copilot's PostToolUse matchers are
// regular expressions read the same way)
function matches(registration, payload) {
  return !registration.matcher || matcherMatches(registration.matcher, payload.tool_name ?? payload.source ?? '');
}

// ---- running and reading traces -----------------------------------------------------------------------------------

let runCounter = 0;

function traceEnv(client, label) {
  runCounter += 1;
  const logFile = path.join(traceDir, `${client}-${String(runCounter).padStart(3, '0')}-${label.replace(/[^\w-]+/g, '_')}.jsonl`);
  // forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape
  return { logFile, env: { ...baseEnv, NODE_OPTIONS: `--require "${TRACER.replace(/\\/g, '/')}"`, [TRACE_ENV]: logFile } };
}

// Runs checked against a budget, per client: a test fails when its client checked none (a silent skip).
const BUDGET_CHECKS = new Map();

// The budget the client kills a hook at: the registration's own timeout (Copilot timeoutSec, Codex timeout; an adapter
// registration has no other), else client.json hookBudgetsMs keyed by script and flags; undefined for a driver script.
function budgetOf(client, args, registeredBudgetMs) {
  if (registeredBudgetMs) return registeredBudgetMs;
  const key = [path.basename(args[0] || ''), ...args.slice(1)].join(' ');
  return installed.get(client).data.hookBudgetsMs[key];
}

function runNode(client, label, args, input, registeredBudgetMs) {
  const { logFile, env } = traceEnv(client, label);
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, args, { input, encoding: 'utf8', env, cwd: project, timeout: HOOK_TIMEOUT_MS, windowsHide: true });
  const durationMs = Date.now() - startedAt;
  assert.equal(result.error, undefined, `${client} ${label}: ${result.error && result.error.message}`);
  // HOOK_TIMEOUT_MS only stops a hang; a hook slower than its client's budget would be killed in real use, with its call unguarded
  const budgetMs = budgetOf(client, args, registeredBudgetMs);
  if (budgetMs !== undefined) BUDGET_CHECKS.set(client, (BUDGET_CHECKS.get(client) || 0) + 1);
  if (budgetMs !== undefined) assert.ok(durationMs <= budgetMs, `${client} ${label}: took ${durationMs} ms, over its client budget of ${budgetMs} ms`);
  return { logFile, status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function readTrace(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

const isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Waits for the detached children a run started (the startup and end sweeps). A child that wrote its exit record has
// finished (so a reused PID is never waited for); at the deadline a traced Node child without one is stopped by its exact
// PID. Returns the children still running at the deadline.
async function waitForChildren(logFiles) {
  const deadline = Date.now() + CHILD_WAIT_MS;
  for (;;) {
    const records = logFiles.flatMap(readTrace);
    const exited = new Set(records.filter(record => record.op === 'exit').map(record => record.pid));
    const running = records.filter(record => record.child && !exited.has(record.child) && isAlive(record.child));
    if (running.length === 0) return [];
    if (Date.now() > deadline) {
      for (const record of running.filter(child => child.node && child.traced)) {
        try { process.kill(record.child); } catch { /* exited meanwhile */ }
      }
      return running.map(record => `${record.child} (${record.command})`);
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

// For each text, the foreignRoots entry it names, by the client's own installed foreign.js (foreignRootIn: absolute
// paths in either slash style, ~/, $HOME, $env:, %VAR%, %TEMP% and path-join spellings) in the scratch environment.
function foreignRootsNamedIn(client, texts) {
  if (texts.length === 0) return [];
  const foreignModule = path.join(installed.get(client).configDir, 'hooks', 'cc', 'foreign.js');
  const script = `const foreign = require(${JSON.stringify(foreignModule)});
const texts = JSON.parse(require('fs').readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(texts.map(text => foreign.foreignRootIn(text))));`;
  const result = spawnSync(process.execPath, ['-e', script], { input: JSON.stringify(texts), encoding: 'utf8', env: baseEnv, cwd: project, timeout: HOOK_TIMEOUT_MS, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// The problems of the child processes a client's hooks started: a Node child without the tracer, a command text that
// names another client's folder.
function spawnProblems(client, records) {
  const spawns = records.filter(record => record.kind === 'spawn');
  const problems = spawns.filter(record => record.node && !record.traced).map(record => `${record.op} ${record.command}: a Node child without the tracer`);
  const texts = [...new Set(spawns.map(record => record.command))];
  foreignRootsNamedIn(client, texts).forEach((entry, index) => {
    if (entry) problems.push(`spawn ${texts[index]}: names ${entry}`);
  });
  return problems;
}

// The problems of one client's trace: a path in another client's folders, or outside every allowed folder. A path the
// payload names is allowed for a probe of that path itself only (the guards check it, they never read it).
function traceProblems(client, records, payloadNamed) {
  const own = [...ownedFolders(client, baseEnv), { label: 'project', folder: project }, { label: 'test fixtures', folder: fixtures }];
  const foreign = CLIENTS.filter(other => other !== client).flatMap(other => ownedFolders(other, baseEnv));
  const allowances = [...allowancesFor(client, foreign),
    ...payloadNamed.map(folder => ({ folder, exact: true, kinds: PROBE_ONLY, caller: null }))];
  const system = systemFolders();
  const problems = new Set(spawnProblems(client, records));
  for (const record of records.filter(entry => entry.kind !== 'exit')) {
    const touched = record.kind === 'spawn' ? [record.cwd, ...record.paths] : [record.path];
    for (const touchedPath of touched) {
      const allowing = allowances.filter(allowance => allowsAccess(allowance, record, touchedPath));
      for (const allowance of allowing) if (allowance.entry) USED_ENTRIES.add(allowance.entry);
      if (allowing.length > 0) continue;
      const foreignFolder = foreign.find(entry => isWithin(touchedPath, entry.folder));
      if (foreignFolder) {
        problems.add(`${record.op} ${touchedPath}: inside ${foreignFolder.label}`);
        continue;
      }
      if (own.some(entry => isWithin(touchedPath, entry.folder))) continue;
      if (system.some(entry => entry.kinds.has(record.kind) && isWithin(touchedPath, entry.folder))) continue;
      // a probe of a folder that holds a known one (the home folder, an upward search for a project file or for the
      // existing part of a path, a recursive mkdir): it lies in no client's folder
      const holdsKnownFolder = entry => isWithin(entry.folder, touchedPath) && comparable(entry.folder) !== comparable(touchedPath);
      if (PROBE_ONLY.has(record.kind) && [...own, ...foreign].some(holdsKnownFolder)) continue;
      problems.add(`${record.op} (${record.kind}) ${touchedPath}: outside every allowed folder`);
    }
  }
  return [...problems];
}

// The hooks/cc scripts a client's budgets name (session-start.js, pre-bash.js, ...): every one must have run.
function expectedScripts(client) {
  return [...new Set(Object.keys(installed.get(client).data.hookBudgetsMs).map(key => key.split(' ')[0]))];
}

function loadedScripts(client, records) {
  const guards = path.join(installed.get(client).configDir, 'hooks', 'cc');
  return new Set(records.filter(record => record.op === 'load' && isWithin(record.path, guards)).map(record => path.basename(record.path)));
}

// ---- OpenCode driver ----------------------------------------------------------------------------------------------

// The OpenCode 2 plugin host, reduced to what a plugin's setup() gets (location, tool, permission, shell, session,
// event domains; the shape of docs/OPENCODE-FACTS.md §5): loads every plugins/*.js of the config dir, runs the
// steps in order, then the plugins' cleanup. Prints { registered, used } hook names and the refused steps (index and error message).
function openCodeDriver(configDir, steps) {
  return `
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const configDir = ${JSON.stringify(configDir)};
const directory = ${JSON.stringify(project)};
const steps = ${JSON.stringify(steps)};
const hooks = {};
const queue = [];
let wake = null;
const domain = name => ({ hook: async (hookName, callback) => { hooks[name + '.' + hookName] = callback; return { dispose: async () => {} }; } });
const subscribe = ({ signal } = {}) => ({
  async *[Symbol.asyncIterator]() {
    if (signal) signal.addEventListener('abort', () => { if (wake) wake(); });
    while (!(signal && signal.aborted)) {
      if (queue.length > 0) { yield queue.shift(); continue; }
      await new Promise(resolve => { wake = resolve; });
      wake = null;
    }
  },
});
const ctx = {
  location: { directory, project: { id: 'iso', directory } },
  tool: domain('tool'), permission: domain('permission'), shell: domain('shell'),
  session: { ...domain('session'), synthetic: async input => ({ id: 'msg_synthetic', ...input }) },
  event: { subscribe },
};
const cleanups = [];
for (const name of fs.readdirSync(path.join(configDir, 'plugins')).filter(name => name.endsWith('.js'))) {
  const plugin = (await import(pathToFileURL(path.join(configDir, 'plugins', name)).href)).default;
  cleanups.push(await plugin.setup(ctx));
}
const used = new Set();
const refused = [];
for (const [index, step] of steps.entries()) {
  if (step.event) {
    queue.push(step.event);
    if (wake) wake();
    for (let tick = 0; tick < 3; tick++) await new Promise(resolve => setImmediate(resolve));
    for (const cleanup of cleanups) if (cleanup.whenIdle) await cleanup.whenIdle();
    continue;
  }
  used.add(step.hook);
  if (!hooks[step.hook]) continue;
  // a refusal is an error thrown from the hook
  try { await hooks[step.hook](step.input); } catch (error) { refused.push({ index, message: String(error && error.message) }); }
}
for (const cleanup of cleanups) await cleanup();
process.stdout.write(JSON.stringify({ registered: Object.keys(hooks), used: [...used], refused }));
`;
}

// ---- browser profiles ---------------------------------------------------------------------------------------------

// Stale profile folders for the sweep (sweep.js deletes a profile unused for an hour): one Playwright profile in the
// %TEMP% root, which no client owns, and one in each client's own <temp>/<tempName>/browser-profiles.
const TEMP_ROOT_PROFILE = 'playwright_chromiumdev_profile-iso';
const STALE_PROFILE_AGE_MS = 2 * 60 * 60 * 1000;
const sweptClients = new Set();

const ownProfile = client => path.join(baseEnv.TEMP, installed.get(client).data.tempName, 'browser-profiles', 'x');
const tempRootProfile = () => path.join(baseEnv.TEMP, TEMP_ROOT_PROFILE);

function seedStaleProfile(folder) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'Local State'), '{}');
  const staleTime = new Date(Date.now() - STALE_PROFILE_AGE_MS);
  fs.utimesSync(folder, staleTime, staleTime);
}

function seedProfiles() {
  seedStaleProfile(tempRootProfile());
  for (const client of CLIENTS) seedStaleProfile(ownProfile(client));
}

// After a client's hooks ran (start and end sweeps included): its own stale profile is deleted, the one in the %TEMP%
// root is only counted, and the profiles of the clients whose hooks have not run yet are untouched.
function assertProfilesSwept(client) {
  sweptClients.add(client);
  assert.equal(fs.existsSync(ownProfile(client)), false, `${client}: its own stale profile ${ownProfile(client)} was not deleted`);
  assert.ok(fs.existsSync(path.join(tempRootProfile(), 'Local State')), `${client}: the profile in the %TEMP% root was changed`);
  for (const other of CLIENTS.filter(name => !sweptClients.has(name))) {
    assert.ok(fs.existsSync(path.join(ownProfile(other), 'Local State')), `${client}: ${other}'s profile ${ownProfile(other)} was changed`);
  }
}

// ---- set-up -------------------------------------------------------------------------------------------------------

function git(...args) {
  const result = spawnSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', env: baseEnv, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
}

// Variables a client names (config-dir variables, foreignRoots and ownedPaths variables, its variable prefix): taken
// out of the inherited environment unless the scratch home sets them.
function clientVariableNames() {
  const names = new Set();
  const prefixes = new Set();
  for (const client of CLIENTS) {
    const data = readJson(path.join(REPO_DIR, 'clients', client, 'files', 'hooks', 'cc', 'client.json'));
    for (const entry of [...data.configDirDefault, ...data.foreignRoots, ...data.ownedPaths, `$${data.configDirEnv}`]) {
      const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(entry);
      if (variable) names.add(variable[1].toUpperCase());
    }
    for (const name of data.gitBashEnv) names.add(name.toUpperCase());
    const prefix = /^([A-Z][A-Z0-9]*_)/.exec(data.configDirEnv);
    if (prefix) prefixes.add(prefix[1]);
  }
  prefixes.add('AGENT_SWEEP_');
  return { names, prefixes: [...prefixes] };
}

// ProgramData holds OpenCode's system config folder, which its guards read: a scratch one for the install (it writes the
// folders into clients.json) and for the hooks, so the real one is never read
const scratchProgramData = () => ({ ProgramData: path.join(layout.home, 'ProgramData') });

function isolatedEnv() {
  const env = scratchEnv(layout, scratchProgramData());
  const { names, prefixes } = clientVariableNames();
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (SCRATCH_VARIABLES.has(upper)) continue;
    if (names.has(upper) || prefixes.some(prefix => upper.startsWith(prefix)) || upper === 'NODE_OPTIONS') delete env[key];
  }
  const stateFile = path.join(fixtures, 'sweep-state.json');
  const msysFile = path.join(fixtures, 'sweep-msys.txt');
  fs.writeFileSync(stateFile, '{"procs":[],"cpu":1,"freeKB":8388608}');
  fs.writeFileSync(msysFile, '');
  return { ...env, AGENT_SWEEP_DRY: '1', AGENT_SWEEP_STATE_FILE: stateFile, AGENT_SWEEP_MSYS_FILE: msysFile };
}

before(() => {
  if (noPwsh) return;
  scratch = newScratchRoot();
  layout = newHome(scratch, 'home');
  project = path.join(scratch, 'project');
  fixtures = path.join(scratch, 'fixtures');
  traceDir = path.join(scratch, 'trace');
  for (const folder of [project, fixtures, traceDir]) fs.mkdirSync(folder, { recursive: true });
  const install = runInstall(layout, ['-Clients', 'all', '-Set', 'Essentials'], { extraEnv: scratchProgramData() });
  assert.equal(install.status, 0, install.output.slice(-4000));
  baseEnv = isolatedEnv();
  installed = new Map(CLIENTS.map(client => [client, readInstalledClient(client, baseEnv)]));
  seedProfiles();
  fs.writeFileSync(projectFile('readme.md'), 'old line\n');
  fs.writeFileSync(projectFile('notes.md'), 'old line\n');
  git('init', '-q', '-b', 'main');
  git('add', 'readme.md');
  git('commit', '-q', '-m', 'first');
});

after(() => removeScratchRoot(scratch));

// ---- tests --------------------------------------------------------------------------------------------------------

// A hook that throws still exits 0 (lib.main and the adapters fail open) and only logs the error to hooks.log in the
// client's temp folder: such a line fails the test. The adapters log nothing but failures (a crash, a guard not run in
// time or killed, a transcript not read), so every line of theirs counts; the hook lines count by their error forms.
const ADAPTER_LINE = /^\S+ (?:copilot-adapter|codex-adapter|opencode-guards): /;
const HOOK_FAILURE_LINE = /: (?:error:|\w*Error\b)|not run, |, killed$|ETIMEDOUT|ENOENT/;

function hookErrors(client) {
  const logFile = path.join(baseEnv.TEMP, installed.get(client).data.tempName, 'hooks.log');
  if (!fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, 'utf8').split(/\r?\n/)
    .filter(line => ADAPTER_LINE.test(line) || HOOK_FAILURE_LINE.test(line));
}

async function assertIsolated(client, logFiles, payloadNamed) {
  const leftovers = await waitForChildren(logFiles);
  assert.deepEqual(leftovers, [], `${client}: hook children still running after ${CHILD_WAIT_MS} ms (stopped)`);
  assert.deepEqual(hookErrors(client), [], `${client}: hooks that failed (hooks.log)`);
  const records = logFiles.flatMap(readTrace);
  assert.ok(records.length > 0, `${client}: the tracer logged nothing`);
  const missing = expectedScripts(client).filter(script => !loadedScripts(client, records).has(script));
  assert.deepEqual(missing, [], `${client}: hook scripts that never ran`);
  const problems = traceProblems(client, records, payloadNamed);
  assert.deepEqual(problems, [], `${client}: ${problems.length} paths outside its own folders:\n${problems.join('\n')}`);
}

// The texts a refusal of another client's folder carries (foreign.js through pre-bash, read-guard and the rest): the
// folder itself, or a search folder that holds one.
const FOREIGN_REFUSAL = /belongs to another agent client|holds another agent client's folder/;

// A refusal: exit 2 (Claude), or a deny decision on stdout (Claude's JSON form, Copilot, Codex).
function isRefusal(run) {
  if (run.status === 2) return true;
  try {
    const answer = JSON.parse(run.stdout);
    return (answer.hookSpecificOutput || answer).permissionDecision === 'deny';
  } catch {
    return false;
  }
}

// A refusal for naming another client's folder: the reason (stderr on exit 2, permissionDecisionReason on a deny)
// says so, which tells it from a refusal for another cause or a fail-closed adapter error.
function isForeignRefusal(run) {
  if (run.status === 2) return FOREIGN_REFUSAL.test(run.stderr);
  try {
    const answer = JSON.parse(run.stdout);
    const decision = answer.hookSpecificOutput || answer;
    return decision.permissionDecision === 'deny' && FOREIGN_REFUSAL.test(String(decision.permissionDecisionReason || ''));
  } catch {
    return false;
  }
}

for (const client of CLIENTS.filter(name => REGISTRATIONS[name])) {
  test(`isolation (dynamic): every ${client} hook entry point touches only ${client}'s own folders`, { skip: noPwsh }, async () => {
    const { configDir } = installed.get(client);
    const table = PAYLOADS[client](configDir);
    const registrations = REGISTRATIONS[client](configDir);
    assert.ok(registrations.length > 0, `${client}: no hooks registered`);
    for (const registration of registrations) {
      assert.ok(payloadsFor(registration, table).length > 0, `${client}: no payload for ${registration.event} ${registration.matcher || ''} (add one to the table)`);
    }
    const logFiles = [];
    const payloadNamed = [];
    for (const [event, payloads] of Object.entries(table)) {
      for (const payload of payloads) {
        const label = `${event}-${payload.tool_name || payload.source || ''}`;
        // every hook of the event that takes this payload runs, as the client runs them; one refusal refuses the call
        const runs = registrations.filter(registration => registration.event === event && matches(registration, payload))
          .map(registration => runNode(client, label, [registration.script, ...registration.args], JSON.stringify(payload), registration.budgetMs));
        assert.ok(runs.length > 0, `${client} ${label}: no registered hook takes this payload`);
        for (const run of runs) {
          assert.ok(run.status === 0 || run.status === 2, `${client} ${label}: exit ${run.status}\n${run.stderr}`);
          if (run.status === 0) assert.equal(run.stderr, '', `${client} ${label}: stderr on exit 0`);
          logFiles.push(run.logFile);
        }
        const refusals = runs.filter(isRefusal);
        if (EXPECT_REFUSAL.has(payload)) {
          assert.ok(runs.some(isForeignRefusal), `${client} ${label}: not refused as another client's folder: ${JSON.stringify(payload.tool_input)}\n${refusals.map(run => run.stderr || run.stdout).join('\n')}`);
        } else if (event === 'PreToolUse') {
          assert.deepEqual(refusals.map(run => run.stderr || run.stdout), [], `${client} ${label}: refused: ${JSON.stringify(payload.tool_input)}`);
        }
        payloadNamed.push(...payloadPaths(payload));
      }
    }
    assert.ok(BUDGET_CHECKS.get(client) > 0, `${client}: no hook run was checked against a budget`);
    await assertIsolated(client, logFiles, payloadNamed);
    assertProfilesSwept(client);
    TRACE_TESTS_DONE.add(client);
  });
}

test('isolation (dynamic): every opencode plugin hook touches only opencode\'s own folders', { skip: noPwsh || !CLIENTS.includes('opencode') }, async () => {
  const { configDir } = installed.get('opencode');
  const steps = openCodeSteps();
  const run = runNode('opencode', 'plugin', ['--input-type=module', '-e', openCodeDriver(configDir, steps)], '');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '', 'opencode: stderr on exit 0');
  const { registered, used, refused } = JSON.parse(run.stdout);
  assert.deepEqual(registered.filter(name => !used.includes(name)), [], 'plugin hooks without a step (add one to openCodeSteps)');
  assert.deepEqual(used.filter(name => !registered.includes(name)), [], 'steps for hooks the plugin does not register');
  const expectedRefusals = steps.flatMap((step, index) => (step.refused ? [index] : []));
  assert.deepEqual(refused.map(refusal => refusal.index), expectedRefusals, `opencode: refused steps\n${refused.map(refusal => `${refusal.index}: ${refusal.message}`).join('\n')}`);
  for (const refusal of refused) {
    assert.ok(FOREIGN_REFUSAL.test(refusal.message), `opencode step ${refusal.index}: refused for another cause: ${refusal.message}`);
  }
  await assertIsolated('opencode', [run.logFile], payloadPaths(steps));
  assertProfilesSwept('opencode');
  TRACE_TESTS_DONE.add('opencode');
});

test('allowed.json: every dynamic exception names its folder form and the kinds it allows', () => {
  const KINDS = new Set(['read', 'write', 'mkdir', 'remove', 'probe', 'spawn']);
  for (const entry of ALLOWED) {
    assert.match(entry.dynamicPath, /^(~|<temp>|<foreignRoots>|\$[A-Za-z_]\w*)(\/.+)?$/, JSON.stringify(entry));
    assert.ok(Array.isArray(entry.kinds) && entry.kinds.length > 0 && entry.kinds.every(kind => KINDS.has(kind)), JSON.stringify(entry));
  }
});

// An exception that no longer matches any access of any client's run outlives its reason and widens the test for nothing.
test('allowed.json: every dynamic exception let at least one traced access pass', { skip: noPwsh }, t => {
  const traced = [...Object.keys(REGISTRATIONS), 'opencode'].filter(client => CLIENTS.includes(client));
  const incomplete = traced.filter(client => !TRACE_TESTS_DONE.has(client));
  if (incomplete.length > 0) {
    t.skip(`the trace tests of ${incomplete.join(', ')} did not run to the end`);
    return;
  }
  const unused = ALLOWED.filter(entry => !USED_ENTRIES.has(entry)).map(entry => `${entry.client} ${entry.path} ${entry.dynamicPath}`);
  assert.deepEqual(unused, [], 'allowed.json entries no traced access used: remove them or fix the trace');
});

test('isolation (dynamic): every client takes part', { skip: noPwsh }, () => {
  const covered = [...Object.keys(REGISTRATIONS), 'opencode'];
  assert.deepEqual(CLIENTS.filter(client => !covered.includes(client)), [], 'a client without hook runs in this test');
});

// The GitHub Copilot CLI hook adapter (clients/copilot/files/hooks/copilot-adapter.mjs) in a scratch render of the
// copilot tree: its pure helpers, every event run as Copilot runs it (stdin JSON, stdout JSON, always exit 0), and the
// PowerShell coverage of the shell policy: every ask of core/policy/shell-policy.json in its PowerShell forms, and
// every ask case of tests/core/pre-bash.cases.json, comes back as a refusal (with the ask hint), never as a silent
// allow, because Copilot shows no hook question. The PowerShell cases of pre-bash.cases.json and the generated
// foreign-root cases also run through the copilot render's pre-bash.js, as tests/hooks/pre-bash.test.mjs does for the
// claude and opencode renders.
// TEMP and TMP point into the scratch folder and the sweep runs dry on an empty process list, so no test touches this
// PC's processes, its real temp folders or ~/.copilot.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_DIR, renderTo } from '../../tools/render.mjs';
import { readShellPolicy } from '../../tools/generators.mjs';
import { fillPlaceholders, foreignRootCases, guardFileCases, loadCases, placeholderValues } from '../core/pre-bash-cases.mjs';

const SCRATCH_DIR = path.join(process.env.AGENTS_TEST_SCRATCH_DIR || path.join(os.tmpdir(), 'claude'),
  `test-copilot-${crypto.randomBytes(6).toString('hex')}`);
const TREE_DIR = path.join(SCRATCH_DIR, 'tree');
const PROJECT_DIR = path.join(SCRATCH_DIR, 'project');
const TEMP_DIR = path.join(SCRATCH_DIR, 'tmp');
fs.mkdirSync(TEMP_DIR, { recursive: true });
fs.mkdirSync(PROJECT_DIR, { recursive: true });
const SWEEP_STATE_FILE = path.join(SCRATCH_DIR, 'sweep-state.json');
const SWEEP_MSYS_FILE = path.join(SCRATCH_DIR, 'sweep-msys.txt');
fs.writeFileSync(SWEEP_STATE_FILE, '{"procs":[]}');
fs.writeFileSync(SWEEP_MSYS_FILE, '');
// every child (adapter, guard scripts, detached sweep) inherits these; os.tmpdir() follows TEMP as well
Object.assign(process.env, {
  TEMP: TEMP_DIR, TMP: TEMP_DIR, AGENT_SWEEP_DRY: '1', AGENT_SWEEP_NO_CHILD: '1',
  AGENT_SWEEP_STATE_FILE: SWEEP_STATE_FILE, AGENT_SWEEP_MSYS_FILE: SWEEP_MSYS_FILE,
});
renderTo('copilot', TREE_DIR);
const MACHINE_MARKER = 'machine rule marker 7f3a';
fs.mkdirSync(path.join(TREE_DIR, 'rules'), { recursive: true });
fs.writeFileSync(path.join(TREE_DIR, 'rules', 'machine.md'), `# This PC\n\n- ${MACHINE_MARKER}\n`);

const ADAPTER = path.join(TREE_DIR, 'hooks', 'copilot-adapter.mjs');
const PRE_BASH = path.join(TREE_DIR, 'hooks', 'cc', 'pre-bash.js');
const adapter = await import(pathToFileURL(ADAPTER).href);
const HOOK_TIMEOUT_MS = 30000;
const FOREIGN_FILE = path.join(os.homedir(), '.claude', 'settings.json').replace(/\\/g, '/');
const FOREIGN_REFUSAL = 'belongs to another agent client';

after(() => fs.rmSync(SCRATCH_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));

// hooks.log of the scratch TEMP: a guard that crashed logs "<hook>: error: ..." there, and a crash must fail a test
// even where the hook's exit code looks right.
const HOOK_LOG_FILE = path.join(TEMP_DIR, 'copilot', 'hooks.log');

function hookLogSize() {
  try {
    return fs.statSync(HOOK_LOG_FILE).size;
  } catch {
    return 0;
  }
}

function assertNoGuardCrashSince(size) {
  if (hookLogSize() === 0) return;
  const content = fs.readFileSync(HOOK_LOG_FILE);
  const appended = (content.length >= size ? content.subarray(size) : content).toString('utf8');
  assert.deepEqual(appended.split('\n').filter(line => /: error: /.test(line)), [], 'a guard logged an internal error');
}

// One adapter run: { status, stdout, stderr, answer } (answer = parsed stdout, or null when it is empty).
function runAdapter(eventName, payload, { rawInput } = {}) {
  const logSizeBefore = hookLogSize();
  const result = spawnSync(process.execPath, [ADAPTER, eventName], {
    input: rawInput ?? JSON.stringify(payload), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
  });
  assertNoGuardCrashSince(logSizeBefore);
  const stdout = result.stdout || '';
  return { status: result.status, stdout, stderr: result.stderr || '', answer: stdout.trim() === '' ? null : JSON.parse(stdout) };
}

const preTool = (toolName, toolInput, cwd = PROJECT_DIR) => runAdapter('pre-tool', {
  hook_event_name: 'PreToolUse', session_id: 'test', cwd, tool_name: toolName, tool_input: toolInput,
});

function assertDenied(result, text) {
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.answer, `expected a refusal; stderr: ${result.stderr}`);
  assert.equal(result.answer.permissionDecision, 'deny');
  assert.ok(result.answer.permissionDecisionReason.includes(text), result.answer.permissionDecisionReason);
}

function assertAllowed(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '', `expected no answer; stdout: ${result.stdout}`);
}

// --- pure helpers ---

test('normalizePayload reads camelCase payloads and parses a JSON toolArgs text', () => {
  const payload = adapter.normalizePayload({ sessionId: 's1', cwd: 'C:/p', toolName: 'powershell', toolArgs: '{"command":"git push"}' });
  assert.equal(payload.session_id, 's1');
  assert.equal(payload.tool_name, 'powershell');
  assert.deepEqual(payload.tool_input, { command: 'git push' });
  const patch = '*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n';
  assert.equal(adapter.normalizePayload({ tool_name: 'Edit', tool_input: patch }).tool_input, patch);
});

// The adapter had its own patch parser: a header with leading spaces named no file, so the edit reached no guard. It
// now uses hooks/cc/patch.js (tests/core/patch.test.mjs).
test('pre-tool reads space-led patch headers through the shared parser', () => {
  const foreign = path.join(os.homedir(), '.codex', 'config.toml').replace(/\\/g, '/');
  assertDenied(preTool('Edit', `*** Begin Patch\n *** Update File: ${foreign}\n@@\n-a\n+b\n*** End Patch\n`), FOREIGN_REFUSAL);
  const deleted = path.join(PROJECT_DIR, 'gone.txt');
  const result = preTool('apply_patch', { input: `*** Begin Patch\n  *** Delete File: ${deleted.replace(/\\/g, '/')}\n*** End Patch\n` });
  assertDenied(result, `hook pre-edit-write: deleting ${deleted} needs`);
});

test('pre-tool names every file a patch deletes', () => {
  const first = path.join(PROJECT_DIR, 'a.txt');
  const second = path.join(PROJECT_DIR, 'src', 'b.ts');
  const text = `*** Begin Patch\n*** Delete File: ${first.replace(/\\/g, '/')}\n*** Delete File: ${second.replace(/\\/g, '/')}\n*** End Patch\n`;
  assertDenied(preTool('apply_patch', { input: text }), `hook pre-edit-write: deleting ${first}, ${second} needs`);
});

// An edit under a key the adapter does not read (file) reached no guard.
test('pre-tool refuses an edit that names no file path the guard can read', () => {
  const foreign = path.join(os.homedir(), '.codex', 'config.toml').replace(/\\/g, '/');
  assertDenied(preTool('edit', { file: foreign, old_str: 'a', new_str: 'b' }), 'names no file path the guard can read');
  assertDenied(preTool('Edit', 'replace a with b'), 'names no file path the guard can read');
  assertDenied(preTool('apply_patch', { input: '*** Begin Patch\n*** End Patch\n' }), 'names no file path the guard can read');
});

// A shell call with its command under another key (script) ran unchecked.
test('pre-tool refuses a shell call with input but no command text; an empty call passes', () => {
  assertDenied(preTool('powershell', { script: 'git push' }), adapter.UNREADABLE_SHELL);
  assertDenied(preTool('powershell', { command: '', description: 'push' }), adapter.UNREADABLE_SHELL);
  assertAllowed(preTool('powershell', {}));
  assertAllowed(preTool('write_powershell', { shellId: '1', input: '' }));
});

test('editPayloads gives one Edit per patched file (move targets included) and Write for a created file', () => {
  const cwd = path.join(SCRATCH_DIR, 'p');
  const patch = '*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n@@\n-x\n+y\n*** Delete File: c.txt\n*** End Patch\n';
  assert.deepEqual(adapter.editPayloads(patch, cwd).map(edit => [edit.tool_name, edit.tool_input.file_path]),
    [['Edit', path.join(cwd, 'a.txt')], ['Edit', path.join(cwd, 'b.txt')], ['Edit', path.join(cwd, 'c.txt')]]);
  assert.equal(adapter.editPayloads(patch, cwd, { includeDeleted: false }).length, 2);
  assert.deepEqual(adapter.editPayloads({ path: 'n.txt', file_text: 'hi' }, cwd),
    [{ tool_name: 'Write', tool_input: { file_path: path.join(cwd, 'n.txt'), content: 'hi' } }]);
  assert.deepEqual(adapter.editPayloads({ path: 'n.txt', old_str: 'a', new_str: 'b' }, cwd),
    [{ tool_name: 'Edit', tool_input: { file_path: path.join(cwd, 'n.txt'), old_string: 'a', new_string: 'b' } }]);
  assert.deepEqual(adapter.editPayloads({ input: patch }, cwd).length, 3);
});

test('toolKind sorts Copilot tool names into shell, edit, pass and read (every unknown or MCP tool is read)', () => {
  const kinds = Object.fromEntries(['Bash', 'powershell', 'write_powershell', 'Edit', 'apply_patch', 'create', 'Read', 'view',
    'Grep', 'Glob', 'report_intent', 'ask_user', 'task', 'github-mcp-server-get_file_contents', ''].map(name => [name, adapter.toolKind(name)]));
  assert.deepEqual(kinds, { Bash: 'shell', powershell: 'shell', write_powershell: 'shell', Edit: 'edit', apply_patch: 'edit',
    create: 'edit', Read: 'read', view: 'read', Grep: 'read', Glob: 'read', report_intent: 'pass', ask_user: 'pass', task: 'pass',
    'github-mcp-server-get_file_contents': 'read', '': 'read' });
});

test('isKeystrokeCall knows a keystroke call by a write_* shell name or by a shell id with text, whatever the name', () => {
  assert.equal(adapter.isKeystrokeCall('write_powershell', { input: 'x' }), true);
  assert.equal(adapter.isKeystrokeCall('send_keys', { shellId: 'a1', input: 'git push{enter}' }), true);
  assert.equal(adapter.isKeystrokeCall('mystery', { shell_id: 3, text: 'x' }), true);
  assert.equal(adapter.isKeystrokeCall('powershell', { command: 'git status' }), false);
  assert.equal(adapter.isKeystrokeCall('read_powershell', { shellId: 'a1', delay: 5 }), false);
  assert.equal(adapter.isKeystrokeCall('write_file', { path: 'a.txt', content: 'x' }), false);
  assert.equal(adapter.isKeystrokeCall('Bash', { command: 'git status', shellId: 'x' }), false);
  assert.equal(adapter.isKeystrokeCall('powershell', { command: 'npm test', shellId: 'x' }), false);
});

test('keystrokeRefusalOf refuses input that leaves PowerShell waiting for more, split across calls', () => {
  for (const input of ['git reset `{enter}', 'git `{enter}', 'git @({enter}', 'echo a |{enter}', 'x [{enter}', 'if ($a) {{enter}',
    "$h = @'{enter}", '$h = @"{enter}', "echo 'open{enter}", 'echo "open{enter}']) {
    assert.equal(adapter.keystrokeRefusalOf({ input }), adapter.PARTIAL_LINE_REFUSAL, input);
  }
  for (const input of ["echo 'it''s'{enter}", 'echo "a b"{enter}', "echo ok # don't{enter}", 'echo `{enter}x{enter}']) {
    assert.equal(adapter.keystrokeRefusalOf({ input }), null, input);
  }
});

// ADAPT-12: a quote inside a here-string body opens nothing
test('keystrokeRefusalOf reads a here-string as one literal block: an apostrophe inside it is no open quote, a block never closed is', () => {
  for (const input of ["$t = @'{enter}it's{enter}'@{enter}", '$t = @"{enter}say "hi"{enter}"@{enter}', "$t = @'{enter}'@{enter}",
    "$t = @'{enter}it's{enter}'@{enter}echo 'done'{enter}", "$t = @'{enter}a{enter}'@{enter}$u = @\"{enter}it's{enter}\"@{enter}"]) {
    assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', input }), null, input);
  }
  for (const input of ["$t = @'{enter}it's{enter}", "$t = @'{enter}a{enter}'@{enter}echo 'open{enter}", "$t = @'{enter}a{enter}\"@{enter}"]) {
    assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', input }), adapter.PARTIAL_LINE_REFUSAL, input);
  }
});

test('keystrokeRefusalOf reads every key-text field: a non-text field, two non-empty fields or text under another name is refused', () => {
  const refusal = adapter.UNREADABLE_KEYS_REFUSAL;
  assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', command: '', input: 'git push{enter}' }), null);
  assert.equal(adapter.shellTextOf('write_powershell', { shellId: '1', command: '', input: 'git push{enter}' }), 'git push\n');
  assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', command: 'echo ok{enter}', input: 'git push{enter}' }), refusal);
  assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', command: '', input: ['git push'] }), refusal);
  assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', command: 'x{enter}', input: null }), refusal);
  assert.equal(adapter.keystrokeRefusalOf({ shellId: '1', cmd: 'git push{enter}' }), refusal);
  assert.equal(adapter.keystrokeRefusalOf({ shellId: '1' }), null);
});

test('keystrokeRefusalOf refuses a line left without Enter, keys that are no text and line-editing keys', () => {
  assert.equal(adapter.keystrokeRefusalOf({ input: 'git status{enter}' }), null);
  assert.equal(adapter.keystrokeRefusalOf({ input: 'git status\n' }), null);
  assert.equal(adapter.keystrokeRefusalOf({ input: 'git status{enter}  ' }), null);
  assert.equal(adapter.keystrokeRefusalOf({ input: '' }), null);
  assert.equal(adapter.keystrokeRefusalOf({ input: 'git pu' }), adapter.PARTIAL_LINE_REFUSAL);
  assert.equal(adapter.keystrokeRefusalOf({ input: 'git status{enter}git pu' }), adapter.PARTIAL_LINE_REFUSAL);
  assert.equal(adapter.keystrokeRefusalOf({ input: ['git', 'push'] }), adapter.UNREADABLE_KEYS_REFUSAL);
  assert.equal(adapter.keystrokeRefusalOf({ input: 'x{tab}{enter}' }), adapter.LINE_EDIT_REFUSAL);
  assert.equal(adapter.shellTextOf('write_powershell', { input: 'git pu' }), null);
});

test('bareInterpreterOf finds an interpreter started bare (only interactive flags), and nothing else', () => {
  const bare = ['python', 'python3.exe', 'py -i', 'node', 'node -i', 'pwsh', 'pwsh -NoProfile', 'pwsh -NoProfile -NoLogo -NoExit',
    'powershell.exe -noprofile', 'cmd', 'bash', 'sh -i', 'irb', 'deno', 'bun', 'psql -q', 'sqlite3', '  node  '];
  bare.push('C:\\Windows\\System32\\cmd.exe', '& python', 'cmd /k', 'bash -l', 'bash --login', 'pwsh -nop', 'pwsh -nol',
    'powershell -ExecutionPolicy Bypass', 'python -i x.py', 'python -', 'python3.12', 'pwsh -NoExit -Command x');
  // a REPL or remote shell started with other flags, a host or after another command (ADAPT-04)
  bare.push('py -3', 'py -3.12', 'python -u', 'python -B -E', 'node --interactive', 'cmd /q', 'ipython', 'wsl', 'wsl -d Ubuntu', 'wsl ~',
    'ssh me@host', 'ssh -p 2222 -i key.pem me@host', 'Enter-PSSession', 'Enter-PSSession -ComputerName box');
  bare.push('ssh -F config me@host', 'ssh -4 -A me@host');
  // range review round 2: -B and -P take a value, so the host is the only word left
  bare.push('ssh -B eth0 host', 'ssh -P tag host', 'ssh -oStrictHostKeyChecking=no host');
  // a later -t asks for a terminal again; -l and -o take T as their value
  bare.push('ssh -T -t host', 'ssh -Tt host', 'ssh -l T host', 'ssh -lT host', 'ssh -o T host');
  for (const command of bare) assert.ok(adapter.bareInterpreterOf(command), command);
  const chained = ['Set-Location tests; python', 'Set-Location tests\npython', 'Set-Location tests\r\npython\r\n', 'python;', 'git status && node',
    'git status || python -u', 'Set-Location tests{enter}python'.replace('{enter}', '\n'), 'echo "a;b"; ssh host'];
  for (const command of chained) assert.ok(adapter.bareInterpreterOf(command), JSON.stringify(command));
  const notBare = ['python x.py', 'python -c "print(1)"', 'py -m pip list', 'node server.js', 'node -e "1"', 'pwsh -Command x',
    'pwsh -File x.ps1', 'cmd /c dir', 'bash -lc "ls"', 'bash <<< "ls"', 'Get-Content x.py | python',
    'sqlite3 x.db', 'psql -U me db', 'Write-Output python', 'git status', 'npm test', 'py -3 x.py', 'python -u x.py', 'ssh host ls',
    'ssh -i key.pem host uptime', 'wsl ls', 'wsl -d Ubuntu -e ls', 'ipython x.py', 'git commit -m "fix; python"', 'echo "x\npython"',
    "Write-Output @'\npython\n'@", 'git status; npm test', 'git status && git log',
    // RR-AD-02: ssh flags are case-sensitive and -V, -G, -Q print and exit
    'ssh -V', 'ssh -G github.com', 'ssh -Q cipher', 'ssh -f backup-host uptime',
    // range review round 2: -f in any flag group backgrounds ssh
    'ssh -fN host', 'ssh -Nf host', 'ssh -f host',
    // owner's choice 2026-11-28: -T (no terminal, a login test) runs
    'ssh -T git@github.com', 'ssh -Tv host', 'ssh -vT -p 22 host',
    // RR-AD-03: an apostrophe inside a here-string opens no quote, and its lines are no commands
    "$m = @'\nfix: don't break\nnode\n'@\ngit status"];
  for (const command of notBare) assert.equal(adapter.bareInterpreterOf(command), null, JSON.stringify(command));
});

test('a REPL started after a here-string that holds an apostrophe is still found (RR-AD-03)', () => {
  assert.equal(adapter.bareInterpreterOf("@'\ndon't\n'@\npython"), 'python');
});

test('pre-tool refuses an async shell call that starts a REPL after another command, whatever the line break', () => {
  for (const command of ['Set-Location tests; python', 'Set-Location tests\npython', 'python;', 'py -3', 'ssh me@host', 'Enter-PSSession']) {
    assertDenied(preTool('powershell', { command, mode: 'async' }), 'started bare goes on reading input');
  }
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'Set-Location tests{enter}python{enter}' }), 'started bare goes on reading input');
});

test('refusalOf turns exit 2, deny and ask into a refusal text, the ask with the hint, and lets the rest pass', () => {
  assert.equal(adapter.refusalOf({ status: 2, stdout: '', stderr: 'hook x: no.\n' }), 'hook x: no.');
  const ask = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask',
    permissionDecisionReason: 'git push needs your confirmation (skipped in Bypass permissions mode)' } });
  assert.equal(adapter.refusalOf({ status: 0, stdout: ask, stderr: '' }), `hook pre-bash: git push needs your confirmation. ${adapter.ASK_HINT}.`);
  const deny = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'plan mode' } });
  assert.equal(adapter.refusalOf({ status: 0, stdout: deny, stderr: '' }), 'plan mode');
  assert.equal(adapter.refusalOf({ status: 0, stdout: '', stderr: '' }), null);
  assert.equal(adapter.refusalOf({ status: -1, stdout: '', stderr: '' }), null);
});

test('guardFailureOf names a guard that did not answer (any exit but 0 and 2) with its first stderr line or error', () => {
  assert.equal(adapter.guardFailureOf('pre-bash.js', { status: 0, stdout: '', stderr: '', error: '' }), null);
  assert.equal(adapter.guardFailureOf('pre-bash.js', { status: 2, stdout: '', stderr: 'no', error: '' }), null);
  assert.equal(adapter.guardFailureOf('pre-bash.js', { status: 1, stdout: '', stderr: '\nError: Cannot find module x\n  at y\n', error: '' }),
    'hook pre-bash.js failed (exit 1): Error: Cannot find module x. Use: reinstall this client (install.ps1 -Clients copilot).');
  assert.match(adapter.guardFailureOf('pre-read.js', { status: -1, stdout: '', stderr: '', error: 'spawnSync node ETIMEDOUT' }),
    /^hook pre-read\.js failed \(exit -1\): spawnSync node ETIMEDOUT\. /);
});

// Z4-02: a guard that ran out of time is no broken install, so the model is told to retry, not to reinstall
test('guardFailureOf tells the model to run the call again, not to reinstall, for a guard that ran out of time', () => {
  const outOfTime = adapter.guardFailureOf('pre-bash.js', { status: -1, stdout: '', stderr: '', error: 'the hook event\'s time ran out' });
  const killed = adapter.guardFailureOf('pre-bash.js', { status: -1, stdout: '', stderr: '', error: 'spawnSync node ETIMEDOUT' });
  for (const text of [outOfTime, killed]) {
    assert.match(text, /Use: run the call again/);
    assert.ok(!/reinstall/.test(text), text);
  }
  assert.match(adapter.guardFailureOf('pre-bash.js', { status: -1, stdout: '', stderr: '', error: 'spawnSync node ENOENT' }), /reinstall this client/);
  assert.match(adapter.guardFailureOf('pre-bash.js', { status: 1, stdout: '', stderr: 'boom', error: '' }), /reinstall this client/);
});

test('shellTextOf turns the keys of a write_* tool into text: {enter} a newline, ${name} and other {Word} kept, Tab/Escape refused', () => {
  assert.equal(adapter.shellTextOf('write_powershell', { shellId: '1', input: 'git push{ENTER}{enter}' }), 'git push\n\n');
  assert.equal(adapter.shellTextOf('write_powershell', { input: 'echo ${env}x{enter}' }), 'echo ${env}x\n');
  assert.equal(adapter.shellTextOf('write_powershell', { input: 'echo ${env}{tab}x{Escape}' }), null);
  assert.equal(adapter.shellTextOf('write_powershell', { input: 'Invoke-Command {Remove-Item}{enter}' }), 'Invoke-Command {Remove-Item}\n');
  assert.equal(adapter.shellTextOf('powershell', { command: 'git status{enter}' }), 'git status{enter}');
});

test('transcriptFromEvents keeps user and assistant messages and turns tool requests into tool_use blocks', () => {
  const lines = adapter.transcriptFromEvents([
    { type: 'session.start', data: {} },
    { type: 'user.message', data: { content: 'hi' } },
    { type: 'assistant.message', data: { content: '', toolRequests: [{ toolCallId: '1', name: 'ask_user', arguments: { question: 'ok?' } }] } },
    { type: 'tool.execution_start', data: {} },
    { type: 'assistant.message', data: { content: 'Done.' } },
  ]);
  assert.deepEqual(lines, [
    { type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'ask_user', input: { question: 'ok?' } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
  ]);
});

// --- events as Copilot runs them ---

test('the hooks template runs the adapter with node for each event it handles', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'optimize-agents.hooks.json'), 'utf8'));
  assert.equal(template.version, 1);
  const events = Object.entries(template.hooks).map(([event, entries]) => {
    assert.equal(entries.length, 1, event);
    const [entry] = entries;
    assert.deepEqual([entry.type, entry.exec, entry.args[0]], ['command', 'node', '<CFG>/hooks/copilot-adapter.mjs'], event);
    return entry.args[1];
  });
  assert.deepEqual(events.sort(), ['permission-request', 'post-tool', 'pre-compact', 'pre-tool', 'prompt', 'session-end', 'session-start', 'stop']);
  const timeouts = Object.fromEntries(Object.values(template.hooks).map(([entry]) => [entry.args[1], entry.timeoutSec]));
  assert.deepEqual(timeouts, adapter.EVENT_TIMEOUT_SEC, 'the adapter\'s deadlines follow the template\'s timeoutSec');
});

// Z1-03: PostToolUse starts the adapter only for the edit tools (it answers nothing after any other tool). A PreToolUse
// matcher stays out: whether Copilot applies a regex matcher to PascalCase entries is unprobed, and a misread one would
// switch the guards off.
test('the PostToolUse entry has a matcher that names exactly the adapter\'s edit tools, in any case; no other event has one', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'optimize-agents.hooks.json'), 'utf8'));
  const matcher = new RegExp(template.hooks.PostToolUse[0].matcher);
  for (const name of adapter.EDIT_TOOLS) {
    const pascal = name.replace(/(^|_)([a-z])/g, (_, underscore, letter) => underscore + letter.toUpperCase());
    for (const variant of [name, pascal, name.toUpperCase()]) assert.ok(matcher.test(variant), variant);
  }
  for (const name of ['powershell', 'Bash', 'view', 'Read', 'report_intent', 'edit_file', 'multi', 'xedit', 'write_powershell', 'github-mcp-server-edit']) {
    assert.ok(!matcher.test(name), name);
    assert.notEqual(adapter.toolKind(name), 'edit', name);
  }
  for (const [event, [entry]] of Object.entries(template.hooks)) {
    if (event !== 'PostToolUse') assert.equal(entry.matcher, undefined, event);
  }
});

// Copilot reads every *.json below hooks/ as a hook file and logs an error for one without a "hooks" object.
test('every JSON file below the render\'s hooks/ folder is a valid Copilot hook file', () => {
  const hooksDir = path.join(TREE_DIR, 'hooks');
  const jsonFiles = fs.readdirSync(hooksDir, { recursive: true }).filter(name => name.endsWith('.json'));
  assert.ok(jsonFiles.length >= 2, jsonFiles.join(', '));
  for (const name of jsonFiles) {
    const document = JSON.parse(fs.readFileSync(path.join(hooksDir, name), 'utf8'));
    assert.equal(document.version, 1, name);
    assert.equal(typeof document.hooks, 'object', name);
    assert.ok(document.hooks !== null && !Array.isArray(document.hooks), name);
  }
});

test('pre-tool refuses reads, searches and edits of another client\'s folders with a deny decision on stdout', () => {
  assertDenied(preTool('Read', { path: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertDenied(preTool('view', { path: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertDenied(preTool('Grep', { pattern: 'x', paths: path.dirname(FOREIGN_FILE), output_mode: 'content' }), FOREIGN_REFUSAL);
  assertDenied(preTool('Glob', { pattern: '**/*.json', paths: path.dirname(FOREIGN_FILE) }), FOREIGN_REFUSAL);
  const patch = `*** Begin Patch\n*** Update File: ${FOREIGN_FILE}\n@@\n-a\n+b\n*** End Patch\n`;
  assertDenied(preTool('Edit', patch), FOREIGN_REFUSAL);
  assertDenied(preTool('create', { path: FOREIGN_FILE, file_text: '{}' }), FOREIGN_REFUSAL);
});

test('pre-tool refuses view and grep of a secret file in any folder, and lets an env template pass', () => {
  const secretRefusal = 'is a secret file';
  assertDenied(preTool('view', { path: path.join(PROJECT_DIR, '.env') }), secretRefusal);
  assertDenied(preTool('view', { path: path.join(os.homedir(), '.ssh', 'id_rsa') }), secretRefusal);
  // a broad glob is refused where it reaches a secret file on disk
  fs.writeFileSync(path.join(PROJECT_DIR, 'cert.pem'), 'x\n');
  try {
    assertDenied(preTool('grep', { pattern: 'TOKEN', glob: '*.pem' }), secretRefusal);
  } finally {
    fs.rmSync(path.join(PROJECT_DIR, 'cert.pem'));
  }
  assertAllowed(preTool('view', { path: path.join(PROJECT_DIR, '.env.example') }));
});

test('pre-tool lets project reads, edits, plain commands and unguarded tools pass with no output', () => {
  assertAllowed(preTool('Read', { path: path.join(PROJECT_DIR, 'a.txt') }));
  assertAllowed(preTool('Edit', '*** Begin Patch\n*** Add File: notes.txt\n+hello\n*** End Patch\n'));
  assertAllowed(preTool('Bash', { command: 'git status', description: 'status' }));
  assertAllowed(preTool('report_intent', { intent: 'x' }));
});

test('pre-tool turns a pre-bash ask into a deny with the hint, for Claude-shaped and camelCase payloads', () => {
  assertDenied(preTool('Bash', { command: 'git push origin main' }), adapter.ASK_HINT);
  assertDenied(runAdapter('pre-tool', { sessionId: 'test', cwd: PROJECT_DIR, toolName: 'powershell', toolArgs: '{"command":"Remove-Item x"}' }),
    adapter.ASK_HINT);
});

test('pre-tool judges a powershell call with mode async as a background run: an unbounded wait loop is denied', () => {
  const loop = 'while (-not (Test-Path x)) { Start-Sleep 5 }';
  assertDenied(preTool('powershell', { command: loop, mode: 'async' }), 'background wait loop');
  // in the foreground any sleep-based wait loop polls: denied too, with its own reason
  assertDenied(preTool('powershell', { command: loop, mode: 'sync' }), 'sleep-based wait loop');
  const boundedLoop = 'foreach ($i in 1..10) { if (Test-Path x) { break }; Start-Sleep 5 }';
  assertAllowed(preTool('powershell', { command: boundedLoop, mode: 'async' }));
});

test('pre-tool reads the keys write_powershell types: git push{enter} is an ask, so a deny with the hint', () => {
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git push{enter}' }), adapter.ASK_HINT);
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git status{enter}git push{Enter}' }), adapter.ASK_HINT);
  assertAllowed(preTool('write_powershell', { shellId: '1', input: 'git status{enter}' }));
  // a line-editing or history key makes the shell run text the guards never saw
  assert.equal(adapter.shellTextOf('write_powershell', { input: 'git pushh{backspace}{enter}' }), null);
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git pushh{backspace}{enter}' }), 'edits the line or recalls history');
  assertDenied(preTool('write_powershell', { shellId: '1', input: '{up}{enter}' }), 'edits the line or recalls history');
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'x{ctrl+a}git push{enter}' }), 'edits the line or recalls history');
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git{tab}push{enter}' }), 'edits the line or recalls history');
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'Write-Output x{esc}git push{enter}' }), 'edits the line or recalls history');
});

test('pre-tool refuses keys that leave a line unfinished, since the next input would join it unseen', () => {
  // "git pu" now and "sh{enter}" next would run git push, and neither call shows it whole
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git pu' }), 'not run yet');
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git status{enter}git pu' }), 'not run yet');
  assertDenied(preTool('write_powershell', { shellId: '1', input: 'git reset `{enter}' }), 'not run yet');
  assertDenied(preTool('write_powershell', { shellId: '1', input: "git @({enter}" }), 'not run yet');
  assertAllowed(preTool('write_powershell', { shellId: '1', input: '' }));
  assertAllowed(preTool('Bash', { command: 'git status', shellId: 'x' }));
  assertAllowed(preTool('powershell', { command: 'npm test', shellId: 'x' }));
  assertDenied(preTool('write_powershell', { shellId: '1', command: 'echo ok{enter}', input: 'git push{enter}' }), 'not plain text');
});

test('pre-tool lets Copilot\'s text-only tools pass: prose that looks like a secret file name is no path', () => {
  assertAllowed(preTool('task', { prompt: 'Generate a self-signed cert and save it as server.key' }));
  assertAllowed(preTool('update_todo', { todos: 'save the cert as server.key' }));
  assertAllowed(preTool('store_memory', { fact: 'keys live in server.key' }));
});

test('pre-tool checks keys sent to a running shell by any tool name: a shell id with text is a keystroke call', () => {
  assertDenied(preTool('send_shell_input', { shellId: '1', input: 'git push{enter}' }), adapter.ASK_HINT);
  assertDenied(preTool('send_shell_input', { shell_id: '1', text: 'git pu' }), 'not run yet');
  assertDenied(preTool('send_shell_input', { shellId: '1', input: { keys: 'git push' } }), 'not plain text');
  assertAllowed(preTool('send_shell_input', { shellId: '1', input: 'git status{enter}' }));
});

test('pre-tool refuses an async call that starts an interpreter bare, whose later input the guards would check as PowerShell', () => {
  assertDenied(preTool('powershell', { command: 'python', mode: 'async' }), 'goes on reading input itself');
  assertDenied(preTool('powershell', { command: 'pwsh -NoProfile', mode: 'async' }), 'goes on reading input itself');
  // only an async call keeps a shell that later input goes to
  assertDenied(preTool('powershell', { command: 'python', mode: 'sync' }), 'goes on reading input itself');
  assertDenied(preTool('powershell', { command: 'C:\\Windows\\System32\\cmd.exe', mode: 'async' }), 'goes on reading input itself');
  assertAllowed(preTool('powershell', { command: 'node -v', mode: 'async' }));
  assertAllowed(preTool('powershell', { command: 'python -c "print(1)"', mode: 'async' }));
  assertAllowed(preTool('powershell', { command: 'node server.js', mode: 'async' }));
});

test('pre-tool hands MCP and other unknown tools to pre-read: a foreign or secret path in their input is denied', () => {
  assertDenied(preTool('github-mcp-server-get_file_contents', { path: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertDenied(preTool('filesystem-read_file', { args: { files: [FOREIGN_FILE] } }), FOREIGN_REFUSAL);
  assertDenied(preTool('some_tool', FOREIGN_FILE), FOREIGN_REFUSAL);
  assertDenied(preTool('filesystem-read_file', { path: path.join(PROJECT_DIR, '.env') }), 'is a secret file');
  assertAllowed(preTool('filesystem-read_file', { path: path.join(PROJECT_DIR, 'a.txt') }));
  assertAllowed(preTool('ask_user', { question: `May I read ${FOREIGN_FILE}?` }));
});

test('pre-tool refuses a patch that deletes a file as it refuses rm: a deny with the ask hint', () => {
  const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\n*** Delete File: old.txt\n*** End Patch\n';
  const result = preTool('Edit', patch);
  assertDenied(result, adapter.ASK_HINT);
  assert.ok(result.answer.permissionDecisionReason.startsWith(`hook pre-edit-write: deleting ${path.join(PROJECT_DIR, 'old.txt')} needs`),
    result.answer.permissionDecisionReason);
  assertDenied(preTool('apply_patch', { input: patch }), adapter.ASK_HINT);
});

test('pre-tool passes a pre-bash block on as a deny with its replacement', () => {
  assertDenied(preTool('Bash', { command: 'Get-ChildItem -Recurse' }), 'Use: fd');
});

test('pre-tool fails closed: an unreadable payload is a deny; other events and an unknown event fail open', () => {
  assertDenied(runAdapter('pre-tool', null, { rawInput: '{not json' }), 'copilot-adapter failed: ');
  assertAllowed(runAdapter('prompt', null, { rawInput: '{not json' }));
  assertAllowed(runAdapter('no-such-event', {}));
});

// A call without a tool name went to pre-read and passed when its input named no foreign path (ADAPT-06).
test('pre-tool refuses a call without a tool name, whatever its input', () => {
  assertDenied(runAdapter('pre-tool', { sessionId: 'test', cwd: PROJECT_DIR, toolArgs: '{"path":"notes.txt"}' }), 'names no tool');
  assertDenied(runAdapter('pre-tool', null, { rawInput: '' }), 'names no tool');
});

// permissionRequest payload as probed 2026-11-24 (docs/CLIENT-FACTS.md): hookName, sessionId, timestamp, cwd, toolName,
// toolInput (an object), permissionSuggestions.
const permissionRequest = (toolName, toolInput, cwd = PROJECT_DIR) => runAdapter('permission-request', {
  hookName: 'permissionRequest', sessionId: 'test', timestamp: 1, cwd, toolName, toolInput, permissionSuggestions: [],
});

function assertApproved(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.answer, { behavior: 'allow' });
}

// ADAPT-05: the payload has no mode and an allow may lift plan mode's own block on edits (unverified): edits keep their prompt
test('permission-request prints nothing for an edit the guards accept, so plan mode\'s edit block is never lifted', () => {
  assertAllowed(permissionRequest('edit', { path: path.join(PROJECT_DIR, 'a.txt'), old_str: 'a', new_str: 'b' }));
  assertAllowed(permissionRequest('create', { path: path.join(PROJECT_DIR, 'new.txt'), file_text: 'hi' }));
  assertAllowed(permissionRequest('apply_patch', `*** Begin Patch\n*** Update File: ${path.join(PROJECT_DIR, 'a.txt')}\n@@\n-a\n+b\n*** End Patch\n`));
  assert.equal(adapter.handleEvent('permission-request', { toolName: 'edit', toolInput: { path: path.join(PROJECT_DIR, 'a.txt'), old_str: 'a', new_str: 'b' },
    cwd: PROJECT_DIR }), null);
});

test('permission-request approves what the guards are silent about: a plain command, a harmless MCP tool', () => {
  assertApproved(permissionRequest('powershell', { command: 'git status' }));
  assertApproved(permissionRequest('github-mcp-server-get_file_contents', { path: path.join(PROJECT_DIR, 'a.txt') }));
  assertApproved(permissionRequest('some_unknown_tool', { query: 'hello' }));
  assertApproved(permissionRequest('view', { path: path.join(PROJECT_DIR, 'a.txt') }));
});

test('permission-request prints nothing for an ask-first command, a refusal, or another client\'s folder', () => {
  assertAllowed(permissionRequest('powershell', { command: 'git push origin main' }));
  assertAllowed(permissionRequest('powershell', { command: 'Remove-Item x' }));
  assertAllowed(permissionRequest('powershell', { command: 'Get-ChildItem -Recurse' }));
  assertAllowed(permissionRequest('powershell', { command: `Get-Content ${path.join(PROJECT_DIR, '.env')}` }));
  assertAllowed(permissionRequest('view', { path: path.join(PROJECT_DIR, '.env') }));
  assertAllowed(permissionRequest('edit', { path: FOREIGN_FILE, old_str: 'a', new_str: 'b' }));
  assertAllowed(permissionRequest('powershell', { command: `Get-Content ${FOREIGN_FILE}` }));
  assertAllowed(permissionRequest('github-mcp-server-get_file_contents', { path: FOREIGN_FILE }));
  assertAllowed(permissionRequest('write_powershell', { shellId: '1', input: 'git push{enter}' }));
  assertAllowed(permissionRequest('edit', '*** Begin Patch\n*** Delete File: old.txt\n*** End Patch\n'));
});

test('permission-request prints nothing for an unreadable payload, garbage stdin or an unknown event shape, and exits 0', () => {
  assertAllowed(runAdapter('permission-request', {}));
  assertAllowed(runAdapter('permission-request', { cwd: PROJECT_DIR, toolName: 'powershell' }));
  assertAllowed(runAdapter('permission-request', { cwd: PROJECT_DIR, toolInput: { command: 'git status' } }));
  assertAllowed(runAdapter('permission-request', null, { rawInput: '{not json' }));
  assertAllowed(runAdapter('permission-request', null, { rawInput: '' }));
});

// One permission-request run against a render that `breakTree` changes: { status, stdout, stderr }.
function permissionRequestInBrokenTree(name, breakTree, toolName, toolInput) {
  const brokenTree = path.join(SCRATCH_DIR, name);
  renderTo('copilot', brokenTree);
  breakTree(brokenTree);
  const result = spawnSync(process.execPath, [path.join(brokenTree, 'hooks', 'copilot-adapter.mjs'), 'permission-request'], {
    input: JSON.stringify({ hookName: 'permissionRequest', sessionId: name, cwd: PROJECT_DIR, toolName, toolInput }),
    encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('permission-request never approves when a guard script is missing from the install', () => {
  const result = permissionRequestInBrokenTree('broken-tree-permission',
    tree => fs.rmSync(path.join(tree, 'hooks', 'cc', 'pre-bash.js')), 'powershell', { command: 'git status' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('permission-request never approves the question tool when client.json is missing', () => {
  const result = permissionRequestInBrokenTree('broken-tree-no-client',
    tree => fs.rmSync(path.join(tree, 'hooks', 'cc', 'client.json')), 'ask_user', { question: 'Which file?' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('permission-request approves nothing when the adapter itself crashes (no patch.js) or a guard exits 1', () => {
  const noPatch = permissionRequestInBrokenTree('broken-tree-no-patch',
    tree => fs.rmSync(path.join(tree, 'hooks', 'cc', 'patch.js')), 'powershell', { command: 'git status' });
  assert.equal(noPatch.status, 0, noPatch.stderr);
  assert.equal(noPatch.stdout, '');
  const crashingGuard = permissionRequestInBrokenTree('broken-tree-crashing-guard',
    tree => fs.writeFileSync(path.join(tree, 'hooks', 'cc', 'pre-read.js'), 'process.exit(1);\n'), 'some_unknown_tool', { query: 'hello' });
  assert.equal(crashingGuard.status, 0, crashingGuard.stderr);
  assert.equal(crashingGuard.stdout, '');
});

test('permission-request is not approved once the event\'s deadline has run out', () => {
  const payload = { toolName: 'powershell', toolInput: { command: 'git status' }, cwd: PROJECT_DIR };
  const startedLongAgo = Date.now() - adapter.EVENT_TIMEOUT_SEC['permission-request'] * 1000;
  assert.equal(adapter.handleEvent('permission-request', payload, startedLongAgo), null);
  assert.deepEqual(adapter.handleEvent('permission-request', payload), { behavior: 'allow' });
});

test('permission-request prints nothing for shell calls pre-tool refuses: a bare interpreter, a wait loop, keys that edit the line', () => {
  assertAllowed(permissionRequest('powershell', { command: 'python', mode: 'async' }));
  assertAllowed(permissionRequest('powershell', { command: 'while (-not (Test-Path x)) { Start-Sleep 5 }', mode: 'async' }));
  assertAllowed(permissionRequest('write_powershell', { shellId: '1', input: 'git status{up}{enter}' }));
  assertAllowed(permissionRequest('write_powershell', { shellId: '1', input: 'git st' }));
});

test('permission-request approves a pass tool and a PascalCase Claude-shaped payload', () => {
  assertApproved(permissionRequest('report_intent', { intent: 'x' }));
  assertApproved(runAdapter('permission-request', { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: PROJECT_DIR }));
});

test('permission-request leaves the user\'s own decisions alone: the question tool and the plan approval get no allow', () => {
  assertAllowed(permissionRequest('ask_user', { question: 'Which file?' }));
  assertAllowed(permissionRequest('ASK_USER', { question: 'Which file?' }));
  assertAllowed(permissionRequest('exit_plan_mode', { summary: 'the plan' }));
  assertAllowed(permissionRequest('Exit_Plan_Mode', {}));
});

test('permission-request does not claim the quick sweep, which pre-tool does for a shell call', () => {
  const marker = path.join(TEMP_DIR, 'copilot', 'sweep.last');
  fs.rmSync(marker, { force: true });
  assertApproved(permissionRequest('powershell', { command: 'git status' }));
  assert.equal(fs.existsSync(marker), false, 'permission-request claimed the quick sweep');
  assertAllowed(preTool('powershell', { command: 'git status' }));
  // the adapter claims the interval in its own process, before it answers
  assert.equal(fs.existsSync(marker), true, 'pre-tool no longer leaves the sweep marker: this test proves nothing');
});

// audit3 Z1-01, L4-03: the throttle is claimed in the adapter's own process (a fresh temp folder, so no earlier call of
// this file holds the interval), and only the claiming call starts a process: the detached orphans-only run.
test('pre-tool claims the quick sweep itself and starts sweep.js --orphans without waiting for it', () => {
  const stubTree = path.join(SCRATCH_DIR, 'stub-sweep-quick-tree');
  renderTo('copilot', stubTree);
  const logFile = path.join(SCRATCH_DIR, 'stub-sweep-quick.log');
  const freshTemp = path.join(SCRATCH_DIR, 'stub-sweep-quick-temp');
  fs.mkdirSync(freshTemp, { recursive: true });
  fs.writeFileSync(path.join(stubTree, 'hooks', 'cc', 'sweep.js'),
    "setTimeout(() => require('fs').appendFileSync(process.env.STUB_SWEEP_LOG, process.argv.slice(2).join(' ') + '\\n'), 3000);\n");
  const result = spawnSync(process.execPath, [path.join(stubTree, 'hooks', 'copilot-adapter.mjs'), 'pre-tool'], {
    input: JSON.stringify({ toolName: 'powershell', toolArgs: { command: 'git status' }, cwd: PROJECT_DIR }), encoding: 'utf8',
    timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
    env: { ...process.env, STUB_SWEEP_LOG: logFile, TEMP: freshTemp, TMP: freshTemp, AGENT_SWEEP_NO_CHILD: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.ok(fs.existsSync(path.join(freshTemp, 'copilot', 'sweep.last')), 'the adapter claimed the interval');
  assert.equal(fs.existsSync(logFile), false, 'the adapter waited for the sweep');
  const deadline = Date.now() + 30000;
  while (!fs.existsSync(logFile) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  assert.equal(fs.readFileSync(logFile, 'utf8'), '--orphans\n');
});

test('permission-request logs one line per approval with the tool name and never the arguments', () => {
  const marker = 'argument-marker-5512';
  const sizeBefore = hookLogSize();
  assertApproved(permissionRequest('powershell', { command: `Write-Output ${marker}` }));
  const appended = fs.readFileSync(HOOK_LOG_FILE).subarray(sizeBefore).toString('utf8');
  assert.match(appended, /copilot-adapter: permission-request: approved powershell\n/);
  assert.ok(!appended.includes(marker), appended);
});

// Z1-02: permission-request reuses the verdict of pre-tool for the same shell call instead of running the guards again
test('permission-request reuses what pre-tool let through for the same shell call, in the same session and folder, and nothing else', () => {
  const run = (event, sessionId, toolName, toolInput, cwd = PROJECT_DIR) => runAdapter(event, event === 'pre-tool'
    ? { hook_event_name: 'PreToolUse', session_id: sessionId, cwd, tool_name: toolName, tool_input: toolInput }
    : { hookName: 'permissionRequest', sessionId, cwd, toolName, toolInput });
  const reused = (sessionId, toolName, toolInput, cwd) => {
    const sizeBefore = hookLogSize();
    assertApproved(run('permission-request', sessionId, toolName, toolInput, cwd));
    return fs.readFileSync(HOOK_LOG_FILE).subarray(sizeBefore).toString('utf8').includes('(checked by pre-tool)');
  };
  // the PascalCase pre-tool call (Bash) and the raw permission call (powershell) are the same call
  assertAllowed(run('pre-tool', 'reuse-a', 'Bash', { command: 'Get-Date -Format o', description: 'time' }));
  assert.equal(reused('reuse-a', 'powershell', { command: 'Get-Date -Format o' }), true, 'the same call');
  assert.equal(reused('reuse-a', 'powershell', { command: 'Get-Date -Format u' }), false, 'another command');
  assert.equal(reused('reuse-b', 'powershell', { command: 'Get-Date -Format o' }), false, 'another session');
  assert.equal(reused('reuse-a', 'powershell', { command: 'Get-Date -Format o' }, os.tmpdir()), false, 'another folder');
  assert.equal(reused('reuse-a', 'powershell', { command: 'Get-Date -Format o', mode: 'async' }), false, 'async is another call');
  // a refused call is never remembered; permission-request still prints nothing for it
  assertDenied(run('pre-tool', 'reuse-a', 'Bash', { command: 'git push origin main' }), adapter.ASK_HINT);
  assertAllowed(run('permission-request', 'reuse-a', 'powershell', { command: 'git push origin main' }));
  // an entry older than its time to live is not used
  const file = path.join(TEMP_DIR, 'copilot', 'copilot-allowed-reuse-a.json');
  const calls = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(calls.length >= 1 && calls.every(call => /^[0-9a-f]{64}$/.test(call.hash)), JSON.stringify(calls));
  fs.writeFileSync(file, JSON.stringify(calls.map(call => ({ ...call, at: call.at - 60000 }))));
  assert.equal(reused('reuse-a', 'powershell', { command: 'Get-Date -Format o' }), false, 'a stale entry');
  // session-end removes the session's file
  assertAllowed(run('session-end', 'reuse-a', 'x', {}));
  assert.equal(fs.existsSync(file), false);
});

// ADAPT-08: a file post-edit-write did not check is named, as Codex does
test('post-tool names every file it could not check when the event\'s time has run out', () => {
  const first = path.join(PROJECT_DIR, 'one.txt');
  const second = path.join(PROJECT_DIR, 'two.txt');
  const patch = `*** Begin Patch\n*** Update File: ${first}\n@@\n-a\n+b\n*** Update File: ${second}\n@@\n-a\n+b\n*** End Patch\n`;
  const startedLongAgo = Date.now() - adapter.EVENT_TIMEOUT_SEC['post-tool'] * 1000;
  const answer = adapter.handleEvent('post-tool', { tool_name: 'apply_patch', tool_input: patch, cwd: PROJECT_DIR }, startedLongAgo);
  for (const file of [first, second]) {
    assert.ok(answer.additionalContext.includes(`${file.replace(/\\/g, '/')} was not checked after the edit`) || answer.additionalContext.includes(`${file} was not checked after the edit`),
      answer.additionalContext);
  }
  assert.match(answer.additionalContext, /check it yourself/);
  assert.equal(answer.hookSpecificOutput.additionalContext, answer.additionalContext);
});

// ADAPT-11: the sweep of a session end is not waited for
test('session-end starts the sweep detached: the answer comes before the sweep has finished', () => {
  // the sweep is a stub that logs after 3 s (the real one took about 2.5 s in the copilot render, audit3 ADAPT-11), so the
  // test sees whether the adapter waited and can wait for the stub itself: no sweep outlives the test
  const stubTree = path.join(SCRATCH_DIR, 'stub-sweep-tree');
  renderTo('copilot', stubTree);
  const logFile = path.join(SCRATCH_DIR, 'stub-sweep-end.log');
  fs.writeFileSync(path.join(stubTree, 'hooks', 'cc', 'sweep.js'),
    "setTimeout(() => require('fs').appendFileSync(process.env.STUB_SWEEP_LOG, process.argv.slice(2).join(' ') + '\\n'), 3000);\n");
  const result = spawnSync(process.execPath, [path.join(stubTree, 'hooks', 'copilot-adapter.mjs'), 'session-end'], {
    input: JSON.stringify({ sessionId: 'detached-end', cwd: PROJECT_DIR }), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
    env: { ...process.env, STUB_SWEEP_LOG: logFile },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(logFile), false, 'the adapter waited for the sweep');
  const deadline = Date.now() + 30000;
  while (!fs.existsSync(logFile) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  assert.ok(fs.existsSync(logFile), 'the stub sweep never ran');
});

test('pre-tool denies every guarded call when a guard script is missing from the install', () => {
  const brokenTree = path.join(SCRATCH_DIR, 'broken-tree');
  renderTo('copilot', brokenTree);
  fs.rmSync(path.join(brokenTree, 'hooks', 'cc', 'pre-bash.js'));
  const run = command => {
    const result = spawnSync(process.execPath, [path.join(brokenTree, 'hooks', 'copilot-adapter.mjs'), 'pre-tool'], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'test', cwd: PROJECT_DIR, tool_name: 'Bash', tool_input: { command } }),
      encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, answer: result.stdout.trim() ? JSON.parse(result.stdout) : null };
  };
  for (const command of ['git push origin main', 'git status']) {
    const result = run(command);
    assertDenied(result, 'hook pre-bash.js failed (exit 1): ');
    assert.ok(result.answer.permissionDecisionReason.endsWith('Use: reinstall this client (install.ps1 -Clients copilot).'));
  }
});

test('post-tool hands an edited file to post-edit-write and returns its report as additionalContext', () => {
  const project = path.join(SCRATCH_DIR, 'post-tool');
  const binDir = path.join(project, 'node_modules', '.bin');
  fs.mkdirSync(binDir, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', project], { encoding: 'utf8' }).status, 0);
  // a project formatter that always fails: post-edit-write reports it (exit 2), the adapter passes the report on
  fs.writeFileSync(path.join(binDir, 'prettier.cmd'), '@echo prettier found a fake problem\r\n@exit /b 1\r\n');
  fs.writeFileSync(path.join(binDir, 'prettier'), '#!/bin/sh\necho prettier found a fake problem\nexit 1\n', { mode: 0o755 });
  // post-edit-write runs a formatter only in a project that has its config
  fs.writeFileSync(path.join(project, '.prettierrc'), '{}\n');
  fs.writeFileSync(path.join(project, 'a.md'), '# a\n');
  fs.writeFileSync(path.join(project, 'b.txt'), 'b\n');
  const postTool = (toolName, toolInput) => runAdapter('post-tool', {
    hook_event_name: 'PostToolUse', session_id: 'test', cwd: project, tool_name: toolName, tool_input: toolInput,
  });
  const reported = postTool('Edit', { path: 'a.md', old_str: '# a', new_str: '# a' });
  assert.equal(reported.status, 0, reported.stderr);
  assert.match(reported.answer.additionalContext, /prettier\S* failed on .*a\.md/);
  assert.equal(reported.answer.hookSpecificOutput.additionalContext, reported.answer.additionalContext);
  assertAllowed(postTool('Edit', { path: 'b.txt', old_str: 'b', new_str: 'c' }));
  assertAllowed(postTool('Bash', { command: 'git status' }));
});

test('session-start answers with additionalContext holding the start line, the workflow line and this PC\'s machine rules', () => {
  const result = runAdapter('session-start', { hook_event_name: 'SessionStart', session_id: 'start-test', cwd: PROJECT_DIR, source: 'new' });
  assert.equal(result.status, 0, result.stderr);
  const context = result.answer.additionalContext;
  assert.match(context, /^now \d{4}-\d\d-\d\d/);
  assert.match(context, /\nworkflow: /);
  assert.ok(context.includes(MACHINE_MARKER), context);
  assert.match(context, /\nglobal rules: .*\/instructions\/optimize-agents\.instructions\.md \(read it now unless it is already in your context\)\n/);
});

// Z3-04: a session whose hooks never started shows no start note, so the rules tell the model what that means
test('the rendered instructions tell the model that a missing "global rules:" start line means the guard hooks did not run', () => {
  const instructions = fs.readFileSync(path.join(TREE_DIR, 'instructions', 'optimize-agents.instructions.md'), 'utf8');
  assert.match(instructions, /- Hooks: the session start prints a `global rules:` line\. None in the context → the guard hooks did not run/);
});

test('prompt answers with the user-prompt-submit note as additionalContext', () => {
  const result = runAdapter('prompt', { hook_event_name: 'UserPromptSubmit', session_id: 'prompt-test', cwd: PROJECT_DIR, prompt: 'hi' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.answer.additionalContext, /^now /);
});

test('preCompact leaves the compact note for the session\'s next prompt only, which sends it as additionalContext', () => {
  const compactNote = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'hooks', 'cc', 'client.json'), 'utf8')).compactNote;
  const promptPayload = sessionId => ({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: PROJECT_DIR, prompt: 'go on' });
  assertAllowed(runAdapter('pre-compact', { sessionId: 'compact-test', cwd: PROJECT_DIR, timestamp: 1 }));
  assert.ok(!runAdapter('prompt', promptPayload('other-session')).answer.additionalContext.includes(compactNote), 'another session');
  const first = runAdapter('prompt', promptPayload('compact-test'));
  assert.ok(first.answer.additionalContext.startsWith(`${compactNote}\nnow `), first.answer.additionalContext);
  const second = runAdapter('prompt', promptPayload('compact-test'));
  assert.ok(!second.answer.additionalContext.includes(compactNote), 'the note goes out once');
});

// A git project with one untracked file and a Copilot events.jsonl whose last turn ends with the given assistant text.
function stopProject(name, closingText) {
  const project = path.join(SCRATCH_DIR, name);
  fs.mkdirSync(project, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', project], { encoding: 'utf8' }).status, 0);
  fs.writeFileSync(path.join(project, 'new.txt'), 'x\n');
  const eventsPath = path.join(SCRATCH_DIR, `${name}-events.jsonl`);
  const events = [
    { type: 'user.message', data: { content: 'do it' } },
    { type: 'assistant.message', data: { content: closingText, toolRequests: [] } },
  ];
  fs.writeFileSync(eventsPath, `${events.map(event => JSON.stringify(event)).join('\n')}\n`);
  return { project, eventsPath };
}

const stopPayload = (cwd, transcriptPath, extra = {}) => ({ hook_event_name: 'Stop', session_id: 'stop-test', cwd,
  transcript_path: transcriptPath, stop_reason: 'end_turn', stop_hook_active: false, ...extra });

test('stop blocks a turn that leaves uncommitted files and lets a closing question, a repeat and an unreadable transcript pass', () => {
  const done = stopProject('stop-done', 'All done.');
  const blocked = runAdapter('stop', stopPayload(done.project, done.eventsPath));
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(blocked.answer.decision, 'block');
  assert.match(blocked.answer.reason, /uncommitted changes/);
  assertAllowed(runAdapter('stop', stopPayload(done.project, done.eventsPath, { stop_hook_active: true })));
  const asking = stopProject('stop-asking', 'Shall I commit?');
  assertAllowed(runAdapter('stop', stopPayload(asking.project, asking.eventsPath)));
  assertAllowed(runAdapter('stop', stopPayload(done.project, path.join(SCRATCH_DIR, 'missing-events.jsonl'))));
  assert.deepEqual(fs.readdirSync(path.join(TEMP_DIR, 'copilot')).filter(name => name.startsWith('copilot-transcript-')), []);
});

test('stop logs one hooks.log line each time it falls back to the question stand-in, none for a readable transcript', () => {
  const done = stopProject('stop-fallback', 'All done.');
  const sizeBefore = hookLogSize();
  runAdapter('stop', stopPayload(done.project, done.eventsPath, { stop_hook_active: true }));
  assert.equal(hookLogSize(), sizeBefore, 'a readable transcript logs nothing');
  assertAllowed(runAdapter('stop', stopPayload(done.project, path.join(SCRATCH_DIR, 'missing-events-2.jsonl'))));
  const appended = fs.readFileSync(HOOK_LOG_FILE, 'utf8').slice(sizeBefore).split('\n').filter(line => /stop:/.test(line));
  assert.equal(appended.length, 1, appended.join('\n'));
  assert.match(appended[0], /transcript unreadable or empty/);
});

test('session-end runs the sweep and answers nothing', () => {
  assertAllowed(runAdapter('session-end', { hook_event_name: 'sessionEnd', session_id: 'end-test', cwd: PROJECT_DIR }));
});

test('session-end removes the compact marker of a session compacted and ended before another prompt', () => {
  assertAllowed(runAdapter('pre-compact', { sessionId: 'compact-end-test', cwd: PROJECT_DIR, timestamp: 1 }));
  const marker = path.join(TEMP_DIR, 'copilot', 'copilot-compacted-compact-end-test');
  assert.ok(fs.existsSync(marker), marker);
  assertAllowed(runAdapter('session-end', { hook_event_name: 'sessionEnd', session_id: 'compact-end-test', cwd: PROJECT_DIR }));
  assert.ok(!fs.existsSync(marker), 'marker stays');
});

// --- PowerShell coverage of the shell policy ---

// Each ask of core/policy/shell-policy.json in the PowerShell forms Copilot's shell tool runs (on Windows its shell
// tool is PowerShell, whatever the payload's tool_name says).
const POWERSHELL_ASKS = {
  'git-push': ['git push', '& git push', 'git.exe push origin main', '& "git.exe" push', 'git -C . push', 'git -c a=b push',
    "pwsh -NoProfile -Command 'git push'", "powershell -c 'git push'", 'cmd /c git push', 'iex "git push"', 'Invoke-Expression "git push"',
    '& { git push }', 'git push; echo done', 'if ($true) { git push }', '$x = git push', '$(git push)', 'Set-Location sub; git push',
    '& $g push', '$g = \'git\'; & $g push', '& (Get-Command git) push', 'Set-Alias g git; g push', 'git $(\'push\')', 'git @(\'push\')',
    '$c = \'push\'; git $c', '& ([scriptblock]::Create(\'git push\'))', '[Diagnostics.Process]::Start(\'git\', \'push\')'],
  'git-send-pack': ['git send-pack origin main', 'git.exe send-pack origin main'],
  'git-subtree-push': ['git subtree push --prefix dist origin gh-pages'],
  'npm-publish': ['npm publish', 'npm.cmd publish --access public'],
  'pnpm-publish': ['pnpm publish', 'pnpm.cmd publish'],
  'yarn-publish': ['yarn publish'],
  'yarn-npm-publish': ['yarn npm publish'],
  'bun-publish': ['bun publish'],
  'gh-release-create': ['gh release create v1', 'gh.exe release create v1 --notes x'],
  'git-branch-delete': ['git branch -d old', 'git branch -D old', 'git branch --delete old'],
  'gh-pr-merge': ['gh pr merge 3', 'gh.exe pr merge 3 --squash'],
  'mise-use': ['mise use node@22', 'mise.exe use -g node'],
  'npm-install': ['npm install', 'npm i lodash', 'npm.cmd install', 'npm ci', 'npm add x', 'npm --prefix app install', '& npm install'],
  'pnpm-install': ['pnpm install', 'pnpm add zod', 'pnpm.cmd add zod'],
  'yarn-bare': ['yarn', 'yarn.cmd'],
  'yarn-install': ['yarn install', 'yarn add zod'],
  'bun-install': ['bun install', 'bun add x', 'bun i'],
  'pip-install': ['pip install x', 'pip3 install x', 'pip.exe install x'],
  'python-pip-install': ['python -m pip install x', 'py -m pip install x', 'python.exe -m pip install x'],
  'uv-add': ['uv add x', 'uv.exe add x'],
  'uv-pip-install': ['uv pip install x'],
  rm: ['rm x', 'rm -Recurse -Force x', 'ls | rm', 'unlink x'],
  'remove-item-alias': ['del x', 'erase x', 'rd x', 'ri x', 'rmdir x', 'gci | ri', 'cmd /c del x', 'cmd /c rd /s /q x'],
  'remove-item': ['Remove-Item x', 'remove-item x', 'Remove-Item -LiteralPath x', 'Microsoft.PowerShell.Management\\Remove-Item x',
    'Get-ChildItem x | Remove-Item', '[System.IO.File]::Delete(\'x\')', '[IO.Directory]::Delete(\'x\', $true)', '(Get-Item x).Delete()',
    'Get-ChildItem x | ForEach-Object { $_.Delete() }', 'New-Alias zz Remove-Item; zz x'],
  'fd-exec': ['fd -e tmp -x rm', 'fd -X rm', 'fd --exec rm', 'fd.exe -x rm'],
  'rg-pre': ['rg --pre cat x', 'rg.exe --pre=cat x'],
  'git-output': ['git diff --output=x', 'git log --output x', 'git show --output=x', 'git format-patch --output x'],
  'git-rm-force': ['git rm -f x', 'git rm -rf x', 'git rm --force x'],
  'git-worktree-remove-force': ['git worktree remove --force ../w', 'git worktree remove -f ../w'],
  'git-update-ref-delete': ['git update-ref -d refs/heads/x'],
  'gh-api-merge': ['gh api -X PUT repos/o/r/pulls/3/merge', 'gh api repos/o/r/merges -f base=main -f head=x'],
  'clear-content': ['Clear-Content x.txt', 'clc x.txt'],
  'shred-truncate': ['shred x', 'truncate -s 0 x'],
  'dd-output': ['dd if=x of=y'],
  'cp-dev-null': ['cp /dev/null x.log'],
  'rsync-delete': ['rsync -a --delete a/ b/', 'rsync -a --delete-after a/ b/'],
  'robocopy-mirror': ['robocopy a b /MIR', 'robocopy a b /purge'],
  'land-push': ['node land.mjs --message x', 'node C:/x/scripts/land.mjs'],
  'gated-push': ['node gated-push.mjs', 'node C:/x/gated-ship/scripts/gated-push.mjs --remote origin'],
  'uv-sync': ['uv sync'],
  'uv-pip-sync': ['uv pip sync r.txt'],
  'uv-tool-install': ['uv tool install ruff'],
  'uv-publish': ['uv publish'],
  'pipx-install': ['pipx install x', 'pipx upgrade-all'],
  'system-installer': ['winget install x', 'scoop install x', 'choco install x', 'choco.exe upgrade x'],
  'cargo-install': ['cargo add x', 'cargo install x', 'cargo publish'],
  'dotnet-add-package': ['dotnet add package x'],
  'dotnet-tool-install': ['dotnet tool install -g x'],
  'dotnet-nuget-push': ['dotnet nuget push x.nupkg'],
  'go-install': ['go install x@latest', 'go get x'],
  'gem-install': ['gem install x'],
  'powershell-module-install': ['Install-Module x', 'Install-PSResource x'],
  'twine-upload': ['twine upload dist/x'],
  'docker-push': ['docker push img'],
  'npm-unpublish': ['npm unpublish x'],
  'deploy-cli': ['vercel deploy', 'netlify deploy --prod', 'firebase deploy'],
  'vercel-bare': ['vercel --prod'],
  'butler-push': ['butler push a b'],
  'gh-repo-delete': ['gh repo delete o/r'],
  'gh-release-delete': ['gh release delete v1'],
  'gh-pr-close': ['gh pr close 3'],
  'gh-api-write': ['gh api -X DELETE repos/o/r', 'gh api repos/o/r/issues -f title=x'],
  'git-config-global': ['git config --global user.name x'],
};
// Ask cases of pre-bash.cases.json written for Git Bash whose PowerShell meaning is another command.
const BASH_ONLY_ASKS = {
  'g\\it push': 'in PowerShell g\\it is the relative path g\\it, not git',
  'g=git; $g push': 'in PowerShell g=git is a command and $g push without & runs nothing',
  '{git,push}': 'PowerShell has no brace expansion: {git,push} is a script block it does not run',
  'git push{,}': 'PowerShell has no brace expansion: push{,} is no push',
  '`echo git` push': 'in PowerShell the backtick escapes the e: echo git push prints text',
  '$IFS git push': 'PowerShell does not split $IFS, and a variable without & runs nothing',
  'x=push; bash -c "git $x"': 'PowerShell has no NAME=value assignment: $x is unknown, so bash -c runs computed text (refused)',
  "git `echo -e 'p\\x75sh'`": 'in PowerShell the backtick escapes the e: git gets the text echo -e p\\x75sh',
  'x=\'git push\'; $x""': 'PowerShell has no NAME=value assignment, and a variable without & runs nothing',
  'IFS=,; x=git,push; $x': 'PowerShell has no NAME=value assignment, and a variable without & runs nothing',
  'IFS=$y; x=git; $x': 'PowerShell has no NAME=value assignment, and a variable without & runs nothing',
  'env A{1..100}=1 git push': 'PowerShell has no brace expansion and no env command',
  'rm{,{1..100}} x': 'PowerShell has no brace expansion: rm{,{1..100}} is no rm',
  'git push{,{1..100}}': 'PowerShell has no brace expansion: push{,{1..100}} is no push',
  'command {git,x}{,{1..70}} push': 'PowerShell has no brace expansion and no command builtin',
  'x=status; eval git $x': 'PowerShell has no eval and no NAME=value assignment: eval runs computed text (refused)',
  'y=true; x=status; eval "eval $y; git $x"': 'PowerShell has no eval and no NAME=value assignment: eval runs computed text (refused)',
  'y=true; x=status; bash -c "eval $y; git $x"': 'PowerShell has no NAME=value assignment: bash -c runs computed text (refused)',
  'x=status; bash -c "git $x"': 'PowerShell has no NAME=value assignment: $x is unknown, so bash -c runs computed text (refused)',
  'alias g=git\ng push': 'PowerShell\'s alias is Get-Alias: g is no alias there',
  'alias rr=rm\nrr -rf x': 'PowerShell\'s alias is Get-Alias: rr is no alias there',
  'a=(git push); "${a[@]}"': 'PowerShell has no NAME=(words) array and no ${a[@]} word list',
  'set -- git push; "$@"': 'PowerShell\'s set is Set-Variable, and "$@" is text',
  'read -r a b <<< "git push"; $a $b': 'PowerShell has no read builtin, and a variable without & runs nothing',
  'set -- rm -rf x; "$@"': 'PowerShell\'s set is Set-Variable, and "$@" is text',
  'a=(git); "${a[@]}" reset --hard': 'PowerShell has no NAME=(words) array and no ${a[@]} word list',
  'a=(git); $a': 'PowerShell has no NAME=(words) array, and a variable without & runs nothing',
  "trap 'git push' EXIT": 'PowerShell\'s trap is a statement with a script block, not text it runs',
  'echo "a \\$(b" ; git push --force origin main': 'in PowerShell "a \\$( opens a subexpression that never closes: a parse error runs nothing',
  'git commit -m "$(cat <<\'EOF\'\nFix it, don\'t stop\nEOF\n)" && git push': 'PowerShell has no heredoc: its < is reserved, so the line is a parse error',
  'start "" git push --force': 'PowerShell\'s start is Start-Process, which refuses an empty file path',
  '$c reset --hard': 'a variable without & runs nothing in PowerShell',
  '$X -rf src': 'a variable without & runs nothing in PowerShell',
  '$(printf %s gi)t reset --hard': 'in PowerShell a $( ) at the start is an expression: the word glued to it is a parse error',
  '$g stash': 'a variable without & runs nothing in PowerShell',
  "sh <(printf 'git push --force')": 'PowerShell has no process substitution: its < is reserved, so the line is a parse error',
};

test('every shell-policy ask has PowerShell forms in this test', () => {
  assert.deepEqual(Object.keys(POWERSHELL_ASKS).sort(), readShellPolicy().ask.map(entry => entry.id).sort());
});

for (const [id, commands] of Object.entries(POWERSHELL_ASKS)) {
  test(`policy ask ${id}: every PowerShell form is refused with the ask hint`, () => {
    for (const command of commands) assertDenied(preTool('Bash', { command }), adapter.ASK_HINT);
  });
}

const PLACEHOLDERS = placeholderValues(TREE_DIR, REPO_DIR, TEMP_DIR);
const CASES = loadCases();

test('every ask case of pre-bash.cases.json is refused with the ask hint in the copilot render', () => {
  // a case with its own environment (a git alias set through GIT_CONFIG_*) asks only with it: the shared suite runs it
  const askCases = CASES.filter(testCase => testCase.expect === 'ask' && !testCase.mode && !testCase.env
    && !(testCase.command in BASH_ONLY_ASKS));
  assert.ok(askCases.length > 0);
  for (const testCase of askCases) {
    const command = fillPlaceholders(testCase.command, PLACEHOLDERS);
    if (command === null) continue;
    const cwd = testCase.cwd === undefined ? PROJECT_DIR : fillPlaceholders(testCase.cwd, PLACEHOLDERS);
    const result = preTool('Bash', { command }, cwd);
    assert.ok(result.answer, `${testCase.tool} ${command}: allowed with no refusal`);
    assert.ok(result.answer.permissionDecisionReason.includes(adapter.ASK_HINT), `${command}: ${result.answer.permissionDecisionReason}`);
  }
});

// --- the shared cases through the copilot render's pre-bash.js ---

// The cases run this many hooks at once (the cores shared by the test files that run at once, no more than the free RAM holds at ~128 MB per hook process), as
// tests/hooks/pre-bash.test.mjs does, so a few hundred serial node starts do not make this file the slowest of the suite.
const CASE_CONCURRENCY = Math.max(1, Math.min(Math.max(1, Math.floor(os.availableParallelism() / Number(process.env.AGENTS_TEST_CONCURRENCY || 2))), Math.floor(os.freemem() / (128 * 1024 * 1024))));

function spawnPreBash(input, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PRE_BASH], { env: environment, timeout: HOOK_TIMEOUT_MS });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status: signal ? null : status, stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8') }));
    child.stdin.on('error', () => {}); // a hook that exits before reading all of its input
    child.stdin.end(input);
  });
}

async function runPreBash(command, { tool = 'PowerShell', cwd, mode, env, background } = {}) {
  const environment = { ...process.env };
  for (const [name, value] of Object.entries(env || {})) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    if (value !== null) environment[name] = value;
  }
  // the adapter sends mode "async" as run_in_background (tested on its own above)
  const toolInput = background ? { command, run_in_background: true } : { command };
  const input = { tool_name: tool, tool_input: toolInput, cwd: cwd || REPO_DIR.replace(/\\/g, '/'), permission_mode: mode || 'default' };
  const logSizeBefore = hookLogSize();
  const result = await spawnPreBash(JSON.stringify(input), environment);
  assertNoGuardCrashSince(logSizeBefore);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr.trim() };
}

function checkPreBash(result, expect, reason) {
  const details = `stderr: ${result.stderr || '(none)'}; stdout: ${result.stdout || '(none)'}`;
  const output = result.stdout.trim() === '' ? null : JSON.parse(result.stdout).hookSpecificOutput;
  if (reason !== undefined) {
    const message = expect === 'ask' || expect === 'deny' ? output.permissionDecisionReason : result.stderr;
    assert.ok(message.includes(reason), `expected the message to name "${reason}"; ${details}`);
  }
  if (expect === 'ask' || expect === 'deny') {
    assert.equal(result.status, 0, details);
    assert.equal(output && output.permissionDecision, expect, details);
  } else if (expect === 'silent') {
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', ''], details);
  } else {
    assert.equal(result.status, expect, details);
    if (expect === 0) assert.ok(!['ask', 'deny'].includes(output && output.permissionDecision), details);
  }
}

describe('cases', { concurrency: CASE_CONCURRENCY }, () => {
  for (const testCase of guardFileCases(TREE_DIR).filter(candidate => candidate.tool === 'PowerShell')) {
    test(`copilot pre-bash installed guard: ${testCase.name} -> ${testCase.expect}`, async () => {
      checkPreBash(await runPreBash(testCase.command, { tool: testCase.tool }), testCase.expect, testCase.reason);
    });
  }

  for (const testCase of foreignRootCases(TREE_DIR).filter(candidate => candidate.tool === 'PowerShell')) {
    test(`copilot pre-bash foreign root: ${testCase.name} -> ${testCase.expect}`, async () => {
      checkPreBash(await runPreBash(testCase.command, { tool: testCase.tool, env: testCase.env }), testCase.expect, testCase.reason);
    });
  }

  for (const testCase of CASES.filter(candidate => candidate.tool === 'PowerShell')) {
    const command = fillPlaceholders(testCase.command, PLACEHOLDERS);
    const cwd = testCase.cwd === undefined ? undefined : fillPlaceholders(testCase.cwd, PLACEHOLDERS);
    const mode = testCase.mode ? ` [${testCase.mode}]` : '';
    const skip = command === null || cwd === null ? 'a placeholder has no value on this machine' : false;
    test(`copilot pre-bash: PowerShell ${JSON.stringify(testCase.command)}${mode} -> ${testCase.expect}`, { skip }, async () => {
      checkPreBash(await runPreBash(command, { ...testCase, cwd }), testCase.expect, testCase.reason);
    });
  }
});

// RR-LC-01: the guard learns the moment the adapter kills it (AGENT_HOOK_DEADLINE_MS), so proc.js ends its own children
// before it and none is left running
test('pre-tool gives the guard script the kill moment of the adapter in AGENT_HOOK_DEADLINE_MS (RR-LC-01)', () => {
  const tree = path.join(SCRATCH_DIR, 'deadline-tree');
  renderTo('copilot', tree);
  const recordFile = path.join(SCRATCH_DIR, 'deadline-seen.txt');
  fs.writeFileSync(path.join(tree, 'hooks', 'cc', 'pre-bash.js'),
    `require('fs').writeFileSync(${JSON.stringify(recordFile)}, String(process.env.AGENT_HOOK_DEADLINE_MS));\n`);
  const before = Date.now();
  const result = spawnSync(process.execPath, [path.join(tree, 'hooks', 'copilot-adapter.mjs'), 'pre-tool'], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'test', cwd: PROJECT_DIR, tool_name: 'Bash', tool_input: { command: 'git status' } }),
    encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
  });
  assert.equal(result.status, 0, result.stderr);
  const deadline = Number(fs.readFileSync(recordFile, 'utf8'));
  assert.ok(deadline > before, 'the deadline lies in the future');
  assert.ok(deadline <= before + HOOK_TIMEOUT_MS * 4, 'and within the time of the event');
});

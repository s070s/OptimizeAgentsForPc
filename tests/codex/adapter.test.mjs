// The OpenAI Codex CLI hook adapter (clients/codex/files/hooks/codex-adapter.mjs) in a scratch render of the codex
// tree: its pure helpers, every event run as Codex runs it (stdin JSON, stdout JSON or text, always exit 0), and the
// ask coverage of the shell policy: every ask of core/policy/shell-policy.json in its PowerShell forms, and every ask
// case of tests/core/pre-bash.cases.json, either hits a prompt rule of the rendered rules/optimize-agents.rules (no
// answer: Codex asks) or comes back as a refusal with the ask hint, never as a silent allow. The PowerShell cases of
// pre-bash.cases.json and the generated foreign-root cases also run through the codex render's pre-bash.js.
// TEMP and TMP point into the scratch folder and the sweep runs dry on an empty process list, so no test touches this
// PC's processes, its real temp folders, ~/.codex or ~/.agents.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_DIR, renderTo } from '../../tools/render.mjs';
import { readShellPolicy } from '../../tools/generators.mjs';
import { fillPlaceholders, foreignRootCases, loadCases, placeholderValues } from '../core/pre-bash-cases.mjs';

const SCRATCH_DIR = path.join(process.env.AGENTS_TEST_SCRATCH_DIR || path.join(os.tmpdir(), 'claude'),
  `test-codex-${crypto.randomBytes(6).toString('hex')}`);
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
renderTo('codex', TREE_DIR);

const ADAPTER = path.join(TREE_DIR, 'hooks', 'codex-adapter.mjs');
const PRE_BASH = path.join(TREE_DIR, 'hooks', 'cc', 'pre-bash.js');
const RULES_PATH = path.join(TREE_DIR, 'rules', 'optimize-agents.rules');
const adapter = await import(pathToFileURL(ADAPTER).href);
const asks = await import(pathToFileURL(path.join(TREE_DIR, 'hooks', 'codex-asks.mjs')).href);
const PREFIXES = asks.installedPrefixes(TREE_DIR);
const HOOK_TIMEOUT_MS = 30000;
const FOREIGN_FILE = path.join(os.homedir(), '.claude', 'settings.json').replace(/\\/g, '/');
const FOREIGN_REFUSAL = 'belongs to another agent client';

after(() => fs.rmSync(SCRATCH_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));

// hooks.log of the scratch TEMP: a guard that crashed logs "<hook>: error: ..." there, and a crash must fail a test
// even where the hook's exit code looks right.
const HOOK_LOG_FILE = path.join(TEMP_DIR, 'codex', 'hooks.log');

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

// One adapter run: { status, stdout, stderr, answer } (answer = parsed stdout when it is JSON, else null).
function runAdapter(eventName, payload, { rawInput } = {}) {
  const logSizeBefore = hookLogSize();
  const result = spawnSync(process.execPath, [ADAPTER, eventName], {
    input: rawInput ?? JSON.stringify(payload), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
  });
  assertNoGuardCrashSince(logSizeBefore);
  const stdout = result.stdout || '';
  let answer = null;
  try { answer = stdout.trim() === '' ? null : JSON.parse(stdout); } catch { answer = null; }
  return { status: result.status, stdout, stderr: result.stderr || '', answer };
}

const preTool = (toolName, toolInput, { cwd = PROJECT_DIR, mode = 'default' } = {}) => runAdapter('pre-tool', {
  hook_event_name: 'PreToolUse', session_id: 'test', turn_id: 't', cwd, permission_mode: mode, tool_name: toolName, tool_input: toolInput,
});

function assertDenied(result, text) {
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.answer, `expected a refusal; stdout: ${result.stdout}; stderr: ${result.stderr}`);
  const output = result.answer.hookSpecificOutput;
  assert.deepEqual([output.hookEventName, output.permissionDecision], ['PreToolUse', 'deny']);
  assert.ok(output.permissionDecisionReason.includes(text), output.permissionDecisionReason);
}

function assertAllowed(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '', `expected no answer; stdout: ${result.stdout}`);
}

const patchText = (filePath, body = ['@@', '-a', '+b']) => ['*** Begin Patch', `*** Update File: ${filePath}`, ...body, '*** End Patch', ''].join('\n');

// --- pure helpers ---

test('toolKind sorts Codex tool names into shell, edit and read', () => {
  const kinds = Object.fromEntries(['Bash', 'shell', 'exec_command', 'local_shell', 'apply_patch', 'Edit', 'Write', 'view_image', 'spawn_agent',
    'mcp__x__y', 'update_plan', 'write_stdin'].map(name => [name, adapter.toolKind(name)]));
  assert.deepEqual(kinds, { Bash: 'shell', shell: 'shell', exec_command: 'shell', local_shell: 'shell', apply_patch: 'edit', Edit: 'edit',
    Write: 'edit', view_image: 'read', spawn_agent: null, mcp__x__y: null, update_plan: null, write_stdin: 'shell' });
});

test('normalizePayload keeps Codex\'s permission mode names and reads anything else as default', () => {
  assert.equal(adapter.normalizePayload({ permission_mode: 'plan' }).permission_mode, 'plan');
  assert.equal(adapter.normalizePayload({ permission_mode: 'bypassPermissions' }).permission_mode, 'bypassPermissions');
  assert.equal(adapter.normalizePayload({ permission_mode: 'yolo' }).permission_mode, 'default');
  assert.equal(adapter.normalizePayload(null).source, 'startup');
  assert.equal(adapter.shellCommandOf({ command: ['git', 'status'] }), 'git status');
  assert.equal(adapter.shellCommandOf({ command: 'git status' }), 'git status');
  assert.equal(adapter.shellCommandOf(null), '');
});

test('editPayloads gives one Edit per patched file, relative paths from the session folder', () => {
  const edits = adapter.editPayloads({ command: patchText('a.txt') }, PROJECT_DIR);
  assert.deepEqual(edits, [{ tool_name: 'Edit', tool_input: { file_path: path.join(PROJECT_DIR, 'a.txt'), old_string: 'a', new_string: 'b' } }]);
  assert.deepEqual(adapter.editPayloads({ file_path: 'b.txt', content: 'x' }, PROJECT_DIR),
    [{ tool_name: 'Edit', tool_input: { file_path: path.join(PROJECT_DIR, 'b.txt'), content: 'x' } }]);
  assert.deepEqual(adapter.editPayloads({}, PROJECT_DIR), []);
});

test('verdictOf reads exit 2, deny and ask, lets exit 0 pass and refuses a guard that did not answer', () => {
  assert.deepEqual(adapter.verdictOf({ status: 2, stdout: '', stderr: 'hook x: no.\n' }), { kind: 'deny', reason: 'hook x: no.' });
  const ask = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'git push needs your confirmation (skipped in Bypass permissions mode)' } });
  assert.deepEqual(adapter.verdictOf({ status: 0, stdout: ask, stderr: '' }), { kind: 'ask', reason: 'git push needs your confirmation' });
  assert.equal(adapter.verdictOf({ status: 0, stdout: '', stderr: '' }).kind, 'allow');
  assert.deepEqual(adapter.verdictOf({ status: -1, stdout: '', stderr: '', error: 'spawn failed' }, 'pre-bash.js'),
    { kind: 'deny', reason: 'hook pre-bash: did not answer (spawn failed), so the call was not run' });
  assert.equal(adapter.verdictOf({ status: 1, stdout: '', stderr: 'boom\n' }).kind, 'deny');
});

test('shellTextOf reads write_stdin chars as command text and refuses control keys', () => {
  assert.equal(adapter.shellTextOf('write_stdin', { chars: 'git status\r\nls\n' }), 'git status\nls\n');
  assert.equal(adapter.shellTextOf('write_stdin', { session_id: 1 }), '');
  assert.equal(adapter.shellTextOf('write_stdin', { chars: '\u0003' }), null);
  assert.equal(adapter.shellTextOf('write_stdin', { chars: 'ab\tc' }), null);
  assert.equal(adapter.shellTextOf('exec_command', { cmd: 'git status' }), 'git status');
});

test('the adapter\'s pre-tool deadline follows the hooks template\'s timeout', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'codex-hooks.json'), 'utf8'));
  assert.equal(adapter.PRE_TOOL_TIMEOUT_SEC, template.hooks.PreToolUse[0].hooks[0].timeout);
});

test('askAnswer leaves a covered command to Codex and refuses any other form with the hint and the exact spelling', () => {
  assert.equal(adapter.askAnswer('git push origin main', 'git push needs your confirmation', PREFIXES), null);
  const refusal = adapter.askAnswer('remove-item x', 'Remove-Item needs your confirmation', PREFIXES).hookSpecificOutput.permissionDecisionReason;
  assert.ok(refusal.includes(adapter.ASK_HINT));
  assert.ok(refusal.includes('write `Remove-Item`'), refusal);
  assert.ok(adapter.askAnswer('git push', 'x', []), 'without the rules file every ask is refused');
});

test('transcriptFor builds the closing answer stop.js reads, or a question-shaped stand-in without one', () => {
  assert.equal(adapter.transcriptFor('All done.')[1].message.content[0].text, 'All done.');
  assert.match(adapter.transcriptFor('')[1].message.content[0].text, /\?$/);
});

// --- events as Codex runs them ---

test('the hooks template runs the adapter through pwsh-safe quoting for each event it handles', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'codex-hooks.json'), 'utf8'));
  const events = Object.entries(template.hooks).map(([event, groups]) => {
    assert.equal(groups.length, 1, event);
    const [handler] = groups[0].hooks;
    const match = /^node '<CFG>\/hooks\/codex-adapter\.mjs' ([a-z-]+)(; if \(-not \$\?\) \{ '[^']+' \})?$/.exec(handler.command);
    assert.ok(match, handler.command);
    assert.equal(handler.type, 'command');
    assert.equal(Boolean(match[2]), match[1] === 'pre-tool', `only pre-tool prints a refusal when node fails: ${handler.command}`);
    return [event, match[1]];
  });
  assert.deepEqual(Object.fromEntries(events), { SessionStart: 'session-start', UserPromptSubmit: 'prompt', PreToolUse: 'pre-tool',
    PostToolUse: 'post-tool', Stop: 'stop', SessionEnd: 'session-end' });
  assert.ok(template.hooks.SessionEnd[0].hooks[0].timeout <= 3);
});

const pwshAvailable = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { timeout: HOOK_TIMEOUT_MS }).status === 0;

test('the pre-tool hook command prints a deny when node cannot run the adapter', { skip: pwshAvailable ? false : 'pwsh is not installed' }, () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'codex-hooks.json'), 'utf8'));
  const missingDir = path.join(SCRATCH_DIR, 'no-such-config').replace(/\\/g, '/');
  const command = template.hooks.PreToolUse[0].hooks[0].command.replace('<CFG>', missingDir);
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], { input: '{}', encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
  assertDenied({ status: result.status, stdout: result.stdout, stderr: result.stderr, answer: JSON.parse(result.stdout) }, 'did not run');
});

test('a pre-tool call is refused when a module of the adapter cannot load', () => {
  const brokenTree = path.join(SCRATCH_DIR, 'broken-tree');
  fs.cpSync(path.join(TREE_DIR, 'hooks'), path.join(brokenTree, 'hooks'), { recursive: true });
  fs.rmSync(path.join(brokenTree, 'hooks', 'codex-asks.mjs'));
  const result = spawnSync(process.execPath, [path.join(brokenTree, 'hooks', 'codex-adapter.mjs'), 'pre-tool'], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: PROJECT_DIR }), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
  });
  assertDenied({ status: result.status, stdout: result.stdout, stderr: result.stderr, answer: JSON.parse(result.stdout || 'null') }, 'the Codex guard adapter failed');
});

test('pre-tool refuses patches and image reads of another client\'s folders with a deny decision on stdout', () => {
  assertDenied(preTool('apply_patch', { command: patchText(FOREIGN_FILE) }), FOREIGN_REFUSAL);
  assertDenied(preTool('Bash', { command: `apply_patch <<'EOF'\n${patchText(FOREIGN_FILE)}EOF` }), FOREIGN_REFUSAL);
  assertDenied(preTool('view_image', { path: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertDenied(preTool('Bash', { command: `Get-Content ${FOREIGN_FILE}` }), FOREIGN_REFUSAL);
  const indented = `*** Begin Patch\n  *** Update File: ${FOREIGN_FILE}\n@@\n-a\n+b\n*** End Patch\n`;
  assertDenied(preTool('apply_patch', { command: indented }), FOREIGN_REFUSAL);
});

test('pre-tool refuses an edit with no file it can read and a shell call with no command text', () => {
  assertDenied(preTool('apply_patch', { command: '*** Begin Patch\n*** End Patch\n' }), 'found no file path');
  assertDenied(preTool('apply_patch', { input: 'x' }), 'found no file path');
  assertDenied(preTool('Bash', { command: `apply_patch <<'EOF'\n*** Begin Patch\n*** End Patch\nEOF` }), 'found no file path');
  assertDenied(preTool('Bash', { script: 'git push' }), 'found no command text');
  assertAllowed(preTool('Bash', {}));
  assertAllowed(preTool('Bash', { command: 'rg -n -F "*** Begin Patch" notes.txt' }));
  assert.ok(adapter.ASK_HINT.includes('rules/optimize-agents.rules') && asks.RULES_FILE.replace(/\\/g, '/') === 'rules/optimize-agents.rules');
});

test('pre-tool refuses a guard that is missing, so a broken install never lets a call through', () => {
  const brokenTree = path.join(SCRATCH_DIR, 'no-pre-bash-tree');
  fs.cpSync(path.join(TREE_DIR, 'hooks'), path.join(brokenTree, 'hooks'), { recursive: true });
  fs.rmSync(path.join(brokenTree, 'hooks', 'cc', 'pre-bash.js'));
  const result = spawnSync(process.execPath, [path.join(brokenTree, 'hooks', 'codex-adapter.mjs'), 'pre-tool'], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: PROJECT_DIR }), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
  });
  assertDenied({ status: result.status, stdout: result.stdout, stderr: result.stderr, answer: JSON.parse(result.stdout || 'null') }, 'hook pre-bash: did not answer');
});

test('pre-tool refuses a patch that deletes a file and points to Remove-Item as a plain command', () => {
  const deletion = '*** Begin Patch\n*** Delete File: old.txt\n*** End Patch\n';
  assertDenied(preTool('apply_patch', { command: deletion }), 'needs the user\'s confirmation');
  assertDenied(preTool('apply_patch', { command: deletion }), 'Remove-Item');
  assertDenied(preTool('apply_patch', { command: '*** Begin Patch\n*** Add File: a.txt\n+x\n*** Delete File: old.txt\n*** End Patch\n' }), 'deleting');
  assertDenied(preTool('Bash', { command: `apply_patch <<'EOF'\n${deletion}EOF` }), 'deleting');
});

test('pre-tool refuses every tty call, and checks or refuses write_stdin input', () => {
  for (const cmd of ['pwsh', 'node', 'pwsh -NoExit -Command echo', 'cmd /c pwsh', '& "C:\\Program Files\\PowerShell\\7\\pwsh.exe"', 'ssh host', 'node script.js']) {
    assertDenied(preTool('exec_command', { cmd, tty: true }), 'run the command without tty');
  }
  assertAllowed(preTool('exec_command', { cmd: 'pwsh', tty: false }));
  // Codex applies no prompt rule to write_stdin text: an ask is refused even where a rule covers the plain command
  assertDenied(preTool('write_stdin', { session_id: 1, chars: 'git push --force\n' }), 'hook pre-bash');
  assertDenied(preTool('write_stdin', { session_id: 1, chars: 'git pu' }), 'does not end with a line break');
  assertDenied(preTool('write_stdin', { session_id: 1, chars: 'Get-ChildItem -Recurse\n' }), 'Use: fd');
  assertDenied(preTool('write_stdin', { session_id: 1, chars: 'git status\nGet-ChildItem -Recurse\n' }), 'Use: fd');
  assertDenied(preTool('write_stdin', { session_id: 1, chars: '\u0003' }), 'control key');
  assertAllowed(preTool('write_stdin', { session_id: 1, chars: 'git status\n' }));
  assertAllowed(preTool('write_stdin', { session_id: 1, chars: '' }));
  assertAllowed(preTool('write_stdin', { session_id: 1 }));
});

test('pre-tool refuses every ask given as an argv list, since Codex matches no prompt rule for it', () => {
  assertDenied(preTool('Bash', { command: ['pwsh', '-Command', 'git push; rm -r x'] }), adapter.ASK_HINT);
  assertDenied(preTool('Bash', { command: ['git', 'push'] }), adapter.ASK_HINT);
  assertAllowed(preTool('Bash', { command: ['git', 'status'] }));
});

test('pre-tool lets project patches, plain commands and other tools pass with no output', () => {
  assertAllowed(preTool('apply_patch', { command: '*** Begin Patch\n*** Add File: notes.txt\n+hello\n*** End Patch\n' }));
  assertAllowed(preTool('Bash', { command: 'git status' }));
  assertAllowed(preTool('spawn_agent', { agent_type: 'searcher', message: 'find x' }));
});

test('pre-tool leaves a covered ask to Codex\'s prompt rule, refuses an uncovered one, follows plan and bypass modes', () => {
  assertAllowed(preTool('Bash', { command: 'git push origin main' }));
  assertAllowed(preTool('Bash', { command: 'git add -A; git commit -m x; git push' }));
  assertDenied(preTool('Bash', { command: 'git add -A && git commit -m x && git push' }), adapter.ASK_HINT);
  assertDenied(preTool('Bash', { command: 'git push origin main 2>&1' }), adapter.ASK_HINT);
  assertDenied(preTool('Bash', { command: 'remove-item x' }), 'write `Remove-Item`');
  assertDenied(preTool('Bash', { command: 'git push' }, { mode: 'plan' }), 'plan');
  assertAllowed(preTool('Bash', { command: 'pwsh -Command "git push"' }, { mode: 'bypassPermissions' }));
});

test('pre-tool passes a pre-bash block on as a deny with its replacement', () => {
  assertDenied(preTool('Bash', { command: 'Get-ChildItem -Recurse' }), 'Use: fd');
});

test('a pre-tool the adapter cannot read is refused; an unknown event or another unreadable event answers nothing', () => {
  assertDenied(runAdapter('pre-tool', null, { rawInput: '{not json' }), 'the Codex guard adapter failed');
  assertAllowed(runAdapter('no-such-event', {}));
  assertAllowed(runAdapter('prompt', null, { rawInput: '{not json' }));
});

test('session-start prints plain context: the active line, the start line and the workflow line', () => {
  const result = runAdapter('session-start', { hook_event_name: 'SessionStart', session_id: 'start-test', cwd: PROJECT_DIR, source: 'startup' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.answer, null, 'plain text, not JSON');
  const lines = result.stdout.split('\n');
  assert.equal(lines[0], adapter.ACTIVE_LINE);
  assert.match(lines[1], /^now \d{4}-\d\d-\d\d/);
  assert.match(result.stdout, /\nworkflow: /);
});

test('prompt answers with the user-prompt-submit note as UserPromptSubmit additionalContext', () => {
  const result = runAdapter('prompt', { hook_event_name: 'UserPromptSubmit', session_id: 'prompt-test', cwd: PROJECT_DIR, prompt: 'hi' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.answer.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(result.answer.hookSpecificOutput.additionalContext, /^now /);
});

test('post-tool answers a patch with the post-edit report as PostToolUse additionalContext, or nothing', () => {
  const result = runAdapter('post-tool', { hook_event_name: 'PostToolUse', session_id: 'post', cwd: PROJECT_DIR, tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Add File: plain.txt\n+hello\n*** End Patch\n' }, tool_response: 'ok' });
  assert.equal(result.status, 0, result.stderr);
  if (result.answer) assert.equal(result.answer.hookSpecificOutput.hookEventName, 'PostToolUse');
  assertAllowed(runAdapter('post-tool', { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: PROJECT_DIR }));
});

function gitProject(name) {
  const project = path.join(SCRATCH_DIR, name);
  fs.mkdirSync(project, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', project], { encoding: 'utf8' }).status, 0);
  fs.writeFileSync(path.join(project, 'new.txt'), 'x\n');
  return project;
}

const stopPayload = (cwd, lastMessage, extra = {}) => ({ hook_event_name: 'Stop', session_id: 'stop-test', turn_id: 't', cwd,
  stop_hook_active: false, last_assistant_message: lastMessage, ...extra });

test('stop blocks a turn that leaves uncommitted files and lets a closing question, a repeat and a missing answer pass', () => {
  const project = gitProject('stop-project');
  const blocked = runAdapter('stop', stopPayload(project, 'All done.'));
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(blocked.answer.decision, 'block');
  assert.match(blocked.answer.reason, /uncommitted changes/);
  assertAllowed(runAdapter('stop', stopPayload(project, 'All done.', { stop_hook_active: true })));
  assertAllowed(runAdapter('stop', stopPayload(project, 'Shall I commit?')));
  assertAllowed(runAdapter('stop', stopPayload(project, null)));
  assert.deepEqual(fs.readdirSync(path.join(TEMP_DIR, 'codex')).filter(name => name.startsWith('codex-transcript-')), []);
});

test('stop logs one hooks.log line each time it falls back to the question stand-in, none when the answer is sent', () => {
  const project = gitProject('stop-fallback-project');
  const sizeBefore = hookLogSize();
  assertAllowed(runAdapter('stop', stopPayload(project, 'All done.', { stop_hook_active: true })));
  assert.equal(hookLogSize(), sizeBefore, 'a known answer logs nothing');
  assertAllowed(runAdapter('stop', stopPayload(project, null)));
  const appended = fs.readFileSync(HOOK_LOG_FILE, 'utf8').slice(sizeBefore).split('\n').filter(line => /stand-in/.test(line));
  assert.equal(appended.length, 1, appended.join('\n'));
  assert.match(appended[0], /no last assistant message/);
});

test('session-end starts the sweep in its own process and answers nothing at once', () => {
  const started = Date.now();
  assertAllowed(runAdapter('session-end', { hook_event_name: 'SessionEnd', session_id: 'end-test', cwd: PROJECT_DIR, reason: 'other' }));
  assert.ok(Date.now() - started < 3000, 'within Codex\'s 3 s session-end limit');
});

// --- ask coverage of the shell policy ---

// Each ask of core/policy/shell-policy.json in the PowerShell forms Codex's shell tool runs.
const POWERSHELL_ASKS = {
  'git-push': ['git push', '& git push', 'git.exe push origin main', '& "git.exe" push', 'git -C . push', 'git -c a=b push',
    "pwsh -NoProfile -Command 'git push'", "powershell -c 'git push'", 'cmd /c git push', 'iex "git push"', 'Invoke-Expression "git push"',
    '& { git push }', 'git push; echo done', 'if ($true) { git push }', '$x = git push', '$(git push)', 'Set-Location sub; git push', 'Git push', 'GIT push'],
  'git-branch-delete': ['git branch -d old', 'git branch -D old', 'git branch --delete old'],
  'gh-pr-merge': ['gh pr merge 3', 'gh.exe pr merge 3 --squash'],
  'mise-use': ['mise use node@22', 'mise use -g node', 'mise.exe use -g node'],
  'npm-install': ['npm install', 'npm i lodash', 'npm.cmd install', 'npm ci', 'npm add x', 'npm --prefix app install', '& npm install'],
  'pnpm-install': ['pnpm install', 'pnpm add zod', 'pnpm.cmd add zod'],
  'yarn-bare': ['yarn', 'yarn.cmd'],
  'yarn-install': ['yarn install', 'yarn add zod'],
  'bun-install': ['bun install', 'bun add x', 'bun i'],
  'pip-install': ['pip install x', 'pip3 install x', 'pip.exe install x'],
  'python-pip-install': ['python -m pip install x', 'py -m pip install x', 'python.exe -m pip install x'],
  'uv-add': ['uv add x', 'uv.exe add x'],
  'uv-pip-install': ['uv pip install x'],
  rm: ['rm x', 'rm -Recurse -Force x', 'ls | rm'],
  'remove-item-alias': ['del x', 'erase x', 'rd x', 'ri x', 'rmdir x', 'gci | ri', 'cmd /c del x', 'cmd /c rd /s /q x'],
  'remove-item': ['Remove-Item x', 'remove-item x', 'Remove-Item -LiteralPath x', 'Microsoft.PowerShell.Management\\Remove-Item x',
    'Get-ChildItem x | Remove-Item'],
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
};
// The ids whose native forms are globs only: Codex has no prompt rule for them, so the adapter refuses every form.
const GLOB_ONLY_ASKS = new Set(readShellPolicy().ask
  .filter(entry => !entry.native.some(item => Array.isArray(item.argv) && !(item.withArgs === false && item.argv.length === 1)))
  .map(entry => entry.id));
// Ask cases of pre-bash.cases.json written for Git Bash whose PowerShell meaning is another command.
const BASH_ONLY_ASKS = {
  'g\\it push': 'in PowerShell g\\it is the relative path g\\it, not git',
  'g=git; $g push': 'PowerShell has no NAME=value assignment, so $g is empty there',
  '{git,push}': 'PowerShell has no brace expansion: {git,push} is a script block it does not run',
  'git push{,}': 'PowerShell has no brace expansion: push{,} is no push',
  '`echo git` push': 'in PowerShell the backtick escapes the e: echo git push prints text',
  '$IFS git push': 'PowerShell does not split $IFS, and a variable without & runs nothing',
};

// An ask either reaches Codex's prompt (no answer, and a prompt rule covers it) or is refused with the hint.
function assertAskHandled(command, cwd = PROJECT_DIR) {
  const result = preTool('Bash', { command }, { cwd });
  assert.equal(result.status, 0, result.stderr);
  if (result.stdout === '') {
    assert.ok(asks.isCovered(command, PREFIXES), `${command}: allowed although no prompt rule covers it`);
    return 'covered';
  }
  const reason = result.answer.hookSpecificOutput.permissionDecisionReason;
  assert.ok(reason.includes(adapter.ASK_HINT), `${command}: ${reason}`);
  return 'refused';
}

test('every shell-policy ask has PowerShell forms in this test', () => {
  assert.deepEqual(Object.keys(POWERSHELL_ASKS).sort(), readShellPolicy().ask.map(entry => entry.id).sort());
  assert.ok(fs.readFileSync(RULES_PATH, 'utf8').includes('prefix_rule('), 'the render holds the generated rules');
});

for (const [id, commands] of Object.entries(POWERSHELL_ASKS)) {
  test(`policy ask ${id}: every PowerShell form reaches Codex's prompt or is refused with the ask hint`, () => {
    const outcomes = commands.map(command => assertAskHandled(command));
    if (!GLOB_ONLY_ASKS.has(id)) {
      assert.ok(outcomes.includes('covered'), `${id}: no plain form reaches Codex's prompt`);
    }
  });
}

const PLACEHOLDERS = placeholderValues(TREE_DIR, REPO_DIR, TEMP_DIR);
const CASES = loadCases();

test('every ask case of pre-bash.cases.json reaches Codex\'s prompt or is refused with the ask hint in the codex render', () => {
  const askCases = CASES.filter(testCase => testCase.expect === 'ask' && !testCase.mode && !(testCase.command in BASH_ONLY_ASKS));
  assert.ok(askCases.length > 0);
  for (const testCase of askCases) {
    const command = fillPlaceholders(testCase.command, PLACEHOLDERS);
    if (command === null) continue;
    const cwd = testCase.cwd === undefined ? PROJECT_DIR : fillPlaceholders(testCase.cwd, PLACEHOLDERS);
    assertAskHandled(command, cwd);
  }
});

// --- the shared cases through the codex render's pre-bash.js ---

function runPreBash(command, { tool = 'PowerShell', cwd, mode, env } = {}) {
  const environment = { ...process.env };
  for (const [name, value] of Object.entries(env || {})) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    if (value !== null) environment[name] = value;
  }
  const input = { tool_name: tool, tool_input: { command }, cwd: cwd || REPO_DIR.replace(/\\/g, '/'), permission_mode: mode || 'default' };
  const logSizeBefore = hookLogSize();
  const result = spawnSync(process.execPath, [PRE_BASH], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, env: environment });
  assertNoGuardCrashSince(logSizeBefore);
  return { status: result.status, stdout: result.stdout || '', stderr: (result.stderr || '').trim() };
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
    if (expect === 0) assert.notEqual(output && output.permissionDecision, 'ask', details);
  }
}

for (const testCase of foreignRootCases(TREE_DIR).filter(candidate => candidate.tool === 'PowerShell')) {
  test(`codex pre-bash foreign root: ${testCase.name} -> ${testCase.expect}`, () => {
    checkPreBash(runPreBash(testCase.command, { tool: testCase.tool, env: testCase.env }), testCase.expect, testCase.reason);
  });
}

// a background case stands for Claude Code's run_in_background or Copilot's mode async; Codex's adapter sends neither
for (const testCase of CASES.filter(candidate => candidate.tool === 'PowerShell' && !candidate.background)) {
  const command = fillPlaceholders(testCase.command, PLACEHOLDERS);
  const cwd = testCase.cwd === undefined ? undefined : fillPlaceholders(testCase.cwd, PLACEHOLDERS);
  const mode = testCase.mode ? ` [${testCase.mode}]` : '';
  const skip = command === null || cwd === null ? 'a placeholder has no value on this machine' : false;
  test(`codex pre-bash: PowerShell ${JSON.stringify(testCase.command)}${mode} -> ${testCase.expect}`, { skip }, () => {
    checkPreBash(runPreBash(command, { ...testCase, cwd }), testCase.expect, testCase.reason);
  });
}

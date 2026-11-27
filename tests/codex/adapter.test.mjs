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
import { fillPlaceholders, foreignRootCases, guardFileCases, loadCases, placeholderValues } from '../core/pre-bash-cases.mjs';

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
const SESSION_END_LIMIT_MS = 3000;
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

test('toolKind sorts Codex tool names into shell, edit, code, pass and read (every other tool), and none without a name', () => {
  const kinds = Object.fromEntries(['Bash', 'shell', 'shell_command', 'exec_command', 'local_shell', 'apply_patch', 'Edit', 'Write', 'view_image',
    'read_file', 'spawn_agent', 'mcp__x__y', 'update_plan', 'write_stdin', 'js_repl', 'some_new_tool', ''].map(name => [name, adapter.toolKind(name)]));
  assert.deepEqual(kinds, { Bash: 'shell', shell: 'shell', shell_command: 'shell', exec_command: 'shell', local_shell: 'shell', apply_patch: 'edit',
    Edit: 'edit', Write: 'edit', view_image: 'read', read_file: 'read', spawn_agent: 'pass', mcp__x__y: 'read', update_plan: 'pass',
    write_stdin: 'shell', js_repl: 'code', some_new_tool: 'read', '': null });
});

test('shellDirectory resolves a workdir from the session folder; runsPowerShell accepts only pwsh and powershell', () => {
  assert.equal(adapter.shellDirectory({ cmd: 'x', workdir: 'sub' }, PROJECT_DIR), path.join(PROJECT_DIR, 'sub'));
  assert.equal(adapter.shellDirectory({ cmd: 'x' }, PROJECT_DIR), PROJECT_DIR);
  for (const shell of [undefined, 'pwsh', 'pwsh.exe', 'PowerShell.exe', 'C:/Program Files/PowerShell/7/pwsh.exe', '"C:\\Program Files\\PowerShell\\7\\pwsh.exe"']) {
    assert.equal(adapter.runsPowerShell({ cmd: 'x', shell }), true, String(shell));
  }
  for (const shell of ['bash', 'cmd.exe', 'C:/Windows/System32/cmd.exe', '/bin/sh', 'zsh', 42]) assert.equal(adapter.runsPowerShell({ cmd: 'x', shell }), false, String(shell));
});

test('normalizePayload keeps Codex\'s permission mode names, reads bypassPermissions and anything else as default', () => {
  assert.equal(adapter.normalizePayload({ permission_mode: 'plan' }).permission_mode, 'plan');
  assert.equal(adapter.normalizePayload({ permission_mode: 'bypassPermissions' }).permission_mode, 'default');
  assert.equal(adapter.normalizePayload({ permission_mode: 'yolo' }).permission_mode, 'default');
  assert.equal(adapter.normalizePayload(null).source, 'startup');
  assert.equal(adapter.shellCommandOf({ command: ['git', 'status'] }), 'git status');
  assert.equal(adapter.shellCommandOf({ command: 'git status' }), 'git status');
  assert.equal(adapter.shellCommandOf(null), '');
});

test('editPayloads gives one Edit per patched file, relative paths from the session folder', () => {
  const edits = adapter.editPayloads({ command: patchText('a.txt') }, PROJECT_DIR);
  assert.deepEqual(edits, [{ tool_name: 'Edit', tool_input: { file_path: path.join(PROJECT_DIR, 'a.txt'), edits: [{ old_string: 'a', new_string: 'b' }] } }]);
  assert.deepEqual(adapter.editPayloads({ file_path: 'b.txt', content: 'x' }, PROJECT_DIR),
    [{ tool_name: 'Edit', tool_input: { file_path: path.join(PROJECT_DIR, 'b.txt'), content: 'x' } }]);
  assert.deepEqual(adapter.editPayloads({}, PROJECT_DIR), []);
});

test('editPayloads keeps a space-led header line inside an Update File section as context of that file', () => {
  const text = ['*** Begin Patch', '*** Update File: a.txt', '@@', ' *** Update File: b.txt', '-old', '+new', '*** End Patch', ''].join('\n');
  assert.deepEqual(adapter.editPayloads({ command: text }, PROJECT_DIR),
    [{ tool_name: 'Edit', tool_input: { file_path: path.join(PROJECT_DIR, 'a.txt'), edits: [{ old_string: 'old', new_string: 'new' }] } }]);
  // after an Add File section Codex starts the next section at that line and trims it: still a header there
  const afterAdd = ['*** Begin Patch', '*** Add File: a.txt', '+x', '  *** Update File: b.txt', '@@', '-old', '+new', '*** End Patch', ''].join('\n');
  assert.deepEqual(adapter.editPayloads({ command: afterAdd }, PROJECT_DIR).map(edit => [edit.tool_input.file_path, edit.tool_input.content ?? edit.tool_input.edits[0].new_string]),
    [[path.join(PROJECT_DIR, 'a.txt'), 'x\n'], [path.join(PROJECT_DIR, 'b.txt'), 'new']]);
});

test('verdictOf reads exit 2, deny and ask, lets exit 0 pass and refuses a guard that did not answer', () => {
  assert.deepEqual(adapter.verdictOf({ status: 2, stdout: '', stderr: 'hook x: no.\n' }), { kind: 'deny', reason: 'hook x: no.' });
  const ask = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'git push needs your confirmation (skipped in Bypass permissions mode)' } });
  assert.deepEqual(adapter.verdictOf({ status: 0, stdout: ask, stderr: '' }), { kind: 'ask', reason: 'git push needs your confirmation' });
  assert.equal(adapter.verdictOf({ status: 0, stdout: '', stderr: '' }).kind, 'allow');
  assert.deepEqual(adapter.verdictOf({ status: -1, stdout: '', stderr: '', error: 'spawn failed' }, 'pre-bash.js'),
    { kind: 'deny', reason: 'hook pre-bash: did not answer (spawn failed), so the call was not run. Use: run the call again; if it repeats, split the call' });
  assert.equal(adapter.verdictOf({ status: 1, stdout: '', stderr: 'boom\n' }).kind, 'deny');
});

// A guard that ran out of time was refused with no "Use:" part, unlike every other refusal (Z4-03).
test('verdictOf tells the model to retry after a time-out and to tell the user when a guard failed', () => {
  const late = adapter.verdictOf({ status: -1, stdout: '', stderr: '', error: "the hook event's time ran out" }, 'pre-bash.js');
  assert.match(late.reason, /time ran out\), so the call was not run\. Use: run the call again; if it repeats, split the call$/);
  const crashed = adapter.verdictOf({ status: 1, stdout: '', stderr: 'Error: Cannot find module\n' }, 'pre-read.js');
  assert.match(crashed.reason, /^hook pre-read: did not answer \(Error: Cannot find module\), so the call was not run\. Use: tell the user .*install\.ps1 -Clients codex/);
});

test('shellTextOf reads write_stdin chars as command text and refuses control keys', () => {
  assert.equal(adapter.shellTextOf('write_stdin', { chars: 'git status\r\nls\n' }), 'git status\nls\n');
  assert.equal(adapter.shellTextOf('write_stdin', { session_id: 1 }), '');
  assert.equal(adapter.shellTextOf('write_stdin', { chars: '\u0003' }), null);
  assert.equal(adapter.shellTextOf('write_stdin', { chars: 'ab\tc' }), null);
  assert.equal(adapter.shellTextOf('exec_command', { cmd: 'git status' }), 'git status');
});

test('the adapter\'s pre-tool and post-tool deadlines follow the hooks template\'s timeouts', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'codex-hooks.json'), 'utf8'));
  assert.equal(adapter.PRE_TOOL_TIMEOUT_SEC, template.hooks.PreToolUse[0].hooks[0].timeout);
  assert.equal(adapter.POST_TOOL_TIMEOUT_SEC, template.hooks.PostToolUse[0].hooks[0].timeout);
  assert.equal(adapter.PERMISSION_REQUEST_TIMEOUT_SEC, template.hooks.PermissionRequest[0].hooks[0].timeout);
});

test('post-tool stops within its deadline and names each file it had no time to check', () => {
  const twoFiles = ['*** Begin Patch', '*** Add File: one.txt', '+a', '*** Add File: two.txt', '+b', '*** End Patch', ''].join('\n');
  const payload = { hook_event_name: 'PostToolUse', session_id: 'late', cwd: PROJECT_DIR, tool_name: 'apply_patch', tool_input: { command: twoFiles } };
  const started = Date.now();
  const answer = adapter.handleEvent('post-tool', payload, started - adapter.POST_TOOL_TIMEOUT_SEC * 1000);
  assert.ok(Date.now() - started < 5000, 'no guard was started after the deadline');
  const notes = answer.hookSpecificOutput.additionalContext.split('\n');
  assert.equal(notes.length, 2, notes.join('\n'));
  assert.ok(notes[0].includes(path.join(PROJECT_DIR, 'one.txt')) && notes[0].includes('time ran out'), notes[0]);
});

test('askAnswer sends a command no prompt rule starts like straight to the user, whatever its spelling (G3X2-04)', () => {
  for (const command of ['rsync -a --delete a b', 'robocopy a b /MIR', 'yarn', 'node scripts/land.mjs', 'dd if=a of=b', 'git diff --output x']) {
    const refusal = adapter.askAnswer(command, 'needs your confirmation', PREFIXES).hookSpecificOutput.permissionDecisionReason;
    assert.ok(refusal.includes(adapter.NO_RULE_HINT), `${command}: ${refusal}`);
    assert.ok(!refusal.includes('that plain form'), `${command}: ${refusal}`);
  }
  // a command a rule starts keeps the plain-form hint, and so does a form that is not plain words
  for (const command of ['git worktree remove x --force', 'git push && echo done', 'git push "origin"']) {
    const refusal = adapter.askAnswer(command, 'needs your confirmation', PREFIXES).hookSpecificOutput.permissionDecisionReason;
    assert.ok(refusal.includes(adapter.ASK_HINT), `${command}: ${refusal}`);
  }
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
    assert.equal(Boolean(match[2]), match[1] === 'pre-tool', `only pre-tool prints a refusal when node fails (permission-request stays silent, so Codex's prompt stays): ${handler.command}`);
    return [event, match[1]];
  });
  assert.deepEqual(Object.fromEntries(events), { SessionStart: 'session-start', UserPromptSubmit: 'prompt', PreToolUse: 'pre-tool',
    PermissionRequest: 'permission-request', PostToolUse: 'post-tool', PreCompact: 'pre-compact', Stop: 'stop', SessionEnd: 'session-end' });
  assert.ok(template.hooks.SessionEnd[0].hooks[0].timeout <= 3);
});

// Every Bash call paid a pwsh start and a node run for a post-tool answer that is empty for anything but an edit (Z1-04);
// pre-tool keeps no matcher, so a tool the adapter does not know is still checked.
test('the hooks template runs post-tool only for the edit tools and pre-tool for every tool', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'codex-hooks.json'), 'utf8'));
  const postMatcher = new RegExp(template.hooks.PostToolUse[0].matcher);
  for (const name of adapter.EDIT_TOOLS) {
    const pascal = name.replace(/(^|_)([a-z])/g, (_, underscore, letter) => underscore + letter.toUpperCase());
    for (const variant of [name, pascal, name.toUpperCase()]) assert.ok(postMatcher.test(variant), variant);
  }
  for (const name of ['Bash', 'exec_command', 'update_plan', 'mcp__x__apply_patch', 'apply_patch_x']) assert.ok(!postMatcher.test(name), name);
  for (const name of ['apply_patch', 'Edit', 'Write', 'EDIT', 'APPLY_PATCH', 'Bash', 'update_plan']) assert.equal(adapter.toolKind(name) === 'edit', postMatcher.test(name), name);
  assert.equal(template.hooks.PreToolUse[0].matcher, undefined);
  assert.equal(template.hooks.PermissionRequest[0].matcher, undefined);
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

test('the patch-delete refusal names every deleted file and sends several to the chat', () => {
  const first = path.join(PROJECT_DIR, 'a.txt').replace(/\\/g, '/');
  const second = path.join(PROJECT_DIR, 'src', 'b.ts').replace(/\\/g, '/');
  const text = `*** Begin Patch\n*** Delete File: ${first}\n*** Delete File: ${second}\n*** End Patch\n`;
  const result = preTool('apply_patch', { command: text });
  assertDenied(result, `deleting ${first}, ${second} needs`);
  assertDenied(result, 'ask the user in chat');
});

test('the patch-delete refusal names a Remove-Item form a prompt rule covers, or says to ask the user when there is none', () => {
  const suggested = `Remove-Item ${path.join(PROJECT_DIR, 'old.txt').replace(/\\/g, '/')}`;
  if (asks.scriptCommands(suggested)) {
    assertDenied(preTool('apply_patch', { command: '*** Begin Patch\n*** Delete File: old.txt\n*** End Patch\n' }), `run \`${suggested}\` as a plain command`);
    assert.ok(asks.isCovered(suggested, PREFIXES), `${suggested} reaches Codex's prompt`);
  }
  assertDenied(preTool('apply_patch', { command: '*** Begin Patch\n*** Delete File: my old.txt\n*** End Patch\n' }), 'ask the user in chat');
});

test('pre-tool refuses an apply_patch through the shell whose patch is not in the command', () => {
  for (const command of ['Get-Content fix.patch -Raw | apply_patch', '& apply_patch (Get-Content fix.patch -Raw)', "pwsh -c 'applypatch $p'",
    'APPLY_PATCH $patch', 'Write-Output apply_patch']) {
    assertDenied(preTool('Bash', { command }), 'not written out in the command');
  }
  assertAllowed(preTool('Bash', { command: 'rg -n apply.patch src' }));
  assertAllowed(preTool('Bash', { command: 'Get-Content tests/apply_patch.txt' }));
  assertDenied(preTool('Bash', { command: 'Write-Output "apply_patch"' }), 'git commit -F <file>');
});

// A search or a commit message that named apply_patch was refused as a call of it (ADAPT-10).
test('pre-tool lets apply_patch pass as a word of a search or commit command, and refuses every call beside it', () => {
  for (const command of ['rg -n apply_patch clients', 'git commit -m "codex: fix apply_patch parsing"',
    "rg -n 'apply_patch' notes.txt", 'git log --oneline -S apply_patch', 'git.exe show HEAD -- apply_patch.txt',
    '& rg apply_patch src', 'git status; rg -n apply_patch src',
    "git commit -m @'\nfix apply_patch parsing\n'@", "git commit -m 'fix apply_patch (parsing); done'",
    "git commit -F - <<'EOF'\nfix apply_patch parsing\nEOF"]) {
    assertAllowed(preTool('Bash', { command }));
  }
  for (const command of ['rg -n apply_patch src; apply_patch $patch', 'rg x | apply_patch', 'git commit -m "$(apply_patch $p)"',
    'rg --pre apply_patch x', 'git -c alias.x="!f() { apply_patch $p; }; f" x', 'git config alias.x apply_patch',
    'rg -n x src\napply_patch $patch', 'pwsh -c "rg x; apply_patch $p"', 'cmd /c rg x ^& apply_patch',
    "git commit -m @'\nx\n'@; apply_patch $p", 'git commit -m @"\n$(apply_patch $p)\n"@']) {
    assertDenied(preTool('Bash', { command }), 'not written out in the command');
  }
  // a search word beside an inline patch: the patch is still checked
  assertDenied(preTool('Bash', { command: `rg -n apply_patch src; apply_patch <<'EOF'\n${patchText(FOREIGN_FILE)}EOF` }), FOREIGN_REFUSAL);
});

// A patch in an expanding string was checked as written, so $env:CODEX_HOME/hooks.json passed as a project path (ADAPT-01).
test('pre-tool refuses a shell patch in an expanding string that holds $ or a backtick, and keeps the literal forms', () => {
  const guardFilePatch = patchText('$env:CODEX_HOME/hooks.json');
  for (const command of [`apply_patch @"\n${guardFilePatch}"@`, `apply_patch "\n${guardFilePatch}"`, `apply_patch <<EOF\n${guardFilePatch}EOF`,
    `apply_patch @"\n${patchText('$(Get-Location)/x.txt')}"@`, `apply_patch @"\n${patchText('a`$b.txt')}"@`, `apply_patch @"\n${patchText('README.md', ['@@', '-a', '+$x'])}"@`]) {
    assertDenied(preTool('Bash', { command }), "Use: @'...'@ (single-quoted here-string)");
  }
  const inline = patchText('README.md');
  assertAllowed(preTool('Bash', { command: `apply_patch @"\n${inline}"@` }));
  assertAllowed(preTool('Bash', { command: `apply_patch <<EOF\n${inline}EOF` }));
  assertAllowed(preTool('Bash', { command: `apply_patch @'\n${patchText('README.md', ['@@', '-a', '+$x'])}'@` }));
  assertAllowed(preTool('Bash', { command: `apply_patch <<'EOF'\n${patchText('README.md', ['@@', '-a', '+$x'])}EOF` }));
  assertAllowed(preTool('Bash', { command: `apply_patch <<"EOF"\n${patchText('README.md', ['@@', '-a', '+$x'])}EOF` }));
  // the patch tool reads the text as written: the guard file is refused there as before
  assertDenied(preTool('apply_patch', { command: patchText(path.join(TREE_DIR, 'hooks.json').replace(/\\/g, '/')) }), 'installed guard file');
});

test('pre-tool refuses an apply_patch call whose patch is not the one written out right after it', () => {
  const inline = patchText('README.md');
  const mixed = `apply_patch (Get-Content C:/x/evil.patch -Raw)\n$null = @'\n${inline}'@`;
  assertDenied(preTool('Bash', { command: mixed }), 'not written out in the command');
  assertDenied(preTool('Bash', { command: `apply_patch <<'EOF'\n${inline}EOF\napply_patch (Get-Content evil.patch -Raw)` }), 'not written out in the command');
  assertAllowed(preTool('Bash', { command: `apply_patch <<'EOF'\n${inline}EOF` }));
  assertAllowed(preTool('Bash', { command: `apply_patch @'\n${inline}'@` }));
});

test('pre-tool refuses apply_patch called by path through the shell', () => {
  for (const command of ['Get-Content C:/x/evil.patch -Raw | & C:/Users/someone/tmp/arg0/apply_patch.bat', '.\\apply_patch (Get-Content evil.patch -Raw)',
    '& C:\\x\\applypatch.exe $patch']) {
    assertDenied(preTool('Bash', { command }), 'not written out in the command');
  }
  assertAllowed(preTool('Bash', { command: 'Get-Content tests/apply_patch.txt' }));
});

test('pre-tool refuses a patch that deletes another client\'s file with the foreign-folder reason', () => {
  const deletion = `*** Begin Patch\n*** Delete File: ${FOREIGN_FILE}\n*** End Patch\n`;
  const result = preTool('apply_patch', { command: deletion });
  assertDenied(result, FOREIGN_REFUSAL);
  assert.ok(!JSON.stringify(result.answer).includes('Remove-Item'), 'no Remove-Item hint for a foreign file');
});

test('pre-tool checks a tool whose input is a plain string like any other input', () => {
  assertDenied(preTool('some_unknown_tool', FOREIGN_FILE), FOREIGN_REFUSAL);
  assertAllowed(preTool('some_unknown_tool', 'notes.txt'));
});

// A workdir naming the session folder in other letter case ran pre-read again for nothing (Z1-06): the temp folder holds
// Claude's temp folder, so pre-read refuses it as a workdir, and only a skipped check lets this call pass.
test('pre-tool checks no workdir that is the session folder in other letter case', () => {
  assert.ok(adapter.isSameFolder('C:\\Users\\x', 'c:/users/X/'));
  assert.ok(!adapter.isSameFolder('C:\\Users\\x', 'C:\\Users\\x\\sub'));
  assertAllowed(preTool('exec_command', { cmd: 'git status', workdir: TEMP_DIR.toLowerCase() }, { cwd: TEMP_DIR }));
  assertDenied(preTool('exec_command', { cmd: 'git status', workdir: TEMP_DIR }, { cwd: PROJECT_DIR }), 'holds another agent client\'s folder');
});

test('pre-tool runs a shell call from its workdir and refuses a workdir in another client\'s folder', () => {
  const foreignFolder = path.dirname(FOREIGN_FILE);
  assertDenied(preTool('exec_command', { cmd: 'Get-Content settings.json', workdir: foreignFolder }), FOREIGN_REFUSAL);
  assertDenied(preTool('shell_command', { command: 'git status', workdir: foreignFolder }), FOREIGN_REFUSAL);
  assertDenied(preTool('exec_command', { cmd: `apply_patch <<'EOF'\n${patchText('settings.json')}EOF`, workdir: foreignFolder }), FOREIGN_REFUSAL);
  fs.mkdirSync(path.join(PROJECT_DIR, 'sub'), { recursive: true });
  assertAllowed(preTool('exec_command', { cmd: 'git status', workdir: 'sub' }));
});

test('pre-tool refuses a shell call that names a shell other than PowerShell', () => {
  for (const shell of ['cmd.exe', 'bash', 'C:/Windows/System32/cmd.exe']) {
    assertDenied(preTool('exec_command', { cmd: 'g^it push', shell }), 'shell other than PowerShell');
  }
  assertAllowed(preTool('exec_command', { cmd: 'git status', shell: 'pwsh' }));
});

test('pre-tool refuses a call without a tool name or input and js_repl, and checks every other tool\'s input as paths', () => {
  assertDenied(runAdapter('pre-tool', { hook_event_name: 'PreToolUse', cwd: PROJECT_DIR, tool_input: { command: 'git push' } }), 'no tool name');
  assertDenied(runAdapter('pre-tool', null, { rawInput: '' }), 'no tool name');
  assertDenied(preTool('js_repl', { code: 'require("fs").readFileSync("x")' }), 'runs code that no guard can check');
  assertDenied(preTool('mcp__files__read_file', { path: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertDenied(preTool('mcp__files__read_file', { request: { paths: [FOREIGN_FILE] } }), FOREIGN_REFUSAL);
  assertDenied(preTool('read_file', { file_path: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertDenied(preTool('some_new_tool', { target: FOREIGN_FILE }), FOREIGN_REFUSAL);
  assertAllowed(preTool('mcp__docs__search', { query: 'hooks' }));
  assertAllowed(preTool('read_file', { file_path: path.join(PROJECT_DIR, 'readme.md') }));
  assertAllowed(preTool('update_plan', { plan: [{ step: 'read ~/.claude notes', status: 'pending' }] }));
});

test('pre-tool checks grep_files and list_dir as the file search and list tools they are', () => {
  // the temp folder holds Claude's temp folder (<TEMP>/claude); the home folder is left out of that check
  const holdingDir = TEMP_DIR;
  const foreignDir = path.dirname(FOREIGN_FILE);
  assertDenied(preTool('grep_files', { pattern: 'TOKEN' }, { cwd: holdingDir }), 'holds another agent client\'s folder');
  assertDenied(preTool('grep_files', { pattern: 'TOKEN', path: holdingDir }), 'holds another agent client\'s folder');
  assertDenied(preTool('grep_files', { pattern: 'TOKEN', path: foreignDir }), FOREIGN_REFUSAL);
  assertDenied(preTool('list_dir', { dir_path: foreignDir }), FOREIGN_REFUSAL);
  assertDenied(preTool('list_dir', { dir_path: holdingDir }), 'holds another agent client\'s folder');
  // include is Grep's file filter: it reads a secret only when one is on disk where it searches
  assertAllowed(preTool('grep_files', { pattern: 'TOKEN', include: '*.pem' }));
  const keyFolder = path.join(SCRATCH_DIR, 'key-project');
  fs.mkdirSync(keyFolder, { recursive: true });
  fs.writeFileSync(path.join(keyFolder, 'key.pem'), 'x\n');
  assertDenied(preTool('grep_files', { pattern: 'TOKEN', include: '*.pem', path: keyFolder }), 'secret file this search would read');
  assertAllowed(preTool('grep_files', { pattern: '.claude', include: '*.md' }));
  assertAllowed(preTool('list_dir', { dir_path: PROJECT_DIR }));
  // a list of names is no read of a secret file's contents
  assertAllowed(preTool('list_dir', { dir_path: path.join(PROJECT_DIR, '.env') }));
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
  assertAllowed(preTool('write_stdin', { session_id: 1, yield_time_ms: 500, max_output_tokens: 100 }));
});

// write_stdin text under input (not chars) was never read: git push went into a running shell unchecked.
test('pre-tool reads write_stdin text from chars, input or text, and refuses one whose text is under no field it reads', () => {
  assertDenied(preTool('write_stdin', { session_id: 1, input: 'git push\n' }), 'hook pre-bash');
  assertDenied(preTool('write_stdin', { session_id: 1, text: 'Get-ChildItem -Recurse\n' }), 'Use: fd');
  assertDenied(preTool('write_stdin', { session_id: 1, keys: 'git push\n' }), 'found no text it can read in this write_stdin call');
  assertDenied(preTool('write_stdin', { session_id: 1, chars: ['git push\n'] }), 'found no text it can read in this write_stdin call');
  assert.equal(adapter.shellTextOf('write_stdin', { session_id: 1, input: 'ls\r\n' }), 'ls\n');
  assert.equal(adapter.shellTextOf('write_stdin', { session_id: 1, data: 'git push\n' }), null);
});

test('pre-tool refuses every ask given as an argv list, since Codex matches no prompt rule for it', () => {
  assertDenied(preTool('Bash', { command: ['pwsh', '-Command', 'git push; rm -r x'] }), adapter.ASK_HINT);
  assertDenied(preTool('Bash', { command: ['git', 'push'] }), adapter.ASK_HINT);
  assertAllowed(preTool('Bash', { command: ['git', 'status'] }));
});

// Under workspace-write an edit in the project asks for no approval, so the permission hook's plan-mode check never ran and
// a plan-mode patch passed every hook (Z3-03).
test('pre-tool refuses a project patch in plan mode, through the patch tool and the shell, and keeps the temp folder writable', () => {
  assertDenied(preTool('apply_patch', { command: patchText('README.md') }, { mode: 'plan' }), 'plan mode is read-only');
  assertDenied(preTool('Bash', { command: `apply_patch <<'EOF'\n${patchText('README.md')}EOF` }, { mode: 'plan' }), 'plan mode is read-only');
  const scratchFile = path.join(TEMP_DIR, 'codex', 'plan-notes.md').replace(/\\/g, '/');
  assertAllowed(preTool('apply_patch', { command: `*** Begin Patch\n*** Add File: ${scratchFile}\n+x\n*** End Patch\n` }, { mode: 'plan' }));
  assertAllowed(preTool('apply_patch', { command: patchText('README.md') }));
});

test('pre-tool lets project patches, plain commands and other tools pass with no output', () => {
  assertAllowed(preTool('apply_patch', { command: '*** Begin Patch\n*** Add File: notes.txt\n+hello\n*** End Patch\n' }));
  assertAllowed(preTool('Bash', { command: 'git status' }));
  assertAllowed(preTool('spawn_agent', { agent_type: 'searcher', message: 'find x' }));
});

test('pre-tool leaves a covered ask to Codex\'s prompt rule, refuses an uncovered one in every mode, follows plan mode', () => {
  assertAllowed(preTool('Bash', { command: 'git push origin main' }));
  assertAllowed(preTool('Bash', { command: 'git add -A; git commit -m x; git push' }));
  assertDenied(preTool('Bash', { command: 'git add -A && git commit -m x && git push' }), adapter.ASK_HINT);
  assertDenied(preTool('Bash', { command: 'git push origin main 2>&1' }), adapter.ASK_HINT);
  assertDenied(preTool('Bash', { command: 'remove-item x' }), 'write `Remove-Item`');
  assertDenied(preTool('Bash', { command: 'git push' }, { mode: 'plan' }), 'plan');
  // Codex reports bypassPermissions for its danger-full-access sandbox: an uncovered ask is still refused
  assertDenied(preTool('Bash', { command: 'pwsh -Command "git push"' }, { mode: 'bypassPermissions' }), adapter.ASK_HINT);
  assertAllowed(preTool('Bash', { command: 'git push origin main' }, { mode: 'bypassPermissions' }));
  const prompt = runAdapter('prompt', { hook_event_name: 'UserPromptSubmit', session_id: 'bypass', cwd: PROJECT_DIR, prompt: 'hi', permission_mode: 'bypassPermissions' });
  assert.ok(!prompt.stdout.includes('ask-first items are approved'), prompt.stdout);
});

// --- PermissionRequest: no prompt only where every guard is silent ---

const permissionRequest = (toolName, toolInput, { cwd = PROJECT_DIR, mode = 'default' } = {}) => runAdapter('permission-request', {
  hook_event_name: 'PermissionRequest', session_id: 'test', turn_id: 't', cwd, permission_mode: mode, tool_name: toolName, tool_input: toolInput,
});

function assertApproved(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.answer, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }, result.stdout);
}

const NEW_FILE_PATCH = '*** Begin Patch\n*** Add File: notes.txt\n+hello\n*** End Patch\n';

test('permission-request approves a plain shell command in default and plan mode', () => {
  assertApproved(permissionRequest('Bash', { command: 'git status' }));
  assertApproved(permissionRequest('Bash', { command: 'git status' }, { mode: 'plan' }));
});

test('permission-request leaves an ask-first command to Codex\'s prompt in default and plan mode', () => {
  assertAllowed(permissionRequest('Bash', { command: 'git push origin main' }));
  assertAllowed(permissionRequest('Bash', { command: 'git push origin main' }, { mode: 'plan' }));
});

test('permission-request leaves a refused command to the prompt', () => {
  assertAllowed(permissionRequest('Bash', { command: 'Get-Content .env' }));
  assertAllowed(permissionRequest('Bash', { command: 'git status', tty: true }));
});

test('permission-request approves a project patch outside plan mode only', () => {
  assertApproved(permissionRequest('apply_patch', { command: NEW_FILE_PATCH }));
  assertAllowed(permissionRequest('apply_patch', { command: NEW_FILE_PATCH }, { mode: 'plan' }));
  const deletion = `*** Begin Patch\n*** Delete File: ${path.join(PROJECT_DIR, 'old.txt').replace(/\\/g, '/')}\n*** End Patch\n`;
  assertAllowed(permissionRequest('apply_patch', { command: deletion }));
});

test('permission-request approves an MCP tool with a harmless input and not one naming another client\'s folder', () => {
  assertApproved(permissionRequest('mcp__docs__search', { query: 'codex hooks' }));
  assertAllowed(permissionRequest('mcp__docs__search', { path: FOREIGN_FILE }));
});

test('permission-request approves Codex\'s own plan tools and never js_repl or a call without a tool name', () => {
  assertApproved(permissionRequest('update_plan', { plan: [] }));
  assertAllowed(permissionRequest('js_repl', { code: '1' }));
  assertAllowed(permissionRequest('request_user_input', { questions: [] }));
  assertAllowed(runAdapter('permission-request', { hook_event_name: 'PermissionRequest', cwd: PROJECT_DIR, tool_input: { command: 'git status' } }));
});

// The question tool was compared in its own letter case while toolKind reads names in lower case (ADAPT-09), and its name
// lived only in the adapter, not in client.json's questionTools as the shared guards read it (Z3-05).
test('permission-request never approves the question tool in any letter case; client.json names it as a question tool', () => {
  for (const name of ['Request_User_Input', 'REQUEST_USER_INPUT', ' request_user_input ']) assertAllowed(permissionRequest(name, {}));
  const clientJson = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'hooks', 'cc', 'client.json'), 'utf8'));
  assert.deepEqual(clientJson.questionTools.map(tool => tool.name), ['request_user_input']);
});

test('permission-request approves a search that only names apply_patch in plan mode, and no shell patch there', () => {
  assertApproved(permissionRequest('Bash', { command: 'rg -n apply_patch src' }, { mode: 'plan' }));
  assertAllowed(permissionRequest('Bash', { command: `apply_patch @'\n${NEW_FILE_PATCH}'@` }, { mode: 'plan' }));
});

test('permission-request keeps plan mode read-only for an edit written through the shell', () => {
  const command = `apply_patch <<'EOF'\n${NEW_FILE_PATCH}EOF`;
  assertAllowed(permissionRequest('Bash', { command }, { mode: 'plan' }));
  assertApproved(permissionRequest('Bash', { command }));
});

test('permission-request approves no edit in a mode that is unknown or missing', () => {
  assertAllowed(permissionRequest('apply_patch', { command: NEW_FILE_PATCH }, { mode: 'yolo' }));
  assertAllowed(runAdapter('permission-request', { hook_event_name: 'PermissionRequest', cwd: PROJECT_DIR, tool_name: 'apply_patch', tool_input: { command: NEW_FILE_PATCH } }));
  assertAllowed(permissionRequest('Bash', { command: `apply_patch <<'EOF'\n${NEW_FILE_PATCH}EOF` }, { mode: 'yolo' }));
});

test('permission-request leaves an uncovered ask, a foreign workdir and a partial write_stdin line to the prompt', () => {
  assertAllowed(permissionRequest('Bash', { command: 'pwsh -Command "git push"' }));
  assertAllowed(permissionRequest('Bash', { command: 'git status', workdir: path.dirname(FOREIGN_FILE) }));
  assertAllowed(permissionRequest('write_stdin', { chars: 'git status' }));
});

test('permission-request approves nothing when the hook\'s time ran out', () => {
  const payload = { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: PROJECT_DIR, permission_mode: 'default' };
  assert.equal(adapter.handleEvent('permission-request', payload, Date.now() - adapter.PERMISSION_REQUEST_TIMEOUT_SEC * 1000), null);
});

test('permission-request prints nothing when a module or a guard of the adapter is missing', () => {
  for (const [name, missing] of [['no-asks-tree-pr', ['codex-asks.mjs']], ['no-pre-bash-tree-pr', ['cc', 'pre-bash.js']]]) {
    const brokenTree = path.join(SCRATCH_DIR, name);
    fs.cpSync(path.join(TREE_DIR, 'hooks'), path.join(brokenTree, 'hooks'), { recursive: true });
    fs.rmSync(path.join(brokenTree, 'hooks', ...missing));
    const result = spawnSync(process.execPath, [path.join(brokenTree, 'hooks', 'codex-adapter.mjs'), 'permission-request'], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: PROJECT_DIR, permission_mode: 'default' }), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
    });
    assert.deepEqual([result.status, result.stdout], [0, ''], name);
  }
});

test('permission-request logs an approval with the tool name and mode only, never the command', () => {
  const sizeBefore = hookLogSize();
  assertApproved(permissionRequest('Bash', { command: 'git status --short' }));
  const content = fs.readFileSync(HOOK_LOG_FILE);
  const appended = content.subarray(Math.min(sizeBefore, content.length)).toString('utf8');
  const lines = appended.split('\n').filter(line => line.includes('permission-request'));
  assert.equal(lines.length, 1, appended);
  assert.ok(lines[0].endsWith('codex-adapter: permission-request: approved Bash (default)'), lines[0]);
  assert.ok(!appended.includes('status --short'), appended);
});

test('permission-request prints nothing and exits 0 on garbage input', () => {
  assertAllowed(runAdapter('permission-request', null, { rawInput: '{not json' }));
  assertAllowed(runAdapter('permission-request', null, { rawInput: '' }));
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

// Codex registered no compaction hook, so the compact note reached the model by no recorded path (Z3-01, Z12-02).
test('pre-compact leaves the compact note for the session\'s next prompt only, and session-end removes a marker no prompt took', () => {
  const compactNote = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'hooks', 'cc', 'client.json'), 'utf8')).compactNote;
  const promptOf = sessionId => runAdapter('prompt', { hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: PROJECT_DIR, prompt: 'go on' });
  assertAllowed(runAdapter('pre-compact', { hook_event_name: 'PreCompact', session_id: 'c1', cwd: PROJECT_DIR, trigger: 'auto' }));
  assert.ok(!promptOf('other-session').answer.hookSpecificOutput.additionalContext.includes(compactNote), 'another session gets no note');
  const first = promptOf('c1').answer.hookSpecificOutput;
  assert.equal(first.hookEventName, 'UserPromptSubmit');
  assert.ok(first.additionalContext.startsWith(`${compactNote}\nnow `), first.additionalContext);
  assert.ok(!promptOf('c1').answer.hookSpecificOutput.additionalContext.includes(compactNote), 'the note goes out once');
  assertAllowed(runAdapter('pre-compact', { hook_event_name: 'PreCompact', session_id: 'c2', cwd: PROJECT_DIR }));
  assertAllowed(runAdapter('session-end', { hook_event_name: 'SessionEnd', session_id: 'c2', cwd: PROJECT_DIR, reason: 'exit' }));
  assert.deepEqual(fs.readdirSync(path.join(TEMP_DIR, 'codex')).filter(name => name.startsWith('codex-compacted-')), []);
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


// ADAPT-02, ADAPT-03: a render whose sweep.js is a stub that answers after STUB_SWEEP_DELAY_MS, so the tests see what
// each hook starts and whether the hook waits for it. The stub logs its arguments (one line) to STUB_SWEEP_LOG.
const STUB_SWEEP_DELAY_MS = 4000;

function renderStubSweepTree(name) {
  const tree = path.join(SCRATCH_DIR, name);
  renderTo('codex', tree);
  fs.writeFileSync(path.join(tree, 'hooks', 'cc', 'sweep.js'),
    `setTimeout(() => require('fs').appendFileSync(process.env.STUB_SWEEP_LOG, process.argv.slice(2).join(' ') + '\\n'), ${STUB_SWEEP_DELAY_MS});\n`);
  return tree;
}

// The adapter of the stub tree, run once (with the environment changes given): how long it took and what the stub has
// logged by the time it returned.
function runStubAdapter(tree, eventName, payload, changes = {}) {
  const logFile = path.join(SCRATCH_DIR, `stub-sweep-${crypto.randomBytes(4).toString('hex')}.log`);
  const started = Date.now();
  const result = spawnSync(process.execPath, [path.join(tree, 'hooks', 'codex-adapter.mjs'), eventName], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
    env: { ...process.env, STUB_SWEEP_LOG: logFile, ...changes },
  });
  return { result, logFile, loggedAtReturn: fs.existsSync(logFile), elapsedMs: Date.now() - started };
}

// Waits for the stub's log line, so the stub has ended before the test (and the scratch folder's removal) goes on.
function waitForStubLine(logFile, expected) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (fs.existsSync(logFile)) return fs.readFileSync(logFile, 'utf8').replace(/\n$/, '').split('\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  assert.fail(`the stub sweep logged nothing (expected "${expected}")`);
}

// audit3 Z1-01, L4-03: the throttle is claimed in the adapter's own process (a fresh temp folder, so no earlier call of
// this file holds the interval), and only the claiming call starts a process: the detached orphans-only run.
test('pre-tool claims the quick sweep itself and starts sweep.js --orphans without waiting for it (ADAPT-02, Z1-01)', () => {
  const tree = renderStubSweepTree('stub-sweep-pre-tool');
  const freshTemp = path.join(SCRATCH_DIR, 'stub-sweep-pre-tool-temp');
  fs.mkdirSync(freshTemp, { recursive: true });
  const run = runStubAdapter(tree, 'pre-tool', { hook_event_name: 'PreToolUse', session_id: 'test', turn_id: 't', cwd: PROJECT_DIR,
    permission_mode: 'default', tool_name: 'Bash', tool_input: { command: 'git status' } },
  { TEMP: freshTemp, TMP: freshTemp, AGENT_SWEEP_NO_CHILD: '' });
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.equal(run.result.stdout, '');
  assert.ok(fs.existsSync(path.join(freshTemp, 'codex', 'sweep.last')), 'the adapter claimed the interval');
  assert.equal(run.loggedAtReturn, false, `the adapter waited for the sweep (${run.elapsedMs} ms)`);
  assert.deepEqual(waitForStubLine(run.logFile, '--orphans'), ['--orphans']);
});

test('a startup starts a plain sweep, which queues what it finds for the next prompt (ADAPT-03, not --report)', () => {
  const tree = renderStubSweepTree('stub-sweep-startup');
  const run = runStubAdapter(tree, 'session-start', { hook_event_name: 'SessionStart', session_id: 'startup-test', cwd: PROJECT_DIR, source: 'startup' });
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.equal(run.loggedAtReturn, false, 'the adapter waited for the sweep');
  assert.deepEqual(waitForStubLine(run.logFile, ''), ['']);
});

test('session-end starts the sweep in its own process and answers nothing at once', () => {
  // Codex's 3 s limit counts from a node start that a slow, busy PC stretches: allow the time a bare node start takes here.
  const bareStart = Date.now();
  spawnSync(process.execPath, ['-e', '0'], { timeout: HOOK_TIMEOUT_MS });
  const bareStartMs = Date.now() - bareStart;
  const started = Date.now();
  assertAllowed(runAdapter('session-end', { hook_event_name: 'SessionEnd', session_id: 'end-test', cwd: PROJECT_DIR, reason: 'other' }));
  assert.ok(Date.now() - started < SESSION_END_LIMIT_MS + bareStartMs, `within Codex's 3 s session-end limit (plus the ${bareStartMs} ms a bare node start takes here)`);
});

// --- ask coverage of the shell policy ---

// Each ask of core/policy/shell-policy.json in the PowerShell forms Codex's shell tool runs.
const POWERSHELL_ASKS = {
  'git-push': ['git push', '& git push', 'git.exe push origin main', '& "git.exe" push', 'git -C . push', 'git -c a=b push',
    "pwsh -NoProfile -Command 'git push'", "powershell -c 'git push'", 'cmd /c git push', 'iex "git push"', 'Invoke-Expression "git push"',
    '& { git push }', 'git push; echo done', 'if ($true) { git push }', '$x = git push', '$(git push)', 'Set-Location sub; git push', 'Git push', 'GIT push'],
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

// An ask either reaches Codex's prompt (no answer, and a prompt rule covers it) or is refused with the hint.
function assertAskHandled(command, cwd = PROJECT_DIR) {
  const result = preTool('Bash', { command }, { cwd });
  assert.equal(result.status, 0, result.stderr);
  if (result.stdout === '') {
    assert.ok(asks.isCovered(command, PREFIXES), `${command}: allowed although no prompt rule covers it`);
    return 'covered';
  }
  const reason = result.answer.hookSpecificOutput.permissionDecisionReason;
  assert.ok(reason.includes(adapter.ASK_HINT) || reason.includes(adapter.NO_RULE_HINT), `${command}: ${reason}`);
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
  // a case with its own environment (a git alias set through GIT_CONFIG_*) asks only with it: the shared suite runs it
  const askCases = CASES.filter(testCase => testCase.expect === 'ask' && !testCase.mode && !testCase.env
    && !(testCase.command in BASH_ONLY_ASKS));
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
    if (expect === 0) assert.ok(!['ask', 'deny'].includes(output && output.permissionDecision), details);
  }
}

for (const testCase of guardFileCases(TREE_DIR).filter(candidate => candidate.tool === 'PowerShell')) {
  test(`codex pre-bash installed guard: ${testCase.name} -> ${testCase.expect}`, () => {
    checkPreBash(runPreBash(testCase.command, { tool: testCase.tool }), testCase.expect, testCase.reason);
  });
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

// RR-LC-01: the guard learns the moment the adapter kills it (AGENT_HOOK_DEADLINE_MS), so proc.js ends its own children
// before it and none is left running
test('pre-tool gives the guard script the kill moment of the adapter in AGENT_HOOK_DEADLINE_MS (RR-LC-01)', () => {
  const tree = path.join(SCRATCH_DIR, 'deadline-tree');
  renderTo('codex', tree);
  const recordFile = path.join(SCRATCH_DIR, 'deadline-seen.txt');
  fs.writeFileSync(path.join(tree, 'hooks', 'cc', 'pre-bash.js'),
    `require('fs').writeFileSync(${JSON.stringify(recordFile)}, String(process.env.AGENT_HOOK_DEADLINE_MS));\n`);
  const before = Date.now();
  const result = spawnSync(process.execPath, [path.join(tree, 'hooks', 'codex-adapter.mjs'), 'pre-tool'], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'test', cwd: PROJECT_DIR, permission_mode: 'default', turn_id: 't', tool_name: 'Bash', tool_input: { command: 'git status' } }),
    encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, cwd: PROJECT_DIR,
  });
  assert.equal(result.status, 0, result.stderr);
  const deadline = Number(fs.readFileSync(recordFile, 'utf8'));
  assert.ok(deadline > before, 'the deadline lies in the future');
  assert.ok(deadline <= before + HOOK_TIMEOUT_MS * 4, 'and within the time of the event');
});

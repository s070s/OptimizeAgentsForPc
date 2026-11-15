// Checks the OpenCode plugin wrapper (plugins/guards.js and hooks/guard-core.mjs): how OpenCode's tool calls and events
// reach the guard scripts of hooks/cc/ and what comes back. The scripts run for real, in a scratch config dir that holds
// a copy of hooks/ and env.json, with TEMP/TMP, the sweep (dry, no child) and a temp git repo all inside
// <tmp>/claude/test-<random>, so the real OpenCode config dir, %TEMP%\claude and every real process stay untouched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = path.join(REPO_DIR, 'opencode');
const GIT_TIMEOUT_MS = 30000;
// Built from parts, so this file itself does not look like it silences a check to the pre-edit-write guard.
const TS_SILENCER = '// @ts-' + 'ignore';
const FOCUSED_TEST = 'it.' + 'only("x", () => {})';
const LINT_SILENCER = '// eslint-' + 'disable-next-line';

const testDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
const configDir = path.join(testDir, 'config');
const tempDir = path.join(testDir, 'tmp');
const projectDir = path.join(testDir, 'project');
fs.mkdirSync(path.join(tempDir, 'claude'), { recursive: true });
fs.mkdirSync(configDir, { recursive: true });
fs.mkdirSync(projectDir, { recursive: true });
fs.cpSync(path.join(SOURCE_DIR, 'hooks'), path.join(configDir, 'hooks'), { recursive: true });
fs.copyFileSync(path.join(SOURCE_DIR, 'env.json'), path.join(configDir, 'env.json'));
// the child scripts and the module itself read TEMP at start: set it before the module is imported
Object.assign(process.env, { TEMP: tempDir, TMP: tempDir, TMPDIR: tempDir, CLAUDE_SWEEP_DRY: '1', CLAUDE_SWEEP_NO_CHILD: '1' });
const core = await import(pathToFileURL(path.join(configDir, 'hooks', 'guard-core.mjs')).href);
const plugin = await import(pathToFileURL(path.join(SOURCE_DIR, 'plugins', 'guards.js')).href);

function git(...args) {
  const result = spawnSync('git', ['-C', projectDir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

before(() => {
  git('init', '-b', 'main');
  fs.writeFileSync(path.join(projectDir, 'readme.md'), 'x\n');
  git('add', 'readme.md');
  git('commit', '-m', 'first');
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

// A fake OpenCode client: the messages of a session, and the prompts the plugin sends.
function fakeClient(messages = []) {
  const prompts = [];
  return {
    prompts,
    session: {
      messages: async () => ({ data: messages }),
      promptAsync: async options => { prompts.push(options.body.parts[0].text); },
    },
  };
}

async function newHooks(client = fakeClient()) {
  return core.createGuards({ configDir, directory: projectDir, client });
}

function beforeCall(hooks, tool, args, sessionID = 's1') {
  return hooks['tool.execute.before']({ tool, sessionID, callID: 'c1' }, { args });
}

test('plugins/guards.js exports one plugin function that returns the hooks', async () => {
  assert.deepEqual(Object.keys(plugin), ['default']);
  const hooks = await plugin.default({ client: fakeClient(), directory: projectDir });
  for (const name of ['tool.execute.before', 'tool.execute.after', 'chat.message', 'event', 'shell.env', 'dispose',
    'experimental.chat.system.transform', 'experimental.session.compacting']) {
    assert.equal(typeof hooks[name], 'function', name);
  }
});

test('the bash tool: a blocked command throws the guard message, an allowed one passes', async () => {
  const hooks = await newHooks();
  await assert.rejects(beforeCall(hooks, 'bash', { command: 'find / -name x' }), /hook pre-bash: find is blocked/);
  await assert.rejects(beforeCall(hooks, 'bash', { command: 'git stash' }), /pre-bash/);
  await beforeCall(hooks, 'bash', { command: 'git status -sb' });
  await beforeCall(hooks, 'bash', { command: 'echo hi', workdir: projectDir });
});

test('the edit tools: lockfiles, secret files and silenced checks are refused, plain edits pass', async () => {
  const hooks = await newHooks();
  await assert.rejects(beforeCall(hooks, 'write', { filePath: path.join(projectDir, 'package-lock.json'), content: '{}' }), /lockfiles are generated/);
  await assert.rejects(beforeCall(hooks, 'write', { filePath: path.join(projectDir, '.env'), content: 'A=1' }), /secret file/);
  await assert.rejects(beforeCall(hooks, 'edit', { filePath: path.join(projectDir, 'a.ts'), oldString: 'x', newString: `${TS_SILENCER}\nx` }), /silences a check/);
  await assert.rejects(beforeCall(hooks, 'multiedit', { filePath: path.join(projectDir, 'a.ts'), edits: [{ oldString: 'a', newString: FOCUSED_TEST }] }), /silences a check|focuses/);
  await beforeCall(hooks, 'edit', { filePath: path.join(projectDir, 'a.ts'), oldString: 'x', newString: 'y' });
  await beforeCall(hooks, 'write', { filePath: path.join(projectDir, 'notes.md'), content: 'text' });
});

test('apply_patch: every file of the patch is checked', async () => {
  const hooks = await newHooks();
  const patchText = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-const a = 1;', '+const a = 2;', '*** Update File: yarn.lock', '@@', '-x', '+y', '*** End Patch'].join('\n');
  await assert.rejects(beforeCall(hooks, 'apply_patch', { patchText }), /lockfiles are generated/);
  const silencing = ['*** Begin Patch', '*** Add File: src/b.ts', `+${LINT_SILENCER}`, '+const b = 1;', '*** End Patch'].join('\n');
  await assert.rejects(beforeCall(hooks, 'apply_patch', { patchText: silencing }), /silences a check/);
});

test('tools the guards do not know are left alone', async () => {
  const hooks = await newHooks();
  await beforeCall(hooks, 'read', { filePath: path.join(projectDir, 'readme.md') });
  await beforeCall(hooks, 'grep', { pattern: 'x' });
});

test('the plan agent gets the plan-mode refusal for ask-first commands; other agents do not', async () => {
  const hooks = await newHooks();
  await hooks['chat.message']({ sessionID: 'plan-session', agent: 'plan' });
  await assert.rejects(beforeCall(hooks, 'bash', { command: 'git push origin main' }, 'plan-session'), /plan mode is read-only: .*git push/);
  await hooks['chat.message']({ sessionID: 'build-session', agent: 'build' });
  // OpenCode's own permission rule (opencode.json "ask") is the question there, so the guard stays silent
  await beforeCall(hooks, 'bash', { command: 'git push origin main' }, 'build-session');
  assert.equal(core.modeForAgent('plan'), 'plan');
  assert.equal(core.modeForAgent('build'), 'bypassPermissions');
  assert.equal(core.modeForAgent(undefined), 'bypassPermissions');
});

test('the guards fail open when a script cannot run', async () => {
  const brokenConfig = path.join(testDir, 'no-scripts');
  fs.mkdirSync(brokenConfig, { recursive: true });
  const hooks = core.createGuards({ configDir: brokenConfig, directory: projectDir, client: null });
  await beforeCall(hooks, 'bash', { command: 'find / -name x' });
});

test('shell.env adds the values of env.json', async () => {
  const hooks = await newHooks();
  const output = { env: { KEEP: '1' } };
  await hooks['shell.env']({ cwd: projectDir }, output);
  assert.equal(output.env.KEEP, '1');
  assert.equal(output.env.CI, 'true');
  assert.equal(output.env.PAGER, 'cat');
  assert.equal(output.env.GIT_TERMINAL_PROMPT, '0');
});

test('readShellEnv ignores a missing or broken env.json and non-text values', () => {
  assert.deepEqual(core.readShellEnv(path.join(testDir, 'nowhere')), {});
  const folder = path.join(testDir, 'env-case');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'env.json'), '{ "A": "1", "B": 2, "C": null }');
  assert.deepEqual(core.readShellEnv(folder), { A: '1' });
  fs.writeFileSync(path.join(folder, 'env.json'), '{ nope');
  assert.deepEqual(core.readShellEnv(folder), {});
});

test('the first message of a primary agent adds the session-start and prompt notes to the system prompt', async () => {
  const hooks = await newHooks();
  await hooks['chat.message']({ sessionID: 'notes-session', agent: 'build' });
  const output = { system: ['base'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'notes-session' }, output);
  assert.equal(output.system[0], 'base');
  const text = output.system.join('\n');
  assert.match(text, /^now \d{4}-\d\d-\d\dT/m, 'the session-start time line');
  assert.match(text, /\$ git status -sb/);
  assert.match(text, /\$ git log --oneline -n 10/);
  assert.match(text, /session elapsed \(wall clock, incl\. idle\) \d\d:\d\d:\d\d/);
});

test('a subagent gets no session notes, and a session without a message gets none either', async () => {
  const hooks = await newHooks();
  await hooks['chat.message']({ sessionID: 'sub-session', agent: 'reviewer' });
  const output = { system: [] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'sub-session' }, output);
  await hooks['experimental.chat.system.transform']({ sessionID: 'unknown-session' }, output);
  assert.deepEqual(output.system, []);
});

test('compaction adds the wip note', async () => {
  const hooks = await newHooks();
  const output = { context: [] };
  await hooks['experimental.session.compacting']({ sessionID: 'compact-session' }, output);
  assert.equal(output.context.length, 1);
  assert.match(output.context[0], /Context was compacted: read wip\.md in the OpenCode memory folder/);
});

function userMessage(text) {
  return { info: { role: 'user' }, parts: [{ type: 'text', text }] };
}
function assistantMessage(...parts) {
  return { info: { role: 'assistant' }, parts };
}

test('buildTranscript keeps the last messages in the shape stop.js reads', () => {
  const text = core.buildTranscript([
    userMessage('fix it'),
    assistantMessage({ type: 'text', text: 'done' }, { type: 'tool', tool: 'question', state: { input: { q: 1 } } }, { type: 'reasoning', text: 'x' }),
    { info: { role: 'system' }, parts: [] },
    userMessage(''),
  ]);
  const entries = text.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(entries.map(entry => entry.type), ['user', 'assistant', 'user']);
  assert.deepEqual(entries[1].message.content, [{ type: 'text', text: 'done' }, { type: 'tool_use', name: 'question', input: { q: 1 } }]);
  assert.equal(core.buildTranscript(undefined), '\n');
});

test('session.idle: uncommitted work since the session started blocks once, with a follow-up prompt', async () => {
  const client = fakeClient([userMessage('go'), assistantMessage({ type: 'text', text: 'Changed a file.' })]);
  const hooks = await newHooks(client);
  await hooks['chat.message']({ sessionID: 'idle-session', agent: 'build' });
  fs.writeFileSync(path.join(projectDir, 'new-work.txt'), 'work\n');
  try {
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'idle-session' } } });
    assert.equal(client.prompts.length, 1);
    assert.match(client.prompts[0], /hook stop: uncommitted changes/);
    // the next idle is the stop_hook_active run: no second prompt
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'idle-session' } } });
    assert.equal(client.prompts.length, 1);
    assert.deepEqual(fs.readdirSync(path.join(tempDir, 'claude')).filter(name => name.startsWith('opencode-transcript-')), []);
  } finally {
    fs.rmSync(path.join(projectDir, 'new-work.txt'), { force: true });
  }
});

test('session.idle: a closing question waits for the answer, and a clean tree stops without a prompt', async () => {
  const asking = fakeClient([userMessage('go'), assistantMessage({ type: 'text', text: 'Changed a file.\n\nShall I commit it?' })]);
  const hooks = await newHooks(asking);
  await hooks['chat.message']({ sessionID: 'ask-session', agent: 'build' });
  fs.writeFileSync(path.join(projectDir, 'waiting.txt'), 'work\n');
  try {
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ask-session' } } });
    assert.deepEqual(asking.prompts, []);
  } finally {
    fs.rmSync(path.join(projectDir, 'waiting.txt'), { force: true });
  }
  const clean = fakeClient([userMessage('go'), assistantMessage({ type: 'text', text: 'Nothing to change.' })]);
  const cleanHooks = await newHooks(clean);
  await cleanHooks['chat.message']({ sessionID: 'clean-session', agent: 'build' });
  await cleanHooks.event({ event: { type: 'session.idle', properties: { sessionID: 'clean-session' } } });
  assert.deepEqual(clean.prompts, []);
});

test('session.idle: a wip memory file blocks the stop, a question tool call does not', async () => {
  const slug = projectDir.replace(/\//g, '\\').replace(/[^A-Za-z0-9]/g, '-');
  const memory = path.join(configDir, 'projects', slug, 'memory');
  fs.mkdirSync(memory, { recursive: true });
  fs.writeFileSync(path.join(memory, 'wip.md'), 'done: x\n');
  const working = fakeClient([userMessage('go'), assistantMessage({ type: 'text', text: 'Step done.' })]);
  const hooks = await newHooks(working);
  await hooks['chat.message']({ sessionID: 'wip-session', agent: 'build' });
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'wip-session' } } });
  assert.equal(working.prompts.length, 1);
  assert.match(working.prompts[0], /wip memory exists/);
  const asking = fakeClient([userMessage('go'), assistantMessage({ type: 'tool', tool: 'question', state: { input: {} } })]);
  const askingHooks = await newHooks(asking);
  await askingHooks['chat.message']({ sessionID: 'wip-ask-session', agent: 'build' });
  await askingHooks.event({ event: { type: 'session.idle', properties: { sessionID: 'wip-ask-session' } } });
  assert.deepEqual(asking.prompts, []);
});

test('session.idle: subagents and unknown sessions are ignored, and so are other events', async () => {
  const client = fakeClient([userMessage('go'), assistantMessage({ type: 'text', text: 'Step done.' })]);
  const hooks = await newHooks(client);
  await hooks['chat.message']({ sessionID: 'child', agent: 'implementer' });
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'child' } } });
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'never-seen' } } });
  await hooks.event({ event: { type: 'session.created', properties: {} } });
  await hooks.event({});
  assert.deepEqual(client.prompts, []);
});

test('parsePatch lists files with their added and removed lines', () => {
  const files = core.parsePatch('*** Begin Patch\n*** Add File: a.txt\n+one\n+two\n*** Update File: b.txt\n@@ x\n-old\n+new\n context\n*** Delete File: c.txt\n*** End Patch');
  assert.deepEqual(files.map(file => [file.action, file.filePath, file.added, file.removed]), [
    ['Add', 'a.txt', ['one', 'two'], []],
    ['Update', 'b.txt', ['new'], ['old']],
    ['Delete', 'c.txt', [], []],
  ]);
  assert.deepEqual(core.parsePatch(undefined), []);
});

test('editPayloads maps each OpenCode edit tool to the Claude hook payload', () => {
  assert.deepEqual(core.editPayloads('edit', { filePath: 'f', oldString: 'a', newString: 'b' }),
    [{ tool_name: 'Edit', tool_input: { file_path: 'f', old_string: 'a', new_string: 'b' } }]);
  assert.deepEqual(core.editPayloads('write', { filePath: 'f', content: 'c' }),
    [{ tool_name: 'Write', tool_input: { file_path: 'f', content: 'c' } }]);
  assert.deepEqual(core.editPayloads('multiedit', { filePath: 'f', edits: [{ oldString: 'a', newString: 'b' }, null] }),
    [{ tool_name: 'MultiEdit', tool_input: { file_path: 'f', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: null, new_string: null }] } }]);
  assert.deepEqual(core.editPayloads('read', { filePath: 'f' }), []);
  assert.deepEqual(core.editPayloads('edit', null), []);
});

test('refusalOf and contextOf read what the guard scripts answer', () => {
  assert.equal(core.refusalOf({ status: 2, stdout: '', stderr: 'hook x: no.\n' }), 'hook x: no.');
  assert.equal(core.refusalOf({ status: 2, stdout: '', stderr: '' }), 'blocked by a guard script');
  const deny = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'read-only' } });
  assert.equal(core.refusalOf({ status: 0, stdout: deny, stderr: '' }), 'read-only');
  assert.equal(core.refusalOf({ status: 0, stdout: 'plain text', stderr: '' }), null);
  assert.equal(core.refusalOf({ status: -1, stdout: '', stderr: 'could not start' }), null);
  const context = JSON.stringify({ hookSpecificOutput: { additionalContext: 'findings' } });
  assert.equal(core.contextOf({ status: 0, stdout: context, stderr: '' }), 'findings');
  assert.equal(core.contextOf({ status: 0, stdout: 'plain', stderr: '' }), '');
  assert.equal(core.contextOf({ status: 1, stdout: context, stderr: '' }), '');
});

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
// the live opencode.json: the guard reads its `ask` patterns
fs.copyFileSync(path.join(SOURCE_DIR, 'opencode.json'), path.join(configDir, 'opencode.json'));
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
  const bodies = [];
  return {
    prompts,
    bodies,
    session: {
      messages: async () => ({ data: messages }),
      promptAsync: async options => { prompts.push(options.body.parts[0].text); bodies.push(options.body); },
    },
  };
}

async function newHooks(client = fakeClient()) {
  return core.createGuards({ configDir, directory: projectDir, client });
}

// the pattern checks need the repo's own opencode.json
const bashRules = core.loadBashRules(configDir);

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

test('the plan agent gets the plan-mode refusal for ask-first commands; other agents get the default mode', async () => {
  const hooks = await newHooks();
  await hooks['chat.message']({ sessionID: 'plan-session', agent: 'plan' });
  await assert.rejects(beforeCall(hooks, 'bash', { command: 'git push origin main' }, 'plan-session'), /plan mode is read-only: .*git push/);
  await hooks['chat.message']({ sessionID: 'build-session', agent: 'build' });
  // opencode.json asks for the plain form: OpenCode's own dialog is the question, so the guard stays silent
  await beforeCall(hooks, 'bash', { command: 'git push origin main' }, 'build-session');
  assert.equal(core.modeForAgent('plan'), 'plan');
  assert.equal(core.modeForAgent('build'), 'default');
  assert.equal(core.modeForAgent(undefined), 'default');
});

// A form of an ask-first command that no `ask` pattern of opencode.json covers would run with no dialog at all: refused.
test('an ask-first command that opencode.json does not ask for is refused, one it asks for is left to OpenCode', async () => {
  const hooks = await newHooks();
  for (const command of ['git -C ../x push', 'git -c core.x=y push', 'npm --prefix x install', 'npm -g i left-pad', 'python3 -m pip install x', 'py -m pip install x', 'yarn']) {
    assert.equal(core.effectiveBashAction(command, bashRules), 'ask', `${command} has an ask pattern`);
    await beforeCall(hooks, 'bash', { command });
  }
  for (const command of ['bash -c "git push"', 'xargs rm', 'pwsh -Command "git push"', 'env X=1 rm -rf build']) {
    assert.notEqual(core.effectiveBashAction(command, bashRules), 'ask', `${command} has no ask pattern`);
    await assert.rejects(beforeCall(hooks, 'bash', { command }), /OpenCode shows no dialog for this form[\s\S]*plain top-level command/, command);
  }
});

test('commandSegments: one segment per command node, as OpenCode checks them', () => {
  const segments = core.commandSegments;
  assert.deepEqual(segments('git add -A && git commit -m x && git push'), ['git add -A', 'git commit -m x', 'git push']);
  assert.deepEqual(segments('cd sub && npm install'), ['npm install']);
  assert.deepEqual(segments('npm run build && bash -c "npm install left-pad"'), ['npm run build', 'bash -c "npm install left-pad"']);
  assert.deepEqual(segments('git -C . fetch && bash -c "git push"'), ['git -C . fetch', 'bash -c "git push"']);
  assert.deepEqual(segments('echo "a; b" && echo \'c && d\' ; echo e\\;f'), ['echo "a; b"', "echo 'c && d'", 'echo e\\;f']);
  assert.deepEqual(segments('git push 2>&1 | tail'), ['git push 2>&1', 'tail'], 'the & of a redirection is no separator');
  assert.deepEqual(segments('npm install &> log; echo x >&2'), ['npm install &> log', 'echo x >&2']);
  assert.deepEqual(segments('git -C ${D} push'), ['git -C ${D} push']);
  assert.deepEqual(segments('!yarn ; bash -c "git push"'), ['!yarn', 'bash -c "git push"'], '!yarn is a word, not negation');
  assert.deepEqual(segments('a | b || c & d\ne'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(segments('cd x; pushd z; popd; chdir q; ls'), ['ls']);
  assert.deepEqual(segments('CD x; ls'), ['CD x', 'ls'], 'bash: OpenCode compares the first word as written');
  assert.deepEqual(segments(''), []);
});

// Syntax the splitter does not model gives no segments, so a command pre-bash asks about is refused (fail closed).
const UNMODELLED_COMMANDS = [
  'echo $(git push) done', 'echo `git push` ok', 'echo "`git push`"', 'echo "$(git push)"', '(git push)',
  '{ git push; }', '{yarn; bash -c "git push"', 'yarn} ; bash -c "git push"', 'if true; then git push; fi',
  'for x in a; do npm install; done', 'case $x in a) git push;; esac', '! git push', 'time git push',
  'time npm install', 'bash <<EOF\ngit push\nEOF', "cat <<'EOF' | sh\nnpm install left-pad\nEOF",
  'git -C d status <<EOF\nx\nEOF\nbash -c "git push"', 'grep x <<< "a; b" && git push',
  'bash -c "git push" # ; yarn', '# note\ngit push', "bash -c $'a\\'; git push'", 'diff <(git push) x',
  'bash -c "git push; :"\rgit push', 'bash -c "${X:-":; git push "}"', 'eval ${X:-":}; git push "}',
];

test('commandSegments: syntax it does not model gives no segments', () => {
  for (const command of UNMODELLED_COMMANDS) assert.deepEqual(core.commandSegments(command), [], command);
  assert.deepEqual(core.commandSegments('echo a#b; git push'), ['echo a#b', 'git push'], 'a # inside a word is no comment');
  assert.deepEqual(core.commandSegments('git add -A\r\ngit push'), ['git add -A', 'git push'], 'CRLF is a line break');
  assert.deepEqual(core.commandSegments('bash -c "git push" >|rm x'), ['bash -c "git push" >|rm x'], '>| is a redirection');
  assert.deepEqual(core.commandSegments('echo "${HOME}" && git push'), ['echo "${HOME}"', 'git push']);
});

test('commandSegments: PowerShell compares the skipped first words in lower case', () => {
  const previous = process.env.OPENCODE_GUARDS_DIALECT;
  process.env.OPENCODE_GUARDS_DIALECT = 'powershell';
  try {
    assert.deepEqual(core.commandSegments('CD x; Set-Location y; push-location r; ls'), ['ls']);
    assert.deepEqual(core.commandSegments('bash -c a\\" ; git push "'), [], 'a backslash is no escape in PowerShell');
    assert.deepEqual(core.commandSegments('& git push'), [], '& is the call operator');
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_GUARDS_DIALECT;
    else process.env.OPENCODE_GUARDS_DIALECT = previous;
  }
});

test('commands OpenCode splits are judged per segment: wrong refusals are left to OpenCode, lost asks are refused', async () => {
  const hooks = await newHooks();
  for (const command of ['git add -A && git commit -m x && git push', 'cd sub && npm install']) {
    assert.equal(core.effectiveBashAction(command, bashRules), 'allow', `${command} resolves allow as a whole`);
    assert.ok(core.anySegmentAsks(command, bashRules), command);
    await beforeCall(hooks, 'bash', { command });
  }
  for (const command of ['npm run build && bash -c "npm install left-pad"', 'git -C . fetch && bash -c "git push"',
    // pre-bash (the Claude hook, unchanged) does not ask about the $'…' form, so only the splitter test covers it.
    '!yarn ; bash -c "git push"', 'git push 2>&1 | tail', ...UNMODELLED_COMMANDS.filter(command => !command.includes("$'"))]) {
    if (command === 'git push 2>&1 | tail') {
      assert.ok(core.anySegmentAsks(command, bashRules), command);
      await beforeCall(hooks, 'bash', { command });
      continue;
    }
    assert.ok(!core.anySegmentAsks(command, bashRules), command);
    // pre-bash asks about each (a push or an install): the ask-coverage check refuses it, or pre-bash itself does.
    await assert.rejects(beforeCall(hooks, 'bash', { command }), /hook pre-bash:/, command);
  }
});

// Every command the guard asks about must either hit an `ask` pattern (OpenCode's dialog) or be refused: never run silently.
test('the ask cases of pre-bash.cases.json are covered by an ask pattern or refused, never silent', async () => {
  const cases = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'tests', 'pre-bash.cases.json'), 'utf8'))
    .filter(testCase => testCase.expect === 'ask' && !testCase.cwd && !/@@[A-Z_]+@@/.test(testCase.command));
  assert.ok(cases.length >= 30, `${cases.length} ask cases`);
  const hooks = await newHooks();
  let covered = 0;
  try {
    for (const testCase of cases) {
      if (testCase.tool === 'PowerShell') process.env.OPENCODE_GUARDS_DIALECT = 'powershell';
      else delete process.env.OPENCODE_GUARDS_DIALECT;
      const asks = core.anySegmentAsks(testCase.command, bashRules);
      let refusal = null;
      try {
        await beforeCall(hooks, 'bash', { command: testCase.command });
      } catch (error) {
        refusal = error.message;
      }
      if (asks) {
        covered += 1;
        assert.equal(refusal, null, `${testCase.command} has an ask pattern, so OpenCode asks`);
      } else {
        assert.match(refusal || '', /OpenCode shows no dialog for this form/, `${testCase.command} runs with no dialog`);
      }
    }
  } finally {
    delete process.env.OPENCODE_GUARDS_DIALECT;
  }
  assert.ok(covered >= 15, `only ${covered} ask cases hit a pattern`);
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

test('the first message of a primary agent adds the session-start text to the system prompt', async () => {
  const hooks = await newHooks();
  await hooks['chat.message']({ sessionID: 'notes-session', agent: 'build' });
  const output = { system: ['base'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'notes-session' }, output);
  assert.equal(output.system[0], 'base');
  const text = output.system.join('\n');
  assert.match(text, /^now \d{4}-\d\d-\d\dT/m, 'the session-start time line');
  assert.match(text, /\$ git status -sb/);
  assert.match(text, /\$ git log --oneline -n 10/);
  assert.doesNotMatch(text, /session elapsed/, 'the per-prompt note is not in the system prompt');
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

function userMessage(text, extra = {}) {
  return { info: { role: 'user', ...extra }, parts: [{ type: 'text', text }] };
}
function assistantMessage(...parts) {
  return { info: { role: 'assistant', time: { created: 1, completed: 2 } }, parts };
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

test('a prompt note rides on its user message as a synthetic text part, once, and the system prompt stays the same', async () => {
  const hooks = await newHooks();
  await hooks['chat.message']({ sessionID: 'note-session', agent: 'build', messageID: 'msg_a' }, { message: { id: 'msg_a' }, parts: [] });
  const first = { system: [] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'note-session' }, first);
  await hooks['chat.message']({ sessionID: 'note-session', agent: 'build', messageID: 'msg_b' }, { message: { id: 'msg_b' }, parts: [] });
  const second = { system: [] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'note-session' }, second);
  assert.deepEqual(second.system, first.system, 'no per-prompt text in the system prompt');
  assert.ok(!/session elapsed/.test(second.system.join('\n')));
  const messages = [
    { info: { id: 'msg_a', sessionID: 'note-session', role: 'user' }, parts: [{ type: 'text', text: 'one' }] },
    { info: { id: 'msg_x', sessionID: 'note-session', role: 'assistant' }, parts: [] },
    { info: { id: 'msg_b', sessionID: 'note-session', role: 'user' }, parts: [{ type: 'text', text: 'two' }] },
    { info: { id: 'msg_c', sessionID: 'other', role: 'user' }, parts: [] },
  ];
  await hooks['experimental.chat.messages.transform']({}, { messages });
  await hooks['experimental.chat.messages.transform']({}, { messages });
  for (const index of [0, 2]) {
    const added = messages[index].parts.filter(part => part.synthetic);
    assert.equal(added.length, 1, 'added once, however often the transform runs');
    assert.match(added[0].text, /session elapsed \(wall clock, incl\. idle\)/);
    assert.deepEqual([added[0].type, added[0].sessionID, added[0].messageID], ['text', 'note-session', messages[index].info.id]);
  }
  assert.equal(messages[1].parts.length, 0);
  assert.equal(messages[3].parts.length, 0);
});

test('session.idle: the follow-up prompt keeps the agent and model of the newest user message', async () => {
  const model = { providerID: 'p', modelID: 'm' };
  const client = fakeClient([userMessage('go', { agent: 'plan', model }), assistantMessage({ type: 'text', text: 'Changed a file.' })]);
  const hooks = await newHooks(client);
  await hooks['chat.message']({ sessionID: 'agent-session', agent: 'plan' });
  fs.writeFileSync(path.join(projectDir, 'agent-work.txt'), 'work\n');
  try {
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'agent-session' } } });
  } finally {
    fs.rmSync(path.join(projectDir, 'agent-work.txt'), { force: true });
  }
  assert.equal(client.bodies.length, 1);
  assert.equal(client.bodies[0].agent, 'plan');
  assert.deepEqual(client.bodies[0].model, model);
});

test('session.idle: a turn the user ended with Esc, or one that never completed, is left alone', async () => {
  for (const [label, info] of [['aborted', { role: 'assistant', error: { name: 'MessageAbortedError' }, time: { created: 1, completed: 2 } }],
    ['unfinished', { role: 'assistant', time: { created: 1 } }]]) {
    const client = fakeClient([userMessage('go'), { info, parts: [{ type: 'text', text: 'Changed a file.' }] }]);
    const hooks = await newHooks(client);
    await hooks['chat.message']({ sessionID: `abort-${label}`, agent: 'build' });
    fs.writeFileSync(path.join(projectDir, 'abort-work.txt'), 'work\n');
    try {
      await hooks.event({ event: { type: 'session.idle', properties: { sessionID: `abort-${label}` } } });
    } finally {
      fs.rmSync(path.join(projectDir, 'abort-work.txt'), { force: true });
    }
    assert.deepEqual(client.prompts, [], label);
  }
});

test('a missing node turns the guards off visibly: one note in the system prompt, nothing blocked', async () => {
  const missing = await core.runGuardScript(configDir, 'pre-bash.js', [], {}, { cwd: projectDir, nodeCommand: 'node-that-does-not-exist' });
  assert.equal(missing.spawnError, 'ENOENT');
  assert.equal(missing.status, -1);
  // the same failure inside the plugin: nothing is blocked, and the system prompt says so
  const hooks = core.createGuards({ configDir, directory: projectDir, client: null, nodeCommand: 'node-that-does-not-exist' });
  await hooks['chat.message']({ sessionID: 'no-node', agent: 'build' });
  const output = { system: [] };
  await hooks['experimental.chat.system.transform']({ sessionID: 'no-node' }, output);
  assert.match(output.system.join('\n'), /guards inactive: node was not found on PATH/);
  await beforeCall(hooks, 'bash', { command: 'find / -name x' });
});

test('runGuardScript does not block the event loop and kills a child that outlasts its timeout', async () => {
  const slowDir = path.join(testDir, 'slow-config');
  fs.mkdirSync(path.join(slowDir, 'hooks', 'cc'), { recursive: true });
  fs.writeFileSync(path.join(slowDir, 'hooks', 'cc', 'slow.js'), 'setTimeout(() => {}, 30000);\n');
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 20);
  const started = Date.now();
  const result = await core.runGuardScript(slowDir, 'slow.js', [], {}, { timeoutMs: 600 });
  clearInterval(timer);
  assert.equal(result.status, -1);
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 5000, 'the child was killed at its timeout');
  assert.ok(ticks >= 10, `the event loop kept running while the script ran (${ticks} ticks)`);
});

test('relative paths resolve against the project folder, and a patch move target is checked too', async () => {
  const [payload] = core.editPayloads('edit', { filePath: 'src/a.ts', oldString: 'a', newString: 'b' }, projectDir);
  assert.equal(payload.tool_input.file_path, path.resolve(projectDir, 'src', 'a.ts'));
  const patchText = '*** Begin Patch\n*** Update File: src/old.ts\n*** Move to: yarn.lock\n@@\n-a\n+b\n*** End Patch';
  assert.equal(core.parsePatch(patchText)[0].moveTo, 'yarn.lock');
  const payloads = core.editPayloads('apply_patch', { patchText }, projectDir);
  assert.deepEqual(payloads.map(entry => path.basename(entry.tool_input.file_path)), ['old.ts', 'yarn.lock']);
  const hooks = await newHooks();
  await assert.rejects(beforeCall(hooks, 'apply_patch', { patchText }), /lockfiles are generated/);
  await assert.rejects(beforeCall(hooks, 'edit', { filePath: 'package-lock.json', oldString: 'a', newString: 'b' }), /lockfiles are generated/);
});

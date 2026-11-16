// Checks claude/hooks/cc/lib.js: run() keeps child processes inside the hook's own timeout from settings.json and
// passes arguments to .cmd tools unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(REPO_DIR, 'claude', 'hooks', 'cc', 'lib.js');
const lib = createRequire(import.meta.url)(LIB);
const SECOND_MS = 1000;
const RUN_TIMEOUT_MS = 30000;

// [script and mode flags, timeout in ms] of every hook command in settings.json
function settingsHookTimeouts() {
  const settings = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'claude', 'settings.json'), 'utf8'));
  const timeouts = [];
  for (const groups of Object.values(settings.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        const match = /hooks\/cc\/([\w-]+\.js)"?((?:\s+--[\w-]+)*)/.exec(hook.command);
        assert.ok(match, `a hook command this test can read: ${hook.command}`);
        const modes = match[2].trim().split(/\s+/).filter(Boolean);
        timeouts.push([[match[1], ...modes].join(' '), hook.timeout * SECOND_MS]);
      }
    }
  }
  return timeouts;
}

test('every hook in settings.json has a time budget in lib.js equal to its timeout', () => {
  assert.ok(lib.HOOK_TIME_BUDGETS_MS, 'lib.js names the time budget of each hook');
  for (const [key, timeoutMs] of settingsHookTimeouts()) {
    assert.equal(lib.HOOK_TIME_BUDGETS_MS[key], timeoutMs, key);
  }
});

test('run() hands a .cmd tool its arguments unchanged, % and spaces included', { skip: process.platform !== 'win32' && 'cmd only' }, () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-lib-test-'));
  try {
    const tool = path.join(folder, 'echo-args.cmd');
    fs.writeFileSync(tool, `@"${process.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n`);
    // PATH is always set, so an unescaped %PATH% would be replaced by its value
    const args = ['plain', 'a%PATH%b', '100%', 'with space', '%%', 'x&y'];
    const result = lib.run(tool, args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), args);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('run() ends a child that would outlast the hook\'s time budget', () => {
  // a 4 s budget leaves about 2 s after the margin; the child alone would take 20 s
  const script = [
    `const lib = require(${JSON.stringify(LIB)});`,
    'lib.startTimeBudget(4000);',
    'const started = Date.now();',
    "const result = lib.run(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);",
    'console.log(JSON.stringify({ ms: Date.now() - started, status: result.status }));',
  ].join('\n');
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  const outcome = JSON.parse(result.stdout);
  assert.ok(outcome.ms < 5 * SECOND_MS, `run took ${outcome.ms} ms`);
  assert.notEqual(outcome.status, 0);
});

// fs.renameSync failing as Windows does while antivirus holds the target, `failures` times, then the real rename
function withBusyRename(failures, action) {
  const realRename = fs.renameSync;
  let calls = 0;
  fs.renameSync = (...args) => {
    calls += 1;
    if (calls <= failures) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    return realRename(...args);
  };
  try {
    return action();
  } finally {
    fs.renameSync = realRename;
  }
}

test('writeFileAtomic retries a rename the target briefly refuses and leaves no temp file either way', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-atomic-'));
  try {
    const file = path.join(folder, 'queue.json');
    withBusyRename(2, () => lib.writeFileAtomic(file, 'saved'));
    assert.equal(fs.readFileSync(file, 'utf8'), 'saved');
    assert.throws(() => withBusyRename(99, () => lib.writeFileAtomic(file, 'lost')), /busy/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'saved');
    assert.deepEqual(fs.readdirSync(folder), ['queue.json']);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

const HOOKS_DIR = path.dirname(LIB);
const loadModule = createRequire(import.meta.url);

// A copy of the hooks folder in <tmp>/claude/test-<random>, handed to `check` and removed afterwards.
function withHooksCopy(check) {
  const folder = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.cpSync(HOOKS_DIR, folder, { recursive: true });
  try {
    return check(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  }
}

// How each hook reports a missing client.json (boot.js): its exit code and the stream that carries the note. The
// guards refuse the call; the others must not break the session.
const CLIENT_FAILURE_REPORTS = {
  'pre-bash.js': { status: 2, stream: 'stderr' },
  'pre-edit-write.js': { status: 2, stream: 'stderr' },
  'pre-read.js': { status: 2, stream: 'stderr' },
  'post-edit-write.js': { status: 2, stream: 'stderr' },
  'session-start.js': { status: 0, stream: 'stdout' },
  'user-prompt-submit.js': { status: 0, stream: 'stdout' },
  'stop.js': { status: 0, stream: 'stderr' },
  'sweep.js': { status: 0, stream: 'stderr' },
  'permission-request.js': { status: 0, stream: 'stderr' },
};

test('without client.json every hook says so: the guards refuse the call, the others let the session go on', () => {
  withHooksCopy(folder => {
    fs.rmSync(path.join(folder, 'client.json'));
    const hooks = fs.readdirSync(folder).filter(name => fs.readFileSync(path.join(folder, name), 'utf8').includes("require('./boot').loadLib("));
    assert.ok(hooks.includes('pre-bash.js') && hooks.includes('pre-edit-write.js'), hooks.join(', '));
    for (const hook of hooks) {
      const expected = CLIENT_FAILURE_REPORTS[hook];
      assert.ok(expected, `${hook} has an expected failure report`);
      const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'echo x' }, cwd: folder, session_id: 'test' });
      const result = spawnSync(process.execPath, [path.join(folder, hook)], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      const details = `${hook}: exit ${result.status}, stdout ${result.stdout}, stderr ${result.stderr}`;
      assert.equal(result.status, expected.status, details);
      assert.match(result[expected.stream], /^hook [\w-]+: client\.json missing or invalid \(.*ENOENT.*\)\. Use: reinstall this client\.\n$/, details);
    }
  });
});

// A guard whose foreign-root module is missing refuses the call: lib.js loads it, inside boot.js's guarded load, so the
// hook never fails with exit 1 (which lets the call run).
const GUARD_PAYLOADS = {
  'pre-bash.js': { tool_name: 'Bash', tool_input: { command: 'git push --force' } },
  'pre-edit-write.js': { tool_name: 'Write', tool_input: { file_path: 'notes.md', content: 'x' } },
  'pre-read.js': { tool_name: 'Read', tool_input: { file_path: 'notes.md' } },
};

test('without foreign.js every guard refuses the call', () => {
  withHooksCopy(folder => {
    fs.rmSync(path.join(folder, 'foreign.js'));
    for (const [hook, payload] of Object.entries(GUARD_PAYLOADS)) {
      if (!fs.existsSync(path.join(folder, hook))) continue;
      const input = JSON.stringify({ ...payload, cwd: folder, permission_mode: 'default', session_id: 'test' });
      const result = spawnSync(process.execPath, [path.join(folder, hook)], { input, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      const details = `${hook}: exit ${result.status}, stdout ${result.stdout}, stderr ${result.stderr}`;
      assert.equal(result.status, 2, details);
      assert.match(result.stderr, /hooks folder incomplete or unusable \(Cannot find module '\.\/foreign'[\s\S]*\)/, details);
    }
  });
});

// Each variant breaks one field of the client's own client.json; client.js must refuse it and name that field.
const CLIENT_FIELD_BREAKS = [
  ...['id', 'configDirEnv', 'configDirDefault', 'tempName', 'instructionFile', 'localInstructionFile', 'questionTools',
    'attributionPatterns', 'gitBashEnv', 'hookBudgetsMs', 'shellDialect', 'toolNames', 'devServerHint', 'compactNote',
    'foreignRoots', 'ownedPaths'].map(name => [name, client => { delete client[name]; }]),
  ['questionTools[0]', client => { delete client.questionTools[0].name; }],
  ['questionTools[1]', client => { client.questionTools[1] = { name: 'question', inputField: 1 }; }],
  ['attributionPatterns[0]', client => { client.attributionPatterns[0] = 1; }],
  ['attributionPatterns[1]', client => { client.attributionPatterns[1] = '(unclosed'; }],
  ['gitBashEnv[0]', client => { client.gitBashEnv[0] = null; }],
  ['foreignRoots[0]', client => { client.foreignRoots[0] = 'relative/folder'; }],
  ['foreignRoots[1]', client => { client.foreignRoots[1] = '~/'; }],
  ['foreignRoots', client => { client.foreignRoots = []; }],
  ['ownedPaths[0]', client => { client.ownedPaths = ['relative/folder']; }],
  ['configDirDefault[0]', client => { client.configDirDefault[0] = ''; }],
  ['configDirDefault', client => { client.configDirDefault = []; }],
  ['configDirDefault', client => { client.configDirDefault = ['$UNSET_VARIABLE/x']; }],
  ['toolNames.edit', client => { delete client.toolNames.edit; }],
  ['toolNames.read', client => { delete client.toolNames.read; }],
  ['devServerHint.rule', client => { delete client.devServerHint.rule; }],
  ['devServerHint.use', client => { delete client.devServerHint.use; }],
  ['hookBudgetsMs.pre-bash.js', client => { client.hookBudgetsMs['pre-bash.js'] = '10000'; }],
];

test('client.js refuses a client.json with any one field missing or of the wrong type, and names it', () => {
  withHooksCopy(folder => {
    const clientFile = path.join(folder, 'client.json');
    const clientModule = path.join(folder, 'client.js');
    const original = fs.readFileSync(clientFile, 'utf8');
    assert.equal(loadModule(clientModule).id, JSON.parse(original).id, 'the unchanged file loads');
    for (const [field, breakField] of CLIENT_FIELD_BREAKS) {
      const client = JSON.parse(original);
      breakField(client);
      fs.writeFileSync(clientFile, JSON.stringify(client));
      delete loadModule.cache[clientModule];
      assert.throws(() => loadModule(clientModule), error => error.message.includes(`missing or invalid `)
        && error.message.split('missing or invalid ')[1].split(', ').includes(field), field);
    }
  });
});

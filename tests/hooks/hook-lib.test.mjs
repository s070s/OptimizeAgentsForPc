// Checks hooks/cc/lib.js: run() keeps child processes inside the hook's own time budget and passes arguments to .cmd
// tools unchanged; writeFileAtomic and the lib split. It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
// The budgets against each client's own hook timeouts: tests/claude/config.test.mjs, tests/opencode/config.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient, hookEnvironment, makeScratchTemp } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  // The hooks started below run with this TEMP, so they never create or log into the real %TEMP%\<client>.
  const HOOK_TEMP = makeScratchTemp('hook-lib-temp');
  const LIB = path.join(target.treeDir, 'hooks', 'cc', 'lib.js');
  const lib = createRequire(import.meta.url)(LIB);
  const SECOND_MS = 1000;
  const RUN_TIMEOUT_MS = 30000;

  test('run() hands a .cmd tool its arguments unchanged, % and spaces included', { skip: process.platform !== 'win32' && 'cmd only' }, () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'hook-lib-test-'));
    try {
      const tool = path.join(folder, 'echo-args.cmd');
      fs.writeFileSync(tool, `@"${process.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n`);
      // PATH is always set, so an unescaped %PATH% would be replaced by its value
      const args = ['plain', 'a%PATH%b', '100%', 'with space', '%%', 'x&y', 'tr ail\\', 'next arg'];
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

  // Runs `body` (lines of code that see `lib` and `paths`) in a node child with the scratch TEMP; { status, stdout, stderr }.
  function runLibScript(body) {
    const script = [
      `const lib = require(${JSON.stringify(LIB)});`,
      `const paths = require(${JSON.stringify(path.join(path.dirname(LIB), 'paths.js'))});`,
      body,
    ].join('\n');
    return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
  }

  test('main() fails open on an error, and refuses (exit 2) with failClosed', () => {
    const open = runLibScript("lib.main('probe', () => { throw new Error('boom'); });");
    assert.equal(open.status, 0, open.stderr);
    const closed = runLibScript("lib.main('probe', () => { throw new Error('boom'); }, { failClosed: true });");
    assert.equal(closed.status, 2, closed.stderr);
    assert.match(closed.stderr, /^hook probe: the guard hit an internal error, so it refuses this to stay safe\. Use: rephrase or split the command\.\n$/);
  });

  test('run() keeps output far over the default 1 MB buffer', () => {
    const result = runLibScript([
      "const result = lib.run(process.execPath, ['-e', \"process.stdout.write('x'.repeat(5000000))\"]);",
      'console.log(JSON.stringify({ status: result.status, length: result.stdout.length }));',
    ].join('\n'));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { status: 0, length: 5000000 });
  });

  test('run() reports a timeout as status -1 with errorCode ETIMEDOUT, and a program that does not exist as ENOENT', () => {
    const slow = lib.run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeout: 300 });
    assert.equal(slow.status, -1);
    assert.equal(slow.errorCode, 'ETIMEDOUT');
    const missing = lib.run('no-such-program-for-the-test', []);
    assert.equal(missing.status, -1);
    assert.equal(missing.errorCode, 'ENOENT');
    assert.equal(lib.run(process.execPath, ['-e', '0']).errorCode, undefined);
  });

  test('describeRunFailure() names the cause of a failed run() result', () => {
    assert.equal(lib.describeRunFailure({ status: -1, errorCode: 'ETIMEDOUT' }), 'timeout');
    assert.equal(lib.describeRunFailure({ status: -1, errorCode: 'ENOENT' }), 'error ENOENT');
    assert.equal(lib.describeRunFailure({ status: -1 }), 'timeout or no time left');
    assert.equal(lib.describeRunFailure({ status: 3 }), 'exit 3');
    assert.equal(lib.describeRunFailure({ status: 0 }), 'empty output');
  });

  test('log() renames a hooks.log over 5 MB to hooks.log.1 before appending', () => {
    const result = runLibScript([
      "const fs = require('fs');",
      "fs.writeFileSync(paths.LOG_FILE + '.1', 'older');",
      "fs.writeFileSync(paths.LOG_FILE, 'x'.repeat(5 * 1024 * 1024 + 1));",
      "lib.log('probe', 'fresh');",
      'console.log(JSON.stringify({ rotated: fs.statSync(paths.LOG_FILE + ".1").size, current: fs.readFileSync(paths.LOG_FILE, "utf8") }));',
    ].join('\n'));
    assert.equal(result.status, 0, result.stderr);
    const outcome = JSON.parse(result.stdout);
    assert.equal(outcome.rotated, 5 * 1024 * 1024 + 1);
    assert.match(outcome.current, /^\S+ probe: fresh\n$/);
  });

  test('run() passes a .cmd tool\'s exit code, stdout and stderr through', { skip: process.platform !== 'win32' && 'cmd only' }, () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'hook-lib-exit-'));
    try {
      const tool = path.join(folder, 'exit3.cmd');
      fs.writeFileSync(tool, '@echo out& echo err 1>&2& exit /b 3\r\n');
      const result = lib.run(tool, []);
      assert.equal(result.status, 3);
      assert.equal(result.stdout.trim(), 'out');
      assert.equal(result.stderr.trim(), 'err');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  // Windows ends only cmd.exe at a timeout, so run() ends the tree with taskkill /T while cmd.exe still lives. A process
  // that started before run() is not part of the tree and must stay. With slowStartMs, a NODE_OPTIONS preload keeps the
  // supervisor (the only node whose first argument is a number) busy that long before it starts its timer; the .cmd clears
  // NODE_OPTIONS so its own node child starts at once. With pastDeadlineMs, the preload also makes the supervisor's first
  // child.on call (made right after it spawned the shell) busy-wait until that long after the supervisor's deadline (an
  // absolute time, so the result does not depend on how slow start-up was), so it reaches its timer and taskkill only after
  // run()'s own timeout, but within the backstop.
  // run()'s timeout for the tool: long enough for two node start-ups (supervisor, then the tool's child) and the 800 ms
  // slow start on a loaded PC before taskkill runs at the supervisor's deadline (this timeout less 500 ms)
  const TREE_TIMEOUT_MS = 4000;
  async function checkTreeEndedAtTimeout(slowStartMs, pastDeadlineMs = 0) {
    const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
    const isAlive = pid => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'hook-lib-tree-'));
    const startedPids = [];
    try {
      const earlier = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
      startedPids.push(earlier.pid);
      await pause(500);
      const pidFile = path.join(folder, 'grandchild.pid');
      const sleeper = path.join(folder, 'sleeper.js');
      fs.writeFileSync(sleeper, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);\n`);
      const delay = path.join(folder, 'delay.js');
      fs.writeFileSync(delay, [
        "if (/^[0-9]+$/.test(process.argv[1] || '')) {",
        '  const wait = milliseconds => { const end = Date.now() + milliseconds; while (Date.now() < end); };',
        '  wait(Number(process.env.SLOW_START_MS));',
        "  const childProcess = require('child_process');",
        '  const realSpawn = childProcess.spawn;',
        '  childProcess.spawn = function (...spawnArguments) {',
        '    const child = realSpawn.apply(this, spawnArguments);',
        '    const realOn = child.on;',
        '    let waited = false;',
        '    child.on = function (...onArguments) {',
        '      if (!waited && Number(process.env.SLOW_PAST_DEADLINE_MS) > 0) { waited = true; wait(Number(process.argv[1]) + Number(process.env.SLOW_PAST_DEADLINE_MS) - Date.now()); }',
        '      return realOn.apply(this, onArguments);',
        '    };',
        '    return child;',
        '  };',
        '}',
      ].join('\n'));
      const tool = path.join(folder, 'sleep.cmd');
      fs.writeFileSync(tool, `@set NODE_OPTIONS=\r\n@"${process.execPath}" "${sleeper}"\r\n`);
      const env = { ...process.env, SLOW_START_MS: String(slowStartMs), SLOW_PAST_DEADLINE_MS: String(pastDeadlineMs), NODE_OPTIONS: `--require "${delay.split(path.sep).join('/')}"` };
      const result = runLibScript(`console.log(JSON.stringify(lib.run(${JSON.stringify(tool)}, [], { timeout: ${TREE_TIMEOUT_MS}, env: ${JSON.stringify(env)} })));`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).status, -1);
      assert.ok(fs.existsSync(pidFile), 'the tool never started its child before the timeout');
      const grandchildPid = Number(fs.readFileSync(pidFile, 'utf8'));
      startedPids.push(grandchildPid);
      for (let attempt = 0; attempt < 20 && isAlive(grandchildPid); attempt++) await pause(250);
      assert.equal(isAlive(grandchildPid), false, `the tool's child ${grandchildPid} survived the timeout`);
      assert.equal(isAlive(earlier.pid), true, `the process ${earlier.pid} started before run() was ended`);
    } finally {
      for (const pid of startedPids) {
        if (isAlive(pid)) process.kill(pid);
      }
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    }
  }

  test('run() ends the whole process tree of a .cmd tool at its timeout and spares a process started before it', { skip: process.platform !== 'win32' && 'cmd only' }, async () => {
    await checkTreeEndedAtTimeout(0);
  });

  test('run() still ends the tree when the supervisor itself starts 800 ms late', { skip: process.platform !== 'win32' && 'cmd only' }, async () => {
    await checkTreeEndedAtTimeout(800);
  });

  test('run() still ends the tree when the supervisor reaches its timer only after the whole timeout, 50 ms late', { skip: process.platform !== 'win32' && 'cmd only' }, async () => {
    await checkTreeEndedAtTimeout(0, 550);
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

  test('touchSessionFiles also refreshes an existing session-<id>.attributed file', () => {
    const sessionFolder = path.join(HOOK_TEMP, target.tempName);
    fs.mkdirSync(sessionFolder, { recursive: true });
    const attributed = path.join(sessionFolder, 'session-touch1.attributed');
    fs.writeFileSync(attributed, '1');
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(attributed, old, old);
    const script = `require(${JSON.stringify(LIB)}).touchSessionFiles('touch1')`;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Date.now() - fs.statSync(attributed).mtimeMs < 60 * 1000, 'touched');
  });

  test('writeFileAtomic retries a rename the target briefly refuses and leaves no temp file either way', () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'atomic-'));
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
    const folder = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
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
        const result = spawnSync(process.execPath, [path.join(folder, hook)], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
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
        const result = spawnSync(process.execPath, [path.join(folder, hook)], { input, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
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
      'foreignRoots', 'ownedPaths', 'backgroundTasks'].map(name => [name, client => { delete client[name]; }]),
    ['backgroundTasks.launched', client => { delete client.backgroundTasks.launched; }],
    // a pattern without a capture group yields no task id
    ['backgroundTasks.finished[0]', client => { client.backgroundTasks.finished = ['task done']; }],
    ['backgroundTasks.launched[0]', client => { client.backgroundTasks.launched = ['(unclosed']; }],
    // set, not changed in place: a client may have no question tool (Codex)
    ['questionTools[0]', client => { client.questionTools[0] = { ...client.questionTools[0], name: undefined }; }],
    ['questionTools[1]', client => { client.questionTools[1] = { name: 'question', inputField: 1 }; }],
    ['attributionPatterns[0]', client => { client.attributionPatterns[0] = 1; }],
    ['attributionPatterns[1]', client => { client.attributionPatterns[1] = '(unclosed'; }],
    ['attributionPatterns[0]', client => { client.attributionPatterns[0] = ''; }],
    // a pattern that matches the empty string flags every commit as well
    ['attributionPatterns[1]', client => { client.attributionPatterns[1] = 'x*'; }],
    ['gitBashEnv[0]', client => { client.gitBashEnv[0] = null; }],
    ['foreignRoots[0]', client => { client.foreignRoots[0] = 'relative/folder'; }],
    ['foreignRoots[1]', client => { client.foreignRoots[1] = '~/'; }],
    ['foreignRoots', client => { client.foreignRoots = []; }],
    // an empty list would let every attributed commit through
    ['attributionPatterns', client => { client.attributionPatterns = []; }],
    ['ownedPaths[0]', client => { client.ownedPaths = ['relative/folder']; }],
    ['configDirDefault[0]', client => { client.configDirDefault[0] = ''; }],
    ['configDirDefault', client => { client.configDirDefault = []; }],
    ['configDirDefault', client => { client.configDirDefault = ['$UNSET_VARIABLE/x']; }],
    ['toolNames.edit', client => { delete client.toolNames.edit; }],
    ['toolNames.read', client => { delete client.toolNames.read; }],
    ['devServerHint.rule', client => { delete client.devServerHint.rule; }],
    ['devServerHint.use', client => { delete client.devServerHint.use; }],
    ['hookBudgetsMs.pre-bash.js', client => { client.hookBudgetsMs['pre-bash.js'] = '10000'; }],
    // guardFiles is optional; when present, config-dir-relative forward-slash names
    ['guardFiles', client => { client.guardFiles = 'settings.json'; }],
    ['guardFiles[0]', client => { client.guardFiles = ['../settings.json']; }],
    ['guardFiles[0]', client => { client.guardFiles = ['C:/x/settings.json']; }],
    ['guardFiles[1]', client => { client.guardFiles = ['settings.json', 'rules\\x.rules']; }],
    ['guardFiles[0]', client => { client.guardFiles = ['']; }],
    // guardSwitches is optional; when present, plain settings key names
    ['guardSwitches', client => { client.guardSwitches = 'disableAllHooks'; }],
    ['guardSwitches[0]', client => { client.guardSwitches = ['disable.all']; }],
    ['guardSwitches[1]', client => { client.guardSwitches = ['disableAllHooks', '']; }],
    // readOnlyModes is optional; when present, plain permission mode names
    ['readOnlyModes', client => { client.readOnlyModes = 'plan'; }],
    ['readOnlyModes[0]', client => { client.readOnlyModes = ['plan mode']; }],
    ['readOnlyModes[1]', client => { client.readOnlyModes = ['plan', '']; }],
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
});

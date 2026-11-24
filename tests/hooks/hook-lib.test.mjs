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

  // Runs `body` (lines of code that see `lib` and `paths`) in a node child with the scratch TEMP and the environment
  // `changes` (see hookEnvironment); { status, stdout, stderr }.
  function runLibScript(body, changes = {}) {
    const script = [
      `const lib = require(${JSON.stringify(LIB)});`,
      `const paths = require(${JSON.stringify(path.join(path.dirname(LIB), 'paths.js'))});`,
      body,
    ].join('\n');
    return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP, changes) });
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

  // Windows ends only cmd.exe at a timeout, so run() ends the tree with taskkill /T while cmd.exe still lives; it runs the
  // shell from a worker thread, which hands over the shell's PID. A process that started before run() is not part of the
  // tree and must stay. A NODE_OPTIONS preload in the script process acts only in that worker thread (the .cmd clears
  // NODE_OPTIONS so the tool's own node child starts at once), with the delays in `delays`:
  // - slowStartMs: the worker starts that much later;
  // - startAfterDeadlineMs: the worker starts only that long after run()'s timeout;
  // - pidAfterDeadlineMs: the worker's spawn call returns (and the PID reaches run()) only that long after run()'s timeout.
  // The last two are absolute times: the script sets RUN_DEADLINE_AT (the deadline run() computes a moment later, which the
  // worker's copy of process.env carries), so the result does not depend on how slow start-up was.
  // SPAWN_MARKER is written when the worker spawns the shell.
  function writeTreeFixture(folder) {
    const pidFile = path.join(folder, 'grandchild.pid');
    const sleeper = path.join(folder, 'sleeper.js');
    fs.writeFileSync(sleeper, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); if (process.env.TREE_PROBE) process.exit(0); setTimeout(() => {}, 60000);\n`);
    const delay = path.join(folder, 'delay.js');
    fs.writeFileSync(delay, [
      "if (!require('worker_threads').isMainThread) {",
      '  const wait = milliseconds => { const end = Date.now() + milliseconds; while (Date.now() < end); };',
      '  const afterDeadline = milliseconds => Number(process.env.RUN_DEADLINE_AT) + milliseconds - Date.now();',
      '  wait(Number(process.env.SLOW_START_MS));',
      '  if (Number(process.env.START_AFTER_DEADLINE_MS) > 0) wait(afterDeadline(Number(process.env.START_AFTER_DEADLINE_MS)));',
      "  const childProcess = require('child_process');",
      '  const realSpawn = childProcess.spawn;',
      '  childProcess.spawn = function (...spawnArguments) {',
      "    require('fs').writeFileSync(process.env.SPAWN_MARKER, '');",
      '    const child = realSpawn.apply(this, spawnArguments);',
      '    if (Number(process.env.PID_AFTER_DEADLINE_MS) > 0) wait(afterDeadline(Number(process.env.PID_AFTER_DEADLINE_MS)));',
      '    return child;',
      '  };',
      '}',
    ].join('\n'));
    const tool = path.join(folder, 'sleep.cmd');
    fs.writeFileSync(tool, `@set NODE_OPTIONS=\r\n@"${process.execPath}" "${sleeper}"\r\n`);
    return { pidFile, tool, spawnMarker: path.join(folder, 'spawned'), preload: `--require "${delay.split(path.sep).join('/')}"` };
  }

  // Runs lib.run(tool) with the timeout in a script process whose worker thread gets `delays` (see writeTreeFixture);
  // shellEnv: the tool's environment changes. The run() result.
  function runFixtureTool(fixture, timeoutMs, delays = {}, shellEnv = {}) {
    const env = { ...process.env, ...shellEnv };
    const result = runLibScript([
      `process.env.RUN_DEADLINE_AT = String(Date.now() + ${timeoutMs});`,
      `console.log(JSON.stringify(lib.run(${JSON.stringify(fixture.tool)}, [], { timeout: ${timeoutMs}, env: ${JSON.stringify(env)} })));`,
    ].join('\n'), {
      NODE_OPTIONS: fixture.preload,
      SPAWN_MARKER: fixture.spawnMarker,
      SLOW_START_MS: String(delays.slowStartMs || 0),
      START_AFTER_DEADLINE_MS: String(delays.startAfterDeadlineMs || 0),
      PID_AFTER_DEADLINE_MS: String(delays.pidAfterDeadlineMs || 0),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  // Lower bound of run()'s timeout for the tool (checkTreeEndedAtTimeout raises it to what the PC's measured start-up
  // needs): long enough for the worker thread, cmd.exe and the tool's node child to start on a loaded PC.
  const TREE_TIMEOUT_MS = 4000;
  async function checkTreeEndedAtTimeout(delays = {}) {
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
      const fixture = writeTreeFixture(folder);
      const { pidFile } = fixture;
      // Handshake instead of a fixed timeout: first run the same chain (script process, worker thread, cmd.exe, the
      // tool's node) with a tool that writes its marker and exits at once, and measure how long this PC takes to get
      // there. The timeout then leaves three times that (plus the deliberate slow start) before taskkill runs, so a loaded
      // or slow PC gets the time it needs and the tool has always started when the timeout hits.
      const probeStart = Date.now();
      const probe = runFixtureTool(fixture, 120000, {}, { TREE_PROBE: '1' });
      const startChainMs = Date.now() - probeStart;
      assert.equal(probe.status, 0, probe.stderr);
      assert.ok(fs.existsSync(pidFile), 'the probe run never started the tool\'s child');
      fs.rmSync(pidFile);
      const timeoutMs = Math.max(TREE_TIMEOUT_MS, 3 * startChainMs + (delays.slowStartMs || 0) + 1000);
      const runStart = Date.now();
      const result = runFixtureTool(fixture, timeoutMs, delays);
      const runEnd = Date.now();
      assert.equal(result.status, -1);
      assert.equal(result.errorCode, 'ETIMEDOUT');
      assert.ok(fs.existsSync(pidFile), 'the tool never started its child before the timeout');
      const grandchildPid = Number(fs.readFileSync(pidFile, 'utf8'));
      startedPids.push(grandchildPid);
      for (let attempt = 0; attempt < 20 && isAlive(grandchildPid); attempt++) await pause(250);
      assert.equal(isAlive(grandchildPid), false, `the tool's child ${grandchildPid} survived the timeout (probe ${startChainMs} ms, timeout ${timeoutMs} ms, tool wrote its marker ${Math.round(fs.statSync(pidFile).mtimeMs - runStart)} ms and run() returned ${runEnd - runStart} ms after the start)`);
      assert.equal(isAlive(earlier.pid), true, `the process ${earlier.pid} started before run() was ended`);
    } finally {
      for (const pid of startedPids) {
        if (isAlive(pid)) process.kill(pid);
      }
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    }
  }

  test('run() ends the whole process tree of a .cmd tool at its timeout and spares a process started before it', { skip: process.platform !== 'win32' && 'cmd only' }, async () => {
    await checkTreeEndedAtTimeout();
  });

  test('run() still ends the tree when its worker thread starts 800 ms late', { skip: process.platform !== 'win32' && 'cmd only' }, async () => {
    await checkTreeEndedAtTimeout({ slowStartMs: 800 });
  });

  test('run() still ends the tree when the shell\'s PID reaches it only after the whole timeout, 300 ms late', { skip: process.platform !== 'win32' && 'cmd only' }, async () => {
    await checkTreeEndedAtTimeout({ pidAfterDeadlineMs: 300 });
  });

  // cmd.exe exits at once but its background program keeps the output open: at the timeout the shell's PID may already
  // belong to another program, so run() must not send taskkill to it.
  test('run() sends no taskkill to a shell that has exited while its background program holds the output', { skip: process.platform !== 'win32' && 'cmd only' }, () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'hook-lib-bg-'));
    const pidFile = path.join(folder, 'background.pid');
    const backgroundScript = path.join(folder, 'background.js');
    const tool = path.join(folder, 'background-tool.cmd');
    fs.writeFileSync(backgroundScript, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 8000);`);
    fs.writeFileSync(tool, `@start /b "" "${process.execPath}" "${backgroundScript}"\r\n`);
    try {
      const result = runLibScript([
        'const childProcess = require(\'child_process\');',
        'const originalSpawn = childProcess.spawn;',
        'let taskkillRan = false;',
        'childProcess.spawn = (program, ...rest) => { if (program === \'taskkill\') taskkillRan = true; return originalSpawn(program, ...rest); };',
        'process.env.RUN_DEADLINE_AT = String(Date.now() + 3000);',
        `const outcome = lib.run(${JSON.stringify(tool)}, [], { timeout: 3000 });`,
        'console.log(JSON.stringify({ errorCode: outcome.errorCode, taskkillRan }));',
      ].join('\n'));
      assert.equal(result.status, 0, result.stderr);
      const { errorCode, taskkillRan } = JSON.parse(result.stdout);
      assert.equal(errorCode, 'ETIMEDOUT');
      assert.equal(taskkillRan, false, 'taskkill was sent to the PID of a shell that had exited');
    } finally {
      if (fs.existsSync(pidFile)) {
        try {
          process.kill(Number(fs.readFileSync(pidFile, 'utf8')));
        } catch {
          // it has ended already
        }
      }
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    }
  });

  test('run() starts no shell when its worker thread starts only after the whole timeout', { skip: process.platform !== 'win32' && 'cmd only' }, () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'hook-lib-late-'));
    try {
      const fixture = writeTreeFixture(folder);
      const result = runFixtureTool(fixture, 1000, { startAfterDeadlineMs: 300 });
      assert.equal(result.status, -1);
      assert.equal(result.errorCode, 'ETIMEDOUT');
      // the script process has exited, so its worker can no longer spawn anything
      assert.equal(fs.existsSync(fixture.spawnMarker), false, 'the worker spawned the shell after run() had given up');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    }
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

  test('touchSessionFiles also refreshes an existing session-<id>.post-edit.json file', () => {
    const sessionFolder = path.join(HOOK_TEMP, target.tempName);
    fs.mkdirSync(sessionFolder, { recursive: true });
    const seen = path.join(sessionFolder, 'session-touch2.post-edit.json');
    fs.writeFileSync(seen, '{}');
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(seen, old, old);
    const script = `require(${JSON.stringify(LIB)}).touchSessionFiles('touch2')`;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Date.now() - fs.statSync(seen).mtimeMs < 60 * 1000, 'touched');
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

  test('writeFileAtomic leaves no temp file when the write itself fails after a partial write', () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'atomic-'));
    const realWrite = fs.writeFileSync;
    try {
      const file = path.join(folder, 'queue.json');
      fs.writeFileSync = (target, text) => {
        realWrite(target, 'x');
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      };
      try {
        assert.throws(() => lib.writeFileAtomic(file, 'saved'), /disk full/);
      } finally {
        fs.writeFileSync = realWrite;
      }
      assert.deepEqual(fs.readdirSync(folder), []);
    } finally {
      fs.writeFileSync = realWrite;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  test('readStartSeconds returns null for a start file that is gone, and reads one that is there', () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'start-'));
    try {
      const file = path.join(folder, 'session-x.start');
      assert.equal(lib.readStartSeconds(file), null);
      fs.writeFileSync(file, '1700000000\n');
      assert.equal(lib.readStartSeconds(file), 1700000000);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  test('dirtySignatures returns null when git status fails or times out, the signatures when it works', () => {
    const proc = createRequire(import.meta.url)(path.join(path.dirname(LIB), 'proc.js'));
    const realRun = proc.run;
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'dirty-'));
    try {
      const init = spawnSync('git', ['init', '-q', folder], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(init.status, 0, init.stderr);
      fs.writeFileSync(path.join(folder, 'a.txt'), 'x');
      assert.deepEqual(Object.keys(lib.dirtySignatures(folder, folder)), ['a.txt']);
      let seenTimeout = null;
      proc.run = (command, args, options) => {
        seenTimeout = options.timeout;
        return { status: -1, stdout: '', stderr: '', errorCode: 'ETIMEDOUT' };
      };
      assert.equal(lib.dirtySignatures(folder, folder), null);
      assert.ok(seenTimeout > 0 && seenTimeout <= 10000, 'git status has its own, shorter timeout');
      proc.run = () => ({ status: 128, stdout: '', stderr: 'fatal' });
      assert.equal(lib.dirtySignatures(folder, folder), null);
    } finally {
      proc.run = realRun;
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

  test('a guard whose failure note cannot be written (closed stderr) still exits 2', () => {
    withHooksCopy(folder => {
      fs.rmSync(path.join(folder, 'client.json'));
      const script = 'require("fs").writeSync = () => { throw new Error("EPIPE"); };'
        + `require(${JSON.stringify(path.join(folder, 'boot.js'))}).loadLib("pre-bash.js", "refuse");`;
      const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
      assert.equal(result.status, 2, result.stderr);
    });
  });

  test('a fail-closed guard with a missing module says to reinstall, a plain error says to rephrase', () => {
    withHooksCopy(folder => {
      const run = body => {
        const script = `const lib = require(${JSON.stringify(path.join(folder, 'boot.js'))}).loadLib('pre-bash.js', 'refuse');`
          + `lib.main('pre-bash.js', () => { ${body} }, { failClosed: true });`;
        return spawnSync(process.execPath, ['-e', script], { input: '{}', encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
      };
      const missing = run("require('./re-artifacts-gone');");
      assert.equal(missing.status, 2, missing.stderr);
      assert.match(missing.stderr, /hooks folder incomplete or unusable \(.*re-artifacts-gone.*\).*Use: reinstall this client\./s);
      const plain = run("throw new Error('boom');");
      assert.equal(plain.status, 2, plain.stderr);
      assert.match(plain.stderr, /internal error.*Use: rephrase or split the command/s);
    });
  });

  test('a fail-closed guard given malformed stdin says to rephrase, not to reinstall; a hook file that does not parse says reinstall', () => {
    withHooksCopy(folder => {
      const run = (body, input) => {
        const script = `const lib = require(${JSON.stringify(path.join(folder, 'boot.js'))}).loadLib('pre-bash.js', 'refuse');`
          + `lib.main('pre-bash.js', () => { ${body} }, { failClosed: true });`;
        return spawnSync(process.execPath, ['-e', script], { input, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP) });
      };
      const malformed = run('', '{ not json');
      assert.equal(malformed.status, 2, malformed.stderr);
      assert.match(malformed.stderr, /internal error.*Use: rephrase or split the command/s);
      assert.doesNotMatch(malformed.stderr, /reinstall/);
      fs.writeFileSync(path.join(folder, 'broken-module.js'), 'const = ;\n');
      const unparsed = run("require('./broken-module');", '{}');
      assert.equal(unparsed.status, 2, unparsed.stderr);
      assert.match(unparsed.stderr, /hooks folder incomplete or unusable.*Use: reinstall this client\./s);
    });
  });

  // pre-bash's globPaths and cd tracking, and pre-read's search folders, take their folder from foreign.directoryOf: a
  // drive's root keeps its slash (a bare c: is the current folder on that drive for path.resolve and rg)
  test('foreign.directoryOf keeps a drive root as c:/ and stays at it above the root', { skip: process.platform !== 'win32' && 'drive paths only' }, () => {
    const directoryOf = word => lib.foreign.directoryOf(word, []);
    assert.equal(directoryOf('C:/'), 'c:/');
    assert.equal(directoryOf('C:\\'), 'c:/');
    assert.equal(directoryOf('c:'), 'c:/');
    assert.equal(directoryOf('C:/Users/..'), 'c:/');
    assert.equal(directoryOf('C:/../..'), 'c:/');
    assert.equal(directoryOf('C:/Users/'), 'c:/users');
    assert.equal(directoryOf('C:/Users/x/..'), 'c:/users');
    assert.equal(lib.foreign.absoluteFolder('c:/'), 'C:\\');
    assert.equal(lib.foreign.absoluteFolder('c:'), 'C:\\');
  });

  test('resolveCommand finds the programs run() can start and skips the other PATHEXT extensions', { skip: process.platform !== 'win32' && 'PATHEXT only' }, () => {
    const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, 'hook-lib-path-'));
    const savedPath = process.env.PATH;
    try {
      fs.writeFileSync(path.join(folder, 'startable.cmd'), '@echo off\r\n');
      fs.writeFileSync(path.join(folder, 'scripted.vbs'), '\r\n');
      fs.writeFileSync(path.join(folder, 'bare'), '\r\n');
      process.env.PATH = folder;
      assert.equal(path.basename(lib.resolveCommand('startable') || ''), 'startable.cmd');
      assert.equal(lib.resolveCommand('scripted'), null, '.vbs is no program run() starts');
      assert.equal(lib.resolveCommand('bare'), null, 'a name without an extension is none on Windows');
      assert.equal(lib.resolveCommand('absent'), null);
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(folder, { recursive: true, force: true });
    }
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
    // tempName is a folder name under the OS temp folder
    ['tempName', client => { client.tempName = '..'; }],
    ['tempName', client => { client.tempName = 'a/b'; }],
    ['tempName', client => { client.tempName = '.hidden'; }],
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

// Checks claude/hooks/cc/lib.js: run() keeps child processes inside the hook's own timeout from settings.json and
// passes arguments to .cmd tools unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

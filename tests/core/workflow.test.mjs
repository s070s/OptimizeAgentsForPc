// core/scripts/workflow.mjs: presets, validation, precedence, show/line output, reset and --root. Each test works in
// its own <scratch>/test dir-<random> folder (tests/support/rendered-clients.mjs SCRATCH_BASE), removed in finally.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SCRATCH_BASE } from '../support/rendered-clients.mjs';

const SCRIPT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'core', 'scripts', 'workflow.mjs');
const DEFAULTS = {
  clarify: 'normal', plan: 'brief', requirements: 'light', tasks: 'list', implement: 'on', tests: 'scoped',
  full_suite: 'auto', test_writing: 'on', review: 'agent', review_at: 'auto', commit: 'auto', push: 'ask', docs: 'on',
  report: 'brief', ci: 'off', flow: 'per-task',
};
const PRESET_VALUES = {
  strict: {
    clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', implement: 'on', tests: 'tdd',
    full_suite: 'commit', test_writing: 'on', review: 'strict', review_at: 'task', commit: 'ask', push: 'ask',
    docs: 'on', report: 'full',
  },
  balanced: Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => key !== 'ci' && key !== 'flow')),
  fast: {
    clarify: 'blockers', plan: 'off', requirements: 'off', tasks: 'off', implement: 'on', tests: 'scoped',
    full_suite: 'push', test_writing: 'on', review: 'self', review_at: 'end', commit: 'auto', push: 'ask',
    docs: 'off', report: 'brief',
  },
  prototype: {
    clarify: 'off', plan: 'off', requirements: 'off', tasks: 'off', implement: 'on', tests: 'off',
    full_suite: 'never', test_writing: 'off', review: 'off', review_at: 'auto', commit: 'auto', push: 'never',
    docs: 'off', report: 'brief',
  },
};

function withSandbox(testBody) {
  return (t) => {
    const sandboxDir = path.join(SCRATCH_BASE, `test dir-${crypto.randomBytes(6).toString('hex')}`);
    const configDir = path.join(sandboxDir, 'config');
    const rootDir = path.join(sandboxDir, 'project');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(rootDir, { recursive: true });
    const run = (...args) => spawnSync(process.execPath, [SCRIPT_PATH, ...args, '--config-dir', configDir, '--root', rootDir], {
      encoding: 'utf8',
      cwd: sandboxDir,
      env: { ...process.env, AGENTS_CONFIG_DIR: '' },
    });
    try {
      testBody({
        t,
        run,
        configDir,
        rootDir,
        sandboxDir,
        userFile: path.join(configDir, 'workflow.json'),
        projectFile: path.join(rootDir, '.agents', 'project', 'workflow.json'),
      });
    } finally {
      fs.rmSync(sandboxDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    }
  };
}

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const effective = (run) => {
  const result = run('show', '--json');
  assert.equal(result.status, 0, result.stderr);
  return Object.fromEntries(Object.entries(JSON.parse(result.stdout)).map(([key, entry]) => [key, entry.value]));
};

for (const [presetName, values] of Object.entries(PRESET_VALUES)) {
  test(`preset ${presetName} writes its values and leaves the rest at defaults`, withSandbox(({ run, userFile }) => {
    const result = run('preset', presetName);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readJson(userFile), values);
    assert.deepEqual(effective(run), { ...DEFAULTS, ...values });
  }));
}

test('preset keeps ci and flow it does not state', withSandbox(({ run }) => {
  assert.equal(run('set', 'ci=github-actions', 'flow=batch').status, 0);
  assert.equal(run('preset', 'strict').status, 0);
  const values = effective(run);
  assert.equal(values.ci, 'github-actions');
  assert.equal(values.flow, 'batch');
  assert.equal(values.tests, 'tdd');
}));

test('preset balanced keeps ci=github-actions', withSandbox(({ run }) => {
  assert.equal(run('set', 'ci=github-actions').status, 0);
  assert.equal(run('preset', 'balanced').status, 0);
  assert.equal(effective(run).ci, 'github-actions');
}));

test('unknown preset exits 1 and writes nothing', withSandbox(({ run, userFile }) => {
  const result = run('preset', 'reckless');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /strict, balanced, fast, prototype/);
  assert.equal(fs.existsSync(userFile), false);
}));

test('set writes valid pairs as 2-space JSON with a final LF', withSandbox(({ run, userFile }) => {
  assert.equal(run('set', 'tests=tdd', 'push=never').status, 0);
  const text = fs.readFileSync(userFile, 'utf8');
  assert.equal(text, '{\n  "tests": "tdd",\n  "push": "never"\n}\n');
  assert.equal(text.includes('\r'), false);
  assert.deepEqual(fs.readdirSync(path.dirname(userFile)), ['workflow.json']);
}));

test('set is atomic: one bad pair writes nothing and lists the allowed values', withSandbox(({ run, userFile }) => {
  const badValue = run('set', 'tests=tdd', 'review=sometimes');
  assert.equal(badValue.status, 1);
  assert.match(badValue.stderr, /invalid value "sometimes" for review/);
  assert.match(badValue.stderr, /review: off\|self\|agent\|strict/);
  const badKey = run('set', 'tests=tdd', 'mood=happy');
  assert.equal(badKey.status, 1);
  assert.match(badKey.stderr, /unknown key "mood"/);
  assert.equal(run('set', 'tests=tdd', 'nonsense').status, 1);
  assert.equal(fs.existsSync(userFile), false);
}));

test('set takes the test and review gates: full suite before push, review at the end', withSandbox(({ run, userFile }) => {
  assert.equal(run('set', 'tests=scoped', 'full_suite=push', 'review_at=end', 'test_writing=off').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'scoped', full_suite: 'push', review_at: 'end', test_writing: 'off' });
  const bad = run('set', 'full_suite=sometimes');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /full_suite: auto|never|end|commit|push/);
}));

test('set without a pair is a usage error', withSandbox(({ run }) => {
  assert.equal(run('set').status, 2);
  assert.equal(run('frobnicate').status, 2);
}));

test('set merges into the existing file', withSandbox(({ run, userFile }) => {
  run('set', 'tests=tdd');
  run('set', 'docs=off');
  assert.deepEqual(readJson(userFile), { tests: 'tdd', docs: 'off' });
}));

test('precedence: default, then user, then project', withSandbox(({ run, projectFile }) => {
  assert.equal(effective(run).tests, 'scoped');
  run('set', 'tests=full', 'review=self');
  run('set', 'tests=tdd', '--project');
  const parsed = JSON.parse(run('show', '--json').stdout);
  assert.deepEqual(parsed.tests, { value: 'tdd', source: 'project' });
  assert.deepEqual(parsed.review, { value: 'self', source: 'user' });
  assert.deepEqual(parsed.push, { value: 'ask', source: 'default' });
  assert.deepEqual(readJson(projectFile), { tests: 'tdd' });
}));

test('show prints every key with its source in plain text', withSandbox(({ run }) => {
  run('set', 'docs=off');
  const lines = run('show').stdout.trim().split('\n');
  assert.equal(lines.length, 16);
  assert.ok(lines.includes('docs=off (user)'));
  assert.ok(lines.includes('flow=per-task (default)'));
}));

test('line is one compact line and names the project overrides', withSandbox(({ run }) => {
  const plain = run('line').stdout;
  assert.equal(
    plain,
    'workflow: clarify=normal plan=brief requirements=light tasks=list implement=on tests=scoped full_suite=auto '
      + 'test_writing=on review=agent review_at=auto commit=auto push=ask docs=on report=brief\n',
  );
  run('set', 'tests=tdd', 'review=strict', '--project');
  const withOverrides = run('line').stdout;
  assert.ok(withOverrides.startsWith('workflow: clarify=normal'));
  assert.ok(withOverrides.includes(' tests=tdd '));
  assert.ok(withOverrides.includes(' review=strict '));
  assert.ok(withOverrides.endsWith(' (project overrides: tests, review)\n'));
  assert.equal(withOverrides.trim().split('\n').length, 1);
}));

test('line omits ci and flow while they are defaults and shows them once a file sets them', withSandbox(({ run }) => {
  assert.equal(/ ci=| flow=/.test(run('line').stdout), false);
  assert.equal(run('set', 'flow=batch').status, 0);
  let line = run('line').stdout;
  assert.ok(line.includes(' flow=batch'));
  assert.equal(line.includes(' ci='), false);
  assert.equal(line.includes('project overrides'), false);
  assert.equal(run('set', 'ci=github-actions', '--project').status, 0);
  line = run('line').stdout;
  assert.ok(line.includes(' ci=github-actions'));
  assert.ok(line.endsWith(' (project overrides: ci)\n'));
}));

test('reset removes only the chosen file', withSandbox(({ run, userFile, projectFile }) => {
  run('set', 'docs=off');
  run('set', 'tests=tdd', '--project');
  assert.equal(run('reset', '--project').status, 0);
  assert.equal(fs.existsSync(projectFile), false);
  assert.equal(fs.existsSync(userFile), true);
  assert.equal(run('reset').status, 0);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(run('reset').status, 0);
  assert.deepEqual(effective(run), DEFAULTS);
}));

test('--root picks the project, and --project without any root fails', withSandbox(({ run, configDir, sandboxDir, projectFile }) => {
  assert.equal(run('preset', 'fast', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), PRESET_VALUES.fast);
  const noRoot = spawnSync(process.execPath, [SCRIPT_PATH, 'set', 'docs=off', '--project', '--config-dir', configDir], {
    encoding: 'utf8',
    cwd: sandboxDir,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(sandboxDir) },
  });
  assert.equal(noRoot.status, 1);
  assert.match(noRoot.stderr, /no project root/);
}));

test('missing config dir is a usage error', withSandbox(({ sandboxDir }) => {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'show'], {
    encoding: 'utf8',
    cwd: sandboxDir,
    env: { ...process.env, AGENTS_CONFIG_DIR: '' },
  });
  assert.equal(result.status, 2);
}));

test('AGENTS_CONFIG_DIR works without --config-dir', withSandbox(({ configDir, rootDir, sandboxDir }) => {
  const env = { ...process.env, AGENTS_CONFIG_DIR: configDir };
  const written = spawnSync(process.execPath, [SCRIPT_PATH, 'set', 'docs=off', '--root', rootDir], { encoding: 'utf8', cwd: sandboxDir, env });
  assert.equal(written.status, 0, written.stderr);
  assert.deepEqual(readJson(path.join(configDir, 'workflow.json')), { docs: 'off' });
}));

test('invalid entries in a hand-edited file are ignored with a warning', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"tests":"bogus","docs":"off","mood":"x"}\n');
  const result = run('show', '--json');
  assert.equal(result.status, 0);
  assert.match(result.stderr, /ignoring tests/);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.tests, { value: 'scoped', source: 'default' });
  assert.deepEqual(parsed.docs, { value: 'off', source: 'user' });
}));

const BAD_FILE_CONTENTS = { 'invalid JSON': '{"tests": ', 'a JSON array': '[1]', 'a JSON string': '"x"' };
for (const [label, contents] of Object.entries(BAD_FILE_CONTENTS)) {
  test(`set over ${label} exits 1 and leaves the bytes unchanged`, withSandbox(({ run, userFile, configDir }) => {
    fs.writeFileSync(userFile, contents);
    const result = run('set', 'tests=tdd');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fix or reset/);
    assert.equal(fs.readFileSync(userFile, 'utf8'), contents);
    assert.equal(run('preset', 'fast').status, 1);
    assert.equal(fs.readFileSync(userFile, 'utf8'), contents);
    assert.deepEqual(fs.readdirSync(configDir), ['workflow.json']);
  }));
}

test('a file with a BOM is read and written back', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '﻿{"docs":"off"}\n');
  assert.equal(run('set', 'tests=tdd').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'tdd', docs: 'off' });
}));

test('set keeps invalid and unknown entries as they are', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"mood":"x","tests":"bogus"}\n');
  assert.equal(run('set', 'docs=off').status, 0);
  assert.deepEqual(readJson(userFile), { docs: 'off', tests: 'bogus', mood: 'x' });
}));

test('a leading ~ in the config dir expands to the home folder', withSandbox(({ sandboxDir, rootDir }) => {
  const homeDir = path.join(sandboxDir, 'home');
  fs.mkdirSync(homeDir);
  const env = { ...process.env, AGENTS_CONFIG_DIR: '', HOME: homeDir, USERPROFILE: homeDir };
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'set', 'docs=off', '--config-dir', '~/cfg', '--root', rootDir], { encoding: 'utf8', cwd: sandboxDir, env });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(path.join(homeDir, 'cfg', 'workflow.json')), { docs: 'off' });
  assert.equal(fs.existsSync(path.join(sandboxDir, '~')), false);
}));

test('a relative config dir exits 1', withSandbox(({ sandboxDir, rootDir }) => {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'set', 'docs=off', '--config-dir', 'relative/cfg', '--root', rootDir], { encoding: 'utf8', cwd: sandboxDir });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /absolute/);
  assert.equal(fs.existsSync(path.join(sandboxDir, 'relative')), false);
}));

test('extra words and flags that do not apply are usage errors', withSandbox(({ run, userFile }) => {
  assert.equal(run('show', 'extra').status, 2);
  assert.equal(run('line', 'extra').status, 2);
  assert.equal(run('reset', 'extra').status, 2);
  assert.equal(run('set', 'docs=off', '--json').status, 2);
  assert.equal(run('preset', 'fast', '--json').status, 2);
  assert.equal(run('show', '--project').status, 2);
  assert.equal(run('line', '--json').status, 2);
  assert.equal(fs.existsSync(userFile), false);
}));

const TDD_WITHOUT_TESTS = /tests=tdd needs test_writing=on/;

test('set and preset refuse tests=tdd together with test_writing=off and write nothing', withSandbox(({ run, userFile, projectFile }) => {
  const direct = run('set', 'tests=tdd', 'test_writing=off');
  assert.equal(direct.status, 1);
  assert.match(direct.stderr, TDD_WITHOUT_TESTS);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(run('set', 'test_writing=off', '--project').status, 0);
  const before = fs.readFileSync(projectFile, 'utf8');
  const merged = run('set', 'tests=tdd');
  assert.equal(merged.status, 1, 'the project file turns test writing off, the user file asks for tdd');
  assert.match(merged.stderr, TDD_WITHOUT_TESTS);
  const preset = run('preset', 'strict');
  assert.equal(preset.status, 1);
  assert.match(preset.stderr, TDD_WITHOUT_TESTS);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(fs.readFileSync(projectFile, 'utf8'), before);
}));

test('over an existing user file the refusal leaves it unchanged and a preset that fixes the pair passes', withSandbox(({ run, userFile }) => {
  assert.equal(run('set', 'test_writing=off').status, 0);
  const before = fs.readFileSync(userFile, 'utf8');
  assert.equal(run('set', 'tests=tdd').status, 1);
  assert.equal(fs.readFileSync(userFile, 'utf8'), before);
  assert.equal(run('preset', 'strict').status, 0, 'the strict preset states test_writing=on itself');
  assert.equal(effective(run).test_writing, 'on');
}));

test('a set of other keys is not refused for an existing tdd and test_writing=off pair', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"tests":"tdd","test_writing":"off"}\n');
  assert.equal(run('set', 'commit=ask').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'tdd', test_writing: 'off', commit: 'ask' });
}));

test('line names a whole settings file it could not read under ignored', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{ broken\n');
  const result = run('line');
  assert.equal(result.status, 0);
  assert.ok(result.stdout.endsWith(' (ignored: user file: whole file (not valid JSON))\n'), result.stdout);
}));

test('line names ignored settings per file and keeps the stderr warning', withSandbox(({ run, userFile, projectFile }) => {
  fs.writeFileSync(userFile, '{"tests":"bogus","mood":"x","docs":"off"}\n');
  fs.mkdirSync(path.dirname(projectFile), { recursive: true });
  fs.writeFileSync(projectFile, '{"review":"maybe"}\n');
  const result = run('line');
  assert.equal(result.status, 0);
  assert.match(result.stderr, /ignoring tests/);
  assert.ok(result.stdout.endsWith(' (ignored: user file: tests, mood; project file: review)\n'), result.stdout);
}));

test('values lists every key with its allowed values and default, then every preset', withSandbox(({ run }) => {
  const result = run('values');
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 16 + 4);
  assert.equal(lines[0], 'clarify: off|blockers|normal|thorough (default normal)');
  assert.ok(lines.includes('flow: per-task|batch (default per-task)'));
  assert.ok(lines.some((line) => line.startsWith('preset prototype: clarify=off plan=off ') && line.endsWith(' report=brief')));
  assert.equal(run('values', 'extra').status, 2);
  assert.equal(run('values', '--json').status, 2);
}));

test('line marks ci and flow from the user file with (user), not from the project file', withSandbox(({ run }) => {
  assert.equal(run('set', 'flow=batch', 'ci=github-actions').status, 0);
  assert.equal(run('set', 'ci=off', '--project').status, 0);
  const line = run('line').stdout;
  assert.ok(line.includes(' flow=batch(user)'), line);
  assert.ok(line.includes(' ci=off'), line);
  assert.equal(line.includes('ci=off(user)'), false);
  assert.ok(line.endsWith(' (project overrides: ci)\n'));
}));

test('a lock file makes set fail with a clear message and write nothing', withSandbox(({ run, userFile }) => {
  const lockFile = `${userFile}.lock`;
  fs.writeFileSync(lockFile, '');
  const result = run('set', 'docs=off');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /settings file is locked/);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(fs.existsSync(lockFile), true, 'a lock the script did not create stays');
  fs.rmSync(lockFile);
  assert.equal(run('set', 'docs=off').status, 0);
  assert.equal(fs.existsSync(lockFile), false, 'its own lock is removed');
}));

test('a lock left by a killed writer (older than 10 s) is taken over', withSandbox(({ run, userFile }) => {
  const lockFile = `${userFile}.lock`;
  fs.writeFileSync(lockFile, '');
  const oneMinuteAgo = new Date(Date.now() - 60000);
  fs.utimesSync(lockFile, oneMinuteAgo, oneMinuteAgo);
  assert.equal(run('set', 'docs=off').status, 0);
  assert.deepEqual(readJson(userFile), { docs: 'off' });
  assert.equal(fs.existsSync(lockFile), false);
}));

test('a symlinked settings file whose target does not exist yet keeps its link', withSandbox(({ t, run, userFile, sandboxDir }) => {
  const realFile = path.join(sandboxDir, 'real-workflow.json');
  try {
    fs.symlinkSync(realFile, userFile, 'file');
  } catch (error) {
    // Windows without Developer Mode cannot create symlinks: report the test as skipped, not passed.
    if (error.code === 'EPERM') {
      t.skip(`no symbolic links here (${error.code})`);
      return;
    }
    throw error;
  }
  assert.equal(run('set', 'docs=off').status, 0);
  assert.equal(fs.lstatSync(userFile).isSymbolicLink(), true);
  assert.deepEqual(readJson(realFile), { docs: 'off' });
}));

test('a --root that does not exist is refused and not created', withSandbox(({ configDir, sandboxDir }) => {
  const missing = path.join(sandboxDir, 'nowhere');
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'set', 'docs=off', '--project', '--config-dir', configDir, '--root', missing], { encoding: 'utf8', cwd: sandboxDir });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no such folder: /);
  assert.equal(fs.existsSync(missing), false);
}));

test('set refuses a key given twice and accepts upper-case keys and values', withSandbox(({ run, userFile }) => {
  const twice = run('set', 'docs=off', 'docs=on');
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /key "docs" given twice/);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(run('set', 'Tests=TDD', 'DOCS=Off').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'tdd', docs: 'off' });
}));

test('a file with a BOM and CRLF line ends is read', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '﻿{\r\n  "docs": "off",\r\n  "push": "never"\r\n}\r\n');
  const result = run('show', '--json');
  assert.equal(result.stderr, '');
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.docs, { value: 'off', source: 'user' });
  assert.deepEqual(parsed.push, { value: 'never', source: 'user' });
}));

test('object and number values are ignored with a warning', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"tests":{"a":1},"docs":5,"push":"never"}\n');
  const result = run('show', '--json');
  assert.equal(result.status, 0);
  assert.match(result.stderr, /ignoring tests/);
  assert.match(result.stderr, /ignoring docs/);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.tests, { value: 'scoped', source: 'default' });
  assert.deepEqual(parsed.docs, { value: 'on', source: 'default' });
  assert.deepEqual(parsed.push, { value: 'never', source: 'user' });
}));

test('a "__proto__" entry in the file survives a set round trip', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"__proto__":"x","docs":"off"}\n');
  assert.equal(run('set', 'tests=tdd').status, 0);
  const written = fs.readFileSync(userFile, 'utf8');
  assert.ok(written.includes('"__proto__": "x"'), written);
  assert.equal(Object.hasOwn(JSON.parse(written), '__proto__'), true);
}));

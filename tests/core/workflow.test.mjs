// core/scripts/workflow.mjs: presets, area levels, validation, precedence, show/line output, reset and --root. Each test works in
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
  clarify: 'normal', plan: 'brief', requirements: 'light', tasks: 'list', deadline: 'off', implement: 'on', tests: 'after',
  test_each_task: 'on', test_end: 'off', test_scope: 'all', test_gate: 'off', review: 'sized', review_small: '80', review_at: 'auto',
  review_push: 'agent', commit: 'auto', push: 'ask', docs: 'on', report: 'brief', ci: 'off', flow: 'per-task',
};
// What a preset writes: every key but ci and flow (the project) and deadline (set on its own).
const CEREMONY_KEYS = Object.keys(DEFAULTS).filter((key) => !['ci', 'flow', 'deadline'].includes(key));
const LEVEL_NAMES = ['strict', 'effective', 'balanced', 'efficient', 'prototype'];
// The one table every preset is built from: a preset is its level in every area, plus implement=on.
const AREA_LEVELS = {
  planning: {
    strict: { clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', docs: 'on', report: 'full' },
    effective: { clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', docs: 'on', report: 'full' },
    balanced: { clarify: 'normal', plan: 'brief', requirements: 'light', tasks: 'list', docs: 'on', report: 'brief' },
    efficient: { clarify: 'blockers', plan: 'brief', requirements: 'off', tasks: 'list', docs: 'on', report: 'brief' },
    prototype: { clarify: 'off', plan: 'off', requirements: 'off', tasks: 'off', docs: 'off', report: 'brief' },
  },
  tests: {
    strict: { tests: 'tdd', test_each_task: 'on', test_end: 'on', test_scope: 'all', test_gate: 'commit' },
    effective: { tests: 'tdd', test_each_task: 'on', test_end: 'on', test_scope: 'all', test_gate: 'push' },
    balanced: { tests: 'after', test_each_task: 'on', test_end: 'off', test_scope: 'all', test_gate: 'off' },
    efficient: { tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'all', test_gate: 'off' },
    prototype: { tests: 'off', test_each_task: 'off', test_end: 'off', test_scope: 'related', test_gate: 'off' },
  },
  review: {
    strict: { review: 'strict', review_small: '40', review_at: 'task', review_push: 'agent' },
    effective: { review: 'agent', review_small: '80', review_at: 'task', review_push: 'agent' },
    balanced: { review: 'sized', review_small: '80', review_at: 'auto', review_push: 'agent' },
    efficient: { review: 'sized', review_small: '80', review_at: 'end', review_push: 'off' },
    prototype: { review: 'off', review_small: '80', review_at: 'auto', review_push: 'off' },
  },
  git: {
    strict: { commit: 'ask', push: 'ask' },
    effective: { commit: 'auto', push: 'ask' },
    balanced: { commit: 'auto', push: 'ask' },
    efficient: { commit: 'auto', push: 'ask' },
    prototype: { commit: 'auto', push: 'never' },
  },
};
const AREA_NAMES = Object.keys(AREA_LEVELS);
function presetValues(levelName) {
  const merged = Object.assign({ implement: 'on' }, ...AREA_NAMES.map((areaName) => AREA_LEVELS[areaName][levelName]));
  return Object.fromEntries(CEREMONY_KEYS.map((key) => [key, merged[key]]));
}
// Two strategies that are no area level: balanced with a few keys changed.
const VARIANT_CHANGES = {
  tdd: { tests: 'tdd', test_end: 'on' },
  autonomous: { clarify: 'blockers' },
};
// Every strategy, most thorough first.
const PRESET_NAMES = ['strict', 'effective', 'tdd', 'balanced', 'autonomous', 'efficient', 'prototype'];
const PRESET_VALUES = Object.fromEntries(PRESET_NAMES.map((name) => [name,
  LEVEL_NAMES.includes(name) ? presetValues(name) : { ...presetValues('balanced'), ...VARIANT_CHANGES[name] }]));
const REMOVED_PRESET_NAMES = ['fast', 'test-first', 'test-first-lean'];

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
  assert.equal(run('preset', 'effective').status, 0);
  const values = effective(run);
  assert.equal(values.ci, 'github-actions');
  assert.equal(values.flow, 'batch');
  assert.equal(values.tests, 'tdd');
}));

test('deadline: off by default, set to ask shows in show and line, and no preset or area changes it', withSandbox(({ run, userFile }) => {
  assert.equal(effective(run).deadline, 'off');
  assert.equal(run('set', 'deadline=ask').status, 0);
  assert.equal(run('line').stdout, 'workflow: deadline=ask\n');
  assert.equal(run('preset', 'prototype').status, 0);
  assert.equal(run('area', 'planning=effective').status, 0);
  assert.equal(readJson(userFile).deadline, 'ask');
  assert.equal(effective(run).deadline, 'ask');
  assert.equal(run('set', 'deadline=soon').status, 1);
}));

test('the workflow skill lists deadline among the Planning settings of the menu and says what requirements=full does before the plan', () => {
  const skill = fs.readFileSync(path.join(path.dirname(SCRIPT_PATH), '..', 'skills', 'workflow', 'SKILL.md'), 'utf8');
  assert.match(skill, /Planning \(`clarify`, `plan`, `requirements`, `tasks`, `deadline`, `docs`, `report`\)/);
  assert.match(skill, /\| requirements \| full \| every functional and non-functional requirement[^|]*before the plan/);
  assert.match(skill, /\| deadline \| ask \| /);
});

test('the strategies: strict is the most thorough value of every key (push ask), tdd and autonomous are balanced with their changes', () => {
  assert.deepEqual(PRESET_VALUES.strict, {
    clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', implement: 'on', tests: 'tdd', test_each_task: 'on',
    test_end: 'on', test_scope: 'all', test_gate: 'commit', review: 'strict', review_small: '40', review_at: 'task',
    review_push: 'agent', commit: 'ask', push: 'ask', docs: 'on', report: 'full',
  });
  assert.equal(PRESET_VALUES.tdd.tests, 'tdd');
  assert.equal(PRESET_VALUES.tdd.test_each_task, 'on');
  assert.equal(PRESET_VALUES.tdd.test_end, 'on');
  assert.equal(PRESET_VALUES.autonomous.clarify, 'blockers');
  assert.equal(PRESET_VALUES.autonomous.commit, 'auto');
  assert.equal(PRESET_VALUES.autonomous.push, 'ask');
  assert.notEqual(PRESET_VALUES.autonomous.review, 'off');
  assert.notDeepEqual(PRESET_VALUES.strict, PRESET_VALUES.effective);
});

test('the workflow skill lists every strategy, most thorough first, each with a one-line purpose', () => {
  const skill = fs.readFileSync(path.join(path.dirname(SCRIPT_PATH), '..', 'skills', 'workflow', 'SKILL.md'), 'utf8');
  const rows = [...skill.matchAll(/^\| `([a-z]+)` \| ([^|]+) \|$/gm)].map((match) => [match[1], match[2].trim()]);
  assert.deepEqual(rows.map(([name]) => name), PRESET_NAMES);
  for (const [name, purpose] of rows) assert.ok(purpose.length > 10, `purpose of ${name}`);
});

test('preset balanced is the defaults', () => {
  assert.deepEqual(PRESET_VALUES.balanced, Object.fromEntries(CEREMONY_KEYS.map((key) => [key, DEFAULTS[key]])));
});

test('preset balanced keeps ci=github-actions', withSandbox(({ run }) => {
  assert.equal(run('set', 'ci=github-actions').status, 0);
  assert.equal(run('preset', 'balanced').status, 0);
  assert.equal(effective(run).ci, 'github-actions');
}));

test('unknown preset exits 1 and writes nothing', withSandbox(({ run, userFile }) => {
  const result = run('preset', 'reckless');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /allowed: strict, effective, tdd, balanced, autonomous, efficient, prototype$/m);
  assert.equal(fs.existsSync(userFile), false);
}));

test('the removed preset names exit 1 and write nothing', withSandbox(({ run, userFile }) => {
  for (const name of REMOVED_PRESET_NAMES) {
    const result = run('preset', name);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, new RegExp(`unknown preset "${name}"`));
  }
  assert.equal(fs.existsSync(userFile), false);
}));

// ---- area: one level for one area (planning, tests, review, git), the step between a preset and single keys ----
test('area writes the keys of that area only', withSandbox(({ run, userFile }) => {
  const result = run('area', 'tests=efficient');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^1 area\(s\) written to /);
  assert.deepEqual(readJson(userFile), AREA_LEVELS.tests.efficient);
}));

for (const areaName of AREA_NAMES) {
  for (const levelName of LEVEL_NAMES) {
    test(`area ${areaName}=${levelName} writes its table cell`, withSandbox(({ run, userFile }) => {
      assert.equal(run('area', `${areaName}=${levelName}`).status, 0);
      assert.deepEqual(readJson(userFile), AREA_LEVELS[areaName][levelName]);
    }));
  }
}

test('area takes several areas at once and the same level in every area equals the preset', withSandbox(({ run, userFile }) => {
  assert.equal(run('area', ...AREA_NAMES.map((areaName) => `${areaName}=efficient`)).status, 0);
  assert.deepEqual({ implement: 'on', ...readJson(userFile) }, { ...PRESET_VALUES.efficient });
}));

test('area merges into the file: other areas, implement, ci and flow stay', withSandbox(({ run, userFile }) => {
  assert.equal(run('set', 'ci=github-actions', 'flow=batch', 'implement=off', 'tests=first', 'push=auto').status, 0);
  assert.equal(run('area', 'review=effective', 'planning=prototype').status, 0);
  assert.deepEqual(readJson(userFile), {
    ...AREA_LEVELS.planning.prototype, ...AREA_LEVELS.review.effective,
    implement: 'off', tests: 'first', push: 'auto', ci: 'github-actions', flow: 'batch',
  });
}));

test('area --project writes the project file and keeps its review_always list', withSandbox(({ run, userFile, projectFile }) => {
  assert.equal(run('set', 'review_always=src/pay/**', '--project').status, 0);
  assert.equal(run('area', 'git=prototype', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), { ...AREA_LEVELS.git.prototype, review_always: ['src/pay/**'] });
  assert.equal(fs.existsSync(userFile), false);
}));

test('area names and levels are case-insensitive', withSandbox(({ run, userFile }) => {
  assert.equal(run('area', 'Review=EFFICIENT').status, 0);
  assert.deepEqual(readJson(userFile), AREA_LEVELS.review.efficient);
}));

test('area refuses an unknown area, an unknown level, a key name and an area given twice, and writes nothing', withSandbox(({ run, userFile }) => {
  const unknownArea = run('area', 'docs=efficient');
  assert.equal(unknownArea.status, 1);
  assert.match(unknownArea.stderr, /unknown area "docs"/);
  assert.match(unknownArea.stderr, /Areas: planning, tests, review, git; levels: strict, effective, balanced, efficient, prototype/);
  const unknownLevel = run('area', 'tests=end');
  assert.equal(unknownLevel.status, 1);
  assert.match(unknownLevel.stderr, /unknown level "end" for area tests/);
  // tdd and autonomous are strategies, not area levels.
  const strategyOnly = run('area', 'tests=tdd');
  assert.equal(strategyOnly.status, 1);
  assert.match(strategyOnly.stderr, /unknown level "tdd" for area tests/);
  const twice = run('area', 'git=balanced', 'git=prototype');
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /area "git" given twice/);
  const oneBad = run('area', 'tests=efficient', 'review');
  assert.equal(oneBad.status, 1, 'one bad pair refuses the whole command');
  assert.match(oneBad.stderr, /"review" is not area=level/);
  assert.equal(fs.existsSync(userFile), false);
}));

test('area without a pair and with a flag it does not take are usage errors', withSandbox(({ run, userFile }) => {
  assert.equal(run('area').status, 2);
  assert.equal(run('area', 'tests=efficient', '--json').status, 2);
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
  assert.match(badValue.stderr, /review: strict\|agent\|sized\|self\|off; review_small: 40\|80\|150; review_at: task\|auto\|end\|push; review_push: agent\|off/);
  const badKey = run('set', 'tests=tdd', 'mood=happy');
  assert.equal(badKey.status, 1);
  assert.match(badKey.stderr, /unknown key "mood"/);
  assert.equal(run('set', 'tests=tdd', 'nonsense').status, 1);
  assert.equal(fs.existsSync(userFile), false);
}));

test('set takes the test gate and the review stage together', withSandbox(({ run, userFile }) => {
  assert.equal(run('set', 'tests=after', 'test_gate=push', 'review_at=end', 'test_end=on').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'after', test_gate: 'push', review_at: 'end', test_end: 'on' });
  const bad = run('set', 'test_gate=sometimes');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /test_gate: commit\|push\|off/);
}));

test('set without a pair is a usage error', withSandbox(({ run }) => {
  assert.equal(run('set').status, 2);
  assert.equal(run('frobnicate').status, 2);
}));

test('set merges into the existing file', withSandbox(({ run, userFile }) => {
  run('set', 'tests=first');
  run('set', 'docs=off');
  assert.deepEqual(readJson(userFile), { tests: 'first', docs: 'off' });
}));

test('precedence: default, then user, then project', withSandbox(({ run, projectFile }) => {
  assert.equal(effective(run).tests, 'after');
  run('set', 'tests=first', 'review=self');
  run('set', 'tests=after', '--project');
  const parsed = JSON.parse(run('show', '--json').stdout);
  assert.deepEqual(parsed.tests, { value: 'after', source: 'project' });
  assert.deepEqual(parsed.review, { value: 'self', source: 'user' });
  assert.deepEqual(parsed.push, { value: 'ask', source: 'default' });
  assert.deepEqual(readJson(projectFile), { tests: 'after' });
}));

test('show prints every key with its source in plain text', withSandbox(({ run }) => {
  run('set', 'docs=off');
  const lines = run('show').stdout.trim().split('\n');
  assert.equal(lines.length, 21);
  assert.ok(lines.includes('deadline=off (default)'));
  assert.ok(lines.includes('docs=off (user)'));
  assert.ok(lines.includes('review=sized (default)'));
  assert.ok(lines.includes('review_small=80 (default)'));
  assert.ok(lines.includes('review_push=agent (default)'));
  assert.ok(lines.includes('flow=per-task (default)'));
}));

test('line names only the keys a file sets, and says defaults when none is set', withSandbox(({ run }) => {
  assert.equal(run('line').stdout, 'workflow: defaults\n');
  run('set', 'docs=off');
  assert.equal(run('line').stdout, 'workflow: docs=off\n');
  run('set', 'tests=first', 'review=strict', '--project');
  const withOverrides = run('line').stdout;
  assert.equal(withOverrides, 'workflow: tests=first review=strict docs=off (project overrides: tests, review)\n');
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
  run('set', 'tests=first', '--project');
  assert.equal(run('reset', '--project').status, 0);
  assert.equal(fs.existsSync(projectFile), false);
  assert.equal(fs.existsSync(userFile), true);
  assert.equal(run('reset').status, 0);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(run('reset').status, 0);
  assert.deepEqual(effective(run), DEFAULTS);
}));

test('reset of the user file leaves the project file untouched', withSandbox(({ run, userFile, projectFile }) => {
  run('set', 'docs=off');
  run('set', 'tests=first', '--project');
  const projectBefore = fs.readFileSync(projectFile, 'utf8');
  assert.equal(run('reset').status, 0);
  assert.equal(fs.existsSync(userFile), false);
  assert.equal(fs.readFileSync(projectFile, 'utf8'), projectBefore);
  assert.equal(effective(run).tests, 'first');
}));

test('--root picks the project, and --project without any root fails', withSandbox(({ run, configDir, sandboxDir, projectFile }) => {
  assert.equal(run('preset', 'efficient', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), PRESET_VALUES.efficient);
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
  assert.deepEqual(parsed.tests, { value: 'after', source: 'default' });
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
    assert.equal(run('preset', 'efficient').status, 1);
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
  assert.equal(run('preset', 'efficient', '--json').status, 2);
  assert.equal(run('show', '--project').status, 2);
  assert.equal(run('line', '--json').status, 2);
  assert.equal(fs.existsSync(userFile), false);
}));

// ---- test keys: how tests are written (tests) and when they run (test_each_task, test_end, test_scope, test_gate) ----
for (const value of ['tdd', 'first', 'after', 'off']) {
  test(`set tests=${value} is accepted and shown`, withSandbox(({ run, userFile }) => {
    const result = run('set', `tests=${value}`);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readJson(userFile), { tests: value });
    // A lone tdd or off is also an old value, so show reads it with the run keys of the old meaning.
    if (value === 'first' || value === 'after') assert.deepEqual(JSON.parse(run('show', '--json').stdout).tests, { value, source: 'user' });
  }));
}

test('set Tests=FIRST is case-insensitive', withSandbox(({ run, userFile }) => {
  assert.equal(run('set', 'Tests=FIRST').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'first' });
}));

test('the old test values and keys are no longer accepted by set', withSandbox(({ run, userFile }) => {
  for (const pair of ['tests=scoped', 'tests=full', 'tests=end', 'tests=related']) {
    const result = run('set', pair);
    assert.equal(result.status, 1, pair);
    assert.match(result.stderr, new RegExp(`invalid value "${pair.split('=')[1]}" for tests`));
  }
  assert.match(run('set', 'full_suite=push').stderr, /unknown key "full_suite"/);
  assert.match(run('set', 'test_writing=off').stderr, /unknown key "test_writing"/);
  assert.match(run('set', 'test_scope=none').stderr, /invalid value "none" for test_scope/);
  assert.equal(fs.existsSync(userFile), false);
}));

const RUN_COMBINATIONS = [];
for (const eachTask of ['on', 'off']) {
  for (const end of ['on', 'off']) {
    for (const scope of ['all', 'related']) RUN_COMBINATIONS.push({ test_each_task: eachTask, test_end: end, test_scope: scope });
  }
}
for (const combination of RUN_COMBINATIONS) {
  const label = Object.entries(combination).map(([key, value]) => `${key}=${value}`).join(' ');
  test(`set ${label} is accepted and shown by show and line`, withSandbox(({ run, userFile }) => {
    const result = run('set', ...label.split(' '));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readJson(userFile), combination);
    assert.deepEqual(effective(run), { ...DEFAULTS, ...combination });
    const lines = run('show').stdout.split('\n');
    for (const [key, value] of Object.entries(combination)) assert.ok(lines.includes(`${key}=${value} (user)`), `${key}=${value}`);
    assert.equal(run('line').stdout, `workflow: ${label}\n`);
  }));
}

for (const value of ['commit', 'push', 'off']) {
  test(`set test_gate=${value} is accepted and shown by show and line`, withSandbox(({ run, userFile }) => {
    assert.equal(run('set', `test_gate=${value}`).status, 0);
    assert.deepEqual(readJson(userFile), { test_gate: value });
    assert.ok(run('show').stdout.split('\n').includes(`test_gate=${value} (user)`));
    assert.equal(run('line').stdout, `workflow: test_gate=${value}\n`);
  }));
}

test('preset efficient gives tests=first with one review at the end and keeps the other keys separately settable', withSandbox(({ run }) => {
  assert.equal(run('preset', 'efficient').status, 0);
  assert.equal(run('set', 'review=self', 'push=never').status, 0);
  const values = effective(run);
  assert.equal(values.tests, 'first');
  assert.equal(values.test_each_task, 'off');
  assert.equal(values.test_end, 'on');
  assert.equal(values.test_scope, 'all');
  assert.equal(values.test_gate, 'off');
  assert.equal(values.review, 'self');
  assert.equal(values.review_at, 'end');
  assert.equal(values.review_push, 'off');
  assert.equal(values.push, 'never');
  assert.equal(values.commit, 'auto');
}));

test('a project file still wins over the efficient preset in the user file', withSandbox(({ run }) => {
  assert.equal(run('set', 'tests=after', '--project').status, 0);
  assert.equal(run('preset', 'efficient').status, 0);
  const parsed = JSON.parse(run('show', '--json').stdout);
  assert.deepEqual(parsed.tests, { value: 'after', source: 'project' });
  assert.deepEqual(parsed.review_at, { value: 'end', source: 'user' });
}));

// ---- old test keys in a workflow.json are read as their new equivalent (migrateOldTestKeys) ----
const MIGRATED_LINE = {
  scoped: 'workflow: test_each_task=on test_end=off\n',
  full: 'workflow: test_each_task=on test_end=on test_scope=all\n',
  tdd: 'workflow: tests=tdd test_each_task=on test_end=on test_scope=all\n',
  end: 'workflow: tests=first test_each_task=off test_end=on test_scope=all\n',
  related: 'workflow: tests=first test_each_task=off test_end=on test_scope=related\n',
  off: 'workflow: test_each_task=off test_end=off\n',
};
const MIGRATED_FILE = {
  scoped: { test_each_task: 'on', test_end: 'off' },
  full: { test_each_task: 'on', test_end: 'on', test_scope: 'all' },
  tdd: { tests: 'tdd', test_each_task: 'on', test_end: 'on', test_scope: 'all' },
  end: { tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'all' },
  related: { tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'related' },
  off: { test_each_task: 'off', test_end: 'off' },
};
const writeSettings = (filePath, settings) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(settings)}\n`);
};
// The line `line` prints for an old file, which it must not rewrite.
const lineOfOldFile = (run, userFile, settings) => {
  writeSettings(userFile, settings);
  const before = fs.readFileSync(userFile);
  const result = run('line');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(userFile), before, 'line leaves the file byte-identical');
  return result.stdout;
};

// tdd and off are new values too: only a file that also has an old key (here full_suite=auto, which adds nothing) is old.
const oldFileWithTests = (oldValue) => (['tdd', 'off'].includes(oldValue) ? { tests: oldValue, full_suite: 'auto' } : { tests: oldValue });

for (const oldValue of Object.keys(MIGRATED_LINE)) {
  test(`old tests=${oldValue} is read as its new keys by line and written as them by show`, withSandbox(({ run, userFile }) => {
    assert.equal(lineOfOldFile(run, userFile, oldFileWithTests(oldValue)), MIGRATED_LINE[oldValue]);
    assert.equal(run('show').status, 0);
    assert.deepEqual(readJson(userFile), MIGRATED_FILE[oldValue]);
  }));
}

const MIGRATED_FULL_SUITE = [
  { old: { full_suite: 'auto' }, line: 'workflow: defaults\n', file: {} },
  { old: { full_suite: 'never' }, line: 'workflow: test_end=off\n', file: { test_end: 'off' } },
  { old: { full_suite: 'never', test_scope: 'related' }, line: 'workflow: test_scope=related\n', file: { test_scope: 'related' } },
  { old: { tests: 'related', full_suite: 'never' }, line: MIGRATED_LINE.related, file: MIGRATED_FILE.related },
  { old: { tests: 'full', full_suite: 'never' }, line: 'workflow: test_each_task=on test_end=off test_scope=all\n', file: { test_each_task: 'on', test_end: 'off', test_scope: 'all' } },
  { old: { full_suite: 'end' }, line: 'workflow: test_end=on test_scope=all\n', file: { test_end: 'on', test_scope: 'all' } },
  { old: { full_suite: 'commit' }, line: 'workflow: test_gate=commit\n', file: { test_gate: 'commit' } },
  { old: { full_suite: 'push' }, line: 'workflow: test_gate=push\n', file: { test_gate: 'push' } },
  { old: { test_writing: 'off' }, line: 'workflow: tests=off\n', file: { tests: 'off' } },
  { old: { test_writing: 'on' }, line: 'workflow: defaults\n', file: {} },
];
for (const { old, line, file } of MIGRATED_FULL_SUITE) {
  test(`old ${JSON.stringify(old)} is migrated`, withSandbox(({ run, userFile }) => {
    assert.equal(lineOfOldFile(run, userFile, old), line);
    assert.equal(run('show').status, 0);
    assert.deepEqual(readJson(userFile), file);
  }));
}

test('tests=tdd or tests=off set alone keeps its new meaning: show and a later set leave it as written', withSandbox(({ run, userFile }) => {
  for (const value of ['tdd', 'off']) {
    assert.equal(run('set', `tests=${value}`).status, 0);
    assert.equal(run('show').status, 0);
    assert.equal(run('set', 'docs=off').status, 0);
    assert.deepEqual(readJson(userFile), { tests: value, docs: 'off' });
    assert.equal(run('line').stdout, `workflow: tests=${value} docs=off\n`);
  }
}));

test('a mix of old keys migrates all of them', withSandbox(({ run, userFile }) => {
  const mixed = { tests: 'scoped', full_suite: 'push', test_writing: 'off' };
  assert.equal(lineOfOldFile(run, userFile, mixed), 'workflow: tests=off test_each_task=on test_end=off test_gate=push\n');
  assert.equal(run('show').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'off', test_each_task: 'on', test_end: 'off', test_gate: 'push' });
}));

test('new keys already in an old file win over the derived ones', withSandbox(({ run, userFile }) => {
  const settings = { tests: 'scoped', test_each_task: 'off', full_suite: 'push', test_gate: 'commit' };
  assert.equal(lineOfOldFile(run, userFile, settings), 'workflow: test_each_task=off test_end=off test_gate=commit\n');
}));

test('a file in the new style is not touched by line, show or an unrelated set', withSandbox(({ run, userFile }) => {
  const newStyle = '{"tests":"tdd","test_gate":"push","docs":"off"}\n';
  fs.writeFileSync(userFile, newStyle);
  assert.equal(run('line').stdout, 'workflow: tests=tdd test_gate=push docs=off\n');
  assert.equal(run('show').status, 0);
  assert.equal(fs.readFileSync(userFile, 'utf8'), newStyle);
  fs.writeFileSync(userFile, '{"tests":"first","test_end":"on"}\n');
  assert.equal(run('set', 'docs=off').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'first', test_end: 'on', docs: 'off' });
}));

test('migration leaves unknown and invalid entries as they are', withSandbox(({ run, userFile }) => {
  writeSettings(userFile, { tests: 'scoped', mood: 'x', full_suite: 'sometimes', docs: 'off' });
  assert.equal(run('show').status, 0);
  assert.deepEqual(readJson(userFile), { test_each_task: 'on', test_end: 'off', docs: 'off', full_suite: 'sometimes', mood: 'x' });
}));

test('show rewrites the user file and the project file without the old keys', withSandbox(({ run, userFile, projectFile }) => {
  writeSettings(userFile, { tests: 'full', docs: 'off' });
  writeSettings(projectFile, { full_suite: 'push', test_writing: 'off', review_always: ['a/*'] });
  const result = run('show', '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.includes('ignoring'), false, result.stderr);
  assert.deepEqual(readJson(userFile), { test_each_task: 'on', test_end: 'on', test_scope: 'all', docs: 'off' });
  assert.deepEqual(readJson(projectFile), { tests: 'off', test_gate: 'push', review_always: ['a/*'] });
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.test_gate, { value: 'push', source: 'project' });
  assert.deepEqual(parsed.test_end, { value: 'on', source: 'user' });
  assert.deepEqual(fs.readdirSync(path.dirname(userFile)), ['workflow.json']);
}));

test('line does not list the old keys as ignored', withSandbox(({ run, userFile }) => {
  writeSettings(userFile, { tests: 'scoped', full_suite: 'commit', test_writing: 'on' });
  const result = run('line');
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'workflow: test_each_task=on test_end=off test_gate=commit\n');
}));

test('a set of an unrelated key over an old file writes the migrated file', withSandbox(({ run, userFile }) => {
  writeSettings(userFile, { tests: 'end', full_suite: 'commit', docs: 'off' });
  assert.equal(run('set', 'push=never').status, 0);
  assert.deepEqual(readJson(userFile), {
    tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'all', test_gate: 'commit', docs: 'off', push: 'never',
  });
}));

test('a preset and an area write over an old file without its old keys', withSandbox(({ run, userFile }) => {
  writeSettings(userFile, { tests: 'scoped', full_suite: 'push', test_writing: 'off', docs: 'off' });
  assert.equal(run('area', 'git=prototype').status, 0);
  assert.deepEqual(readJson(userFile), { tests: 'off', test_each_task: 'on', test_end: 'off', test_gate: 'push', docs: 'off', ...AREA_LEVELS.git.prototype });
  assert.equal(run('preset', 'balanced').status, 0);
  assert.equal(Object.hasOwn(readJson(userFile), 'full_suite'), false);
  assert.equal(Object.hasOwn(readJson(userFile), 'test_writing'), false);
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

test('values lists every key with its allowed values and default, then every area level and the presets', withSandbox(({ run }) => {
  const result = run('values');
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 21 + 1 + AREA_NAMES.length * LEVEL_NAMES.length + 1);
  // every key lists its values most detailed, safest and most time-consuming first
  const expectedOrder = {
    clarify: 'thorough|normal|blockers|off', plan: 'full|brief|off', requirements: 'full|light|off', tasks: 'files|list|off', deadline: 'ask|off',
    implement: 'on|off', tests: 'tdd|first|after|off', test_each_task: 'on|off', test_end: 'on|off', test_scope: 'all|related',
    test_gate: 'commit|push|off',
    review: 'strict|agent|sized|self|off', review_small: '40|80|150', review_at: 'task|auto|end|push', review_push: 'agent|off',
    commit: 'ask|auto|off', push: 'never|ask|auto', docs: 'on|off', report: 'full|brief', ci: 'github-actions|off', flow: 'per-task|batch',
  };
  for (const [key, order] of Object.entries(expectedOrder)) assert.ok(lines.includes(`${key}: ${order} (default ${DEFAULTS[key]})`), `${key}: ${order}`);
  for (const areaName of AREA_NAMES) {
    for (const levelName of LEVEL_NAMES) {
      const pairs = Object.entries(AREA_LEVELS[areaName][levelName]).map(([key, value]) => `${key}=${value}`).join(' ');
      assert.ok(lines.includes(`area ${areaName} ${levelName}: ${pairs}`), `area ${areaName} ${levelName}`);
    }
  }
  assert.equal(lines.at(-1), 'presets: strict|effective|tdd|balanced|autonomous|efficient|prototype (a level name: that level in every area, plus implement=on; tdd: balanced with tests=tdd test_end=on; autonomous: balanced with clarify=blockers)');
  assert.ok(lines.some((line) => line.startsWith('review_always: list of globs, project file only (set review_always=<glob>,<glob> --project;')));
  assert.equal(lines[0], 'clarify: thorough|normal|blockers|off (default normal)');
  assert.ok(lines.includes('flow: per-task|batch (default per-task)'));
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

test('reset follows a symlinked settings file and removes its target', withSandbox(({ t, run, userFile, sandboxDir }) => {
  const realFile = path.join(sandboxDir, 'real-workflow.json');
  fs.writeFileSync(realFile, '{"docs":"off"}\n');
  try {
    fs.symlinkSync(realFile, userFile, 'file');
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip(`no symbolic links here (${error.code})`);
      return;
    }
    throw error;
  }
  assert.equal(run('reset').status, 0);
  assert.equal(fs.existsSync(realFile), false);
  assert.equal(fs.existsSync(`${realFile}.lock`), false);
  assert.equal(run('line').stdout, 'workflow: defaults\n');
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
  assert.deepEqual(parsed.tests, { value: 'after', source: 'default' });
  assert.deepEqual(parsed.docs, { value: 'on', source: 'default' });
  assert.deepEqual(parsed.push, { value: 'never', source: 'user' });
}));

test('a "__proto__" entry in the file survives a set round trip', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"__proto__":"x","docs":"off"}\n');
  assert.equal(run('set', 'tests=first').status, 0);
  const written = fs.readFileSync(userFile, 'utf8');
  assert.ok(written.includes('"__proto__": "x"'), written);
  assert.equal(Object.hasOwn(JSON.parse(written), '__proto__'), true);
}));

test('every preset names every ceremony key and never ci, flow or deadline', () => {
  const ceremonyKeys = Object.keys(DEFAULTS).filter((key) => !['ci', 'flow', 'deadline'].includes(key));
  assert.equal(ceremonyKeys.length, 18);
  for (const values of Object.values(PRESET_VALUES)) assert.deepEqual(Object.keys(values), ceremonyKeys);
});

const NEW_KEY_VALUES = {
  review: ['off', 'self', 'sized', 'agent', 'strict'],
  review_small: ['40', '80', '150'],
  review_push: ['off', 'agent'],
};
for (const [key, allowedValues] of Object.entries(NEW_KEY_VALUES)) {
  test(`${key} takes every allowed value through set, show and line, and refuses others`, withSandbox(({ run, userFile }) => {
    for (const value of allowedValues) {
      assert.equal(run('set', `${key}=${value}`).status, 0);
      assert.deepEqual(readJson(userFile), { [key]: value });
      assert.equal(effective(run)[key], value);
      assert.ok(run('show').stdout.split('\n').includes(`${key}=${value} (user)`));
      assert.ok(run('line').stdout.includes(` ${key}=${value}`));
    }
    const bad = run('set', `${key}=100`);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, new RegExp(`invalid value "100" for ${key}`));
  }));
}

test('line shows review, review_small, review_at, review_push in that order', withSandbox(({ run }) => {
  assert.equal(run('set', 'review_push=off', 'review_at=end', 'review=agent', 'review_small=150').status, 0);
  assert.match(run('line').stdout, / review=agent review_small=150 review_at=end review_push=off/);
}));

const REVIEW_ALWAYS_BAD_LISTS = {
  'an empty list': [],
  'a text instead of a list': 'docs/*',
  'an empty glob': ['a', ''],
  'a number entry': ['a', 5],
  'more than 50 globs': Array.from({ length: 51 }, (_, index) => `g${index}`),
  'a glob over 200 characters': ['a'.repeat(201)],
  'a backslash': ['docs\\*.md'],
  'a control character': ['a\u0007b'],
};

test('review_always: set --project writes the list, keeps case, and an empty value removes it', withSandbox(({ run, userFile, projectFile }) => {
  assert.equal(run('set', 'review_always=docs/**/*.md,*.cfg', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), { review_always: ['docs/**/*.md', '*.cfg'] });
  assert.equal(run('set', 'review_always=Docs/*.MD, x ', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), { review_always: ['Docs/*.MD', 'x'] });
  assert.equal(run('set', 'review_always=', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), {});
  assert.equal(fs.existsSync(userFile), false);
}));

test('review_always: without --project it is refused and nothing is written', withSandbox(({ run, userFile }) => {
  const result = run('set', 'review_always=docs/*', 'tests=tdd');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /review_always is a project setting: add --project/);
  assert.equal(fs.existsSync(userFile), false);
}));

test('review_always: a bad glob in set is refused with the reason', withSandbox(({ run, projectFile }) => {
  const result = run('set', 'review_always=a,,b', '--project');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid glob "" in review_always/);
  assert.equal(fs.existsSync(projectFile), false);
}));

test('review_always: another set keeps a valid list untouched', withSandbox(({ run, projectFile }) => {
  assert.equal(run('set', 'review_always=a/*,b', '--project').status, 0);
  assert.equal(run('set', 'tests=tdd', 'review=agent', '--project').status, 0);
  assert.deepEqual(readJson(projectFile), { tests: 'tdd', review: 'agent', review_always: ['a/*', 'b'] });
  assert.equal(run('preset', 'efficient', '--project').status, 0);
  assert.deepEqual(readJson(projectFile).review_always, ['a/*', 'b']);
}));

test('review_always: show prints one extra line and the array in --json only when the project sets it', withSandbox(({ run }) => {
  assert.equal(run('show').stdout.includes('review_always'), false);
  assert.equal(Object.hasOwn(JSON.parse(run('show', '--json').stdout), 'review_always'), false);
  assert.equal(run('set', 'review_always=a/*,b', '--project').status, 0);
  const lines = run('show').stdout.trim().split('\n');
  assert.equal(lines.length, 22);
  assert.equal(lines.at(-1), 'review_always = 2 globs (project)');
  assert.deepEqual(JSON.parse(run('show', '--json').stdout).review_always, { value: ['a/*', 'b'], source: 'project' });
}));

test('review_always: line does not show a valid list, not even as an override', withSandbox(({ run }) => {
  const before = run('line').stdout;
  assert.equal(run('set', 'review_always=a/*', '--project').status, 0);
  assert.equal(run('line').stdout, before);
}));

for (const [label, list] of Object.entries(REVIEW_ALWAYS_BAD_LISTS)) {
  test(`review_always: ${label} in the project file is ignored and named`, withSandbox(({ run, projectFile }) => {
    fs.mkdirSync(path.dirname(projectFile), { recursive: true });
    fs.writeFileSync(projectFile, JSON.stringify({ review_always: list, docs: 'off' }));
    const line = run('line');
    assert.equal(line.status, 0);
    assert.match(line.stderr, /ignoring review_always/);
    assert.ok(line.stdout.endsWith(' (ignored: project file: review_always)\n'), line.stdout);
    assert.ok(line.stdout.includes(' docs=off'));
    assert.equal(Object.hasOwn(JSON.parse(run('show', '--json').stdout), 'review_always'), false);
  }));
}

test('review_always: in the user file it is always ignored and reported, and a set keeps it as it is', withSandbox(({ run, userFile }) => {
  fs.writeFileSync(userFile, '{"review_always":["a/*"]}\n');
  const line = run('line');
  assert.ok(line.stdout.endsWith(' (ignored: user file: review_always)\n'), line.stdout);
  assert.equal(run('show').stdout.includes('review_always'), false);
  assert.equal(run('set', 'docs=off').status, 0);
  assert.deepEqual(readJson(userFile), { docs: 'off', review_always: ['a/*'] });
}));

// ---- review-kind, in a scratch git repository (root = the sandbox's project folder) ----
// An empty file stands for the git config files (git on Windows rejects os.devNull there).
const EMPTY_GIT_CONFIG = path.join(SCRATCH_BASE, 'workflow-test-empty-gitconfig');
fs.mkdirSync(SCRATCH_BASE, { recursive: true });
fs.writeFileSync(EMPTY_GIT_CONFIG, '');
const GIT_ENV = {
  ...process.env,
  TZ: 'UTC',
  AGENTS_CONFIG_DIR: '',
  GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG,
  GIT_CONFIG_SYSTEM: EMPTY_GIT_CONFIG,
  GIT_CONFIG_NOSYSTEM: '1',
  // Git reads a global ignore file from $XDG_CONFIG_HOME/git/ignore whatever GIT_CONFIG_GLOBAL says.
  XDG_CONFIG_HOME: path.join(SCRATCH_BASE, 'workflow-test-no-xdg'),
};
const GIT_IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];

function git(workingDir, ...args) {
  const result = spawnSync('git', [...GIT_IDENTITY, ...args], { cwd: workingDir, encoding: 'utf8', env: GIT_ENV });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

const numberedLines = (count, label = 'line') => Array.from({ length: count }, (_, index) => `${label} ${index}\n`).join('');

function withRepo(testBody, { firstCommit = true } = {}) {
  return withSandbox((context) => {
    const { rootDir, configDir } = context;
    git(rootDir, 'init', '-q');
    const write = (relativePath, content) => {
      const fullPath = path.join(rootDir, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content);
    };
    const commitAll = (message) => {
      git(rootDir, 'add', '-A');
      git(rootDir, 'commit', '-q', '-m', message);
      return git(rootDir, 'rev-parse', 'HEAD').slice(0, 7);
    };
    if (firstCommit) {
      write('README.md', 'hello\n');
      commitAll('first');
    }
    const kind = (...args) => spawnSync(process.execPath, [SCRIPT_PATH, 'review-kind', ...args, '--config-dir', configDir, '--root', rootDir], {
      encoding: 'utf8',
      cwd: rootDir,
      env: GIT_ENV,
    });
    const kindText = (...args) => {
      const result = kind(...args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    testBody({ ...context, write, commitAll, kind, kindText });
  });
}

test('review-kind: no changes is none', withRepo(({ kindText }) => {
  assert.equal(kindText(), 'none: no changes\n');
}));

test('review-kind: a small low-risk change is self, with lines, files and the limit', withRepo(({ write, kindText }) => {
  write('a.txt', numberedLines(30));
  write('b.txt', numberedLines(4));
  assert.equal(kindText(), 'self: 34 changed lines in 2 files (limit 80), no risky path\n');
}));

test('review-kind: a large docs-only change is self, with the reason docs only', withRepo(({ write, kindText }) => {
  write('README.md', numberedLines(200));
  write('docs/notes.md', numberedLines(5));
  assert.equal(kindText(), 'self: docs only, 206 changed lines in 2 files (limit 80)\n');
  assert.equal(JSON.parse(kindText('--json')).kind, 'self');
}));

test('review-kind: a large code file under docs/ is not a docs change', withRepo(({ write, kindText }) => {
  write('docs/conf.py', numberedLines(200));
  assert.match(kindText(), /^agent: 200 changed lines in 1 file/);
}));

test('review-kind: a large change in the project folder is not a docs change', withRepo(({ write, kindText }) => {
  write('.agents/project/CONVENTIONS.md', numberedLines(100));
  assert.match(kindText(), /^agent: 100 changed lines in 1 file/);
}));

test('review-kind: a large change in a rules folder is not a docs change', withRepo(({ write, kindText }) => {
  write('docs/guide.md', numberedLines(100));
  write('core/rules/extra.md', numberedLines(10));
  assert.match(kindText(), /^agent: 110 changed lines in 2 files/);
}));

test('review-kind: a docs change next to a code file is judged by size', withRepo(({ write, kindText }) => {
  write('README.md', numberedLines(100));
  write('tool.js', 'x\n');
  assert.equal(kindText(), 'agent: 102 changed lines in 2 files (limit 80)\n');
}));

test('review-kind: --range lists a large docs-only commit for the push review', withRepo(({ rootDir, write, commitAll, kindText }) => {
  const first = git(rootDir, 'rev-parse', 'HEAD');
  write('README.md', numberedLines(300));
  const docsCommit = commitAll('docs');
  assert.equal(kindText('--range', `${first}..HEAD`), [
    `${docsCommit} self: docs only, 301 changed lines in 1 file (limit 80)`,
    `push review: 1 of 1 commits had only a self-review: ${docsCommit}`,
  ].join('\n') + '\n');
}));

test('review-kind: a large change is agent', withRepo(({ write, kindText }) => {
  for (const [name, count] of [['a.txt', 100], ['b.txt', 50], ['c.txt', 40], ['d.txt', 20], ['e.txt', 2]]) write(name, numberedLines(count));
  assert.equal(kindText(), 'agent: 212 changed lines in 5 files (limit 80)\n');
}));

const RISKY_CASES = [
  ['core/hooks/cc/pre-bash.js', 'guard and hook code'],
  ['core/policy/rules.json', 'guard and hook code'],
  ['src/AuthService.cs', 'guard and hook code'],
  ['src/token-store.js', 'guard and hook code'],
  ['src/JWTToken.cs', 'guard and hook code'],
  ['src/CSRFToken.ts', 'guard and hook code'],
  ['src/authorize.ts', 'guard and hook code'],
  ['src/Authenticator.cs', 'guard and hook code'],
  ['src/unauthorized.js', 'guard and hook code'],
  ['scripts/deployer.rb', 'deploy and CI'],
  ['tools/Install-Things.ps1', 'installer'],
  ['bootstrap.sh', 'installer'],
  ['installer/files.txt', 'installer'],
  ['db/migrations/001.txt', 'migration'],
  ['schema.SQL', 'migration'],
  ['.github/workflows/ci.yml', 'deploy and CI'],
  ['scripts/deploy-prod.sh', 'deploy and CI'],
  ['release.config.js', 'deploy and CI'],
  ['CLAUDE.md', 'agent instructions'],
  ['AGENTS.md', 'agent instructions'],
  ['.claude/rules/a.md', 'agent instructions'],
  ['.github/copilot-instructions.md', 'agent instructions'],
  ['core/skills/x/SKILL.md', 'agent instructions'],
  ['docs/security.md', 'guard and hook code'],
  ['src/Token.cs', 'guard and hook code'],
  ['tests/guard.test.js', 'guard and hook code'],
  ['app/Dockerfile', 'deploy and CI'],
  ['docker-compose.yml', 'deploy and CI'],
  ['infra/main.tf', 'deploy and CI'],
  ['web/package-lock.json', 'dependency lock'],
  ['pnpm-lock.yaml', 'dependency lock'],
  ['yarn.lock', 'dependency lock'],
  ['uv.lock', 'dependency lock'],
  ['Cargo.lock', 'dependency lock'],
  ['packages.lock.json', 'dependency lock'],
  ['Directory.Packages.props', 'dependency lock'],
  ['go.sum', 'dependency lock'],
  ['src/auth/login.txt', 'guard and hook code'],
  ['config/Security/x.txt', 'guard and hook code'],
  ['app/secrets/x.txt', 'guard and hook code'],
  ['app/secret/x.txt', 'guard and hook code'],
  ['app/permissions/x.txt', 'guard and hook code'],
  ['app/guards/x.txt', 'guard and hook code'],
  ['.husky/pre-commit', 'guard and hook code'],
  ['.githooks/pre-push', 'guard and hook code'],
  ['clients/claude/files/hooks.json', 'guard and hook code'],
  ['ci/pre-hook.yaml', 'guard and hook code'],
  ['conf/git-hooks.toml', 'guard and hook code'],
  ['clients/claude/files/settings.json', 'agent and permission config'],
  ['.claude/settings.local.json', 'agent and permission config'],
  ['opencode.json', 'agent and permission config'],
  ['clients/opencode/files/opencode.jsonc', 'agent and permission config'],
  ['.codex/config.toml', 'agent and permission config'],
  ['.copilot/config.toml', 'agent and permission config'],
  ['clients/codex/files/config.toml', 'agent and permission config'],
  ['.gitlab-ci.yml', 'deploy and CI'],
  ['azure-pipelines.yml', 'deploy and CI'],
  ['ci/Jenkinsfile', 'deploy and CI'],
  ['package.json', 'dependency manifest'],
  ['requirements.txt', 'dependency manifest'],
  ['api/requirements-dev.txt', 'dependency manifest'],
  ['pyproject.toml', 'dependency manifest'],
  ['Pipfile', 'dependency manifest'],
  ['go.mod', 'dependency manifest'],
  ['Cargo.toml', 'dependency manifest'],
  ['src/App/App.csproj', 'dependency manifest'],
  ['src/Lib/Lib.fsproj', 'dependency manifest'],
  ['src/Old/Old.vbproj', 'dependency manifest'],
  ['Directory.Build.props', 'dependency manifest'],
  ['Gemfile', 'dependency manifest'],
  ['composer.json', 'dependency manifest'],
];
for (const [riskyPath, label] of RISKY_CASES) {
  test(`review-kind: ${riskyPath} is a risky path (${label})`, withRepo(({ write, kindText }) => {
    write(riskyPath, 'x\n');
    assert.equal(kindText(), `agent: risky path ${riskyPath} (${label})\n`);
  }));
}

test('review-kind: a file name that only holds a risky word inside another word is not risky', withRepo(({ write, kindText }) => {
  for (const name of ['authors.md', 'src/tokenizer.js', 'src/Author.cs', 'src/secretary.ts', 'Release-notes.md', 'docs/deployment-notes.txt']) write(name, 'x\n');
  assert.match(kindText(), /^self: 6 changed lines in 6 files \(limit 80\), no risky path\n$/);
}));

test('review-kind: a path that only looks close is not risky', withRepo(({ write, kindText }) => {
  write('src/hookshot/readme.txt', 'x\n');
  write('notes/installation.md', 'x\n');
  write('src/migrate.js', 'x\n');
  assert.match(kindText(), /^self: 3 changed lines in 3 files \(limit 80\), no risky path\n$/);
}));

test('review-kind: several risky paths name the first and count the rest', withRepo(({ write, kindText }) => {
  write('a/guard.js', 'x\n');
  write('b/yarn.lock', 'x\n');
  write('c/main.tf', 'x\n');
  assert.equal(kindText(), 'agent: risky path a/guard.js (guard and hook code) +2 more\n');
}));

test('review-kind: a risky path wins over a small size, also for a tracked file edited later', withRepo(({ write, commitAll, kindText }) => {
  write('hooks/run.js', 'one\n');
  commitAll('hook');
  write('hooks/run.js', 'one\ntwo\n');
  assert.equal(kindText(), 'agent: risky path hooks/run.js (guard and hook code)\n');
}));

test('review-kind: review_always globs of the project file add risky paths (project list)', withRepo(({ run, write, commitAll, kindText }) => {
  assert.equal(run('set', 'review_always=docs/**/*.md,*.cfg,v?.txt', '--project').status, 0);
  commitAll('project settings');
  assert.equal(kindText(), 'none: no changes\n');
  write('docs/a/b.md', 'x\n');
  assert.equal(kindText(), 'agent: risky path docs/a/b.md (project list)\n');
}));

test('review-kind: * stays in one segment, ? is one character, ** crosses folders, case is ignored', withRepo(({ run, write, commitAll, kindText }) => {
  assert.equal(run('set', 'review_always=*.cfg,v?.txt,docs/**/*.md', '--project').status, 0);
  commitAll('project settings');
  write('sub/x.cfg', 'x\n');
  write('v10.txt', 'x\n');
  assert.match(kindText(), /^self: /, 'sub/x.cfg (segment) and v10.txt (two characters) do not match');
  write('A.CFG', 'x\n');
  assert.equal(kindText(), 'agent: risky path A.CFG (project list)\n');
  write('v1.txt', 'x\n');
  write('docs/a/b/c.md', 'x\n');
  write('docs/top.md', 'x\n');
  assert.equal(kindText(), 'agent: risky path A.CFG (project list) +3 more\n');
}));

test('review-kind: staged, unstaged and untracked changes all count, an untracked file by its lines', withRepo(({ rootDir, write, kindText }) => {
  write('README.md', 'hello\nmore\nmore2\n');
  write('staged.txt', numberedLines(5));
  git(rootDir, 'add', 'staged.txt');
  write('untracked.txt', 'no final newline');
  assert.equal(kindText(), 'self: 8 changed lines in 3 files (limit 80), no risky path\n');
}));

test('review-kind: an ignored file is not counted', withRepo(({ write, commitAll, kindText }) => {
  write('.gitignore', 'out/\n');
  commitAll('ignore');
  write('out/big.txt', numberedLines(500));
  assert.equal(kindText(), 'none: no changes\n');
}));

test('review-kind: a binary file counts 0 lines and is named', withRepo(({ write, commitAll, kindText }) => {
  write('img.bin', Buffer.from([0, 1, 2, 3]));
  assert.equal(kindText(), 'self: 0 changed lines in 1 file (limit 80), no risky path, binary (0 lines): img.bin\n');
  commitAll('binary');
  write('img.bin', Buffer.from([0, 9, 9, 9, 9]));
  assert.equal(kindText(), 'self: 0 changed lines in 1 file (limit 80), no risky path, binary (0 lines): img.bin\n');
}));

test('review-kind: review=off, self, agent and strict decide without looking at the diff', withRepo(({ run, write, kindText }) => {
  write('hooks/guard.js', numberedLines(500));
  const expected = { off: 'off: review=off', self: 'self: review=self', agent: 'agent: review=agent', strict: 'agent: review=strict' };
  for (const [review, text] of Object.entries(expected)) {
    assert.equal(run('set', `review=${review}`).status, 0);
    assert.equal(kindText(), `${text}\n`);
  }
}));

test('review-kind: no changes is none whatever the review setting', withRepo(({ run, kindText }) => {
  assert.equal(run('set', 'review=off').status, 0);
  assert.equal(kindText(), 'none: no changes\n');
}));

for (const limit of ['40', '80', '150']) {
  test(`review-kind: review_small=${limit}: exactly ${limit} lines is self, one more is agent`, withRepo(({ run, write, kindText }) => {
    assert.equal(run('set', `review_small=${limit}`).status, 0);
    write('a.txt', numberedLines(Number(limit)));
    assert.equal(kindText(), `self: ${limit} changed lines in 1 file (limit ${limit}), no risky path\n`);
    write('a.txt', numberedLines(Number(limit) + 1));
    assert.equal(kindText(), `agent: ${Number(limit) + 1} changed lines in 1 file (limit ${limit})\n`);
  }));
}

test('review-kind: added and deleted lines both count', withRepo(({ write, commitAll, kindText }) => {
  write('a.txt', numberedLines(60));
  commitAll('a');
  write('a.txt', numberedLines(30, 'new'));
  assert.equal(kindText(), 'agent: 90 changed lines in 1 file (limit 80)\n');
}));

test('review-kind: --base compares the working tree with that ref', withRepo(({ write, commitAll, kindText }) => {
  write('big.txt', numberedLines(100));
  commitAll('big');
  assert.equal(kindText(), 'none: no changes\n');
  assert.equal(kindText('--base', 'HEAD~1'), 'agent: 100 changed lines in 1 file (limit 80)\n');
  write('extra.txt', 'x\n');
  assert.equal(kindText('--base', 'HEAD~1'), 'agent: 101 changed lines in 2 files (limit 80)\n');
}));

// A small, a large and a risky commit on top of the first one; returns the first commit and the three short shas.
function threeCommits({ rootDir, write, commitAll }) {
  const first = git(rootDir, 'rev-parse', 'HEAD');
  write('small.txt', numberedLines(3));
  const small = commitAll('small');
  write('large.txt', numberedLines(100));
  const large = commitAll('large');
  write('hooks/guard.js', 'x\n');
  const risky = commitAll('risky');
  return { first, small, large, risky };
}

test('review-kind: --range judges each commit and sums up the push review', withRepo((context) => {
  const { first, small, large, risky } = threeCommits(context);
  assert.equal(context.kindText('--range', `${first}..HEAD`), [
    `${small} self: 3 changed lines in 1 file (limit 80), no risky path`,
    `${large} agent: 100 changed lines in 1 file (limit 80)`,
    `${risky} agent: risky path hooks/guard.js (guard and hook code)`,
    `push review: 1 of 3 commits had only a self-review: ${small}`,
  ].join('\n') + '\n');
}));

test('review-kind: --range with nothing small says nothing to review', withRepo((context) => {
  const { rootDir, write, commitAll, kindText } = context;
  const first = git(rootDir, 'rev-parse', 'HEAD');
  write('large.txt', numberedLines(100));
  const large = commitAll('large');
  assert.equal(kindText('--range', `${first}..HEAD`), `${large} agent: 100 changed lines in 1 file (limit 80)\npush review: nothing to review\n`);
  assert.equal(kindText('--range', 'HEAD..HEAD'), 'push review: nothing to review\n');
}));

test('review-kind: --range with review_push=off still prints the commits, then says off', withRepo((context) => {
  const { first, small, large, risky } = threeCommits(context);
  assert.equal(context.run('set', 'review_push=off').status, 0);
  const lines = context.kindText('--range', `${first}..HEAD`).trim().split('\n');
  assert.equal(lines.length, 4);
  assert.ok(lines[0].startsWith(`${small} self: `));
  assert.ok(lines[1].startsWith(`${large} agent: `));
  assert.ok(lines[2].startsWith(`${risky} agent: `));
  assert.equal(lines[3], 'push review: off (review_push=off)');
  assert.equal(JSON.parse(context.kindText('--range', `${first}..HEAD`, '--json')).push_review, null);
}));

test('review-kind: --range with review=self counts every commit as self-reviewed, with review=off none', withRepo((context) => {
  const { first, small, large, risky } = threeCommits(context);
  assert.equal(context.run('set', 'review=self').status, 0);
  assert.match(context.kindText('--range', `${first}..HEAD`), new RegExp(`push review: 3 of 3 commits had only a self-review: ${small} ${large} ${risky}\n$`));
  assert.equal(context.run('set', 'review=off').status, 0);
  assert.match(context.kindText('--range', `${first}..HEAD`), /\npush review: nothing to review\n$/);
}));

test('review-kind: an empty commit is none and not counted for the push review', withRepo((context) => {
  const { rootDir, kindText } = context;
  const first = git(rootDir, 'rev-parse', 'HEAD');
  git(rootDir, 'commit', '-q', '--allow-empty', '-m', 'empty');
  const empty = git(rootDir, 'rev-parse', 'HEAD').slice(0, 7);
  assert.equal(kindText('--range', `${first}..HEAD`), `${empty} none: no changes\npush review: nothing to review\n`);
}));

test('review-kind: --json for the working tree has kind, reason, lines, files, limit and risky', withRepo(({ write, kindText }) => {
  write('a.txt', numberedLines(3));
  assert.deepEqual(JSON.parse(kindText('--json')), {
    kind: 'self', reason: '3 changed lines in 1 file (limit 80), no risky path', lines: 3, files: 1, limit: 80, risky: [],
  });
  write('hooks/x.js', 'x\n');
  assert.deepEqual(JSON.parse(kindText('--json')), {
    kind: 'agent',
    reason: 'risky path hooks/x.js (guard and hook code)',
    lines: 4,
    files: 2,
    limit: 80,
    risky: [{ path: 'hooks/x.js', label: 'guard and hook code' }],
  });
}));

test('review-kind: --json limit is null when review does not depend on size', withRepo(({ run, write, kindText }) => {
  assert.equal(run('set', 'review=agent').status, 0);
  write('a.txt', 'x\n');
  const parsed = JSON.parse(kindText('--json'));
  assert.equal(parsed.kind, 'agent');
  assert.equal(parsed.limit, null);
}));

test('review-kind: --range counts a binary file as 0 lines, also when it is the first record of the commit', withRepo((context) => {
  const { first } = { first: git(context.rootDir, 'rev-parse', 'HEAD').slice(0, 7) };
  context.write('a.png', Buffer.from([0, 1, 2, 3, 0, 255]));
  context.write('z.js', numberedLines(100));
  const binary = context.commitAll('binary');
  const parsed = JSON.parse(context.kindText('--range', `${first}..HEAD`, '--json'));
  assert.deepEqual(parsed.commits.map((commit) => [commit.sha, commit.kind, commit.lines]), [[binary, 'agent', 100]]);
  assert.match(context.kindText('--range', `${first}..HEAD`), /binary \(0 lines\): a\.png/);
}));

test('review-kind: --json for a range has commits and push_review', withRepo((context) => {
  const { first, small, large, risky } = threeCommits(context);
  const parsed = JSON.parse(context.kindText('--range', `${first}..HEAD`, '--json'));
  assert.deepEqual(parsed.commits.map((commit) => [commit.sha, commit.kind]), [[small, 'self'], [large, 'agent'], [risky, 'agent']]);
  assert.deepEqual(parsed.commits[2].risky, [{ path: 'hooks/guard.js', label: 'guard and hook code' }]);
  assert.deepEqual(parsed.push_review, [small]);
  assert.equal(parsed.kind, 'agent');
  assert.equal(parsed.lines, 104);
  assert.equal(parsed.files, 3);
  assert.equal(parsed.limit, 80);
}));

test('review-kind changes nothing: no files in the repo or the config folder', withRepo(({ rootDir, configDir, write, kind }) => {
  write('a.txt', 'x\n');
  const before = git(rootDir, 'status', '--porcelain');
  assert.equal(kind().status, 0);
  assert.equal(git(rootDir, 'status', '--porcelain'), before);
  assert.deepEqual(fs.readdirSync(configDir), []);
}));

test('review-kind: usage errors exit 2', withRepo(({ kind, run }) => {
  assert.equal(kind('--base', 'HEAD', '--range', 'HEAD~1..HEAD').status, 2);
  assert.equal(kind('--range', '').status, 2);
  assert.equal(kind('--base', '').status, 2);
  assert.equal(kind('--range', 'a..b..c').status, 2);
  assert.equal(run('show', '--base', '').status, 2);
  assert.equal(run('line', '--range', '').status, 2);
  assert.equal(kind('--range', 'a...b').status, 2);
  assert.equal(kind('--range', '..HEAD').status, 2);
  assert.equal(kind('--base', '--output=x').status, 2);
  assert.equal(kind('--base').status, 2);
  assert.equal(kind('--project').status, 2);
  assert.equal(kind('extra').status, 2);
  for (const command of [['show'], ['line'], ['values'], ['reset'], ['preset', 'efficient'], ['set', 'docs=off']]) {
    assert.equal(run(...command, '--base', 'HEAD').status, 2, `${command[0]} --base`);
    assert.equal(run(...command, '--range', 'a..b').status, 2, `${command[0]} --range`);
  }
}));

test('review-kind: a git failure exits 1 with one line', withRepo(({ kind, configDir, sandboxDir }) => {
  const unknownRef = kind('--base', 'no-such-ref');
  assert.equal(unknownRef.status, 1);
  assert.match(unknownRef.stderr, /^workflow: git diff failed: .+\n$/);
  assert.equal(kind('--range', 'no-such-ref..HEAD').status, 1);
  const notRepo = path.join(sandboxDir, 'plain');
  fs.mkdirSync(notRepo);
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'review-kind', '--config-dir', configDir, '--root', notRepo], {
    encoding: 'utf8',
    cwd: sandboxDir,
    env: { ...GIT_ENV, GIT_CEILING_DIRECTORIES: path.dirname(sandboxDir) },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^workflow: git rev-parse failed: .+\n$/);
}));

test('review-kind: a 10-line change to a client settings file is agent', withRepo(({ write, kindText }) => {
  write('clients/claude/files/settings.json', numberedLines(10));
  assert.equal(kindText(), 'agent: risky path clients/claude/files/settings.json (agent and permission config)\n');
}));

test('review-kind: a repository with no commit compares with the empty tree', withRepo(({ rootDir, write, kindText }) => {
  assert.equal(kindText(), 'none: no changes\n');
  write('a.txt', numberedLines(3));
  assert.equal(kindText(), 'self: 3 changed lines in 1 file (limit 80), no risky path\n');
  git(rootDir, 'add', 'a.txt');
  assert.equal(kindText(), 'self: 3 changed lines in 1 file (limit 80), no risky path\n');
}, { firstCommit: false }));

test('review-kind: --range with one ref covers every commit reachable from it, the root commit included', withRepo((context) => {
  const root = git(context.rootDir, 'rev-parse', 'HEAD').slice(0, 7);
  const { small, large, risky } = threeCommits(context);
  assert.equal(context.kindText('--range', 'HEAD'), [
    `${root} self: docs only, 1 changed lines in 1 file (limit 80)`,
    `${small} self: 3 changed lines in 1 file (limit 80), no risky path`,
    `${large} agent: 100 changed lines in 1 file (limit 80)`,
    `${risky} agent: risky path hooks/guard.js (guard and hook code)`,
    `push review: 2 of 4 commits had only a self-review: ${root} ${small}`,
  ].join('\n') + '\n');
}));

test('review-kind: a long untracked file is counted in chunks', withRepo(({ write, kindText }) => {
  write('long.txt', numberedLines(20000));
  assert.equal(kindText(), 'agent: 20000 changed lines in 1 file (limit 80)\n');
}));

test('review-kind: a pure move counts 0 lines, a move with edits counts the edits', withRepo(({ rootDir, write, commitAll, kindText }) => {
  write('old dir/file.txt', numberedLines(10));
  commitAll('add');
  fs.mkdirSync(path.join(rootDir, 'new dir'));
  git(rootDir, 'mv', 'old dir/file.txt', 'new dir/file.txt');
  assert.equal(kindText(), 'self: 0 changed lines in 1 file (limit 80), no risky path\n');
  write('new dir/file.txt', `${numberedLines(9)}changed\n`);
  assert.equal(kindText(), 'self: 2 changed lines in 1 file (limit 80), no risky path\n');
}));

test('review-kind: a pure move in a commit counts 0 lines in --range', withRepo(({ rootDir, write, commitAll, kindText }) => {
  write('a.txt', numberedLines(10));
  const added = commitAll('add');
  git(rootDir, 'mv', 'a.txt', 'b.txt');
  const moved = commitAll('move');
  assert.equal(kindText('--range', `${added}..HEAD`), `${moved} self: 0 changed lines in 1 file (limit 80), no risky path\npush review: 1 of 1 commits had only a self-review: ${moved}\n`);
}));

test('review-kind: a rename is risky when its old or its new path is', withRepo(({ rootDir, write, commitAll, kindText }) => {
  write('hooks/a.js', numberedLines(10));
  write('plain/b.js', numberedLines(10, 'other'));
  commitAll('add');
  fs.mkdirSync(path.join(rootDir, 'moved'));
  git(rootDir, 'mv', 'hooks/a.js', 'moved/a.js');
  assert.equal(kindText(), 'agent: risky path hooks/a.js (guard and hook code)\n');
  git(rootDir, 'mv', 'plain/b.js', 'hooks/b.js');
  assert.match(kindText(), /^agent: risky path hooks\/[ab]\.js \(guard and hook code\) \+1 more\n$/);
}));

test('review-kind: paths with spaces and non-ASCII characters are read from tracked and untracked files', withRepo(({ write, commitAll, kindText }) => {
  write('dir with space/ä ü.txt', numberedLines(5));
  commitAll('add');
  write('dir with space/ä ü.txt', numberedLines(7));
  write('neu ö/ß file.txt', numberedLines(3));
  assert.equal(kindText(), 'self: 5 changed lines in 2 files (limit 80), no risky path\n');
  write('hooks/ä b.js', 'x\n');
  assert.equal(kindText(), 'agent: risky path hooks/ä b.js (guard and hook code)\n');
}));

test('review-kind: an untracked nested repository is one changed file, not read, and named', withRepo(({ rootDir, write, kindText }) => {
  write('nested/inner.txt', numberedLines(500));
  git(path.join(rootDir, 'nested'), 'init', '-q');
  const text = kindText();
  assert.match(text, /^self: 0 changed lines in 1 file \(limit 80\), no risky path, not read \(folder or link\): nested\/?\n$/, text);
}));

test('review-kind: an untracked link is one changed file, not read, and named', withRepo(({ t, rootDir, kindText }) => {
  try {
    fs.symlinkSync('README.md', path.join(rootDir, 'link.txt'));
  } catch (error) {
    // Windows without Developer Mode cannot create symlinks: report the test as skipped, not passed.
    if (error.code !== 'EPERM') throw error;
    t.skip(`no symbolic links here (${error.code})`);
    return;
  }
  assert.equal(kindText(), 'self: 0 changed lines in 1 file (limit 80), no risky path, not read (folder or link): link.txt\n');
}));

test('review_always: more than 4 ** in a glob is refused, repeated **/ means one', withRepo(({ run, write, commitAll, kindText }) => {
  const tooMany = run('set', 'review_always=**/**/**/**/**/x', '--project');
  assert.equal(tooMany.status, 1);
  assert.match(tooMany.stderr, /at most 4 "\*\*"/);
  assert.equal(run('set', 'review_always=**/**/**/zz.txt', '--project').status, 0);
  commitAll('project settings');
  write('zz.txt', 'x\n');
  assert.equal(kindText(), 'agent: risky path zz.txt (project list)\n');
  write('q/r/zz.txt', 'x\n');
  assert.equal(kindText(), 'agent: risky path q/r/zz.txt (project list) +1 more\n', 'the nested path comes first in git order');
}));

test('review_always: preset --project keeps an existing list', withSandbox(({ run, projectFile }) => {
  assert.equal(run('set', 'review_always=a/*', '--project').status, 0);
  assert.equal(run('preset', 'strict', '--project').status, 0);
  assert.deepEqual(readJson(projectFile).review_always, ['a/*']);
  assert.equal(readJson(projectFile).review, 'strict');
}));

// ---- review-kind: git calls, merges ----

function countGitCalls(tracePath) {
  const calls = fs.readFileSync(tracePath, 'utf8').split('\n').filter((line) => /built-in: git /.test(line));
  fs.rmSync(tracePath, { force: true });
  return calls;
}

test('review-kind: a push range costs the same few git calls for any number of commits', withRepo((context) => {
  const { rootDir, write, commitAll, configDir } = context;
  const first = git(rootDir, 'rev-parse', 'HEAD');
  for (let index = 0; index < 6; index += 1) {
    write(`f${index}.txt`, numberedLines(2));
    commitAll(`c${index}`);
  }
  const tracePath = path.join(rootDir, '..', `git-trace-${process.pid}.txt`);
  fs.rmSync(tracePath, { force: true });
  // No --root: the project root and the top level come from one git call.
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'review-kind', '--range', `${first}..HEAD`, '--config-dir', configDir], {
    encoding: 'utf8', cwd: rootDir, env: { ...GIT_ENV, GIT_TRACE: tracePath },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /push review: 6 of 6 commits had only a self-review: /);
  const gitCalls = countGitCalls(tracePath);
  assert.equal(gitCalls.length, 2, gitCalls.join('\n'));
}));

test('review-kind: the working tree costs three git calls without --root', withRepo((context) => {
  const { rootDir, write, configDir } = context;
  const tracePath = path.join(rootDir, '..', `git-trace-wt-${process.pid}.txt`);
  fs.rmSync(tracePath, { force: true });
  write('a.txt', numberedLines(2));
  const result = spawnSync(process.execPath, [SCRIPT_PATH, 'review-kind', '--config-dir', configDir], { encoding: 'utf8', cwd: rootDir, env: { ...GIT_ENV, GIT_TRACE: tracePath } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'self: 2 changed lines in 1 file (limit 80), no risky path\n');
  const gitCalls = countGitCalls(tracePath);
  assert.equal(gitCalls.length, 3, gitCalls.join('\n'));
}));

test('review-kind: a repository with no commit yet is judged against the empty tree', withRepo(({ write, kindText }) => {
  write('a.txt', numberedLines(5));
  assert.equal(kindText(), 'self: 5 changed lines in 1 file (limit 80), no risky path\n');
}, { firstCommit: false }));

test('review-kind: --range reads a root commit and a rename against their parents', withRepo((context) => {
  const { rootDir, write, commitAll, kindText } = context;
  write('old.txt', numberedLines(10));
  const added = commitAll('add');
  git(rootDir, 'mv', 'old.txt', 'new.txt');
  const moved = commitAll('move');
  const lines = kindText('--range', 'HEAD').trim().split('\n');
  assert.ok(lines[0].endsWith('self: docs only, 1 changed lines in 1 file (limit 80)'), lines[0]);
  assert.equal(lines[1], `${added} self: 10 changed lines in 1 file (limit 80), no risky path`);
  assert.equal(lines[2], `${moved} self: 0 changed lines in 1 file (limit 80), no risky path`);
}));

test('review-kind: a clean merge is not counted again', withRepo((context) => {
  const { rootDir, write, commitAll, kindText } = context;
  const first = git(rootDir, 'rev-parse', 'HEAD');
  const mainBranch = git(rootDir, 'rev-parse', '--abbrev-ref', 'HEAD');
  git(rootDir, 'checkout', '-q', '-b', 'side');
  write('hooks/h.js', 'x\n');
  const side = commitAll('side');
  git(rootDir, 'checkout', '-q', mainBranch);
  write('m.txt', numberedLines(3));
  const mainCommit = commitAll('main');
  git(rootDir, 'merge', '--no-ff', '-q', '-m', 'merge', 'side');
  const merge = git(rootDir, 'rev-parse', 'HEAD').slice(0, 7);
  const parsed = JSON.parse(kindText('--range', `${first}..HEAD`, '--json'));
  const bySha = Object.fromEntries(parsed.commits.map((commit) => [commit.sha, commit]));
  assert.equal(bySha[merge].kind, 'none', 'a clean merge changes nothing of its own');
  assert.equal(bySha[merge].files, 0);
  assert.equal(bySha[side].kind, 'agent');
  assert.equal(parsed.lines, 4, 'side 1 + main 3, the merge adds none');
  assert.deepEqual(parsed.risky, [{ path: 'hooks/h.js', label: 'guard and hook code' }]);
  assert.deepEqual(parsed.push_review, [mainCommit]);
}));

test('review-kind: a merge that resolves a conflict is judged on that file', withRepo((context) => {
  const { rootDir, write, commitAll, kindText } = context;
  const first = git(rootDir, 'rev-parse', 'HEAD');
  const mainBranch = git(rootDir, 'rev-parse', '--abbrev-ref', 'HEAD');
  git(rootDir, 'checkout', '-q', '-b', 'side');
  write('hooks/c.js', 'side\n');
  commitAll('side');
  git(rootDir, 'checkout', '-q', mainBranch);
  write('hooks/c.js', 'main\n');
  commitAll('main');
  const merged = spawnSync('git', [...GIT_IDENTITY, 'merge', '--no-ff', '-q', '-m', 'merge', 'side'], { cwd: rootDir, encoding: 'utf8', env: GIT_ENV });
  assert.notEqual(merged.status, 0, 'the merge must conflict');
  write('hooks/c.js', 'resolved\n');
  git(rootDir, 'add', '-A');
  git(rootDir, 'commit', '-q', '--no-edit');
  const merge = git(rootDir, 'rev-parse', 'HEAD').slice(0, 7);
  const parsed = JSON.parse(kindText('--range', `${first}..HEAD`, '--json'));
  const mergeEntry = parsed.commits.find((commit) => commit.sha === merge);
  assert.equal(mergeEntry.kind, 'agent');
  assert.deepEqual(mergeEntry.risky, [{ path: 'hooks/c.js', label: 'guard and hook code' }]);
}));

// ---- a linked worktree uses the main worktree's project folder when it has none of its own ----
function withLinkedWorktree(testBody) {
  return withRepo((context) => {
    const worktreeDir = path.join(context.sandboxDir, 'linked worktree');
    git(context.rootDir, 'worktree', 'add', '-q', worktreeDir, '-b', 'side');
    // No --root: the script finds the repository from its working folder, as in a real session.
    const lineIn = (workingDir) => spawnSync(process.execPath, [SCRIPT_PATH, 'line', '--config-dir', context.configDir], {
      encoding: 'utf8',
      cwd: workingDir,
      env: GIT_ENV,
    });
    testBody({ ...context, worktreeDir, lineIn });
  });
}

test("a linked worktree reads the main repository's untracked project settings", withLinkedWorktree(({ run, rootDir, worktreeDir, lineIn }) => {
  assert.equal(run('set', 'tests=first', '--project').status, 0);
  assert.equal(fs.existsSync(path.join(worktreeDir, '.agents')), false);
  assert.equal(lineIn(rootDir).stdout, 'workflow: tests=first (project overrides: tests)\n');
  assert.equal(lineIn(worktreeDir).stdout, 'workflow: tests=first (project overrides: tests)\n');
}));

test("a linked worktree's own project folder wins over the main repository's", withLinkedWorktree(({ run, worktreeDir, lineIn }) => {
  assert.equal(run('set', 'tests=tdd', '--project').status, 0);
  const ownFile = path.join(worktreeDir, '.agents', 'project', 'workflow.json');
  fs.mkdirSync(path.dirname(ownFile), { recursive: true });
  fs.writeFileSync(ownFile, '{"docs":"off"}\n');
  assert.equal(lineIn(worktreeDir).stdout, 'workflow: docs=off (project overrides: docs)\n');
}));

test('a linked worktree of a repository without a project folder reads none', withLinkedWorktree(({ worktreeDir, lineIn }) => {
  assert.equal(lineIn(worktreeDir).stdout, 'workflow: defaults\n');
}));

// ---- the workflow skill's level table and area table follow ALLOWED_VALUES and the area levels ----
const SKILL_PATH = path.join(path.dirname(SCRIPT_PATH), '..', 'skills', 'workflow', 'SKILL.md');
const COUNT_WORDS = { 16: 'Sixteen', 17: 'Seventeen', 18: 'Eighteen', 19: 'Nineteen', 20: 'Twenty', 21: 'Twenty-one' };

// The levels the skill's table lists per key: a key's first row names it, the rows below it have an empty key cell.
function skillSection(skill, heading) {
  const start = skill.indexOf(`## ${heading}\n`);
  assert.ok(start >= 0, `the skill has a "## ${heading}" section`);
  const end = skill.indexOf('\n## ', start + 1);
  return skill.slice(start, end < 0 ? undefined : end);
}

function skillLevelsByKey(skill) {
  const levelsByKey = {};
  let currentKey = null;
  for (const row of skillSection(skill, 'What each level means').split('\n').filter((line) => line.startsWith('| '))) {
    const [keyCell, levelCell] = row.split('|').slice(1, 3).map((cell) => cell.trim());
    if (keyCell !== '') currentKey = keyCell;
    if (currentKey === null) continue;
    levelsByKey[currentKey] ??= [];
    levelsByKey[currentKey].push(...levelCell.split(',').map((level) => level.trim()));
  }
  return levelsByKey;
}

test('the workflow skill names the setting count, every key with its levels, and the area table',withSandbox(({ run }) => {
  const skill = fs.readFileSync(SKILL_PATH, 'utf8').replace(/\r\n/g, '\n');
  // `values` prints "<key>: a|b|c (default x)" for every key.
  const allowed = Object.fromEntries(run('values').stdout.split('\n')
    .map((line) => line.match(/^(\w+): ([^ ]+) \(default .+\)$/))
    .filter(Boolean)
    .map(([, key, levels]) => [key, levels.split('|')]));
  const keys = Object.keys(DEFAULTS);
  assert.deepEqual(Object.keys(allowed).filter((key) => key !== 'review_always'), keys);
  assert.ok(skill.includes(`${COUNT_WORDS[keys.length]} settings`), `the skill's count word for ${keys.length} settings`);
  const levelsByKey = skillLevelsByKey(skill);
  for (const key of keys) {
    for (const level of allowed[key]) assert.ok(levelsByKey[key]?.includes(level), `skill table row for ${key}=${level}`);
    for (const level of levelsByKey[key]) assert.ok(allowed[key].includes(level), `skill table level ${key}=${level} is allowed`);
    assert.deepEqual(levelsByKey[key], allowed[key], `the skill lists ${key} in the order values gives`);
  }
  assert.match(skill, /most detailed, safest and most time-consuming first/, 'the skill states the ordering rule');
  // The area table: "| area | keys | effective | balanced | efficient | prototype |", values in the order of the keys.
  const areaRows = skillSection(skill, 'Strategies and areas').split('\n').filter((line) => line.startsWith('| '))
    .map((row) => row.split('|').slice(1, -1).map((cell) => cell.trim()));
  assert.deepEqual(areaRows[0], ['Area', 'Keys', ...LEVEL_NAMES]);
  assert.deepEqual(areaRows.slice(1).map((cells) => cells[0]), AREA_NAMES);
  for (const [areaName, keysCell, ...levelCells] of areaRows.slice(1)) {
    assert.equal(keysCell, Object.keys(AREA_LEVELS[areaName].balanced).join(', '), `keys of area ${areaName}`);
    LEVEL_NAMES.forEach((levelName, index) => {
      assert.equal(levelCells[index], Object.values(AREA_LEVELS[areaName][levelName]).join(', '), `area ${areaName} ${levelName}`);
    });
  }
  for (const name of REMOVED_PRESET_NAMES) {
    assert.ok(!skill.includes(`\`${name}\``), `the skill no longer names preset ${name}`);
  }
}));

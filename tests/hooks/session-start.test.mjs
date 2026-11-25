// hooks/cc/session-start.js: the workflow line it prints at session start (from scripts/workflow.mjs of the client's
// config dir, which here is the scratch render), that a broken settings file never breaks the session start and the
// hardware notice (pc-profile.json). It runs
// against the scratch render of every client (tests/support/rendered-clients.mjs) with TEMP in a scratch folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_CLIENTS, describeEachClient, hookEnvironment, makeScratchTemp } from '../support/rendered-clients.mjs';

const RUN_TIMEOUT_MS = 30000;

describeEachClient(ALL_CLIENTS, target => {
  const SESSION_START = path.join(target.treeDir, 'hooks', 'cc', 'session-start.js');
  const HOOK_TEMP = makeScratchTemp('session-start-temp');

  // session-start.js in a new git repository (workflow.mjs finds the project through git), with the render as the
  // client's config dir.
  function runSessionStart(projectFiles = {}, { seedCommit = false } = {}) {
    const projectDir = fs.mkdtempSync(path.join(HOOK_TEMP, 'project-'));
    const init = spawnSync('git', ['init', '-q', projectDir], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(init.status, 0, init.stderr);
    if (seedCommit) {
      fs.writeFileSync(path.join(projectDir, 'seed.txt'), 'seed\n');
      const commit = spawnSync('git', ['-C', projectDir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'add', '-A'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(commit.status, 0, commit.stderr);
      const made = spawnSync('git', ['-C', projectDir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'seed commit subject'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(made.status, 0, made.stderr);
    }
    for (const [name, text] of Object.entries(projectFiles)) {
      fs.mkdirSync(path.dirname(path.join(projectDir, name)), { recursive: true });
      fs.writeFileSync(path.join(projectDir, name), text);
    }
    const payload = JSON.stringify({ session_id: `start-${path.basename(projectDir)}`, cwd: projectDir, source: 'startup' });
    const environment = hookEnvironment(HOOK_TEMP, { [target.configDirEnv]: target.treeDir });
    return spawnSync(process.execPath, [SESSION_START], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: environment });
  }

  test('session-start keeps its git log lines when the git status is very long', () => {
    const manyFiles = Object.fromEntries(Array.from({ length: 120 }, (unused, index) => [`untracked-${index}.txt`, 'x']));
    const result = runSessionStart(manyFiles, { seedCommit: true });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^\$ git log --oneline -n 10$/m);
    assert.match(result.stdout, /seed commit subject/);
    assert.match(result.stdout, /\(\+\d+ more\)/);
    assert.ok(result.stdout.split('\n').length <= 61, 'the output stays short');
  });

  test('session-start writes no snapshot when git status fails, and one when it works', () => {
    const tempFolder = path.join(HOOK_TEMP, target.tempName);
    const snapshots = () => (fs.existsSync(tempFolder) ? fs.readdirSync(tempFolder).filter(name => name.endsWith('.snapshot')) : []);
    const before = snapshots().length;
    // a preload that makes only `git status --porcelain` (the snapshot's call) time out
    const preload = path.join(HOOK_TEMP, 'fail-status.cjs');
    fs.writeFileSync(preload, [
      `const proc = require(${JSON.stringify(path.join(target.treeDir, 'hooks', 'cc', 'proc.js'))});`,
      'const realRun = proc.run;',
      "proc.run = (command, args, options) => (args.includes('--porcelain') ? { status: -1, stdout: '', stderr: '', errorCode: 'ETIMEDOUT' } : realRun(command, args, options));",
    ].join('\n'));
    const projectDir = fs.mkdtempSync(path.join(HOOK_TEMP, 'project-'));
    assert.equal(spawnSync('git', ['init', '-q', projectDir], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS }).status, 0);
    const payload = JSON.stringify({ session_id: 'start-snapshot-fail', cwd: projectDir, source: 'startup' });
    const environment = hookEnvironment(HOOK_TEMP, { [target.configDirEnv]: target.treeDir });
    const failed = spawnSync(process.execPath, ['-r', preload, SESSION_START], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: environment });
    assert.equal(failed.status, 0, failed.stderr);
    assert.equal(snapshots().length, before, 'no snapshot after a failed status');
    const worked = spawnSync(process.execPath, [SESSION_START], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: environment });
    assert.equal(worked.status, 0, worked.stderr);
    assert.equal(snapshots().length, before + 1, 'a snapshot after a working status');
  });

  test('session-start prints the workflow line', () => {
    const result = runSessionStart();
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.split('\n');
    assert.match(lines[0], /^now \d{4}-\d\d-\d\d/);
    const workflow = lines.find(line => line.startsWith('workflow: '));
    assert.ok(workflow, result.stdout);
    assert.match(workflow, /\bclarify=\w+ .*\breview=\w+/);
  });

  test('session-start shows a project override in the workflow line', () => {
    const result = runSessionStart({ '.agents/project/workflow.json': JSON.stringify({ review: 'strict' }) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^workflow: .*\breview=strict\b.*\(project overrides: review\)$/m);
  });

  test('session-start shows ignored project settings in the workflow line', () => {
    const result = runSessionStart({ '.agents/project/workflow.json': JSON.stringify({ review: 'strict', mood: 'x' }) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^workflow: .*\(project overrides: review\) \(ignored: project file: mood\)$/m);
  });

  test('session-start still prints the workflow line, without overrides, when the project settings file is broken', () => {
    const result = runSessionStart({ '.agents/project/workflow.json': '{not json' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^now \d{4}-\d\d-\d\d/);
    assert.match(result.stdout, /^workflow: clarify=\w+/m);
    assert.doesNotMatch(result.stdout, /project overrides/);
  });

  const TASK_INDEX = '.agents/project/tasks/index.json';

  test('session-start prints the project resume task from the task index', () => {
    const index = {
      resume_task_id: 'T-2', resume_label: 'next task',
      tasks: [{ task_id: 'T-1', title: 'First', status: 'done' }, { task_id: 'T-2', title: 'Second thing', status: 'todo' }],
    };
    const result = runSessionStart({ [TASK_INDEX]: JSON.stringify(index) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^project tasks, resume \(next task\): T-2 Second thing$/m);
  });

  test('session-start says when every project task is done', () => {
    const result = runSessionStart({ [TASK_INDEX]: JSON.stringify({ resume_task_id: null, resume_label: 'all done', tasks: [] }) });
    assert.match(result.stdout, /^project tasks: all done$/m);
  });

  test('session-start prints no task line without an index and ignores a broken one', () => {
    assert.doesNotMatch(runSessionStart().stdout, /project tasks/);
    const broken = runSessionStart({ [TASK_INDEX]: '{not json' });
    assert.equal(broken.status, 0, broken.stderr);
    assert.doesNotMatch(broken.stdout, /project tasks/);
    assert.match(broken.stdout, /^workflow: clarify=\w+/m);
  });

  test('session-start prints no task line when resume_task_id is not a string, or the index is over 1 MB', () => {
    const notString = runSessionStart({ [TASK_INDEX]: JSON.stringify({ resume_task_id: 7, resume_label: 'next task', tasks: [] }) });
    assert.equal(notString.status, 0, notString.stderr);
    assert.doesNotMatch(notString.stdout, /project tasks/);
    const padding = 'x'.repeat(1024 * 1024 + 10);
    const huge = runSessionStart({ [TASK_INDEX]: JSON.stringify({ resume_task_id: 'T-1', resume_label: 'next task', tasks: [], padding }) });
    assert.equal(huge.status, 0, huge.stderr);
    assert.doesNotMatch(huge.stdout, /project tasks/);
  });

  test('session-start turns line breaks in the resume title and label into spaces', () => {
    const index = {
      resume_task_id: 'T-1', resume_label: 'next\r\ntask',
      tasks: [{ task_id: 'T-1', title: 'Line one\nforged: line two', status: 'todo' }],
    };
    const result = runSessionStart({ [TASK_INDEX]: JSON.stringify(index) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^project tasks, resume \(next {2}task\): T-1 Line one forged: line two$/m);
    const done = runSessionStart({ [TASK_INDEX]: JSON.stringify({ resume_task_id: null, resume_label: 'all\ndone', tasks: [] }) });
    assert.match(done.stdout, /^project tasks: all done$/m);
  });

  // The hardware notice: pc-profile.json in a config dir of its own (the render's must stay as it is), outside any git repo.
  function runHardwareNotice(profile) {
    const configDir = fs.mkdtempSync(path.join(HOOK_TEMP, 'config-'));
    if (profile) fs.writeFileSync(path.join(configDir, 'pc-profile.json'), JSON.stringify(profile));
    const payload = JSON.stringify({ source: 'startup', cwd: configDir });
    const environment = hookEnvironment(HOOK_TEMP, { [target.configDirEnv]: configDir });
    return spawnSync(process.execPath, [SESSION_START], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: environment });
  }

  test('session-start: says when the hardware differs from pc-profile.json', () => {
    assert.match(runHardwareNotice({ threads: os.cpus().length + 4, ramGb: 1 }).stdout, /hardware changed since the last install/);
  });

  test('session-start: silent when the hardware matches', () => {
    assert.doesNotMatch(runHardwareNotice({ threads: os.cpus().length, ramGb: Math.round(os.totalmem() / 1024 ** 3) }).stdout, /hardware changed|pc-profile/);
  });

  test('session-start: says when pc-profile.json is missing', () => {
    assert.match(runHardwareNotice(null).stdout, /no pc-profile.json/);
  });
});

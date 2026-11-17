// hooks/cc/session-start.js: the workflow line it prints at session start (from scripts/workflow.mjs of the client's
// config dir, which here is the scratch render) and that a broken settings file never breaks the session start. It runs
// against the scratch render of every client (tests/support/rendered-clients.mjs) with TEMP in a scratch folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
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
});

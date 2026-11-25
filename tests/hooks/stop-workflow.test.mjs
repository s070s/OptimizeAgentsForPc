// hooks/cc/stop.js and the workflow `commit` setting: commit=off skips the uncommitted-changes block, commit=ask changes
// its advice, commit=auto keeps it. The render's scripts/workflow.mjs is copied into the scratch config dir the hook
// reads (the client's config-dir variable); the settings come from a user or project workflow.json in scratch folders.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const HOOK_DIR = path.join(target.treeDir, 'hooks', 'cc');
  const HOOK_TIMEOUT_MS = 30000;

  let testDir;
  let tempDir;
  let configDir;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
    tempDir = path.join(testDir, 'tmp');
    configDir = path.join(testDir, 'config');
    fs.mkdirSync(path.join(tempDir, target.tempName), { recursive: true });
    fs.mkdirSync(path.join(configDir, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(target.treeDir, 'scripts', 'workflow.mjs'), path.join(configDir, 'scripts', 'workflow.mjs'));
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  // A repo with one uncommitted change and an optional project workflow.json.
  function makeDirtyRepo(name, projectSettings) {
    const directory = path.join(testDir, name);
    fs.mkdirSync(directory, { recursive: true });
    const git = args => execFileSync('git', ['-C', directory, '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(directory, 'tracked.txt'), 'a');
    git(['add', 'tracked.txt']);
    git(['commit', '-q', '-m', 'init']);
    fs.writeFileSync(path.join(directory, 'tracked.txt'), 'changed');
    if (projectSettings) {
      fs.mkdirSync(path.join(directory, '.agents', 'project'), { recursive: true });
      fs.writeFileSync(path.join(directory, '.agents', 'project', 'workflow.json'), JSON.stringify(projectSettings));
    }
    return directory;
  }

  function runStop(repo, sessionId) {
    const transcript = path.join(testDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcript, [
      { type: 'user', message: { content: [{ type: 'text', text: 'do the task' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
    ].map(entry => JSON.stringify(entry)).join('\n'));
    const env = { ...process.env, TEMP: tempDir, TMP: tempDir, [target.configDirEnv]: configDir };
    const result = spawnSync(process.execPath, [path.join(HOOK_DIR, 'stop.js')], {
      input: JSON.stringify({ cwd: repo, session_id: sessionId, transcript_path: transcript }), encoding: 'utf8', env, timeout: HOOK_TIMEOUT_MS,
    });
    return { status: result.status, stderr: (result.stderr || '').trim() };
  }

  const userFile = () => path.join(configDir, 'workflow.json');

  test('no commit setting (auto) -> 2 with the commit advice', () => {
    const result = runStop(makeDirtyRepo('auto', null), 'wf-auto');
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /commit the task's files/);
  });

  test('project workflow.json commit=off -> 0, uncommitted changes allowed', () => {
    const result = runStop(makeDirtyRepo('project-off', { commit: 'off' }), 'wf-project-off');
    assert.equal(result.status, 0, result.stderr);
  });

  test('user workflow.json commit=off -> 0, and commit=ask in the project beats it', () => {
    fs.writeFileSync(userFile(), JSON.stringify({ commit: 'off' }));
    try {
      const off = runStop(makeDirtyRepo('user-off', null), 'wf-user-off');
      assert.equal(off.status, 0, off.stderr);
      const ask = runStop(makeDirtyRepo('user-off-project-ask', { commit: 'ask' }), 'wf-user-off-ask');
      assert.equal(ask.status, 2, ask.stderr);
    } finally {
      fs.rmSync(userFile(), { force: true });
    }
  });

  test('commit=ask -> 2 with the ask-before-committing advice', () => {
    const result = runStop(makeDirtyRepo('project-ask', { commit: 'ask' }), 'wf-project-ask');
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /uncommitted changes/);
    assert.match(result.stderr, /ask me before committing the task's files/);
  });

  // L123-01: the combined wip block reads the commit setting too; the wip memory sits in <config dir>/projects/<slug>/memory
  function writeWip(repo) {
    const memoryDir = path.join(configDir, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n');
  }

  test('wip memory with uncommitted changes and commit=off -> the block names the wip memory only', () => {
    const repo = makeDirtyRepo('wip-off', { commit: 'off' });
    writeWip(repo);
    const result = runStop(repo, 'wf-wip-off');
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /wip memory exists/);
    assert.doesNotMatch(result.stderr, /uncommitted/);
  });

  test('wip memory with uncommitted changes and commit=ask -> the block says to ask before committing', () => {
    const repo = makeDirtyRepo('wip-ask', { commit: 'ask' });
    writeWip(repo);
    const result = runStop(repo, 'wf-wip-ask');
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /wip memory exists; uncommitted changes/);
    assert.match(result.stderr, /ask me before committing them/);
    assert.doesNotMatch(result.stderr, /as the workflow's commit setting says/);
  });

  test('wip memory with uncommitted changes and commit=auto -> the block names both', () => {
    const repo = makeDirtyRepo('wip-auto', null);
    writeWip(repo);
    const result = runStop(repo, 'wf-wip-auto');
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /wip memory exists; uncommitted changes/);
    assert.match(result.stderr, /commit them as the workflow's commit setting says/);
  });

  test('a broken settings file behaves as today -> 2', () => {
    fs.writeFileSync(userFile(), '{not json');
    try {
      const result = runStop(makeDirtyRepo('broken-file', null), 'wf-broken-file');
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /commit the task's files/);
    } finally {
      fs.rmSync(userFile(), { force: true });
    }
  });
});

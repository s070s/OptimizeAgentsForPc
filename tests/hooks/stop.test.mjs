// Checks hooks/cc/stop.js against temp git repos and transcripts. Everything lives in a scratch folder: the hook
// gets TEMP/TMP (session start and snapshot files) and the client's config-dir variable (wip memory) pointing there,
// so no real config dir or temp folder is touched. It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const HOOK_DIR = path.join(target.treeDir, 'hooks', 'cc');
  const lib = createRequire(import.meta.url)(path.join(HOOK_DIR, 'lib.js'));
  const HOOK_TIMEOUT_MS = 30000;
  const ATTRIBUTION_TRAILER = 'Co-Authored-By: Claude <noreply@anthropic.com>';

  let testDir;
  let tempDir;
  let configDir;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
    tempDir = path.join(testDir, 'tmp');
    configDir = path.join(testDir, 'config');
    fs.mkdirSync(path.join(tempDir, target.tempName), { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function git(cwd, args) {
    return execFileSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  }

  function makeRepo(name) {
    const directory = path.join(testDir, name);
    fs.mkdirSync(directory, { recursive: true });
    git(directory, ['init', '-q']);
    git(directory, ['config', 'user.email', 'test@example.com']);
    git(directory, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(directory, 'tracked.txt'), 'a');
    git(directory, ['add', 'tracked.txt']);
    git(directory, ['commit', '-q', '-m', 'init']);
    return directory;
  }

  function writeTranscript(name, assistantText, extraEntries = []) {
    const file = path.join(testDir, `${name}.jsonl`);
    const entries = [
      { type: 'user', message: { content: [{ type: 'text', text: 'do the task' }] } },
      ...extraEntries,
      { type: 'assistant', message: { content: [{ type: 'text', text: assistantText }] } },
    ];
    fs.writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join('\n'));
    return file;
  }

  function sessionFile(sessionId, extension) {
    return path.join(tempDir, target.tempName, `session-${sessionId}.${extension}`);
  }

  function writeSnapshot(sessionId, repo) {
    const topLevel = git(repo, ['rev-parse', '--show-toplevel']).trim();
    fs.writeFileSync(sessionFile(sessionId, 'snapshot'), JSON.stringify(lib.dirtySignatures(repo, topLevel)));
  }

  // The memory folder name stop.js derives from a directory: every non-alphanumeric character as '-'.
  function projectSlug(directory) {
    return directory.replace(/\//g, '\\').replace(/[^A-Za-z0-9]/g, '-');
  }

  function runStop(input) {
    const env = { ...process.env, TEMP: tempDir, TMP: tempDir, [target.configDirEnv]: configDir };
    const result = spawnSync(process.execPath, [path.join(HOOK_DIR, 'stop.js')], {
      input: JSON.stringify(input), encoding: 'utf8', env, timeout: HOOK_TIMEOUT_MS,
    });
    return { status: result.status, stderr: (result.stderr || '').trim() };
  }

  test('snapshot unchanged -> 0, then a file edited inside an untracked folder -> 2', () => {
    const repo = makeRepo('untracked-folder');
    fs.mkdirSync(path.join(repo, 'notes'));
    fs.writeFileSync(path.join(repo, 'notes', 'a.txt'), 'one');
    writeSnapshot('untracked', repo);
    const transcript = writeTranscript('untracked', 'Done.');
    const unchanged = runStop({ cwd: repo, session_id: 'untracked', transcript_path: transcript });
    assert.equal(unchanged.status, 0, unchanged.stderr);
    fs.writeFileSync(path.join(repo, 'notes', 'a.txt'), 'one two three');
    const edited = runStop({ cwd: repo, session_id: 'untracked', transcript_path: transcript });
    assert.equal(edited.status, 2, 'an edit inside an untracked folder must count as new');
    assert.match(edited.stderr, /uncommitted changes/);
  });

  test('null content blocks plus a dirty repo -> 2', () => {
    const repo = makeRepo('null-blocks');
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'changed');
    const transcript = writeTranscript('null-blocks', 'done', [
      { type: 'user', message: { content: [null] } },
      { type: 'assistant', message: { content: [null, 7, 'text'] } },
    ]);
    const result = runStop({ cwd: repo, session_id: 'null-blocks', transcript_path: transcript });
    assert.equal(result.status, 2, 'null blocks must not make the hook fail open');
    assert.match(result.stderr, /uncommitted changes/);
  });

  test('a closing question plus uncommitted changes -> 0', () => {
    const repo = makeRepo('question');
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'changed');
    const transcript = writeTranscript('question', 'Done.\n\nShould I commit these files?');
    const result = runStop({ cwd: repo, session_id: 'question', transcript_path: transcript });
    assert.equal(result.status, 0, result.stderr);
  });

  test('an AI-attributed HEAD plus a closing question -> 2', () => {
    const repo = makeRepo('attributed');
    fs.writeFileSync(sessionFile('attributed', 'start'), String(Math.floor(Date.now() / 1000) - 60));
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'b');
    git(repo, ['commit', '-q', '-am', `change\n\n${ATTRIBUTION_TRAILER}`]);
    const transcript = writeTranscript('attributed', 'Done.\n\nShould I push?');
    const result = runStop({ cwd: repo, session_id: 'attributed', transcript_path: transcript });
    assert.equal(result.status, 2, 'the attribution check stays strict while waiting for an answer');
    assert.match(result.stderr, /attribution/);
  });

  test('a wip memory blocks once: 2, then 0 when the stop hook is already active', () => {
    const repo = makeRepo('wip');
    const memoryDir = path.join(configDir, 'projects', projectSlug(repo), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n- next: finish\n');
    const transcript = writeTranscript('wip', 'Done.');
    const first = runStop({ cwd: repo, session_id: 'wip', transcript_path: transcript });
    assert.equal(first.status, 2, first.stderr);
    assert.match(first.stderr, /wip memory exists/);
    const second = runStop({ cwd: repo, session_id: 'wip', transcript_path: transcript, stop_hook_active: true });
    assert.equal(second.status, 0, second.stderr);
  });
});

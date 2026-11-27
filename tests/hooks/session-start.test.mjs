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
  // client's config dir. Options: seedCommit (one commit, with `subject`), extraCommits (empty commits after it),
  // subdirectory (the session's cwd below the repo top), environment (variables added to the hook's), reuse (a result of
  // an earlier run: its repo and session id are used again), source (the hook's source field), prepare (a function
  // called with the repo folder before the hook runs). The result carries projectDir and sessionId.
  function runSessionStart(projectFiles = {}, options = {}) {
    const { seedCommit = false, subject = 'seed commit subject', extraCommits = 0, subdirectory = '', environment: extraEnvironment = {}, reuse = null, source = 'startup', prepare = null } = options;
    const gitIdentity = ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false'];
    const projectDir = reuse ? reuse.projectDir : fs.mkdtempSync(path.join(HOOK_TEMP, 'project-'));
    if (!reuse) {
      const init = spawnSync('git', ['init', '-q', projectDir], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(init.status, 0, init.stderr);
    }
    if (seedCommit) {
      fs.writeFileSync(path.join(projectDir, 'seed.txt'), 'seed\n');
      const commit = spawnSync('git', ['-C', projectDir, ...gitIdentity, 'add', '-A'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(commit.status, 0, commit.stderr);
      const made = spawnSync('git', ['-C', projectDir, ...gitIdentity, 'commit', '-q', '-m', subject], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(made.status, 0, made.stderr);
    }
    for (let number = 1; number <= extraCommits; number++) {
      const made = spawnSync('git', ['-C', projectDir, ...gitIdentity, 'commit', '-q', '--allow-empty', '-m', `extra commit ${number}`], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(made.status, 0, made.stderr);
    }
    if (prepare) prepare(projectDir);
    for (const [name, text] of Object.entries(projectFiles)) {
      fs.mkdirSync(path.dirname(path.join(projectDir, name)), { recursive: true });
      fs.writeFileSync(path.join(projectDir, name), text);
    }
    const startDirectory = path.join(projectDir, subdirectory);
    fs.mkdirSync(startDirectory, { recursive: true });
    const sessionId = reuse ? reuse.sessionId : `start-${path.basename(projectDir)}`;
    const payload = JSON.stringify({ session_id: sessionId, cwd: startDirectory, source });
    const environment = hookEnvironment(HOOK_TEMP, { [target.configDirEnv]: target.treeDir, ...extraEnvironment });
    const result = spawnSync(process.execPath, [SESSION_START], { input: payload, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: environment });
    return Object.assign(result, { projectDir, sessionId });
  }

  // the client's own git status block (Claude Code's) switched off, so the full status and log are printed
  const GIT_BLOCK_OFF = { CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1' };
  const TASK_INDEX = '.agents/project/tasks/index.json';

  test('session-start cuts a long commit subject to 120 characters (Z2-02)', () => {
    const result = runSessionStart({}, { seedCommit: true, subject: `start of a paragraph-long subject ${'word '.repeat(60)}end`, environment: GIT_BLOCK_OFF });
    assert.equal(result.status, 0, result.stderr);
    const logLine = result.stdout.split('\n').find(line => line.includes('start of a paragraph-long subject'));
    assert.ok(logLine, result.stdout);
    assert.equal(logLine.length, 120);
    assert.ok(logLine.endsWith('...'), logLine);
  });

  test('session-start prints the status from a subfolder of the repo (Z2-07)', () => {
    const result = runSessionStart({ 'untracked.txt': 'x' }, { seedCommit: true, subdirectory: 'sub', environment: GIT_BLOCK_OFF });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^## /m);
  });

  const nativeSkip = target.client.nativeGitStatus ? false : 'this client has no native git status block';

  test('session-start prints only the branch line and the commits after the native 5 when the client shows its own git status (Z2-03)', { skip: nativeSkip }, () => {
    const result = runSessionStart({ 'untracked.txt': 'x' }, { seedCommit: true, extraCommits: 6 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^\$ git status -sb \(branch line/m);
    assert.match(result.stdout, /^## /m);
    assert.doesNotMatch(result.stdout, /^\?\? untracked\.txt$/m, 'the file list is in the native block');
    assert.match(result.stdout, /^\$ git log --oneline --skip 5 -n 5$/m);
    assert.match(result.stdout, /seed commit subject/, 'the 7th newest commit');
    assert.doesNotMatch(result.stdout, /extra commit 6/, 'the 5 newest are in the native block');
  });

  test('session-start prints the full status and log when the native git block is switched off by the environment (Z2-03)', { skip: nativeSkip }, () => {
    const result = runSessionStart({ 'untracked.txt': 'x' }, { seedCommit: true, extraCommits: 2, environment: GIT_BLOCK_OFF });
    assert.match(result.stdout, /^\?\? untracked\.txt$/m);
    assert.match(result.stdout, /^\$ git log --oneline -n 10$/m);
    assert.match(result.stdout, /extra commit 2/);
  });

  test('session-start prints the full status and log when a project settings file switches the native git block off (RR-LC-04)', { skip: nativeSkip }, () => {
    const result = runSessionStart({ 'untracked.txt': 'x', '.claude/settings.json': '{"includeGitInstructions": false}' }, { seedCommit: true, extraCommits: 2 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^\?\? untracked\.txt$/m);
    assert.match(result.stdout, /^\$ git log --oneline -n 10$/m);
  });

  // L123-07: the project's memory folder of this client, <config dir>/projects/<slug of the folder>/memory/wip.md
  const writeWip = projectDir => {
    const slug = projectDir.replace(/[^A-Za-z0-9]/g, '-');
    const wipFile = path.join(target.treeDir, 'projects', slug, 'memory', 'wip.md');
    fs.mkdirSync(path.dirname(wipFile), { recursive: true });
    fs.writeFileSync(wipFile, '# wip\n');
    return wipFile;
  };

  test('after a compaction session-start prints the compact note with the wip file\'s path (L123-07)', () => {
    let wipFile = '';
    const result = runSessionStart({}, { source: 'compact', prepare: projectDir => { wipFile = writeWip(projectDir); } });
    assert.equal(result.status, 0, result.stderr);
    const noteLine = result.stdout.split('\n').find(line => line.startsWith('Context was compacted'));
    assert.ok(noteLine, result.stdout);
    assert.ok(noteLine.includes(wipFile), `the note names ${wipFile}: ${noteLine}`);
  });

  test('after a compaction session-start prints no compact note when there is no wip file (L123-07)', () => {
    const result = runSessionStart({}, { source: 'compact' });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /Context was compacted/);
  });

  test('a startup session-start prints no compact note even when a wip file exists (L123-07)', () => {
    const result = runSessionStart({}, { prepare: writeWip });
    assert.doesNotMatch(result.stdout, /Context was compacted/);
  });

  test('session-start prints the project resume task when the session starts in a subfolder of the repo (L123-02)', () => {
    const index = { resume_task_id: 'T-9', resume_label: 'next task', tasks: [{ task_id: 'T-9', title: 'Top level task', status: 'todo' }] };
    const result = runSessionStart({ [TASK_INDEX]: JSON.stringify(index) }, { subdirectory: 'sub/deeper' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^project tasks, resume \(next task\): T-9 Top level task$/m);
  });

  test('session-start touches the session\'s per-repo snapshot so the sweep keeps it (L123-05)', () => {
    const first = runSessionStart({}, { seedCommit: true });
    assert.equal(first.status, 0, first.stderr);
    const tempFolder = path.join(HOOK_TEMP, target.tempName);
    const snapshots = fs.readdirSync(tempFolder).filter(name => name.startsWith(`session-${first.sessionId}-`) && name.endsWith('.snapshot'));
    assert.equal(snapshots.length, 1, 'one snapshot of the repo');
    const snapshotFile = path.join(tempFolder, snapshots[0]);
    const old = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
    fs.utimesSync(snapshotFile, old, old);
    const second = runSessionStart({}, { reuse: first });
    assert.equal(second.status, 0, second.stderr);
    assert.ok(Date.now() - fs.statSync(snapshotFile).mtimeMs < 60 * 1000, 'the snapshot was touched');
  });

  test('session-start keeps its git log lines when the git status is very long', () => {
    const manyFiles = Object.fromEntries(Array.from({ length: 120 }, (unused, index) => [`untracked-${index}.txt`, 'x']));
    const result = runSessionStart(manyFiles, { seedCommit: true, environment: GIT_BLOCK_OFF });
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
    // No settings file here: every key is at its default.
    assert.equal(workflow, 'workflow: defaults');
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
    assert.match(result.stdout, /^workflow: (defaults|\w+=\w+)/m);
    assert.doesNotMatch(result.stdout, /project overrides/);
  });

  test('session-start prints the project resume task from the task index', () => {
    const index = {
      resume_task_id: 'T-2', resume_label: 'next task',
      tasks: [{ task_id: 'T-1', title: 'First', status: 'done' }, { task_id: 'T-2', title: 'Second thing', status: 'todo' }],
    };
    const result = runSessionStart({ [TASK_INDEX]: JSON.stringify(index) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^project tasks, resume \(next task\): T-2 Second thing$/m);
  });

  test("session-start in a linked worktree prints the main repository's untracked task index (W1456-01)", () => {
    const gitIdentity = ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false'];
    const git = (...args) => {
      const result = spawnSync('git', ['-C', mainDir, ...gitIdentity, ...args], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
      assert.equal(result.status, 0, result.stderr);
    };
    const mainDir = fs.mkdtempSync(path.join(HOOK_TEMP, 'project-'));
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'seed');
    const worktreeDir = `${mainDir}-linked`;
    git('worktree', 'add', '-q', worktreeDir);
    const index = { resume_task_id: 'T-9', resume_label: 'next task', tasks: [{ task_id: 'T-9', title: 'From main', status: 'todo' }] };
    fs.mkdirSync(path.join(mainDir, path.dirname(TASK_INDEX)), { recursive: true });
    fs.writeFileSync(path.join(mainDir, TASK_INDEX), JSON.stringify(index));
    const result = runSessionStart({}, { reuse: { projectDir: worktreeDir, sessionId: `start-${path.basename(worktreeDir)}` } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^project tasks, resume \(next task\): T-9 From main$/m);
  });

  test('session-start names the project memory index when it has entries, also from a subfolder (W1456-12)', () => {
    const memory = '# Project memory\n\nOne line per memory file.\n- [Build](build.md) - how to build\n- [Deploy](deploy.md) - how to deploy\n';
    const result = runSessionStart({ '.agents/project/memory/MEMORY.md': memory }, { subdirectory: 'sub' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^project memory: 2 entries in .+[\\/]\.agents[\\/]project[\\/]memory[\\/]MEMORY\.md$/m);
  });

  test('session-start prints no memory line for a header-only index or none (W1456-12)', () => {
    const headerOnly = runSessionStart({ '.agents/project/memory/MEMORY.md': '# Project memory\n\nOne line per memory file.\n' });
    assert.doesNotMatch(headerOnly.stdout, /project memory/);
    assert.doesNotMatch(runSessionStart().stdout, /project memory/);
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
    assert.match(broken.stdout, /^workflow: (defaults|\w+=\w+)/m);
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

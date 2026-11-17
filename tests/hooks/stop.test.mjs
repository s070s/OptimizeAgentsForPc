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

  function writeEntries(name, entries) {
    const file = path.join(testDir, `${name}.jsonl`);
    fs.writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join('\n'));
    return file;
  }

  const userText = { type: 'user', message: { content: [{ type: 'text', text: 'do the task' }] } };
  const assistantText = text => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

  function dirtyRepo(name) {
    const repo = makeRepo(name);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'changed');
    return repo;
  }

  const closingQuestionCases = [
    ['a plain closing question', 'Done.\n\nShould I commit these files?', 0],
    ['a fullwidth question mark', 'Done.\n\nShould I commit these files？', 0],
    ['a statement', 'Done. I committed nothing.', 2],
    ['a question followed by a dash list', 'Which one do you want?\n\n- option a\n- option b', 0],
    ['a question followed by a numbered list on the next lines', 'Which one do you want?\n1. first choice\n2. second choice', 0],
    ['a question followed by (y/n)', 'Should I commit these files?\n(y/n)', 0],
    ['a question followed by short option lines', 'Should I commit these files?\nyes\nno', 0],
    ['a question followed by a closing statement', 'Should I commit these files?\n\nI will wait for the result of the run.', 2],
    ['a bold heading line plus a list', '**What changed?**\n- a\n- b', 2],
    ['a question followed by a short statement line', 'Should I commit these files?\n\nAll tests pass', 2],
    ['a question followed by a code block', 'Run this to check?\n```\nnpm test\n```', 2],
    ['a short question followed by a short answer line', 'Is it ok?\nYes it is', 2],
    ['a question heading a report list with explanations', 'What changed?\n- core/hooks/cc/stop.js: every session commit is checked once per sha\n- tests: 12 new cases', 2],
    ['a question heading a list of long reasons', 'Why did it fail?\n- the cache key ignored the cwd, so two trees shared one pass', 2],
    ['a question with (y/n) on its own line', 'Should I commit these files? (y/n)', 0],
    ['a question with its options in brackets', 'Push now or later? (now/later)', 0],
    ['a question followed by a sign-off word', 'Should I also update the README?\n\nThanks', 2],
    ['a question with numbered options that explain themselves', 'Which approach?\n1. Rewrite: cleaner but slower\n2. Patch: quick', 0],
  ];
  for (const [label, text, expected] of closingQuestionCases) {
    test(`closing text: ${label} plus uncommitted changes -> ${expected}`, () => {
      const repo = dirtyRepo(`closing-${crypto.randomBytes(3).toString('hex')}`);
      const result = runStop({ cwd: repo, session_id: 'closing', transcript_path: writeTranscript('closing', text) });
      assert.equal(result.status, expected, result.stderr);
    });
  }

  const questionTool = lib.client.questionTools.find(tool => !tool.inputField);
  const questionToolSkip = questionTool ? false : 'this client has no question tool';

  test('a question tool as the last block of the turn plus uncommitted changes -> 0', { skip: questionToolSkip }, () => {
    const repo = dirtyRepo('tool-waiting');
    const transcript = writeEntries('tool-waiting', [userText,
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Working.' }, { type: 'tool_use', id: 'q1', name: questionTool.name, input: { question: 'Commit?' } }] } }]);
    const result = runStop({ cwd: repo, session_id: 'tool-waiting', transcript_path: transcript });
    assert.equal(result.status, 0, result.stderr);
  });

  test('an answered question tool earlier in the turn plus uncommitted changes -> 2', { skip: questionToolSkip }, () => {
    const repo = dirtyRepo('tool-answered');
    const transcript = writeEntries('tool-answered', [userText,
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: questionTool.name, input: { question: 'Commit?' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'no' }] } },
      assistantText('Edited the files.')]);
    const result = runStop({ cwd: repo, session_id: 'tool-answered', transcript_path: transcript });
    assert.equal(result.status, 2, 'an answered question must not disable the checks');
    assert.match(result.stderr, /uncommitted changes/);
  });

  test('an answered question tool with a wip memory -> 2', { skip: questionToolSkip }, () => {
    const repo = makeRepo('tool-answered-wip');
    const memoryDir = path.join(configDir, 'projects', projectSlug(repo), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n');
    const transcript = writeEntries('tool-answered-wip', [userText,
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: questionTool.name, input: { question: 'Go on?' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'yes' }] } },
      assistantText('Continuing.')]);
    const result = runStop({ cwd: repo, session_id: 'tool-answered-wip', transcript_path: transcript });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /wip memory exists/);
  });

  function commitWithTrailer(repo, content, withTrailer) {
    fs.writeFileSync(path.join(repo, 'tracked.txt'), content);
    git(repo, ['commit', '-q', '-am', withTrailer ? `change ${content}\n\n${ATTRIBUTION_TRAILER}` : `change ${content}`]);
    return git(repo, ['rev-parse', 'HEAD']).trim();
  }

  test('an attributed first commit with a clean second commit -> 2 (every session commit is checked)', () => {
    const repo = makeRepo('two-commits');
    fs.writeFileSync(sessionFile('two-commits', 'start'), String(Math.floor(Date.now() / 1000) - 60));
    const firstSha = commitWithTrailer(repo, 'b', true);
    commitWithTrailer(repo, 'c', false);
    const transcript = writeTranscript('two-commits', 'Done.');
    const result = runStop({ cwd: repo, session_id: 'two-commits', transcript_path: transcript });
    assert.equal(result.status, 2, 'an attributed commit below HEAD must be found');
    assert.match(result.stderr, /attribution/);
    assert.ok(result.stderr.includes(firstSha.slice(0, 8)), result.stderr);
  });

  test('an attributed commit on another branch, with HEAD back on the first branch -> 2', () => {
    const repo = makeRepo('other-branch');
    fs.writeFileSync(sessionFile('other-branch', 'start'), String(Math.floor(Date.now() / 1000) - 60));
    const firstBranch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    git(repo, ['switch', '-q', '-c', 'side']);
    const sha = commitWithTrailer(repo, 'b', true);
    git(repo, ['switch', '-q', firstBranch]);
    const result = runStop({ cwd: repo, session_id: 'other-branch', transcript_path: writeTranscript('other-branch', 'Done.') });
    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes(sha.slice(0, 8)), result.stderr);
  });

  test('an attributed commit made in another worktree of the repo (a parallel session) -> 0', () => {
    const repo = makeRepo('other-worktree');
    fs.writeFileSync(sessionFile('other-worktree', 'start'), String(Math.floor(Date.now() / 1000) - 60));
    const worktree = path.join(testDir, 'other-worktree-wt');
    git(repo, ['worktree', 'add', '-q', '-b', 'parallel', worktree]);
    commitWithTrailer(worktree, 'b', true);
    const result = runStop({ cwd: repo, session_id: 'other-worktree', transcript_path: writeTranscript('other-worktree', 'Done.') });
    assert.equal(result.status, 0, result.stderr);
  });

  test('an attributed commit whose message holds the field separator character -> 2', () => {
    const repo = makeRepo('separator-message');
    fs.writeFileSync(sessionFile('separator-message', 'start'), String(Math.floor(Date.now() / 1000) - 60));
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'b');
    git(repo, ['commit', '-q', '-am', `change\x1f\x1e b\n\n${ATTRIBUTION_TRAILER}`]);
    const result = runStop({ cwd: repo, session_id: 'separator-message', transcript_path: writeTranscript('separator-message', 'Done.') });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /attribution/);
  });

  test('an attributed commit from before the session start -> 0', () => {
    const repo = makeRepo('old-commit');
    commitWithTrailer(repo, 'b', true);
    fs.writeFileSync(sessionFile('old-commit', 'start'), String(Math.floor(Date.now() / 1000) + 3600));
    const result = runStop({ cwd: repo, session_id: 'old-commit', transcript_path: writeTranscript('old-commit', 'Done.') });
    assert.equal(result.status, 0, result.stderr);
  });

  test('stop_hook_active still checks attribution, and reports each commit sha only once', () => {
    const repo = makeRepo('active-attribution');
    fs.writeFileSync(sessionFile('active-attribution', 'start'), String(Math.floor(Date.now() / 1000) - 60));
    commitWithTrailer(repo, 'b', true);
    const transcript = writeTranscript('active-attribution', 'Done.');
    const input = { cwd: repo, session_id: 'active-attribution', transcript_path: transcript, stop_hook_active: true };
    const first = runStop(input);
    assert.equal(first.status, 2, first.stderr);
    assert.match(first.stderr, /attribution/);
    assert.equal(runStop(input).status, 0, 'the same sha is not reported again');
    assert.equal(runStop({ ...input, stop_hook_active: false }).status, 0, 'nor on the next normal stop');
    commitWithTrailer(repo, 'c', true);
    assert.equal(runStop(input).status, 2, 'a new attributed commit is reported');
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

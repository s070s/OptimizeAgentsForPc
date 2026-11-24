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
  const gitLib = createRequire(import.meta.url)(path.join(HOOK_DIR, 'git.js'));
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

  // The session's snapshot of one repo, in the test's temp folder (the render's paths point at the real one here).
  function repoSnapshotFile(sessionId, repo) {
    const topLevel = git(repo, ['rev-parse', '--show-toplevel']).trim();
    return path.join(tempDir, target.tempName, path.basename(gitLib.repoSnapshotFilePath(sessionId, topLevel)));
  }

  function writeSnapshot(sessionId, repo) {
    const topLevel = git(repo, ['rev-parse', '--show-toplevel']).trim();
    fs.writeFileSync(repoSnapshotFile(sessionId, repo), JSON.stringify(lib.dirtySignatures(repo, topLevel)));
  }

  function runSessionStart(input) {
    const env = { ...process.env, TEMP: tempDir, TMP: tempDir, [target.configDirEnv]: configDir };
    const result = spawnSync(process.execPath, [path.join(HOOK_DIR, 'session-start.js')], {
      input: JSON.stringify({ source: 'startup', ...input }), encoding: 'utf8', env, timeout: HOOK_TIMEOUT_MS,
    });
    assert.equal(result.status, 0, result.stderr);
  }

  // A transcript where the client keeps its own: <config dir>/projects/<project>/<id>.jsonl.
  function nativeTranscript(project, sessionId) {
    const projectDir = path.join(configDir, 'projects', project);
    fs.mkdirSync(projectDir, { recursive: true });
    const file = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, [userText, assistantText('Done.')].map(entry => JSON.stringify(entry)).join('\n'));
    return { projectDir, file };
  }

  // A file the user left dirty before the session: its times lie well before the session start.
  function userDirtyBefore(repo, name) {
    const file = path.join(repo, name);
    fs.writeFileSync(file, 'the user\'s own edit');
    const old = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(file, old, old);
  }

  function writeStartFile(sessionId) {
    fs.writeFileSync(sessionFile(sessionId, 'start'), String(Math.floor(Date.now() / 1000) - 1));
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
    ['a question followed by twelve numbered options', `Which one do you want?\n${Array.from({ length: 12 }, (unused, index) => `${index + 1}. choice ${index + 1}`).join('\n')}`, 0],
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

  // Background tasks: the transcript text of a launch and of its completion notice, in this client's shape.
  const backgroundSkip = lib.client.backgroundTasks.launched.length > 0 ? false : 'this client\'s transcript shows no background tasks';
  const shellLaunch = id => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1',
    content: `Command running in background with ID: ${id}. Output is being written to: x.output. You will be notified when it completes.` }] } });
  const agentLaunch = id => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a1',
    content: [{ type: 'text', text: `Async agent launched successfully. (internal metadata)\nagentId: ${id} (internal ID)` }] }] } });
  const taskNotice = id => ({ type: 'user', message: { content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>` } });
  const waitText = assistantText('Waiting for the test run.');

  test('a background shell still running plus uncommitted changes -> 0', { skip: backgroundSkip }, () => {
    const repo = dirtyRepo('bg-running');
    const transcript = writeEntries('bg-running', [userText, shellLaunch('bq1'), waitText]);
    const result = runStop({ cwd: repo, session_id: 'bg-running', transcript_path: transcript });
    assert.equal(result.status, 0, result.stderr);
  });

  test('a background agent still running with a wip memory -> 0', { skip: backgroundSkip }, () => {
    const repo = makeRepo('bg-agent-wip');
    const memoryDir = path.join(configDir, 'projects', projectSlug(repo), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n');
    const transcript = writeEntries('bg-agent-wip', [userText, agentLaunch('a1b2c3'), shellLaunch('bq2'), taskNotice('bq2'), waitText]);
    const result = runStop({ cwd: repo, session_id: 'bg-agent-wip', transcript_path: transcript });
    assert.equal(result.status, 0, result.stderr);
  });

  test('every background task finished plus uncommitted changes -> 2', { skip: backgroundSkip }, () => {
    const repo = dirtyRepo('bg-finished');
    // a task stopped with TaskStop gets no completion notice, only the stop's own tool result
    const stopResult = id => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's1',
      content: `{"message":"Successfully stopped task: ${id} (npm test)","task_id":"${id}"}` }] } });
    const transcript = writeEntries('bg-finished', [userText, shellLaunch('bq3'), agentLaunch('a4d5'), shellLaunch('bq4'), waitText,
      taskNotice('bq3'), taskNotice('a4d5'), stopResult('bq4'), assistantText('All finished; the work is done.')]);
    const result = runStop({ cwd: repo, session_id: 'bg-finished', transcript_path: transcript });
    assert.equal(result.status, 2, 'finished tasks must not disable the checks');
    assert.match(result.stderr, /uncommitted changes/);
  });

  test('SubagentStop with a background task still running -> 2 once, and never the wip or uncommitted checks', { skip: backgroundSkip }, () => {
    const repo = dirtyRepo('sub-running');
    const agentTranscript = writeEntries('sub-running-agent', [userText, shellLaunch('bq9'), waitText]);
    const input = { hook_event_name: 'SubagentStop', cwd: repo, session_id: 'sub-running', agent_id: 'a9', agent_transcript_path: agentTranscript };
    const first = runStop(input);
    assert.equal(first.status, 2, first.stderr);
    assert.match(first.stderr, /background tasks still running: bq9/);
    const again = runStop({ ...input, stop_hook_active: true });
    assert.equal(again.status, 0, again.stderr);
  });

  // Claude Code moves a foreground command that runs past its limit into the background; it keeps running like one
  // started there (seen 2026-11-18: an agent ended with such a wait loop, which then ran for 11 h)
  test('SubagentStop with a foreground command moved to the background still running -> 2', { skip: target.id === 'claude' ? false : 'only Claude Code moves foreground commands' }, () => {
    const repo = dirtyRepo('sub-moved');
    const movedLaunch = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'm1',
      content: 'Command was moved to the background (ID: bm588w1ik) after running for 180s. Output is being written to: x.output. You will be notified when it completes.' }] } };
    const agentTranscript = writeEntries('sub-moved-agent', [userText, movedLaunch, waitText]);
    const input = { hook_event_name: 'SubagentStop', cwd: repo, session_id: 'sub-moved', agent_id: 'a10', agent_transcript_path: agentTranscript };
    const running = runStop(input);
    assert.equal(running.status, 2, running.stderr);
    assert.match(running.stderr, /background tasks still running: bm588w1ik\. Use: /);
    const finishedTranscript = writeEntries('sub-moved-done', [userText, movedLaunch, taskNotice('bm588w1ik'), assistantText('Done.')]);
    const finished = runStop({ ...input, agent_transcript_path: finishedTranscript });
    assert.equal(finished.status, 0, finished.stderr);
  });

  test('SubagentStop finds the agent transcript beside the session transcript; finished tasks and a dirty repo -> 0', { skip: backgroundSkip }, () => {
    const repo = dirtyRepo('sub-finished');
    const sessionTranscript = writeEntries('sub-session', [userText, waitText]);
    const agentDir = path.join(testDir, 'sub-session', 'subagents');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'agent-a7.jsonl'), [userText, shellLaunch('bq7'), taskNotice('bq7'), assistantText('Done.')].map(entry => JSON.stringify(entry)).join('\n'));
    const base = { hook_event_name: 'SubagentStop', cwd: repo, session_id: 'sub-finished', transcript_path: sessionTranscript };
    const finished = runStop({ ...base, agent_id: 'a7' });
    assert.equal(finished.status, 0, finished.stderr);
    fs.writeFileSync(path.join(agentDir, 'agent-a8.jsonl'), [userText, shellLaunch('bq8')].map(entry => JSON.stringify(entry)).join('\n'));
    const running = runStop({ ...base, agent_id: 'a8' });
    assert.equal(running.status, 2, running.stderr);
    assert.match(running.stderr, /bq8/);
  });

  test('a launch text quoted by the assistant is not a background task -> 2', { skip: backgroundSkip }, () => {
    const repo = dirtyRepo('bg-quoted');
    const transcript = writeEntries('bg-quoted', [userText, assistantText('Command running in background with ID: fake1. Done.')]);
    const result = runStop({ cwd: repo, session_id: 'bg-quoted', transcript_path: transcript });
    assert.equal(result.status, 2, result.stderr);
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

  test('the wip block names the wip file and the ways out, and a clean repo adds no uncommitted note (L123-07, Z2-05)', () => {
    const repo = makeRepo('wip-advice');
    const memoryDir = path.join(configDir, 'projects', projectSlug(repo), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n');
    const result = runStop({ cwd: repo, session_id: 'wip-advice', transcript_path: writeTranscript('wip-advice', 'Done.') });
    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes(path.join(memoryDir, 'wip.md')), result.stderr);
    assert.match(result.stderr, /delete it/);
    assert.match(result.stderr, /asked you to stop, you answered a question or you stopped at the deadline/);
    assert.doesNotMatch(result.stderr, /uncommitted/);
  });

  test('a wip memory plus uncommitted files blocks once with both reasons, and the active rerun passes (L123-01)', () => {
    const repo = dirtyRepo('wip-dirty');
    const memoryDir = path.join(configDir, 'projects', projectSlug(repo), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n');
    const transcript = writeTranscript('wip-dirty', 'Done.');
    const first = runStop({ cwd: repo, session_id: 'wip-dirty', transcript_path: transcript });
    assert.equal(first.status, 2, first.stderr);
    assert.match(first.stderr, /wip memory exists; uncommitted changes/);
    assert.match(first.stderr, /once the task's checks and review are done/);
    assert.equal(runStop({ cwd: repo, session_id: 'wip-dirty', transcript_path: transcript, stop_hook_active: true }).status, 0);
  });

  test('a wip memory beside the client\'s own transcript blocks in a non-git folder and in a repo below the launch folder', () => {
    const launch = path.join(testDir, 'wip-launch');
    fs.mkdirSync(launch, { recursive: true });
    const { projectDir, file } = nativeTranscript('wip-launch-project', 'wip-native');
    fs.mkdirSync(path.join(projectDir, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'memory', 'wip.md'), '# wip\n');
    const plain = runStop({ cwd: launch, session_id: 'wip-native', transcript_path: file });
    assert.equal(plain.status, 2, plain.stderr);
    assert.match(plain.stderr, /wip memory exists/);
    const child = makeRepo(path.join('wip-launch', 'child'));
    const inRepo = runStop({ cwd: child, session_id: 'wip-native', transcript_path: file });
    assert.equal(inRepo.status, 2, inRepo.stderr);
    assert.match(inRepo.stderr, /wip memory exists/);
  });

  test('a transcript outside <config dir>/projects: its folder is not read, the cwd\'s memory folder still is', () => {
    const launch = path.join(testDir, 'wip-foreign');
    fs.mkdirSync(path.join(testDir, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(testDir, 'memory', 'wip.md'), '# not this session\'s\n');
    fs.mkdirSync(launch, { recursive: true });
    const transcript = writeTranscript('wip-foreign', 'Done.');
    assert.equal(runStop({ cwd: launch, session_id: 'wip-foreign', transcript_path: transcript }).status, 0);
    const memoryDir = path.join(configDir, 'projects', projectSlug(launch), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\n');
    const result = runStop({ cwd: launch, session_id: 'wip-foreign', transcript_path: transcript });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /wip memory exists/);
    fs.rmSync(path.join(testDir, 'memory'), { recursive: true, force: true });
  });

  test('a wip memory in a folder the session moved into: another session\'s (its originSessionId) -> 0; this session\'s or one naming none -> 2', () => {
    const { file } = nativeTranscript('wip-moved-launch', 'wip-moved');
    const other = path.join(testDir, 'wip-moved-other');
    fs.mkdirSync(other, { recursive: true });
    const memoryDir = path.join(configDir, 'projects', projectSlug(other), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    const writeWip = origin => fs.writeFileSync(path.join(memoryDir, 'wip.md'),
      `---\r\nname: wip\r\nmetadata:\r\n  type: project\r\n  originSessionId: ${origin}\r\n---\r\n\r\n- next: finish\r\n`);
    const stopIn = () => runStop({ cwd: other, session_id: 'wip-moved', transcript_path: file });
    writeWip('10f02553-8bb1-4f3b-bb09-50d1c1c04145');
    const othersWip = stopIn();
    assert.equal(othersWip.status, 0, othersWip.stderr);
    writeWip('wip-moved');
    const ownWip = stopIn();
    assert.equal(ownWip.status, 2, ownWip.stderr);
    assert.match(ownWip.stderr, /wip memory exists/);
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '# wip\noriginSessionId: someone-else\n');
    assert.equal(stopIn().status, 2, 'a wip without frontmatter names no session: it counts');
    // LF, a byte-order mark, a quoted top-level value; an id with characters beyond letters, digits and dashes
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), '﻿---\nname: wip\noriginSessionId: "someone-else"\n---\n- next\n');
    assert.equal(stopIn().status, 0, 'another session\'s wip with a byte-order mark and a quoted id');
    const dotted = runStop({ cwd: other, session_id: 'wip.moved:2', transcript_path: file });
    assert.equal(dotted.status, 0, dotted.stderr);
    fs.writeFileSync(path.join(memoryDir, 'wip.md'), "---\noriginSessionId: 'wip.moved:2'\n---\n");
    assert.equal(runStop({ cwd: other, session_id: 'wip.moved:2', transcript_path: file }).status, 2, 'the session\'s own wip, id with . and :');
  });

  test('session start and stop in repo/sub: an edit elsewhere in the repo -> 2', () => {
    const repo = makeRepo('subfolder');
    fs.mkdirSync(path.join(repo, 'sub'));
    runSessionStart({ cwd: path.join(repo, 'sub'), session_id: 'subfolder' });
    const transcript = writeTranscript('subfolder', 'Done.');
    assert.equal(runStop({ cwd: path.join(repo, 'sub'), session_id: 'subfolder', transcript_path: transcript }).status, 0);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'edited outside sub');
    const result = runStop({ cwd: path.join(repo, 'sub'), session_id: 'subfolder', transcript_path: transcript });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /uncommitted changes/);
  });

  // The start file holds whole seconds and the files made just now have a birth time of now: the session start is put
  // a little ahead, and the session's own edits after it.
  const SESSION_AHEAD_SECONDS = 2;
  function writeFutureStartFile(sessionId) {
    fs.writeFileSync(sessionFile(sessionId, 'start'), String(Math.floor(Date.now() / 1000) + SESSION_AHEAD_SECONDS));
  }
  function sessionEdit(repo, name) {
    const file = path.join(repo, name);
    fs.writeFileSync(file, 'the session\'s edit');
    const later = new Date(Date.now() + 2 * SESSION_AHEAD_SECONDS * 1000);
    fs.utimesSync(file, later, later);
  }

  test('a session started in a non-git folder: a child repo the user left dirty -> 0 (twice), a session edit there -> 2', () => {
    const launch = path.join(testDir, 'plain-launch');
    fs.mkdirSync(launch, { recursive: true });
    const child = makeRepo(path.join('plain-launch', 'child'));
    userDirtyBefore(child, 'tracked.txt');
    writeFutureStartFile('plain-launch');
    runSessionStart({ cwd: launch, session_id: 'plain-launch' });
    const transcript = writeTranscript('plain-launch', 'Done.');
    const input = { cwd: child, session_id: 'plain-launch', transcript_path: transcript };
    assert.equal(runStop(input).status, 0, 'the user\'s own dirty file is not the session\'s');
    assert.equal(fs.existsSync(repoSnapshotFile('plain-launch', child)), true, 'the stop keeps a snapshot of the repo');
    assert.equal(runStop(input).status, 0, 'nor on a later stop');
    sessionEdit(child, 'new.txt');
    const edited = runStop(input);
    assert.equal(edited.status, 2, edited.stderr);
    assert.match(edited.stderr, /uncommitted changes/);
  });

  test('a session started in repo A, stopped in repo B the user left dirty -> 0; a session edit in B -> 2', () => {
    const repoA = makeRepo('start-a');
    const repoB = makeRepo('stop-b');
    userDirtyBefore(repoB, 'tracked.txt');
    writeFutureStartFile('a-to-b');
    runSessionStart({ cwd: repoA, session_id: 'a-to-b' });
    const transcript = writeTranscript('a-to-b', 'Done.');
    assert.equal(runStop({ cwd: repoB, session_id: 'a-to-b', transcript_path: transcript }).status, 0);
    sessionEdit(repoB, 'tracked.txt');
    const edited = runStop({ cwd: repoB, session_id: 'a-to-b', transcript_path: transcript });
    assert.equal(edited.status, 2, edited.stderr);
    assert.match(edited.stderr, /uncommitted changes/);
  });

  test('no start file: the client\'s own transcript\'s birth is the session start; without either every dirty path counts', () => {
    const repo = makeRepo('birth');
    userDirtyBefore(repo, 'tracked.txt');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    const { file } = nativeTranscript('birth-project', 'birth');
    assert.equal(runStop({ cwd: repo, session_id: 'birth', transcript_path: file }).status, 0);
    const stranger = makeRepo('birth-unknown');
    userDirtyBefore(stranger, 'tracked.txt');
    const unknown = runStop({ cwd: stranger, session_id: 'birth-unknown', transcript_path: writeTranscript('birth-unknown', 'Done.') });
    assert.equal(unknown.status, 2, 'a stand-in transcript made at the stop says nothing about the start');
  });
});

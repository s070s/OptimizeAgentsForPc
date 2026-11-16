// Checks claude/skills/parallel-helpers/scripts/worktree.mjs (add, list, remove and its refusals) and the exit codes
// of claude/skills/worktree-item-pipeline/scripts/merge_item.sh. Every repo, worktree and lock lives in
// <tmp>/claude/test-<random>; git reads an empty global config there, so the user's git config and repos play no part.
// Static checks keep the pipeline and helper templates free of AI-attribution trailers and recursive grep, and make
// every agent call set model and effort.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.join(REPO_DIR, 'claude', 'skills');
const WORKTREE = path.join(SKILLS_DIR, 'parallel-helpers', 'scripts', 'worktree.mjs');
const PIPELINE_DIR = path.join(SKILLS_DIR, 'worktree-item-pipeline');
const MERGE_ITEM = path.join(PIPELINE_DIR, 'scripts', 'merge_item.sh');
const PAR_RUN = path.join(PIPELINE_DIR, 'scripts', 'par_run.sh');
const ITEM_PIPELINE =path.join(PIPELINE_DIR, 'scripts', 'item-pipeline.js');
const RUN_TIMEOUT_MS = 60000;
const REFUSED_EXIT_CODE = 1;
const MERGE_FAILED_EXIT_CODE = 10;
const MISSING_REF_EXIT_CODE = 11;
const MAIN_MOVED_EXIT_CODE = 12;

let testDir;
let gitEnvironment;
let bash;

// Git Bash, never the WSL bash.exe that PATH may find first on Windows.
function findBash() {
  if (process.platform !== 'win32') return 'bash';
  const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim();
  if (!execPath) return null;
  const candidate = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe');
  return fs.existsSync(candidate) ? candidate : null;
}

before(() => {
  testDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(testDir, { recursive: true });
  const globalConfig = path.join(testDir, 'gitconfig');
  fs.writeFileSync(globalConfig, '');
  gitEnvironment = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  bash = findBash();
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function git(directory, ...args) {
  const result = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function commitFile(repo, file, text) {
  fs.writeFileSync(path.join(repo, file), text);
  git(repo, 'add', file);
  git(repo, 'commit', '-q', '-m', `add ${file}`);
}

// A fresh repo on main with one commit; node_modules is ignored as in a real project.
function makeRepo(name) {
  const repo = path.join(testDir, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  commitFile(repo, '.gitignore', 'node_modules/\n');
  return repo;
}

function runWorktree(...args) {
  const result = spawnSync(process.execPath, [WORKTREE, ...args], { encoding: 'utf8', env: gitEnvironment, cwd: testDir, timeout: RUN_TIMEOUT_MS });
  const lines = result.stdout.trim().split('\n');
  let json = null;
  try { json = JSON.parse(lines[lines.length - 1]); } catch { /* list prints tab-separated lines */ }
  return { code: result.status, stdout: result.stdout, json };
}

function addWorktree(repo, name, branch) {
  const added = runWorktree('add', '--repo', repo, '--name', name, '--branch', branch);
  assert.equal(added.code, 0, added.stdout);
  return added.json.added;
}

function assertRefused(result, folder, reasonPattern) {
  assert.equal(result.code, REFUSED_EXIT_CODE, result.stdout);
  assert.equal(result.json.removed, false, result.stdout);
  assert.match(result.json.reason, reasonPattern);
  assert.ok(fs.existsSync(folder), `${folder} was deleted`);
}

test('worktree add creates a linked worktree and list shows its branch and lock state', () => {
  const repo = makeRepo('list-repo');
  const worktree = addWorktree(repo, 'list-wt', 'feat/list');
  assert.ok(fs.existsSync(path.join(worktree, '.gitignore')));
  git(repo, 'worktree', 'lock', worktree);
  const listed = runWorktree('list', '--repo', repo);
  assert.equal(listed.code, 0, listed.stdout);
  assert.match(listed.stdout, /\tfeat\/list\tahead=0\tmerged=true\tchanged-files=0\tnode_modules=none\tlocked=true/);
  assert.match(listed.stdout, /\tmain\t.*\tlocked=false/);
});

test('worktree remove deletes a clean listed worktree and its merged branch', () => {
  const repo = makeRepo('clean-repo');
  const worktree = addWorktree(repo, 'clean-wt', 'feat/clean');
  const removed = runWorktree('remove', '--repo', repo, '--name', 'clean-wt', '--branch', 'feat/clean');
  assert.equal(removed.code, 0, removed.stdout);
  assert.equal(removed.json.stillThere, false);
  assert.equal(removed.json.branchDeleted, true);
  assert.ok(!fs.existsSync(worktree));
  assert.doesNotMatch(git(repo, 'worktree', 'list'), /clean-wt/);
});

test('worktree remove refuses a sibling repo that is not a worktree of --repo', () => {
  const repo = makeRepo('owner-repo');
  const sibling = makeRepo('sibling-repo');
  const result = runWorktree('remove', '--repo', repo, '--name', 'sibling-repo');
  assertRefused(result, sibling, /not a linked worktree/);
  assert.ok(fs.existsSync(path.join(sibling, '.git')));
});

test('worktree remove refuses the main working tree', () => {
  const repo = makeRepo('main-tree-repo');
  addWorktree(repo, 'main-tree-wt', 'feat/main-tree');
  assertRefused(runWorktree('remove', '--repo', repo, '--name', repo), repo, /main working tree/);
  assertRefused(runWorktree('remove', '--repo', path.join(testDir, 'main-tree-wt'), '--name', repo), repo, /main working tree/);
  assert.ok(fs.existsSync(path.join(repo, '.git')));
});

test('worktree remove refuses a folder that is not in git at all', () => {
  const repo = makeRepo('plain-owner');
  const plain = path.join(testDir, 'plain-folder');
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, 'notes.txt'), 'keep me\n');
  assertRefused(runWorktree('remove', '--repo', repo, '--name', 'plain-folder'), plain, /not a linked worktree/);
  assertRefused(runWorktree('remove', '--repo', plain, '--name', 'plain-folder'), plain, /cannot list the worktrees/);
});

test('worktree remove refuses a locked worktree, also with --force', () => {
  const repo = makeRepo('locked-repo');
  const worktree = addWorktree(repo, 'locked-wt', 'feat/locked');
  git(repo, 'worktree', 'lock', worktree);
  assertRefused(runWorktree('remove', '--repo', repo, '--name', 'locked-wt'), worktree, /locked/);
  assertRefused(runWorktree('remove', '--repo', repo, '--name', 'locked-wt', '--force'), worktree, /locked/);
});

test('worktree remove refuses a dirty worktree without --force and removes it with --force', () => {
  const repo = makeRepo('dirty-repo');
  const worktree = addWorktree(repo, 'dirty-wt', 'feat/dirty');
  fs.writeFileSync(path.join(worktree, 'draft.txt'), 'unsaved work\n');
  const refused = runWorktree('remove', '--repo', repo, '--name', 'dirty-wt');
  assertRefused(refused, worktree, /uncommitted or untracked/);
  assert.deepEqual(refused.json.dirty, ['?? draft.txt']);
  const forced = runWorktree('remove', '--repo', repo, '--name', 'dirty-wt', '--force');
  assert.equal(forced.code, 0, forced.stdout);
  assert.ok(!fs.existsSync(worktree));
});

// A status git cannot produce (the .git link is gone) must never count as clean.
test('worktree remove refuses a listed worktree whose .git link is missing', () => {
  const repo = makeRepo('broken-repo');
  const worktree = addWorktree(repo, 'broken-wt', 'feat/broken');
  fs.rmSync(path.join(worktree, '.git'));
  fs.writeFileSync(path.join(worktree, 'only-copy.txt'), 'exists nowhere else\n');
  assertRefused(runWorktree('remove', '--repo', repo, '--name', 'broken-wt'), worktree, /no worktree at this folder/);
  assert.ok(fs.existsSync(path.join(worktree, 'only-copy.txt')));
});

test('worktree remove unlinks node_modules junctions at any depth before deleting', t => {
  const repo = makeRepo('junction-repo');
  const worktree = addWorktree(repo, 'junction-wt', 'feat/junction');
  const shared = path.join(testDir, 'shared-modules');
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'keep.txt'), 'real package\n');
  const nested = path.join(worktree, 'packages', 'app');
  fs.mkdirSync(nested, { recursive: true });
  try {
    fs.symlinkSync(shared, path.join(worktree, 'node_modules'), 'junction');
    fs.symlinkSync(shared, path.join(nested, 'node_modules'), 'junction');
  } catch (error) {
    t.skip(`no junctions or links here (${error.code})`);
    return;
  }
  const removed = runWorktree('remove', '--repo', repo, '--name', 'junction-wt');
  assert.equal(removed.code, 0, removed.stdout);
  assert.equal(removed.json.linksUnlinked, 2);
  assert.ok(!fs.existsSync(worktree));
  assert.ok(fs.existsSync(path.join(shared, 'keep.txt')), 'the junction target was emptied');
});

function filesUnder(directory) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(fullPath));
    else if (entry.isFile()) found.push(fullPath);
  }
  return found;
}

// The CLAUDE.md Git rule forbids AI attribution; a template that asks for a trailer puts one on every agent commit.
test('no skill tells agents to add a Co-Authored-By trailer', () => {
  for (const filePath of filesUnder(SKILLS_DIR)) {
    const text = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(text, /Co-Authored-By:/i, `${path.relative(REPO_DIR, filePath)} asks for an attribution trailer`);
  }
  assert.doesNotMatch(fs.readFileSync(ITEM_PIPELINE, 'utf8'), /TRAILER/);
});

// pre-bash blocks recursive grep; agents told to use it stall. rg -uu also searches gitignored folders.
test('the pipeline and helper skills prescribe rg -uu, never recursive grep', () => {
  const ownedSkills = ['parallel-helpers', 'worktree-item-pipeline', 'session-closeout'];
  for (const skill of ownedSkills) {
    for (const filePath of filesUnder(path.join(SKILLS_DIR, skill))) {
      const text = fs.readFileSync(filePath, 'utf8');
      assert.doesNotMatch(text, /\bgrep\s+-[a-zA-Z]*[rR]|Bash grep/, `${path.relative(REPO_DIR, filePath)} tells agents to grep recursively`);
    }
  }
  assert.match(fs.readFileSync(ITEM_PIPELINE, 'utf8'), /rg -uu/);
});

// A forced worktree removal, a folder delete or git branch -D loses agent work that exists nowhere else.
test('every destructive recovery step asks the user first and checks for unmerged work', () => {
  const recovery = fs.readFileSync(path.join(PIPELINE_DIR, 'references', 'recovery.md'), 'utf8');
  const rows = recovery.split('\n').filter(line => line.startsWith('| ') && !/^\| (Symptom|---)/.test(line));
  assert.ok(rows.length > 0);
  for (const row of rows) {
    const cells = row.split(' | ');
    const steps = cells[cells.length - 1];
    if (!/--force|rm -rf|branch -D|remove/.test(steps)) continue;
    assert.match(steps, /ask the user/i, `recovery step removes without asking: ${steps.slice(0, 80)}`);
  }
  assert.match(recovery, /log --oneline main\.\.<br>/);
});

// The CLAUDE.md Agents rule: every agent call sets model and effort; whoever reviews or merges into main runs on
// Opus + high at least.
test('every agent() call in item-pipeline.js sets model and effort, review and integrate on Opus + high', () => {
  const text = fs.readFileSync(ITEM_PIPELINE, 'utf8');
  const literal = /const MODELS = (\{[\s\S]*?\n\})/.exec(text);
  assert.ok(literal, 'item-pipeline.js has no MODELS table');
  const models = new Function(`return ${literal[1]}`)();
  for (const [stage, choice] of Object.entries(models)) {
    assert.ok(choice.model && choice.effort, `MODELS.${stage} needs both model and effort`);
  }
  for (const stage of ['review', 'integrate']) assert.deepEqual(models[stage], { model: 'opus', effort: 'high' });
  const calls = text.split('\n').filter(line => /\bagent\(/.test(line) && !line.trimStart().startsWith('//'));
  assert.equal(calls.length, 5, 'expected the impl, resume, review, fix and integrate calls');
  for (const call of calls) {
    const stage = /\.\.\.MODELS\.(\w+)/.exec(call);
    assert.ok(stage && models[stage[1]], `agent() call without a MODELS entry: ${call.trim()}`);
  }
  const reference = fs.readFileSync(path.join(SKILLS_DIR, 'parallel-helpers', 'reference.md'), 'utf8');
  assert.match(reference, /Agent call:[^\n]*both `model` and `effort`/);
});

// merge_item.sh with MAIN at a scratch repo; its lock folder goes to TMPDIR in the scratch folder.
function runMergeItem(repo, branch, extraEnvironment = {}) {
  const forwardSlashes = text => text.replace(/\\/g, '/');
  const environment = { ...gitEnvironment, MAIN: forwardSlashes(repo), TMPDIR: forwardSlashes(testDir), ...extraEnvironment };
  const result = spawnSync(bash, [forwardSlashes(MERGE_ITEM), branch], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

function noBash() {
  return bash ? false : 'Git Bash was not found next to git';
}

test('merge_item.sh fast-forwards main to a branch that contains it', { skip: noBash() }, () => {
  const repo = makeRepo('merge-ok');
  git(repo, 'switch', '-q', '-c', 'feat/ok');
  commitFile(repo, 'feature.txt', 'feature\n');
  git(repo, 'switch', '-q', 'main');
  const result = runMergeItem(repo, 'feat/ok');
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /^MERGED [0-9a-f]+/m);
  assert.equal(git(repo, 'rev-parse', 'main'), git(repo, 'rev-parse', 'feat/ok'));
});

test('merge_item.sh exits 12 MAIN_MOVED when main has commits the branch lacks', { skip: noBash() }, () => {
  const repo = makeRepo('merge-moved');
  git(repo, 'switch', '-q', '-c', 'feat/behind');
  commitFile(repo, 'feature.txt', 'feature\n');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'other.txt', 'someone else merged\n');
  const result = runMergeItem(repo, 'feat/behind');
  assert.equal(result.code, MAIN_MOVED_EXIT_CODE, result.output);
  assert.match(result.output, /MAIN_MOVED/);
});

// A missing ref is no reason to rebase and retry: it must not look like MAIN_MOVED.
test('merge_item.sh exits 11 MISSING_REF for a branch or base that does not exist', { skip: noBash() }, () => {
  const repo = makeRepo('merge-missing');
  const missingBranch = runMergeItem(repo, 'feat/never-created');
  assert.equal(missingBranch.code, MISSING_REF_EXIT_CODE, missingBranch.output);
  assert.match(missingBranch.output, /MISSING_REF feat\/never-created/);
  assert.doesNotMatch(missingBranch.output, /MAIN_MOVED/);
  const missingBase = runMergeItem(repo, 'main', { BASE: 'trunk' });
  assert.equal(missingBase.code, MISSING_REF_EXIT_CODE, missingBase.output);
  assert.match(missingBase.output, /MISSING_REF trunk/);
});

test('merge_item.sh exits 10 when the main checkout is on another branch', { skip: noBash() }, () => {
  const repo = makeRepo('merge-wrong-head');
  git(repo, 'switch', '-q', '-c', 'feat/elsewhere');
  const result = runMergeItem(repo, 'feat/elsewhere');
  assert.equal(result.code, MERGE_FAILED_EXIT_CODE, result.output);
  assert.match(result.output, /not on main/);
});

test('merge_item.sh restores a LOCAL_FILES entry whose name has spaces, and keeps the local edit', { skip: noBash() }, () => {
  const repo = makeRepo('merge-local-space');
  commitFile(repo, 'my file.txt', 'one\n');
  git(repo, 'switch', '-q', '-c', 'feat/space');
  commitFile(repo, 'my file.txt', 'one\ntwo\n');
  git(repo, 'switch', '-q', 'main');
  fs.writeFileSync(path.join(repo, 'my file.txt'), 'local\none\n'); // uncommitted machine-local edit
  const result = runMergeItem(repo, 'feat/space', { LOCAL_FILES: 'my file.txt' });
  assert.equal(result.code, 0, result.output);
  assert.equal(fs.readFileSync(path.join(repo, 'my file.txt'), 'utf8').replace(/\r\n/g, '\n'), 'local\none\ntwo\n');
});

// par_run.sh with TMPDIR in the scratch folder; the template writes its argument to a file so the key can be checked.
function runParRun(worktree, outFile, template, keys) {
  const toBash = text => text.replace(/\\/g, '/');
  const environment = { ...process.env, TMPDIR: toBash(testDir) };
  const result = spawnSync(bash, [toBash(PAR_RUN), toBash(worktree), '2', toBash(outFile), template, ...keys], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

test('par_run.sh passes a key with spaces and shell metacharacters as one plain argument', { skip: noBash() }, () => {
  const worktree = path.join(testDir, 'par-key');
  fs.mkdirSync(worktree, { recursive: true });
  const outFile = path.join(testDir, 'par-key.txt');
  const hostileKey = 'a b; touch pwned #';
  const result = runParRun(worktree, outFile, 'printf "[%s]" {} > seen.txt', [hostileKey]);
  assert.equal(result.code, 0, result.output);
  assert.equal(fs.readFileSync(path.join(worktree, 'seen.txt'), 'utf8'), `[${hostileKey}]`);
  assert.ok(!fs.existsSync(path.join(worktree, 'pwned')), 'the key ran as code');
  assert.match(fs.readFileSync(outFile, 'utf8'), /rc=0 err=0/);
});

test('par_run.sh gives keys that sanitize to the same text their own log files', { skip: noBash() }, () => {
  const worktree = path.join(testDir, 'par-collide');
  fs.mkdirSync(worktree, { recursive: true });
  const outFile = path.join(testDir, 'par-collide.txt');
  const result = runParRun(worktree, outFile, 'echo {}', ['a b', 'a_b']);
  assert.equal(result.code, 0, result.output);
  const logs = [...fs.readFileSync(outFile, 'utf8').matchAll(/log=(\S+\.log)/g)].map(match => match[1]);
  assert.equal(new Set(logs).size, 2, `log files collided: ${logs}`);
});

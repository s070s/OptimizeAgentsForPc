// Checks git-history-ops' split-staged.mjs on throwaway repos in the scratch folder (never this repo): plan and commit by
// hunk (text, non-ASCII name, binary), its refusals, and the plain-git recipes of SKILL.md (trial merge with
// merge-tree, merging an unrelated repo under a subfolder) with the backup branch left in place.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SCRIPT = path.join(target.treeDir, 'skills', 'git-history-ops', 'scripts', 'split-staged.mjs');
  const RUN_TIMEOUT_MS = 60000;
  const LINES_IN_FILE = 40;
  const NON_ASCII_NAME = 'café notes.txt';

  let testDir;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-git-history-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(testDir, { recursive: true });
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function run(command, args, cwd) {
    return spawnSync(command, args, { cwd, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  }

  function git(cwd, ...args) {
    const result = run('git', ['-c', 'core.quotePath=false', ...args], cwd);
    assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
    return result.stdout.trim();
  }

  function split(cwd, ...args) {
    return run(process.execPath, [SCRIPT, ...args], cwd);
  }

  function makeRepo(name) {
    const repo = path.join(testDir, `${name}-${crypto.randomBytes(3).toString('hex')}`);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'core.autocrlf', 'false');
    return repo;
  }

  function write(repo, file, text) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }

  function numberedLines(prefix = 'line') {
    return Array.from({ length: LINES_IN_FILE }, (_, index) => `${prefix} ${index + 1}\n`).join('');
  }

  function commitAll(repo, message) {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', message);
  }

  // A repo whose staged change has two far-apart hunks in one file, a changed non-ASCII file and a new binary file.
  function makeMixedStagedRepo() {
    const repo = makeRepo('split');
    write(repo, 'app.txt', numberedLines());
    write(repo, NON_ASCII_NAME, 'one\n');
    commitAll(repo, 'start');
    const lines = numberedLines().split('\n');
    lines[1] = 'login fixed';
    lines[LINES_IN_FILE - 2] = 'export added';
    write(repo, 'app.txt', lines.join('\n'));
    write(repo, NON_ASCII_NAME, 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'logo.bin'), Buffer.from([0, 1, 2, 255, 0, 7]));
    git(repo, 'add', '-A');
    return repo;
  }

  test('plan lists one numbered line per hunk and makes the backup branch', () => {
    const repo = makeMixedStagedRepo();
    const result = split(repo, 'plan');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /backup branch backup\/\d{4}-\d{2}-\d{2}-split/);
    const hunkLines = result.stdout.split('\n').filter(line => /^\d+\t/.test(line));
    assert.equal(hunkLines.length, 4, result.stdout);
    assert.ok(result.stdout.includes(NON_ASCII_NAME), 'the non-ASCII name is shown readably');
    assert.match(git(repo, 'branch', '--list', 'backup/*'), /backup\//);
  });

  test('commit takes the chosen hunks only, in order, and ends with the whole change committed', () => {
    const repo = makeMixedStagedRepo();
    const stagedBefore = git(repo, 'diff', '--cached', '--binary');
    const hunkLines = split(repo, 'plan').stdout.split('\n').filter(line => /^\d+\t/.test(line));
    const idOf = text => hunkLines.find(line => line.includes(text)).split('\t')[0];
    const appHunks = hunkLines.filter(line => line.includes('app.txt')).map(line => line.split('\t')[0]);
    assert.equal(appHunks.length, 2);

    const first = split(repo, 'commit', '--ids', appHunks[0], '--message', 'fix the login line');
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /left: /);
    assert.equal(git(repo, 'show', '--stat', '--format=', 'HEAD').split('\n').length, 2, 'one file, one hunk');
    assert.match(git(repo, 'show', 'HEAD:app.txt'), /login fixed/);
    assert.doesNotMatch(git(repo, 'show', 'HEAD:app.txt'), /export added/);

    const rest = [appHunks[1], idOf(NON_ASCII_NAME), idOf('logo.bin')].join(',');
    const second = split(repo, 'commit', '--ids', rest, '--message', 'add export and assets');
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /all hunks committed/);
    assert.equal(git(repo, 'status', '--porcelain'), '', 'nothing left over');
    const backup = git(repo, 'branch', '--list', 'backup/*').replace('*', '').trim();
    assert.ok(git(repo, 'diff', '--binary', backup, 'HEAD').length > 0);
    assert.equal(git(repo, 'rev-list', '--count', `${backup}..HEAD`), '2');
    assert.ok(stagedBefore.length > 0);
  });

  test('refuses outside a repo, with nothing staged, on a changed index and on a repeated hunk', () => {
    const outside = path.join(testDir, 'not-a-repo');
    fs.mkdirSync(outside, { recursive: true });
    const noRepo = split(outside, 'plan');
    assert.equal(noRepo.status, 1);
    assert.match(noRepo.stderr, /not inside a git work tree/);

    const repo = makeRepo('refuse');
    write(repo, 'a.txt', 'a\n');
    commitAll(repo, 'start');
    assert.match(split(repo, 'plan').stderr, /nothing is staged/);

    write(repo, 'a.txt', 'a\nb\n');
    git(repo, 'add', 'a.txt');
    assert.equal(split(repo, 'plan').status, 0);
    write(repo, 'a.txt', 'a\nb\nc\n');
    git(repo, 'add', 'a.txt');
    assert.match(split(repo, 'commit', '--ids', '1', '--message', 'x').stderr, /differ from the plan/);
  });

  test('refuses a repeated hunk and a hunk number that does not exist', () => {
    const repo = makeMixedStagedRepo();
    split(repo, 'plan');
    assert.equal(split(repo, 'commit', '--ids', '1', '--message', 'one').status, 0);
    assert.match(split(repo, 'commit', '--ids', '1', '--message', 'again').stderr, /already committed/);
    assert.match(split(repo, 'commit', '--ids', '99', '--message', 'x').stderr, /no hunk 99/);
  });

  test('a trial merge lists the conflicting file and leaves the work tree and index alone; a repo merges under a subfolder', () => {
    const repo = makeRepo('merge');
    write(repo, 'shared.txt', 'base\n');
    commitAll(repo, 'start');
    git(repo, 'switch', '-q', '-c', 'feature');
    write(repo, 'shared.txt', 'feature side\n');
    commitAll(repo, 'feature change');
    git(repo, 'switch', '-q', 'main');
    write(repo, 'shared.txt', 'main side\n');
    commitAll(repo, 'main change');

    const trial = run('git', ['merge-tree', '--write-tree', '--name-only', 'main', 'feature'], repo);
    assert.equal(trial.status, 1, 'exit 1 means conflicts');
    assert.ok(trial.stdout.split('\n').includes('shared.txt'));
    assert.equal(git(repo, 'status', '--porcelain'), '');

    const other = makeRepo('other');
    write(other, 'readme.txt', 'other repo\n');
    commitAll(other, 'other start');
    git(repo, 'branch', 'backup/2026-01-01-merge', 'HEAD');
    git(repo, 'remote', 'add', 'other', other);
    git(repo, 'fetch', '-q', '--no-tags', 'other');
    const unrelatedTrial = run('git', ['merge-tree', '--write-tree', '--name-only', '--allow-unrelated-histories', 'HEAD', 'other/main'], repo);
    assert.equal(unrelatedTrial.status, 0, unrelatedTrial.stderr);

    git(repo, 'merge', '-q', '-s', 'ours', '--no-commit', '--allow-unrelated-histories', 'other/main');
    git(repo, 'read-tree', '--prefix=other-repo/', '-u', 'other/main');
    git(repo, 'commit', '-q', '-m', 'merge the other repo under other-repo');
    assert.equal(fs.readFileSync(path.join(repo, 'other-repo', 'readme.txt'), 'utf8'), 'other repo\n');
    assert.ok(git(repo, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length === 3, 'a merge commit with two parents');
    assert.match(git(repo, 'branch', '--list', 'backup/*'), /backup\/2026-01-01-merge/);
    git(repo, 'remote', 'remove', 'other');
  });
});

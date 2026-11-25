// Checks scripts/land.mjs on throwaway repos: a bare origin, a main checkout and a worktree branch, all in a
// scratch folder. Each case prints one JSON line; the repo state after a failure is checked too.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient, fullRunTest } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SCRIPT = path.join(target.treeDir, 'scripts', 'land.mjs');
  // every test runs against the full-run render; the others run only the tests of what differs between clients
  const fullTest = fullRunTest(target);
  const RUN_TIMEOUT_MS = 60000;
  // The sleeper gate must start node twice and record its grandchild's pid before this limit; the script has no ready
  // signal, so the limit fits two cold node starts on a slow, loaded PC (the test always lasts the whole limit).
  const GATE_TIMEOUT_MINUTES = '0.3'; // 18 seconds
  const FAILED_EXIT_CODE = 1;
  const USAGE_EXIT_CODE = 2;
  const MAIN_MOVED_EXIT_CODE = 12;
  const BRANCH = 'feature';

  // Gate and post commands run through bash, where backslashes in a path are escapes: pass forward slashes.
  const slash = filePath => filePath.replace(/\\/g, '/');

  let testDir;
  let gatePass;
  let gateFail;
  let gateMarker;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-land-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(testDir, { recursive: true });
    // A gate that records the folder it ran in, so a test can see where the gate ran.
    gateMarker = path.join(testDir, 'gate-scripts', 'marker.mjs');
    fs.mkdirSync(path.dirname(gateMarker), { recursive: true });
    fs.writeFileSync(gateMarker, 'import fs from "node:fs";\nfs.writeFileSync(process.argv[2], process.cwd());\n');
    gatePass = `node -e "process.exit(0)"`;
    gateFail = `node -e "process.exit(3)"`;
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function git(cwd, ...args) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
    return result.stdout.trim();
  }

  function commitFile(cwd, name, content, message) {
    fs.writeFileSync(path.join(cwd, name), content);
    git(cwd, 'add', name);
    git(cwd, 'commit', '-q', '-m', message);
  }

  // A bare origin, a main checkout that pushed main, and a worktree on BRANCH with one commit of its own.
  function makeFixture() {
    const root = path.join(testDir, crypto.randomBytes(4).toString('hex'));
    const origin = path.join(root, 'origin.git');
    const main = path.join(root, 'main');
    const worktree = path.join(root, 'wt');
    fs.mkdirSync(origin, { recursive: true });
    fs.mkdirSync(main, { recursive: true });
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    git(main, 'init', '-q', '-b', 'main');
    git(main, 'config', 'user.name', 'Test');
    git(main, 'config', 'user.email', 'test@example.com');
    git(main, 'config', 'core.autocrlf', 'false');
    git(main, 'remote', 'add', 'origin', origin);
    commitFile(main, 'readme.txt', 'one\n', 'first');
    git(main, 'push', '-q', '-u', 'origin', 'main');
    git(main, 'worktree', 'add', '-q', worktree, '-b', BRANCH);
    commitFile(worktree, 'feature.txt', 'feature\n', 'feature work');
    return { root, origin, main, worktree };
  }

  function land(fixture, extraArgs = [], options = {}) {
    const args = ['--repo', fixture.main, '--branch', BRANCH, ...extraArgs];
    const result = spawnSync(process.execPath, [...(options.nodeArgs || []), SCRIPT, ...args], {
      cwd: options.cwd || fixture.main,
      env: { ...process.env, ...options.env },
      encoding: 'utf8',
      timeout: RUN_TIMEOUT_MS,
    });
    const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 1, `expected one stdout line, got: ${result.stdout} / stderr: ${result.stderr}`);
    return { status: result.status, json: JSON.parse(lines[0]), stderr: result.stderr };
  }

  function branchExists(repo, branch) {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo }).status === 0;
  }

  function remoteBranchExists(origin, branch) {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: origin }).status === 0;
  }

  test('success: merges with a no-ff commit and the message, pushes, runs post, removes worktree and branches', () => {
    const fixture = makeFixture();
    git(fixture.main, 'push', '-q', 'origin', BRANCH);
    const postMarker = path.join(fixture.root, 'post.txt');
    const gateMarkerFile = path.join(fixture.root, 'gate.txt');
    const worktreeReal = fs.realpathSync(fixture.worktree);
    const { status, json } = land(fixture, [
      '--gate', `node "${slash(gateMarker)}" "${slash(gateMarkerFile)}"`,
      '--post', `node "${slash(gateMarker)}" "${slash(postMarker)}"`,
      '--message', 'Land the feature',
    ]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.ok, true);
    assert.equal(json.gateExit, 0);
    assert.equal(json.pushOk, true);
    assert.equal(json.postExit, 0);
    assert.equal(json.cleanupOk, true);
    assert.equal(json.mergeSha, git(fixture.main, 'rev-parse', '--short', 'HEAD'));
    assert.equal(git(fixture.main, 'log', '-1', '--format=%s'), 'Land the feature');
    assert.equal(git(fixture.main, 'rev-list', '--parents', '-1', 'HEAD').split(' ').length, 3, 'a merge commit has two parents');
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), git(fixture.main, 'rev-parse', 'HEAD'));
    assert.equal(path.resolve(fs.readFileSync(gateMarkerFile, 'utf8')).toLowerCase(), worktreeReal.toLowerCase(), 'the gate ran in the worktree');
    assert.ok(fs.existsSync(postMarker), 'post ran');
    assert.equal(fs.existsSync(fixture.worktree), false, 'worktree folder is gone');
    assert.equal(branchExists(fixture.main, BRANCH), false);
    assert.equal(remoteBranchExists(fixture.origin, BRANCH), false);
  });

  fullTest('success without a branch on origin: no remote delete is attempted and nothing fails', () => {
    const fixture = makeFixture();
    const { status, json } = land(fixture, ['--gate', gatePass]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.cleanupOk, true);
    assert.equal(json.postExit, null);
    assert.equal(branchExists(fixture.main, BRANCH), false);
  });

  fullTest('success with --push-helper gh:<user> against a local origin and with --no-push', () => {
    const helperFixture = makeFixture();
    const helperRun = land(helperFixture, ['--gate', gatePass, '--push-helper', 'gh:some-user']);
    assert.equal(helperRun.status, 0, JSON.stringify(helperRun.json));
    assert.equal(helperRun.json.pushOk, true);

    const noPushFixture = makeFixture();
    git(noPushFixture.main, 'push', '-q', 'origin', BRANCH);
    const noPushRun = land(noPushFixture, ['--gate', gatePass, '--no-push']);
    assert.equal(noPushRun.status, 0, JSON.stringify(noPushRun.json));
    assert.equal(noPushRun.json.pushOk, null);
    assert.notEqual(git(noPushFixture.origin, 'rev-parse', 'main'), git(noPushFixture.main, 'rev-parse', 'HEAD'));
    assert.equal(remoteBranchExists(noPushFixture.origin, BRANCH), true, 'origin branch kept when nothing was pushed');
    assert.equal(branchExists(noPushFixture.main, BRANCH), false);
  });

  fullTest('--push-helper with a user name that is not a plain name is a usage error', () => {
    const fixture = makeFixture();
    const result = spawnSync(process.execPath, [SCRIPT, '--repo', fixture.main, '--branch', BRANCH, '--gate', gatePass,
      '--push-helper', 'gh:bad user; rm'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, USAGE_EXIT_CODE);
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  fullTest('gate failure: main is untouched, worktree and branch stay, state says so', () => {
    const fixture = makeFixture();
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', gateFail]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.ok, false);
    assert.equal(json.failedStep, 'gate');
    assert.equal(json.gateExit, 3);
    assert.match(json.state, /main unchanged/);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(fs.existsSync(fixture.worktree), true);
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  fullTest('push failure: main holds the finished merge locally, nothing is deleted, no force push', () => {
    const fixture = makeFixture();
    git(fixture.main, 'push', '-q', 'origin', BRANCH);
    const hook = path.join(fixture.origin, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\necho rejected by test hook >&2\nexit 1\n');
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', gatePass, '--post', gatePass]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'push');
    assert.equal(json.pushOk, false);
    assert.equal(json.postExit, null, 'post does not run after a failed push');
    for (const remaining of ['push origin main', 'worktree remove --force', 'branch -d', 'push origin --delete']) {
      assert.ok(json.state.includes(remaining), `state lists the remaining command: ${remaining}`);
    }
    assert.match(json.state, /merged locally, not pushed/);
    assert.equal(json.mergeSha, git(fixture.main, 'rev-parse', '--short', 'HEAD'));
    assert.notEqual(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(git(fixture.main, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.equal(fs.existsSync(fixture.worktree), true);
    assert.equal(branchExists(fixture.main, BRANCH), true);
    assert.equal(remoteBranchExists(fixture.origin, BRANCH), true);
  });

  fullTest('post failure: pushed merge stays, worktree and branches are kept', () => {
    const fixture = makeFixture();
    const { status, json } = land(fixture, ['--gate', gatePass, '--post', gateFail]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'post');
    assert.equal(json.postExit, 3);
    assert.equal(json.pushOk, true);
    assert.equal(json.cleanupOk, null);
    assert.ok(json.state.includes('worktree remove --force') && json.state.includes('branch -d'), json.state);
    assert.equal(fs.existsSync(fixture.worktree), true);
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  fullTest('non-append conflict: the merge is aborted, main and the branch are unchanged, the gate does not run', () => {
    const fixture = makeFixture();
    commitFile(fixture.main, 'readme.txt', 'main edit\n', 'main edits line one');
    commitFile(fixture.worktree, 'readme.txt', 'branch edit\n', 'branch edits line one');
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const branchBefore = git(fixture.worktree, 'rev-parse', 'HEAD');
    const gateMarkerFile = path.join(fixture.root, 'gate.txt');
    const { status, json } = land(fixture, ['--gate', `node "${slash(gateMarker)}" "${slash(gateMarkerFile)}"`]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'merge-main');
    assert.match(json.state, /merge aborted/);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(git(fixture.worktree, 'rev-parse', 'HEAD'), branchBefore);
    assert.equal(git(fixture.worktree, 'status', '--porcelain'), '');
    assert.equal(fs.existsSync(gateMarkerFile), false);
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  fullTest('append-only conflict: both sides are kept, the merge is finished and the branch lands', () => {
    const fixture = makeFixture();
    commitFile(fixture.main, 'readme.txt', 'one\nfrom main\n', 'main appends');
    commitFile(fixture.worktree, 'readme.txt', 'one\nfrom branch\n', 'branch appends');
    const { status, json } = land(fixture, ['--gate', gatePass]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.ok, true);
    const text = fs.readFileSync(path.join(fixture.main, 'readme.txt'), 'utf8');
    assert.match(text, /from main/);
    assert.match(text, /from branch/);
    assert.doesNotMatch(text, /<<<<<<<|>>>>>>>/);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), git(fixture.main, 'rev-parse', 'HEAD'));
  });

  fullTest('main moved after the branch was prepared (not an ancestor under the lock): exit 12', () => {
    const fixture = makeFixture();
    // The gate itself moves main, as another landing would between the gate and the merge.
    const mover = path.join(fixture.root, 'move-main.mjs');
    fs.writeFileSync(mover, [
      'import { spawnSync } from "node:child_process";',
      `const cwd = ${JSON.stringify(fixture.main)};`,
      'spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "someone else landed"], { cwd });',
    ].join('\n'));
    const { status, json } = land(fixture, ['--gate', `node "${slash(mover)}"`]);
    assert.equal(status, MAIN_MOVED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'merge');
    assert.match(json.state, /main moved/);
    assert.equal(git(fixture.main, 'log', '-1', '--format=%s'), 'someone else landed');
    assert.equal(fs.existsSync(fixture.worktree), true);
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  fullTest('the merge lock is <git common dir>/land.lock: a held lock stops the landing before the merge, a stale one is cleared', () => {
    const fixture = makeFixture();
    // every agent client's land.mjs takes this one lock in the repo, not one in its own temp folder
    const lockDir = path.join(fixture.main, '.git', 'land.lock');
    fs.mkdirSync(lockDir);
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const held = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '1500' } });
    assert.equal(held.status, FAILED_EXIT_CODE, JSON.stringify(held.json));
    assert.equal(held.json.failedStep, 'merge');
    assert.ok(held.json.detail.toLowerCase().includes(`holds the lock ${lockDir.toLowerCase()}`), held.json.detail);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(fs.existsSync(lockDir), true, 'a live lock is left alone');

    // a lock older than the stale limit (10 minutes) is from a killed landing
    const longAgo = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(lockDir, longAgo, longAgo);
    const landed = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '5000' } });
    assert.equal(landed.status, 0, JSON.stringify(landed.json));
    assert.equal(fs.existsSync(lockDir), false, 'the lock is released after the merge');
  });

  fullTest('a commit pushed to the branch during the gate is not merged: nothing lands, main is untouched', () => {
    const fixture = makeFixture();
    const committer = path.join(fixture.root, 'commit-on-branch.mjs');
    fs.writeFileSync(committer, [
      'import { spawnSync } from "node:child_process";',
      `const cwd = ${JSON.stringify(fixture.worktree)};`,
      'spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "added after the gate started"], { cwd });',
    ].join('\n'));
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', `node "${slash(committer)}"`]);
    assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'merge');
    assert.match(json.detail, /moved during the gate/);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(fs.existsSync(fixture.worktree), true);
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  function isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  }

  fullTest('--timeout kills the whole gate tree: a grandchild of the gate is gone afterwards', async () => {
    const fixture = makeFixture();
    const pidFile = path.join(fixture.root, 'grandchild.pid');
    const sleeper = path.join(fixture.root, 'spawn-sleeper.mjs');
    fs.writeFileSync(sleeper, [
      'import { spawn } from "node:child_process";',
      'import fs from "node:fs";',
      // longer than the run limit of this test, so a surviving grandchild cannot look like a dead one
      'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 90000)"], { stdio: "ignore" });',
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    let grandchildPid = null;
    try {
      const { status, json } = land(fixture, ['--gate', `node "${slash(sleeper)}"`, '--timeout', GATE_TIMEOUT_MINUTES]);
      assert.ok(fs.existsSync(pidFile), `the gate never recorded its grandchild pid before the timeout: ${JSON.stringify(json)}`);
      grandchildPid = Number(fs.readFileSync(pidFile, 'utf8'));
      assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
      assert.equal(json.failedStep, 'gate');
      assert.equal(json.gateExit, 124);
      for (let attempt = 0; attempt < 20 && isAlive(grandchildPid); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      assert.equal(isAlive(grandchildPid), false, 'the gate grandchild still runs after the timeout');
    } finally {
      if (grandchildPid && isAlive(grandchildPid)) process.kill(grandchildPid);
    }
  });

  fullTest('a lock whose owner process is dead is taken over at once; one whose owner lives is kept even when old', () => {
    const fixture = makeFixture();
    const lockDir = path.join(fixture.main, '.git', 'land.lock');
    let deadPid = null;
    // a just-ended process's pid may be reused at once: spawn again while it is alive
    for (let attempt = 0; attempt < 3 && (deadPid === null || isAlive(Number(deadPid))); attempt++) {
      deadPid = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    }
    assert.equal(isAlive(Number(deadPid)), false, 'the spawned pid must be dead for this test');
    const writeOwner = (pid, startedAt = new Date()) => fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid, startedAt: startedAt.toISOString() }));

    fs.mkdirSync(lockDir);
    writeOwner(process.pid);
    const longAgo = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(lockDir, longAgo, longAgo);
    const held = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '1500' } });
    assert.equal(held.status, FAILED_EXIT_CODE, JSON.stringify(held.json));
    assert.equal(held.json.failedStep, 'merge');
    assert.equal(fs.existsSync(lockDir), true, 'a lock with a live owner is left alone');

    writeOwner(Number(deadPid));
    const landed = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '5000' } });
    assert.equal(landed.status, 0, JSON.stringify(landed.json));
    assert.equal(fs.existsSync(lockDir), false);
  });

  fullTest('a lock whose owner pid is alive but started over 30 minutes ago (pid reuse) is taken over', () => {
    const fixture = makeFixture();
    const lockDir = path.join(fixture.main, '.git', 'land.lock');
    fs.mkdirSync(lockDir);
    const thirtyOneMinutesAgo = new Date(Date.now() - 31 * 60 * 1000);
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: thirtyOneMinutesAgo.toISOString() }));
    const landed = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '5000' } });
    assert.equal(landed.status, 0, JSON.stringify(landed.json));
    assert.equal(fs.existsSync(lockDir), false);
  });

  // Z10-09: a live pid that started at another time than the owner wrote down is a reused pid
  fullTest('a lock whose live owner pid started at another time than the owner recorded (pid reuse) is taken over; the refusal names owner and age', () => {
    const fixture = makeFixture();
    const lockDir = path.join(fixture.main, '.git', 'land.lock');
    fs.mkdirSync(lockDir);
    const ownerFile = path.join(lockDir, 'owner.json');
    const writeOwner = processStartedAt => fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), processStartedAt }));
    // this test process lives; its real start time is about now minus its uptime
    writeOwner(Math.round(Date.now() - process.uptime() * 1000));
    const held = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '1500' } });
    assert.equal(held.status, FAILED_EXIT_CODE, JSON.stringify(held.json));
    assert.match(held.json.detail, new RegExp(`owner pid ${process.pid}, held for \\d+ min`));
    writeOwner(Date.now() - 60 * 60 * 1000);
    const landed = land(fixture, ['--gate', gatePass, '--no-push'], { env: { LAND_LOCK_WAIT_MS: '5000' } });
    assert.equal(landed.status, 0, JSON.stringify(landed.json));
    assert.equal(fs.existsSync(lockDir), false);
  });

  fullTest('main checkout switched to another branch during the gate: nothing is merged into it', () => {
    const fixture = makeFixture();
    const switcher = path.join(fixture.root, 'switch-branch.mjs');
    fs.writeFileSync(switcher, [
      'import { spawnSync } from "node:child_process";',
      `const cwd = ${JSON.stringify(fixture.main)};`,
      'spawnSync("git", ["switch", "-q", "-c", "elsewhere"], { cwd });',
    ].join('\n'));
    const { status, json } = land(fixture, ['--gate', `node "${slash(switcher)}"`]);
    assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'merge');
    assert.match(json.detail, /switched to elsewhere/);
    assert.equal(git(fixture.main, 'rev-parse', '--abbrev-ref', 'HEAD'), 'elsewhere');
    assert.equal(git(fixture.main, 'rev-parse', 'elsewhere'), git(fixture.main, 'rev-parse', 'main'));
    assert.equal(branchExists(fixture.main, BRANCH), true);
  });

  fullTest('dirty main: refuses before anything runs', () => {
    const fixture = makeFixture();
    fs.writeFileSync(path.join(fixture.main, 'readme.txt'), 'uncommitted\n');
    const gateMarkerFile = path.join(fixture.root, 'gate.txt');
    const { status, json } = land(fixture, ['--gate', `node "${slash(gateMarker)}" "${slash(gateMarkerFile)}"`]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'checks');
    assert.match(json.detail, /uncommitted/);
    assert.match(json.state, /nothing changed/);
    assert.equal(fs.existsSync(gateMarkerFile), false);
    assert.equal(fs.readFileSync(path.join(fixture.main, 'readme.txt'), 'utf8'), 'uncommitted\n');
    assert.equal(fs.existsSync(fixture.worktree), true);
  });

  fullTest('branch not ahead of main: refuses', () => {
    const fixture = makeFixture();
    git(fixture.worktree, 'reset', '-q', '--hard', 'main');
    const { status, json } = land(fixture, ['--gate', gatePass]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'checks');
    assert.match(json.detail, /not ahead/);
    assert.equal(fs.existsSync(fixture.worktree), true);
  });

  fullTest('dirty worktree: refuses, the uncommitted file is kept', () => {
    const fixture = makeFixture();
    fs.writeFileSync(path.join(fixture.worktree, 'unsaved.txt'), 'mine\n');
    const { status, json } = land(fixture, ['--gate', gatePass]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'checks');
    assert.match(json.detail, /worktree/);
    assert.equal(fs.readFileSync(path.join(fixture.worktree, 'unsaved.txt'), 'utf8'), 'mine\n');
  });

  fullTest('status.showUntrackedFiles=no: an untracked worktree file still refuses at checks and is kept', () => {
    const fixture = makeFixture();
    git(fixture.main, 'config', 'status.showUntrackedFiles', 'no');
    fs.writeFileSync(path.join(fixture.worktree, 'needed.txt'), 'the gate needs me\n');
    const { status, json } = land(fixture, ['--no-push', '--gate', 'test -f needed.txt']);
    assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'checks');
    assert.match(json.detail, /untracked/);
    assert.equal(fs.readFileSync(path.join(fixture.worktree, 'needed.txt'), 'utf8'), 'the gate needs me\n');
  });

  fullTest('a gate that leaves an untracked file in the worktree: nothing is merged, the file and worktree are kept', () => {
    const fixture = makeFixture();
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--no-push', '--gate', 'echo out > left-by-gate.txt']);
    assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'gate');
    assert.equal(json.gateExit, 0);
    assert.match(json.detail, /untracked/);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(fs.existsSync(path.join(fixture.worktree, 'left-by-gate.txt')), true);
  });

  fullTest('cwd inside the worktree: the script leaves it before removing it, so the folder is gone', () => {
    const fixture = makeFixture();
    const { status, json } = land(fixture, ['--gate', gatePass], { cwd: fixture.worktree });
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.cleanupOk, true);
    assert.equal(fs.existsSync(fixture.worktree), false, 'worktree folder removed although the caller started inside it');
    assert.equal(git(fixture.main, 'worktree', 'list', '--porcelain').includes('wt'), false);
  });

  test('usage: missing --gate or --branch is exit 2 with one JSON line', () => {
    const result = spawnSync(process.execPath, [SCRIPT, '--repo', testDir], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, USAGE_EXIT_CODE);
    assert.equal(JSON.parse(result.stdout.trim()).ok, false);
  });

  // A gate script that changes the main checkout while the gate runs, as another session could.
  function mainMoverGate(fixture, name, body) {
    const script = path.join(fixture.root, name);
    fs.writeFileSync(script, `import fs from "node:fs";\nimport path from "node:path";\nconst main = ${JSON.stringify(fixture.main)};\n${body}\n`);
    return `node "${slash(script)}"`;
  }

  fullTest('origin branch with a commit that is not merged: the remote branch is kept and the problem is reported', () => {
    const fixture = makeFixture();
    git(fixture.main, 'push', '-q', 'origin', BRANCH);
    const other = path.join(fixture.root, 'other');
    git(fixture.root, 'clone', '-q', fixture.origin, other);
    git(other, 'config', 'user.name', 'Other');
    git(other, 'config', 'user.email', 'other@example.com');
    git(other, 'checkout', '-q', BRANCH);
    commitFile(other, 'extra.txt', 'pushed from elsewhere\n', 'extra work');
    git(other, 'push', '-q', 'origin', BRANCH);
    const extraSha = git(other, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', gatePass]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'cleanup');
    assert.equal(json.cleanupOk, false);
    assert.match(json.detail, /not merged/);
    assert.equal(git(fixture.origin, 'rev-parse', BRANCH), extraSha, 'the extra commit is still on origin');
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), git(fixture.main, 'rev-parse', 'HEAD'));
  });

  fullTest('a passing gate that prints 2 MB is not reported as a failure', () => {
    const fixture = makeFixture();
    const { status, json } = land(fixture, ['--gate', `node -e "process.stdout.write('x'.repeat(2 * 1024 * 1024))"`]);
    assert.equal(status, 0, JSON.stringify(json).slice(0, 500));
    assert.equal(json.gateExit, 0);
  });

  fullTest('gate and post run through bash: $HOME, ~ and single quotes work', () => {
    const fixture = makeFixture();
    const { status, json } = land(fixture, [
      '--gate', `[ -n "$HOME" ] && [ -d ~ ] && [ 'a b' = "a b" ]`,
      '--post', `echo 'post ran' > /dev/null`,
    ]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.gateExit, 0);
    assert.equal(json.postExit, 0);
  });

  fullTest('an unexpected error after the gate becomes a JSON line with failedStep internal, not a stack trace', () => {
    const fixture = makeFixture();
    // a full disk when the merge lock folder is created, right after the gate
    const fullDisk = path.join(fixture.root, 'full-disk.cjs');
    fs.writeFileSync(fullDisk, [
      'const fs = require("node:fs");',
      'const mkdirSync = fs.mkdirSync;',
      'fs.mkdirSync = (target, ...rest) => {',
      '  if (String(target).endsWith("land.lock")) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });',
      '  return mkdirSync(target, ...rest);',
      '};',
    ].join('\n'));
    const { status, json } = land(fixture, ['--gate', gatePass], { nodeArgs: ['--require', fullDisk] });
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.ok, false);
    assert.equal(json.failedStep, 'internal');
    assert.equal(typeof json.detail, 'string');
    assert.match(json.state, /main unchanged/);
  });

  fullTest('main gets an uncommitted change during the gate: the state keeps saying the branch has main merged in', () => {
    const fixture = makeFixture();
    const gate = mainMoverGate(fixture, 'dirty-main.mjs', 'fs.writeFileSync(path.join(main, "readme.txt"), "dirty\\n");');
    const { status, json } = land(fixture, ['--gate', gate]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'merge');
    assert.match(json.state, /has main merged in/);
  });

  fullTest('a merge that fails inside main (untracked file in the way) leaves main clean and unchanged', () => {
    const fixture = makeFixture();
    const gate = mainMoverGate(fixture, 'block-merge.mjs', 'fs.writeFileSync(path.join(main, "feature.txt"), "in the way\\n");');
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', gate]);
    assert.equal(status, FAILED_EXIT_CODE);
    assert.equal(json.failedStep, 'merge');
    assert.match(json.state, /main unchanged/);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
    assert.equal(git(fixture.main, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.equal(fs.readFileSync(path.join(fixture.main, 'feature.txt'), 'utf8'), 'in the way\n');
  });

  fullTest('--repo in another letter case lands on Windows (paths compare case-insensitively there)', { skip: process.platform !== 'win32' }, () => {
    const fixture = makeFixture();
    const shouted = { ...fixture, main: fixture.main.toUpperCase() };
    const { status, json } = land(shouted, ['--gate', gatePass]);
    assert.equal(status, 0, JSON.stringify(json));
  });

  fullTest('a native parent (cmd) whose cwd is inside the worktree: the failed removal is reported with the command to run, no crash', { skip: process.platform !== 'win32' }, () => {
    const fixture = makeFixture();
    const run = spawnSync('cmd.exe', ['/d', '/c', 'node', SCRIPT, '--repo', fixture.main, '--branch', BRANCH, '--gate', 'true', '--no-push'], {
      cwd: fixture.worktree, encoding: 'utf8', timeout: RUN_TIMEOUT_MS,
    });
    const json = JSON.parse(run.stdout.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.equal(run.status, FAILED_EXIT_CODE, run.stdout + run.stderr);
    assert.equal(json.failedStep, 'cleanup');
    assert.equal(json.cleanupOk, false);
    assert.match(json.state, /landed locally/);
    assert.doesNotMatch(json.state, /pushed/);
    assert.match(json.detail, /worktree remove --force/);
    assert.ok(json.mergeSha);
  });

  fullTest('the gh credential helper, run through git credential fill with a fake gh, hands out the token', async () => {
    const { buildHelperArgs } = await import(pathToFileURL(SCRIPT).href);
    const fakeBin = path.join(testDir, 'fake-gh-bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(path.join(fakeBin, 'gh'), '#!/bin/sh\necho FAKE-TOKEN\n');
    fs.chmodSync(path.join(fakeBin, 'gh'), 0o755);
    const run = spawnSync('git', [...buildHelperArgs('gh:some-user'), 'credential', 'fill'], {
      input: 'protocol=https\nhost=example.com\n\n',
      encoding: 'utf8',
      timeout: RUN_TIMEOUT_MS,
      env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, GIT_TERMINAL_PROMPT: '0' },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^username=some-user$/m);
    assert.match(run.stdout, /^password=FAKE-TOKEN$/m);
  });

  // A second clone of the fixture's origin that can push to it, as another PC would.
  function otherClone(fixture) {
    const other = path.join(fixture.root, 'other');
    git(fixture.root, 'clone', '-q', fixture.origin, other);
    git(other, 'config', 'user.name', 'Other');
    git(other, 'config', 'user.email', 'other@example.com');
    return other;
  }

  // R234-01
  fullTest('origin has a commit the local main lacks: refused at checks before the gate runs, with the pull command', () => {
    const fixture = makeFixture();
    const other = otherClone(fixture);
    commitFile(other, 'elsewhere.txt', 'from another PC\n', 'elsewhere');
    git(other, 'push', '-q', 'origin', 'main');
    const gateMarkerFile = path.join(fixture.root, 'gate.txt');
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', `node "${slash(gateMarker)}" "${slash(gateMarkerFile)}"`]);
    assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'checks');
    assert.equal(json.gateExit, null);
    assert.match(json.state, /nothing changed/);
    assert.ok(json.detail.includes('pull --ff-only origin main'), json.detail);
    assert.equal(fs.existsSync(gateMarkerFile), false);
    assert.equal(git(fixture.main, 'rev-parse', 'HEAD'), mainBefore);
  });

  // R234-01
  fullTest('origin moved during the gate: the rejected push names the undo (reset --keep, ff-only pull, land again), not a push by hand', () => {
    const fixture = makeFixture();
    const other = otherClone(fixture);
    const mover = path.join(fixture.root, 'move-origin.mjs');
    fs.writeFileSync(mover, [
      'import { spawnSync } from "node:child_process";',
      `const cwd = ${JSON.stringify(other)};`,
      'const run = (...args) => spawnSync("git", args, { cwd });',
      'run("commit", "-q", "--allow-empty", "-m", "pushed during the gate");',
      'run("push", "-q", "origin", "main");',
    ].join('\n'));
    const mainBefore = git(fixture.main, 'rev-parse', 'HEAD');
    const { status, json } = land(fixture, ['--gate', `node "${slash(mover)}"`]);
    assert.equal(status, FAILED_EXIT_CODE, JSON.stringify(json));
    assert.equal(json.failedStep, 'push');
    assert.equal(json.pushOk, false);
    assert.ok(json.state.includes(`reset --keep ${mainBefore}`), json.state);
    assert.ok(json.state.includes('pull --ff-only origin main'), json.state);
    assert.equal(json.state.includes('run by hand'), false, json.state);
  });

  // R234-02
  fullTest('a gate that exits 0 and leaves a background program holding its pipes ends with the shell, not after the timeout', () => {
    const fixture = makeFixture();
    const startedAt = Date.now();
    // The background program runs far longer than a landing takes even on a loaded PC, so the check does not hang on
    // the PC's speed: a landing that waited for it would take at least BACKGROUND_SECONDS.
    const BACKGROUND_SECONDS = 60;
    const { status, json } = land(fixture, ['--no-push', '--gate', `sleep ${BACKGROUND_SECONDS} & true`, '--timeout', '0.2']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.gateExit, 0);
    assert.ok(Date.now() - startedAt < (BACKGROUND_SECONDS / 2) * 1000, 'the landing waited for the background program');
  });

  // R234-04
  fullTest('a merge whose diffstat is over 1 MiB (thousands of files) still lands', () => {
    const fixture = makeFixture();
    const bulkDir = path.join(fixture.worktree, 'bulk');
    fs.mkdirSync(bulkDir);
    for (let number = 0; number < 6000; number++) {
      fs.writeFileSync(path.join(bulkDir, `${'long-generated-file-name-'.repeat(4)}${number}.txt`), 'x\n');
    }
    git(fixture.worktree, 'add', '-A');
    git(fixture.worktree, 'commit', '-q', '-m', 'thousands of files');
    const { status, json } = land(fixture, ['--gate', gatePass, '--no-push']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.cleanupOk, true);
    assert.equal(fs.readdirSync(path.join(fixture.main, 'bulk')).length, 6000);
  });

  // R234-05, R234-09
  fullTest('an append-only conflict in a non-ASCII file name lands, with main\'s earlier line first', () => {
    const fixture = makeFixture();
    const name = 'Σημειώσεις-é.md';
    commitFile(fixture.main, name, 'one\n', 'add the notes');
    git(fixture.worktree, 'merge', '-q', '--no-edit', 'main');
    commitFile(fixture.main, name, 'one\nA-01 from main\n', 'main appends');
    commitFile(fixture.worktree, name, 'one\nA-02 from branch\n', 'branch appends');
    const { status, json } = land(fixture, ['--gate', gatePass, '--no-push']);
    assert.equal(status, 0, JSON.stringify(json));
    const text = fs.readFileSync(path.join(fixture.main, name), 'utf8');
    assert.ok(text.indexOf('A-01 from main') > 0 && text.indexOf('A-01 from main') < text.indexOf('A-02 from branch'), text);
  });

  // R234-06
  fullTest('a branch with an upstream that is behind it is still deleted after landing (merged into main is what counts)', () => {
    const fixture = makeFixture();
    git(fixture.worktree, 'push', '-q', '-u', 'origin', BRANCH);
    commitFile(fixture.worktree, 'later.txt', 'after the push\n', 'fix commit after the review push');
    const { status, json } = land(fixture, ['--gate', gatePass, '--no-push']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.cleanupOk, true);
    assert.equal(branchExists(fixture.main, BRANCH), false);
  });

  // R234-07
  fullTest('refusals for a main checkout on another branch and a branch without a worktree name the command to run', () => {
    const fixture = makeFixture();
    git(fixture.main, 'switch', '-q', '-c', 'elsewhere');
    const switched = land(fixture, ['--gate', gatePass]);
    assert.equal(switched.json.failedStep, 'checks');
    assert.ok(switched.json.detail.includes('switch main'), switched.json.detail);
    git(fixture.main, 'switch', '-q', 'main');
    git(fixture.main, 'worktree', 'remove', '--force', fixture.worktree);
    const noWorktree = land(fixture, ['--gate', gatePass]);
    assert.equal(noWorktree.json.failedStep, 'checks');
    assert.ok(noWorktree.json.detail.includes(`worktree add`), noWorktree.json.detail);
  });

  // R234-10
  fullTest('a refused conflict names merge-keep-both as the refuser and lists its own refusals, not "all are not append-only"', () => {
    const fixture = makeFixture();
    commitFile(fixture.main, 'readme.txt', 'main edit\n', 'main edits line one');
    commitFile(fixture.worktree, 'readme.txt', 'branch edit\n', 'branch edits line one');
    const { json } = land(fixture, ['--gate', gatePass]);
    assert.equal(json.failedStep, 'merge-main');
    assert.ok(json.detail.includes('merge-keep-both refused'), json.detail);
    assert.equal(json.detail.includes('is not append-only: merge-keep-both'), false, json.detail);
  });
});

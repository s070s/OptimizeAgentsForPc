// Checks gated-ship's gated-push.mjs on throwaway repos: a scratch bare remote and a work checkout, never a real remote.
// Covers the dry run, a failing check that stops before the push, the per-step timeout (whole process tree) and the
// --from-log match on branch and commit.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SCRIPT = path.join(target.treeDir, 'skills', 'gated-ship', 'scripts', 'gated-push.mjs');
  const RUN_TIMEOUT_MS = 60000;
  const STEP_FAILED_EXIT_CODE = 1;
  // The sleeper step must start node twice and record its grandchild's pid before this limit; the script has no ready
  // signal, so the limit fits two cold node starts on a slow, loaded PC (the test always lasts the whole limit).
  const TINY_STEP_TIMEOUT_MINUTES = '0.3'; // 18 seconds
  const PASSING_STEP = 'node -e "process.exit(0)"';
  const FAILING_STEP = 'node -e "process.exit(3)"';

  let testDir;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-gated-push-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(testDir, { recursive: true });
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function git(cwd, ...args) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr}`);
    return result.stdout.trim();
  }

  // A bare origin that already has main, and a work checkout one commit ahead of it (so a push changes origin).
  function makeFixture() {
    const root = path.join(testDir, crypto.randomBytes(4).toString('hex'));
    const origin = path.join(root, 'origin.git');
    const work = path.join(root, 'work');
    fs.mkdirSync(origin, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    git(work, 'init', '-q', '-b', 'main');
    git(work, 'config', 'user.name', 'Test');
    git(work, 'config', 'user.email', 'test@example.com');
    git(work, 'config', 'core.autocrlf', 'false');
    git(work, 'remote', 'add', 'origin', origin);
    for (const name of ['first', 'second']) {
      fs.writeFileSync(path.join(work, `${name}.txt`), `${name}\n`);
      git(work, 'add', '.');
      git(work, 'commit', '-q', '-m', name);
      if (name === 'first') git(work, 'push', '-q', '-u', 'origin', 'main');
    }
    return { root, origin, work, logFile: path.join(root, 'gate.log') };
  }

  function gatedPush(fixture, args) {
    const run = spawnSync(process.execPath, [SCRIPT, '--repo', fixture.work, ...args], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    const summaryLine = (run.stdout || '').split(/\r?\n/).filter(line => line.startsWith('SUMMARY ')).pop();
    return { status: run.status, summary: summaryLine ? JSON.parse(summaryLine.slice('SUMMARY '.length)) : null, stderr: run.stderr, stdout: run.stdout };
  }

  function originHas(fixture, branch) {
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: fixture.origin }).status === 0;
  }

  test('--dry-run runs the checks and pushes nothing', () => {
    const fixture = makeFixture();
    const originBefore = git(fixture.origin, 'rev-parse', 'main');
    const run = gatedPush(fixture, ['--chain', `${PASSING_STEP} && ${PASSING_STEP}`, '--dry-run']);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(run.summary.stepsPassed, 2);
    assert.equal(run.summary.pushed, false);
    assert.match(run.summary.reason, /^dry run/);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), originBefore);
  });

  test('a passing chain pushes exactly the tested commit', () => {
    const fixture = makeFixture();
    const run = gatedPush(fixture, ['--chain', PASSING_STEP]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(run.summary.pushed, true);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), git(fixture.work, 'rev-parse', 'HEAD'));
  });

  test('a failing check stops before the push and later steps do not run', () => {
    const fixture = makeFixture();
    const originBefore = git(fixture.origin, 'rev-parse', 'main');
    const afterMarker = path.join(fixture.root, 'after.txt').replace(/\\/g, '/');
    const run = gatedPush(fixture, ['--chain', `${FAILING_STEP} && node -e "require('fs').writeFileSync('${afterMarker}','x')"`]);
    assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
    assert.equal(run.summary.pushed, false);
    assert.match(run.summary.reason, /^step failed/);
    assert.equal(fs.existsSync(afterMarker), false);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), originBefore);
  });

  function isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  }

  test('--step-timeout stops a hanging step, kills its whole process tree and does not push', async () => {
    const fixture = makeFixture();
    const originBefore = git(fixture.origin, 'rev-parse', 'main');
    const pidFile = path.join(fixture.root, 'grandchild.pid');
    const sleeper = path.join(fixture.root, 'spawn-sleeper.mjs');
    fs.writeFileSync(sleeper, [
      'import { spawn } from "node:child_process";',
      'import fs from "node:fs";',
      'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 90000)"], { stdio: "ignore" });',
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    let grandchildPid = null;
    try {
      const run = gatedPush(fixture, ['--chain', `node "${sleeper}"`, '--step-timeout', TINY_STEP_TIMEOUT_MINUTES]);
      assert.ok(fs.existsSync(pidFile), `the step never recorded its grandchild pid before the timeout: ${run.stdout}${run.stderr}`);
      grandchildPid = Number(fs.readFileSync(pidFile, 'utf8'));
      assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
      assert.match(run.summary.reason, /timed out/);
      assert.equal(run.summary.pushed, false);
      assert.equal(git(fixture.origin, 'rev-parse', 'main'), originBefore);
      for (let attempt = 0; attempt < 20 && isAlive(grandchildPid); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      assert.equal(isAlive(grandchildPid), false, 'the step grandchild still runs after the timeout');
    } finally {
      if (grandchildPid && isAlive(grandchildPid)) process.kill(grandchildPid);
    }
  });

  // A background program that holds the step's output pipes must not make the step wait for --step-timeout.
  test('a step that leaves a background program holding its output ends with its shell, not at --step-timeout', () => {
    const fixture = makeFixture();
    const holder = path.join(fixture.root, 'leave-holder.mjs');
    fs.writeFileSync(holder, [
      'import { spawn } from "node:child_process";',
      'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit", detached: true });',
      'child.unref();',
    ].join('\n'));
    const started = Date.now();
    const run = gatedPush(fixture, ['--dry-run', '--chain', `node "${holder}"`, '--step-timeout', '0.3']);
    const seconds = (Date.now() - started) / 1000;
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.doesNotMatch(run.stdout, /TIMEOUT/);
    assert.ok(seconds < 15, `the step waited ${seconds}s for the pipes`);
  });

  test('--step-timeout must be a positive number', () => {
    const fixture = makeFixture();
    const run = gatedPush(fixture, ['--chain', PASSING_STEP, '--step-timeout', '0']);
    assert.equal(run.status, 2, run.stdout + run.stderr);
  });

  test('--from-log pushes after a passed dry run of the same branch and commit', () => {
    const fixture = makeFixture();
    git(fixture.work, 'checkout', '-q', '--detach');
    const dryRun = gatedPush(fixture, ['--chain', PASSING_STEP, '--branch', 'main', '--dry-run', '--log', fixture.logFile]);
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
    const run = gatedPush(fixture, ['--from-log', fixture.logFile, '--branch', 'main', '--chain', PASSING_STEP]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), git(fixture.work, 'rev-parse', 'HEAD'));
  });

  // R5-17
  test('--from-log refuses a dry-run log made for other checks or another remote, and pushes nothing', () => {
    const fixture = makeFixture();
    const originBefore = git(fixture.origin, 'rev-parse', 'main');
    const dryRun = gatedPush(fixture, ['--chain', PASSING_STEP, '--dry-run', '--log', fixture.logFile]);
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
    for (const otherArguments of [['--chain', `${PASSING_STEP} && ${PASSING_STEP}`], ['--chain', PASSING_STEP, '--e2e', PASSING_STEP], ['--chain', PASSING_STEP, '--remote', 'elsewhere'], []]) {
      const run = gatedPush(fixture, ['--from-log', fixture.logFile, ...otherArguments]);
      assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
      assert.match(run.summary.reason, /--from-log refused: .*other checks/);
    }
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), originBefore);
  });

  // R5-01
  test('a failing e2e run ends the gate at once: one FAIL line, e2ePassed 0, a reason naming run 1', () => {
    const fixture = makeFixture();
    const originBefore = git(fixture.origin, 'rev-parse', 'main');
    const run = gatedPush(fixture, ['--chain', PASSING_STEP, '--e2e', FAILING_STEP, '--runs', '3']);
    assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
    assert.equal(run.stdout.split(/\r?\n/).filter(line => /^FAIL .*exit=3/.test(line)).length, 1, run.stdout);
    assert.equal(run.summary.e2ePassed, 0);
    assert.equal(run.summary.e2eTotal, 3);
    assert.match(run.summary.reason, /^e2e run 1\/3 failed/);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), originBefore);
  });

  // R5-02
  test('a failed step shows the end of its own output next to the FAIL line and in --log; a passing step adds nothing', () => {
    const fixture = makeFixture();
    const noisy = 'node -e "console.log(\'quiet line\'); console.error(\'BOOM happened\'); process.exit(3)"';
    const run = gatedPush(fixture, ['--chain', noisy, '--log', fixture.logFile]);
    assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
    assert.match(run.stdout, /last \d+ lines of the failed step[\s\S]*BOOM happened[\s\S]*FAIL {2}exit=3/);
    assert.match(fs.readFileSync(fixture.logFile, 'utf8'), /BOOM happened/);
    const passing = gatedPush(fixture, ['--chain', PASSING_STEP, '--dry-run']);
    assert.doesNotMatch(passing.stdout, /last \d+ lines/);
  });

  // R5-18
  test('a flag value that starts with -- is accepted unless it is exactly another flag', () => {
    const fixture = makeFixture();
    const accepted = gatedPush(fixture, ['--step', '--not-a-command']);
    assert.equal(accepted.status, STEP_FAILED_EXIT_CODE, 'the value was taken as a step, which then failed: not exit 2');
    assert.match(accepted.summary.reason, /^step failed: --not-a-command/);
    const refused = gatedPush(fixture, ['--chain', '--dry-run']);
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  });

  // R5-03
  test('step 4 of SKILL.md names heavy.mjs for the gate call and gives the chain form with --cache', () => {
    const skill = fs.readFileSync(path.join(target.treeDir, 'skills', 'gated-ship', 'SKILL.md'), 'utf8');
    const step4 = skill.slice(skill.indexOf('4. **Run the gate**'), skill.indexOf('5. **On failure'));
    assert.match(step4, /through `heavy\.mjs`/);
    assert.match(step4, /heavy\.mjs --gate --cache -- <suite>/);
    assert.match(step4, /no `--cache` on this call/);
    assert.match(step4, /heavy\.mjs --gate -- node "<…>\/gated-push\.mjs"/);
  });

  test('the full-suite rule and the e2e skill run their jobs through heavy.mjs --gate, and the e2e skill names PLAYWRIGHT_CORE', () => {
    // rules/tests.md is not in every client's render; the shared source is the one to check
    const rules = fs.readFileSync(new URL('../../core/rules/tests.md', import.meta.url), 'utf8');
    assert.match(rules, /through `heavy\.mjs --cache --gate`/);
    const e2e = fs.readFileSync(path.join(target.treeDir, 'skills', 'playwright-e2e', 'SKILL.md'), 'utf8');
    // the TEMP/TMP override sits inside the job (env), so heavy.mjs keeps its own locks and logs in the real temp folder
    assert.match(e2e, /heavy\.mjs --gate -- env TEMP="<temp>\/browser-profiles" TMP="<temp>\/browser-profiles" npx playwright test/);
    assert.match(e2e, /`PLAYWRIGHT_CORE` \(or `PLAYWRIGHT_CORE_DIR`\)/);
  });

  test('--from-log refuses a dry-run log made for another branch', () => {
    const fixture = makeFixture();
    git(fixture.work, 'checkout', '-q', '--detach');
    const dryRun = gatedPush(fixture, ['--chain', PASSING_STEP, '--branch', 'main', '--dry-run', '--log', fixture.logFile]);
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
    const run = gatedPush(fixture, ['--from-log', fixture.logFile, '--branch', 'release']);
    assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
    assert.match(run.summary.reason, /--from-log refused/);
    assert.equal(originHas(fixture, 'release'), false);
  });

  test('--from-log refuses a log of another commit', () => {
    const fixture = makeFixture();
    const dryRun = gatedPush(fixture, ['--chain', PASSING_STEP, '--dry-run', '--log', fixture.logFile]);
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr);
    fs.writeFileSync(path.join(fixture.work, 'third.txt'), 'third\n');
    git(fixture.work, 'add', '.');
    git(fixture.work, 'commit', '-q', '-m', 'third');
    const originBefore = git(fixture.origin, 'rev-parse', 'main');
    const run = gatedPush(fixture, ['--from-log', fixture.logFile]);
    assert.equal(run.status, STEP_FAILED_EXIT_CODE, run.stdout + run.stderr);
    assert.match(run.summary.reason, /--from-log refused/);
    assert.equal(git(fixture.origin, 'rev-parse', 'main'), originBefore);
  });

  // R234-03
  test('the landing gate example in SKILL.md is written with heavy.mjs --gate (30 minutes of waiting, first in line)', () => {
    const skill = fs.readFileSync(path.join(target.treeDir, 'skills', 'gated-ship', 'SKILL.md'), 'utf8');
    assert.match(skill, /heavy\.mjs --gate --cache -- <suite>/);
    assert.doesNotMatch(skill, /heavy\.mjs --cache -- <suite>/);
  });
});

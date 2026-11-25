// hooks/cc/user-prompt-submit.js: the "now <time> | elapsed <hh:mm:ss>" line the estimate-deadline skill reads, and
// the session start file behind it (hooks/cc/timefmt.js). It runs against the scratch render of every client
// (tests/support/rendered-clients.mjs) with TEMP in a scratch folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_CLIENTS, describeEachClient, hookEnvironment, makeScratchTemp } from '../support/rendered-clients.mjs';

const RUN_TIMEOUT_MS = 30000;
const SECONDS_PER_HOUR = 3600;
const LINE_PATTERN = /^now (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}) \| elapsed (\d+):(\d{2}):(\d{2})$/m;

describeEachClient(ALL_CLIENTS, target => {
  const HOOK = path.join(target.treeDir, 'hooks', 'cc', 'user-prompt-submit.js');
  const HOOK_TEMP = makeScratchTemp('user-prompt-submit-temp');
  const startFile = sessionId => path.join(HOOK_TEMP, target.tempName, `session-${sessionId}.start`);
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  function runPrompt(sessionId) {
    const input = JSON.stringify({ session_id: sessionId, permission_mode: 'default' });
    const result = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: hookEnvironment(HOOK_TEMP), timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }

  // the elapsed time of a printed line, in seconds
  function elapsedSeconds(output) {
    const match = LINE_PATTERN.exec(output);
    assert.ok(match, `no "now ... | elapsed ..." line in: ${output}`);
    return Number(match[2]) * SECONDS_PER_HOUR + Number(match[3]) * 60 + Number(match[4]);
  }

  function writeStart(sessionId, content) {
    fs.mkdirSync(path.dirname(startFile(sessionId)), { recursive: true });
    fs.writeFileSync(startFile(sessionId), content);
  }

  test('the first prompt of a session shows elapsed 00:00:00 and writes the start file; the second reads it', () => {
    const first = runPrompt('first');
    assert.match(first, /\| elapsed 00:00:0\d$/m);
    const stored = Number(fs.readFileSync(startFile('first'), 'utf8').trim());
    assert.ok(Math.abs(stored - nowSeconds()) < 30, `start file holds epoch seconds, got ${stored}`);
    writeStart('first', String(nowSeconds() - 3725));
    const second = elapsedSeconds(runPrompt('first'));
    assert.ok(second >= 3725 && second < 3760, `1 h 2 min 5 s elapsed, got ${second} s`);
  });

  test('hours past 99 keep their digits', () => {
    writeStart('long', String(nowSeconds() - 100 * SECONDS_PER_HOUR - 61));
    assert.match(runPrompt('long'), /\| elapsed 100:01:(?:0[1-9]|[1-5]\d)$/m);
  });

  test('a corrupt start file counts from now instead of failing', () => {
    writeStart('corrupt', 'not a time');
    assert.ok(elapsedSeconds(runPrompt('corrupt')) < 30);
  });

  test('a start file of an older run, holding a date text, is parsed', () => {
    const twoHoursAgo = new Date(Date.now() - 2 * SECONDS_PER_HOUR * 1000).toISOString();
    writeStart('dated', twoHoursAgo);
    const elapsed = elapsedSeconds(runPrompt('dated'));
    assert.ok(elapsed >= 2 * SECONDS_PER_HOUR && elapsed < 2 * SECONDS_PER_HOUR + 60, `two hours, got ${elapsed} s`);
  });

  test('a start time in the future never shows a negative elapsed time', () => {
    writeStart('future', String(nowSeconds() + SECONDS_PER_HOUR));
    assert.ok(elapsedSeconds(runPrompt('future')) < 30);
  });
});

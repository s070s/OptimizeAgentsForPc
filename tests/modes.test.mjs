// Checks the Bypass line of user-prompt-submit.js (shown only in bypassPermissions mode) and how the plugin turns an
// OpenCode agent into a permission mode. TEMP/TMP point to <tmp>/claude/test-<random>, so hooks.log and session
// files stay there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USER_PROMPT_SUBMIT = path.join(REPO_DIR, 'opencode', 'hooks', 'cc', 'user-prompt-submit.js');
const HOOK_TIMEOUT_MS = 10000;
const BYPASS_LINE = /^mode bypassPermissions: ask-first items are approved$/m;

let testDir;

before(() => {
  testDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(path.join(testDir, 'claude'), { recursive: true });
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function promptNote(mode) {
  const env = { ...process.env, TEMP: testDir, TMP: testDir, TMPDIR: testDir };
  const input = JSON.stringify({ session_id: 'mode-test', permission_mode: mode });
  const result = spawnSync(process.execPath, [USER_PROMPT_SUBMIT], { input, encoding: 'utf8', env, timeout: HOOK_TIMEOUT_MS });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

test('user-prompt-submit: names Bypass mode, and only Bypass mode', () => {
  const bypass = promptNote('bypassPermissions');
  assert.equal(bypass.status, 0, bypass.stderr);
  assert.match(bypass.stdout, BYPASS_LINE);
  for (const mode of ['default', 'plan', 'acceptEdits']) {
    const other = promptNote(mode);
    assert.equal(other.status, 0, other.stderr);
    assert.doesNotMatch(other.stdout, BYPASS_LINE, mode);
  }
});

test('opencode.json asks for what pre-bash.js asks for in Claude Code, and denies the destructive git forms', () => {
  const config = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'opencode', 'opencode.json'), 'utf8'));
  const bash = config.permission.bash;
  assert.equal(bash['*'], 'allow');
  assert.equal(Object.keys(bash)[0], '*', 'the catch-all comes first: the last matching rule wins');
  for (const pattern of ['git push *', 'git branch -D *', 'gh pr merge *', 'mise use *', 'npm install *', 'pnpm add *', 'pip install *',
    'uv add *', 'rm *', 'Remove-Item *', 'fd *--exec*', 'rg *--pre*', 'git diff *--output*']) {
    assert.equal(bash[pattern], 'ask', pattern);
  }
  for (const pattern of ['git checkout -- *', 'git clean *', 'git reset --hard*']) assert.equal(bash[pattern], 'deny', pattern);
  assert.equal(config.permission.read['*.env'], 'deny');
  const order = Object.keys(config.permission.read);
  assert.ok(order.indexOf('*.env.example') > order.indexOf('*.env.*'), 'the .env.example exception comes after the deny');
});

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
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USER_PROMPT_SUBMIT = path.join(REPO_DIR, 'opencode', 'hooks', 'cc', 'user-prompt-submit.js');
const HOOK_TIMEOUT_MS = 10000;
const { anySegmentAsks, effectiveBashAction, wildcardMatches } = await import(pathToFileURL(path.join(REPO_DIR, 'opencode', 'hooks', 'guard-core.mjs')).href);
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

// OpenCode's matcher (ported in guard-core.mjs) against the repo's own patterns: what really asks, what only looks like it does.
test('opencode.json: the ask patterns reach the wrapped and flagged forms, the deny patterns the destructive git forms', () => {
  const config = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'opencode', 'opencode.json'), 'utf8'));
  assert.equal(Object.keys(config.permission.bash)[0], '*', 'the catch-all comes first: the last matching rule wins');
  const rules = Object.entries(config.permission.bash);
  const action = command => effectiveBashAction(command, rules);
  for (const command of ['git push', 'git push origin main', 'git -C ../x push', 'git -c k=v push origin', 'git branch -D x', 'gh pr merge 5', 'mise use node',
    'npm install', 'npm install x', 'npm --prefix x install', 'npm -g i x', 'pnpm add x', 'yarn', 'yarn add x', 'pip install x', 'python3 -m pip install x',
    'py -m pip install x', 'uv add x', 'rm -rf x', 'Remove-Item x', 'fd -x echo', 'rg --pre cat x', 'git diff --output=f']) {
    assert.equal(action(command), 'ask', command);
  }
  for (const command of ['git checkout -- a', 'git clean', 'git clean -fd', 'git reset --hard HEAD~1']) assert.equal(action(command), 'deny', command);
  for (const command of ['git status', 'git log -n 3', 'yarn run build', 'npm run build', 'npm test', 'git branch', 'echo push']) assert.equal(action(command), 'allow', command);
  // OpenCode checks every command of a command line on its own
  for (const command of ['git add -A && git commit -m x && git push', 'cd sub && npm install']) assert.ok(anySegmentAsks(command, rules), command);
  for (const command of ['npm run build && bash -c "npm install left-pad"', 'git -C . fetch && bash -c "git push"', 'npm run install-hooks']) assert.ok(!anySegmentAsks(command, rules), command);
  // what the matcher cannot see through: the guard refuses these (tests/guard-core.test.mjs)
  for (const command of ['bash -c "git push"', 'xargs rm', 'pwsh -Command "rm x"']) assert.equal(action(command), 'allow', command);
  assert.equal(config.permission.read['*.env'], 'deny');
  const order = Object.keys(config.permission.read);
  assert.ok(order.indexOf('*.env.example') > order.indexOf('*.env.*'), 'the .env.example exception comes after the deny');
});

test('wildcardMatches: backslashes count as slashes, * is any text, a trailing " *" is optional, case is ignored, . matches a newline', () => {
  assert.ok(wildcardMatches('git push', 'git push *'));
  assert.ok(wildcardMatches('git push origin', 'git push *'));
  assert.ok(!wildcardMatches('git pusher', 'git push *'));
  assert.ok(wildcardMatches('GIT PUSH x', 'git push *'));
  assert.ok(wildcardMatches('C:\\Users\\x\\Temp\\claude\\a', '*/Temp/claude/*'));
  assert.ok(wildcardMatches('echo a\nb', 'echo *'));
  assert.ok(wildcardMatches('a.b', 'a.b') && !wildcardMatches('axb', 'a.b'), 'a dot in a pattern is a dot');
  assert.ok(wildcardMatches('a?', 'a?') && wildcardMatches('ab', 'a?'));
  assert.equal(effectiveBashAction('x', [['*', 'allow'], ['x', 'ask'], ['*', 'deny']]), 'deny', 'the last match wins');
  assert.equal(effectiveBashAction('x', [['y', 'ask']]), null);
});

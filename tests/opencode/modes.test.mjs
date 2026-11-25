// Checks the Bypass line of user-prompt-submit.js (shown only in bypassPermissions mode) and the OpenCode 2
// permission rules of opencode.json, in a scratch render of the opencode tree. TEMP/TMP point to a scratch folder, so
// hooks.log and session files stay there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { SCRATCH_BASE, renderClients } from '../support/rendered-clients.mjs';

const TREE_DIR = renderClients(['opencode'])[0].treeDir;
const USER_PROMPT_SUBMIT = path.join(TREE_DIR, 'hooks', 'cc', 'user-prompt-submit.js');
const HOOK_TIMEOUT_MS = 10000;
const BYPASS_LINE = /^mode bypassPermissions: ask-first items are approved$/m;

let testDir;

before(() => {
  testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(path.join(testDir, 'opencode'), { recursive: true });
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

// OpenCode 2's resource matching (docs/OPENCODE-FACTS.md): backslashes count as slashes, `*` is any text including
// `/`, `?` one character, a pattern ending in " *" also matches the bare command, case is ignored on Windows.
function wildcardMatches(text, pattern) {
  const value = String(text).replace(/\\/g, '/');
  let source = String(pattern).replace(/\\/g, '/').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  if (source.endsWith(' .*')) source = `${source.slice(0, -3)}( .*)?`;
  return new RegExp(`^${source}$`, 'si').test(value);
}

// What OpenCode does with one action and resource under these rules: the last matching rule wins; null without a match.
function effectOf(rules, action, resource) {
  let effect = null;
  for (const rule of rules) if ((rule.action === action || rule.action === '*') && wildcardMatches(resource, rule.resource)) effect = rule.effect;
  return effect;
}

test('wildcardMatches: backslashes count as slashes, * is any text, a trailing " *" is optional, case is ignored', () => {
  assert.ok(wildcardMatches('git push', 'git push *'));
  assert.ok(wildcardMatches('git push origin', 'git push *'));
  assert.ok(!wildcardMatches('git pusher', 'git push *'));
  assert.ok(wildcardMatches('GIT PUSH x', 'git push *'));
  assert.ok(wildcardMatches('C:\\Users\\x\\Temp\\opencode\\a', '*/Temp/opencode/*'));
  assert.ok(wildcardMatches('a.b', 'a.b') && !wildcardMatches('axb', 'a.b'), 'a dot in a pattern is a dot');
  assert.equal(effectOf([{ action: 'x', resource: '*', effect: 'allow' }, { action: 'x', resource: 'y', effect: 'deny' }], 'x', 'y'), 'deny', 'the last match wins');
});

// The rules are the backstop for when no guard runs (node missing): the guard itself turns every pre-bash ask into
// OpenCode's dialog (tests/opencode/guard-core.test.mjs), whatever form the command has.
test('opencode.json: the ask rules reach the plain and flagged forms, the deny rules the destructive git forms', () => {
  const config = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'opencode.json'), 'utf8'));
  const rules = config.permissions;
  const shellRules = rules.filter(rule => rule.action === 'shell');
  assert.deepEqual([shellRules[0].resource, shellRules[0].effect], ['*', 'allow'], 'the catch-all comes first: the last matching rule wins');
  const shell = command => effectOf(rules, 'shell', command);
  for (const command of ['git push', 'git push origin main', 'git -C ../x push', 'git -c k=v push origin', 'git branch -D x', 'gh pr merge 5', 'mise use node',
    'npm install', 'npm install x', 'npm --prefix x install', 'npm -g i x', 'pnpm add x', 'yarn', 'yarn add x', 'pip install x', 'python3 -m pip install x',
    'py -m pip install x', 'uv add x', 'rm -rf x', 'Remove-Item x', 'fd -x echo', 'rg --pre cat x', 'git diff --output=f']) {
    assert.equal(shell(command), 'ask', command);
  }
  for (const command of ['git checkout -- a', 'git clean', 'git clean -fd', 'git reset --hard HEAD~1']) assert.equal(shell(command), 'deny', command);
  for (const command of ['git status', 'git log -n 3', 'yarn run build', 'npm run build', 'npm test', 'git branch', 'echo push']) assert.equal(shell(command), 'allow', command);
  assert.equal(effectOf(rules, 'read', 'C:\\project\\.env'), 'deny');
  assert.equal(effectOf(rules, 'read', 'C:\\project\\.env.local'), 'deny');
  assert.equal(effectOf(rules, 'read', 'C:\\project\\.env.example'), 'allow', 'the .env.example exception comes after the deny');
  assert.equal(effectOf(rules, 'read', 'C:\\project\\src\\a.ts'), 'allow');
});

// '*.env.*' also denied TypeScript files named after process.env (src/process.env.d.ts) with OpenCode's bare refusal,
// though the hooks read them. The native read rules now deny every name the hooks' secret list holds and the *.env
// files (kept as a native extra), and allow those code files and the .env templates.
test('opencode.json: the native read denies cover every secret name of the hooks and leave .env-named code files readable', () => {
  const secrets = createRequire(import.meta.url)(path.join(TREE_DIR, 'hooks', 'cc', 'secrets.js'));
  const rules = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'opencode.json'), 'utf8')).permissions;
  const folder = 'C:\\project\\docker';
  const read = name => effectOf(rules, 'read', `${folder}\\${name}`);
  for (const name of ['.env', '.env.local', '.env.production', '.env.qa', '.env.ts', '.env.d.ts', '.envrc', 'mise.local.toml', 'cert.pem', 'server.key', 'id_rsa', 'id_ed25519']) {
    assert.ok(secrets.isSecretPath(`${folder}\\${name}`), `${name} is a secret for the hooks`);
    assert.equal(read(name), 'deny', name);
  }
  assert.equal(effectOf(rules, 'read', '.env.local'), 'deny', 'a bare relative name');
  for (const name of ['process.env.d.ts', 'config.env.ts', '.env.example', '.env.sample', '.env.template', '.env.dist', 'readme.md']) {
    assert.ok(!secrets.isSecretPath(`${folder}\\${name}`), `${name} is no secret for the hooks`);
    assert.equal(read(name), 'allow', name);
  }
  assert.equal(read('app.env'), 'deny', 'a *.env file stays denied natively');
});

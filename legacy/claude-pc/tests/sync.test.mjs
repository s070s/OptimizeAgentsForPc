// Runs sync.ps1 from a scratch live config dir into a scratch repo, both in <tmp>/claude/test-<random>; the real
// ~/.claude and this repo's claude/ folder are never read or written. A fake `claude` (a .cmd first on PATH) prints
// the plugin lists, with a notice line before the JSON as the real CLI sometimes does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNC = path.join(REPO_DIR, 'sync.ps1');
const PWSH_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
const SCRIPT_TIMEOUT_MS = 3 * 60 * 1000;
const ANSI_CODES = /\x1b\[[0-9;]*m/g;
const NOTICE_LINE = 'Update available: claude 9.9.9 (run claude update)';
const FAKE_PLUGINS = [{ id: 'tool-a@market', scope: 'user', enabled: true }];
const FAKE_MARKETPLACES = [{ name: 'market', source: 'github', repo: 'owner/market' }];
const FAKE_CLAUDE = ['@echo off', 'if "%2"=="marketplace" (type "%~dp0marketplaces.txt") else (type "%~dp0plugins.txt")', ''];

const pwshAvailable = spawnSync('pwsh', [...PWSH_ARGS, '-Command', 'exit 0'], { timeout: SCRIPT_TIMEOUT_MS }).status === 0;
const noPwsh = pwshAvailable ? false : 'pwsh is not installed';

let scratchDir;
let binDir;
let tempDir;
let caseNumber = 0;

before(() => {
  scratchDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  binDir = path.join(scratchDir, 'bin');
  tempDir = path.join(scratchDir, 'tmp');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'claude.cmd'), FAKE_CLAUDE.join('\r\n'));
  fs.writeFileSync(path.join(binDir, 'plugins.txt'), `${NOTICE_LINE}\n${JSON.stringify(FAKE_PLUGINS, null, 2)}\n`);
  fs.writeFileSync(path.join(binDir, 'marketplaces.txt'), `${JSON.stringify(FAKE_MARKETPLACES, null, 2)}\n`);
});

after(() => {
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

// A fresh live config dir and a fresh git repo (sync ends with `git status`) per test.
function newCase() {
  caseNumber += 1;
  const caseDir = path.join(scratchDir, `case-${caseNumber}`);
  const configDir = path.join(caseDir, 'config');
  const repoDir = path.join(caseDir, 'repo');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'claude'), { recursive: true });
  spawnSync('git', ['init', '-q', repoDir], { timeout: SCRIPT_TIMEOUT_MS });
  return { configDir, repoDir, repoClaude: path.join(repoDir, 'claude') };
}

function runSync(scratch, extraArgs = []) {
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, CLAUDE_CONFIG_DIR: scratch.configDir, PATH: `${binDir};${process.env.PATH}` };
  const args = [...PWSH_ARGS, '-File', SYNC, '-ConfigDir', scratch.configDir, '-RepoDir', scratch.repoDir, ...extraArgs];
  const result = spawnSync('pwsh', args, { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS });
  // pwsh colours its error text where NO_COLOR is unset (CI): drop the colour codes before matching messages
  const output = `${result.stdout || ''}${result.stderr || ''}`.replace(ANSI_CODES, '');
  return { status: result.status, output };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeLiveSettings(scratch, settings) {
  fs.writeFileSync(path.join(scratch.configDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
}

// Fake secrets, built from parts so no file holds a token-shaped literal.
const SECRET_ENV = {
  MY_API_KEY: 'plain-by-name',
  GH_PAT: 'by-name-only',
  ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer abc123',
  PROXY_LOGIN: `Basic ${Buffer.from('user:pass').toString('base64')}`,
  DATABASE_URL: 'postgres://app:hunter2@db.example/app',
  RELEASE_ID: `ghp${'_'}${'a'.repeat(36)}`,
  MODEL_GATEWAY: `sk${'-'}ant-${'b'.repeat(24)}`,
  ID_THING: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c2lnbmF0dXJl'].join('.'),
  BUILD_VALUE: 'f3a9'.repeat(10),
  DB_CONN: 'server=db;user=app',
};
// Harmless names that contain a short secret word (PAT, CONN) and a long dotted id must stay.
const PLAIN_ENV = {
  CI: 'true', PAGER: 'cat', NODE_OPTIONS: '--max-old-space-size=4096', HOME_HINT: 'C:/Users/someone/projects',
  NODE_PATH: 'C:/node/lib', PYTHONPATH: 'C:/py/lib', CLAUDE_CODE_AUTO_CONNECT_IDE: 'false',
  MODEL_ID: 'global.anthropic.claude-opus-4-5-20251101-v1',
};

test('sync: leaves out env values whose name or value looks secret and records their names', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLiveSettings(scratch, { env: { ...SECRET_ENV, ...PLAIN_ENV } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settingsText = fs.readFileSync(path.join(scratch.repoClaude, 'settings.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(settingsText).env).sort(), Object.keys(PLAIN_ENV).sort());
  for (const value of Object.values(SECRET_ENV)) assert.ok(!settingsText.includes(value), `${value} reached the repo`);
  const meta = readJson(path.join(scratch.repoClaude, 'settings.meta.json'));
  assert.deepEqual(meta.secretEnvKeys, Object.keys(SECRET_ENV).sort());
  assert.match(result.output, new RegExp(`${Object.keys(SECRET_ENV).length} secret env key\\(s\\) left out`));
});

test('sync: replaces the config dir by tokens only as a whole path, not inside a sibling path', { skip: noPwsh }, () => {
  const scratch = newCase();
  const forward = scratch.configDir.replace(/\\/g, '/');
  const backslash = scratch.configDir.replace(/\//g, '\\');
  // the long form of the path: differs from os.tmpdir()'s where TEMP holds an 8.3 short name (CI's RUNNER~1)
  const longForward = fs.realpathSync.native(scratch.configDir).replace(/\\/g, '/');
  writeLiveSettings(scratch, {
    env: { OWN_HOOK: `${forward}/hooks/x.js`, OWN_DIR: backslash, SIBLING: `${forward}-other/x.js`, SIBLING_FILE: `${backslash}.json`,
      OWN_LONG: `${longForward}/rules` },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: `node "${forward}/hooks/stop.js"` }] }] },
  });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(scratch.repoClaude, 'settings.json'));
  assert.equal(settings.env.OWN_HOOK, '<CFG>/hooks/x.js');
  assert.equal(settings.env.OWN_DIR, '<CFGW>');
  assert.equal(settings.env.OWN_LONG, '<CFG>/rules');
  assert.equal(settings.env.SIBLING, `${forward}-other/x.js`);
  assert.equal(settings.env.SIBLING_FILE, `${backslash}.json`);
  assert.equal(settings.hooks.Stop[0].hooks[0].command, 'node "<CFG>/hooks/stop.js"');
});

const HOUR_MS = 60 * 60 * 1000;

function setModifiedTime(filePath, millisecondsAgo) {
  const time = new Date(Date.now() - millisecondsAgo);
  fs.utimesSync(filePath, time, time);
}

// A repo copy edited after the live copy (pulled, not applied by bootstrap.ps1 yet), for a file sync rebuilds.
function writeNewerRepoFile(scratch, name, text) {
  writeLiveSettings(scratch, { env: { CI: 'true' } });
  setModifiedTime(path.join(scratch.configDir, 'settings.json'), 2 * HOUR_MS);
  const repoPath = path.join(scratch.repoClaude, name);
  fs.writeFileSync(repoPath, text);
  setModifiedTime(repoPath, HOUR_MS);
  return repoPath;
}

for (const name of ['settings.json', 'plugins.json']) {
  test(`sync: refuses to overwrite a newer repo ${name} without -Force, and -DryRun only warns`, { skip: noPwsh }, () => {
    const scratch = newCase();
    const repoText = '{ "edited": "in the repo" }\n';
    const repoPath = writeNewerRepoFile(scratch, name, repoText);
    const refused = runSync(scratch);
    assert.notEqual(refused.status, 0, refused.output);
    // pwsh wraps a long error message onto lines that start with "|"
    assert.match(refused.output, new RegExp(`newer than the live copy.*overwrite:[\\s|]*${name.replace('.', '\\.')}`, 's'));
    assert.equal(fs.readFileSync(repoPath, 'utf8'), repoText);
    const dryRun = runSync(scratch, ['-DryRun']);
    assert.equal(dryRun.status, 0, dryRun.output);
    assert.match(dryRun.output, new RegExp(name.replace('.', '\\.')));
    assert.equal(fs.readFileSync(repoPath, 'utf8'), repoText);
    const forced = runSync(scratch, ['-Force']);
    assert.equal(forced.status, 0, forced.output);
    assert.notEqual(fs.readFileSync(repoPath, 'utf8'), repoText);
  });
}

const SECRET_FILES = ['.env', '.env.local', '.envrc', 'mise.local.toml', 'server.pem', 'signing.key', 'id_rsa',
  'id_rsa.pub', 'credentials.json', 'settings.local.json', '.venv/lib/site.py'];

test('sync: never copies secret files or virtual environments from the synced folders', { skip: noPwsh }, () => {
  const scratch = newCase();
  const skillDir = path.join(scratch.configDir, 'skills', 'demo');
  for (const name of ['SKILL.md', ...SECRET_FILES]) {
    fs.mkdirSync(path.dirname(path.join(skillDir, name)), { recursive: true });
    fs.writeFileSync(path.join(skillDir, name), 'x\n');
  }
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const repoSkillDir = path.join(scratch.repoClaude, 'skills', 'demo');
  assert.deepEqual(fs.readdirSync(repoSkillDir), ['SKILL.md']);
});

test('sync: the plugin export skips a notice line printed before the JSON', { skip: noPwsh }, () => {
  const scratch = newCase();
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const plugins = readJson(path.join(scratch.repoClaude, 'plugins.json'));
  assert.deepEqual(plugins.plugins.map(plugin => plugin.id), ['tool-a@market']);
  assert.deepEqual(plugins.marketplaces.map(marketplace => marketplace.name), ['market']);
});

// A lean PC: an inventory with plugins this PC did not install, and a repo copy synced earlier from a fuller PC.
function writeLeanPcCase(scratch, repoSettings, repoPlugins) {
  const inventoryDir = path.join(scratch.configDir, 'skills', 'fresh-pc-setup');
  fs.mkdirSync(inventoryDir, { recursive: true });
  const inventory = { plugins: ['aaa@market', 'tool-a@market', 'tool-b@market'].map(id => ({ id, tier: 'optional' })) };
  fs.writeFileSync(path.join(inventoryDir, 'inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`);
  for (const [name, document] of [['settings.json', repoSettings], ['plugins.json', repoPlugins]]) {
    const repoPath = path.join(scratch.repoClaude, name);
    fs.writeFileSync(repoPath, `${JSON.stringify(document, null, 2)}\n`);
    setModifiedTime(repoPath, 2 * HOUR_MS);
  }
}

test('sync: keeps the repo\'s enabledPlugins entries for inventory plugins this PC did not install, in the repo\'s order', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLeanPcCase(scratch, { enabledPlugins: { 'tool-b@market': true, 'tool-a@market': true, 'gone@elsewhere': true } }, { plugins: [] });
  writeLiveSettings(scratch, { enabledPlugins: { 'new@elsewhere': true, 'tool-a@market': false } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(scratch.repoClaude, 'settings.json'));
  assert.deepEqual(Object.entries(settings.enabledPlugins),
    [['tool-b@market', true], ['tool-a@market', false], ['new@elsewhere', true]]);
});

test('sync: keeps the repo\'s order of permission rules and adds new ones at the end', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLeanPcCase(scratch, { permissions: { deny: ['Read(a)', 'Read(b)', 'Read(c)'] } }, { plugins: [] });
  writeLiveSettings(scratch, { permissions: { deny: ['Read(c)', 'Read(new)', 'Read(a)'] } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(scratch.repoClaude, 'settings.json'));
  assert.deepEqual(settings.permissions.deny, ['Read(a)', 'Read(c)', 'Read(new)']);
});

test('sync: lists the plugins in plugins.json by id, installed or kept from the repo copy', { skip: noPwsh }, () => {
  const scratch = newCase();
  const kept = { id: 'aaa@market', scope: 'user', enabled: true };
  writeLeanPcCase(scratch, {}, { plugins: [{ id: 'tool-a@market', scope: 'user', enabled: true }, kept] });
  writeLiveSettings(scratch, {});
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const plugins = readJson(path.join(scratch.repoClaude, 'plugins.json'));
  assert.deepEqual(plugins.plugins.map(plugin => plugin.id), ['aaa@market', 'tool-a@market']);
});

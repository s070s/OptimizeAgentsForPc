// Runs sync.ps1 from a scratch live config dir into a scratch repo, both in <tmp>/opencode/test-<random>; the real
// OpenCode config dir and this repo's opencode/ folder are never read or written.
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

const pwshAvailable = spawnSync('pwsh', [...PWSH_ARGS, '-Command', 'exit 0'], { timeout: SCRIPT_TIMEOUT_MS }).status === 0;
const noPwsh = pwshAvailable ? false : 'pwsh is not installed';

let scratchDir;
let tempDir;
let caseNumber = 0;

before(() => {
  scratchDir = path.join(os.tmpdir(), 'opencode', `test-${crypto.randomBytes(6).toString('hex')}`);
  tempDir = path.join(scratchDir, 'tmp');
  fs.mkdirSync(tempDir, { recursive: true });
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
  fs.mkdirSync(path.join(repoDir, 'opencode'), { recursive: true });
  spawnSync('git', ['init', '-q', repoDir], { timeout: SCRIPT_TIMEOUT_MS });
  return { configDir, repoDir, repoOpencode: path.join(repoDir, 'opencode') };
}

function runSync(scratch, extraArgs = []) {
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir };
  const args = [...PWSH_ARGS, '-File', SYNC, '-ConfigDir', scratch.configDir, '-RepoDir', scratch.repoDir, ...extraArgs];
  const result = spawnSync('pwsh', args, { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS });
  // pwsh colours its error text where NO_COLOR is unset (CI): drop the colour codes before matching messages
  const output = `${result.stdout || ''}${result.stderr || ''}`.replace(ANSI_CODES, '');
  return { status: result.status, output };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeLive(scratch, name, document) {
  fs.writeFileSync(path.join(scratch.configDir, name), `${JSON.stringify(document, null, 2)}\n`);
}

// Fake secrets, built from parts so no file holds a token-shaped literal.
const SECRET_ENV = {
  MY_API_KEY: 'plain-by-name',
  GH_PAT: 'by-name-only',
  PROXY_HEADERS: 'Authorization: Bearer abc123',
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
  NODE_PATH: 'C:/node/lib', PYTHONPATH: 'C:/py/lib', OPENCODE_AUTO_CONNECT: 'false',
  MODEL_ID: 'global.vendor.model-name-20251101-v1',
};

test('sync: leaves out env.json values whose name or value looks secret and records their names', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLive(scratch, 'env.json', { ...SECRET_ENV, ...PLAIN_ENV });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const envText = fs.readFileSync(path.join(scratch.repoOpencode, 'env.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(envText)).sort(), Object.keys(PLAIN_ENV).sort());
  for (const value of Object.values(SECRET_ENV)) assert.ok(!envText.includes(value), `${value} reached the repo`);
  const meta = readJson(path.join(scratch.repoOpencode, 'opencode.meta.json'));
  assert.deepEqual(meta.secretEnvKeys, Object.keys(SECRET_ENV).sort());
  assert.match(result.output, new RegExp(`${Object.keys(SECRET_ENV).length} secret env key\\(s\\) left out`));
});

test('sync: leaves secrets out of mcp headers and environment, keeps {env:} references, records the dotted paths', { skip: noPwsh }, () => {
  const scratch = newCase();
  const literalToken = `ghp${'_'}${'c'.repeat(36)}`;
  writeLive(scratch, 'opencode.json', {
    $schema: 'https://opencode.ai/config.json',
    mcp: {
      servers: {
        github: {
          type: 'remote', url: 'https://example.com/mcp', disabled: true,
          headers: { Authorization: 'Bearer {env:GITHUB_MCP_TOKEN}', 'X-Api-Key': 'literal-by-name', 'X-Token-Value': literalToken, 'X-Region': 'eu' },
        },
        local: { type: 'local', command: ['x'], environment: { MY_SECRET: 'abc', MODE: 'fast', LONG: 'f3a9'.repeat(10) } },
      },
    },
    custom_note: `see ${literalToken}`,
  });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const text = fs.readFileSync(path.join(scratch.repoOpencode, 'opencode.json'), 'utf8');
  assert.ok(!text.includes(literalToken) && !text.includes('literal-by-name') && !text.includes('abc'), 'a secret reached the repo');
  const config = JSON.parse(text);
  assert.deepEqual(config.mcp.servers.github.headers, { Authorization: 'Bearer {env:GITHUB_MCP_TOKEN}', 'X-Region': 'eu' });
  assert.deepEqual(config.mcp.servers.local.environment, { MODE: 'fast' });
  assert.ok(!('custom_note' in config));
  const meta = readJson(path.join(scratch.repoOpencode, 'opencode.meta.json'));
  assert.deepEqual(meta.secretConfigKeys, ['custom_note', 'mcp.servers.github.headers.X-Api-Key', 'mcp.servers.github.headers.X-Token-Value',
    'mcp.servers.local.environment.LONG', 'mcp.servers.local.environment.MY_SECRET']);
});

test('sync: leaves out the per-PC keys (model, providers, shell, each agent\'s model and variant) and keeps the rest', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLive(scratch, 'opencode.json', {
    model: 'p/main', small_model: 'p/small', provider: { p: { options: { apiKey: 'x' } } },
    providers: { p: { settings: { baseURL: 'https://p.example' } } },
    enabled_providers: ['p'], disabled_providers: ['q'], username: 'someone', shell: 'C:\\Program Files\\Git\\bin\\bash.exe',
    agents: { searcher: { model: 'p/s#low' }, reviewer: { model: 'p/r#high', steps: 40 }, build: { steps: 10 } },
    agent: { implementer: { model: 'p/i', variant: 'medium' } },
    update: 'notify',
  });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const config = readJson(path.join(scratch.repoOpencode, 'opencode.json'));
  assert.deepEqual(config, { agents: { reviewer: { steps: 40 }, build: { steps: 10 } }, update: 'notify' });
});

test('sync: the config dir becomes a token in object keys too', { skip: noPwsh }, () => {
  const scratch = newCase();
  const forward = scratch.configDir.replace(/\\/g, '/');
  writeLive(scratch, 'opencode.json', { permission: { external_directory: { [`${forward}/cache/*`]: 'allow' } } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(readJson(path.join(scratch.repoOpencode, 'opencode.json')), { permission: { external_directory: { '<CFG>/cache/*': 'allow' } } });
  writeLive(scratch, 'opencode.json', { permissions: [{ action: 'external_directory', resource: `${forward}/cache/*`, effect: 'allow' }] });
  const second = runSync(scratch, ['-Force']);
  assert.equal(second.status, 0, second.output);
  assert.deepEqual(readJson(path.join(scratch.repoOpencode, 'opencode.json')), { permissions: [{ action: 'external_directory', resource: '<CFG>/cache/*', effect: 'allow' }] });
});

test('sync: replaces the config dir by tokens only as a whole path, not inside a sibling path', { skip: noPwsh }, () => {
  const scratch = newCase();
  const forward = scratch.configDir.replace(/\\/g, '/');
  const backslash = scratch.configDir.replace(/\//g, '\\');
  // the long form of the path: differs from os.tmpdir()'s where TEMP holds an 8.3 short name (CI's RUNNER~1)
  const longForward = fs.realpathSync.native(scratch.configDir).replace(/\\/g, '/');
  writeLive(scratch, 'opencode.json', {
    instructions: [`${forward}/rules/machine.md`, backslash, `${forward}-other/x.md`, `${backslash}.json`, `${longForward}/rules/more.md`],
  });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const config = readJson(path.join(scratch.repoOpencode, 'opencode.json'));
  assert.deepEqual(config.instructions, ['<CFG>/rules/machine.md', '<CFGW>', `${forward}-other/x.md`, `${backslash}.json`, '<CFG>/rules/more.md']);
});

const HOUR_MS = 60 * 60 * 1000;

function setModifiedTime(filePath, millisecondsAgo) {
  const time = new Date(Date.now() - millisecondsAgo);
  fs.utimesSync(filePath, time, time);
}

// A repo copy edited after the live copy (pulled, not applied by bootstrap.ps1 yet), for a file sync rebuilds.
function writeNewerRepoFile(scratch, name, text) {
  writeLive(scratch, name, { CI: 'true' });
  setModifiedTime(path.join(scratch.configDir, name), 2 * HOUR_MS);
  const repoPath = path.join(scratch.repoOpencode, name);
  fs.writeFileSync(repoPath, text);
  setModifiedTime(repoPath, HOUR_MS);
  return repoPath;
}

for (const name of ['opencode.json', 'env.json']) {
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

test('sync: refuses when a tree file of the repo is newer than the live copy', { skip: noPwsh }, () => {
  const scratch = newCase();
  fs.mkdirSync(path.join(scratch.configDir, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(scratch.repoOpencode, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(scratch.configDir, 'agents', 'a.md'), 'live\n');
  setModifiedTime(path.join(scratch.configDir, 'agents', 'a.md'), 2 * HOUR_MS);
  fs.writeFileSync(path.join(scratch.repoOpencode, 'agents', 'a.md'), 'repo\n');
  const refused = runSync(scratch);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /agents\\a\.md/);
  assert.equal(fs.readFileSync(path.join(scratch.repoOpencode, 'agents', 'a.md'), 'utf8'), 'repo\n');
});

const SECRET_FILES = ['.env', '.env.local', '.envrc', 'mise.local.toml', 'server.pem', 'signing.key', 'id_rsa',
  'id_rsa.pub', 'credentials.json', 'settings.local.json', 'auth.json', 'mcp-auth.json', 'package.json', 'bun.lock',
  '.venv/lib/site.py', 'node_modules/dep/index.js'];

test('sync: never copies secret files, OpenCode\'s own plugin installs or virtual environments from the synced folders', { skip: noPwsh }, () => {
  const scratch = newCase();
  const skillDir = path.join(scratch.configDir, 'skills', 'demo');
  for (const name of ['SKILL.md', ...SECRET_FILES]) {
    fs.mkdirSync(path.dirname(path.join(skillDir, name)), { recursive: true });
    fs.writeFileSync(path.join(skillDir, name), 'x\n');
  }
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const repoSkillDir = path.join(scratch.repoOpencode, 'skills', 'demo');
  assert.deepEqual(fs.readdirSync(repoSkillDir), ['SKILL.md']);
});

test('sync: copies AGENTS.md and the tree folders, and nothing else of the config dir', { skip: noPwsh }, () => {
  const scratch = newCase();
  fs.writeFileSync(path.join(scratch.configDir, 'AGENTS.md'), 'rules\n');
  for (const [folder, file] of [['agents', 'x.md'], ['commands', 'y.md'], ['plugins', 'z.js'], ['hooks', 'h.js'], ['scripts', 's.mjs'], ['rules', 'machine.md'], ['projects', 'p.md']]) {
    fs.mkdirSync(path.join(scratch.configDir, folder), { recursive: true });
    fs.writeFileSync(path.join(scratch.configDir, folder, file), 'x\n');
  }
  for (const stray of ['pc-profile.json', 'repo-files.json', 'opencode.json.bak-20260101-000000']) fs.writeFileSync(path.join(scratch.configDir, stray), '{}\n');
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(fs.readdirSync(scratch.repoOpencode).sort(), ['AGENTS.md', 'agents', 'commands', 'hooks', 'opencode.meta.json', 'plugins', 'scripts']);
  assert.equal(fs.readFileSync(path.join(scratch.repoOpencode, 'AGENTS.md'), 'utf8'), 'rules\n');
});

// A lean PC: an inventory with MCP servers this PC did not choose, and a repo copy synced earlier from a fuller PC.
function writeLeanPcCase(scratch, repoConfig) {
  const inventoryDir = path.join(scratch.configDir, 'skills', 'fresh-pc-setup');
  fs.mkdirSync(inventoryDir, { recursive: true });
  const inventory = { mcp: ['aaa', 'tool-a', 'tool-b'].map(id => ({ id, tier: 'optional' })) };
  fs.writeFileSync(path.join(inventoryDir, 'inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`);
  const repoPath = path.join(scratch.repoOpencode, 'opencode.json');
  fs.writeFileSync(repoPath, `${JSON.stringify(repoConfig, null, 2)}\n`);
  setModifiedTime(repoPath, 2 * HOUR_MS);
}

test('sync: keeps the repo\'s mcp entries for inventory servers this PC did not choose, in the repo\'s order', { skip: noPwsh }, () => {
  const scratch = newCase();
  const server = name => ({ type: 'remote', url: `https://${name}.example`, disabled: true });
  writeLeanPcCase(scratch, { mcp: { servers: { 'tool-b': server('b'), 'tool-a': server('a'), 'gone-elsewhere': server('gone') } } });
  writeLive(scratch, 'opencode.json', { mcp: { servers: { 'new-one': server('new'), 'tool-a': { ...server('a'), disabled: false } } } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const config = readJson(path.join(scratch.repoOpencode, 'opencode.json'));
  assert.deepEqual(Object.entries(config.mcp.servers).map(([name, entry]) => [name, entry.disabled]),
    [['tool-b', true], ['tool-a', false], ['new-one', true]]);
});

test('sync: keeps a PC\'s own rule order in the permissions list', { skip: noPwsh }, () => {
  const scratch = newCase();
  const rule = (resource, effect) => ({ action: 'shell', resource, effect });
  writeLive(scratch, 'opencode.json', { permissions: [rule('*', 'allow'), rule('git push *', 'ask'), rule('mine *', 'deny')] });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const config = readJson(path.join(scratch.repoOpencode, 'opencode.json'));
  assert.deepEqual(config.permissions.map(entry => entry.resource), ['*', 'git push *', 'mine *']);
});

test('sync: -DryRun lists what it would write and writes nothing', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLive(scratch, 'opencode.json', { autoupdate: 'notify' });
  fs.mkdirSync(path.join(scratch.configDir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(scratch.configDir, 'agents', 'a.md'), 'x\n');
  const result = runSync(scratch, ['-DryRun']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /\(dry run\)/);
  assert.match(result.output, /dry-run: would copy agents\\a\.md/);
  assert.deepEqual(fs.readdirSync(scratch.repoOpencode), []);
});

// sync.ps1 -Client claude from a scratch live config dir into a scratch repo (ported from
// legacy/claude-pc/tests/sync.test.mjs); the real ~/.claude and this repo's clients/ folder are never read or written.
// A fake `claude` (a .cmd first on PATH) prints the plugin lists, with a notice line before the JSON as the real CLI
// sometimes does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, SCRIPT_TIMEOUT_MS, SYNC, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, runPwsh, scratchEnv, writeJson } from './helpers.mjs';

const NOTICE_LINE = 'Update available: claude 9.9.9 (run claude update)';
const FAKE_PLUGINS = [{ id: 'tool-a@market', scope: 'user', enabled: true }];
const FAKE_MARKETPLACES = [{ name: 'market', source: 'github', repo: 'owner/market' }];
const FAKE_CLAUDE = ['@echo off', 'if "%2"=="marketplace" (type "%~dp0marketplaces.txt") else (type "%~dp0plugins.txt")', ''];
const HOUR_MS = 60 * 60 * 1000;

let scratchRoot;
let caseNumber = 0;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

// A fresh scratch home (its .claude is the live config dir) and a fresh git repo (sync ends with `git status`) per test.
function newCase() {
  caseNumber += 1;
  const layout = newHome(scratchRoot, `case-${caseNumber}`);
  fs.writeFileSync(path.join(layout.bin, 'claude.cmd'), FAKE_CLAUDE.join('\r\n'));
  fs.writeFileSync(path.join(layout.bin, 'plugins.txt'), `${NOTICE_LINE}\n${JSON.stringify(FAKE_PLUGINS, null, 2)}\n`);
  fs.writeFileSync(path.join(layout.bin, 'marketplaces.txt'), `${JSON.stringify(FAKE_MARKETPLACES, null, 2)}\n`);
  fs.mkdirSync(layout.claude, { recursive: true });
  const repoDir = path.join(layout.home, 'repo');
  const repoFiles = path.join(repoDir, 'clients', 'claude', 'files');
  fs.mkdirSync(repoFiles, { recursive: true });
  spawnSync('git', ['init', '-q', repoDir], { timeout: SCRIPT_TIMEOUT_MS });
  return { layout, configDir: layout.claude, repoDir, repoFiles };
}

function runSync(scratch, extraArgs = [], repoDir = scratch.repoDir) {
  return runPwsh(['-File', SYNC, '-Client', 'claude', '-RepoDir', repoDir, ...extraArgs], scratchEnv(scratch.layout));
}

function writeLiveSettings(scratch, settings) {
  writeJson(path.join(scratch.configDir, 'settings.json'), settings);
}

function setModifiedTime(filePath, millisecondsAgo) {
  const time = new Date(Date.now() - millisecondsAgo);
  fs.utimesSync(filePath, time, time);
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
  PROXY_AUTHORIZATION: 'plain-by-name-too',
};
// Harmless names that contain a short secret word (PAT, CONN) or a secret word inside another (TOKENS, AUTHOR,
// KEYBOARD), and a long dotted id, must stay.
const PLAIN_ENV = {
  CI: 'true', PAGER: 'cat', NODE_OPTIONS: '--max-old-space-size=4096', HOME_HINT: 'C:/Users/someone/projects',
  NODE_PATH: 'C:/node/lib', PYTHONPATH: 'C:/py/lib', CLAUDE_CODE_AUTO_CONNECT_IDE: 'false',
  MODEL_ID: 'global.anthropic.claude-opus-4-5-20251101-v1',
  MAX_THINKING_TOKENS: '32000', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000', GIT_AUTHOR_NAME: 'Someone', KEYBOARD_LAYOUT: 'de',
};

test('sync claude: leaves out env values whose name or value looks secret and records their names', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLiveSettings(scratch, { env: { ...SECRET_ENV, ...PLAIN_ENV, CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4' } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settingsText = fs.readFileSync(path.join(scratch.repoFiles, 'settings.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(settingsText).env).sort(), Object.keys(PLAIN_ENV).sort(), 'secret and per-PC env keys are left out');
  for (const value of Object.values(SECRET_ENV)) assert.ok(!settingsText.includes(value), `${value} reached the repo`);
  const meta = readJson(path.join(scratch.repoFiles, 'settings.meta.json'));
  assert.deepEqual(meta.secretEnvKeys, Object.keys(SECRET_ENV).sort());
  assert.match(result.output, new RegExp(`${Object.keys(SECRET_ENV).length} secret env key\\(s\\) left out`));
});

test('sync claude: leaves token values out of settings.json everywhere, not only env, and install keeps the PC\'s own or asks for them', { skip: noPwsh }, () => {
  const scratch = newCase();
  const statusToken = `ghp${'_'}${'c'.repeat(36)}`;
  const helperToken = `sk${'-'}ant-${'d'.repeat(24)}`;
  const hookToken = `Bearer ${'e'.repeat(12)}`;
  const live = {
    statusLine: { type: 'command', command: `node status.js --token ${statusToken}`, padding: 0 },
    apiKeyHelper: `echo ${helperToken}`,
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node plain.js' }, { type: 'command', command: `curl -H "Authorization: ${hookToken}" x` }] }],
      Stop: [{ hooks: [{ type: 'command', command: `curl -H "Authorization: ${hookToken}" y` }] }],
    },
  };
  writeLiveSettings(scratch, live);
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settingsText = fs.readFileSync(path.join(scratch.repoFiles, 'settings.json'), 'utf8');
  for (const token of [statusToken, helperToken, hookToken]) assert.ok(!settingsText.includes(token), `${token} reached the repo`);
  const settings = JSON.parse(settingsText);
  assert.deepEqual(settings.statusLine, { type: 'command', padding: 0 });
  assert.ok(!('apiKeyHelper' in settings));
  // the handler without its command goes, and so does an entry left without handlers
  assert.deepEqual(settings.hooks.PreToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node plain.js' }] }]);
  assert.deepEqual(settings.hooks.Stop, []);
  const secretPaths = ['apiKeyHelper', 'hooks.PreToolUse.0.hooks.1.command', 'hooks.Stop.0.hooks.0.command', 'statusLine.command'];
  assert.deepEqual(readJson(path.join(scratch.repoFiles, 'settings.meta.json')).secretSettingKeys, secretPaths);
  assert.match(result.output, /4 other secret value\(s\) left out/);

  // this PC: its own values stay and nothing is asked
  const again = runInstall(scratch.layout, ['-Clients', 'claude', '-Set', 'Essentials', '-TreeDir', scratch.repoFiles]);
  assert.equal(again.status, 0, again.output);
  const kept = readJson(path.join(scratch.configDir, 'settings.json'));
  assert.equal(kept.statusLine.command, live.statusLine.command);
  assert.equal(kept.apiKeyHelper, live.apiKeyHelper);
  assert.deepEqual(kept.hooks.Stop, live.hooks.Stop);
  assert.deepEqual(kept.hooks.PreToolUse.flatMap(entry => entry.hooks.map(handler => handler.command)).sort(),
    live.hooks.PreToolUse[0].hooks.map(handler => handler.command).sort());
  assert.doesNotMatch(again.output, /sync\.ps1 keeps secret values out of the repo/);

  // a PC without them: no object without its value is installed, and each one is a step, without its value
  fs.rmSync(path.join(scratch.configDir, 'settings.json'));
  const fresh = runInstall(scratch.layout, ['-Clients', 'claude', '-Set', 'Essentials', '-TreeDir', scratch.repoFiles]);
  assert.equal(fresh.status, 0, fresh.output);
  const installed = readJson(path.join(scratch.configDir, 'settings.json'));
  assert.ok(!('statusLine' in installed) && !('apiKeyHelper' in installed), JSON.stringify(installed));
  for (const secretPath of secretPaths) assert.ok(fresh.output.includes(`set "${secretPath}" in settings.json on this PC`), `${secretPath}: ${fresh.output}`);
  for (const token of [statusToken, helperToken, hookToken]) assert.ok(!fresh.output.includes(token), 'a secret value was printed');
});

// RR-INST-01: a token written inside a URL or an argument string is left out, not only a secret-named key.
test('sync claude: leaves a token inside a URL or a command string out of settings.json (RR-INST-01)', { skip: noPwsh }, () => {
  const scratch = newCase();
  const token = 'f0'.repeat(16);
  writeLiveSettings(scratch, {
    statusLine: { type: 'command', command: `curl https://x.example/s?api_key=${token}`, padding: 0 },
    apiKeyHelper: 'echo plain',
  });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settingsText = fs.readFileSync(path.join(scratch.repoFiles, 'settings.json'), 'utf8');
  assert.ok(!settingsText.includes(token), 'the URL token reached the repo');
  assert.deepEqual(readJson(path.join(scratch.repoFiles, 'settings.meta.json')).secretSettingKeys, ['statusLine.command']);
});

test('sync claude: leaves a list item that holds a token out (a permissions.allow rule), and install keeps the PC\'s own', { skip: noPwsh }, () => {
  const scratch = newCase();
  const ruleToken = `ghp${'_'}${'f'.repeat(36)}`;
  const secretRule = `Bash(curl -H "Authorization: Bearer ${ruleToken}" https://api.example)`;
  writeLiveSettings(scratch, { permissions: { allow: ['Bash(git status)', secretRule, 'Read(x)'] } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settingsText = fs.readFileSync(path.join(scratch.repoFiles, 'settings.json'), 'utf8');
  assert.ok(!settingsText.includes(ruleToken), 'the token reached the repo');
  assert.deepEqual(JSON.parse(settingsText).permissions.allow, ['Bash(git status)', 'Read(x)']);
  assert.deepEqual(readJson(path.join(scratch.repoFiles, 'settings.meta.json')).secretSettingKeys, ['permissions.allow.1']);

  const again = runInstall(scratch.layout, ['-Clients', 'claude', '-Set', 'Essentials', '-TreeDir', scratch.repoFiles]);
  assert.equal(again.status, 0, again.output);
  assert.ok(readJson(path.join(scratch.configDir, 'settings.json')).permissions.allow.includes(secretRule), 'the PC\'s own rule went');
  assert.doesNotMatch(again.output, /sync\.ps1 keeps secret values out of the repo/);
  assert.ok(!again.output.includes(ruleToken), 'a secret value was printed');
});

test('sync claude then install on the same PC keeps one copy of the PC\'s own hook entries', { skip: noPwsh }, () => {
  const scratch = newCase();
  const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'node own-stop.js' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node own-pre.js' }] }] };
  writeLiveSettings(scratch, { hooks });
  assert.equal(runSync(scratch).status, 0);
  for (const run of ['first', 'second']) {
    const install = runInstall(scratch.layout, ['-Clients', 'claude', '-Set', 'Essentials', '-TreeDir', scratch.repoFiles]);
    assert.equal(install.status, 0, `${run}: ${install.output}`);
    assert.deepEqual(readJson(path.join(scratch.configDir, 'settings.json')).hooks, hooks, run);
  }
});

test('sync claude: replaces the config dir by tokens only as a whole path, not inside a sibling path', { skip: noPwsh }, () => {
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
  const settings = readJson(path.join(scratch.repoFiles, 'settings.json'));
  assert.equal(settings.env.OWN_HOOK, '<CFG>/hooks/x.js');
  assert.equal(settings.env.OWN_DIR, '<CFGW>');
  assert.equal(settings.env.OWN_LONG, '<CFG>/rules');
  // a sibling of the config dir is no config-dir path, but it still lies under the home dir
  const homeForward = scratch.layout.home.replace(/\\/g, '/');
  const homeBackslash = scratch.layout.home.replace(/\//g, '\\');
  assert.equal(settings.env.SIBLING, `<HOME>${forward.slice(homeForward.length)}-other/x.js`);
  assert.equal(settings.env.SIBLING_FILE, `<HOMEW>${backslash.slice(homeBackslash.length)}.json`);
  assert.equal(settings.hooks.Stop[0].hooks[0].command, 'node "<CFG>/hooks/stop.js"');
});

test('sync claude: replaces the home dir by <HOME> and <HOMEW> (own hooks, statusLine), and install expands them again', { skip: noPwsh }, () => {
  const scratch = newCase();
  const homeForward = scratch.layout.home.replace(/\\/g, '/');
  const homeBackslash = scratch.layout.home.replace(/\//g, '\\');
  writeLiveSettings(scratch, {
    env: { WORK_DIR: `${homeForward}/work`, OTHER_HOME: 'C:/Users/someone/projects' },
    statusLine: { type: 'command', command: `node "${homeBackslash}\\bin\\status.js"` },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: `node "${homeForward}/own/stop.js"` }] }] },
  });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(scratch.repoFiles, 'settings.json'));
  assert.equal(settings.env.WORK_DIR, '<HOME>/work');
  assert.equal(settings.env.OTHER_HOME, 'C:/Users/someone/projects');
  assert.equal(settings.statusLine.command, 'node "<HOMEW>\\bin\\status.js"');
  assert.equal(settings.hooks.Stop[0].hooks[0].command, 'node "<HOME>/own/stop.js"');
  const text = fs.readFileSync(path.join(scratch.repoFiles, 'settings.json'), 'utf8');
  assert.ok(!text.includes(homeForward) && !text.includes(homeBackslash.replace(/\\/g, '\\\\')), 'no PC path reaches the repo');
  // install from that repo copy restores the same absolute paths
  fs.rmSync(path.join(scratch.configDir, 'settings.json'));
  const install = runInstall(scratch.layout, ['-Clients', 'claude', '-Set', 'Essentials', '-TreeDir', scratch.repoFiles]);
  assert.equal(install.status, 0, install.output);
  const restored = readJson(path.join(scratch.configDir, 'settings.json'));
  assert.equal(restored.env.WORK_DIR, `${homeForward}/work`);
  assert.equal(restored.statusLine.command, `node "${homeBackslash}\\bin\\status.js"`);
  assert.equal(restored.hooks.Stop[0].hooks[0].command, `node "${homeForward}/own/stop.js"`);
});

// A repo copy edited after the live copy (pulled, not installed yet), for a file sync rebuilds.
function writeNewerRepoFile(scratch, name, text) {
  writeLiveSettings(scratch, { env: { CI: 'true' } });
  setModifiedTime(path.join(scratch.configDir, 'settings.json'), 2 * HOUR_MS);
  const repoPath = path.join(scratch.repoFiles, name);
  fs.writeFileSync(repoPath, text);
  setModifiedTime(repoPath, HOUR_MS);
  return repoPath;
}

for (const name of ['settings.json', 'plugins.json']) {
  test(`sync claude: refuses to overwrite a newer repo ${name} without -Force, and -DryRun only warns`, { skip: noPwsh }, () => {
    const scratch = newCase();
    const repoText = '{ "edited": "in the repo" }\n';
    const repoPath = writeNewerRepoFile(scratch, name, repoText);
    const refused = runSync(scratch);
    assert.notEqual(refused.status, 0, refused.output);
    // pwsh wraps a long error message onto lines that start with "|"
    assert.match(refused.output, new RegExp(`changed in the repo since this PC last.*overwrite:[\\s|]*${name.replace('.', '\\.')}`, 's'));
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

// The record of what this PC last synced decides, not the file times: Claude rewrites its own files (a marketplace
// refresh) after a pull, and a sync must still not overwrite the pulled repo copy.
test('sync claude: refuses a repo file changed since this PC last synced it, even when a live file is newer, and syncs this PC\'s own change', { skip: noPwsh }, () => {
  const scratch = newCase();
  const livePath = path.join(scratch.configDir, 'settings.json');
  writeLiveSettings(scratch, { env: { CI: 'true' } });
  const first = runSync(scratch);
  assert.equal(first.status, 0, first.output);
  const repoPath = path.join(scratch.repoFiles, 'settings.json');
  const pulled = '{ "env": { "CI": "pulled" } }\n';
  fs.writeFileSync(repoPath, pulled);
  setModifiedTime(repoPath, 2 * HOUR_MS);
  const refused = runSync(scratch);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /changed in the repo since this PC last.*overwrite:[\s|]*settings\.json/s);
  assert.equal(fs.readFileSync(repoPath, 'utf8'), pulled);
  const forced = runSync(scratch, ['-Force']);
  assert.equal(forced.status, 0, forced.output);
  // a change made on this PC afterwards syncs without -Force, though the repo copy is newer than the live file
  writeLiveSettings(scratch, { env: { CI: 'false' } });
  setModifiedTime(livePath, 3 * HOUR_MS);
  const own = runSync(scratch);
  assert.equal(own.status, 0, own.output);
  assert.equal(readJson(repoPath).env.CI, 'false');
});

test('sync claude: leaves a marketplace whose address holds a token out of plugins.json and names it in settings.meta.json', { skip: noPwsh }, () => {
  const scratch = newCase();
  const token = `ghp${'_'}${'g'.repeat(36)}`;
  const privateMarketplace = { name: 'private', source: 'git', url: `https://x-access-token:${token}@github.com/org/plugins.git` };
  fs.writeFileSync(path.join(scratch.layout.bin, 'marketplaces.txt'), `${JSON.stringify([...FAKE_MARKETPLACES, privateMarketplace], null, 2)}\n`);
  writeLiveSettings(scratch, {});
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const pluginsText = fs.readFileSync(path.join(scratch.repoFiles, 'plugins.json'), 'utf8');
  assert.ok(!pluginsText.includes(token), 'the token reached the repo');
  assert.deepEqual(JSON.parse(pluginsText).marketplaces.map(marketplace => marketplace.name), ['market']);
  assert.deepEqual(readJson(path.join(scratch.repoFiles, 'settings.meta.json')).secretPluginKeys, ['marketplaces.private.url']);
  assert.match(result.output, /plugins\.json exported \(1 marketplace\(s\), 1 plugin\(s\), 1 secret value\(s\) left out\)/);
});

const SECRET_FILES = ['.env', '.env.local', '.envrc', 'mise.local.toml', 'server.pem', 'signing.key', 'id_rsa',
  'id_rsa.pub', 'credentials.json', 'settings.local.json', '.venv/lib/site.py'];

// Skills, hooks, scripts and rules are edited in the repo now: sync brings back native config only, so no tree file
// (and no secret file in a tree folder) reaches the repo.
test('sync claude: writes only the native config, never a tree folder or a secret file', { skip: noPwsh }, () => {
  const scratch = newCase();
  const skillDir = path.join(scratch.configDir, 'skills', 'demo');
  for (const name of ['SKILL.md', ...SECRET_FILES]) {
    fs.mkdirSync(path.dirname(path.join(skillDir, name)), { recursive: true });
    fs.writeFileSync(path.join(skillDir, name), 'x\n');
  }
  fs.writeFileSync(path.join(scratch.configDir, 'CLAUDE.md'), 'live rules\n');
  writeLiveSettings(scratch, { env: { CI: 'true' } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(fs.readdirSync(scratch.repoFiles).sort(), ['plugins.json', 'settings.json', 'settings.meta.json']);
});

test('sync claude: the plugin export skips a notice line printed before the JSON', { skip: noPwsh }, () => {
  const scratch = newCase();
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const plugins = readJson(path.join(scratch.repoFiles, 'plugins.json'));
  assert.deepEqual(plugins.plugins.map(plugin => plugin.id), ['tool-a@market']);
  assert.deepEqual(plugins.marketplaces.map(marketplace => marketplace.name), ['market']);
});

// A lean PC: an inventory with plugins this PC did not install, and a repo copy synced earlier from a fuller PC.
function writeLeanPcCase(scratch, repoSettings, repoPlugins) {
  const inventory = { plugins: ['aaa@market', 'tool-a@market', 'tool-b@market'].map(id => ({ id, tier: 'optional' })) };
  writeJson(path.join(scratch.configDir, 'skills', 'fresh-pc-setup', 'inventory.json'), inventory);
  for (const [name, document] of [['settings.json', repoSettings], ['plugins.json', repoPlugins]]) {
    const repoPath = path.join(scratch.repoFiles, name);
    writeJson(repoPath, document);
    setModifiedTime(repoPath, 2 * HOUR_MS);
  }
}

// This PC's saved install selection (selection.json names plugins by the part before @).
function writeSelection(scratch, chosen) {
  writeJson(scratch.layout.selection, { chosen, optional: chosen, migrated: ['claude'] });
}

test('sync claude: keeps the repo\'s enabledPlugins entries for plugins this PC did not install, in the repo\'s order, unless this PC chose one and removed it', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLeanPcCase(scratch, { enabledPlugins: { 'tool-b@market': true, 'tool-a@market': true, 'gone@elsewhere': true, 'kept@elsewhere': true } }, { plugins: [] });
  writeSelection(scratch, ['gone']);
  writeLiveSettings(scratch, { enabledPlugins: { 'new@elsewhere': true, 'tool-a@market': false } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(scratch.repoFiles, 'settings.json'));
  assert.deepEqual(Object.entries(settings.enabledPlugins),
    [['tool-b@market', true], ['tool-a@market', false], ['kept@elsewhere', true], ['new@elsewhere', true]]);
});

// A plugin another PC added outside the inventory (install.ps1 offers it from plugins.json) stays in the repo copy on
// a PC that never chose it; a PC that chose it and removed it takes it out.
test('sync claude: keeps a repo plugin outside the inventory that this PC never chose, drops one this PC chose and removed', { skip: noPwsh }, () => {
  const scratch = newCase();
  const plugin = id => ({ id, scope: 'user', enabled: true });
  writeLeanPcCase(scratch, {}, { plugins: [plugin('gone@elsewhere'), plugin('kept@elsewhere')] });
  writeSelection(scratch, ['gone']);
  writeLiveSettings(scratch, {});
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(readJson(path.join(scratch.repoFiles, 'plugins.json')).plugins.map(entry => entry.id), ['kept@elsewhere', 'tool-a@market']);
});

test('sync claude: keeps the repo\'s order of permission rules and adds new ones at the end', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLeanPcCase(scratch, { permissions: { deny: ['Read(a)', 'Read(b)', 'Read(c)'] } }, { plugins: [] });
  writeLiveSettings(scratch, { permissions: { deny: ['Read(c)', 'Read(new)', 'Read(a)'] } });
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(scratch.repoFiles, 'settings.json'));
  assert.deepEqual(settings.permissions.deny, ['Read(a)', 'Read(c)', 'Read(new)']);
});

test('sync claude: lists the plugins in plugins.json by id, installed or kept from the repo copy', { skip: noPwsh }, () => {
  const scratch = newCase();
  const kept = { id: 'aaa@market', scope: 'user', enabled: true };
  writeLeanPcCase(scratch, {}, { plugins: [{ id: 'tool-a@market', scope: 'user', enabled: true }, kept] });
  writeLiveSettings(scratch, {});
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const plugins = readJson(path.join(scratch.repoFiles, 'plugins.json'));
  assert.deepEqual(plugins.plugins.map(plugin => plugin.id), ['aaa@market', 'tool-a@market']);
});

test('sync claude: without a live inventory the repo\'s own (rendered) inventory names the plugins to keep', { skip: noPwsh }, () => {
  const scratch = newCase();
  const kept = { id: 'superpowers@claude-plugins-official', scope: 'user', enabled: false };
  writeJson(path.join(scratch.repoFiles, 'plugins.json'), { plugins: [kept, { id: 'gone@elsewhere', scope: 'user', enabled: true }] });
  setModifiedTime(path.join(scratch.repoFiles, 'plugins.json'), 2 * HOUR_MS);
  writeSelection(scratch, ['gone']);
  writeLiveSettings(scratch, {});
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const plugins = readJson(path.join(scratch.repoFiles, 'plugins.json'));
  assert.deepEqual(plugins.plugins.map(plugin => plugin.id), ['superpowers@claude-plugins-official', 'tool-a@market']);
});

function repoStatus() {
  return spawnSync('git', ['-C', REPO_DIR, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS }).stdout;
}

test('sync claude -DryRun against this repo lists its plan and changes nothing in the repo', { skip: noPwsh }, () => {
  const scratch = newCase();
  writeLiveSettings(scratch, { env: { CI: 'true' } });
  const statusBefore = repoStatus();
  const result = runSync(scratch, ['-DryRun'], REPO_DIR);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /\(dry run\)/);
  assert.match(result.output, /dry-run: write .*clients\\claude\\files\\settings\.json/);
  assert.equal(repoStatus(), statusBefore, 'a dry run must not change the repo');
});

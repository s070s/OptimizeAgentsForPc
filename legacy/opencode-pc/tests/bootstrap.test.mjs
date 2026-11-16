// Runs bootstrap.ps1 and sync.ps1 against a scratch config dir, and PSScriptAnalyzer on the repo's scripts.
// With -SkipToolkit -SkipCli (the old name of -SkipOpenCode, still accepted) bootstrap.ps1 writes only below -ConfigDir,
// plus %TEMP%\opencode\browser-profiles;
// TEMP/TMP point into the scratch dir, so nothing outside it is written. The real OpenCode config dir is never read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PWSH_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
const SCRIPT_TIMEOUT_MS = 5 * 60 * 1000;
const PS_SCRIPTS = ['bootstrap.ps1', 'sync.ps1', 'opencode/skills/fresh-pc-setup/scripts/setup.ps1',
  'opencode/skills/fresh-pc-setup/scripts/inventory.ps1', 'opencode/skills/fresh-pc-setup/scripts/shared.ps1'];
const RETIRED_REPO_FILE = 'skills/retired-example/SKILL.md';

const pwshAvailable = spawnSync('pwsh', [...PWSH_ARGS, '-Command', 'exit 0'], { timeout: SCRIPT_TIMEOUT_MS }).status === 0;
const noPwsh = pwshAvailable ? false : 'pwsh is not installed';

let scratchDir;
let configDir;
let tempDir;

before(() => {
  scratchDir = path.join(os.tmpdir(), 'opencode', `test-${crypto.randomBytes(6).toString('hex')}`);
  configDir = path.join(scratchDir, 'config');
  tempDir = path.join(scratchDir, 'tmp');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
});

after(() => {
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function runPwsh(args, extraEnv = {}) {
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, ...extraEnv };
  const result = spawnSync('pwsh', [...PWSH_ARGS, ...args], { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function runBootstrap(targetConfigDir = configDir, extraArgs = [], extraEnv = {}) {
  return runPwsh(['-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', targetConfigDir, '-Set', 'Essentials',
    '-SkipToolkit', '-SkipCli', ...extraArgs], extraEnv);
}

// A config dir of its own, so a test does not depend on what an earlier test left.
function newConfigDir(name) {
  const directory = path.join(scratchDir, name);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

// Every file below a folder with its SHA-256, to tell whether a run changed anything.
function fileHashes(directory) {
  const hashes = {};
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    hashes[path.relative(directory, filePath)] = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  }
  return hashes;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^﻿/, ''));
}

function repoStatus() {
  return execFileSync('git', ['-C', REPO_DIR, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
}

test('bootstrap installs the tree, the merged opencode.json and the per-PC files', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('fresh-config');
  const result = runBootstrap(targetConfigDir);
  assert.equal(result.status, 0, result.output);
  for (const relative of ['AGENTS.md', 'env.json', 'opencode.json', 'plugins/guards.js', 'hooks/guard-core.mjs', 'hooks/cc/pre-bash.js',
    'agents/reviewer.md', 'commands/finish.md', 'scripts/heavy.mjs', 'skills/finish-checklist/SKILL.md', 'rules/machine.md', 'pc-profile.json', 'repo-files.json']) {
    assert.ok(fs.existsSync(path.join(targetConfigDir, ...relative.split('/'))), relative);
  }
  const config = readJson(path.join(targetConfigDir, 'opencode.json'));
  // <CFG> becomes this config dir as a forward-slash path
  assert.deepEqual(config.instructions, [`${targetConfigDir.replace(/\\/g, '/')}/rules/machine.md`]);
  assert.deepEqual(config.permissions.find(rule => rule.action === 'shell'), { action: 'shell', resource: '*', effect: 'allow' });
  assert.equal(config.update, 'notify');
  assert.ok(!('model' in config), 'no model is invented');
  assert.deepEqual(Object.keys(config.mcp.servers), ['playwright'], 'only the essential MCP server of the inventory');
  assert.match(config.shell || '', /bash\.exe$/i, 'the shell tool runs this PC\'s Git Bash');
  assert.match(result.output, /choose the model in OpenCode Desktop or set it in opencode\.json/);
  assert.match(result.output, /sign in to a model provider in OpenCode Desktop/);
  assert.ok(!fs.existsSync(path.join(targetConfigDir, 'opencode.meta.json')), 'the meta file stays in the repo');
  const machine = fs.readFileSync(path.join(targetConfigDir, 'rules', 'machine.md'), 'utf8');
  assert.match(machine, /^# This PC$/m);
  assert.match(machine, /Heavy slots: \d+ /);
  assert.ok(!fs.existsSync(path.join(targetConfigDir, 'auth.json')));
});

// An opencode.json an OpenCode 1 set-up wrote: its keys move to the OpenCode 2 names, the PC's own values stay.
test('bootstrap moves an OpenCode 1 config to 2.x and keeps the PC\'s own keys, model, providers, servers and rules; a second run changes nothing', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('merge-config');
  const seeded = {
    myOwnKey: 'kept',
    model: 'someprovider/some-model',
    provider: { someprovider: { options: { baseURL: 'http://localhost:1/v1' } } },
    agent: { reviewer: { model: 'someprovider/big-model', variant: 'high' } },
    permission: {
      edit: 'ask',
      bash: { '*': 'ask', 'my-own-tool --wipe *': 'deny', 'git push *': 'deny' },
      custom_tool: 'deny',
    },
    mcp: {
      'my-server': { type: 'local', command: ['my-server'], enabled: true },
      playwright: { type: 'local', command: ['old'], enabled: true },
      github: { type: 'remote', url: 'https://old.example', enabled: true },
    },
    instructions: ['my-rules.md'],
    autoupdate: false,
    shell: 'C:\\my\\own\\shell.exe',
  };
  fs.writeFileSync(path.join(targetConfigDir, 'opencode.json'), `${JSON.stringify(seeded, null, 2)}\n`);
  const first = runBootstrap(targetConfigDir);
  assert.equal(first.status, 0, first.output);
  const config = readJson(path.join(targetConfigDir, 'opencode.json'));
  assert.equal(config.myOwnKey, 'kept');
  assert.equal(config.model, 'someprovider/some-model');
  assert.deepEqual(config.provider, seeded.provider, 'OpenCode 2 still reads provider: left as it is');
  for (const key of ['permission', 'agent', 'autoupdate']) assert.ok(!(key in config), `${key} moved to its OpenCode 2 name`);
  assert.deepEqual(config.agents, { reviewer: { model: 'someprovider/big-model#high' } }, 'model and variant become provider/model#variant');
  assert.equal(config.update, 'notify', 'the repo defines update');
  assert.equal(config.shell, 'C:\\my\\own\\shell.exe', 'a shell the PC chose stays');
  assert.doesNotMatch(first.output, /choose the model in OpenCode Desktop/, 'a PC that has a model is not asked for one');
  // the repo's rules come first and win for an action and resource both have; the PC's own rules come after them
  const key = rule => `${rule.action}|${rule.resource}|${rule.effect}`;
  const keys = config.permissions.map(key);
  assert.equal(keys.find(entry => entry.startsWith('shell|*|')), 'shell|*|allow', 'the repo\'s catch-all, not the PC\'s');
  assert.ok(!keys.includes('shell|*|ask'));
  assert.ok(keys.includes('shell|git push *|ask') && !keys.includes('shell|git push *|deny'), 'the repo\'s effect for a rule both define');
  assert.ok(keys.includes('edit|*|ask'), 'the repo defines no edit rule, so the PC\'s own stays');
  assert.ok(keys.includes('custom_tool|*|deny'));
  assert.ok(keys.indexOf('shell|my-own-tool --wipe *|deny') > keys.indexOf('shell|git push *|ask'), 'own rules come after the repo\'s');
  // MCP: own server stays, the repo's definition replaces the old one but the PC's on/off choice stays, an unchosen inventory server goes
  assert.deepEqual(Object.keys(config.mcp), ['servers']);
  assert.deepEqual(config.mcp.servers['my-server'], { type: 'local', command: ['my-server'], disabled: false });
  assert.deepEqual(config.mcp.servers.playwright.command.slice(0, 2), ['npx', '-y']);
  assert.equal(config.mcp.servers.playwright.disabled, false);
  assert.ok(!('github' in config.mcp.servers), 'github is optional and was not chosen');
  assert.deepEqual(config.instructions.length, 2);
  assert.ok(config.instructions.includes('my-rules.md'));

  const before = fileHashes(targetConfigDir);
  const second = runBootstrap(targetConfigDir);
  assert.equal(second.status, 0, second.output);
  assert.match(second.output, /unchanged: opencode\.json/);
  assert.match(second.output, /summary: 0 created, 0 replaced/);
  assert.deepEqual(fileHashes(targetConfigDir), before, 'a second run must not change or add a file');
});

test('bootstrap removes the rules an earlier version of the repo wrote and no longer defines, and nothing else', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('retired-rules-config');
  const seeded = { permission: { edit: 'allow', external_directory: { '*': 'ask', 'D:/mine/*': 'allow' }, webfetch: 'ask' } };
  fs.writeFileSync(path.join(targetConfigDir, 'opencode.json'), `${JSON.stringify(seeded, null, 2)}\n`);
  const result = runBootstrap(targetConfigDir);
  assert.equal(result.status, 0, result.output);
  const config = readJson(path.join(targetConfigDir, 'opencode.json'));
  assert.ok(!config.permissions.some(rule => rule.action === 'edit'), 'the old top-level edit allow would let the plan agent edit');
  assert.deepEqual(config.permissions.filter(rule => rule.action === 'external_directory').map(rule => rule.resource), ['*/Temp/opencode/*', '*/.config/opencode/*', 'D:/mine/*']);
  assert.deepEqual(config.permissions.filter(rule => rule.action === 'webfetch').map(rule => rule.effect), ['allow'], 'a rule the repo still defines is the repo\'s');
  // the same retired rules written in the OpenCode 2 shape go too
  const native = newConfigDir('retired-rules-v2-config');
  const rule = (action, resource, effect) => ({ action, resource, effect });
  fs.writeFileSync(path.join(native, 'opencode.json'), `${JSON.stringify({ permissions: [rule('edit', '*', 'allow'), rule('external_directory', '*', 'ask'), rule('my_action', '*', 'deny')] }, null, 2)}\n`);
  const second = runBootstrap(native);
  assert.equal(second.status, 0, second.output);
  const nativeKeys = readJson(path.join(native, 'opencode.json')).permissions.map(entry => `${entry.action}|${entry.resource}|${entry.effect}`);
  assert.ok(!nativeKeys.includes('edit|*|allow') && !nativeKeys.includes('external_directory|*|ask'));
  assert.equal(nativeKeys[nativeKeys.length - 1], 'my_action|*|deny');
});

test('bootstrap -Model and -AgentModel write the models; a malformed model is refused before anything is written', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('model-config');
  for (const model of ['no-slash-here', 'p/m#a#b']) {
    const bad = runBootstrap(targetConfigDir, ['-Model', model]);
    assert.notEqual(bad.status, 0, bad.output);
    assert.match(bad.output, /must look like provider\/model-id/);
    assert.deepEqual(fs.readdirSync(targetConfigDir), []);
  }
  const good = runBootstrap(targetConfigDir, ['-Model', 'p/main', '-AgentModel', 'searcher=p/small#low,reviewer=p/big']);
  assert.equal(good.status, 0, good.output);
  const config = readJson(path.join(targetConfigDir, 'opencode.json'));
  assert.equal(config.model, 'p/main');
  assert.equal(config.agents.searcher.model, 'p/small#low');
  assert.equal(config.agents.reviewer.model, 'p/big');
  assert.ok(!('agent' in config));
  assert.doesNotMatch(good.output, /choose the model in OpenCode Desktop/);
});

test('bootstrap leaves an opencode.json with comments alone and reports it', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('jsonc-config');
  const original = '{\n  // my notes\n  "model": "p/m"\n}\n';
  fs.writeFileSync(path.join(targetConfigDir, 'opencode.json'), original);
  fs.writeFileSync(path.join(targetConfigDir, 'opencode.jsonc'), '{}\n');
  const result = runBootstrap(targetConfigDir);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: opencode\.json on this PC is not plain JSON/);
  assert.equal(fs.readFileSync(path.join(targetConfigDir, 'opencode.json'), 'utf8'), original);
});

test('bootstrap moves an unchanged file the repo no longer has to a .bak-* copy', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('retired-file-config');
  // a first run of its own writes repo-files.json, so this test does not depend on another one
  const first = runBootstrap(targetConfigDir);
  assert.equal(first.status, 0, first.output);
  const manifestPath = path.join(targetConfigDir, 'repo-files.json');
  assert.ok(fs.existsSync(manifestPath), 'the first run should have written repo-files.json');
  const retiredPath = path.join(targetConfigDir, ...RETIRED_REPO_FILE.split('/'));
  const content = '---\nname: retired-example\ndescription: "gone from the repo"\n---\n';
  fs.mkdirSync(path.dirname(retiredPath), { recursive: true });
  fs.writeFileSync(retiredPath, content);
  const manifest = readJson(manifestPath);
  // bootstrap.ps1 keys the manifest by the Windows relative path and stores Get-FileHash's upper-case SHA256
  manifest[RETIRED_REPO_FILE.split('/').join('\\')] = crypto.createHash('sha256').update(content).digest('hex').toUpperCase();
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const result = runBootstrap(targetConfigDir);
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(retiredPath), 'the retired file should be moved away');
  const backups = fs.readdirSync(path.dirname(retiredPath)).filter(name => name.startsWith('SKILL.md.bak-'));
  assert.equal(backups.length, 1, result.output);
});

test('bootstrap keeps a file of the repo that this PC changed, as a .bak-* copy of the old one', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('changed-file-config');
  assert.equal(runBootstrap(targetConfigDir).status, 0);
  const agentsPath = path.join(targetConfigDir, 'AGENTS.md');
  const original = fs.readFileSync(agentsPath, 'utf8');
  fs.writeFileSync(agentsPath, `${original}\nlocal edit\n`);
  const result = runBootstrap(targetConfigDir);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(agentsPath, 'utf8'), original, 'the repo file wins');
  const backups = fs.readdirSync(targetConfigDir).filter(name => name.startsWith('AGENTS.md.bak-'));
  assert.equal(backups.length, 1);
  assert.match(fs.readFileSync(path.join(targetConfigDir, backups[0]), 'utf8'), /local edit/);
});

function runSetupDryRun(targetConfigDir, extraArgs = []) {
  const setup = path.join(REPO_DIR, 'opencode', 'skills', 'fresh-pc-setup', 'scripts', 'setup.ps1');
  return runPwsh(['-File', setup, '-DryRun', ...extraArgs], { XDG_CONFIG_HOME: path.dirname(targetConfigDir) });
}

function listedTools(output) {
  const line = output.split(/\r?\n/).find(text => text.startsWith('tools: '));
  return line ? line.slice('tools: '.length).split(', ') : [];
}

test('setup.ps1 -DryRun lists the essentials plus the chosen tools, and installs without upgrading', { skip: noPwsh }, () => {
  // setup.ps1 reads pc-profile.json from $XDG_CONFIG_HOME/opencode, so the scratch dir is named opencode
  const targetConfigDir = newConfigDir(path.join('setup-home', 'opencode'));
  const chosen = runSetupDryRun(targetConfigDir, ['-Only', 'hyperfine']);
  assert.equal(chosen.status, 0, chosen.output);
  for (const tool of ['git', 'pwsh', 'node', 'psscriptanalyzer', 'hyperfine']) assert.ok(listedTools(chosen.output).includes(tool), chosen.output);
  assert.ok(!listedTools(chosen.output).includes('dotnet-sdk'), chosen.output);
  assert.match(chosen.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* sharkdp\.hyperfine/);
  assert.match(chosen.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* Git\.Git/);

  // without -Only: the optional tools this PC chose earlier (pc-profile.json), else the essentials only
  const essentialsOnly = runSetupDryRun(targetConfigDir);
  assert.equal(essentialsOnly.status, 0, essentialsOnly.output);
  assert.ok(!listedTools(essentialsOnly.output).includes('hyperfine'), essentialsOnly.output);
  fs.writeFileSync(path.join(targetConfigDir, 'pc-profile.json'), JSON.stringify({ selection: { chosen: ['hyperfine'], optional: ['hyperfine'] } }));
  const remembered = runSetupDryRun(targetConfigDir);
  assert.equal(remembered.status, 0, remembered.output);
  assert.ok(listedTools(remembered.output).includes('hyperfine'), remembered.output);
});

test('setup.ps1 profile lines start on a new line and use LF in a POSIX profile', { skip: noPwsh }, () => {
  const profilePath = path.join(newConfigDir('profiles'), '.bashrc');
  fs.writeFileSync(profilePath, 'export EXISTING=1');
  const shared = path.join(REPO_DIR, 'opencode', 'skills', 'fresh-pc-setup', 'scripts', 'shared.ps1');
  const quoted = text => `'${text.replace(/'/g, "''")}'`;
  const command = `$ErrorActionPreference = 'Stop'; . ${quoted(shared)}; `
    + `Add-FileLine -Path ${quoted(profilePath)} -Line 'eval one' -NewLine "\`n"; `
    + `Add-FileLine -Path ${quoted(profilePath)} -Line 'eval two' -NewLine "\`n"`;
  const result = runPwsh(['-Command', command]);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(profilePath, 'utf8'), 'export EXISTING=1\neval one\neval two\n');
});

// A scratch repo with only the files bootstrap.ps1 needs and an opencode.meta.json naming the given secret keys.
function newMinimalRepo(name, meta = {}) {
  const repoDir = newConfigDir(name);
  const scriptsPart = path.join('opencode', 'skills', 'fresh-pc-setup');
  for (const part of ['inventory.json', path.join('scripts', 'inventory.ps1'), path.join('scripts', 'shared.ps1')]) {
    fs.mkdirSync(path.dirname(path.join(repoDir, scriptsPart, part)), { recursive: true });
    fs.copyFileSync(path.join(REPO_DIR, scriptsPart, part), path.join(repoDir, scriptsPart, part));
  }
  fs.writeFileSync(path.join(repoDir, 'opencode', 'opencode.json'), '{ "autoupdate": "notify" }\n');
  fs.writeFileSync(path.join(repoDir, 'opencode', 'opencode.meta.json'), `${JSON.stringify(meta)}\n`);
  return repoDir;
}

function runBootstrapFrom(repoDir, targetConfigDir, extraEnv = {}) {
  return runPwsh(['-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', targetConfigDir, '-RepoDir', repoDir,
    '-Set', 'Essentials', '-SkipToolkit', '-SkipCli'], extraEnv);
}

test('bootstrap runs from a repo with only an opencode.json', { skip: noPwsh }, () => {
  const result = runBootstrapFrom(newMinimalRepo('minimal-repo'), newConfigDir('minimal-config'));
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /summary: /);
});

test('bootstrap asks only for the secret values this PC has not set, and never prints a value', { skip: noPwsh }, () => {
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  const setKey = `OCP_TEST_SET_${suffix}`;
  const missingKey = `OCP_TEST_MISSING_${suffix}`;
  const secretValue = `value-${suffix}`;
  const repoDir = newMinimalRepo('secret-repo', {
    secretEnvKeys: [setKey, missingKey],
    secretConfigKeys: ['mcp.servers.custom.headers.Authorization', 'mcp.servers.other.environment.TOKEN'],
  });
  const targetConfigDir = newConfigDir('secret-config');
  // this PC has one config value set already (the second path stays unset)
  fs.writeFileSync(path.join(targetConfigDir, 'opencode.json'), `${JSON.stringify({ mcp: { servers: { custom: { type: 'remote', url: 'https://x.example', headers: { Authorization: secretValue } } } } })}\n`);
  // the second run leaves opencode.json unchanged and must still name what is missing
  for (const run of ['first', 'second']) {
    const result = runBootstrapFrom(repoDir, targetConfigDir, { [setKey]: secretValue });
    assert.equal(result.status, 0, `${run}: ${result.output}`);
    assert.match(result.output, new RegExp(`set the user environment variable "${missingKey}"`), `${run}: ${result.output}`);
    assert.doesNotMatch(result.output, new RegExp(`environment variable "${setKey}"`), `${run}: ${result.output}`);
    assert.match(result.output, /set "mcp\.servers\.other\.environment\.TOKEN" in opencode\.json/, `${run}: ${result.output}`);
    assert.doesNotMatch(result.output, /mcp\.servers\.custom\.headers\.Authorization/, `${run}: ${result.output}`);
    assert.ok(!result.output.includes(secretValue), `${run}: a secret value was printed`);
  }
});

// Optional installable items a group brings, with the runtimes and tools its members need, computed here from
// inventory.json on its own, to check the menu count against.
function groupInstallCount(inventory, groupId) {
  const items = [...inventory.tools, ...inventory.mcp];
  const byName = new Map(items.map(item => [item.id, item]));
  const pending = items.filter(item => (item.groups || []).includes(groupId)).map(item => item.id);
  const chosen = new Set();
  while (pending.length > 0) {
    const name = pending.shift();
    if (chosen.has(name)) continue;
    chosen.add(name);
    const item = byName.get(name);
    pending.push(...[item.needs || []].flat(), ...(item.with ? [item.with] : []));
  }
  const installable = item => item.tier === 'optional' && !['reference', 'included'].includes(item.kind);
  return {
    members: items.filter(item => (item.groups || []).includes(groupId) && installable(item)).length,
    total: [...chosen].filter(name => installable(byName.get(name))).length,
  };
}

test('bootstrap\'s menu counts a group\'s needed runtimes in its install count', { skip: noPwsh }, () => {
  const scripts = path.join(REPO_DIR, 'opencode', 'skills', 'fresh-pc-setup', 'scripts');
  const inventoryPath = path.join(REPO_DIR, 'opencode', 'skills', 'fresh-pc-setup', 'inventory.json');
  const quoted = text => `'${text.replace(/'/g, "''")}'`;
  const command = `$ErrorActionPreference = 'Stop'; . ${quoted(path.join(scripts, 'inventory.ps1'))}; `
    + `$inventory = Get-Content -LiteralPath ${quoted(inventoryPath)} -Raw | ConvertFrom-Json -AsHashtable -Depth 20; `
    + "foreach ($entry in (Get-MenuEntry $inventory)) { \"$($entry['name'])|$($entry['text'])\" }";
  const result = runPwsh(['-Command', command]);
  assert.equal(result.status, 0, result.output);
  const securityLine = result.output.split(/\r?\n/).find(line => line.startsWith('security|'));
  const { members, total } = groupInstallCount(readJson(inventoryPath), 'security');
  assert.ok(total > members, 'the security group should need runtimes outside the group');
  assert.match(securityLine || '', new RegExp(`\\(${total} to install, ${total - members} of them needed by the group's tools\\)`), result.output);
});

test('the PATH refresh after installs keeps the session\'s own entries and adds the new registry ones', { skip: noPwsh }, () => {
  const shared = path.join(REPO_DIR, 'opencode', 'skills', 'fresh-pc-setup', 'scripts', 'shared.ps1');
  const command = `$ErrorActionPreference = 'Stop'; . '${shared.replace(/'/g, "''")}'; `
    + "Join-PathList -SessionPath 'C:\\session-only;C:\\both' -RegistryPath 'c:\\both\\;C:\\new-install;;'";
  const result = runPwsh(['-Command', command]);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.output.trim(), 'C:\\session-only;C:\\both;C:\\new-install');
});

// pwsh.exe's full path from the real PATH, for runs that replace PATH. lstat, not existsSync: the Microsoft Store
// PowerShell is an app execution alias in WindowsApps, a reparse point existsSync reports as missing.
function pwshPath() {
  for (const folder of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    const candidate = path.join(folder, 'pwsh.exe');
    if (folder && fs.lstatSync(candidate, { throwIfNoEntry: false })) return candidate;
  }
  return 'pwsh';
}

// The OpenCode step with fake programs first on PATH (and no other opencode): .cmd files that print a version, and a
// scratch LOCALAPPDATA that holds a stand-in for OpenCode Desktop's bundled CLI when `desktop` is set.
function openCodeStepOutput(files, { desktop = false } = {}) {
  const binDir = newConfigDir(`fake-bin-${crypto.randomBytes(3).toString('hex')}`);
  for (const [name, lines] of Object.entries(files)) fs.writeFileSync(path.join(binDir, name), ['@echo off', ...lines, ''].join('\r\n'));
  const localAppData = newConfigDir(`local-app-data-${crypto.randomBytes(3).toString('hex')}`);
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  if (desktop) {
    const resources = path.join(localAppData, 'Programs', '@opencodedesktop', 'resources');
    fs.mkdirSync(resources, { recursive: true });
    // any small program stands in: the step only needs the file and reads the first line it prints
    fs.copyFileSync(path.join(systemRoot, 'System32', 'whoami.exe'), path.join(resources, 'opencode-cli.exe'));
  }
  const targetConfigDir = newConfigDir(`cli-config-${crypto.randomBytes(3).toString('hex')}`);
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, LOCALAPPDATA: localAppData, PATH: `${binDir};${systemRoot}\\System32` };
  const args = [...PWSH_ARGS, '-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', targetConfigDir, '-Set', 'Essentials',
    '-SkipToolkit', '-DryRun'];
  const result = spawnSync(pwshPath(), args, { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  return `${result.stdout || ''}${result.stderr || ''}`;
}

test('bootstrap: the OpenCode step installs OpenCode Desktop (dry run), keeps a present one and reports an OpenCode 1 CLI', { skip: noPwsh }, () => {
  const missing = openCodeStepOutput({});
  assert.match(missing, /--- OpenCode\r?\ndry-run: winget install -e --id Anomaly\.OpenCode\.Desktop/);
  const present = openCodeStepOutput({}, { desktop: true });
  assert.match(present, /present: OpenCode Desktop/);
  assert.doesNotMatch(present, /winget install/);
  const oldCli = openCodeStepOutput({ 'opencode.cmd': ['echo 1.19.5'] }, { desktop: true });
  assert.match(oldCli, /present: opencode 1\.19\.5/);
  assert.match(oldCli, /is OpenCode 1\.19\.5, which rejects this repo's OpenCode 2 config: remove it \(npm uninstall -g opencode-ai\)/);
  const newCli = openCodeStepOutput({ 'opencode.cmd': ['echo opencode v2.0.29'] }, { desktop: true });
  assert.match(newCli, /present: opencode 2\.0\.29/);
  assert.doesNotMatch(newCli, /which rejects/);
});

test('sync.ps1 -DryRun lists its plan and changes nothing in the repo', { skip: noPwsh }, () => {
  const statusBefore = repoStatus();
  const result = runPwsh(['-File', path.join(REPO_DIR, 'sync.ps1'), '-ConfigDir', configDir, '-RepoDir', REPO_DIR, '-DryRun']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /\(dry run\)/);
  assert.equal(repoStatus(), statusBefore, 'a dry run must not change the repo');
});

function runPwshQuick(command) {
  return spawnSync('pwsh', [...PWSH_ARGS, '-Command', command], { timeout: SCRIPT_TIMEOUT_MS }).status;
}

const analyzerAvailable = pwshAvailable && runPwshQuick('if (Get-Module -ListAvailable PSScriptAnalyzer) { exit 0 } else { exit 3 }') === 0;

test('PSScriptAnalyzer finds no warnings or errors in the PowerShell scripts',
  { skip: analyzerAvailable ? false : 'PSScriptAnalyzer is not installed' }, () => {
    const paths = PS_SCRIPTS.map(script => `'${path.join(REPO_DIR, script).replace(/'/g, "''")}'`).join(',');
    const command = `$ErrorActionPreference = 'Stop'; $results = @(foreach ($file in @(${paths})) { Invoke-ScriptAnalyzer -Path $file -Severity Warning,Error }); `
      + "$results | ForEach-Object { \"$($_.ScriptName):$($_.Line) $($_.RuleName) $($_.Message)\" }; exit $results.Count";
    const result = runPwsh(['-Command', command]);
    assert.equal(result.status, 0, result.output);
  });

test('the repo has no CI workflows: every check runs locally', () => {
  assert.ok(!fs.existsSync(path.join(REPO_DIR, '.github', 'workflows')), '.github/workflows must not come back');
});

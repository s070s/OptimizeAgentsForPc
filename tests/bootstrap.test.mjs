// Runs bootstrap.ps1 and sync.ps1 against a scratch config dir, and PSScriptAnalyzer on the repo's scripts.
// With -SkipToolkit -SkipPlugins bootstrap.ps1 writes only below -ConfigDir, plus %TEMP%\claude\browser-profiles;
// TEMP/TMP point into the scratch dir, so nothing outside it is written.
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
const PS_SCRIPTS = ['bootstrap.ps1', 'sync.ps1', 'claude/skills/fresh-pc-setup/scripts/setup.ps1',
  'claude/skills/fresh-pc-setup/scripts/inventory.ps1', 'claude/skills/fresh-pc-setup/scripts/shared.ps1'];
const RETIRED_DENY_RULES = ['Bash(git reset *)', 'Bash(git restore:*)', 'PowerShell(git restore *)',
  'Bash(git stash)', 'Bash(git stash -*)', 'PowerShell(git stash pop *)'];
const RETIRED_ASK_RULE = 'Bash(git push *)';
const OWN_DENY_RULE = 'Bash(my-own-tool --wipe *)';
const HARD_RESET_RULE = 'Bash(git reset --hard*)';
const RETIRED_ENV_KEY = 'BASH_DEFAULT_TIMEOUT_MS';
const RETIRED_REPO_FILE = 'skills/retired-example/SKILL.md';

const pwshAvailable = spawnSync('pwsh', [...PWSH_ARGS, '-Command', 'exit 0'], { timeout: SCRIPT_TIMEOUT_MS }).status === 0;
const noPwsh = pwshAvailable ? false : 'pwsh is not installed';

let scratchDir;
let configDir;
let tempDir;

before(() => {
  scratchDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  configDir = path.join(scratchDir, 'config');
  tempDir = path.join(scratchDir, 'tmp');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
});

after(() => {
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function runPwsh(args, targetConfigDir = configDir) {
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, CLAUDE_CONFIG_DIR: targetConfigDir };
  const result = spawnSync('pwsh', [...PWSH_ARGS, ...args], { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function runBootstrap(targetConfigDir = configDir) {
  return runPwsh(['-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', targetConfigDir, '-Set', 'Essentials',
    '-SkipToolkit', '-SkipPlugins'], targetConfigDir);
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

test('bootstrap drops retired rules and env values and keeps the PC\'s own rules', { skip: noPwsh }, () => {
  const seeded = {
    permissions: { deny: [...RETIRED_DENY_RULES, OWN_DENY_RULE], ask: [RETIRED_ASK_RULE] },
    env: { [RETIRED_ENV_KEY]: '600000' },
  };
  fs.writeFileSync(path.join(configDir, 'settings.json'), `${JSON.stringify(seeded, null, 2)}\n`);
  const result = runBootstrap();
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(configDir, 'settings.json'));
  const deny = settings.permissions.deny;
  for (const rule of RETIRED_DENY_RULES) assert.ok(!deny.includes(rule), `${rule} should be gone`);
  assert.ok(deny.includes(OWN_DENY_RULE), 'the PC\'s own deny rule should stay');
  assert.ok(deny.includes(HARD_RESET_RULE), `${HARD_RESET_RULE} should be present`);
  assert.ok(!(settings.permissions.ask || []).includes(RETIRED_ASK_RULE), `${RETIRED_ASK_RULE} should be gone`);
  assert.ok(!Object.prototype.hasOwnProperty.call(settings.env || {}, RETIRED_ENV_KEY), `${RETIRED_ENV_KEY} should be gone`);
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

function hookCommands(entries) {
  return (entries || []).flatMap(entry => entry.hooks.map(handler => handler.command));
}

test('bootstrap keeps the PC\'s own keys, env and hooks, drops its own retired hooks, and a second run changes nothing',
  { skip: noPwsh }, () => {
    const targetConfigDir = newConfigDir('merge-config');
    const ownHookDir = `${targetConfigDir.replace(/\\/g, '/')}/hooks/cc`;
    const userHook = command => ({ hooks: [{ type: 'command', command }] });
    const seeded = {
      myOwnKey: 'kept',
      env: { MY_OWN_ENV: 'kept' },
      hooks: {
        PreToolUse: [{ matcher: 'MyTool', ...userHook('node "C:/mine/my-hook.js"') }, { matcher: 'Bash', ...userHook(`node "${ownHookDir}/old-pre-bash.js"`) },
          // one entry holding the PC's own handler and a repo one: the PC's handler must stay
          { matcher: 'Edit', hooks: [...userHook('node "C:/mine/mixed.js"').hooks, ...userHook(`node "${ownHookDir}/old-pre-edit.js"`).hooks] }],
        Notification: [userHook('node "C:/mine/notify.js"'), userHook(`node "${ownHookDir}/retired.js"`),
          { hooks: [...userHook('node "C:/mine/notify-mixed.js"').hooks, ...userHook(`node "${ownHookDir}/retired.js"`).hooks] }],
        PreCompact: [userHook(`node "${ownHookDir}/retired.js"`)],
      },
    };
    fs.writeFileSync(path.join(targetConfigDir, 'settings.json'), `${JSON.stringify(seeded, null, 2)}\n`);
    const first = runBootstrap(targetConfigDir);
    assert.equal(first.status, 0, first.output);
    const settings = readJson(path.join(targetConfigDir, 'settings.json'));
    assert.equal(settings.myOwnKey, 'kept');
    assert.equal(settings.env.MY_OWN_ENV, 'kept');
    const preToolUse = hookCommands(settings.hooks.PreToolUse);
    assert.ok(preToolUse.includes('node "C:/mine/my-hook.js"'), first.output);
    assert.ok(preToolUse.some(command => command.endsWith('/hooks/cc/pre-bash.js"')), 'the repo\'s own pre-bash hook should be there');
    assert.ok(!preToolUse.some(command => command.includes('old-pre-bash.js')), 'the earlier copy of the repo hook should be gone');
    assert.ok(preToolUse.includes('node "C:/mine/mixed.js"'), 'the PC\'s handler in a mixed entry should stay');
    assert.ok(!preToolUse.some(command => command.includes('old-pre-edit.js')), 'the repo handler in a mixed entry should be gone');
    assert.deepEqual(hookCommands(settings.hooks.Notification), ['node "C:/mine/notify.js"', 'node "C:/mine/notify-mixed.js"']);
    assert.ok(!Object.prototype.hasOwnProperty.call(settings.hooks, 'PreCompact'), 'an event left with no hooks should be gone');

    const before = fileHashes(targetConfigDir);
    const second = runBootstrap(targetConfigDir);
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, /unchanged: settings\.json/);
    assert.match(second.output, /summary: 0 created, 0 replaced/);
    assert.deepEqual(fileHashes(targetConfigDir), before, 'a second run must not change or add a file');
  });

function runSetupDryRun(targetConfigDir, extraArgs = []) {
  const setup = path.join(REPO_DIR, 'claude', 'skills', 'fresh-pc-setup', 'scripts', 'setup.ps1');
  return runPwsh(['-File', setup, '-DryRun', ...extraArgs], targetConfigDir);
}

function listedTools(output) {
  const line = output.split(/\r?\n/).find(text => text.startsWith('tools: '));
  return line ? line.slice('tools: '.length).split(', ') : [];
}

test('setup.ps1 -DryRun lists the essentials plus the chosen tools, and installs without upgrading', { skip: noPwsh }, () => {
  const targetConfigDir = newConfigDir('setup-config');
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
  const shared = path.join(REPO_DIR, 'claude', 'skills', 'fresh-pc-setup', 'scripts', 'shared.ps1');
  const quoted = text => `'${text.replace(/'/g, "''")}'`;
  const command = `$ErrorActionPreference = 'Stop'; . ${quoted(shared)}; `
    + `Add-FileLine -Path ${quoted(profilePath)} -Line 'eval one' -NewLine "\`n"; `
    + `Add-FileLine -Path ${quoted(profilePath)} -Line 'eval two' -NewLine "\`n"`;
  const result = runPwsh(['-Command', command]);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(profilePath, 'utf8'), 'export EXISTING=1\neval one\neval two\n');
});

// A scratch repo with only the files bootstrap.ps1 needs (no plugins.json) and a settings.meta.json naming the
// given secret env keys.
function newMinimalRepo(name, secretEnvKeys = []) {
  const repoDir = newConfigDir(name);
  const scriptsPart = path.join('claude', 'skills', 'fresh-pc-setup');
  for (const part of ['inventory.json', path.join('scripts', 'inventory.ps1'), path.join('scripts', 'shared.ps1')]) {
    fs.mkdirSync(path.dirname(path.join(repoDir, scriptsPart, part)), { recursive: true });
    fs.copyFileSync(path.join(REPO_DIR, scriptsPart, part), path.join(repoDir, scriptsPart, part));
  }
  fs.writeFileSync(path.join(repoDir, 'claude', 'settings.json'), '{ "env": { "CI": "true" } }\n');
  fs.writeFileSync(path.join(repoDir, 'claude', 'settings.meta.json'), `${JSON.stringify({ secretEnvKeys })}\n`);
  return repoDir;
}

function runBootstrapFrom(repoDir, targetConfigDir) {
  return runPwsh(['-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', targetConfigDir, '-RepoDir', repoDir,
    '-Set', 'Essentials', '-SkipToolkit', '-SkipPlugins'], targetConfigDir);
}

test('bootstrap runs from a repo without plugins.json', { skip: noPwsh }, () => {
  const result = runBootstrapFrom(newMinimalRepo('no-plugins-repo'), newConfigDir('no-plugins-config'));
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /summary: /);
});

test('bootstrap asks only for the secret env values this PC has not set, and never prints a value', { skip: noPwsh }, () => {
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  const setKey = `OCP_TEST_SET_${suffix}`;
  const missingKey = `OCP_TEST_MISSING_${suffix}`;
  const secretValue = `value-${suffix}`;
  const repoDir = newMinimalRepo('secret-repo', [setKey, missingKey]);
  const targetConfigDir = newConfigDir('secret-config');
  fs.writeFileSync(path.join(targetConfigDir, 'settings.json'), `${JSON.stringify({ env: { [setKey]: secretValue } })}\n`);
  // the second run leaves settings.json unchanged and must still name the missing key
  for (const run of ['first', 'second']) {
    const result = runBootstrapFrom(repoDir, targetConfigDir);
    assert.equal(result.status, 0, `${run}: ${result.output}`);
    assert.match(result.output, new RegExp(`set the env value "${missingKey}"`), `${run}: ${result.output}`);
    assert.doesNotMatch(result.output, new RegExp(`set the env value "${setKey}"`), `${run}: ${result.output}`);
    assert.ok(!result.output.includes(secretValue), `${run}: a secret value was printed`);
  }
});

// Optional installable items a group brings, with the runtimes and tools its members need, computed here from
// inventory.json on its own, to check the menu count against.
function groupInstallCount(inventory, groupId) {
  const items = [...inventory.tools, ...inventory.plugins];
  const byName = new Map(items.map(item => [item.id.split('@')[0], item]));
  const pending = items.filter(item => (item.groups || []).includes(groupId)).map(item => item.id.split('@')[0]);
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
  const scripts = path.join(REPO_DIR, 'claude', 'skills', 'fresh-pc-setup', 'scripts');
  const inventoryPath = path.join(REPO_DIR, 'claude', 'skills', 'fresh-pc-setup', 'inventory.json');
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
  const shared = path.join(REPO_DIR, 'claude', 'skills', 'fresh-pc-setup', 'scripts', 'shared.ps1');
  const command = `$ErrorActionPreference = 'Stop'; . '${shared.replace(/'/g, "''")}'; `
    + "Join-PathList -SessionPath 'C:\\session-only;C:\\both' -RegistryPath 'c:\\both\\;C:\\new-install;;'";
  const result = runPwsh(['-Command', command]);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.output.trim(), 'C:\\session-only;C:\\both;C:\\new-install');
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
    // CI names the exact version to use (test.yml); without it, the newest one installed
    const importPinned = 'if ($env:PSSCRIPTANALYZER_VERSION) { Import-Module PSScriptAnalyzer -RequiredVersion $env:PSSCRIPTANALYZER_VERSION }; ';
    const command = `$ErrorActionPreference = 'Stop'; ${importPinned}$results = @(foreach ($file in @(${paths})) { Invoke-ScriptAnalyzer -Path $file -Severity Warning,Error }); `
      + "$results | ForEach-Object { \"$($_.ScriptName):$($_.Line) $($_.RuleName) $($_.Message)\" }; exit $results.Count";
    const result = runPwsh(['-Command', command]);
    assert.equal(result.status, 0, result.output);
  });

test('CI pins its actions to commit SHAs and PSScriptAnalyzer to one version, and runs once per pull request', () => {
  const workflow = fs.readFileSync(path.join(REPO_DIR, '.github', 'workflows', 'test.yml'), 'utf8').replace(/\r\n/g, '\n');
  const usesLines = workflow.split('\n').filter(line => /^\s*-?\s*uses:/.test(line));
  assert.ok(usesLines.length > 0, 'test.yml should use actions');
  for (const line of usesLines) assert.match(line, /uses:\s*[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line);
  assert.match(workflow, /^\s+PSSCRIPTANALYZER_VERSION: \d+\.\d+\.\d+$/m);
  assert.match(workflow, /Install-Module PSScriptAnalyzer -RequiredVersion \$version/);
  // a push to a PR branch would run the tests twice (push and pull_request) without the branch filter
  assert.match(workflow, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:/m);
});

// The plugin step (skipped by every other test here) must find its shared helpers. -DryRun writes nothing; a fake
// `claude` first on PATH answers the list calls with empty JSON.
test('bootstrap: the plugin step runs (dry run, fake claude)', { skip: noPwsh }, () => {
  const binDir = newConfigDir('fake-claude-bin');
  fs.writeFileSync(path.join(binDir, 'claude.cmd'), ['@echo off', 'echo []', ''].join('\r\n'));
  const targetConfigDir = newConfigDir('plugin-dry-run');
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, CLAUDE_CONFIG_DIR: targetConfigDir, PATH: `${binDir};${process.env.PATH}` };
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', targetConfigDir,
    '-Set', 'Essentials', '-SkipToolkit', '-DryRun'], { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.equal(result.status, 0, output);
  assert.match(output, /--- plugins/);
  assert.doesNotMatch(output, /not recognized/);
});

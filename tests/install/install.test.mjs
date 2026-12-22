// install.ps1 as a whole against scratch homes: dry runs on an empty and a pre-filled home, the client choice, the
// selection file and the guard that keeps a test run out of the real user's folders.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, SCRIPT_TIMEOUT_MS, fileHashes, installedHashes, newHome, newScratchRoot, noPwsh, quotePwsh, readJson, removeScratchRoot, runInstall, runPwsh, scratchEnv, writeJson, writeTree } from './helpers.mjs';

// A repo file each client installs (OpenCode gets the rules as skills).
const MODIFIED_REPO_FILES = { claude: path.join('rules', 'tests.md'), opencode: path.join('skills', 'rules-tests', 'SKILL.md') };
const FOREIGN_FILES = [path.join('skills', 'my-own', 'SKILL.md'), 'my-notes.txt'];

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

function countMatches(text, pattern) {
  return (text.match(pattern) || []).length;
}

test('install dry run on an empty home: every step runs, lists what it would create, and writes nothing', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'empty-dry-run');
  const result = runInstall(layout, ['-Clients', 'claude,opencode', '-Set', 'Essentials', '-DryRun'], { keepSteps: true });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^install claude, opencode \(dry run\)/m);
  assert.equal(countMatches(result.output, /^--- toolkit \(setup\.ps1\)/gm), 1, 'the toolkit step runs once for the PC');
  assert.match(result.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* Git\.Git/);
  for (const client of ['claude', 'opencode']) {
    assert.match(result.output, new RegExp(`^=== ${client} -> .* \\(dry run\\)`, 'm'));
    assert.match(result.output, new RegExp(`--- summary \\(${client}\\): [1-9]\\d* created, 0 replaced`));
  }
  assert.match(result.output, /would create: /);
  assert.match(result.output, /dry-run: claude plugin install /);
  assert.match(result.output, /dry-run: winget install -e --id /);
  // a claude on PATH (the fake one) does not count as the installed program under test
  assert.match(result.output, /dry-run: winget install -e --id Anthropic\.ClaudeCode/);
  assert.deepEqual(installedHashes(layout), { claude: {}, opencode: {}, copilot: {}, codex: {}, agentsSkills: {}, selection: {} }, 'a dry run writes nothing');
  assert.ok(!fs.existsSync(path.join(layout.temp, 'TailorAgents')), 'the staging folder is removed');
});

// A home that already has both clients: the PC's own keys, hooks, files and skills, a repo file changed on this PC
// and the toolkit choice an older install recorded in Claude's pc-profile.json.
function writePrefilledHome(layout) {
  writeJson(path.join(layout.claude, 'settings.json'), {
    myOwnKey: 'kept',
    hooks: { PreToolUse: [{ matcher: 'MyTool', hooks: [{ type: 'command', command: 'node "C:/mine/my-hook.js"' }] }] },
  });
  writeJson(path.join(layout.claude, 'pc-profile.json'), { selection: { chosen: ['hyperfine'], optional: ['hyperfine'] } });
  writeJson(path.join(layout.opencode, 'opencode.json'), { $schema: 'https://opencode.ai/config.json', myOwnKey: 'kept' });
  for (const [client, configDir] of [['claude', layout.claude], ['opencode', layout.opencode]]) {
    for (const relative of [...FOREIGN_FILES, MODIFIED_REPO_FILES[client]]) {
      fs.mkdirSync(path.dirname(path.join(configDir, relative)), { recursive: true });
      fs.writeFileSync(path.join(configDir, relative), `this PC's own ${relative}\n`);
    }
  }
}

function backupsOf(directory, name) {
  return fs.readdirSync(directory).filter(entry => entry.startsWith(`${name}.bak-`));
}

test('install on a pre-filled home: the dry run changes nothing, the real run keeps the PC\'s own keys and files, backs up what it replaces and moves the old choice into selection.json',
  { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, 'prefilled');
    writePrefilledHome(layout);
    const original = installedHashes(layout);

    const dryRun = runInstall(layout, ['-Clients', 'claude,opencode', '-DryRun']);
    assert.equal(dryRun.status, 0, dryRun.output);
    assert.match(dryRun.output, /would merge \(live file differs\): settings\.json/);
    assert.match(dryRun.output, /would merge \(live file differs\): opencode\.json/);
    assert.match(dryRun.output, /would replace \(live file differs\): rules[\\/]tests\.md/);
    assert.match(dryRun.output, /would replace \(live file differs\): skills[\\/]rules-tests[\\/]SKILL\.md/);
    assert.match(dryRun.output, /chosen: hyperfine/);
    assert.deepEqual(installedHashes(layout), original, 'a dry run changes nothing');

    // no -Set: a non-interactive run takes this PC's earlier choice
    const result = runInstall(layout, ['-Clients', 'claude,opencode']);
    assert.equal(result.status, 0, result.output);
    const settings = readJson(path.join(layout.claude, 'settings.json'));
    assert.equal(settings.myOwnKey, 'kept');
    assert.ok(settings.hooks.PreToolUse.some(entry => entry.hooks.some(handler => handler.command === 'node "C:/mine/my-hook.js"')), 'the PC\'s own hook stays');
    assert.equal(readJson(path.join(layout.opencode, 'opencode.json')).myOwnKey, 'kept');
    for (const [client, configDir, configName] of [['claude', layout.claude, 'settings.json'], ['opencode', layout.opencode, 'opencode.json']]) {
      const modified = MODIFIED_REPO_FILES[client];
      const modifiedText = `this PC's own ${modified}\n`;
      for (const relative of [...FOREIGN_FILES, modified]) assert.ok(fs.existsSync(path.join(configDir, relative)), `${relative} must still be there`);
      for (const relative of FOREIGN_FILES) assert.equal(fs.readFileSync(path.join(configDir, relative), 'utf8'), `this PC's own ${relative}\n`);
      assert.notEqual(fs.readFileSync(path.join(configDir, modified), 'utf8'), modifiedText, 'the repo file wins');
      const modifiedDir = path.dirname(path.join(configDir, modified));
      const backups = backupsOf(modifiedDir, path.basename(modified));
      assert.equal(backups.length, 1, `${configDir}: the changed repo file is backed up`);
      assert.equal(fs.readFileSync(path.join(modifiedDir, backups[0]), 'utf8'), modifiedText);
      assert.equal(backupsOf(configDir, configName).length, 1, `${configName} is backed up before the merge`);
    }
    assert.deepEqual(readJson(layout.selection).chosen, ['hyperfine']);
    for (const configDir of [layout.claude, layout.opencode]) {
      assert.deepEqual(readJson(path.join(configDir, 'pc-profile.json')).selection.chosen, ['hyperfine'], `${configDir}: the selection is copied in`);
    }

    const afterFirst = installedHashes(layout);
    const second = runInstall(layout, ['-Clients', 'claude,opencode']);
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, /summary \(claude\): 0 created, 0 replaced/);
    assert.match(second.output, /summary \(opencode\): 0 created, 0 replaced/);
    assert.deepEqual(installedHashes(layout), afterFirst, 'a second run must not change or add a file');
  });

// The installer creates %TEMP%\<install.tempName>; the rendered tree names its temp folder by the phrases' "temp" slot.
// Both must name the same folder.
test('each client manifest\'s install.tempName is the last part of its phrases.json temp path', () => {
  const clientsDir = path.join(REPO_DIR, 'clients');
  const checked = [];
  for (const client of fs.readdirSync(clientsDir)) {
    const manifestPath = path.join(clientsDir, client, 'manifest.json');
    const phrasesPath = path.join(clientsDir, client, 'phrases.json');
    if (!fs.existsSync(manifestPath) || !fs.existsSync(phrasesPath)) continue;
    const tempName = readJson(manifestPath).install?.tempName;
    const tempPhrase = readJson(phrasesPath).temp;
    if (tempName === undefined || tempPhrase === undefined) continue;
    const tempText = Array.isArray(tempPhrase) ? tempPhrase.join('\n') : tempPhrase;
    assert.equal(tempName, tempText.split(/[\\/]/).at(-1), `clients/${client}`);
    checked.push(client);
  }
  assert.ok(['claude', 'opencode', 'copilot'].every(client => checked.includes(client)), `checked: ${checked.join(', ')}`);
});

// Both old bootstraps ran on this PC: each client's pc-profile.json holds its own choice (a Claude plugin, an OpenCode
// MCP server), and no selection.json exists yet.
function writeTwoProfiles(layout) {
  writeJson(path.join(layout.claude, 'pc-profile.json'), { selection: { chosen: ['superpowers'], optional: ['superpowers'] } });
  writeJson(path.join(layout.opencode, 'pc-profile.json'), { selection: { chosen: ['microsoft-docs'], optional: ['microsoft-docs'] } });
}

function openCodeServers(layout) {
  return Object.keys(readJson(path.join(layout.opencode, 'opencode.json')).mcp.servers);
}

test('install of both clients takes in both old pc-profile.json choices: nothing chosen is dropped, and each client is marked migrated', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'two-profiles');
  writeTwoProfiles(layout);
  const result = runInstall(layout, ['-Clients', 'claude,opencode']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /chosen: superpowers, microsoft-docs/);
  const selection = readJson(layout.selection);
  assert.deepEqual(selection.chosen, ['superpowers', 'microsoft-docs']);
  assert.deepEqual(selection.migrated, ['claude', 'opencode']);
  assert.ok(openCodeServers(layout).includes('microsoft-docs'), 'the PC\'s chosen MCP server stays');
});

test('a later first install of the other client still takes in its own old pc-profile.json choice', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'two-profiles-one-by-one');
  writeTwoProfiles(layout);
  const claudeRun = runInstall(layout, ['-Clients', 'claude']);
  assert.equal(claudeRun.status, 0, claudeRun.output);
  assert.deepEqual(readJson(layout.selection), { chosen: ['superpowers'], optional: ['superpowers'], migrated: ['claude'], runtimeVersion: 'Lts' });
  const openCodeRun = runInstall(layout, ['-Clients', 'opencode']);
  assert.equal(openCodeRun.status, 0, openCodeRun.output);
  assert.match(openCodeRun.output, /chosen: microsoft-docs/);
  const selection = readJson(layout.selection);
  assert.deepEqual(selection.chosen, ['microsoft-docs', 'superpowers'], 'the Claude plugin, unknown to OpenCode, is kept');
  assert.deepEqual(selection.migrated, ['claude', 'opencode']);
  assert.ok(openCodeServers(layout).includes('microsoft-docs'), 'the PC\'s chosen MCP server stays');
  // migrated: a changed pc-profile.json is not read again
  writeJson(path.join(layout.opencode, 'pc-profile.json'), { selection: { chosen: ['github'] } });
  const third = runInstall(layout, ['-Clients', 'opencode', '-DryRun']);
  assert.equal(third.status, 0, third.output);
  assert.match(third.output, /chosen: microsoft-docs\r?$/m);
});

// The rendered trees name %TEMP%\<temp name>; GetTempPath() would take TMP first.
test('install puts the client temp folder and its own staging under TEMP, never under a different TMP', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'temp-not-tmp');
  const otherTmp = path.join(layout.home, 'other-tmp');
  fs.mkdirSync(otherTmp);
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials'], { extraEnv: { TMP: otherTmp } });
  assert.equal(result.status, 0, result.output);
  assert.ok(fs.existsSync(path.join(layout.temp, 'claude', 'browser-profiles')), 'browser-profiles goes under TEMP');
  assert.deepEqual(fs.readdirSync(otherTmp), [], 'nothing goes under TMP');
});

test('install -Clients all installs every client that has an installer', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'all');
  const result = runInstall(layout, ['-Clients', 'all', '-Set', 'Essentials', '-DryRun']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^install claude, opencode, copilot, codex \(dry run\)/m);
  assert.deepEqual(installedHashes(layout), { claude: {}, opencode: {}, copilot: {}, codex: {}, agentsSkills: {}, selection: {} }, 'a dry run writes nothing');
});

test('install refuses an unknown client before writing anything', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'refused');
  for (const [clients, message] of [['cursor', /unknown client\(s\): cursor/], ['claude,cursor', /unknown client\(s\): cursor/]]) {
    const result = runInstall(layout, ['-Clients', clients, '-Set', 'Essentials']);
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, message);
  }
  assert.deepEqual(installedHashes(layout), { claude: {}, opencode: {}, copilot: {}, codex: {}, agentsSkills: {}, selection: {} });
});

test('install needs -Clients in a non-interactive run', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'no-clients');
  const result = runInstall(layout, ['-Set', 'Essentials']);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /-Clients is required in a non-interactive run/);
});

test('install -TreeDir goes with exactly one client', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'tree-dir');
  const result = runInstall(layout, ['-Clients', 'claude,opencode', '-Set', 'Essentials', '-TreeDir', layout.home]);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /-TreeDir goes with exactly one client/);
});

test('with AGENTS_INSTALL_TEST=1 install refuses a config dir in the real user\'s folders, even for a dry run', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'guard');
  // os.homedir() is this user's real profile; the folder does not exist and must not be created
  const realClaudeDir = path.join(os.homedir(), '.claude', 't9-guard-probe-nonexistent');
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', '-DryRun'], { extraEnv: { CLAUDE_CONFIG_DIR: realClaudeDir } });
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /AGENTS_INSTALL_TEST=1 and this run would touch the real user's folders/);
  assert.ok(!fs.existsSync(realClaudeDir));
});

// setup.ps1 (dry run) reads ~/.bashrc to add its profile lines; a folder of that name makes it fail.
test('install prints an issue of the toolkit step once and exits 1', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'toolkit-issue');
  fs.mkdirSync(path.join(layout.home, '.bashrc'));
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', '-SkipPlugins', '-SkipApp', '-DryRun'], { keepSteps: true });
  assert.equal(result.status, 1, result.output);
  assert.equal(countMatches(result.output, /^issue: toolkit: setup\.ps1 exited with 1 /gm), 1, result.output);
});

test('with AGENTS_INSTALL_TEST=1 a real toolkit step is refused before any client is installed', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'guard-toolkit');
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', '-SkipPlugins', '-SkipApp'], { keepSteps: true });
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /AGENTS_INSTALL_TEST=1: the toolkit step installs programs on this PC/);
  assert.deepEqual(fileHashes(layout.claude), {}, 'no client file is written');
});

// Runs PowerShell statements with installer/common.ps1 dot-sourced and the script-scope state its functions read.
function runCommon(layout, statements, extraEnv = {}) {
  const common = path.join(REPO_DIR, 'installer', 'common.ps1');
  const script = [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 3.0',
    `$RepoDir = ${quotePwsh(REPO_DIR)}`, '$DryRun = $false', "$Timestamp = 'test'",
    '$Counts = [ordered]@{ created = 0; replaced = 0; unchanged = 0 }',
    '$Issues = [System.Collections.Generic.List[string]]::new()', '$ManualSteps = [System.Collections.Generic.List[string]]::new()',
    `. ${quotePwsh(common)}`, ...statements,
  ].join('; ');
  return runPwsh(['-Command', script], scratchEnv(layout, extraEnv));
}

// A root spelled differently from the file paths (8.3 short names do the same) must not shift the relative paths.
test('the tree copy puts files at their relative paths when the tree root is spelled with a .., forward slashes and a trailing separator', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'tree-root-spelling');
  const tree = writeTree(path.join(layout.home, 'tree'), { 'rules/a.md': 'a\n', 'hooks/cc/b.js': 'b\n', 'settings.json': '{}\n' });
  const spelled = `${tree.replaceAll('\\', '/')}/sub/../`;
  const configDir = path.join(layout.home, 'target');
  const result = runCommon(layout, [
    "$ClientManifest = @{ install = @{ mergedFiles = @('settings.json') } }",
    `$ConfigDir = ${quotePwsh(configDir)}`, `$ClientTree = ${quotePwsh(spelled)}`, 'Install-ClientTree',
  ]);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(Object.keys(fileHashes(configDir)).sort(), ['hooks\\cc\\b.js', 'repo-files.json', 'rules\\a.md']);
});

test('the tree copy puts files at their relative paths when the tree root is an 8.3 short name', { skip: noPwsh }, (t) => {
  const layout = newHome(scratchRoot, 'tree-root-short-name');
  const tree = writeTree(path.join(layout.home, 'long folder name'), { 'rules/a.md': 'a\n', 'hooks/cc/b.js': 'b\n', 'settings.json': '{}\n' });
  const shortNameScript = [
    "$ErrorActionPreference = 'Stop'",
    `Add-Type -Namespace ShortName -Name Native -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern uint GetShortPathNameW(string longPath, System.Text.StringBuilder shortPath, uint length);'`,
    '$buffer = [System.Text.StringBuilder]::new(1024)',
    `[void][ShortName.Native]::GetShortPathNameW(${quotePwsh(tree)}, $buffer, 1024)`,
    'Write-Output "short=$($buffer.ToString())"',
  ].join('; ');
  const shortNameResult = runPwsh(['-Command', shortNameScript], scratchEnv(layout));
  assert.equal(shortNameResult.status, 0, shortNameResult.output);
  const shortTree = shortNameResult.output.match(/^short=(.+)$/m)?.[1].trim();
  if (!shortTree || shortTree.toLowerCase() === tree.toLowerCase()) {
    t.skip('8.3 short names are not enabled on this drive');
    return;
  }
  const configDir = path.join(layout.home, 'target');
  const result = runCommon(layout, [
    "$ClientManifest = @{ install = @{ mergedFiles = @('settings.json') } }",
    `$ConfigDir = ${quotePwsh(configDir)}`, `$ClientTree = ${quotePwsh(shortTree)}`, 'Install-ClientTree',
  ]);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(Object.keys(fileHashes(configDir)).sort(), ['hooks\\cc\\b.js', 'repo-files.json', 'rules\\a.md']);
});

test('Test-PackagedProcess is false in a normal terminal',{ skip: noPwsh }, () => {
  const result = runCommon(newHome(scratchRoot, 'not-packaged'), ['Write-Output "packaged=$(Test-PackagedProcess)"']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /packaged=False/);
});

test('Test-VirtualizedPackageName passes the Microsoft Store PowerShell and no package, refuses other packages', { skip: noPwsh }, () => {
  const names = {
    'Microsoft.PowerShell_7.7.0.0_x64__8wekyb3d8bbwe': 'False',
    'Microsoft.PowerShellPreview_7.8.0.0_x64__8wekyb3d8bbwe': 'False',
    '': 'False',
    'Claude_1.2.3.0_x64__pzs8sxrjxfjjc': 'True',
    'Microsoft.PowerShell_7.7.0.0_x64__otherpublisher': 'True',
    'Microsoft.PowerShell.Other_1.0.0.0_x64__8wekyb3d8bbwe': 'True',
    'Microsoft.PowerShellX_1.0.0.0_x64__8wekyb3d8bbwe': 'True',
    'Microsoft.PowerShell_7.7.0.0_neutral_split.scale-100_8wekyb3d8bbwe': 'False',
    '<error 87>': 'True',
  };
  const result = runCommon(newHome(scratchRoot, 'virtualized-name'), Object.keys(names).map((name, index) => `Write-Output "name${index}=$(Test-VirtualizedPackageName ${quotePwsh(name)})"`));
  assert.equal(result.status, 0, result.output);
  Object.values(names).forEach((expected, index) => assert.match(result.output, new RegExp(`^name${index}=${expected}\\s*$`, 'm')));
});

test('install stops before writing anything when it runs inside a packaged app', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'packaged');
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials'], { extraEnv: { AGENTS_INSTALL_TEST_PACKAGED: '1' } });
  assert.notEqual(result.status, 0, result.output);
  // pwsh wraps its error text at the console width: join the wrapped lines
  assert.match(result.output.replace(/\r?\n\s*\|\s*/g, ' '), /Run install\.ps1 from a normal terminal, not from inside a packaged desktop app such as the Claude desktop app \(its MSIX container redirects %LOCALAPPDATA%\)\./);
  assert.deepEqual(installedHashes(layout), { claude: {}, opencode: {}, copilot: {}, codex: {}, agentsSkills: {}, selection: {} });
});

test('a write error in one client is reported as an issue, the next client is still installed and the exit code is 1', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'client-fails');
  // a file where Claude needs the rules folder
  fs.mkdirSync(layout.claude, { recursive: true });
  fs.writeFileSync(path.join(layout.claude, 'rules'), 'not a folder\n');
  const result = runInstall(layout, ['-Clients', 'claude,opencode', '-Set', 'Essentials']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /^issue: claude: install stopped: /m);
  assert.match(result.output, /--- summary \(opencode\): [1-9]\d* created/);
  assert.ok(fs.existsSync(path.join(layout.opencode, 'opencode.json')), 'OpenCode is installed after Claude failed');
});

test('a change of letter case alone replaces a generated file', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'case-only');
  assert.equal(runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials']).status, 0);
  const profilePath = path.join(layout.claude, 'pc-profile.json');
  const original = fs.readFileSync(profilePath, 'utf8');
  fs.writeFileSync(profilePath, original.toLowerCase());
  assert.notEqual(fs.readFileSync(profilePath, 'utf8'), original, 'the probe must differ in case');
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials']);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(profilePath, 'utf8'), original);
});

test('install refuses a second positional argument instead of binding it to -Set', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'positional');
  const result = runInstall(layout, ['-Clients', 'claude', 'all']);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /positional parameter cannot be found/i);
  assert.deepEqual(installedHashes(layout), { claude: {}, opencode: {}, copilot: {}, codex: {}, agentsSkills: {}, selection: {} });
});

test('a second run leaves repo-files.json alone and a changed repo file gets a backup name unique per run', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'manifest-and-stamp');
  // render once: two renders of a working tree that is being edited could differ
  const tree = path.join(scratchRoot, 'manifest-and-stamp-tree');
  const render = spawnSync(process.execPath, [path.join(REPO_DIR, 'tools', 'render.mjs'), 'claude', tree], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(render.status, 0, `${render.stdout}${render.stderr}`);
  const installArgs = ['-Clients', 'claude', '-Set', 'Essentials', '-TreeDir', tree];
  assert.equal(runInstall(layout, installArgs).status, 0);
  const manifestPath = path.join(layout.claude, 'repo-files.json');
  const modifiedTime = fs.statSync(manifestPath).mtimeMs;
  const testsRule = path.join(layout.claude, MODIFIED_REPO_FILES.claude);
  fs.writeFileSync(testsRule, 'changed on this PC\n');
  assert.equal(runInstall(layout, installArgs).status, 0);
  assert.equal(fs.statSync(manifestPath).mtimeMs, modifiedTime, 'repo-files.json is not rewritten');
  const backups = backupsOf(path.dirname(testsRule), path.basename(testsRule));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /\.bak-\d{8}-\d{6}-\d{3}-\d+$/, 'the stamp has milliseconds and the process id');
});

test('a "~" default config dir keeps a $ in HOME literally', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'home-dollar');
  const result = runCommon(layout, ["Write-Output \"dir=$(Resolve-ConfigDirSpec @{ default = '~\\.probe' })\""], { HOME: 'C:\\Users\\a$&b', USERPROFILE: 'C:\\Users\\a$&b' });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /dir=C:\\Users\\a\$&b\\\.probe/);
});

test('install with XDG_CONFIG_HOME at a path with spaces and an é: OpenCode\'s rules and its external_directory allow rule name that folder', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'opencode-elsewhere');
  const configHome = path.join(scratchRoot, 'Config Home é');
  const configDir = path.join(configHome, 'opencode');
  const result = runInstall(layout, ['-Clients', 'opencode', '-Set', 'Essentials'], { extraEnv: { XDG_CONFIG_HOME: configHome } });
  assert.equal(result.status, 0, result.output);
  const configSlashed = path.resolve(configDir).split(path.sep).join('/');
  assert.ok(fs.readFileSync(path.join(configDir, 'AGENTS.md'), 'utf8').includes(`node ${configSlashed}/scripts/heavy.mjs`), 'AGENTS.md names the config dir');
  const allows = readJson(path.join(configDir, 'opencode.json')).permissions
    .filter(rule => rule.action === 'external_directory').map(rule => rule.resource);
  assert.ok(allows.includes(`${configSlashed}/*`), JSON.stringify(allows));
  assert.ok(!allows.includes('*/.config/opencode/*'), JSON.stringify(allows));
});

// clients.json next to selection.json: every installed client's folders, for the other clients' guards.
const clientsFileOf = layout => path.join(path.dirname(layout.selection), 'clients.json');
const slashed = folder => path.resolve(folder).split(path.sep).join('/');

test('install writes clients.json with each client\'s folders, keeps the clients of earlier runs and rewrites a broken file', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'clients-file');
  const customCodex = path.join(scratchRoot, 'clients-file-codex-home');
  const first = runInstall(layout, ['-Clients', 'claude,codex', '-Set', 'Essentials'], { extraEnv: { CODEX_HOME: customCodex } });
  assert.equal(first.status, 0, first.output);
  const recorded = readJson(clientsFileOf(layout)).clients;
  assert.deepEqual(Object.keys(recorded), ['claude', 'codex']);
  assert.equal(recorded.codex.configDir, path.resolve(customCodex));
  assert.deepEqual(recorded.codex.roots, [layout.agentsSkills]);
  assert.equal(recorded.codex.tempDir, path.join(layout.temp, 'codex'));
  assert.equal(recorded.claude.configDir, layout.claude);
  assert.ok(recorded.claude.ownedPaths.includes(path.join(layout.home, '.claude.json')), JSON.stringify(recorded.claude));
  assert.ok(recorded.claude.ownedPaths.includes(path.join(layout.home, 'AppData', 'Roaming', 'Claude')), JSON.stringify(recorded.claude));

  const second = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials'], { extraEnv: { CODEX_HOME: customCodex } });
  assert.equal(second.status, 0, second.output);
  assert.deepEqual(readJson(clientsFileOf(layout)).clients, recorded, 'a later run keeps codex and changes nothing');

  fs.writeFileSync(clientsFileOf(layout), '{ broken');
  const third = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials']);
  assert.equal(third.status, 0, third.output);
  assert.match(third.output, /clients\.json could not be read/);
  assert.deepEqual(Object.keys(readJson(clientsFileOf(layout)).clients), ['claude']);
});

test('a client installed at a custom path is refused by the other client\'s installed guards, and its text names that path', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'clients-guard');
  const customCodex = path.join(scratchRoot, 'clients-guard-codex-home');
  const install = runInstall(layout, ['-Clients', 'claude,codex', '-Set', 'Essentials'], { extraEnv: { CODEX_HOME: customCodex } });
  assert.equal(install.status, 0, install.output);
  assert.ok(fs.readFileSync(path.join(customCodex, 'AGENTS.md'), 'utf8').includes(`node ${slashed(customCodex)}/scripts/heavy.mjs`), 'the codex rules name its config dir');
  // a Claude Code session does not share CODEX_HOME: only clients.json tells its guards where Codex lives
  const env = scratchEnv(layout);
  delete env.CODEX_HOME;
  const runGuard = (hook, payload) => spawnSync(process.execPath, [path.join(layout.claude, 'hooks', 'cc', hook)],
    { input: JSON.stringify({ cwd: layout.home, ...payload }), encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS });
  const read = runGuard('pre-read.js', { tool_name: 'Read', tool_input: { file_path: path.join(customCodex, 'config.toml') } });
  assert.equal(read.status, 2, read.stderr);
  assert.match(read.stderr, /belongs to another agent client/);
  const shell = runGuard('pre-bash.js', { tool_name: 'Bash', tool_input: { command: `cat "${slashed(customCodex)}/config.toml"` } });
  assert.equal(shell.status, 2, shell.stderr);
  const edit = runGuard('pre-edit-write.js', { tool_name: 'Write', tool_input: { file_path: clientsFileOf(layout), content: '{}' } });
  assert.equal(edit.status, 2, `${edit.stderr} (clients.json is a guard file)`);
  fs.renameSync(clientsFileOf(layout), `${clientsFileOf(layout)}.moved`);
  const unknown = runGuard('pre-read.js', { tool_name: 'Read', tool_input: { file_path: path.join(customCodex, 'config.toml') } });
  assert.equal(unknown.status, 0, `${unknown.stderr} (without clients.json only the built-in roots apply)`);
});

// LIVE-07: machine.md said "Any other optional item is not installed" although just, direnv and others were on the PC.
test('the machine rules list optional tools that are on PATH but not chosen, and say the rest is not chosen', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'machine-present');
  fs.mkdirSync(layout.bin, { recursive: true });
  fs.writeFileSync(path.join(layout.bin, 'just.cmd'), '@echo off\r\n');
  fs.writeFileSync(path.join(layout.bin, 'hyperfine.cmd'), '@echo off\r\n');
  const inventory = {
    groups: [{ id: 'shell-automation' }],
    tools: [
      { id: 'just', tier: 'optional', kind: 'winget' },
      { id: 'hyperfine', tier: 'optional', kind: 'winget' },
      { id: 'tool-not-on-this-pc-zz', tier: 'optional', kind: 'winget' },
      { id: 'node-not-chosen-but-essential', tier: 'essential', kind: 'winget' },
    ],
  };
  const result = runCommon(layout, [
    `$Inventory = ConvertFrom-Json ${quotePwsh(JSON.stringify(inventory))} -AsHashtable`,
    '$PcProfile = [ordered]@{ os = "Windows"; cpu = "cpu"; cores = 1; threads = 1; ramGb = 8; drives = "C:"; homeDrive = "C:"; pwsh = "7"; antivirus = "none"; heavySlots = 1; freeRamFloorGb = 4 }',
    '"MACHINE-START"; Get-MachineRuleText -PcProfile $PcProfile -Inventory $Inventory -ChosenNames @("hyperfine")',
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /single items hyperfine\./);
  assert.match(result.output, /already on this PC \(use them, no question\): just\./);
  assert.doesNotMatch(result.output, /tool-not-on-this-pc-zz/);
  assert.match(result.output, /Any other optional item is not chosen and may be missing: ask me/);
  assert.doesNotMatch(result.output, /is not installed: ask me/);
});

// A tool of a chosen group (or one a chosen tool needs) is chosen, not "already on this PC but not chosen".
test('the machine rules do not list the members of a chosen group or the tools they need as not chosen', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'machine-group');
  fs.mkdirSync(layout.bin, { recursive: true });
  for (const name of ['just', 'direnv', 'hyperfine']) fs.writeFileSync(path.join(layout.bin, `${name}.cmd`), '@echo off\r\n');
  const inventory = {
    groups: [{ id: 'shell-automation' }],
    tools: [
      { id: 'just', tier: 'optional', kind: 'winget', groups: ['shell-automation'], needs: 'direnv' },
      { id: 'direnv', tier: 'optional', kind: 'winget' },
      { id: 'hyperfine', tier: 'optional', kind: 'winget' },
    ],
  };
  const result = runCommon(layout, [
    `$Inventory = ConvertFrom-Json ${quotePwsh(JSON.stringify(inventory))} -AsHashtable`,
    '$PcProfile = [ordered]@{ os = "Windows"; cpu = "cpu"; cores = 1; threads = 1; ramGb = 8; drives = "C:"; homeDrive = "C:"; pwsh = "7"; antivirus = "none"; heavySlots = 1; freeRamFloorGb = 4 }',
    '"MACHINE-START"; Get-MachineRuleText -PcProfile $PcProfile -Inventory $Inventory -ChosenNames @("shell-automation")',
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /groups shell-automation; single items none\. .*already on this PC \(use them, no question\): hyperfine\./);
});

// A home an earlier install left with the skill and the OpenCode command under their old names (before the rename to
// maintainable-code): the files are planted as that install recorded them, then the next run must retire them.
test('a reinstall retires the renamed maintainability skill and OpenCode command of every client and leaves only backups', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'renamed-skill');
  const install = () => runInstall(layout, ['-Clients', 'all', '-Set', 'Essentials']);
  const first = install();
  assert.equal(first.status, 0, first.output);

  const oldName = ['refactor', 'modular'].join('-');
  const newName = 'maintainable-code';
  const skillOf = name => path.join('skills', name, 'SKILL.md');
  const commandOf = name => path.join('commands', `${name}.md`);
  const planted = [
    { root: layout.claude, fileOf: skillOf },
    { root: layout.opencode, fileOf: skillOf },
    { root: layout.opencode, fileOf: commandOf },
    { root: layout.copilot, fileOf: skillOf },
    { root: layout.agentsSkills, fileOf: name => path.join(name, 'SKILL.md') },
  ];
  const oldText = 'the text an earlier install put here\n';
  const oldHash = crypto.createHash('sha256').update(oldText).digest('hex').toUpperCase();
  for (const { root, fileOf } of planted) {
    writeTree(root, { [fileOf(oldName)]: oldText });
    const recordPath = path.join(root, 'repo-files.json');
    writeJson(recordPath, { ...readJson(recordPath), [fileOf(oldName)]: oldHash });
  }

  const second = install();
  assert.equal(second.status, 0, second.output);
  for (const { root, fileOf } of planted) {
    const oldPath = path.join(root, fileOf(oldName));
    assert.ok(fs.existsSync(path.join(root, fileOf(newName))), `${fileOf(newName)} is installed in ${root}`);
    assert.ok(!fs.existsSync(oldPath), `${oldPath} is gone`);
    const backups = fs.readdirSync(path.dirname(oldPath)).filter(entry => entry.startsWith(`${path.basename(oldPath)}.bak-`));
    assert.equal(backups.length, 1, `${oldPath}: ${backups.join(', ')}`);
    if (fileOf(oldName).endsWith('SKILL.md')) assert.deepEqual(fs.readdirSync(path.dirname(oldPath)), backups, 'the old skill folder holds the backup only');
  }
});

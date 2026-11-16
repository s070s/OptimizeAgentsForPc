// install.ps1 as a whole against scratch homes: dry runs on an empty and a pre-filled home, the client choice, the
// selection file and the guard that keeps a test run out of the real user's folders.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, fileHashes, installedHashes, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, writeJson } from './helpers.mjs';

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
  assert.deepEqual(installedHashes(layout), { claude: {}, opencode: {}, copilot: {}, codex: {}, agentsSkills: {}, selection: {} }, 'a dry run writes nothing');
  assert.ok(!fs.existsSync(path.join(layout.temp, 'OptimizeAgentsForPc')), 'the staging folder is removed');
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
  assert.deepEqual(readJson(layout.selection), { chosen: ['superpowers'], optional: ['superpowers'], migrated: ['claude'] });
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

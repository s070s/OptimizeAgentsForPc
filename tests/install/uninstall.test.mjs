// uninstall.ps1 against scratch homes: install.ps1 first, then the uninstall of some parts. Removed paths go to a scratch
// trash folder (AGENTS_UNINSTALL_TRASH_DIR) instead of the Recycle Bin; AGENTS_TEST_INSTALLED_PACKAGES and
// AGENTS_TEST_RUNNING_PROCESSES stand in for winget, npm, mise and the running programs. The real home is never read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseToml } from '../../tools/toml-merge.mjs';
import { REPO_DIR, fileHashes, installedHashes, newHome, newScratchRoot, noPwsh, quotePwsh, readJson, removeScratchRoot, runInstall, runPwsh, scratchEnv, writeJson } from './helpers.mjs';

const UNINSTALL = path.join(REPO_DIR, 'uninstall.ps1');
const OWN_MANIFEST = 'repo-files.json';
const INSTRUCTION_START = '<!-- >>> tailor-agents';

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

function newLayout(name) {
  const layout = newHome(scratchRoot, name);
  return { ...layout, trash: path.join(scratchRoot, `${name}-trash`), clientsFile: path.join(path.dirname(layout.selection), 'clients.json') };
}

function install(layout, clients) {
  const result = runInstall(layout, ['-Clients', clients, '-Set', 'Essentials']);
  assert.equal(result.status, 0, result.output);
}

function uninstall(layout, args, extraEnv = {}) {
  return runPwsh(['-File', UNINSTALL, ...args], scratchEnv(layout, { AGENTS_UNINSTALL_TRASH_DIR: layout.trash, ...extraEnv }));
}

const readText = filePath => fs.readFileSync(filePath, 'utf8');
const trashCount = layout => (fs.existsSync(layout.trash) ? fs.readdirSync(layout.trash).length : 0);

test('uninstall of every set-up leaves only the PC\'s own settings, keys and text, and the shared state goes', { skip: noPwsh }, () => {
  const layout = newLayout('own');
  writeJson(path.join(layout.claude, 'settings.json'), { theme: 'dark', env: { MY_VARIABLE: '1' } });
  writeJson(path.join(layout.copilot, 'settings.json'), { theme: 'dark' });
  writeJson(path.join(layout.opencode, 'opencode.json'), { theme: 'system' });
  fs.mkdirSync(layout.codex, { recursive: true });
  fs.writeFileSync(path.join(layout.codex, 'config.toml'), 'model = "my-model"\n');
  fs.writeFileSync(path.join(layout.codex, 'AGENTS.md'), 'My own rule.\n');
  install(layout, 'all');
  const syncStatePath = path.join(path.dirname(layout.selection), 'sync-state.json');
  fs.writeFileSync(syncStatePath, '{}\n');

  const result = uninstall(layout, ['-Clients', 'all', '-Parts', 'setup,backups,temp']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /ok: every client's config reads and names no removed file/);
  assert.doesNotMatch(result.output, /kept \(changed on this PC\)/);

  assert.deepEqual(readJson(path.join(layout.claude, 'settings.json')).theme, 'dark');
  assert.deepEqual(readJson(path.join(layout.claude, 'settings.json')).env, { MY_VARIABLE: '1' });
  assert.ok(!('hooks' in readJson(path.join(layout.claude, 'settings.json'))), 'the repo hooks went');
  assert.deepEqual(readJson(path.join(layout.copilot, 'settings.json')), { theme: 'dark' });
  assert.ok(!fs.existsSync(path.join(layout.copilot, 'mcp-config.json')), 'only the repo\'s servers were in it');
  assert.deepEqual(readJson(path.join(layout.opencode, 'opencode.json')), { theme: 'system' });
  assert.deepEqual({ ...parseToml(readText(path.join(layout.codex, 'config.toml'))).data }, { model: 'my-model' });
  assert.equal(readText(path.join(layout.codex, 'AGENTS.md')), 'My own rule.\n');
  assert.ok(!fs.existsSync(path.join(layout.codex, 'hooks.json')), 'only the repo\'s hook group was in it');

  for (const folder of [layout.claude, layout.copilot, layout.opencode, layout.codex, layout.agentsSkills]) {
    assert.ok(!fs.existsSync(path.join(folder, OWN_MANIFEST)), `${folder} has no ${OWN_MANIFEST}`);
    assert.ok(!fs.existsSync(path.join(folder, 'hooks', 'cc')), `${folder} has no guard hooks`);
  }
  for (const client of ['claude', 'copilot', 'opencode', 'codex']) assert.ok(!fs.existsSync(path.join(layout.temp, client)), `temp folder of ${client}`);
  assert.ok(!fs.existsSync(layout.clientsFile) && !fs.existsSync(layout.selection), 'clients.json and selection.json went');
  assert.ok(trashCount(layout) > 0, 'what went is in the trash');
  assert.ok(!fs.existsSync(syncStatePath), 'sync-state.json went');
  assert.ok(!fs.existsSync(path.dirname(layout.selection)), 'the TailorAgents folder went');
});

test('uninstall of one client\'s set-up leaves the other client as it was and still listed', { skip: noPwsh }, () => {
  const layout = newLayout('one');
  install(layout, 'claude,codex');
  const claudeBefore = fileHashes(layout.claude);
  const skillsBefore = fileHashes(layout.agentsSkills);

  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup']);
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(path.join(layout.claude, OWN_MANIFEST)));
  assert.ok(fs.existsSync(path.join(layout.codex, OWN_MANIFEST)), 'codex keeps its set-up');
  assert.ok(fs.existsSync(path.join(layout.codex, 'hooks', 'cc', 'pre-bash.js')));
  assert.deepEqual(fileHashes(layout.agentsSkills), skillsBefore, 'the skills codex reads stay');
  assert.deepEqual(Object.keys(readJson(layout.clientsFile).clients), ['codex']);
  assert.ok(fs.existsSync(layout.selection), 'selection.json stays while a set-up does');
  assert.notDeepEqual(fileHashes(layout.claude), claudeBefore);
});

test('a changed file and a changed value stay, are listed, keep repo-files.json; -RemoveChanged then takes them', { skip: noPwsh }, () => {
  const layout = newLayout('changed');
  install(layout, 'claude');
  const changedFile = path.join(layout.claude, 'scripts', 'heavy.mjs');
  fs.appendFileSync(changedFile, '// my change\n');
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), model: 'my-own-model' });

  const first = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup']);
  assert.equal(first.status, 0, first.output);
  assert.match(first.output, /kept \(changed on this PC\): scripts\\heavy\.mjs/);
  assert.match(first.output, /kept \(changed on this PC\): .*model/);
  assert.match(first.output, /run uninstall\.ps1 again with -RemoveChanged/);
  assert.ok(fs.existsSync(changedFile));
  assert.equal(readJson(settingsPath).model, 'my-own-model');
  assert.ok(fs.existsSync(path.join(layout.claude, OWN_MANIFEST)), 'repo-files.json stays so the next run finds the kept file');
  assert.ok(!fs.existsSync(path.join(layout.claude, 'hooks', 'cc', 'pre-bash.js')), 'the unchanged files went');

  const second = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup', '-RemoveChanged']);
  assert.equal(second.status, 0, second.output);
  assert.ok(!fs.existsSync(changedFile));
  assert.ok(!fs.existsSync(path.join(layout.claude, OWN_MANIFEST)));
  assert.ok(!fs.existsSync(settingsPath) || !('model' in readJson(settingsPath)));
});

test('-RemoveChanged and the backups part copy hand-edited files, the config with changed values and *.bak-* files into one backup folder first, and print its path', { skip: noPwsh }, () => {
  const layout = newLayout('backup-copy');
  install(layout, 'claude');
  const changedFile = path.join(layout.claude, 'scripts', 'heavy.mjs');
  fs.appendFileSync(changedFile, '// my change\n');
  const changedText = readText(changedFile);
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), model: 'my-own-model' });
  const oldBackup = path.join(layout.claude, 'settings.json.bak-20260101-120000-000-1234');
  fs.writeFileSync(oldBackup, '{"old":true}\n');
  const backupParent = path.join(layout.home, 'TailorAgents-backup');

  const dry = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup,backups', '-RemoveChanged', '-DryRun']);
  assert.equal(dry.status, 0, dry.output);
  assert.match(dry.output, /^changed on this PC \(backed up before it goes\): scripts\\heavy\.mjs\r?$/m);
  assert.match(dry.output, /^would be backed up: claude\\scripts\\heavy\.mjs\r?$/m);
  assert.match(dry.output, /^would be backed up: claude\\settings\.json\r?$/m);
  assert.match(dry.output, /^would remove \(changed on this PC\): settings\.json: model\r?$/m);
  assert.equal(dry.output.split(/\r?\n/).filter(line => line === '--- settings.json').length, 1, 'a dry run cleans the config once');
  assert.doesNotMatch(dry.output, /kept \(changed on this PC\)/);
  assert.match(dry.output, /^would back up 3 file\(s\) before the uninstall changed or removed them, to: /m);
  assert.ok(!fs.existsSync(backupParent), 'a dry run copies nothing');

  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup,backups', '-RemoveChanged']);
  assert.equal(result.status, 0, result.output);
  const runs = fs.readdirSync(backupParent);
  assert.equal(runs.length, 1, 'one folder per run');
  const backupRoot = path.join(backupParent, runs[0]);
  const printed = result.output.split(/\r?\n/).find(line => line.startsWith('backed up 3 file(s) before the uninstall changed or removed them, to: '));
  assert.equal(printed, `backed up 3 file(s) before the uninstall changed or removed them, to: ${backupRoot}`);
  assert.equal(readText(path.join(backupRoot, 'claude', 'scripts', 'heavy.mjs')), changedText);
  assert.equal(readJson(path.join(backupRoot, 'claude', 'settings.json')).model, 'my-own-model');
  assert.equal(readText(path.join(backupRoot, 'claude', 'settings.json.bak-20260101-120000-000-1234')), '{"old":true}\n');
  assert.ok(!fs.existsSync(changedFile) && !fs.existsSync(oldBackup), 'the originals went');
  assert.ok(!fs.existsSync(settingsPath) || !('model' in readJson(settingsPath)), 'the changed value went');
});

test('a hand-edited file, a changed value and a *.bak-* file that cannot be backed up stay, each with an issue naming it', { skip: noPwsh }, () => {
  const layout = newLayout('backup-blocked');
  install(layout, 'claude');
  const changedFile = path.join(layout.claude, 'scripts', 'heavy.mjs');
  fs.appendFileSync(changedFile, '// my change\n');
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), model: 'my-own-model' });
  const oldBackup = path.join(layout.claude, 'settings.json.bak-20260101-120000-000-1234');
  fs.writeFileSync(oldBackup, '{"old":true}\n');
  // a file where the backup folder must go makes every copy fail
  fs.writeFileSync(path.join(layout.home, 'TailorAgents-backup'), 'not a folder\n');

  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup,backups', '-RemoveChanged']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /heavy\.mjs could not be backed up to .*, so it stayed/);
  assert.match(result.output, /settings\.json could not be backed up to .*, so it stayed/);
  assert.match(result.output, /settings\.json\.bak-20260101-120000-000-1234 could not be backed up to .*, so it stayed/);
  assert.ok(fs.existsSync(changedFile), 'the file stays');
  assert.equal(readJson(settingsPath).model, 'my-own-model', 'the changed value stays');
  assert.ok(fs.existsSync(oldBackup), 'the *.bak-* file stays');
  assert.ok(fs.existsSync(path.join(layout.claude, OWN_MANIFEST)), 'repo-files.json stays so a later run finds it');
});

test('Codex: text edited inside the AGENTS.md block stays and is listed; -RemoveChanged backs it up and a changed skill under codex\\skills before they go', { skip: noPwsh }, () => {
  const layout = newLayout('backup-codex');
  install(layout, 'codex');
  const instructionPath = path.join(layout.codex, 'AGENTS.md');
  const instruction = readText(instructionPath);
  const firstLineEnd = instruction.indexOf('\n', instruction.indexOf(INSTRUCTION_START)) + 1;
  fs.writeFileSync(instructionPath, `${instruction.slice(0, firstLineEnd)}My edit inside the block.\n${instruction.slice(firstLineEnd)}`);
  const skillName = fs.readdirSync(layout.agentsSkills).find(name => fs.existsSync(path.join(layout.agentsSkills, name, 'SKILL.md')));
  const skillPath = path.join(layout.agentsSkills, skillName, 'SKILL.md');
  fs.appendFileSync(skillPath, '\nMy skill note.\n');

  const first = uninstall(layout, ['-Clients', 'codex', '-Parts', 'setup']);
  assert.equal(first.status, 0, first.output);
  assert.match(first.output, /^kept \(changed on this PC\): AGENTS\.md: managed block\r?$/m);
  assert.match(readText(instructionPath), /My edit inside the block\./);

  const second = uninstall(layout, ['-Clients', 'codex', '-Parts', 'setup', '-RemoveChanged']);
  assert.equal(second.status, 0, second.output);
  const backupParent = path.join(layout.home, 'TailorAgents-backup');
  const backupRoot = path.join(backupParent, fs.readdirSync(backupParent)[0]);
  assert.match(readText(path.join(backupRoot, 'codex', 'AGENTS.md')), /My edit inside the block\./);
  assert.match(readText(path.join(backupRoot, 'codex', 'skills', skillName, 'SKILL.md')), /My skill note\./);
  assert.ok(!fs.existsSync(instructionPath) || !readText(instructionPath).includes(INSTRUCTION_START), 'the block went');
  assert.ok(!fs.existsSync(skillPath), 'the changed skill went');
});

test('Codex: an unchanged AGENTS.md block goes without a backup or a kept line', { skip: noPwsh }, () => {
  const layout = newLayout('codex-block-same');
  install(layout, 'codex');
  const result = uninstall(layout, ['-Clients', 'codex', '-Parts', 'setup']);
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /AGENTS\.md: managed block|backed up/);
  const instructionPath = path.join(layout.codex, 'AGENTS.md');
  assert.ok(!fs.existsSync(instructionPath) || !readText(instructionPath).includes(INSTRUCTION_START), 'the block went');
});

test('a Codex agent and a Copilot server the PC changed stay with the files they name; -RemoveChanged takes them', { skip: noPwsh }, () => {
  const layout = newLayout('changed-entries');
  install(layout, 'codex,copilot');
  const configPath = path.join(layout.codex, 'config.toml');
  fs.writeFileSync(configPath, readText(configPath).replace(/(\[agents\.reviewer\]\r?\ndescription = )"[^"\r\n]*"/, '$1"my reviewer"'));
  const mcpPath = path.join(layout.copilot, 'mcp-config.json');
  const mcp = readJson(mcpPath);
  mcp.mcpServers.playwright.args = [...mcp.mcpServers.playwright.args, '--my-flag'];
  writeJson(mcpPath, mcp);

  const first = uninstall(layout, ['-Clients', 'codex,copilot', '-Parts', 'setup']);
  assert.equal(first.status, 0, first.output);
  assert.match(first.output, /kept \(changed on this PC\): config\.toml: agents\.reviewer/);
  assert.match(first.output, /kept \(a kept config value names it\): .*agents\\reviewer\.toml/);
  assert.match(first.output, /kept \(changed on this PC\): mcp-config\.json: mcpServers\.playwright\.args/);
  assert.match(first.output, /ok: every client's config reads and names no removed file/);
  assert.equal(parseToml(readText(configPath)).data.agents.reviewer.description, 'my reviewer');
  assert.ok(!('searcher' in parseToml(readText(configPath)).data.agents), 'the unchanged agents went');
  assert.ok(fs.existsSync(path.join(layout.codex, 'agents', 'reviewer.toml')), 'the role file the kept agent names stays');
  assert.ok(!fs.existsSync(path.join(layout.codex, 'agents', 'searcher.toml')));
  assert.ok(readJson(mcpPath).mcpServers.playwright.args.includes('--my-flag'));

  const second = uninstall(layout, ['-Clients', 'codex,copilot', '-Parts', 'setup', '-RemoveChanged']);
  assert.equal(second.status, 0, second.output);
  assert.ok(!fs.existsSync(path.join(layout.codex, 'agents', 'reviewer.toml')));
  assert.ok(!fs.existsSync(path.join(layout.codex, OWN_MANIFEST)) && !fs.existsSync(path.join(layout.copilot, OWN_MANIFEST)));
  assert.ok(!fs.existsSync(mcpPath), 'only the repo\'s server was in it');
});

test('a config the uninstall cannot read keeps the set-up files it names, and the run exits 1', { skip: noPwsh }, () => {
  const layout = newLayout('unreadable');
  install(layout, 'claude');
  const settingsPath = path.join(layout.claude, 'settings.json');
  fs.writeFileSync(settingsPath, `// my note\n${readText(settingsPath)}`);
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /settings\.json on this PC is not plain JSON/);
  assert.match(result.output, /claude: its set-up files stayed, because its config could not be cleaned/);
  assert.ok(fs.existsSync(path.join(layout.claude, 'hooks', 'cc', 'pre-bash.js')));
  assert.ok(fs.existsSync(path.join(layout.claude, OWN_MANIFEST)));
  assert.deepEqual(Object.keys(readJson(layout.clientsFile).clients), ['claude'], 'still listed');
});

test('uninstall -DryRun lists what would go and writes nothing; a winget program is a dry-run line', { skip: noPwsh }, () => {
  const layout = newLayout('dry');
  install(layout, 'claude,opencode');
  fs.writeFileSync(path.join(layout.claude, 'settings.json.bak-20260101-120000-000-1234'), '{}\n');
  const before = installedHashes(layout);
  const tempBefore = fileHashes(layout.temp);

  const result = uninstall(layout, ['-Clients', 'all', '-Parts', 'setup,backups,temp,app', '-DryRun'], { AGENTS_TEST_INSTALLED_PACKAGES: 'Anthropic.Claude,Anomaly.OpenCode.Desktop' });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /would remove/);
  assert.match(result.output, /--- check\r?\nskipped in a dry run: nothing changed/);
  assert.match(result.output, /dry-run: winget uninstall -e --id Anthropic\.Claude /);
  assert.match(result.output, /dry-run: winget uninstall -e --id Anomaly\.OpenCode\.Desktop /);
  assert.deepEqual(installedHashes(layout), before);
  assert.deepEqual(fileHashes(layout.temp), tempBefore);
  assert.equal(trashCount(layout), 0);
});

test('a running client is left alone, named, and the run exits 1', { skip: noPwsh }, () => {
  const layout = newLayout('running');
  install(layout, 'claude');
  const before = fileHashes(layout.claude);
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup,temp'], { AGENTS_TEST_RUNNING_PROCESSES: 'claude' });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /claude: it is running \(claude\), so nothing of it was removed/);
  assert.deepEqual(fileHashes(layout.claude), before);
  assert.ok(fs.existsSync(path.join(layout.temp, 'claude')));
});

test('toolkit: a tool a set-up or another tool needs is refused with who needs it; the others go', { skip: noPwsh }, () => {
  const layout = newLayout('toolkit');
  install(layout, 'claude');
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'git,node,mise,hyperfine,pwsh', '-DryRun'],
    { AGENTS_TEST_INSTALLED_PACKAGES: 'Git.Git,Microsoft.PowerShell,jdx.mise,mise:node,sharkdp.hyperfine' });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /stays: git, needed by the set-up of claude/);
  assert.match(result.output, /stays: node, needed by the set-up of claude/);
  assert.match(result.output, /stays: mise, needed by node \(they need it\)/);
  assert.match(result.output, /stays: pwsh, needed by uninstall\.ps1 runs on it/);
  assert.match(result.output, /dry-run: winget uninstall -e --id sharkdp\.hyperfine /);
  assert.doesNotMatch(result.output, /dry-run: winget uninstall -e --id (Git\.Git|jdx\.mise|Microsoft\.PowerShell) /);
});

test('toolkit without a set-up: Node stays for an npm-installed CLI, Git for direnv; a running npm CLI is left alone', { skip: noPwsh }, () => {
  const layout = newLayout('npm-cli');
  const packages = { AGENTS_TEST_INSTALLED_PACKAGES: 'Git.Git,direnv.direnv,jdx.mise,mise:node,npm:@openai/codex' };
  const tools = uninstall(layout, ['-Clients', 'codex', '-Parts', 'toolkit', '-Tools', 'node,git', '-DryRun'], packages);
  assert.equal(tools.status, 0, tools.output);
  assert.match(tools.output, /stays: node, needed by Codex CLI \(installed with npm\)/);
  assert.match(tools.output, /stays: git, needed by direnv \(they need it\)/);

  const running = uninstall(layout, ['-Clients', 'codex', '-Parts', 'cli', '-DryRun'], { ...packages, AGENTS_TEST_RUNNING_PROCESSES: 'npm:@openai/codex' });
  assert.equal(running.status, 1, running.output);
  assert.match(running.output, /codex: it is running \(node \(@openai\/codex\)\)/);
  assert.doesNotMatch(running.output, /npm uninstall/);
});

test('toolkit: a removed tool\'s profile line goes (dry run), and a real removal in a test is refused per tool, not for the whole run', { skip: noPwsh }, () => {
  const layout = newLayout('toolkit-real');
  install(layout, 'claude');
  const bashrc = path.join(layout.home, '.bashrc');
  fs.writeFileSync(bashrc, 'export A=1\neval "$(direnv hook bash)"\n');
  const packages = { AGENTS_TEST_INSTALLED_PACKAGES: 'direnv.direnv,sharkdp.hyperfine' };
  const dry = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'direnv', '-DryRun'], packages);
  assert.equal(dry.status, 0, dry.output);
  assert.match(dry.output, /\.bashrc \(the direnv hook bash line\)/);
  assert.equal(readText(bashrc), 'export A=1\neval "$(direnv hook bash)"\n', 'a dry run writes nothing');

  const real = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'hyperfine,direnv'], packages);
  assert.equal(real.status, 1, real.output);
  assert.match(real.output, /issue: toolkit: hyperfine stayed: AGENTS_INSTALL_TEST=1/);
  assert.match(real.output, /issue: toolkit: direnv stayed: AGENTS_INSTALL_TEST=1/);
  assert.match(real.output, /--- check/, 'the run goes on to the check');
  assert.equal(readText(bashrc), 'export A=1\neval "$(direnv hook bash)"\n', 'a tool that stayed keeps its profile line');
});

// Runs statements after dot-sourcing installer/common.ps1 and installer/remove.ps1, as uninstall.ps1 does.
function runRemoveFunctions(layout, statements) {
  const script = [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 3.0',
    `$RepoDir = ${quotePwsh(REPO_DIR)}`, '$DryRun = $false', "$Timestamp = 'test'",
    '$Issues = [System.Collections.Generic.List[string]]::new()',
    `. (Join-Path $RepoDir 'installer\\common.ps1')`, `. (Join-Path $RepoDir 'installer\\remove.ps1')`, ...statements,
  ].join('\n');
  return runPwsh(['-Command', script], scratchEnv(layout, { AGENTS_UNINSTALL_TRASH_DIR: layout.trash }));
}

test('toolkit: the PATH repair profile line goes with the last hook line, not before, and uses setup.ps1\'s marker', { skip: noPwsh }, () => {
  const setupText = readText(path.join(REPO_DIR, 'core', 'skills', 'fresh-pc-setup', 'scripts', 'setup.ps1'));
  const marker = setupText.match(/^\$PathRepairMarker = '([^']+)'/m)[1];
  assert.ok(readText(UNINSTALL).includes(`$PathRepairMarker = '${marker}'`), 'uninstall.ps1 and setup.ps1 name the same marker');
  const layout = newLayout('path-repair-line');
  const profilePath = path.join(layout.home, 'profile.ps1');
  const repairLine = `$env:Path = 'x' # ${marker}`;
  const miseLine = 'if (Get-Command mise -ErrorAction SilentlyContinue) { mise activate pwsh | Out-String | Invoke-Expression }';
  const direnvLine = 'if (Get-Command direnv -ErrorAction SilentlyContinue) { direnv hook pwsh | Out-String | Invoke-Expression }';
  fs.writeFileSync(profilePath, `Set-Alias ll ls\n${repairLine}\n${miseLine}\n${direnvLine}\n`);
  const hookMarkers = "@('mise activate pwsh', 'direnv hook pwsh')";
  const clear = removedMarker => `Clear-PathRepairLine ${quotePwsh(profilePath)} ${quotePwsh(marker)} ${hookMarkers} '${removedMarker}'`;

  const direnvStays = runRemoveFunctions(layout, [clear('mise activate pwsh')]);
  assert.equal(direnvStays.status, 0, direnvStays.output);
  assert.equal(readText(profilePath), `Set-Alias ll ls\n${repairLine}\n${miseLine}\n${direnvLine}\n`, 'direnv still needs the repair line');

  fs.writeFileSync(profilePath, `Set-Alias ll ls\n${repairLine}\n${direnvLine}\n`);
  const lastHook = runRemoveFunctions(layout, [clear('direnv hook pwsh')]);
  assert.equal(lastHook.status, 0, lastHook.output);
  assert.equal(readText(profilePath), `Set-Alias ll ls\n${direnvLine}\n`, 'the repair line goes before its last hook line does');
});

test('backups and the temp folder go on their own; the set-up stays', { skip: noPwsh }, () => {
  const layout = newLayout('backups');
  install(layout, 'claude');
  const backup = path.join(layout.claude, 'settings.json.bak-20260101-120000-000-1234');
  fs.writeFileSync(backup, '{}\n');
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'backups,temp']);
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(backup));
  assert.ok(!fs.existsSync(path.join(layout.temp, 'claude')));
  assert.ok(fs.existsSync(path.join(layout.claude, OWN_MANIFEST)), 'the set-up stays');
  assert.ok(fs.existsSync(layout.clientsFile), 'clients.json stays');
});

test('the Claude Code CLI of the native installer goes with its own files; ~/.claude stays', { skip: noPwsh }, () => {
  const layout = newLayout('native');
  install(layout, 'claude');
  const program = path.join(layout.home, '.local', 'bin', 'claude.exe');
  const versions = path.join(layout.home, '.local', 'share', 'claude', 'versions', '1.0.0');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.mkdirSync(path.dirname(versions), { recursive: true });
  fs.writeFileSync(program, 'stand-in');
  fs.writeFileSync(versions, 'stand-in');
  const before = fileHashes(layout.claude);

  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'cli']);
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(program));
  assert.ok(!fs.existsSync(path.join(layout.home, '.local', 'share', 'claude')));
  assert.deepEqual(fileHashes(layout.claude), before, 'settings, sessions and the set-up stay');
});

test('uninstall needs -Parts in a non-interactive run and refuses an unknown part', { skip: noPwsh }, () => {
  const layout = newLayout('args');
  const missing = uninstall(layout, ['-Clients', 'claude']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.output, /-Parts is required in a non-interactive run/);
  const unknown = uninstall(layout, ['-Clients', 'claude', '-Parts', 'everything']);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.output, /unknown part\(s\): everything/);
});

test('-KeepApps: a dry run removes the set-up parts, keeps every program and tool, and uninstalls none', { skip: noPwsh }, () => {
  const layout = newLayout('keep-apps');
  install(layout, 'claude');
  const packages = { AGENTS_TEST_INSTALLED_PACKAGES: 'Anthropic.Claude,Anthropic.ClaudeCode,sharkdp.hyperfine' };
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'all', '-KeepApps', '-DryRun'], packages);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /would remove/);
  assert.match(result.output, /^keeps: every client program, toolkit tool and Claude Code plugin \(-KeepApps\)\r?$/m);
  assert.match(result.output, /^keeps: claude-desktop \(Claude desktop app\)\r?$/m);
  assert.match(result.output, /^keeps: claude-cli \(Claude Code CLI\)\r?$/m);
  assert.doesNotMatch(result.output, /winget uninstall|npm uninstall|mise unuse|plugin uninstall|Uninstall-Module/);

  const both = uninstall(layout, ['-Clients', 'claude', '-Parts', 'all', '-KeepApps', '-Tools', 'hyperfine', '-DryRun'], packages);
  assert.notEqual(both.status, 0);
  assert.match(both.output, /-KeepApps keeps every client program and toolkit item: leave out -Tools and -Keep/);
});

test('-Keep: only the programs and tools not kept are uninstalled, a needed tool is still refused, an unknown name is refused', { skip: noPwsh }, () => {
  const layout = newLayout('keep-items');
  install(layout, 'claude');
  const packages = { AGENTS_TEST_INSTALLED_PACKAGES: 'Anthropic.Claude,Anthropic.ClaudeCode,Git.Git,jdx.mise,mise:node,sharkdp.hyperfine,sharkdp.fd' };
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'app,toolkit', '-Keep', 'claude-desktop,hyperfine', '-DryRun'], packages);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^keeps: claude-desktop \(Claude desktop app\)\r?$/m);
  assert.match(result.output, /^keeps: hyperfine\r?$/m);
  assert.match(result.output, /dry-run: winget uninstall -e --id Anthropic\.ClaudeCode /);
  assert.match(result.output, /dry-run: winget uninstall -e --id sharkdp\.fd /);
  assert.doesNotMatch(result.output, /--id (Anthropic\.Claude|sharkdp\.hyperfine) /);
  assert.match(result.output, /stays: git, needed by the set-up of claude/);
  assert.match(result.output, /stays: node, needed by the set-up of claude/);

  const unknown = uninstall(layout, ['-Clients', 'claude', '-Parts', 'app,toolkit', '-Keep', 'no-such-tool', '-DryRun'], packages);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.output, /not a client program or toolkit item on this PC: no-such-tool/);
});

test('a runtime installed at another major than the pinned package (an LTS line resolved at install time) is found and uninstalled by its own id', { skip: noPwsh }, () => {
  const layout = newLayout('runtime-line');
  install(layout, 'claude');
  const packages = { AGENTS_TEST_INSTALLED_PACKAGES: 'Git.Git,jdx.mise,mise:node,Microsoft.DotNet.SDK.11,Microsoft.DotNet.SDK.12,EclipseAdoptium.Temurin.25.JDK,Microsoft.OpenJDK.17x' };
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'dotnet-sdk,jdk', '-DryRun'], packages);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /dry-run: winget uninstall -e --id Microsoft\.DotNet\.SDK\.12 /, 'the newest installed major of the line');
  assert.match(result.output, /dry-run: winget uninstall -e --id EclipseAdoptium\.Temurin\.25\.JDK /, 'the pinned id when it is installed');
  const missing = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'openjdk21', '-DryRun'], packages);
  assert.notEqual(missing.status, 0, 'an id outside the line pattern is not the item');
  assert.match(missing.output, /openjdk21/);
});

test('-KeepMcpServers: the repo\'s MCP servers stay in the OpenCode, Copilot and Codex configs while the rest of the set-up goes', { skip: noPwsh }, () => {
  const layout = newLayout('keep-mcp');
  install(layout, 'opencode,copilot,codex');
  const opencodePath = path.join(layout.opencode, 'opencode.json');
  const copilotPath = path.join(layout.copilot, 'mcp-config.json');
  const codexPath = path.join(layout.codex, 'config.toml');
  const opencodeServers = readJson(opencodePath).mcp.servers;
  const copilotServers = readJson(copilotPath).mcpServers;
  const codexServers = parseToml(readText(codexPath)).data.mcp_servers;
  assert.ok(Object.keys(opencodeServers).length > 0 && Object.keys(copilotServers).length > 0 && Object.keys(codexServers).length > 0, 'the install wrote servers');

  const result = uninstall(layout, ['-Clients', 'opencode,copilot,codex', '-Parts', 'setup', '-KeepMcpServers']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^keeps: the repo's MCP servers in the client configs \(-KeepMcpServers\)\r?$/m);
  const opencode = readJson(opencodePath);
  assert.deepEqual(opencode.mcp.servers, opencodeServers);
  assert.ok(!('agents' in opencode) && !('permissions' in opencode), 'the rest of the repo\'s opencode.json went');
  assert.deepEqual(readJson(copilotPath).mcpServers, copilotServers);
  const codexText = readText(codexPath);
  assert.ok(!codexText.includes(INSTRUCTION_START.replace('<!-- ', '# ')), 'the managed block went');
  const codex = parseToml(codexText).data;
  assert.deepEqual(Object.keys(codex.mcp_servers), Object.keys(codexServers));
  assert.ok(!('agents' in codex), 'the repo\'s agent tables went');
  assert.ok(!fs.existsSync(path.join(layout.opencode, OWN_MANIFEST)), 'the set-up files went');
});

test('install puts the desktop app and the CLI of each client; -SkipCli leaves out the CLIs', { skip: noPwsh }, () => {
  const layout = newLayout('apps');
  const run = extra => runInstall(layout, ['-Clients', 'claude,codex,copilot', '-Set', 'Essentials', '-SkipToolkit', '-SkipPlugins', '-DryRun', ...extra], { keepSteps: true });
  // the CLI steps find the stand-in claude, and codex or copilot when this PC has them, so only their headers are sure
  const both = run([]);
  assert.equal(both.status, 0, both.output);
  for (const id of ['Anthropic.Claude', 'OpenAI.ChatGPT', 'GitHub.CopilotApp']) {
    assert.match(both.output, new RegExp(`dry-run: winget install -e --id ${id.replace('.', '\\.')}\\r?$`, 'm'), id);
  }
  assert.match(both.output, /present: Claude Code CLI|dry-run: winget install -e --id Anthropic\.ClaudeCode/);
  for (const header of ['--- OpenAI Codex CLI', '--- GitHub Copilot CLI']) assert.ok(both.output.includes(header), header);
  const desktopOnly = run(['-SkipCli']);
  assert.equal(desktopOnly.status, 0, desktopOnly.output);
  assert.match(desktopOnly.output, /dry-run: winget install -e --id Anthropic\.Claude\r?$/m);
  assert.doesNotMatch(desktopOnly.output, /Claude Code CLI|Anthropic\.ClaudeCode/);
  for (const header of ['--- OpenAI Codex CLI', '--- GitHub Copilot CLI']) assert.ok(!desktopOnly.output.includes(header), header);
});

test('toolkit: a release-zip tool (Ghidra) is found by its folder; the folder goes to the trash and the real user variable is left alone in a test', { skip: noPwsh }, () => {
  const layout = newLayout('toolkit-release-zip');
  // the repo's inventory is a template (client slots), so the folder is read from its ghidra line
  const inventoryText = readText(path.join(REPO_DIR, 'core', 'skills', 'fresh-pc-setup', 'inventory.json'));
  const ghidraFolder = inventoryText.match(/"id": "ghidra"[^\r\n]*?"folder": "([^"]+)"/)[1];
  const folder = path.join(layout.localAppData, 'Programs', 'ghidra', ghidraFolder);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'ghidraRun.bat'), 'x');
  const dry = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'ghidra', '-DryRun']);
  assert.equal(dry.status, 0, dry.output);
  assert.match(dry.output, /toolkit: ghidra \(release-zip\)/);
  assert.ok(fs.existsSync(folder), 'a dry run removes nothing');
  const real = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'ghidra']);
  assert.equal(real.status, 0, real.output);
  assert.ok(!fs.existsSync(folder), real.output);
  assert.equal(trashCount(layout), 1);
  assert.match(real.output, /test: the user variable GHIDRA_INSTALL_DIR is left alone/);
});

test('toolkit: a runtime the PC\'s own tools need is refused with the tool named (mise npm: tools, npm globals); the guard tools stay while a set-up does', { skip: noPwsh }, () => {
  const layout = newLayout('toolkit-own-needs');
  const own = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'node', '-DryRun'],
    { AGENTS_TEST_INSTALLED_PACKAGES: 'jdx.mise,mise:node,mise:npm:own-tool' });
  assert.equal(own.status, 0, own.output);
  assert.match(own.output, /stays: node, needed by npm:own-tool \(they need it\)/);
  assert.doesNotMatch(own.output, /toolkit: node/);
  const global = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'node', '-DryRun'],
    { AGENTS_TEST_INSTALLED_PACKAGES: 'jdx.mise,mise:node,npm:left-pad,npm:npm,npm:corepack' });
  assert.match(global.output, /stays: node, needed by left-pad \(npm global\) \(they need it\)/);
  const plain = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'node', '-DryRun'],
    { AGENTS_TEST_INSTALLED_PACKAGES: 'jdx.mise,mise:node,npm:npm,npm:corepack' });
  assert.match(plain.output, /toolkit: node \(mise\)/, 'npm and corepack come with Node');

  install(layout, 'claude');
  const guard = uninstall(layout, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'ripgrep,fd,tokei', '-DryRun'],
    { AGENTS_TEST_INSTALLED_PACKAGES: 'BurntSushi.ripgrep.MSVC,sharkdp.fd,XAMPPRocky.Tokei' });
  assert.match(guard.output, /stays: ripgrep, needed by the set-up of claude \(the guard hooks send grep, find and wc to rg\); remove that set-up first: uninstall\.ps1 -Clients claude -Parts setup/);
  // pre-bash.js gives an install hint and a fallback when fd, eza or tokei are missing, so they may go
  assert.doesNotMatch(guard.output, /stays: (fd|tokei)/);
  assert.match(guard.output, /dry-run: winget uninstall -e --id sharkdp\.fd /);
  assert.match(guard.output, /dry-run: winget uninstall -e --id XAMPPRocky\.Tokei /);
  const free = newLayout('toolkit-no-setup');
  const gone = uninstall(free, ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'ripgrep', '-DryRun'], { AGENTS_TEST_INSTALLED_PACKAGES: 'BurntSushi.ripgrep.MSVC' });
  assert.match(gone.output, /dry-run: winget uninstall -e --id BurntSushi\.ripgrep\.MSVC /);
});

test('toolkit: a running Claude Code leaves its plugins alone from a terminal; from an agent session (CLAUDECODE=1) they go and a step says to restart', { skip: noPwsh }, () => {
  const layout = newLayout('plugin-running');
  const env = { AGENTS_TEST_INSTALLED_PACKAGES: 'plugin:feature-dev@claude-plugins-official', AGENTS_TEST_RUNNING_PROCESSES: 'claude' };
  const args = ['-Clients', 'claude', '-Parts', 'toolkit', '-Tools', 'feature-dev', '-DryRun'];
  const terminal = uninstall(layout, args, { ...env, CLAUDECODE: '' });
  assert.equal(terminal.status, 1, terminal.output);
  assert.match(terminal.output, /issue: claude: it is running \(claude\), so its plugins stayed/);
  assert.doesNotMatch(terminal.output, /dry-run: claude plugin uninstall/);
  const agent = uninstall(layout, args, { ...env, CLAUDECODE: '1' });
  assert.equal(agent.status, 0, agent.output);
  assert.match(agent.output, /dry-run: claude plugin uninstall feature-dev@claude-plugins-official/);
  assert.doesNotMatch(agent.output, /its plugins were removed while it runs/, 'a dry run removed nothing');
  const idle = uninstall(layout, args, { AGENTS_TEST_INSTALLED_PACKAGES: env.AGENTS_TEST_INSTALLED_PACKAGES, CLAUDECODE: '' });
  assert.equal(idle.status, 0, idle.output);
  assert.match(idle.output, /dry-run: claude plugin uninstall/);
});

test('a changed file that the config still names is counted once in the kept count', { skip: noPwsh }, () => {
  const layout = newLayout('changed-named');
  install(layout, 'claude');
  const changedFile = path.join(layout.claude, 'scripts', 'heavy.mjs');
  fs.appendFileSync(changedFile, '// my change\n');
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), model: 'my-own-model', env: { ...readJson(settingsPath).env, MY_HEAVY: changedFile } });
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /claude: 2 file\(s\) and config value\(s\) changed on this PC stayed/);
  assert.doesNotMatch(result.output, /kept \(a kept config value names it\): .*heavy\.mjs/, 'listed once, as changed');
});

test('a file only the PC\'s own config names stays, and -RemoveChanged says it cannot take it', { skip: noPwsh }, () => {
  const layout = newLayout('own-named');
  install(layout, 'claude');
  const namedFile = path.join(layout.claude, 'scripts', 'heavy.mjs');
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), env: { ...readJson(settingsPath).env, MY_HEAVY: namedFile } });
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup', '-RemoveChanged']);
  assert.equal(result.status, 0, result.output);
  assert.ok(fs.existsSync(namedFile));
  assert.match(result.output, /- claude: 1 file\(s\) stayed because your own config names them \(-RemoveChanged cannot take them\)/);
});

test('a file only the PC\'s own config names is a step on the first run too, without -RemoveChanged', { skip: noPwsh }, () => {
  const layout = newLayout('own-named-first');
  install(layout, 'claude');
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), env: { ...readJson(settingsPath).env, MY_HEAVY: path.join(layout.claude, 'scripts', 'heavy.mjs') } });
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /- claude: 1 file\(s\) stayed because your own config names them \(-RemoveChanged cannot take them\)/);
  assert.doesNotMatch(result.output, /run uninstall\.ps1 again with -RemoveChanged/);
});

test('without Node on PATH the set-up issue names uninstall.ps1, not install.ps1', { skip: noPwsh }, () => {
  const layout = newLayout('no-node');
  install(layout, 'claude');
  const nodeFree = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(folder => folder && !fs.existsSync(path.join(folder, 'node.exe')) && !fs.existsSync(path.join(folder, 'node.cmd')));
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'setup'], { PATH: [layout.bin, ...nodeFree].join(path.delimiter) });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: claude: node is not on PATH, so the tree could not be rendered; install Node, then run uninstall\.ps1 again/);
  assert.doesNotMatch(result.output, /\binstall\.ps1 again/);
  assert.match(result.output, /once the cause above is fixed, run uninstall\.ps1 -Clients claude -Parts setup again/);
});

test('a client program that does not start after the uninstall is an issue and exit 1; one that starts is ok', { skip: noPwsh }, () => {
  const layout = newLayout('start-check');
  install(layout, 'codex');
  const stub = path.join(layout.bin, 'codex.cmd');
  const backup = path.join(layout.codex, 'config.toml.bak-20260101-120000-000-1234');
  fs.writeFileSync(backup, 'x');
  fs.writeFileSync(stub, '@echo off\r\nexit /b 1\r\n');
  const failing = uninstall(layout, ['-Clients', 'codex', '-Parts', 'backups']);
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /issue: codex: `codex --version` failed after the uninstall/);
  fs.writeFileSync(backup, 'x');
  fs.writeFileSync(stub, '@echo off\r\necho codex 1.0\r\nexit /b 0\r\n');
  const working = uninstall(layout, ['-Clients', 'codex', '-Parts', 'backups']);
  assert.equal(working.status, 0, working.output);
  assert.match(working.output, /ok: every client's config reads and names no removed file, and the programs that stay start/);
});

test('a config that names a removed file is an issue, for a loose file and for a file below a removed folder', { skip: noPwsh }, () => {
  const layout = newLayout('names-removed');
  install(layout, 'claude');
  const backup = path.join(layout.claude, 'settings.json.bak-20260101-120000-000-1234');
  fs.writeFileSync(backup, '{}\n');
  const tempFile = path.join(layout.temp, 'claude', 'logs', 'run.log');
  fs.mkdirSync(path.dirname(tempFile), { recursive: true });
  fs.writeFileSync(tempFile, 'x');
  const settingsPath = path.join(layout.claude, 'settings.json');
  writeJson(settingsPath, { ...readJson(settingsPath), env: { ...readJson(settingsPath).env, MY_BACKUP: backup } });
  const loose = uninstall(layout, ['-Clients', 'claude', '-Parts', 'backups']);
  assert.equal(loose.status, 1, loose.output);
  assert.match(loose.output, /issue: claude: settings\.json still names .*settings\.json\.bak-20260101-120000-000-1234, which this run removed/);
  writeJson(settingsPath, { ...readJson(settingsPath), env: { MY_LOG: tempFile } });
  const inFolder = uninstall(layout, ['-Clients', 'claude', '-Parts', 'temp']);
  assert.equal(inFolder.status, 1, inFolder.output);
  assert.match(inFolder.output, /issue: claude: settings\.json still names .*logs.run\.log, which this run removed/);
});

test('a folder larger than the Recycle Bin is not handed to the shell: an issue names the sizes, the folder stays', { skip: noPwsh }, () => {
  const layout = newLayout('too-big');
  const tempFile = path.join(layout.temp, 'claude', 'big.bin');
  fs.mkdirSync(path.dirname(tempFile), { recursive: true });
  fs.writeFileSync(tempFile, Buffer.alloc(2 * 1024 * 1024));
  const refused = uninstall(layout, ['-Clients', 'claude', '-Parts', 'temp'], { AGENTS_TEST_RECYCLE_CAPACITY_MB: '1' });
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.output, /issue: temp folder: .* is larger than the Recycle Bin \(2 MB > 1 MB\)/);
  assert.ok(fs.existsSync(tempFile), 'nothing was deleted for good');
  assert.match(refused.output, /raise the Recycle Bin size of that drive, or delete it by hand/);
  assert.doesNotMatch(refused.output, /empty the Recycle Bin/);
  const off = uninstall(layout, ['-Clients', 'claude', '-Parts', 'temp'], { AGENTS_TEST_RECYCLE_CAPACITY_MB: '0' });
  assert.equal(off.status, 1, off.output);
  assert.match(off.output, /issue: temp folder: .* cannot go to the Recycle Bin \(it is turned off for that drive/);
  assert.ok(fs.existsSync(tempFile), 'a drive without a bin: nothing was deleted for good');
  const fits = uninstall(layout, ['-Clients', 'claude', '-Parts', 'temp'], { AGENTS_TEST_RECYCLE_CAPACITY_MB: '100' });
  assert.equal(fits.status, 0, fits.output);
  assert.ok(!fs.existsSync(tempFile));
});

test('a temp folder with 20,000 files is checked in seconds (the config check is not quadratic in the file count)', { skip: noPwsh }, () => {
  const layout = newLayout('many-files');
  const folder = path.join(layout.temp, 'claude', 'cache');
  fs.mkdirSync(folder, { recursive: true });
  for (let index = 0; index < 20000; index++) fs.writeFileSync(path.join(folder, `file-${index}.tmp`), '');
  const started = Date.now();
  const result = uninstall(layout, ['-Clients', 'claude', '-Parts', 'temp']);
  const seconds = (Date.now() - started) / 1000;
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(path.join(layout.temp, 'claude')));
  assert.ok(seconds < 30, `took ${seconds} s`);
});

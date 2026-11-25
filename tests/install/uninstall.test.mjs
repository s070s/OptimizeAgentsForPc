// uninstall.ps1 against scratch homes: install.ps1 first, then the uninstall of some parts. Removed paths go to a scratch
// trash folder (AGENTS_UNINSTALL_TRASH_DIR) instead of the Recycle Bin; AGENTS_TEST_INSTALLED_PACKAGES and
// AGENTS_TEST_RUNNING_PROCESSES stand in for winget, npm, mise and the running programs. The real home is never read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseToml } from '../../tools/toml-merge.mjs';
import { REPO_DIR, fileHashes, installedHashes, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, runPwsh, scratchEnv, writeJson } from './helpers.mjs';

const UNINSTALL = path.join(REPO_DIR, 'uninstall.ps1');
const OWN_MANIFEST = 'repo-files.json';
const INSTRUCTION_START = '<!-- >>> optimize-agents';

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
  assert.ok(!fs.existsSync(path.dirname(layout.selection)), 'the OptimizeAgentsForPc folder went');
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

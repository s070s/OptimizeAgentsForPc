// The toolkit skill (skills/fresh-pc-setup) of each client, rendered into a scratch folder: setup.ps1 -DryRun, the
// shared profile and PATH helpers, the menu count, and install.ps1's own PowerShell render of the skill, which must
// match tools/render.mjs byte for byte (ported from the toolkit tests of both legacy bootstrap test sets).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PWSH_ARGS, REPO_DIR, SCRIPT_TIMEOUT_MS, fileHashes, newHome, newScratchRoot, noPwsh, quotePwsh, readJson, removeScratchRoot, runPwsh, scratchEnv, wingetPackages, writeFakeProgram, writeFakeWinget } from './helpers.mjs';

const CLIENTS = ['claude', 'opencode', 'copilot', 'codex'];
const TOOLKIT = path.join('skills', 'fresh-pc-setup');

let scratchRoot;
const renders = {};

before(() => {
  scratchRoot = newScratchRoot();
  for (const client of CLIENTS) {
    const outputDir = path.join(scratchRoot, `render-${client}`);
    const result = spawnSync(process.execPath, [path.join(REPO_DIR, 'tools', 'render.mjs'), client, outputDir], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    renders[client] = path.join(outputDir, TOOLKIT);
  }
});
after(() => removeScratchRoot(scratchRoot));

function listedTools(output) {
  const line = output.split(/\r?\n/).find(text => text.startsWith('tools: '));
  return line ? line.slice('tools: '.length).split(', ') : [];
}

// Each client's config dir in the scratch home, where setup.ps1 reads pc-profile.json.
function configDirOf(layout, client) {
  const configDirs = { claude: layout.claude, opencode: layout.opencode, copilot: layout.copilot, codex: layout.codex };
  return configDirs[client];
}

for (const client of CLIENTS) {
  test(`toolkit ${client}: setup.ps1 -DryRun lists the essentials plus the chosen tools, and installs without upgrading`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `setup-${client}`);
    const configDir = configDirOf(layout, client);
    fs.mkdirSync(configDir, { recursive: true });
    const setup = path.join(renders[client], 'scripts', 'setup.ps1');
    const runSetup = (extraArgs = []) => runPwsh(['-File', setup, '-DryRun', ...extraArgs], scratchEnv(layout));
    const chosen = runSetup(['-Only', 'hyperfine']);
    assert.equal(chosen.status, 0, chosen.output);
    for (const tool of ['git', 'pwsh', 'node', 'psscriptanalyzer', 'hyperfine']) assert.ok(listedTools(chosen.output).includes(tool), chosen.output);
    assert.ok(!listedTools(chosen.output).includes('dotnet-sdk'), chosen.output);
    assert.match(chosen.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* sharkdp\.hyperfine/);
    assert.match(chosen.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* Git\.Git/);

    // without -Only: the optional tools this PC chose earlier (pc-profile.json), else the essentials only
    const essentialsOnly = runSetup();
    assert.equal(essentialsOnly.status, 0, essentialsOnly.output);
    assert.ok(!listedTools(essentialsOnly.output).includes('hyperfine'), essentialsOnly.output);
    fs.writeFileSync(path.join(configDir, 'pc-profile.json'), JSON.stringify({ selection: { chosen: ['hyperfine'], optional: ['hyperfine'] } }));
    const remembered = runSetup();
    assert.equal(remembered.status, 0, remembered.output);
    assert.ok(listedTools(remembered.output).includes('hyperfine'), remembered.output);
  });

  test(`toolkit ${client}: setup.ps1 profile lines start on a new line and use LF in a POSIX profile`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `profiles-${client}`);
    const profilePath = path.join(layout.home, '.bashrc');
    fs.writeFileSync(profilePath, 'export EXISTING=1');
    const shared = path.join(renders[client], 'scripts', 'shared.ps1');
    const command = `$ErrorActionPreference = 'Stop'; . ${quotePwsh(shared)}; `
      + `Add-FileLine -Path ${quotePwsh(profilePath)} -Line 'eval one' -NewLine "\`n"; `
      + `Add-FileLine -Path ${quotePwsh(profilePath)} -Line 'eval two' -NewLine "\`n"`;
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    assert.equal(fs.readFileSync(profilePath, 'utf8'), 'export EXISTING=1\neval one\neval two\n');
  });

  test(`toolkit ${client}: the menu counts a group's needed runtimes in its install count`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `menu-${client}`);
    const inventoryPath = path.join(renders[client], 'inventory.json');
    const command = `$ErrorActionPreference = 'Stop'; . ${quotePwsh(path.join(renders[client], 'scripts', 'inventory.ps1'))}; `
      + `$inventory = Get-Content -LiteralPath ${quotePwsh(inventoryPath)} -Raw | ConvertFrom-Json -AsHashtable -Depth 20; `
      + "foreach ($entry in (Get-MenuEntry $inventory)) { \"$($entry['name'])|$($entry['text'])\" }";
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    const securityLine = result.output.split(/\r?\n/).find(line => line.startsWith('security|'));
    const { members, total } = groupInstallCount(readJson(inventoryPath), 'security');
    assert.ok(total > members, 'the security group should need runtimes outside the group');
    assert.match(securityLine || '', new RegExp(`\\(${total} to install, ${total - members} of them needed by the group's tools\\)`), result.output);
  });

  test(`toolkit ${client}: the PATH refresh after installs keeps the session's own entries and adds the new registry ones`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `path-${client}`);
    const command = `$ErrorActionPreference = 'Stop'; . ${quotePwsh(path.join(renders[client], 'scripts', 'shared.ps1'))}; `
      + "Join-PathList -SessionPath 'C:\\session-only;C:\\both' -RegistryPath 'c:\\both\\;C:\\new-install;;'";
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    assert.equal(result.output.trim(), 'C:\\session-only;C:\\both;C:\\new-install');
  });

  // install.ps1 renders the toolkit in PowerShell (Node may not be installed yet); it must equal the Node render.
  test(`toolkit ${client}: install.ps1's PowerShell render of the toolkit equals tools/render.mjs byte for byte`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `expand-${client}`);
    const destination = path.join(layout.home, 'expanded');
    const command = `$ErrorActionPreference = 'Stop'; $RepoDir = ${quotePwsh(REPO_DIR)}; `
      + `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'common.ps1'))}; `
      + `Expand-ToolkitTree ${client} ${quotePwsh(destination)} | Out-Null`;
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(fileHashes(path.join(destination, TOOLKIT)), fileHashes(renders[client]));
  });

  // A config dir set by its variable, inside and outside the home folder: both renders name it the same way.
  test(`toolkit ${client}: with a config dir, install.ps1's render of the toolkit equals tools/render.mjs --config-dir`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `expand-config-${client}`);
    for (const configDir of [path.join(layout.home, 'agents', client), path.join(scratchRoot, `outside é ${client}`, client)]) {
      const label = path.basename(path.dirname(configDir));
      const nodeOutput = path.join(layout.home, `node-${label}`);
      const env = scratchEnv(layout);
      const nodeRender = spawnSync(process.execPath, [path.join(REPO_DIR, 'tools', 'render.mjs'), client, nodeOutput, '--config-dir', configDir], { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS });
      assert.equal(nodeRender.status, 0, `${nodeRender.stdout}${nodeRender.stderr}`);
      const destination = path.join(layout.home, `expanded-${label}`);
      const command = `$ErrorActionPreference = 'Stop'; $RepoDir = ${quotePwsh(REPO_DIR)}; `
        + `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'common.ps1'))}; `
        + `Expand-ToolkitTree ${client} ${quotePwsh(destination)} ${quotePwsh(configDir)} | Out-Null`;
      const result = runPwsh(['-Command', command], env);
      assert.equal(result.status, 0, result.output);
      assert.deepEqual(fileHashes(path.join(destination, TOOLKIT)), fileHashes(path.join(nodeOutput, TOOLKIT)));
    }
  });
}

// A pwsh script that loads setup.ps1's functions and settings (its top-level assignments up to the inventory read,
// without running the install flow) next to inventory.ps1 and shared.ps1, then runs the test's statements.
function setupHarness(client, scratchHome, statements) {
  const scripts = path.join(renders[client], 'scripts');
  return [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 3.0', '$DryRun = [switch]::new($false)',
    `. ${quotePwsh(path.join(scripts, 'inventory.ps1'))}`, `. ${quotePwsh(path.join(scripts, 'shared.ps1'))}`,
    `$tree = [Management.Automation.Language.Parser]::ParseFile(${quotePwsh(path.join(scripts, 'setup.ps1'))}, [ref]$null, [ref]$null)`,
    'foreach ($statement in $tree.EndBlock.Statements) {',
    "  if ($statement.Extent.Text.StartsWith('$inventory =')) { break }",
    '  if ($statement -is [Management.Automation.Language.FunctionDefinitionAst] -or $statement -is [Management.Automation.Language.AssignmentStatementAst]) {',
    '    if ($statement.Extent.Text -notmatch \'PSScriptRoot\') { . ([scriptblock]::Create($statement.Extent.Text)) }',
    '  }',
    '}',
    ...statements,
  ].join('\n');
}

function runSetupHarness(client, name, statements, extraEnv = {}) {
  const layout = newHome(scratchRoot, name);
  return { layout, ...runPwsh(['-Command', setupHarness(client, layout.home, statements)], scratchEnv(layout, extraEnv)) };
}

test('toolkit: setup.ps1 refuses to run inside the Claude desktop app container', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'setup-packaged');
  fs.mkdirSync(layout.claude, { recursive: true });
  const setup = path.join(renders.claude, 'scripts', 'setup.ps1');
  const result = runPwsh(['-File', setup, '-DryRun'], scratchEnv(layout, { AGENTS_INSTALL_TEST_PACKAGED: '1' }));
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output.replace(/\r?\n\s*\|\s*/g, ' '), /run setup\.ps1 from a normal terminal, not inside a packaged desktop app such as the Claude desktop app/i);
  assert.ok(!result.output.includes('DRY RUN'), result.output);
});

test('toolkit: Add-ProfileLine adds a line once and keeps the line ending asked for', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'profile-line');
  const profilePath = path.join(layout.home, '.bashrc');
  const result = runPwsh(['-Command', setupHarness('claude', layout.home, [
    `Add-ProfileLine ${quotePwsh(profilePath)} @('eval one', 'eval two') "\`n"`,
    `Add-ProfileLine ${quotePwsh(profilePath)} @('eval one', 'eval two', 'eval three') "\`n"`,
  ])], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(profilePath, 'utf8'), 'eval one\neval two\neval three\n');
});

test('toolkit: Install-WingetPackage maps winget exit codes to ok, restart note or failure', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'winget-codes', [
    'function winget { $global:LASTEXITCODE = $script:StubExit }',
    'foreach ($code in @(0, -1978335135, -1978335189, -1978334967, 1)) { $script:StubExit = $code; Install-WingetPackage "Pkg.$code" }',
    '"failures=$($Failures.Count)"', '$Failures',
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /failures=1\b/);
  assert.match(output, /Pkg\.1 -> winget exit code 1/);
  assert.match(output, /note: restart Windows to finish installing Pkg\.-1978334967/);
  assert.equal((output.match(/^ok: /gm) || []).length, 4, output);
});

test('toolkit: Get-NeededFirst puts the tools others need first and keeps the rest in order', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'needed-first', [
    "$tools = @(@{ id = 'cargo:a'; needs = 'binstall' }, @{ id = 'other' }, @{ id = 'binstall' }, @{ id = 'cargo:b'; needs = @('binstall') })",
    "(Get-NeededFirst $tools | ForEach-Object { $_['id'] }) -join ','",
  ]);
  assert.equal(status, 0, output);
  assert.equal(output.trim(), 'binstall,cargo:a,other,cargo:b');
});

test('toolkit: Initialize-GitHubCredential skips without gh or git and keeps an existing credential helper', { skip: noPwsh }, () => {
  const stubs = [
    'function Test-ToolPresent([string]$Name) { $Name -notin $script:Missing }',
    'function gh { $global:LASTEXITCODE = 0; $script:Calls += "gh $args" }',
    'function git { $global:LASTEXITCODE = 0; $script:Calls += "git $args"; if ($args -contains "--get-all") { $script:Helpers } }',
    '$script:Calls = @()',
  ];
  const run = (name, scenario) => runSetupHarness('claude', name, [...stubs, ...scenario, '$script:Calls -join "|"']);

  const noGh = run('cred-no-gh', ["$script:Missing = @('gh'); $script:Helpers = @(); Initialize-GitHubCredential"]);
  assert.equal(noGh.status, 0, noGh.output);
  assert.ok(!/gh auth/.test(noGh.output), noGh.output);
  const noGit = run('cred-no-git', ["$script:Missing = @('git'); $script:Helpers = @(); Initialize-GitHubCredential"]);
  assert.equal(noGit.status, 0, noGit.output);
  assert.ok(!/gh auth/.test(noGit.output), noGit.output);

  const managerSet = run('cred-existing', ["$script:Missing = @(); $script:Helpers = @('manager'); Initialize-GitHubCredential"]);
  assert.equal(managerSet.status, 0, managerSet.output);
  assert.ok(!/setup-git/.test(managerSet.output), managerSet.output);

  // Git for Windows sets `manager` in the system config: only the scope-less read sees it
  const systemOnly = runSetupHarness('claude', 'cred-system', [
    'function Test-ToolPresent([string]$Name) { $true }',
    'function gh { $global:LASTEXITCODE = 0; $script:Calls += "gh $args" }',
    'function git { $global:LASTEXITCODE = 0; $script:Calls += "git $args"; if ($args -contains "--get-all" -and $args -notcontains "--global") { "manager" } }',
    '$script:Calls = @()', 'Initialize-GitHubCredential', '$script:Calls -join "|"',
  ]);
  assert.equal(systemOnly.status, 0, systemOnly.output);
  assert.ok(!/setup-git/.test(systemOnly.output), systemOnly.output);

  const none = run('cred-none', ["$script:Missing = @(); $script:Helpers = @(); Initialize-GitHubCredential"]);
  assert.equal(none.status, 0, none.output);
  assert.match(none.output, /gh auth setup-git/);
});

test('toolkit: Initialize-GitSetting keeps a value the user already set', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'git-keep', [
    'function git { $global:LASTEXITCODE = 0; if ($args -contains "--get") { if ($args[-1] -eq "core.longpaths") { "false" } } else { $script:Calls += "$args" } }',
    '$script:Calls = @()',
    "Initialize-GitSetting ([ordered]@{ 'core.longpaths' = 'true'; 'merge.conflictStyle' = 'zdiff3' })",
    '$script:Calls -join "|"',
  ]);
  assert.equal(status, 0, output);
  assert.equal(output.trim().split('\n').pop(), 'config --global merge.conflictStyle zdiff3');
});

test('toolkit: Add-MiseShimPath writes the raw user Path with the shims first and never twice', { skip: noPwsh }, () => {
  const run = (name, raw) => runSetupHarness('claude', name, [
    `$script:Raw = ${quotePwsh(raw)}; $script:Written = @()`,
    'function Read-UserPathRaw { $script:Raw }',
    'function Write-UserPathRaw([string]$Value) { $script:Written += $Value }',
    '$savedPath = $env:Path; Add-MiseShimPath; $env:Path = $savedPath',
    '"written=" + ($script:Written -join "|")', '"failures=$($Failures.Count)"',
  ]);
  const writtenLine = result => result.output.split(/\r?\n/).find(line => line.startsWith('written='));
  const fresh = run('shim-fresh', '%USERPROFILE%\\bin;C:\\tools');
  assert.equal(fresh.status, 0, fresh.output);
  assert.equal(writtenLine(fresh), `written=${fresh.layout.localAppData}\\mise\\shims;%USERPROFILE%\\bin;C:\\tools`);
  assert.match(fresh.output, /failures=0/);
  const present = run('shim-present', 'C:\\tools;%LOCALAPPDATA%\\mise\\shims');
  assert.equal(present.status, 0, present.output);
  assert.equal(writtenLine(present), 'written=');
  const empty = run('shim-empty', '');
  assert.equal(writtenLine(empty), `written=${empty.layout.localAppData}\\mise\\shims`);
});

test('toolkit: a test run refuses the real user PATH write instead of changing the registry (PERM-13)', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'refuse-real-path', [
    'try { Write-UserPathRaw "C:\\never" } catch { "refused=" + $_.Exception.Message }',
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^refused=refused in a test run \(AGENTS_INSTALL_TEST=1\): Write-UserPathRaw would write the real user environment/m);
});

test('toolkit: the direnv profile line takes bash from the Git folder, not a fixed Program Files path', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'direnv-line', ["$PwshProfileLines['direnv']"]);
  assert.equal(status, 0, output);
  assert.ok(!/ProgramFiles/.test(output), output);
  assert.match(output, /Get-Command git/);
});

// Prints the profile lines setup.ps1 writes, one per line: repair, then mise and direnv for pwsh and for bash.
const PROFILE_LINE_STATEMENTS = [
  '$PwshPathRepairLine', "$PwshProfileLines['mise']", "$PwshProfileLines['direnv']", "$BashProfileLines['mise']", "$BashProfileLines['direnv']",
];

function profileLines() {
  const { status, output } = runSetupHarness('claude', 'profile-line-texts', PROFILE_LINE_STATEMENTS);
  assert.equal(status, 0, output);
  const [repair, mise, direnv, bashMise, bashDirenv] = output.trim().split(/\r?\n/).slice(-5);
  return { repair, mise, direnv, bashMise, bashDirenv };
}

test('toolkit: Add-ProfileLine replaces the lines earlier versions wrote in place, keeps CRLF and puts the PATH repair line before the hooks', { skip: noPwsh }, () => {
  const lines = profileLines();
  const layout = newHome(scratchRoot, 'profile-upgrade');
  const profilePath = path.join(layout.home, 'profile.ps1');
  const oldDirenv = '$env:HOME ??= $env:USERPROFILE; $env:DIRENV_BASH ??= "$env:ProgramFiles\\Git\\bin\\bash.exe"; direnv hook pwsh | Out-String | Invoke-Expression';
  fs.writeFileSync(profilePath, `Set-Alias ll ls\r\nmise activate pwsh | Out-String | Invoke-Expression\r\n${oldDirenv}\r\n`);
  const result = runPwsh(['-Command', setupHarness('claude', layout.home, [
    `Add-ProfileLine ${quotePwsh(profilePath)} @($PwshPathRepairLine, $PwshProfileLines['mise'], $PwshProfileLines['direnv']) "\`r\`n"`,
    `Add-ProfileLine ${quotePwsh(profilePath)} @($PwshPathRepairLine, $PwshProfileLines['mise'], $PwshProfileLines['direnv']) "\`r\`n"`,
  ])], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(profilePath, 'utf8'), `Set-Alias ll ls\r\n${lines.repair}\r\n${lines.mise}\r\n${lines.direnv}\r\n`);
});

test('toolkit: Add-ProfileLine keeps the user\'s own form of a hook, upgrades an old bash line and appends to a profile without hooks', { skip: noPwsh }, () => {
  const lines = profileLines();
  const layout = newHome(scratchRoot, 'profile-own-form');
  const profilePath = path.join(layout.home, 'profile.ps1');
  const ownMise = 'mise activate pwsh --shims | Out-String | Invoke-Expression';
  fs.writeFileSync(profilePath, `${ownMise}\n`);
  const bashrc = path.join(layout.home, '.bashrc');
  fs.writeFileSync(bashrc, 'export A=1\n  eval "$(direnv hook bash)"\n');
  const emptyProfile = path.join(layout.home, 'empty.ps1');
  const result = runPwsh(['-Command', setupHarness('claude', layout.home, [
    `Add-ProfileLine ${quotePwsh(profilePath)} @($PwshProfileLines['mise']) "\`n"`,
    `Add-ProfileLine ${quotePwsh(bashrc)} @($BashProfileLines['mise'], $BashProfileLines['direnv']) "\`n"`,
    `Add-ProfileLine ${quotePwsh(emptyProfile)} @($PwshPathRepairLine, $PwshProfileLines['mise']) "\`n"`,
  ])], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(profilePath, 'utf8'), `${ownMise}\n`);
  assert.equal(fs.readFileSync(bashrc, 'utf8'), `export A=1\n  ${lines.bashDirenv}\n${lines.bashMise}\n`);
  assert.equal(fs.readFileSync(emptyProfile, 'utf8'), `${lines.repair}\n${lines.mise}\n`);
});

test('toolkit: the pwsh profile lines start cleanly without mise, direnv and git on PATH, and the repair line adds the saved PATH back', { skip: noPwsh }, () => {
  const lines = profileLines();
  const layout = newHome(scratchRoot, 'profile-run');
  const profilePath = path.join(layout.home, 'profile.ps1');
  fs.writeFileSync(profilePath, `${lines.mise}\n${lines.direnv}\n`);
  const missingFolder = path.join(layout.home, 'not-on-any-saved-path');
  const command = [
    "$ErrorActionPreference = 'Stop'", `$env:Path = ${quotePwsh(missingFolder)}`, `. ${quotePwsh(profilePath)}`, "'hooks ran'",
    lines.repair,
    '$entries = $env:Path -split \';\'',
    "\"first=$($entries[0])\"",
    "$saved = @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';' | Where-Object { $_ })",
    "\"saved-added=$(@($saved | Where-Object { $_ -notin $entries }).Count -eq 0)\"",
  ].join('\n');
  const result = runPwsh(['-Command', command], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^hooks ran$/m);
  assert.ok(result.output.includes(`first=${missingFolder}`), result.output);
  assert.match(result.output, /^saved-added=True$/m);
});

test('toolkit: the profile tool selection leaves out a tool that is not installed', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'profile-tools', [
    'function Test-ToolPresent([string]$Name) { $Name -ne "direnv" }',
    '$IsDryRun = $false',
    "'tools=' + ((Get-ProfileTool @('mise', 'direnv')) -join ',')",
    "$lines = @(Get-ProfileTool @('mise', 'direnv') | ForEach-Object { $PwshProfileLines[$_] })",
    "'lines=' + ($lines -join '|')",
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^tools=mise$/m);
  assert.ok(!/direnv/.test(output.replace(/^tools=.*$/m, '')), output);
});

test('toolkit: inventory pins the current winget package versions and lists the MSVC note for cpp and rust', () => {
  const tools = readJson(path.join(renders.claude, 'inventory.json')).tools;
  const byId = id => tools.find(tool => tool.id === id);
  assert.equal(byId('cpython').package, 'Python.Python.3.14');
  assert.equal(byId('postgresql').package, 'PostgreSQL.PostgreSQL.18');
  assert.equal(byId('php-runtime').package, 'PHP.PHP.8.5');
  assert.equal(byId('ruby-runtime').package, 'RubyInstallerTeam.RubyWithDevKit.4.0');
  assert.deepEqual(byId('msvc-build-tools').groups, ['cpp', 'rust']);
  // runtimes with an LTS line: the package is resolved at install time; the pinned one is the fallback
  assert.equal(byId('jdk').package, 'EclipseAdoptium.Temurin.25.JDK');
  assert.deepEqual(byId('jdk').versionLine, { feed: 'adoptium', package: 'EclipseAdoptium.Temurin.{major}.JDK' });
  assert.equal(byId('openjdk21').package, 'Microsoft.OpenJDK.21');
  assert.deepEqual(byId('openjdk21').versionLine, { feed: 'adoptium', ltsOnly: true, package: 'Microsoft.OpenJDK.{major}' });
  assert.equal(byId('dotnet-sdk').package, 'Microsoft.DotNet.SDK.10');
  assert.deepEqual(byId('dotnet-sdk').versionLine, { feed: 'dotnet', package: 'Microsoft.DotNet.SDK.{major}' });
  assert.equal(byId('node').package, 'node@lts');
  assert.deepEqual(byId('node').versionLine, { package: 'node@{line}' });
  const lineIds = tools.filter(tool => tool.versionLine).map(tool => tool.id).sort();
  assert.deepEqual(lineIds, ['dotnet-sdk', 'jdk', 'node', 'openjdk21'], 'runtimes without an LTS line keep their pinned package');
});

test('toolkit: runtimes with an LTS line resolve from the vendor feed; an unreadable or silent feed falls back to the pinned package', { skip: noPwsh }, async () => {
  const feeds = {
    '/adoptium': { available_lts_releases: [21, 25, 29], most_recent_lts: 29, most_recent_feature_release: 31 },
    '/dotnet': {
      'releases-index': [
        { 'channel-version': '14.0', 'release-type': 'lts', 'support-phase': 'preview' },
        { 'channel-version': '13.0', 'release-type': 'sts', 'support-phase': 'active' },
        { 'channel-version': '12.0', 'release-type': 'lts', 'support-phase': 'active' },
        { 'channel-version': '10.0', 'release-type': 'lts', 'support-phase': 'maintenance' },
      ],
    },
  };
  const server = http.createServer((request, response) => {
    if (request.url === '/silent') return;
    const body = feeds[request.url];
    if (!body) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const layout = newHome(scratchRoot, 'runtime-feeds');
  const script = setupHarness('claude', layout.home, [
    `$inventory = Get-Content -LiteralPath ${quotePwsh(path.join(renders.claude, 'inventory.json'))} -Raw | ConvertFrom-Json -AsHashtable -Depth 10`,
    'function Get-TestTool([string]$Id) { $inventory["tools"] | Where-Object { $_["id"] -eq $Id } }',
    '$RuntimeFeedSeconds = 2',
    `$RuntimeFeedUrl = @{ adoptium = '${base}/adoptium'; dotnet = '${base}/dotnet' }`,
    "foreach ($line in 'Lts', 'Latest') { foreach ($id in 'jdk', 'openjdk21', 'dotnet-sdk', 'node') { \"$line ${id}: $(Resolve-RuntimePackage (Get-TestTool $id) $line)\" } }",
    `$RuntimeFeedUrl = @{ adoptium = '${base}/silent'; dotnet = '${base}/missing' }`,
    "foreach ($id in 'jdk', 'dotnet-sdk') { \"fallback ${id}:$(@(Resolve-RuntimePackage (Get-TestTool $id) 'Lts' 6>&1) -join ' | ')\" }",
  ]);
  const startedAt = Date.now();
  const child = spawn('pwsh', [...PWSH_ARGS, '-Command', script], { env: scratchEnv(layout), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const status = await new Promise(resolve => child.on('close', resolve));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.equal(status, 0, output);
  for (const line of [
    'Lts jdk: EclipseAdoptium.Temurin.29.JDK', 'Lts openjdk21: Microsoft.OpenJDK.29', 'Lts dotnet-sdk: Microsoft.DotNet.SDK.12', 'Lts node: node@lts',
    'Latest jdk: EclipseAdoptium.Temurin.31.JDK', 'Latest openjdk21: Microsoft.OpenJDK.29', 'Latest dotnet-sdk: Microsoft.DotNet.SDK.13', 'Latest node: node@latest',
  ]) assert.match(output, new RegExp(`^${line.replaceAll('.', '\\.')}\\r?$`, 'm'));
  assert.match(output, /^fallback jdk: ?runtime jdk: the adoptium feed could not be read \(.+\); using the pinned EclipseAdoptium\.Temurin\.25\.JDK \| EclipseAdoptium\.Temurin\.25\.JDK\r?$/m);
  assert.match(output, /^fallback dotnet-sdk: ?runtime dotnet-sdk: the dotnet feed could not be read \(.+\); using the pinned Microsoft\.DotNet\.SDK\.10 \| Microsoft\.DotNet\.SDK\.10\r?$/m);
  assert.ok(Date.now() - startedAt < 60000, 'a silent feed times out instead of hanging');
});

test('toolkit: setup.ps1 -DryRun names the runtime line it would resolve, reads no feed, and takes the line from -RuntimeVersion, else pc-profile.json, else LTS', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'runtime-dry-run');
  fs.mkdirSync(layout.claude, { recursive: true });
  const setup = path.join(renders.claude, 'scripts', 'setup.ps1');
  const runSetup = extraArgs => runPwsh(['-File', setup, '-DryRun', '-Only', 'dotnet-sdk', ...extraArgs], scratchEnv(layout));
  const lts = runSetup([]);
  assert.equal(lts.status, 0, lts.output);
  assert.match(lts.output, /^DRY RUN: dotnet-sdk at the newest LTS the dotnet feed names \(pinned fallback: Microsoft\.DotNet\.SDK\.10\)\r?$/m);
  assert.match(lts.output, /^DRY RUN: node at node@lts\r?$/m);
  const latest = runSetup(['-RuntimeVersion', 'Latest']);
  assert.equal(latest.status, 0, latest.output);
  assert.match(latest.output, /^DRY RUN: dotnet-sdk at the newest release the dotnet feed names \(pinned fallback: Microsoft\.DotNet\.SDK\.10\)\r?$/m);
  assert.match(latest.output, /^DRY RUN: node at node@latest\r?$/m);
  fs.writeFileSync(path.join(layout.claude, 'pc-profile.json'), JSON.stringify({ selection: { chosen: [], optional: [], runtimeVersion: 'Latest' } }));
  const remembered = runSetup([]);
  assert.match(remembered.output, /^DRY RUN: node at node@latest\r?$/m);
});

test('toolkit: install.ps1 takes the runtime line from -RuntimeVersion, else asks in a console (Enter keeps the last choice), else the last choice, else LTS', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'runtime-choice');
  const resolve = (choice, previous, interactive) => `"${choice || '-'}/${previous || '-'}/${interactive}: " + (Resolve-RuntimeVersion -Choice '${choice}' -PreviousSelection ${previous ? `@{ chosen = @(); runtimeVersion = '${previous}' }` : '$null'} -Interactive:$${interactive})`;
  const result = runInventoryLines(layout, [
    '$script:answers = [System.Collections.Generic.Queue[string]]::new()', '$script:prompts = ""',
    'function Read-Host { param($Prompt) $script:prompts += "$Prompt`n"; $script:answers.Dequeue() }',
    resolve('Latest', 'Lts', true), resolve('', 'Latest', false), resolve('', '', false),
    "$script:answers.Enqueue('')", resolve('', 'Latest', true),
    "$script:answers.Enqueue('x'); $script:answers.Enqueue('2')", resolve('', '', true),
    "$script:answers.Enqueue('')", resolve('', '', true), '$script:prompts',
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^Latest\/Lts\/true: Latest\r?$/m);
  assert.match(result.output, /^-\/Latest\/false: Latest\r?$/m);
  assert.match(result.output, /^-\/-\/false: Lts\r?$/m);
  assert.match(result.output, /^-\/Latest\/true: Latest\r?$/m, 'Enter keeps the last choice');
  assert.match(result.output, /^-\/-\/true: Latest\r?$/m, 'an unknown answer asks again');
  assert.match(result.output, /^-\/-\/true: Lts\r?$/m, 'Enter with no last choice is LTS');
  assert.match(result.output, /Runtime versions \(Node, Java, \.NET\): 1 = newest LTS, found at install time, 2 = newest release \[2\]/);
  assert.match(result.output, /Runtime versions \(Node, Java, \.NET\): 1 = newest LTS, found at install time, 2 = newest release \[1\]/);
});

const REVERSE_ENGINEERING_NEW_IDS = ['ghidra', 'ilspycmd', 'wabt', 'qemu', 'pcsx2', 'dosbox-x'];

test('toolkit: a dry run of the reverse-engineering group lists every new tool and installs nothing', { skip: noPwsh }, () => {
  for (const client of CLIENTS) {
    const layout = newHome(scratchRoot, `setup-re-${client}`);
    fs.mkdirSync(configDirOf(layout, client), { recursive: true });
    const setup = path.join(renders[client], 'scripts', 'setup.ps1');
    const result = runPwsh(['-File', setup, '-DryRun', '-Only', 'reverse-engineering'], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    const listed = listedTools(result.output);
    for (const id of [...REVERSE_ENGINEERING_NEW_IDS, 'openjdk21', 'dotnet-sdk']) assert.ok(listed.includes(id), `${id} in ${result.output}`);
    assert.ok(!listed.includes('binwalk') && !listed.includes('apktool'), 'reference items are not installed');
    assert.match(result.output, /^by hand \(3\): apktool, cpp2il, binwalk; reasons in inventory\.json/m);
    for (const winget of ['SoftwareFreedomConservancy.QEMU', 'PCSX2Team.PCSX2', 'joncampbell123.DOSBox-X']) {
      assert.match(result.output, new RegExp(`DRY RUN: winget install -e --no-upgrade [^\\r\\n]* ${winget.replace(/\./g, '\\.')}`), result.output);
    }
    for (const mise of ['dotnet:ilspycmd', 'github:WebAssembly/wabt']) {
      assert.match(result.output, new RegExp(`DRY RUN: mise use -g ${mise.replace(/\./g, '\\.')}`), result.output);
    }
    assert.match(result.output, /DRY RUN: download https:\/\/github\.com\/NationalSecurityAgency\/ghidra\/releases\/download\/[^\r\n]+\.zip, check SHA-256 [0-9a-f]{64}, unpack to [^\r\n]*Programs\\ghidra\\ghidra_[\d.]+_PUBLIC/i);
    assert.match(result.output, /DRY RUN: set user environment variable GHIDRA_INSTALL_DIR=[^\r\n]*Programs\\ghidra\\ghidra_/);
    assert.ok(!fs.existsSync(path.join(layout.localAppData, 'Programs', 'ghidra')), 'a dry run unpacks nothing');
  }
});

test('toolkit: the ghidra release-zip item pins a zip URL, its SHA-256 and the folder the zip unpacks to', () => {
  const ghidra = readJson(path.join(renders.claude, 'inventory.json')).tools.find(tool => tool.id === 'ghidra');
  assert.equal(ghidra.kind, 'release-zip');
  assert.match(ghidra.sha256, /^[0-9a-f]{64}$/);
  assert.equal(ghidra.url.split('/').pop().replace(/_PUBLIC_\d+\.zip$/, ''), `ghidra_${ghidra.version}`);
  assert.equal(ghidra.folder, `ghidra_${ghidra.version}_PUBLIC`);
  assert.equal(ghidra.environmentVariable, 'GHIDRA_INSTALL_DIR');
  assert.equal(ghidra.needs, 'openjdk21');
  assert.deepEqual(ghidra.groups, ['reverse-engineering']);
});

test('toolkit: Install-ReleaseZip unpacks a verified zip once, refuses a wrong SHA-256 and sets the variable', { skip: noPwsh }, () => {
  const variable = `OAP_TEST_RELEASE_ZIP_${process.pid}`;
  const { status, output, layout } = runSetupHarness('claude', 'release-zip', [
    `$variable = '${variable}'`,
    "$work = Join-Path $env:TEMP 'release-zip-source'; New-Item -ItemType Directory -Force (Join-Path $work 'tool_1.0') | Out-Null",
    "Set-Content -LiteralPath (Join-Path $work 'tool_1.0\\marker.txt') -Value 'x'",
    "$zip = Join-Path $work 'tool.zip'; Compress-Archive -Path (Join-Path $work 'tool_1.0') -DestinationPath $zip",
    '$script:Downloads = 0',
    'function Invoke-WebRequest { param($Uri, $OutFile, $ConnectionTimeoutSeconds, $OperationTimeoutSeconds, $MaximumRetryCount, $RetryIntervalSec) $script:Downloads++; Copy-Item -LiteralPath $zip -Destination $OutFile }',
    "$tool = @{ id = 'fake'; version = '1.0'; url = 'https://example.invalid/tool.zip'; folder = 'tool_1.0'; environmentVariable = $variable; sha256 = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash }",
    'try {',
    "  $bad = $tool.Clone(); $bad['sha256'] = ('0' * 64); $bad['id'] = 'badhash'; Install-ReleaseZip $bad -VariableScope Process",
    '  "after-bad failures=$($Failures.Count) dirs=$(Test-Path (Join-Path $env:LOCALAPPDATA \'Programs\\badhash\\tool_1.0\'))"',
    '  $Failures',
    '  "variable-after-bad=$([Environment]::GetEnvironmentVariable($variable, \'Process\'))"',
    '  Install-ReleaseZip $tool -VariableScope Process; Install-ReleaseZip $tool -VariableScope Process',
    '  "downloads=$($script:Downloads)"',
    '  "marker=$(Test-Path (Join-Path $env:LOCALAPPDATA \'Programs\\fake\\tool_1.0\\marker.txt\'))"',
    '  "variable=$([Environment]::GetEnvironmentVariable($variable, \'Process\'))"',
    "  'staging=' + (Test-Path (Join-Path $env:LOCALAPPDATA 'Programs\\fake\\.staging'))",
    '} finally { [Environment]::SetEnvironmentVariable($variable, $null, \'Process\') }',
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /SHA-256 mismatch/);
  assert.match(output, /after-bad failures=1 dirs=False/);
  assert.match(output, /^downloads=2$/m, 'one failed and one real download; the second install of the same version downloads nothing');
  assert.match(output, /^marker=True$/m);
  assert.match(output, new RegExp(`^variable=${layout.localAppData.replace(/\\/g, '\\\\')}\\\\Programs\\\\fake\\\\tool_1\\.0$`, 'm'));
  assert.match(output, /^staging=False$/m);
  assert.match(output, /^variable-after-bad=\s*$/m, 'a failed install sets no variable');
});

test('toolkit: heavy slots follow the threads, capped by one slot per 4 GB of RAM and at least 1', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'heavy-slots');
  const common = path.join(REPO_DIR, 'installer', 'common.ps1');
  const command = `$ErrorActionPreference = 'Stop'; $RepoDir = ${quotePwsh(REPO_DIR)}; . ${quotePwsh(common)}; `
    + '$cases = @(@(24, 4), @(24, 8), @(24, 16), @(24, 32), @(6, 32), @(6, 0), @(2, 2)); '
    + 'foreach ($case in $cases) { "$($case[0])/$($case[1])=$(Get-HeavySlotCount -Threads $case[0] -RamGb $case[1])" }';
  const result = runPwsh(['-Command', command], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  // RAM 0 = unknown: the thread count alone decides
  assert.deepEqual(result.output.trim().split(/\r?\n/), ['24/4=1', '24/8=2', '24/16=4', '24/32=8', '6/32=2', '6/0=2', '2/2=1']);
});

// Optional installable items a group brings, with the runtimes and tools its members need, computed here from
// inventory.json on its own, to check the menu count against (plugins are Claude's, MCP servers OpenCode's).
function groupInstallCount(inventory, groupId) {
  const items = [...inventory.tools, ...(inventory.plugins || []), ...(inventory.mcp || [])];
  const nameOf = item => item.id.split('@')[0];
  const byName = new Map(items.map(item => [nameOf(item), item]));
  const pending = items.filter(item => (item.groups || []).includes(groupId)).map(nameOf);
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

// --- what setup.ps1 skips, reports and gates (audit 3): fake winget and mise first on PATH, a scratch git config

function setupRun(name, statements, { env = {}, fakes } = {}) {
  const layout = newHome(scratchRoot, name);
  const log = path.join(layout.home, 'calls.log');
  fs.writeFileSync(log, '');
  writeFakeWinget(layout);
  fakes?.(layout);
  const result = runPwsh(['-Command', setupHarness('claude', layout.home, ['$IsDryRun = $false', ...statements])], scratchEnv(layout, { FAKE_LOG: log, FAKE_WINGET_INSTALL_EXIT: '0', FAKE_WINGET_LIST_EXIT: '1', ...env }));
  return { layout, calls: fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean), ...result };
}

const wingetTool = id => `@{ id = '${id}'; kind = 'winget'; package = 'Pkg.${id}' }`;

test('toolkit: winget items already listed by one export start no install call', { skip: noPwsh }, () => {
  const allPresent = setupRun('winget-all-present', [`Install-WingetTool @(${wingetTool('a')}, ${wingetTool('b')})`], { env: { FAKE_WINGET_PACKAGES: wingetPackages(['Pkg.a', 'Pkg.b']) } });
  assert.equal(allPresent.status, 0, allPresent.output);
  assert.deepEqual(allPresent.calls.map(call => call.split(' ')[1]), ['export']);
  const oneMissing = setupRun('winget-one-missing', [`Install-WingetTool @(${wingetTool('a')}, ${wingetTool('b')})`], { env: { FAKE_WINGET_PACKAGES: wingetPackages(['Pkg.a']) } });
  assert.deepEqual(oneMissing.calls.map(call => call.split(' ')[1]), ['export', 'install']);
  assert.match(oneMissing.calls[1], /--no-upgrade .*Pkg\.b\s*$/);
  const noList = setupRun('winget-no-list', [`Install-WingetTool @(${wingetTool('a')}, ${wingetTool('b')})`], { env: { FAKE_WINGET_EXPORT_FAIL: '1' } });
  assert.deepEqual(noList.calls.map(call => call.split(' ')[1]), ['export', 'install', 'install'], 'without a list every item is tried');
  const none = setupRun('winget-none', ['Install-WingetTool @()'], {});
  assert.deepEqual(none.calls, [], 'no winget item, no winget process');
});

test('toolkit: a failed winget install reports the last line of winget\'s own text', { skip: noPwsh }, () => {
  const { status, output } = setupRun('winget-failure-text', ["Install-WingetPackage 'Pkg.x'", '$Failures | ForEach-Object { "failure: $_" }', '"changed=$ToolkitChanged"'],
    { env: { FAKE_WINGET_INSTALL_EXIT: '-1978335212', FAKE_WINGET_INSTALL_TEXT: 'No package found matching input criteria.' } });
  assert.equal(status, 0, output);
  assert.match(output, /^failure: .*winget exit code -1978335212: No package found matching input criteria\.\s*$/m);
  assert.match(output, /^changed=True$/m);
});

test('toolkit: mise items already in the global config (at the pinned version) start no mise use', { skip: noPwsh }, () => {
  const listing = '{"node":[{"installed":true,"requested_version":"lts"}],"npm:old":[{"installed":true,"requested_version":"latest"}],"npm:pinned":[{"installed":true,"requested_version":"1.0.0"}]}';
  const fakeMise = layout => writeFakeProgram(layout, 'mise', ['echo mise %* >> "%FAKE_LOG%"', `if /i "%1"=="ls" echo ${listing}`]);
  const { status, output, calls } = setupRun('mise-present', [
    "Install-MiseToolList @(@{ package = 'node@lts' }, @{ package = 'npm:old' }, @{ package = 'npm:pinned@2.0.0' }, @{ package = 'npm:fresh' })",
  ], { fakes: fakeMise });
  assert.equal(status, 0, output);
  assert.deepEqual(calls.map(call => call.replace(/^mise /, '').trim()).filter(call => !call.startsWith('ls ')), ['use -g npm:pinned@2.0.0', 'use -g npm:fresh', 'reshim']);
  const nothing = setupRun('mise-all-present', ["Install-MiseToolList @(@{ package = 'node@lts' })"], { fakes: fakeMise });
  assert.deepEqual(nothing.calls.map(call => call.trim()), ['mise ls -g --json'], 'nothing installed, so no reshim either');
});

test('toolkit: the by-hand items print on one line; -Verbose prints their reasons', { skip: noPwsh }, () => {
  const statements = [
    "$items = 1..126 | ForEach-Object { @{ id = \"reference-item-$_\"; kind = 'reference'; reason = ('why ' * 30) } }",
    'Write-ReferenceItem $items', '"---"', '$VerbosePreference = "Continue"', 'Write-ReferenceItem $items 4>&1',
  ];
  const { status, output } = setupRun('by-hand', statements);
  assert.equal(status, 0, output);
  const [quiet, verbose] = output.split('---');
  assert.ok(quiet.length < 3000, `${quiet.length} characters`);
  assert.match(quiet, /^by hand \(126\): reference-item-1, reference-item-2, /);
  assert.match(quiet, /reasons in inventory\.json/);
  assert.match(verbose, /VERBOSE: by hand: reference-item-7 - why why/);
});

test('toolkit: the delta pager is set only when delta is installed', { skip: noPwsh }, () => {
  const gitAvailable = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
  if (!gitAvailable) return;
  for (const [present, expected] of [[false, ''], [true, 'delta']]) {
    const layout = newHome(scratchRoot, `delta-${present}`);
    const gitConfig = path.join(layout.home, 'gitconfig');
    const result = runPwsh(['-Command', setupHarness('claude', layout.home, [
      '$IsDryRun = $false', `function Test-ToolPresent([string]$Name) { $${present} }`, "Initialize-Git @('git', 'delta')",
    ])], scratchEnv(layout, { GIT_CONFIG_GLOBAL: gitConfig }));
    assert.equal(result.status, 0, result.output);
    const read = key => spawnSync('git', ['config', '--file', gitConfig, '--get', key], { encoding: 'utf8' }).stdout.trim();
    assert.equal(read('core.longpaths'), 'true');
    assert.equal(read('core.pager'), expected, `delta installed: ${present}`);
    assert.equal(read('interactive.diffFilter'), expected && 'delta --color-only');
  }
});

test('toolkit: a stalled download stops after the stall time and is a failed step, not a hang', { skip: noPwsh }, async () => {
  const server = http.createServer((request, response) => { response.writeHead(200, { 'Content-Length': '1000000' }); response.write('x'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const layout = newHome(scratchRoot, 'stalled-download');
  const script = setupHarness('claude', layout.home, [
    '$IsDryRun = $false', '$DownloadStallSeconds = 2', '$DownloadRetries = 0',
    `Install-ReleaseZip @{ id = 'stalltest'; version = '1'; url = 'http://127.0.0.1:${server.address().port}/x.zip'; sha256 = '00'; folder = 'x'; environmentVariable = 'AGENTS_STALLTEST_DIR' } 'Process'`,
    '$Failures | ForEach-Object { "failure: $_" }',
  ]);
  const startedAt = Date.now();
  const child = spawn('pwsh', [...PWSH_ARGS, '-Command', script], { env: scratchEnv(layout), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const status = await new Promise(resolve => child.on('close', resolve));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.equal(status, 0, output);
  assert.match(output, /^FAILED: download http:\/\/127\.0\.0\.1:\d+\/x\.zip/m);
  assert.match(output, /^failure: download http:\/\/127\.0\.0\.1:\d+\/x\.zip.* -> /m);
  assert.ok(Date.now() - startedAt < 60000, 'the stalled download did not hang');
});

test('toolkit: names the inventory dropped since pc-profile.json recorded them are reported and ignored', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'ignored-names');
  fs.mkdirSync(layout.claude, { recursive: true });
  fs.writeFileSync(path.join(layout.claude, 'pc-profile.json'), JSON.stringify({ selection: { chosen: ['hyperfine'], optional: ['hyperfine', 'gone-tool'] } }));
  const inventoryPath = path.join(renders.claude, 'inventory.json');
  const result = runPwsh(['-Command', setupHarness('claude', layout.home, [
    `$inventory = Get-Content -LiteralPath ${quotePwsh(inventoryPath)} -Raw | ConvertFrom-Json -AsHashtable -Depth 10`,
    '$names = @(Get-RequestedName -Inventory $inventory -OnlyNames $null 6>&1)', '$names | ForEach-Object { "name: $_" }',
  ])], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /ignored \(not in this inventory\): gone-tool/);
  assert.match(result.output, /^name: hyperfine$/m);
  assert.ok(!/^name: gone-tool/m.test(result.output));
});

// Runs PowerShell lines after dot-sourcing installer/common.ps1 and the claude render's inventory.ps1, with $inventory
// read and $entries the menu entries, as install.ps1 has them.
function runInventoryLines(layout, lines) {
  const inventoryPath = path.join(renders.claude, 'inventory.json');
  return runPwsh(['-Command', [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 3.0', `$RepoDir = ${quotePwsh(REPO_DIR)}`,
    `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'common.ps1'))}`, `. ${quotePwsh(path.join(renders.claude, 'scripts', 'inventory.ps1'))}`,
    `$inventory = Read-JsonFile ${quotePwsh(inventoryPath)}`, '$entries = Get-MenuEntry $inventory', ...lines,
  ].join('\n')], scratchEnv(layout));
}

test('toolkit: a group with members left out (group:-item) installs the other members; a member another chosen group or a kept member needs stays', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'group-members');
  const resolve = names => `"${names}: " + ((Resolve-InventoryName -Inventory $inventory -Names @(${names.split(' ').map(name => `'${name}'`).join(',')})) -join ',')`;
  const result = runInventoryLines(layout, [
    resolve('terminal-for-you:-bat'), resolve('terminal-for-you:-bat:-delta'), resolve('java:-gradle kotlin'),
    resolve('dotnet:-dotnet-sdk'),
    "try { Resolve-InventoryName -Inventory $inventory -Names @('terminal-for-you:-hyperfine') } catch { \"refused: $($_.Exception.Message)\" }",
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^terminal-for-you:-bat: fzf,delta$/m);
  assert.match(result.output, /^terminal-for-you:-bat:-delta: fzf$/m);
  assert.match(result.output, /^java:-gradle kotlin: .*\bgradle\b/m, 'kotlin keeps gradle');
  assert.match(result.output, /^dotnet:-dotnet-sdk: dotnet-sdk,.*\broslynator\b/m, 'the members still pull in what they need');
  assert.match(result.output, /^refused: hyperfine is not a member of group terminal-for-you \(members: fzf, bat, delta\)$/m);
});

test('toolkit: -Optional and the last choice keep group:-item names; an old group name still works; a left-out item the inventory dropped is ignored', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'group-members-choice');
  const result = runInventoryLines(layout, [
    "\"optional: \" + ((Resolve-Selection -Inventory $inventory -MenuEntries $entries -PreviousSelection $null -SetChoice 'Pick' -OptionalChoice @('terminal-for-you:-bat,hyperfine')) -join ',')",
    "$previous = [ordered]@{ chosen = @('terminal-for-you:-bat', 'claude-workflow', 'claude-extending:-gone-item'); migrated = @() }",
    "\"kept: \" + ((Resolve-Selection -Inventory $inventory -MenuEntries $entries -PreviousSelection $previous -SetChoice '' -OptionalChoice @()) -join ',')",
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^optional: terminal-for-you:-bat,hyperfine$/m);
  assert.match(result.output, /^kept: terminal-for-you:-bat,claude-workflow,claude-extending$/m);
});

test('toolkit: the menu opens a chosen group\'s optional members, all kept, and the answer leaves some out', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'group-members-menu');
  const result = runInventoryLines(layout, [
    '$script:answers = [System.Collections.Generic.Queue[string]]::new()', '$script:prompts = ""',
    'function Read-Host { param($Prompt) $script:prompts += "$Prompt`n"; $script:answers.Dequeue() }',
    "$script:answers.Enqueue('terminal-for-you, hyperfine'); $script:answers.Enqueue('2')",
    '"picked: " + ((Read-OptionalPick $inventory $entries) -join \',\')',
    "$script:answers.Enqueue('claude-workflow'); $script:answers.Enqueue('')",
    '"all: " + ((Read-OptionalPick $inventory $entries) -join \',\')', '$script:prompts',
  ]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^picked: terminal-for-you:-bat,hyperfine$/m);
  assert.match(result.output, /^all: claude-workflow$/m);
  assert.match(result.output, /terminal-for-you members, all chosen:\r?\n\s+1\. fzf: /);
  assert.doesNotMatch(result.output, /members, all chosen:[^]*\. git: /, 'essentials are never listed');
});

test('toolkit: setup.ps1 -DryRun of a group with a member left out lists the other members only', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'group-members-setup');
  fs.mkdirSync(layout.claude, { recursive: true });
  const result = runPwsh(['-File', path.join(renders.claude, 'scripts', 'setup.ps1'), '-DryRun', '-Only', 'terminal-for-you:-bat'], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  const tools = listedTools(result.output);
  assert.ok(tools.includes('fzf') && tools.includes('delta'), result.output);
  assert.ok(!tools.includes('bat'), result.output);
});

test('toolkit: install.ps1\'s menu keeps the PC\'s last choice on Enter, and says what it ignores', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'menu-keep');
  const inventoryPath = path.join(renders.claude, 'inventory.json');
  const prelude = [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 3.0', `$RepoDir = ${quotePwsh(REPO_DIR)}`,
    `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'common.ps1'))}`, `. ${quotePwsh(path.join(renders.claude, 'scripts', 'inventory.ps1'))}`,
    `$inventory = Read-JsonFile ${quotePwsh(inventoryPath)}`, '$entries = Get-MenuEntry $inventory',
  ];
  const menuPrelude = [
    '$script:answers = [System.Collections.Generic.Queue[string]]::new()', '$script:prompts = ""',
    'function Read-Host { param($Prompt) $script:prompts += "$Prompt`n"; $script:answers.Dequeue() }',
  ];
  const ask = (answer, kept) => `$script:answers.Enqueue('${answer}'); "answer='${answer}' kept=${kept.length}: " + ((Read-SetChoice -Inventory $inventory -MenuEntries $entries -KeptNames @(${kept.map(name => `'${name}'`).join(',')})) -join ',')`;
  const result = runPwsh(['-Command', [...prelude, ...menuPrelude, ask('', ['hyperfine']), ask('2', ['hyperfine']), ask('', []), '$script:prompts'].join('\n')], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /^answer='' kept=1: hyperfine$/m, 'Enter keeps the last choice');
  assert.match(result.output, /^answer='2' kept=1: $/m, '2 is essentials only');
  assert.match(result.output, /^answer='' kept=0: $/m, 'with no last choice Enter means essentials only');
  assert.match(result.output, /4 = keep this PC's last choice \(hyperfine\) \[4\]/);
  assert.match(result.output, /3 = essentials \+ groups you pick \[2\]/);

  const ignored = runPwsh(['-Command', [...prelude,
    "$previous = [ordered]@{ chosen = @('hyperfine', 'gone-group'); migrated = @() }",
    "$names = @(Resolve-Selection -Inventory $inventory -MenuEntries $entries -PreviousSelection $previous -SetChoice '' -OptionalChoice @() 6>&1)",
    '$names | ForEach-Object { "out: $_" }'].join('\n')], scratchEnv(layout));
  assert.equal(ignored.status, 0, ignored.output);
  assert.match(ignored.output, /ignored \(not in this run's inventory; kept in selection\.json for other clients\): gone-group/);
  assert.match(ignored.output, /^out: hyperfine$/m);
});

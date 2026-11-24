// The toolkit skill (skills/fresh-pc-setup) of each client, rendered into a scratch folder: setup.ps1 -DryRun, the
// shared profile and PATH helpers, the menu count, and install.ps1's own PowerShell render of the skill, which must
// match tools/render.mjs byte for byte (ported from the toolkit tests of both legacy bootstrap test sets).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, SCRIPT_TIMEOUT_MS, fileHashes, newHome, newScratchRoot, noPwsh, quotePwsh, readJson, removeScratchRoot, runPwsh, scratchEnv } from './helpers.mjs';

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
  assert.match(result.output.replace(/\r?\n\s*\|\s*/g, ' '), /run setup\.ps1 from a normal terminal, not inside the Claude desktop app/i);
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

test('toolkit: the direnv profile line takes bash from the Git folder, not a fixed Program Files path', { skip: noPwsh }, () => {
  const { status, output } = runSetupHarness('claude', 'direnv-line', ["$PwshProfileLines['direnv']"]);
  assert.equal(status, 0, output);
  assert.ok(!/ProgramFiles/.test(output), output);
  assert.match(output, /Get-Command git/);
});

test('toolkit: Add-ProfileLine does not add a second direnv hook next to an older form of the line', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'profile-old-direnv');
  const profilePath = path.join(layout.home, 'profile.ps1');
  const oldLine = '$env:HOME ??= $env:USERPROFILE; $env:DIRENV_BASH ??= "$env:ProgramFiles\\Git\\bin\\bash.exe"; direnv hook pwsh | Out-String | Invoke-Expression\n';
  fs.writeFileSync(profilePath, oldLine);
  const profile = runPwsh(['-Command', setupHarness('claude', layout.home, [
    `Add-ProfileLine ${quotePwsh(profilePath)} @($PwshProfileLines['direnv'], $PwshProfileLines['mise']) "\`n"`,
  ])], scratchEnv(layout));
  assert.equal(profile.status, 0, profile.output);
  const content = fs.readFileSync(profilePath, 'utf8');
  assert.equal((content.match(/direnv hook pwsh/g) || []).length, 1, content);
  assert.equal((content.match(/mise activate pwsh/g) || []).length, 1, content);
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
    assert.match(result.output, /^by hand: binwalk - /m);
    assert.match(result.output, /^by hand: apktool - /m);
    assert.match(result.output, /^by hand: cpp2il - /m);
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
    'function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing) $script:Downloads++; Copy-Item -LiteralPath $zip -Destination $OutFile }',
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

// installer/apps.ps1 and the installer's per-PC helpers (drive text, Git Bash lookup, tree copy, GitHub login check)
// with stand-in programs first on PATH. These run outside AGENTS_INSTALL_TEST so the real lookups run against the
// fake winget, npm, mise, claude, gh and git of a scratch home; nothing real is installed or written.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, newHome, newScratchRoot, noPwsh, quotePwsh, removeScratchRoot, runPwsh, scratchEnv, wingetPackages, writeFakeProgram, writeFakeWinget } from './helpers.mjs';

const CLIENTS = ['claude', 'opencode', 'copilot', 'codex'];
const NOTHING_TO_DO_EXIT = -1978335135;

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

// Dot-sources common.ps1 and apps.ps1 with the state install.ps1 gives them, then runs the statements.
function appsScript(layout, statements) {
  return [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 3.0',
    `$RepoDir = ${quotePwsh(REPO_DIR)}`,
    `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'common.ps1'))}`, `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'apps.ps1'))}`,
    '$DryRun = $false', "$Timestamp = '20260101-000000-000-1'",
    '$Counts = [ordered]@{ created = 0; replaced = 0; merged = 0; unchanged = 0 }',
    '$Issues = [System.Collections.Generic.List[string]]::new()', '$ManualSteps = [System.Collections.Generic.List[string]]::new()',
    `$StagingDir = ${quotePwsh(path.join(layout.temp, 'staging'))}`,
    ...statements,
  ].join('\n');
}

function runApps(name, statements, { env = {}, fakes } = {}) {
  const layout = newHome(scratchRoot, name);
  const log = path.join(layout.home, 'calls.log');
  fs.writeFileSync(log, '');
  writeFakeWinget(layout);
  fakes?.(layout);
  const result = runPwsh(['-Command', appsScript(layout, statements)], scratchEnv(layout, { AGENTS_INSTALL_TEST: '', FAKE_LOG: log, FAKE_WINGET_INSTALL_EXIT: '0', FAKE_WINGET_LIST_EXIT: '1', ...env }));
  const calls = fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);
  return { layout, calls, ...result };
}

const app = (name, package_) => `([ordered]@{ name = '${name}'; package = '${package_}'; command = ''; kind = 'desktop' })`;

test('two missing apps cost one winget export, and an app with only a winget package reads no other source', { skip: noPwsh }, () => {
  const { status, output, calls } = runApps('one-export', [
    `Install-AppPackage ${app('App A', 'Pkg.A')}`, `Install-AppPackage ${app('App B', 'Pkg.B')}`, `Install-AppPackage ${app('App A', 'Pkg.A')}`,
    '"issues=" + $Issues.Count',
  ], {
    env: { FAKE_WINGET_PACKAGES: wingetPackages(['Other.Thing']) },
    fakes: layout => { for (const name of ['npm', 'mise', 'claude']) writeFakeProgram(layout, name, [`echo ${name} %* >> "%FAKE_LOG%"`, 'echo {}']); },
  });
  assert.equal(status, 0, output);
  assert.equal(calls.filter(call => call.startsWith('winget export')).length, 1, calls.join('\n'));
  assert.deepEqual(calls.filter(call => call.startsWith('winget install')).map(call => call.match(/--id (\S+)/)[1]), ['Pkg.A', 'Pkg.B'], 'the third call finds Pkg.A in the cache');
  assert.deepEqual(calls.filter(call => /^(npm|mise|claude) /.test(call)), [], 'no other source is read');
  assert.match(output, /done: winget install Pkg\.A/);
  assert.match(output, /present: App A \(Pkg\.A\)/);
  assert.match(output, /^issues=0$/m);
});

test('a failed winget export is an issue, and the installed app is then found with winget list', { skip: noPwsh }, () => {
  const failing = runApps('export-fails', [
    `$source = Get-AppSource ${app('App Z', 'Pkg.Z')}`, '"source=[$source]"', '$Issues | ForEach-Object { "issue: $_" }',
  ], { env: { FAKE_WINGET_EXPORT_FAIL: '1', FAKE_WINGET_LIST_EXIT: '0' } });
  assert.equal(failing.status, 0, failing.output);
  assert.match(failing.output, /^source=\[winget\]$/m, 'winget list finds it');
  assert.match(failing.output, /issue: winget could not list the installed packages \(exit 1: export broke\)/);
  assert.ok(failing.calls.some(call => /^winget list --id Pkg\.Z -e/.test(call)), failing.calls.join('\n'));
  const absent = runApps('export-fails-absent', [`$source = Get-AppSource ${app('App Z', 'Pkg.Z')}`, '"source=[$source]"'], { env: { FAKE_WINGET_EXPORT_FAIL: '1', FAKE_WINGET_LIST_EXIT: '1' } });
  assert.match(absent.output, /^source=\[\]$/m);
});

test('one winget install helper: --no-upgrade, nothing-to-do codes count as done, a failure keeps winget\'s text', { skip: noPwsh }, () => {
  const done = runApps('winget-nothing-to-do', ['$worked = Invoke-WingetInstall -PackageId Pkg.A -Name "App A"', '"worked=$worked issues=$($Issues.Count) changed=$ProgramChanged"'],
    { env: { FAKE_WINGET_INSTALL_EXIT: String(NOTHING_TO_DO_EXIT), FAKE_WINGET_INSTALL_TEXT: 'already installed' } });
  assert.equal(done.status, 0, done.output);
  assert.match(done.output, /worked=True issues=0 changed=False/, 'already installed is no failure and no change');
  assert.match(done.calls.find(call => call.startsWith('winget install')), /install -e --no-upgrade --id Pkg\.A /);
  const installed = runApps('winget-installed', ['$worked = Invoke-WingetInstall -PackageId Pkg.A -Name "App A"', '"worked=$worked changed=$ProgramChanged"']);
  assert.match(installed.output, /worked=True changed=True/);
  const failed = runApps('winget-failed', ['$worked = Invoke-WingetInstall -PackageId Pkg.A -Name "App A"', '"worked=$worked"', '$Issues | ForEach-Object { "issue: $_" }'],
    { env: { FAKE_WINGET_INSTALL_EXIT: '-1978335212', FAKE_WINGET_INSTALL_TEXT: 'No package found matching input criteria.' } });
  assert.match(failed.output, /worked=False/);
  assert.match(failed.output, /issue: App A install failed \(exit -1978335212\): No package found matching input criteria\.$/m);
  // winget prints a long license notice before its reason (a Store package that needs administrator rights): the
  // issue keeps the end of the text, where the reason is
  const preamble = 'Found ChatGPT [OpenAI.ChatGPT] Version 1 This application is licensed to you by its owner. Microsoft is not responsible for, nor does it grant any licenses to, third-party packages. Successfully verified installer hash Starting package install...';
  const reason = 'Installer failed with exit code: 0x80073d28 : The package installation failed because administrator privileges are required.';
  const late = runApps('winget-failed-late-reason', ['[void](Invoke-WingetInstall -PackageId Pkg.A -Name "App A")', '$Issues | ForEach-Object { "issue: $_" }'],
    { env: { FAKE_WINGET_INSTALL_EXIT: '-2147009240', FAKE_WINGET_INSTALL_TEXT: `${preamble} ${reason}` } });
  assert.match(late.output, /issue: App A install failed \(exit -2147009240\): .*administrator privileges are required\.$/m);
});

test('Invoke-WingetInstall refreshes the session PATH after a done install, also for "nothing to do", not after a failure (I5-02)', { skip: noPwsh }, () => {
  const statements = ['function Add-RegistryPathToSession { $script:Refreshes++ }', '$Refreshes = 0', '[void](Invoke-WingetInstall -PackageId Pkg.A -Name "App A")', '"refreshes=$Refreshes"'];
  assert.match(runApps('path-refresh-installed', statements).output, /^refreshes=1$/m);
  assert.match(runApps('path-refresh-nothing', statements, { env: { FAKE_WINGET_INSTALL_EXIT: String(NOTHING_TO_DO_EXIT) } }).output, /^refreshes=1$/m);
  assert.match(runApps('path-refresh-failed', statements, { env: { FAKE_WINGET_INSTALL_EXIT: '-1978335212' } }).output, /^refreshes=0$/m);
});

test('the claude plugin list is read once per run: the inventory keeps it for Install-Plugin (I5-03)', { skip: noPwsh }, () => {
  const { status, output, calls } = runApps('plugin-list-once', [
    '[void](Get-InstalledPackage -Toolkit)', '[void](Get-InstalledPackage -Toolkit)',
    '"kept=$(@($InstalledPluginList).Count) first=$($InstalledPluginList[0][\'id\']) enabled=$($InstalledPluginList[0][\'enabled\'])"',
  ], {
    fakes: layout => {
      writeFakeProgram(layout, 'claude', ['echo claude %* >> "%FAKE_LOG%"', 'echo [{"id":"a@m","scope":"user","enabled":false}]']);
      for (const name of ['npm', 'mise']) writeFakeProgram(layout, name, [`echo ${name} %* >> "%FAKE_LOG%"`, 'echo {}']);
    },
  });
  assert.equal(status, 0, output);
  assert.equal(calls.filter(call => call.startsWith('claude plugin list')).length, 1, calls.join('\n'));
  assert.match(output, /^kept=1 first=a@m enabled=False$/m);
});

test('no client keeps its own winget install call: every program goes through Invoke-WingetInstall', () => {
  for (const client of CLIENTS) {
    const text = fs.readFileSync(path.join(REPO_DIR, 'clients', client, 'install.ps1'), 'utf8');
    assert.ok(!/&\s*winget\s+install/.test(text), `${client}/install.ps1 calls winget install itself`);
  }
  assert.equal(CLIENTS.filter(client => fs.readFileSync(path.join(REPO_DIR, 'clients', client, 'install.ps1'), 'utf8').includes('Invoke-WingetInstall')).length >= 3, true);
});

test('an npm program counts as running only when its package folder ends at a slash', { skip: noPwsh }, () => {
  const { status, output } = runApps('running-npm', [
    'function Get-CimInstance { [pscustomobject]@{ CommandLine = "node C:\\Users\\a\\node_modules\\@github\\copilot-sdk\\x.js"; ProcessId = 11 }; [pscustomobject]@{ CommandLine = "node C:\\Users\\a\\node_modules\\@github\\copilot\\index.js --x"; ProcessId = 22 } }',
    '(Get-RunningNpmProgram @("@github/copilot")) -join "|"',
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^node @github\/copilot \(PID 22\)$/m);
  assert.ok(!output.includes('PID 11'), output);
});

test('the drive summary comes from CIM and reads like the Storage module\'s', { skip: noPwsh }, () => {
  const { status, output } = runApps('drives', [
    'if (-not (Get-Command Get-PhysicalDisk -ErrorAction SilentlyContinue)) { "no storage module"; return }',
    '$old = (@(foreach ($disk in @(Get-PhysicalDisk)) { $kind = Get-DriveKind $disk; foreach ($partition in @(Get-Partition -DiskNumber $disk.DeviceId -ErrorAction SilentlyContinue | Where-Object DriveLetter)) { "$($partition.DriveLetter): $kind" } }) | Sort-Object) -join ", "',
    '$new = Get-DriveSummary', '"old=$old"', '"new=$new"',
  ]);
  assert.equal(status, 0, output);
  if (output.includes('no storage module')) return;
  const old = output.match(/^old=(.*)$/m)[1];
  assert.equal(output.match(/^new=(.*)$/m)[1], old);
  assert.match(old, /^[A-Z]: .+/);
});

test('Git Bash is found next to the git a shim leads to, without Program Files or a bash beside the shim', { skip: noPwsh }, () => {
  const realGit = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
  const execPath = (realGit.stdout || '').trim();
  const realBash = execPath ? path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe') : '';
  if (!realBash || !fs.existsSync(realBash)) return;
  const layout = newHome(scratchRoot, 'git-shim');
  const shimFolder = path.join(layout.home, 'scoop', 'shims');
  fs.mkdirSync(shimFolder, { recursive: true });
  // a shim that forwards to the real git, like Scoop's: nothing named bin\bash.exe sits above it
  fs.writeFileSync(path.join(shimFolder, 'git.cmd'), `@echo off\r\n"${path.resolve(execPath, '..', '..', '..', 'cmd', 'git.exe')}" %*\r\n`);
  const pwshHome = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSHOME'], { encoding: 'utf8' }).stdout.trim();
  const script = appsScript(layout, ['Get-GitBashPath']);
  const env = { ...scratchEnv(layout, { AGENTS_INSTALL_TEST: '', ProgramFiles: path.join(layout.home, 'no-program-files') }), PATH: `${shimFolder};${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')}` };
  const result = runPwsh(['-Command', script], env, { pwsh: path.join(pwshHome, 'pwsh.exe') });
  assert.equal(result.status, 0, result.output);
  assert.equal(path.resolve(result.output.trim()).toLowerCase(), path.resolve(realBash).toLowerCase());
});

test('the closing GitHub login step is asked for only when gh is signed out or git has no credential helper', { skip: noPwsh }, () => {
  const scenarios = [['signed in with a helper', '0', 'manager', true], ['signed out', '1', 'manager', false], ['signed in, no helper', '0', '', false]];
  for (const [label, ghExit, helper, expected] of scenarios) {
    const { status, output } = runApps(`gh-login-${expected}-${ghExit}-${helper.length}`, ['"done=" + (Test-GitHubLoginDone)'], {
      fakes: layout => {
        writeFakeProgram(layout, 'gh', [`exit /b ${ghExit}`]);
        writeFakeProgram(layout, 'git', helper ? [`echo ${helper}`] : ['exit /b 1']);
      },
    });
    assert.equal(status, 0, `${label}: ${output}`);
    assert.match(output, new RegExp(`^done=${expected ? 'True' : 'False'}$`, 'm'), label);
  }
});

test('Copy-TreeFile records the source hash once, counts, and compares lengths before hashing', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'copy-tree-file');
  const source = path.join(layout.home, 'source.txt');
  const target = path.join(layout.home, 'out', 'target.txt');
  fs.writeFileSync(source, 'one\n');
  const { status, output } = runApps('copy-tree-file', [
    '$record = [ordered]@{}',
    `Copy-TreeFile -SourcePath ${quotePwsh(source)} -TargetPath ${quotePwsh(target)} -Label t -Record $record -RecordKey first`,
    '$hash = $record["first"]', '"first=$hash"',
    `Copy-TreeFile -SourcePath ${quotePwsh(source)} -TargetPath ${quotePwsh(target)} -Label t -Record $record -RecordKey again`,
    '"same=$($record["again"] -eq $hash)"', `[IO.File]::WriteAllText(${quotePwsh(target)}, 'two\n')`,
    `Copy-TreeFile -SourcePath ${quotePwsh(source)} -TargetPath ${quotePwsh(target)} -Label t -Record $record -RecordKey third`,
    '"counts=$($Counts.created),$($Counts.replaced),$($Counts.unchanged)"',
    `"hashOfTarget=$((Get-FileHash -LiteralPath ${quotePwsh(target)} -Algorithm SHA256).Hash -eq $hash)"`,
    `"files=$((Get-ChildItem -LiteralPath ${quotePwsh(path.dirname(target))} -Name | Sort-Object) -join ',')"`,
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^first=[0-9A-F]{64}$/m);
  assert.match(output, /^same=True$/m);
  assert.match(output, /^counts=1,1,1$/m);
  assert.match(output, /^hashOfTarget=True$/m);
  assert.match(output, /^files=target\.txt,target\.txt\.bak-20260101-000000-000-1$/m);
});

test('a path put into a bash double-quoted hook command is escaped only where bash would read it as syntax', { skip: noPwsh }, () => {
  const { status, output } = runApps('bash-quote', [
    '"1=" + (ConvertTo-BashDoubleQuoted \'C:/Users/a$b/x\')', '"2=" + (ConvertTo-BashDoubleQuoted \'C:/a`b"c\')',
    '"3=" + (ConvertTo-BashDoubleQuoted \'C:\\Users\\GS\\bin\')', '"4=" + (ConvertTo-BashDoubleQuoted \'C:\\a\\$b\')',
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^1=C:\/Users\/a\\\$b\/x$/m);
  assert.match(output, /^2=C:\/a\\`b\\"c$/m);
  assert.match(output, /^3=C:\\Users\\GS\\bin$/m, 'a backslash before an ordinary character stays');
  assert.match(output, /^4=C:\\a\\\\\\\$b$/m, 'a backslash before a dollar sign is doubled, the dollar sign escaped');
});

test('the toolkit step passes setup.ps1\'s "toolkit changed" line on as a program change, and only that line', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'toolkit-marker');
  const quiet = path.join(layout.home, 'quiet-setup.ps1');
  const changed = path.join(layout.home, 'changed-setup.ps1');
  fs.writeFileSync(quiet, "'ok: git config --global core.longpaths \"true\" (when not set)'\n'setup complete'\n");
  fs.writeFileSync(changed, "'ok: winget install Pkg.A'\n'toolkit changed: programs, PATH or shell profiles'\n'setup complete'\n");
  const { status, output } = runApps('toolkit-marker', [
    'function Add-RegistryPathToSession { }',
    `Install-Toolkit -SetupScript ${quotePwsh(quiet)} -ToolIds @('git')`, '"after-quiet=$ProgramChanged"',
    `Install-Toolkit -SetupScript ${quotePwsh(changed)} -ToolIds @('git')`, '"after-changed=$ProgramChanged"',
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^after-quiet=False$/m);
  assert.match(output, /^after-changed=True$/m);
  assert.match(output, /^setup complete$/m, 'the toolkit output still reaches the log');
});

test('Write-Utf8LfFile replaces a file whole and leaves no temp file behind', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'atomic-write');
  const target = path.join(layout.home, 'data', 'a.json');
  const { status, output } = runApps('atomic-write', [
    `Write-Utf8LfFile ${quotePwsh(target)} "first\`r\`n"`, `Write-Utf8LfFile ${quotePwsh(target)} "second\`r\`n"`,
    `"files=$((Get-ChildItem -LiteralPath ${quotePwsh(path.dirname(target))} -Name) -join ',')"`, `"text=$([IO.File]::ReadAllText(${quotePwsh(target)}).Replace("\`n", '|'))"`,
  ]);
  assert.equal(status, 0, output);
  assert.match(output, /^files=a\.json$/m);
  assert.match(output, /^text=second\|$/m);
});

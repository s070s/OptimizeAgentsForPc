// PSScriptAnalyzer on the installer's PowerShell scripts and each client's rendered toolkit scripts, and the no-CI
// check (ported from both legacy bootstrap test sets). The analyzer only reads files, so it runs with this user's own
// environment: with a scratch USERPROFILE pwsh does not find the installed module.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PWSH_ARGS, REPO_DIR, SCRIPT_TIMEOUT_MS, newScratchRoot, pwshAvailable, quotePwsh, removeScratchRoot, runPwsh } from './helpers.mjs';

const CLIENTS = ['claude', 'opencode', 'copilot', 'codex'];
const INSTALLER_SCRIPTS = ['install.ps1', 'sync.ps1', 'uninstall.ps1', 'installer/common.ps1', 'installer/apps.ps1', 'installer/remove.ps1',
  ...CLIENTS.flatMap(client => [`clients/${client}/install.ps1`, `clients/${client}/sync.ps1`])];
const TOOLKIT_SCRIPTS = ['setup.ps1', 'inventory.ps1', 'shared.ps1'];

const analyzerAvailable = pwshAvailable && spawnSync('pwsh', [...PWSH_ARGS, '-Command',
  'if (Get-Module -ListAvailable PSScriptAnalyzer) { exit 0 } else { exit 3 }'], { timeout: SCRIPT_TIMEOUT_MS }).status === 0;

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

function renderToolkitScripts() {
  return CLIENTS.flatMap(client => {
    const outputDir = path.join(scratchRoot, `render-${client}`);
    const result = spawnSync(process.execPath, [path.join(REPO_DIR, 'tools', 'render.mjs'), client, outputDir], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    return TOOLKIT_SCRIPTS.map(name => path.join(outputDir, 'skills', 'fresh-pc-setup', 'scripts', name));
  });
}

test('PSScriptAnalyzer finds no warnings or errors in the installer scripts and the rendered toolkit scripts',
  { skip: analyzerAvailable ? false : 'PSScriptAnalyzer is not installed' }, () => {
    const files = [...INSTALLER_SCRIPTS.map(script => path.join(REPO_DIR, script)), ...renderToolkitScripts()];
    for (const file of files) assert.ok(fs.existsSync(file), `${file} is missing`);
    const command = `$ErrorActionPreference = 'Stop'; $results = @(foreach ($file in @(${files.map(quotePwsh).join(',')})) { Invoke-ScriptAnalyzer -Path $file -Severity Warning,Error }); `
      + "$results | ForEach-Object { \"$($_.ScriptName):$($_.Line) $($_.RuleName) $($_.Message)\" }; exit $results.Count";
    const result = runPwsh(['-Command', command], process.env);
    assert.equal(result.status, 0, result.output);
  });

test('the repo has no CI workflows: every check runs locally', () => {
  assert.ok(!fs.existsSync(path.join(REPO_DIR, '.github', 'workflows')), '.github/workflows must not come back');
});

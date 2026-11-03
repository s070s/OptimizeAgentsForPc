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
  'claude/skills/fresh-pc-setup/scripts/inventory.ps1'];
const RETIRED_DENY_RULES = ['Bash(git reset *)', 'Bash(git restore:*)', 'PowerShell(git restore *)'];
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

function runPwsh(args) {
  const env = { ...process.env, TEMP: tempDir, TMP: tempDir, CLAUDE_CONFIG_DIR: configDir };
  const result = spawnSync('pwsh', [...PWSH_ARGS, ...args], { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function runBootstrap() {
  return runPwsh(['-File', path.join(REPO_DIR, 'bootstrap.ps1'), '-ConfigDir', configDir, '-Set', 'Essentials',
    '-SkipToolkit', '-SkipPlugins']);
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
  const manifestPath = path.join(configDir, 'repo-files.json');
  assert.ok(fs.existsSync(manifestPath), 'the first run should have written repo-files.json');
  const retiredPath = path.join(configDir, ...RETIRED_REPO_FILE.split('/'));
  const content = '---\nname: retired-example\ndescription: "gone from the repo"\n---\n';
  fs.mkdirSync(path.dirname(retiredPath), { recursive: true });
  fs.writeFileSync(retiredPath, content);
  const manifest = readJson(manifestPath);
  // bootstrap.ps1 keys the manifest by the Windows relative path and stores Get-FileHash's upper-case SHA256
  manifest[RETIRED_REPO_FILE.split('/').join('\\')] = crypto.createHash('sha256').update(content).digest('hex').toUpperCase();
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const result = runBootstrap();
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(retiredPath), 'the retired file should be moved away');
  const backups = fs.readdirSync(path.dirname(retiredPath)).filter(name => name.startsWith('SKILL.md.bak-'));
  assert.equal(backups.length, 1, result.output);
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

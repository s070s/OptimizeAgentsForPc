// Shared set-up for the install.ps1 and sync.ps1 tests: scratch homes and runs of the scripts against them.
// Every run points HOME, USERPROFILE, APPDATA, LOCALAPPDATA, XDG_CONFIG_HOME, each client's config-dir variable, TEMP
// and TMP into a scratch folder and sets AGENTS_INSTALL_TEST=1, so install.ps1 refuses to write into the real user's
// folders even if a variable were missed. Scratch folders live under $AGENTS_TEST_SCRATCH_DIR when set, else under
// <tmp>/claude. A fake-bin folder comes first on PATH with stand-ins for claude and opencode.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const INSTALL = path.join(REPO_DIR, 'install.ps1');
export const SYNC = path.join(REPO_DIR, 'sync.ps1');
export const PWSH_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
// Only a hang guard: an uninstall of all four clients took over 6 minutes on a loaded 6-core PC (2026-11-25).
export const SCRIPT_TIMEOUT_MS = 10 * 60 * 1000;
const ANSI_CODES = /\x1b\[[0-9;]*m/g;
// claude: `plugin ... list --json` answers with empty JSON lists; opencode: a 2.x version.
const FAKE_PROGRAMS = {
  'claude.cmd': ['@echo off', 'echo []'],
  'opencode.cmd': ['@echo off', 'echo opencode v2.0.29'],
};

export const pwshAvailable = spawnSync('pwsh', [...PWSH_ARGS, '-Command', 'exit 0'], { timeout: SCRIPT_TIMEOUT_MS }).status === 0;
export const noPwsh = pwshAvailable ? false : 'pwsh is not installed';

export function newScratchRoot() {
  const base = process.env.AGENTS_TEST_SCRATCH_DIR || path.join(os.tmpdir(), 'claude');
  const root = path.join(base, `test-install-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function removeScratchRoot(root) {
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
}

// A scratch home with the folders each client and the installer use.
export function newHome(root, name) {
  const home = path.join(root, name);
  const layout = {
    home,
    claude: path.join(home, '.claude'),
    opencode: path.join(home, '.config', 'opencode'),
    copilot: path.join(home, '.copilot'),
    codex: path.join(home, '.codex'),
    agentsSkills: path.join(home, '.agents', 'skills'),
    localAppData: path.join(home, 'AppData', 'Local'),
    temp: path.join(home, 'tmp'),
    bin: path.join(home, 'fake-bin'),
  };
  layout.selection = path.join(layout.localAppData, 'OptimizeAgentsForPc', 'selection.json');
  for (const folder of [layout.home, layout.temp, layout.bin]) fs.mkdirSync(folder, { recursive: true });
  for (const [name, lines] of Object.entries(FAKE_PROGRAMS)) fs.writeFileSync(path.join(layout.bin, name), [...lines, ''].join('\r\n'));
  return layout;
}

// process.env without its PATH entry (Windows names it Path; two spellings in one env block are ambiguous).
function environmentWithoutPath() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
  return env;
}

export function scratchEnv(layout, extra = {}) {
  return {
    ...environmentWithoutPath(),
    HOME: layout.home,
    USERPROFILE: layout.home,
    APPDATA: path.join(layout.home, 'AppData', 'Roaming'),
    LOCALAPPDATA: layout.localAppData,
    XDG_CONFIG_HOME: path.join(layout.home, '.config'),
    CLAUDE_CONFIG_DIR: layout.claude,
    COPILOT_HOME: layout.copilot,
    CODEX_HOME: layout.codex,
    TEMP: layout.temp,
    TMP: layout.temp,
    AGENTS_INSTALL_TEST: '1',
    PATH: `${layout.bin};${process.env.PATH || process.env.Path || ''}`,
    // the machine rules list the optional tools found here, not on the host's PATH (installer/common.ps1)
    AGENTS_OPTIONAL_TOOL_PATH: layout.bin,
    ...extra,
  };
}

export function runPwsh(args, env, options = {}) {
  const result = spawnSync(options.pwsh || 'pwsh', [...PWSH_ARGS, ...args], { encoding: 'utf8', env, timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  // pwsh colours its error text where NO_COLOR is unset: drop the colour codes before matching messages
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}`.replace(ANSI_CODES, '') };
}

// install.ps1 with the scratch home; the toolkit, plugin and OpenCode Desktop steps are left out unless asked for.
export function runInstall(layout, args, { extraEnv = {}, keepSteps = false, pwsh } = {}) {
  const skips = keepSteps ? [] : ['-SkipToolkit', '-SkipPlugins', '-SkipApp'];
  return runPwsh(['-File', INSTALL, ...args, ...skips], scratchEnv(layout, extraEnv), { pwsh });
}

// Every file below a folder with its SHA-256, to tell whether a run changed anything.
export function fileHashes(directory) {
  const hashes = {};
  if (!fs.existsSync(directory)) return hashes;
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    hashes[path.relative(directory, filePath)] = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  }
  return hashes;
}

// Hashes of everything install.ps1 may write in a scratch home: each client's config dir and the selection folder
// (pwsh itself keeps a start-up cache under LOCALAPPDATA, which is left out).
export function installedHashes(layout) {
  return {
    claude: fileHashes(layout.claude),
    opencode: fileHashes(layout.opencode),
    copilot: fileHashes(layout.copilot),
    codex: fileHashes(layout.codex),
    agentsSkills: fileHashes(layout.agentsSkills),
    selection: fileHashes(path.dirname(layout.selection)),
  };
}

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^﻿/, ''));
}

export function writeJson(filePath, document) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(document, null, 2)}\n`);
}

// A rendered tree of the given files only (for -TreeDir runs): { relative path: text }.
export function writeTree(directory, files) {
  for (const [relative, text] of Object.entries(files)) {
    const filePath = path.join(directory, ...relative.split('/'));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text);
  }
  return directory;
}

export function quotePwsh(text) {
  return `'${text.replace(/'/g, "''")}'`;
}

// A stand-in program in the scratch home's fake-bin folder (first on PATH): a .cmd file with the given batch lines.
export function writeFakeProgram(layout, name, lines) {
  fs.writeFileSync(path.join(layout.bin, `${name}.cmd`), ['@echo off', ...lines, ''].join('\r\n'));
}

// A fake winget that logs its arguments to %FAKE_LOG%, writes the packages of %FAKE_WINGET_PACKAGES% (JSON objects,
// comma-separated) for `export`, and answers `install` with %FAKE_WINGET_INSTALL_EXIT% and %FAKE_WINGET_INSTALL_TEXT%,
// `list` with %FAKE_WINGET_LIST_EXIT%; %FAKE_WINGET_EXPORT_FAIL%=1 makes `export` fail without writing a file.
export function writeFakeWinget(layout) {
  writeFakeProgram(layout, 'winget', [
    'echo winget %* >> "%FAKE_LOG%"',
    'if /i "%1"=="export" goto export',
    'if /i "%1"=="install" goto install',
    'if /i "%1"=="list" exit /b %FAKE_WINGET_LIST_EXIT%',
    'exit /b 0',
    ':export',
    'if "%FAKE_WINGET_EXPORT_FAIL%"=="1" (echo export broke& exit /b 1)',
    '> "%~3" echo {"Sources":[{"Packages":[%FAKE_WINGET_PACKAGES%]}]}',
    'exit /b 0',
    ':install',
    'echo %FAKE_WINGET_INSTALL_TEXT%',
    'exit /b %FAKE_WINGET_INSTALL_EXIT%',
  ]);
}

export const wingetPackages = ids => ids.map(id => `{"PackageIdentifier":"${id}"}`).join(',');

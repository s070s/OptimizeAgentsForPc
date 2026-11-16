// Replays the Bash and PowerShell commands of this PC's Claude Code transcripts through two versions of the pre-bash
// hook (a git ref, default HEAD, and the working tree) and lists every command whose verdict changed. Run it after a
// pre-bash change, before committing: new blocks are likely false blocks of real work, new allows are weakened rules.
// Local only, never in CI: it reads the transcripts under <config dir>/projects (CLAUDE_CONFIG_DIR or ~/.claude). The
// working-tree hook is a scratch render of the claude client (tools/render.mjs).
//
// usage: node tools/replay-pre-bash.mjs [--base <git ref>] [--limit <n>]
// Exit 0 = no new blocks; 1 = new blocks, new timeouts (a hook run past its 10 s) or new errors (an exit code other
// than 0 and 2) found; 2 = bad arguments, the base hook could not be read, or it failed on some command.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, renderTo } from './render.mjs';

// A base ref's hook, as the Claude render installs it: core/hooks/cc/ with the Claude client.json and the ask list
// next to it (paths from the repo root; refs before the hooks moved to core/ are not supported).
const HOOK_SOURCE_DIR = 'core/hooks/cc';
const BASE_EXTRA_FILES = [
  ['clients/claude/files/hooks/cc/client.json', 'client.json'],
  ['core/policy/shell-policy.json', 'shell-policy.json'],
];
const CLIENT = 'claude';
const DEFAULT_LIMIT = 2000;
const CONCURRENCY = 4;
// the pre-bash timeout in clients/claude/files/settings.json
const HOOK_TIMEOUT_MS = 10000;
const SHOWN_COMMAND_CHARS = 200;
const SHOWN_REASON_CHARS = 160;
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

function parseArguments(argv) {
  const options = { base: 'HEAD', limit: DEFAULT_LIMIT };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--base' && argv[index + 1]) options.base = argv[++index];
    else if (arg === '--limit' && Number(argv[index + 1]) > 0) options.limit = Number(argv[++index]);
    else {
      console.error('usage: node tools/replay-pre-bash.mjs [--base <git ref>] [--limit <n>]');
      process.exit(2);
    }
  }
  return options;
}

function gitShow(ref, repoPath) {
  return execFileSync('git', ['-C', REPO_DIR, 'show', `${ref}:${repoPath}`], { encoding: 'utf8' });
}

// The base hook (with every module it requires, client.json and the ask list) written to a fresh temp folder.
function extractBaseHook(ref, folder) {
  // --full-tree: paths from the repo root, whatever the current folder
  const listing = execFileSync('git', ['-C', REPO_DIR, 'ls-tree', '--full-tree', '--name-only', ref, `${HOOK_SOURCE_DIR}/`], { encoding: 'utf8' });
  const files = listing.split('\n').filter(repoPath => repoPath.endsWith('.js')).map(repoPath => [repoPath, path.basename(repoPath)]);
  if (files.length === 0) throw new Error(`no ${HOOK_SOURCE_DIR}/*.js at ${ref}`);
  for (const [repoPath, fileName] of [...files, ...BASE_EXTRA_FILES]) {
    fs.writeFileSync(path.join(folder, fileName), gitShow(ref, repoPath));
  }
  return path.join(folder, 'pre-bash.js');
}

// Unique shell commands from the transcripts, newest transcript first.
function collectCommands(limit) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const projectsDir = path.join(configDir, 'projects');
  const seen = new Map();
  for (const project of fs.existsSync(projectsDir) ? fs.readdirSync(projectsDir) : []) {
    const folder = path.join(projectsDir, project);
    if (!fs.statSync(folder).isDirectory()) continue;
    for (const file of fs.readdirSync(folder).filter(name => name.endsWith('.jsonl'))) {
      const fullPath = path.join(folder, file);
      collectFromTranscript(fullPath, fs.statSync(fullPath).mtimeMs, seen);
    }
  }
  return [...seen.values()].sort((left, right) => right.time - left.time).slice(0, limit);
}

function collectFromTranscript(filePath, time, seen) {
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      const command = item?.input?.command;
      if (item?.type !== 'tool_use' || !SHELL_TOOLS.has(item.name) || typeof command !== 'string') continue;
      const key = `${item.name}\u0000${command}`;
      if (!seen.has(key) || seen.get(key).time < time) seen.set(key, { tool: item.name, command, time });
    }
  }
}

// One hook run: exit code, whether it asked, its first stderr line (the rule), and whether it ran out of the
// hook's timeout in settings.json (Claude Code then lets the command run).
function runHook(hookPath, tool, command) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [hookPath], { cwd: REPO_DIR, timeout: HOOK_TIMEOUT_MS });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', (code, signal) => resolve({ code, timedOut: signal !== null, asks: stdout.includes('"ask"'),
      reason: signal !== null ? `no verdict within ${HOOK_TIMEOUT_MS / 1000} s` : stderr.trim().split('\n')[0] || '' }));
    // a hook that exits before reading all of stdin closes the pipe: the write error is not a result
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: REPO_DIR, permission_mode: 'default' }));
  });
}

// Any exit code but 0 (allow or ask) and 2 (block) is an error: the hook crashed, and Claude Code lets the command run.
function verdict(result) {
  if (result.timedOut) return 'timeout';
  if (result.code === 2) return 'block';
  if (result.code !== 0) return 'error';
  return result.asks ? 'ask' : 'allow';
}

// The working tree's hook, as the claude render installs it, written to a fresh temp folder.
function renderCurrentHook(folder) {
  renderTo(CLIENT, folder);
  return path.join(folder, 'hooks', 'cc', 'pre-bash.js');
}

async function compareAll(cases, baseHook, currentHook) {
  const changes = { 'new blocks': [], 'new timeouts': [], 'new errors': [], 'new asks': [], 'new allows': [] };
  let baseErrors = 0;
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const current = cases[next++];
      const [before, after] = await Promise.all([runHook(baseHook, current.tool, current.command),
        runHook(currentHook, current.tool, current.command)]);
      const was = verdict(before);
      const now = verdict(after);
      if (was === 'error') baseErrors += 1;
      if (was === now) continue;
      const shown = `${current.tool} | ${current.command.replace(/\s+/g, ' ').slice(0, SHOWN_COMMAND_CHARS)}`;
      if (now === 'block') changes['new blocks'].push(`${shown}\n    -> ${after.reason.slice(0, SHOWN_REASON_CHARS)}`);
      else if (now === 'timeout') changes['new timeouts'].push(`${shown} (was ${was})`);
      else if (now === 'error') changes['new errors'].push(`${shown} (exit ${after.code}: ${after.reason.slice(0, SHOWN_REASON_CHARS)})`);
      else if (now === 'ask') changes['new asks'].push(`${shown} (was ${was})`);
      else changes['new allows'].push(`${shown} (was ${was}: ${before.reason.slice(0, SHOWN_REASON_CHARS)})`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { changes, baseErrors };
}

const options = parseArguments(process.argv.slice(2));
const tempFolder = path.join(os.tmpdir(), 'claude', `replay-${crypto.randomBytes(6).toString('hex')}`);
const baseFolder = path.join(tempFolder, 'base');
fs.mkdirSync(baseFolder, { recursive: true });
try {
  let baseHook;
  try {
    baseHook = extractBaseHook(options.base, baseFolder);
  } catch (error) {
    console.error(`cannot read the pre-bash hook at ${options.base}: ${error.message.split('\n')[0]}`);
    process.exitCode = 2;
  }
  if (baseHook) {
    const currentHook = renderCurrentHook(path.join(tempFolder, 'current'));
    const cases = collectCommands(options.limit);
    const { changes, baseErrors } = await compareAll(cases, baseHook, currentHook);
    console.log(`replayed ${cases.length} unique commands: ${options.base} hook vs working tree`);
    for (const [label, lines] of Object.entries(changes)) console.log(`\n${label.toUpperCase()} (${lines.length})${lines.length ? `:\n${lines.join('\n')}` : ''}`);
    const regressions = changes['new blocks'].length + changes['new timeouts'].length + changes['new errors'].length;
    process.exitCode = regressions > 0 ? 1 : 0;
    if (baseErrors > 0) {
      // a base that crashes makes every comparison with it meaningless
      console.error(`\nthe ${options.base} hook failed (exit code other than 0 and 2) on ${baseErrors} commands: see its hooks.log`);
      process.exitCode = 2;
    }
  }
} finally {
  fs.rmSync(tempFolder, { recursive: true, force: true });
}

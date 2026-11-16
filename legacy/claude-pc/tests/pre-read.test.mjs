// Checks that claude/hooks/cc/pre-read.js refuses a Read, Glob or Grep of another agent client's folders and files
// (client.json foreignRoots) and lets every other read through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readClient } from '../../../tests/core/pre-bash-cases.mjs';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TREE_DIR = path.join(REPO_DIR, 'claude');
const HOOK = path.join(TREE_DIR, 'hooks', 'cc', 'pre-read.js');
const CLIENT = readClient(TREE_DIR);
const HOOK_TIMEOUT_MS = 10000;
const REFUSAL = /^hook pre-read: .* belongs to another agent client\. Use: this client's own config dir/;
// another client's config dir below the home folder and its temp folder (the first such foreignRoots entries)
const FOREIGN_CONFIG = path.join(os.homedir(), ...CLIENT.foreignRoots.find(root => root.startsWith('~/')).slice(2).split('/'));
const FOREIGN_TEMP = path.join(os.tmpdir(), CLIENT.foreignRoots.find(root => root.startsWith('<temp>/')).slice('<temp>/'.length));
const forward = text => text.replace(/\\/g, '/');
// that config dir with its first name as * (.claude -> *, .config/opencode -> */opencode): the file tools' globs match
// dot-names
const FOREIGN_CONFIG_FIRST_GLOB = ['*', ...path.relative(os.homedir(), FOREIGN_CONFIG).split(path.sep).slice(1)].join('/');
// the folder above that config dir: a search there reads it, unless it is the home folder
const FOREIGN_CONFIG_PARENT = path.dirname(FOREIGN_CONFIG);

function runHook(toolName, toolInput, cwd = REPO_DIR) {
  const input = { tool_name: toolName, tool_input: toolInput, cwd };
  const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
  return { status: result.status, stderr: (result.stderr || '').trim() };
}

// [name, tool, tool_input, cwd or null, expected exit code]
const CASES = [
  ['Read of a file in another client\'s config dir', 'Read', { file_path: path.join(FOREIGN_CONFIG, 'settings.json') }, null, 2],
  ['Read with forward slashes', 'Read', { file_path: forward(path.join(FOREIGN_CONFIG, 'settings.json')) }, null, 2],
  ['Read of another client\'s temp folder', 'Read', { file_path: path.join(FOREIGN_TEMP, 'x.txt') }, null, 2],
  ['Read relative to a home working directory', 'Read', { file_path: path.relative(os.homedir(), path.join(FOREIGN_CONFIG, 'x')) }, os.homedir(), 2],
  ['Read through ..', 'Read', { file_path: [REPO_DIR, path.relative(REPO_DIR, FOREIGN_CONFIG), 'x'].join(path.sep) }, null, 2],
  ['Glob in another client\'s folder', 'Glob', { pattern: '**/*.json', path: FOREIGN_CONFIG }, null, 2],
  ['Glob whose pattern names the folder', 'Glob', { pattern: `${forward(FOREIGN_CONFIG).slice(0, -1)}*/**` }, null, 2],
  ['Grep in another client\'s folder', 'Grep', { pattern: 'x', path: FOREIGN_TEMP }, null, 2],
  ['Read of a project file', 'Read', { file_path: path.join(REPO_DIR, 'README.md') }, null, 0],
  ['Read of a relative project file', 'Read', { file_path: 'README.md' }, null, 0],
  ['Read of the own temp folder', 'Read', { file_path: path.join(os.tmpdir(), CLIENT.tempName, 'x.txt') }, null, 0],
  ['Read of a folder named like the root plus a suffix', 'Read', { file_path: `${FOREIGN_CONFIG}-old${path.sep}x` }, null, 0],
  ['Grep whose pattern is the folder\'s path (a pattern is text)', 'Grep', { pattern: forward(FOREIGN_CONFIG), path: REPO_DIR }, null, 0],
  ['Glob of project files', 'Glob', { pattern: '**/*.md' }, null, 0],
  ['Grep whose paths list names the folder', 'Grep', { pattern: 'x', paths: [FOREIGN_CONFIG] }, null, 2],
  ['Grep with the folder in a nested field', 'Grep', { pattern: 'x', options: { roots: [forward(FOREIGN_TEMP)] } }, null, 2],
  ['Grep in the folder that holds another client\'s temp folder', 'Grep', { pattern: 'x', path: path.dirname(FOREIGN_TEMP) }, null, 2],
  ['Grep in the folder above another client\'s config dir', 'Grep', { pattern: 'x', path: FOREIGN_CONFIG_PARENT }, null,
    FOREIGN_CONFIG_PARENT === os.homedir() ? 0 : 2],
  ['Glob whose * matches a dot-name folder', 'Glob', { pattern: `${FOREIGN_CONFIG_FIRST_GLOB}/settings.json`, path: os.homedir() }, null, 2],
  ['Grep in the home folder (a home-wide search is allowed)', 'Grep', { pattern: 'x', path: os.homedir() }, null, 0],
  ['Grep in the own temp folder', 'Grep', { pattern: 'x', path: path.join(os.tmpdir(), CLIENT.tempName) }, null, 0],
  ['Glob of project files one folder down', 'Glob', { pattern: '*/*.md', path: REPO_DIR }, null, 0],
];

for (const [name, tool, toolInput, cwd, expect] of CASES) {
  test(`${name} -> ${expect}`, () => {
    const result = runHook(tool, toolInput, cwd || REPO_DIR);
    assert.equal(result.status, expect, result.stderr || '(no stderr)');
    if (expect === 2) assert.match(result.stderr, REFUSAL);
  });
}

test('settings.json runs pre-read.js for Read, Glob and Grep', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'settings.json'), 'utf8'));
  const group = settings.hooks.PreToolUse.find(entry => entry.hooks.some(hook => hook.command.includes('pre-read.js')));
  assert.ok(group, 'no PreToolUse entry runs pre-read.js');
  assert.deepEqual(group.matcher.split('|').sort(), ['Glob', 'Grep', 'Read']);
});

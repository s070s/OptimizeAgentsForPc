// Checks that hooks/cc/post-edit-write.js runs prettier, eslint and biome on an edited file only when the project has
// that tool's config (walking up from the file to the repo root). The tools are stubs in the scratch repo's
// node_modules/.bin that leave a marker file. It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_CLIENTS, describeEachClient, hookEnvironment, makeScratchTemp } from '../support/rendered-clients.mjs';

const RUN_TIMEOUT_MS = 30000;
const TOOLS = ['prettier', 'eslint', 'biome'];

describeEachClient(ALL_CLIENTS, target => {
  const HOOK = path.join(target.treeDir, 'hooks', 'cc', 'post-edit-write.js');
  const HOOK_TEMP = makeScratchTemp('post-edit-write-temp');

  function writeStub(binFolder, name) {
    const marker = `ran-${name}.txt`;
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(binFolder, `${name}.cmd`), `@echo off\r\necho ran>>"%~dp0..\\..\\${marker}"\r\n`);
      return;
    }
    const stub = path.join(binFolder, name);
    fs.writeFileSync(stub, `#!/bin/sh\necho ran >> "$(dirname "$0")/../../${marker}"\n`);
    fs.chmodSync(stub, 0o755);
  }

  // A new git repo with the three stub tools, the given files, and src/deep/file.ts; returns the tools that ran after an edit of it.
  // options.outerFiles: files in the folder that holds the repo (above its root); options.lowerCaseDrive: the edited
  // path with a lower-case drive letter, as a client may send it (Windows only).
  function toolsRunAfterEdit(projectFiles, options = {}) {
    const outer = fs.mkdtempSync(path.join(HOOK_TEMP, 'outer-'));
    for (const [name, text] of Object.entries(options.outerFiles || {})) fs.writeFileSync(path.join(outer, name), text);
    const repo = path.join(outer, 'repo');
    fs.mkdirSync(repo);
    const init = spawnSync('git', ['init', '-q', repo], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(init.status, 0, init.stderr);
    const binFolder = path.join(repo, 'node_modules', '.bin');
    fs.mkdirSync(binFolder, { recursive: true });
    for (const name of TOOLS) writeStub(binFolder, name);
    const edited = path.join(repo, 'src', 'deep', 'file.ts');
    for (const [name, text] of Object.entries({ 'src/deep/file.ts': 'const x = 1;\n', ...projectFiles })) {
      fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      fs.writeFileSync(path.join(repo, name), text);
    }
    const sentPath = options.lowerCaseDrive && process.platform === 'win32' ? `${edited[0].toLowerCase()}${edited.slice(1)}` : edited;
    const input = JSON.stringify({ tool_input: { file_path: sentPath }, session_id: 'post-edit-test' });
    const result = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP), cwd: repo });
    assert.equal(result.status, 0, result.stderr);
    return TOOLS.filter(name => fs.existsSync(path.join(repo, `ran-${name}.txt`)));
  }

  test('post-edit-write runs no hoisted formatter in a project without any config', () => {
    assert.deepEqual(toolsRunAfterEdit({ 'package.json': '{"name":"x"}' }), []);
  });

  test('post-edit-write runs prettier for .prettierrc*, prettier.config.* or a prettier key in package.json, found above the file', () => {
    assert.deepEqual(toolsRunAfterEdit({ '.prettierrc.json': '{}' }), ['prettier']);
    assert.deepEqual(toolsRunAfterEdit({ 'prettier.config.js': 'module.exports = {};' }), ['prettier']);
    assert.deepEqual(toolsRunAfterEdit({ 'package.json': '{"name":"x","prettier":{"semi":false}}' }), ['prettier']);
    assert.deepEqual(toolsRunAfterEdit({ 'src/.prettierrc': '{}' }), ['prettier']);
  });

  test('post-edit-write runs eslint for eslint.config.* or .eslintrc*, and biome for biome.json(c) when eslint has no config', () => {
    assert.deepEqual(toolsRunAfterEdit({ 'eslint.config.js': 'module.exports = [];' }), ['eslint']);
    assert.deepEqual(toolsRunAfterEdit({ '.eslintrc.json': '{}' }), ['eslint']);
    assert.deepEqual(toolsRunAfterEdit({ 'biome.json': '{}' }), ['biome']);
    assert.deepEqual(toolsRunAfterEdit({ 'biome.jsonc': '{}' }), ['biome']);
    assert.deepEqual(toolsRunAfterEdit({ 'eslint.config.js': 'module.exports = [];', 'biome.json': '{}' }), ['eslint']);
  });

  test('post-edit-write runs eslint for an eslintConfig key in package.json', () => {
    assert.deepEqual(toolsRunAfterEdit({ 'package.json': '{"name":"x","eslintConfig":{"root":true}}' }), ['eslint']);
  });

  test('post-edit-write ignores a config above the repo root, also for a path with a lower-case drive letter', () => {
    const outerFiles = { '.prettierrc': '{}', '.eslintrc.json': '{}', 'biome.json': '{}' };
    assert.deepEqual(toolsRunAfterEdit({ 'package.json': '{"name":"x"}' }, { outerFiles }), []);
    assert.deepEqual(toolsRunAfterEdit({ 'package.json': '{"name":"x"}' }, { outerFiles, lowerCaseDrive: true }), []);
    assert.deepEqual(toolsRunAfterEdit({ '.prettierrc': '{}' }, { outerFiles, lowerCaseDrive: true }), ['prettier']);
  });
});

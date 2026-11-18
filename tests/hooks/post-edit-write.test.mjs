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

  function runHook(filePath, cwd) {
    const input = JSON.stringify({ tool_input: { file_path: filePath }, session_id: 'post-edit-test' });
    const result = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: hookEnvironment(HOOK_TEMP), cwd });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }

  function git(repo, args) {
    const result = spawnSync('git', ['-C', repo, '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, result.stderr);
  }

  // A repo whose docs/ files are committed with CRLF (core.autocrlf off in the repo, so the index keeps CRLF).
  function crlfRepo(attributes) {
    const repo = fs.mkdtempSync(path.join(HOOK_TEMP, 'eol-'));
    git(repo, ['init', '-q']);
    git(repo, ['config', 'core.autocrlf', 'false']);
    fs.mkdirSync(path.join(repo, 'docs'));
    fs.writeFileSync(path.join(repo, 'docs', 'a.md'), 'one\r\ntwo\r\n');
    fs.writeFileSync(path.join(repo, 'docs', 'b.md'), 'three\r\n');
    if (attributes) fs.writeFileSync(path.join(repo, '.gitattributes'), attributes);
    git(repo, ['add', '.']);
    git(repo, ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', 'init']);
    return repo;
  }

  test('post-edit-write gives a new LF file the CRLF of its folder\'s tracked files; tracked files and attributes decide for themselves', () => {
    const repo = crlfRepo();
    const fresh = path.join(repo, 'docs', 'new.md');
    fs.writeFileSync(fresh, 'x\ny\n');
    runHook(fresh, repo);
    assert.equal(fs.readFileSync(fresh, 'utf8'), 'x\r\ny\r\n');
    // a byte that is no UTF-8 (Windows-1252 é) stays as it is
    const latin = path.join(repo, 'docs', 'latin.md');
    fs.writeFileSync(latin, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    runHook(latin, repo);
    assert.deepEqual([...fs.readFileSync(latin)], [0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]);
    // a shell script, a #! file and a file of another extension than the CRLF neighbours keep LF
    for (const [name, text] of [['build.sh', 'echo x\n'], ['run.md', '#!/usr/bin/env node\nx\n'], ['notes.txt', 'x\n']]) {
      const file = path.join(repo, 'docs', name);
      fs.writeFileSync(file, text);
      runHook(file, repo);
      assert.equal(fs.readFileSync(file, 'utf8'), text, name);
    }
    // a tracked file keeps what it has
    fs.writeFileSync(path.join(repo, 'docs', 'a.md'), 'lf\n');
    runHook(path.join(repo, 'docs', 'a.md'), repo);
    assert.equal(fs.readFileSync(path.join(repo, 'docs', 'a.md'), 'utf8'), 'lf\n');
    // an eol attribute already decides
    const withAttributes = crlfRepo('*.md eol=lf\n');
    const attributed = path.join(withAttributes, 'docs', 'new.md');
    fs.writeFileSync(attributed, 'x\n');
    runHook(attributed, withAttributes);
    assert.equal(fs.readFileSync(attributed, 'utf8'), 'x\n');
  });

  test('post-edit-write notes a wip.md that grew into a log; a short one gets no note', () => {
    const memory = path.join(fs.mkdtempSync(path.join(HOOK_TEMP, 'wip-')), 'memory');
    fs.mkdirSync(memory);
    const wip = path.join(memory, 'wip.md');
    fs.writeFileSync(wip, '| Task | State |\n|---|---|\n| T1 | building |\n');
    assert.equal(runHook(wip, memory), '');
    fs.writeFileSync(wip, `| Task | State |\n|---|---|\n| T1 | ${'long note '.repeat(60)} |\n`);
    const note = JSON.parse(runHook(wip, memory)).hookSpecificOutput.additionalContext;
    assert.match(note, /^wip\.md is \d+ KB with 1 line\(s\) over 400 characters: keep only the in-flight table/);
  });
});

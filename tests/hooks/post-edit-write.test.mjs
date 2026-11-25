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

  const WRITE = { content: 'written' };

  // toolInput: the fields besides file_path; a file the call creates carries its content (a Write, also a patch's Add File) or old_string '' (an Edit that creates the file)
  function runHook(filePath, cwd, toolInput = {}) {
    const input = JSON.stringify({ tool_input: { file_path: filePath, ...toolInput }, session_id: 'post-edit-test' });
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
    runHook(fresh, repo, WRITE);
    assert.equal(fs.readFileSync(fresh, 'utf8'), 'x\r\ny\r\n');
    // a byte that is no UTF-8 (Windows-1252 é) stays as it is
    const latin = path.join(repo, 'docs', 'latin.md');
    fs.writeFileSync(latin, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    runHook(latin, repo, WRITE);
    assert.deepEqual([...fs.readFileSync(latin)], [0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]);
    // a shell script, a #! file and a file of another extension than the CRLF neighbours keep LF
    for (const [name, text] of [['build.sh', 'echo x\n'], ['run.md', '#!/usr/bin/env node\nx\n'], ['notes.txt', 'x\n']]) {
      const file = path.join(repo, 'docs', name);
      fs.writeFileSync(file, text);
      runHook(file, repo, WRITE);
      assert.equal(fs.readFileSync(file, 'utf8'), text, name);
    }
    // a tracked file keeps what it has
    fs.writeFileSync(path.join(repo, 'docs', 'a.md'), 'lf\n');
    runHook(path.join(repo, 'docs', 'a.md'), repo, WRITE);
    assert.equal(fs.readFileSync(path.join(repo, 'docs', 'a.md'), 'utf8'), 'lf\n');
    // an Edit (no content, old_string not empty) creates no file, so its file keeps LF
    const edited = path.join(repo, 'docs', 'edited.md');
    fs.writeFileSync(edited, 'x\n');
    runHook(edited, repo, { old_string: 'x', new_string: 'y' });
    assert.equal(fs.readFileSync(edited, 'utf8'), 'x\n');
    // an Edit with old_string '' (creates the file) does
    runHook(edited, repo, { old_string: '', new_string: 'x\n' });
    assert.equal(fs.readFileSync(edited, 'utf8'), 'x\r\n');
    // an eol attribute already decides
    const withAttributes = crlfRepo('*.md eol=lf\n');
    const attributed = path.join(withAttributes, 'docs', 'new.md');
    fs.writeFileSync(attributed, 'x\n');
    runHook(attributed, withAttributes, WRITE);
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

  // Fake tools first on PATH: each logs its arguments to calls-<name>.txt beside it and prints the given lines.
  // logCalls false for pwsh: its arguments hold a script that a .cmd file cannot echo safely.
  function writeFakeTool(folder, name, { output = [], exitCode = 0, logCalls = true } = {}) {
    if (process.platform === 'win32') {
      const echoes = output.map(line => `echo ${line}`).join('\r\n');
      const logLine = logCalls ? `echo %*>>"%~dp0calls-${name}.txt"\r\n` : '';
      fs.writeFileSync(path.join(folder, `${name}.cmd`), `@echo off\r\n${logLine}${echoes}\r\nexit /b ${exitCode}\r\n`);
      return;
    }
    const echoes = output.map(line => `echo '${line}'`).join('\n');
    const logLine = logCalls ? 'echo "$@" >> "$(dirname "$0")/calls-' + name + '.txt"\n' : '';
    const stub = path.join(folder, name);
    fs.writeFileSync(stub, `#!/bin/sh\n${logLine}${echoes}\nexit ${exitCode}\n`);
    fs.chmodSync(stub, 0o755);
  }

  const callsOf = (folder, name) => {
    const log = path.join(folder, `calls-${name}.txt`);
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  };

  // A repo holding the given files, and a tools folder with the given fake tools on PATH. edit() runs the hook on a file.
  function projectWithFakeTools(projectFiles, tools) {
    const repo = fs.mkdtempSync(path.join(HOOK_TEMP, 'fake-'));
    assert.equal(spawnSync('git', ['init', '-q', repo], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS }).status, 0);
    const toolsFolder = path.join(repo, 'fake-tools');
    fs.mkdirSync(toolsFolder);
    for (const [name, options] of Object.entries(tools)) writeFakeTool(toolsFolder, name, options);
    for (const [name, text] of Object.entries(projectFiles)) {
      fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      fs.writeFileSync(path.join(repo, name), text);
    }
    const edit = (file, sessionId = 'fake-tools-test') => {
      const input = JSON.stringify({ tool_input: { file_path: path.join(repo, file), old_string: 'a', new_string: 'b' }, session_id: sessionId });
      const environment = hookEnvironment(HOOK_TEMP, { PATH: `${toolsFolder}${path.delimiter}${process.env.PATH}` });
      return spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: environment, cwd: repo });
    };
    return { repo, toolsFolder, edit };
  }

  const contextOf = result => (result.stdout.trim() === '' ? '' : JSON.parse(result.stdout).hookSpecificOutput.additionalContext);

  test('post-edit-write runs ruff on a .py file only when the project configures ruff (ruff.toml, .ruff.toml or [tool.ruff])', () => {
    const cases = [
      [{ 'pyproject.toml': '[project]\nname = "x"\n' }, 0],
      [{ 'pyproject.toml': '[tool.black]\nline-length = 100\n' }, 0],
      [{ 'ruff.toml': 'line-length = 100\n' }, 2],
      [{ '.ruff.toml': 'line-length = 100\n' }, 2],
      [{ 'pyproject.toml': '[tool.ruff]\nline-length = 100\n' }, 2],
      [{ 'pyproject.toml': '[tool.ruff.lint]\nselect = ["E"]\n' }, 2],
    ];
    for (const [files, expectedCalls] of cases) {
      const project = projectWithFakeTools({ 'src/a.py': 'x = 1\n', ...files }, { ruff: {} });
      const result = project.edit('src/a.py');
      assert.equal(result.status, 0, result.stderr);
      const calls = callsOf(project.toolsFolder, 'ruff');
      assert.equal(calls.length, expectedCalls, JSON.stringify(files));
      if (expectedCalls > 0) {
        assert.match(calls[0], /^format /);
        assert.match(calls[1], /^check --fix /);
      }
    }
  });

  test('post-edit-write runs rustfmt on .rs and gofmt -w on .go files', () => {
    const project = projectWithFakeTools({ 'src/a.rs': 'fn main() {}\n', 'src/a.go': 'package a\n' }, { rustfmt: {}, gofmt: {} });
    assert.equal(project.edit('src/a.rs').status, 0);
    assert.equal(project.edit('src/a.go').status, 0);
    assert.match(callsOf(project.toolsFolder, 'rustfmt').join('\n'), /a\.rs/);
    assert.match(callsOf(project.toolsFolder, 'gofmt').join('\n'), /^-w .*a\.go/);
  });

  test('post-edit-write shows the first 20 findings of PSScriptAnalyzer with the count of the rest, and sends none of them twice', () => {
    const findings = Array.from({ length: 25 }, (unused, index) => `Warning line ${index + 1} PSAvoidUsingPositionalParameters: finding number ${index}`);
    const project = projectWithFakeTools({ 'tool.ps1': 'Write-Output 1\n' }, { pwsh: { output: findings, logCalls: false } });
    const first = project.edit('tool.ps1', 'ps-findings');
    assert.equal(first.status, 0, first.stderr);
    const context = contextOf(first);
    assert.match(context, /^PSScriptAnalyzer findings in .*tool\.ps1 \(information; may predate this edit\):\n/);
    assert.equal(context.split('\n').filter(line => line.startsWith('Warning')).length, 20);
    assert.match(context, /\n\(\+5 more\)$/);
    // the same findings again (the lines moved): nothing is sent
    const second = project.edit('tool.ps1', 'ps-findings');
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.trim(), '');
    // another session sees them again
    assert.match(contextOf(project.edit('tool.ps1', 'ps-findings-other')), /finding number 0/);
    // a new finding comes alone, with the count of the unchanged ones
    writeFakeTool(project.toolsFolder, 'pwsh', { output: [...findings, 'Warning line 30 PSAvoidUsingCmdletAliases: a new finding'], logCalls: false });
    const third = contextOf(project.edit('tool.ps1', 'ps-findings'));
    assert.match(third, /a new finding\n\(25 earlier findings unchanged\)$/);
    assert.doesNotMatch(third, /finding number/);
  });

  test('post-edit-write sends the findings of a lint step that exits 1 as context; a formatter that fails, or a lint step that crashes, exits 2', () => {
    const lintFiles = { 'eslint.config.js': 'module.exports = [];\n', 'src/a.js': 'a\n' };
    const project = projectWithFakeTools(lintFiles, {});
    const binFolder = path.join(project.repo, 'node_modules', '.bin');
    fs.mkdirSync(binFolder, { recursive: true });
    writeFakeTool(binFolder, 'eslint', { output: ['3:1 error no-undef x is not defined'], exitCode: 1 });
    const found = project.edit('src/a.js', 'lint-findings');
    assert.equal(found.status, 0, found.stderr);
    assert.match(contextOf(found), /^eslint\S* findings in .*a\.js \(information; may predate this edit\):\n3:1 error no-undef x is not defined$/);
    assert.equal(project.edit('src/a.js', 'lint-findings').stdout.trim(), '', 'the same finding is not sent again');
    writeFakeTool(binFolder, 'eslint', { output: ['config is broken'], exitCode: 2 });
    const crashed = project.edit('src/a.js', 'lint-crash');
    assert.equal(crashed.status, 2);
    assert.match(crashed.stderr, /eslint\S* failed on .*a\.js \(exit 2\):\nconfig is broken/);
    // a formatter's exit 1 stays a failure
    const formatted = projectWithFakeTools({ '.prettierrc': '{}\n', 'a.md': 'a\n' }, {});
    const formatterBin = path.join(formatted.repo, 'node_modules', '.bin');
    fs.mkdirSync(formatterBin, { recursive: true });
    writeFakeTool(formatterBin, 'prettier', { output: ['syntax problem'], exitCode: 1 });
    const failed = formatted.edit('a.md');
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /prettier\S* failed on .*a\.md \(exit 1\):\nsyntax problem/);
  });
});

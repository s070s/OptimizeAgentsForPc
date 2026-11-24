// Tests of the parity checker (skill re-verify) and the workspace script (skill re-start): both are bundled
// standard-library Python scripts, run the same way as in re-scripts.test.mjs, in temp folders only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { renderTo } from '../../tools/render.mjs';
import { SCRATCH_BASE } from '../support/rendered-clients.mjs';

// The scripts name the client's temp folder through a {{agents:temp-name}} slot, so they run from the claude render
// (their work folders are <temp>/claude/re), not from core/.
const SKILLS_DIR = path.join(SCRATCH_BASE, `test-re-verify-render-${crypto.randomBytes(6).toString('hex')}`, 'skills');
renderTo('claude', path.dirname(SKILLS_DIR));
after(() => fs.rmSync(path.dirname(SKILLS_DIR), { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));
const PARITY_SCRIPT = path.join(SKILLS_DIR, 're-verify', 'scripts', 'parity.py');
const WORKSPACE_SCRIPT = path.join(SKILLS_DIR, 're-start', 'scripts', 're_workspace.py');
const SCRIPT_TIMEOUT_MS = 120000;
const EXIT_MATCH = 0;
const EXIT_DIFFERENT = 1;
const EXIT_CANNOT = 2;

const UV_AVAILABLE = spawnSync('uv', ['--version'], { encoding: 'utf8', shell: false }).status === 0;
const PYTHON_AVAILABLE = UV_AVAILABLE && spawnSync('uv', ['python', 'find'], { encoding: 'utf8', shell: false, timeout: SCRIPT_TIMEOUT_MS }).status === 0;
const SKIP_REASON = PYTHON_AVAILABLE ? false : UV_AVAILABLE ? 'uv finds no Python on this PC (it would download one)' : 'uv is not installed (toolkit essential)';
// The programs under test are tiny Python scripts run by the same interpreter the scripts use.
const PYTHON_FOR_CASES = process.platform === 'win32' ? 'python' : 'python3';
const PYTHON_CASES_AVAILABLE = spawnSync(PYTHON_FOR_CASES, ['--version'], { encoding: 'utf8', shell: false }).status === 0;

function makeTempDir() {
  return fs.mkdtempSync(path.join(SCRATCH_BASE, 'test-re-verify-'));
}

function runScript(scriptPath, args, { cwd, env } = {}) {
  const result = spawnSync('uv', ['run', '--no-project', 'python', '-I', scriptPath, ...args], {
    encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS, cwd, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env },
  });
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function writeFile(directory, name, content) {
  const filePath = path.join(directory, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return filePath;
}

test('parity bytes: equal files, a different byte with offset, a prefix', { skip: SKIP_REASON }, () => {
  const dir = makeTempDir();
  const first = writeFile(dir, 'a.bin', Buffer.from([1, 2, 3, 4, 5]));
  const same = writeFile(dir, 'same.bin', Buffer.from([1, 2, 3, 4, 5]));
  const other = writeFile(dir, 'b.bin', Buffer.from([1, 2, 3, 9, 5]));
  const prefix = writeFile(dir, 'c.bin', Buffer.from([1, 2, 3]));
  assert.equal(runScript(PARITY_SCRIPT, ['bytes', first, same]).code, EXIT_MATCH);
  const different = runScript(PARITY_SCRIPT, ['bytes', first, other]);
  assert.equal(different.code, EXIT_DIFFERENT);
  assert.match(different.stdout, /offset 3 \(0x3\)/);
  assert.match(different.stdout, /01 02 03 04 05/);
  assert.match(different.stdout, /01 02 03 09 05/);
  const shorter = runScript(PARITY_SCRIPT, ['bytes', first, prefix]);
  assert.equal(shorter.code, EXIT_DIFFERENT);
  assert.match(shorter.stdout, /prefix/);
  assert.equal(runScript(PARITY_SCRIPT, ['bytes', first, path.join(dir, 'missing.bin')]).code, EXIT_CANNOT);
});

test('parity tree: missing, extra and different files; equal folders match', { skip: SKIP_REASON }, () => {
  const dir = makeTempDir();
  writeFile(dir, 'a/same.txt', 'x');
  writeFile(dir, 'a/sub/only-a.txt', 'a');
  writeFile(dir, 'a/changed.txt', 'one');
  writeFile(dir, 'b/same.txt', 'x');
  writeFile(dir, 'b/only-b.txt', 'b');
  writeFile(dir, 'b/changed.txt', 'two');
  const result = runScript(PARITY_SCRIPT, ['tree', path.join(dir, 'a'), path.join(dir, 'b')]);
  assert.equal(result.code, EXIT_DIFFERENT);
  assert.match(result.stdout, /missing in B: sub\/only-a\.txt/);
  assert.match(result.stdout, /extra in B: only-b\.txt/);
  assert.match(result.stdout, /different: changed\.txt/);
  assert.doesNotMatch(result.stdout, /same\.txt/);
  writeFile(dir, 'c/same.txt', 'x');
  writeFile(dir, 'd/same.txt', 'x');
  assert.equal(runScript(PARITY_SCRIPT, ['tree', path.join(dir, 'c'), path.join(dir, 'd')]).code, EXIT_MATCH);
});

function makeRunFixture(dir, { originalSource, rebuiltSource, cases, tolerance, timeout }) {
  const original = writeFile(dir, 'original.py', originalSource);
  const rebuilt = writeFile(dir, 'rebuilt.py', rebuiltSource);
  return writeFile(dir, 'cases.json', JSON.stringify({
    original: [PYTHON_FOR_CASES, original], rebuilt: [PYTHON_FOR_CASES, rebuilt], cases, tolerance, timeout,
  }));
}

const ECHO_PROGRAM = (factor) => [
  'import sys',
  'value = float(sys.argv[1])',
  `print("result", value * ${factor})`,
  'open("out.txt", "w").write("total=%s" % (value * 2))',
  'sys.exit(3 if value < 0 else 0)',
].join('\n');

test('parity run: equal programs match, a different exit code, stdout and file differ', { skip: SKIP_REASON || !PYTHON_CASES_AVAILABLE && 'no python on PATH for the cases' }, () => {
  const dir = makeTempDir();
  const cases = [{ name: 'positive', args: ['2'], outputs: ['out.txt'] }, { name: 'negative', args: ['-1'], outputs: ['out.txt'] }];
  const same = makeRunFixture(dir, { originalSource: ECHO_PROGRAM(3), rebuiltSource: ECHO_PROGRAM(3), cases });
  const match = runScript(PARITY_SCRIPT, ['run', same]);
  assert.equal(match.code, EXIT_MATCH, match.stdout + match.stderr);
  assert.match(match.stdout, /2 of 2 cases match/);

  const changed = [
    'import sys', 'value = float(sys.argv[1])', 'print("result", value * 4)',
    'open("out.txt", "w").write("total=%s" % (value * 3))', 'sys.exit(0)',
  ].join('\n');
  const dir2 = makeTempDir();
  const different = makeRunFixture(dir2, { originalSource: ECHO_PROGRAM(3), rebuiltSource: changed, cases });
  const mismatch = runScript(PARITY_SCRIPT, ['run', different]);
  assert.equal(mismatch.code, EXIT_DIFFERENT);
  assert.match(mismatch.stdout, /FAIL negative/);
  assert.match(mismatch.stdout, /exit code 3 vs 0/);
  assert.match(mismatch.stdout, /stdout differs/);
  assert.match(mismatch.stdout, /file out\.txt differs/);
});

test('parity run: numbers inside the tolerance match, outside differ; stdin and input files reach both programs', { skip: SKIP_REASON || !PYTHON_CASES_AVAILABLE && 'no python on PATH for the cases' }, () => {
  const original = 'import sys\nprint("x =", 1.0000001, open("in.txt").read().strip(), sys.stdin.read().strip())';
  const rebuilt = 'import sys\nprint("x =", 1.0000002, open("in.txt").read().strip(), sys.stdin.read().strip())';
  const cases = [{ name: 'numbers', stdin: 'abc', files: { 'in.txt': 'data' } }];
  const dir = makeTempDir();
  const loose = makeRunFixture(dir, { originalSource: original, rebuiltSource: rebuilt, cases, tolerance: 1e-3 });
  assert.equal(runScript(PARITY_SCRIPT, ['run', loose]).code, EXIT_MATCH);
  const strict = runScript(PARITY_SCRIPT, ['run', loose, '--tolerance', '1e-12']);
  assert.equal(strict.code, EXIT_DIFFERENT);
  assert.match(strict.stdout, /stdout differs/);
  const words = makeTempDir();
  const wordCases = makeRunFixture(words, {
    originalSource: 'print("hello 1.0")', rebuiltSource: 'print("jello 1.0")', cases: [{ name: 'words' }], tolerance: 1,
  });
  assert.equal(runScript(PARITY_SCRIPT, ['run', wordCases]).code, EXIT_DIFFERENT);
});

test('parity run: a per-case timeout fails the case, and matches only when both time out', { skip: SKIP_REASON || !PYTHON_CASES_AVAILABLE && 'no python on PATH for the cases' }, () => {
  const sleeper = 'import time\ntime.sleep(30)';
  const quick = 'print("done")';
  const dir = makeTempDir();
  const cases = [{ name: 'slow-rebuilt', timeout: 1 }];
  const onlyRebuilt = makeRunFixture(dir, { originalSource: quick, rebuiltSource: sleeper, cases });
  const result = runScript(PARITY_SCRIPT, ['run', onlyRebuilt]);
  assert.equal(result.code, EXIT_DIFFERENT);
  assert.match(result.stdout, /timeout in the rebuilt only/);
  const dir2 = makeTempDir();
  const both = makeRunFixture(dir2, { originalSource: sleeper, rebuiltSource: sleeper, cases });
  assert.equal(runScript(PARITY_SCRIPT, ['run', both]).code, EXIT_MATCH);
});

test('parity --parity writes and replaces one row of PARITY.md; funcs without rizin exits 2 with a message', { skip: SKIP_REASON }, () => {
  const dir = makeTempDir();
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const first = writeFile(dir, 'a.bin', 'abc');
  const other = writeFile(dir, 'b.bin', 'abd');
  const same = writeFile(dir, 'c.bin', 'abc');
  const parityFile = path.join(repo, '.agents', 'project', 're', 'PARITY.md');
  const failing = runScript(PARITY_SCRIPT, ['bytes', first, other, '--parity', 'FR-001', '--item', 'header bytes', '--repo', repo]);
  assert.equal(failing.code, EXIT_DIFFERENT);
  assert.match(fs.readFileSync(parityFile, 'utf8'), /\| FR-001 \| header bytes \| red \|/);
  runScript(PARITY_SCRIPT, ['bytes', first, same, '--parity', 'FR-002', '--repo', repo]);
  const fixed = runScript(PARITY_SCRIPT, ['bytes', first, same, '--parity', 'FR-001', '--item', 'header bytes', '--evidence', 'bytes equal', '--repo', repo]);
  assert.equal(fixed.code, EXIT_MATCH);
  const text = fs.readFileSync(parityFile, 'utf8');
  assert.equal(text.match(/\| FR-001 \|/g).length, 1);
  assert.match(text, /\| FR-001 \| header bytes \| green \| bytes equal \|/);
  assert.match(text, /\| FR-002 \|/);
  if (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['rz-diff'], { shell: false }).status !== 0) {
    const funcs = runScript(PARITY_SCRIPT, ['funcs', first, same]);
    assert.equal(funcs.code, EXIT_CANNOT);
    assert.match(funcs.stdout, /rz-diff not found/);
  }
});

// A fake rz-diff first on PATH: prints the given text and exits with the given code.
function makeFakeRzDiff(dir, { output, code = 0 }) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  writeFile(bin, 'output.json', output);
  if (process.platform === 'win32') {
    writeFile(bin, 'rz-diff.cmd', `@echo off\r\ntype "%~dp0output.json"\r\nexit /b ${code}\r\n`);
  } else {
    const script = writeFile(bin, 'rz-diff', `#!/bin/sh\ncat "$(dirname "$0")/output.json"\nexit ${code}\n`);
    fs.chmodSync(script, 0o755);
  }
  return { PATH: bin + path.delimiter + process.env.PATH };
}

test('parity funcs: rz-diff exit 0 is not a match; only all similarities 1.0 match', { skip: SKIP_REASON }, () => {
  const dir = makeTempDir();
  const first = writeFile(dir, 'a.bin', 'a');
  const second = writeFile(dir, 'b.bin', 'b');
  let counter = 0;
  const run = (output, extra = [], code = 0) => runScript(PARITY_SCRIPT, ['funcs', first, second, ...extra],
    { env: makeFakeRzDiff(path.join(dir, `fake-${counter++}`), { output, code }) });
  const differing = JSON.stringify([{ name: 'main', similarity: 1.0 }, { name: 'helper', similarity: 0.5 }]);
  const differs = run(differing);
  assert.equal(differs.code, EXIT_DIFFERENT, differs.stdout + differs.stderr);
  assert.match(differs.stdout, /helper: similarity 0\.5/);
  assert.equal(run(JSON.stringify([{ name: 'main', similarity: 1.0 }, { name: 'extra', type: 'new' }])).code, EXIT_DIFFERENT);
  const same = JSON.stringify([{ name: 'main', similarity: 1.0 }, { name: 'helper', similarity: 1 }]);
  assert.equal(run(same).code, EXIT_MATCH);
  assert.equal(run(differing, ['--function', 'main']).code, EXIT_MATCH);
  assert.equal(run(differing, ['--function', 'helper']).code, EXIT_DIFFERENT);
  assert.equal(run(differing, ['--function', 'nope']).code, EXIT_DIFFERENT);
  assert.equal(run('not json').code, EXIT_CANNOT);
  assert.equal(run('{"something":"else"}').code, EXIT_CANNOT);
  assert.equal(run('[{"name":"main"}]').code, EXIT_CANNOT);
  assert.equal(run('[]').code, EXIT_CANNOT);
  assert.equal(run(same, [], 1).code, EXIT_CANNOT);
  // an object with another non-empty list may hide unmatched functions: cannot check, never a match
  assert.equal(run(JSON.stringify({ functions: [{ name: 'main', similarity: 1 }], added: [{ name: 'x' }] })).code, EXIT_CANNOT);
});

test('parity run: a case file or output name that leaves the work folder is refused; work folders live under <temp>/claude/re', { skip: SKIP_REASON || !PYTHON_CASES_AVAILABLE && 'no python on PATH for the cases' }, () => {
  const dir = makeTempDir();
  const program = 'print("same")';
  const tempHome = path.join(dir, 'tmp');
  fs.mkdirSync(tempHome);
  const env = { TEMP: tempHome, TMP: tempHome, TMPDIR: tempHome };
  const escapeTarget = path.join(dir, 'escaped.txt');
  for (const cases of [
    [{ name: 'dotdot', files: { '../escaped.txt': 'x' } }],
    [{ name: 'absolute', files: { [escapeTarget]: 'x' } }],
    [{ name: 'output', outputs: ['../../escaped.txt'] }],
  ]) {
    const result = runScript(PARITY_SCRIPT, ['run', makeRunFixture(makeTempDir(), { originalSource: program, rebuiltSource: program, cases })], { env });
    assert.equal(result.code, EXIT_CANNOT, result.stdout + result.stderr);
    assert.match(result.stderr, /cannot check: case file name/);
  }
  assert.ok(!fs.existsSync(escapeTarget));
  // a badly formed case (files as a list, a content of null) is "cannot check", not "different"
  for (const cases of [[{ name: 'list', files: ['x'] }], [{ name: 'null', files: { 'in.txt': null } }]]) {
    const result = runScript(PARITY_SCRIPT, ['run', makeRunFixture(makeTempDir(), { originalSource: program, rebuiltSource: program, cases })], { env });
    assert.equal(result.code, EXIT_CANNOT, result.stdout + result.stderr);
  }
  const ok = runScript(PARITY_SCRIPT, ['run', makeRunFixture(makeTempDir(), { originalSource: program, rebuiltSource: program, cases: [{ name: 'ok', files: { 'sub/in.txt': 'x' } }] })], { env });
  assert.equal(ok.code, EXIT_MATCH, ok.stderr);
  assert.ok(fs.statSync(path.join(tempHome, 'claude', 're')).isDirectory(), 'work folders are created under <temp>/claude/re');
  assert.deepEqual(fs.readdirSync(path.join(tempHome, 'claude', 're')), [], 'and removed afterwards');
});

test('re_workspace init: a target outside the repo adds no pattern; inside, the pattern is rooted and escaped', { skip: SKIP_REASON }, () => {
  const dir = makeTempDir();
  const repo = path.join(dir, 'repo');
  const tempHome = path.join(dir, 'tmp');
  fs.mkdirSync(repo);
  fs.mkdirSync(tempHome);
  const env = { TEMP: tempHome, TMP: tempHome, TMPDIR: tempHome };
  const outside = writeFile(dir, 'data', 'x');
  const first = runScript(WORKSPACE_SCRIPT, ['init', outside, '--repo', repo], { env });
  assert.equal(first.code, 0, first.stderr);
  assert.ok(!fs.existsSync(path.join(repo, '.gitignore')), 'no .gitignore written for an outside target');
  const withPattern = runScript(WORKSPACE_SCRIPT, ['init', outside, '--repo', repo, '--pattern', '/mine'], { env });
  assert.equal(withPattern.code, 0, withPattern.stderr);
  assert.match(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /\n\/mine\n$/);

  const odd = writeFile(repo, path.join('sub', '#odd [x]!.bin'), 'y');
  const second = runScript(WORKSPACE_SCRIPT, ['init', odd, '--repo', repo], { env });
  assert.equal(second.code, 0, second.stderr);
  assert.ok(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8').endsWith('\n/sub/\\#odd\\ \\[x\\]\\!.bin\n'));
});

test('re_workspace init: creates the workspace, targets.json and .gitignore; a second run changes nothing', { skip: SKIP_REASON }, () => {
  const dir = makeTempDir();
  const repo = path.join(dir, 'repo');
  const tempHome = path.join(dir, 'tmp');
  fs.mkdirSync(repo);
  fs.mkdirSync(tempHome);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/');
  const targetBytes = Buffer.from('MZ fake target');
  const target = writeFile(repo, 'victim.exe', targetBytes);
  const env = { TEMP: tempHome, TMP: tempHome, TMPDIR: tempHome };
  const args = ['init', target, '--repo', repo];

  const first = runScript(WORKSPACE_SCRIPT, args, { env });
  assert.equal(first.code, 0, first.stderr);
  const workspace = path.join(repo, '.agents', 'project', 're');
  for (const name of ['STATE.md', 'FINDINGS.md', 'CONTRACT.md', 'PARITY.md', 'targets.json']) {
    assert.ok(fs.existsSync(path.join(workspace, name)), `${name} exists`);
  }
  assert.ok(!fs.existsSync(path.join(workspace, 'README.md')), 'the templates README is not copied');
  const sha256 = crypto.createHash('sha256').update(targetBytes).digest('hex');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(workspace, 'targets.json'), 'utf8')),
    { targets: [{ name: 'victim.exe', sha256, patterns: ['/victim.exe'] }] });
  assert.match(fs.readFileSync(path.join(workspace, 'STATE.md'), 'utf8'), new RegExp(`SHA-256: ${sha256}`));
  assert.ok(fs.statSync(path.join(tempHome, 'claude', 're', 'victim.exe')).isDirectory(), 'scratch folder under <temp>/claude/re');
  const gitignore = fs.readFileSync(path.join(repo, '.gitignore'), 'utf8');
  assert.equal(gitignore, 'node_modules/\n# reverse-engineering targets (re_workspace.py)\n/victim.exe\n');

  fs.appendFileSync(path.join(workspace, 'STATE.md'), 'my notes\n');
  const before = ['STATE.md', 'targets.json'].map(name => fs.readFileSync(path.join(workspace, name), 'utf8'));
  const second = runScript(WORKSPACE_SCRIPT, args, { env });
  assert.equal(second.code, 0, second.stderr);
  const after = ['STATE.md', 'targets.json'].map(name => fs.readFileSync(path.join(workspace, name), 'utf8'));
  assert.deepEqual(after, before);
  assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), gitignore);

  const folder = path.join(repo, 'dump');
  writeFile(folder, 'one.bin', 'x');
  const third = runScript(WORKSPACE_SCRIPT, ['init', folder, '--repo', repo, '--pattern', '*.dmp'], { env });
  assert.equal(third.code, 0, third.stderr);
  const targets = JSON.parse(fs.readFileSync(path.join(workspace, 'targets.json'), 'utf8')).targets;
  assert.deepEqual(targets.map(entry => entry.name), ['victim.exe', 'dump']);
  assert.deepEqual(targets[1].patterns, ['/dump/', '*.dmp']);
  assert.match(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /\/victim\.exe\n\/dump\/\n\*\.dmp\n$/);
  assert.equal(runScript(WORKSPACE_SCRIPT, ['init', path.join(dir, 'nope'), '--repo', repo], { env }).code, EXIT_CANNOT);
});

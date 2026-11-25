// Checks the helper scripts remove-folder.mjs (links it cannot unlink), edit-keep-eol.mjs, safe_edit.py (BOM, temp file),
// merge_item.sh (lock inside the git dir, no-ff parent), leftovers.mjs (failed git status) and par_run.sh (stale lock
// follows RUN_TIMEOUT) in a scratch folder. Tests that need python or a POSIX bash skip with a reason when it is missing.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SKILLS_DIR = path.join(target.treeDir, 'skills');
  const REMOVE_FOLDER = path.join(SKILLS_DIR, 'windows-dev-env', 'scripts', 'remove-folder.mjs');
  const EDIT_KEEP_EOL = path.join(SKILLS_DIR, 'windows-dev-env', 'scripts', 'edit-keep-eol.mjs');
  const SAFE_EDIT = path.join(SKILLS_DIR, 'windows-agent-traps', 'scripts', 'safe_edit.py');
  const MERGE_ITEM = path.join(SKILLS_DIR, 'worktree-item-pipeline', 'scripts', 'merge_item.sh');
  const PAR_RUN = path.join(SKILLS_DIR, 'worktree-item-pipeline', 'scripts', 'par_run.sh');
  const LEFTOVERS = path.join(SKILLS_DIR, 'session-closeout', 'scripts', 'leftovers.mjs');
  const RUN_TIMEOUT_MS = 60000;
  const POLL_MS = 100;
  const STALE_LOCK_AGE_SECONDS = 200;
  // The run's own limit: a slow Git Bash start (several seconds under AV and load) must still fit inside it. The stale
  // lock age below stays far past this limit plus par_run.sh's 70 s margin.
  const SHORT_RUN_TIMEOUT_SECONDS = 15;

  let testDir;
  let gitEnvironment;
  let bash;
  let python;

  const forwardSlashes = text => text.replace(/\\/g, '/');

  function findBash() {
    if (process.platform !== 'win32') return 'bash';
    const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim();
    if (!execPath) return null;
    const candidate = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe');
    return fs.existsSync(candidate) ? candidate : null;
  }

  function findPython() {
    return ['python', 'python3'].find(candidate => spawnSync(candidate, ['-I', '-B', '-c', 'pass'], { timeout: RUN_TIMEOUT_MS }).status === 0);
  }

  // Found while the tests are defined, not in before(): each test's skip option reads it then.
  bash = findBash();
  python = findPython();
  const noBash = () => (bash ? false : 'Git Bash was not found next to git');
  const noPython = () => (python ? false : 'python was not found');

  before(() => {
    testDir = path.join(SCRATCH_BASE, `fixes-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(testDir, { recursive: true });
    const globalConfig = path.join(testDir, 'gitconfig');
    fs.writeFileSync(globalConfig, '');
    gitEnvironment = {
      ...process.env,
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
    };
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function makeFolder(name) {
    const folder = path.join(testDir, name);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }

  function git(directory, ...args) {
    const result = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  function makeRepo(name) {
    const repo = makeFolder(name);
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', 'base.txt');
    git(repo, 'commit', '-q', '-m', 'base');
    return repo;
  }

  // A directory link (a junction on Windows, needing no admin rights).
  function makeLink(target, link) {
    fs.symlinkSync(target, link, 'junction');
  }

  function dropLink(link) {
    try { fs.unlinkSync(link); } catch { try { fs.rmdirSync(link); } catch { /* already gone */ } }
  }

  // ---- remove-folder.mjs ----

  function runRemoveFolder(folder, preload) {
    const preloadArguments = preload ? ['--import', pathToFileURL(preload).href] : [];
    const result = spawnSync(process.execPath, [...preloadArguments, REMOVE_FOLDER, '--path', folder], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, cwd: testDir });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  test('remove-folder.mjs deletes a folder holding a link and leaves the link target alone', () => {
    const target = makeFolder('rf-target-ok');
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
    const folder = makeFolder('rf-ok');
    fs.writeFileSync(path.join(folder, 'own.txt'), 'own');
    makeLink(target, path.join(folder, 'link-to-target'));
    const result = runRemoveFolder(folder);
    assert.equal(result.code, 0, result.output);
    assert.ok(!fs.existsSync(folder), 'the folder is still there');
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep');
  });

  test('remove-folder.mjs fails and deletes nothing when a link cannot be unlinked (no mirror over its target)', () => {
    const target = makeFolder('rf-target-stuck');
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
    const folder = makeFolder('rf-stuck');
    fs.writeFileSync(path.join(folder, 'own.txt'), 'own');
    const link = path.join(folder, 'stuck-link');
    makeLink(target, link);
    // The preload makes unlink and rmdir of that one link fail, as a locked junction would.
    const preload = path.join(testDir, 'fail-unlink.mjs');
    fs.writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const realUnlink = fs.unlinkSync;
const realRmdir = fs.rmdirSync;
const guard = real => path => { if (String(path).endsWith('stuck-link')) throw new Error('EPERM injected'); return real(path); };
fs.unlinkSync = guard(realUnlink);
fs.rmdirSync = guard(realRmdir);
syncBuiltinESMExports();
`);
    try {
      const result = runRemoveFolder(folder, preload);
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /could not check or unlink: .*stuck-link/);
      assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep', 'the link target lost its files');
      assert.ok(fs.existsSync(path.join(folder, 'own.txt')), 'the folder was emptied anyway');
    } finally {
      dropLink(link);
    }
  });

  test('remove-folder.mjs unlinks a link in a nested folder and deletes the rest of a deep folder', () => {
    const target = makeFolder('rf-target-nested');
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
    const folder = makeFolder('rf-nested');
    fs.mkdirSync(path.join(folder, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'a', 'b', 'file.txt'), 'x');
    makeLink(target, path.join(folder, 'a', 'b', 'nested-link'));
    const result = runRemoveFolder(folder);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /1 link\(s\) unlinked first/);
    assert.ok(!fs.existsSync(folder), 'the folder is still there');
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep', 'the link target lost its files');
  });

  // The system folders come from the environment. Node itself cannot start with a wrong SystemRoot, so a preload sets
  // the variable inside the script's process, pointing it at a scratch folder (nothing real is at risk).
  function systemFolderPreload(variable, folder) {
    const preload = path.join(testDir, `system-folder-${crypto.randomBytes(4).toString('hex')}.mjs`);
    fs.writeFileSync(preload, `process.env[${JSON.stringify(variable)}] = ${JSON.stringify(folder)};\n`);
    return preload;
  }

  const SYSTEM_FOLDER_VARIABLES = [['SystemRoot', 'Windows'], ['ProgramFiles', 'Program Files'], ['ProgramFiles(x86)', 'Program Files (x86)'], ['ProgramData', 'ProgramData']];
  for (const [variable, folderName] of SYSTEM_FOLDER_VARIABLES) {
    test(`remove-folder.mjs refuses the folder ${variable} names, and a folder above it, but not a folder inside it`, () => {
      // Not directly under the test's cwd, so the cwd refusal cannot be what refuses the folder above it.
      const system = makeFolder(path.join(`rf-system-${folderName.replace(/\W+/g, '-')}`, 'system'));
      const inside = path.join(system, 'old-program');
      const preload = systemFolderPreload(variable, system);
      fs.mkdirSync(inside);
      fs.writeFileSync(path.join(system, 'keep.txt'), 'keep');
      const refused = runRemoveFolder(system, preload);
      assert.equal(refused.code, 1, refused.output);
      assert.match(refused.output, /refused .*folder or a folder above it/);
      assert.ok(fs.existsSync(path.join(system, 'keep.txt')), 'the system folder lost its files');
      const above = runRemoveFolder(path.dirname(system), preload);
      assert.equal(above.code, 1, above.output);
      assert.match(above.output, /refused .*folder or a folder above it/);
      const allowed = runRemoveFolder(inside, preload);
      assert.equal(allowed.code, 0, allowed.output);
      assert.ok(!fs.existsSync(inside), 'a folder inside the system folder may go');
    });
  }

  // ---- edit-keep-eol.mjs ----

  function runEditKeepEol(file, find, replace, extra = []) {
    const result = spawnSync(process.execPath, [EDIT_KEEP_EOL, '--file', file, '--find', find, '--replace', replace, ...extra], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  test('edit-keep-eol.mjs keeps CRLF and the BOM and matches a multi-line find', () => {
    const file = path.join(testDir, 'eol-crlf.txt');
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('one\r\ntwo\r\nthree\r\n')]));
    const result = runEditKeepEol(file, 'one\ntwo', 'uno\ndos');
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(fs.readFileSync(file), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('uno\r\ndos\r\nthree\r\n')]));
  });

  test('edit-keep-eol.mjs refuses an ambiguous find without --all and replaces every one with it', () => {
    const file = path.join(testDir, 'eol-twice.txt');
    fs.writeFileSync(file, 'x\nx\n');
    const refused = runEditKeepEol(file, 'x', 'y');
    assert.equal(refused.code, 1, refused.output);
    assert.equal(fs.readFileSync(file, 'utf8'), 'x\nx\n');
    const all = runEditKeepEol(file, 'x', 'y', ['--all']);
    assert.equal(all.code, 0, all.output);
    assert.equal(fs.readFileSync(file, 'utf8'), 'y\ny\n');
  });

  test('edit-keep-eol.mjs edits a valid UTF-8 file that holds U+FFFD, and leaves no temp file', () => {
    const folder = makeFolder('eol-fffd');
    const file = path.join(folder, 'fffd.txt');
    fs.writeFileSync(file, 'the replacement character \uFFFD is U+FFFD\r\nnext\r\n');
    const result = runEditKeepEol(file, 'next', 'done');
    assert.equal(result.code, 0, result.output);
    assert.equal(fs.readFileSync(file, 'utf8'), 'the replacement character \uFFFD is U+FFFD\r\ndone\r\n');
    assert.deepEqual(fs.readdirSync(folder), ['fffd.txt']);
  });

  test('edit-keep-eol.mjs still refuses a Windows-1253 file and leaves it unchanged', () => {
    const file = path.join(testDir, 'eol-1253.txt');
    const greek = Buffer.from([0xe1, 0xe2, 0xe3, 0x20, 0x61, 0x0a]); // "abg a" in Windows-1253: not valid UTF-8
    fs.writeFileSync(file, greek);
    const result = runEditKeepEol(file, 'a', 'z');
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /not valid UTF-8/);
    assert.deepEqual(fs.readFileSync(file), greek);
  });

  test('edit-keep-eol.mjs refuses a file with mixed line endings', () => {
    const file = path.join(testDir, 'eol-mixed.txt');
    fs.writeFileSync(file, 'a\r\nb\nc\n');
    const result = runEditKeepEol(file, 'a', 'z');
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /mixed line endings/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'a\r\nb\nc\n');
  });

  // ---- safe_edit.py ----

  function runSafeEdit(file, editsFile, extra = []) {
    const result = spawnSync(python, ['-I', '-B', '-X', 'utf8', SAFE_EDIT, file, editsFile, ...extra], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  function writeEdits(name, edits, withBom = false) {
    const file = path.join(testDir, name);
    fs.writeFileSync(file, (withBom ? '\uFEFF' : '') + JSON.stringify(edits));
    return file;
  }

  const leftoverTempFiles = folder => fs.readdirSync(folder).filter(name => name.startsWith('.safe_edit.'));

  test('safe_edit.py edits a CRLF file with a BOM and keeps both', { skip: noPython() }, () => {
    const folder = makeFolder('se-basic');
    const file = path.join(folder, 'target.txt');
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\r\nworld\r\n')]));
    const result = runSafeEdit(file, writeEdits('se-basic.json', [{ old: 'hello\nworld', new: 'bye\nall' }]));
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(fs.readFileSync(file), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('bye\r\nall\r\n')]));
    assert.deepEqual(leftoverTempFiles(folder), []);
  });

  test('safe_edit.py reads an edits file saved with a BOM instead of crashing', { skip: noPython() }, () => {
    const folder = makeFolder('se-bom-edits');
    const file = path.join(folder, 'target.txt');
    fs.writeFileSync(file, 'hello\n');
    const result = runSafeEdit(file, writeEdits('se-bom-edits.json', [{ old: 'hello', new: 'bye' }], true));
    assert.equal(result.code, 0, result.output);
    assert.equal(fs.readFileSync(file, 'utf8'), 'bye\n');
  });

  test('safe_edit.py aborts and leaves the file untouched when an anchor count is wrong', { skip: noPython() }, () => {
    const folder = makeFolder('se-abort');
    const file = path.join(folder, 'target.txt');
    fs.writeFileSync(file, 'a a\n');
    const result = runSafeEdit(file, writeEdits('se-abort.json', [{ old: 'a', new: 'b' }]));
    assert.equal(result.code, 1, result.output);
    assert.equal(fs.readFileSync(file, 'utf8'), 'a a\n');
    assert.deepEqual(leftoverTempFiles(folder), []);
  });

  // A read-only file makes os.replace fail on Windows; the temp file must not stay behind.
  test('safe_edit.py removes its temp file when the final replace fails', { skip: noPython() || (process.platform === 'win32' ? false : 'replace over a read-only file succeeds off Windows') }, () => {
    const folder = makeFolder('se-temp');
    const file = path.join(folder, 'target.txt');
    fs.writeFileSync(file, 'hello\n');
    fs.chmodSync(file, 0o444);
    try {
      const result = runSafeEdit(file, writeEdits('se-temp.json', [{ old: 'hello', new: 'bye' }]));
      assert.notEqual(result.code, 0, result.output);
      assert.deepEqual(leftoverTempFiles(folder), []);
    } finally {
      fs.chmodSync(file, 0o666);
    }
  });

  // ---- merge_item.sh ----

  function runMergeItem(repo, branch, extraEnvironment = {}, timeout = RUN_TIMEOUT_MS) {
    const environment = { ...gitEnvironment, MAIN: forwardSlashes(repo), TMPDIR: forwardSlashes(testDir), ...extraEnvironment };
    const result = spawnSync(bash, [forwardSlashes(MERGE_ITEM), branch], { encoding: 'utf8', env: environment, timeout });
    return { code: result.status, error: result.error, output: `${result.stdout}${result.stderr}` };
  }

  function makeFeatureBranch(repo, branch) {
    git(repo, 'switch', '-q', '-c', branch);
    fs.writeFileSync(path.join(repo, `${branch.replace('/', '-')}.txt`), 'feature\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', branch);
    git(repo, 'switch', '-q', 'main');
  }

  // One run, released while it waits: killing Git Bash's launcher on a timeout leaves the real bash running, so a
  // killed first run would race a second one for the lock.
  test('merge_item.sh takes its lock inside the git dir: a held lock there blocks it, whatever TMPDIR says', { skip: noBash() }, async () => {
    const repo = makeRepo('mi-lock');
    makeFeatureBranch(repo, 'feat/lock');
    const lock = path.join(repo, '.git', 'merge_item.lock');
    fs.mkdirSync(lock);
    // A shell function loaded through BASH_ENV marks the script's first try at the lock, so the check below runs once
    // the script is in its wait loop, however slowly Git Bash starts (a fixed sleep could check before it got there).
    const waitMark = path.join(testDir, 'mi-lock-tried');
    const shimFile = path.join(testDir, 'mi-lock-shim.sh');
    fs.writeFileSync(shimFile, 'mkdir() {\n  case "$1" in *merge_item.lock) : > "$WAIT_MARK";; esac\n  command mkdir "$@"\n}\n');
    const environment = { ...gitEnvironment, MAIN: forwardSlashes(repo), TMPDIR: forwardSlashes(testDir),
      BASH_ENV: forwardSlashes(shimFile), WAIT_MARK: forwardSlashes(waitMark) };
    const child = spawn(bash, [forwardSlashes(MERGE_ITEM), 'feat/lock'], { env: environment });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const exited = new Promise(resolve => child.on('close', resolve));
    const waitUntil = Date.now() + RUN_TIMEOUT_MS;
    while (!fs.existsSync(waitMark) && child.exitCode === null && Date.now() < waitUntil) {
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
    assert.ok(fs.existsSync(waitMark), `it never tried the lock: ${output}`);
    assert.equal(child.exitCode, null, `it did not wait for the lock: ${output}`);
    assert.notEqual(git(repo, 'rev-parse', 'main'), git(repo, 'rev-parse', 'feat/lock'));
    fs.rmdirSync(lock); // the same, still waiting run now takes the lock, merges and releases it
    const code = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve('timeout'), RUN_TIMEOUT_MS))]);
    assert.equal(code, 0, output);
    assert.match(output, /MERGED/);
    assert.ok(!fs.existsSync(lock), 'the lock was left behind');
  });

  test('merge_item.sh no-ff merge leaves the old main as the first parent', { skip: noBash() }, () => {
    const repo = makeRepo('mi-noff');
    makeFeatureBranch(repo, 'feat/noff');
    const before = git(repo, 'rev-parse', 'main');
    const result = runMergeItem(repo, 'feat/noff', { MERGE_STYLE: 'no-ff' });
    assert.equal(result.code, 0, result.output);
    assert.equal(git(repo, 'rev-parse', 'main^1'), before);
  });

  test('merge_item.sh exits 10 MERGE_RACE when main moves between the check and a no-ff merge', { skip: noBash() }, () => {
    const repo = makeRepo('mi-race');
    makeFeatureBranch(repo, 'feat/race');
    // A git shim that commits on main just before the no-ff merge starts, as a second integrator would. It is a shell
    // function loaded through BASH_ENV: Git Bash puts its own /usr/bin and /mingw64/bin ahead of a PATH shim.
    const shimFile = path.join(testDir, 'mi-race-shim.sh');
    fs.writeFileSync(shimFile, 'git() {\n  if [ "$1" = merge ] && [ "$2" = --no-ff ]; then command git commit -q --allow-empty -m race; fi\n  command git "$@"\n}\n');
    const environment = { MERGE_STYLE: 'no-ff', BASH_ENV: forwardSlashes(shimFile) };
    const result = runMergeItem(repo, 'feat/race', environment);
    assert.equal(result.code, 10, result.output);
    assert.match(result.output, /MERGE_RACE/);
  });

  // ---- leftovers.mjs ----

  test('leftovers.mjs does not call a worktree SAFE-TO-REMOVE when git status fails in it', () => {
    const repo = makeRepo('lo-repo');
    const worktree = path.join(testDir, 'lo-mine-wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'lo/branch', worktree);
    const healthy = spawnSync(process.execPath, [LEFTOVERS, '--repo', repo, '--mine', 'lo-mine-*'], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });
    assert.match(healthy.stdout, /changed-files=0 .*SAFE-TO-REMOVE/, `${healthy.stdout}${healthy.stderr}`);
    fs.rmSync(path.join(worktree, '.git'), { force: true }); // git marks the file hidden on Windows: a plain write gets EPERM
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${forwardSlashes(path.join(testDir, 'no-such-gitdir'))}\n`);
    const broken = spawnSync(process.execPath, [LEFTOVERS, '--repo', repo, '--mine', 'lo-mine-*'], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });
    assert.match(broken.stdout, /changed-files=unknown/, `${broken.stdout}${broken.stderr}`);
    assert.doesNotMatch(broken.stdout, /SAFE-TO-REMOVE/);
  });

  // ---- par_run.sh ----

  test('par_run.sh treats a lock older than RUN_TIMEOUT plus a margin as stale (not only after 900 s)', { skip: noBash() }, () => {
    const worktree = makeFolder('pr-stale');
    const key = 'stale-key';
    const checksum = spawnSync(bash, ['-c', `printf '%s' '${key}' | cksum | cut -d' ' -f1`], { encoding: 'utf8' }).stdout.trim();
    const lock = path.join(testDir, 'par_run_locks', `${key}-${checksum}`);
    fs.mkdirSync(lock, { recursive: true });
    const old = new Date(Date.now() - STALE_LOCK_AGE_SECONDS * 1000);
    fs.utimesSync(lock, old, old);
    const outFile = path.join(testDir, 'pr-stale.txt');
    const environment = { ...process.env, TMPDIR: forwardSlashes(testDir), RUN_TIMEOUT: String(SHORT_RUN_TIMEOUT_SECONDS) };
    const result = spawnSync(bash, [forwardSlashes(PAR_RUN), forwardSlashes(worktree), '1', forwardSlashes(outFile), 'true {}', key], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}${result.error ?? ''}`);
    assert.match(fs.readFileSync(outFile, 'utf8'), /stale-key rc=0/);
    assert.ok(!fs.existsSync(lock), 'the lock was left behind');
  });

  test('par_run.sh leaves a lock that another run re-created after its own rmdir', { skip: noBash() }, () => {
    const worktree = makeFolder('pr-recreate');
    const key = 'recreate-key';
    const checksum = spawnSync(bash, ['-c', `printf '%s' '${key}' | cksum | cut -d' ' -f1`], { encoding: 'utf8' }).stdout.trim();
    const lock = path.join(testDir, 'par_run_locks', `${key}-${checksum}`);
    // sed runs only after the run's rmdir (the error-marker count): this shell function, loaded through BASH_ENV (a PATH
    // shim loses to Git Bash's own /usr/bin), plays another run taking the freed lock.
    const shimFile = path.join(testDir, 'pr-recreate-shim.sh');
    fs.writeFileSync(shimFile, 'sed() {\n  mkdir "$RECREATE_LOCK" 2>/dev/null\n  command sed "$@"\n}\n');
    const outFile = path.join(testDir, 'pr-recreate.txt');
    const environment = {
      ...process.env, TMPDIR: forwardSlashes(testDir), RUN_TIMEOUT: String(SHORT_RUN_TIMEOUT_SECONDS), VERDICT_ERROR_RE: 'never-matches',
      RECREATE_LOCK: forwardSlashes(lock), BASH_ENV: forwardSlashes(shimFile),
    };
    const result = spawnSync(bash, [forwardSlashes(PAR_RUN), forwardSlashes(worktree), '1', forwardSlashes(outFile), 'true {}', key], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}${result.error ?? ''}`);
    assert.ok(fs.existsSync(lock), 'the exit trap removed a lock the run no longer owned');
  });
});

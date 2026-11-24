// Checks the helper scripts of the multi-agent and long-run skills (audit-swarm batch_plan.py, wired-one-end pair_scan.py,
// usage-pacing stop_math.py, session-closeout leftovers.mjs, parallel-helpers worktree.mjs, the lock of merge_item.sh and
// par_run.sh) and the texts of those skills, against the scratch render of every client. Tests that need python or a
// POSIX bash skip with a reason when it is missing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SKILLS_DIR = path.join(target.treeDir, 'skills');
  const BATCH_PLAN = path.join(SKILLS_DIR, 'audit-swarm-to-fix-batches', 'scripts', 'batch_plan.py');
  const PAIR_SCAN = path.join(SKILLS_DIR, 'wired-one-end-hunter', 'scripts', 'pair_scan.py');
  const STOP_MATH = path.join(SKILLS_DIR, 'usage-pacing-and-stable-stop', 'scripts', 'stop_math.py');
  const LEFTOVERS = path.join(SKILLS_DIR, 'session-closeout', 'scripts', 'leftovers.mjs');
  const WORKTREE = path.join(SKILLS_DIR, 'parallel-helpers', 'scripts', 'worktree.mjs');
  const MERGE_ITEM = path.join(SKILLS_DIR, 'worktree-item-pipeline', 'scripts', 'merge_item.sh');
  const PAR_RUN = path.join(SKILLS_DIR, 'worktree-item-pipeline', 'scripts', 'par_run.sh');
  const RUN_TIMEOUT_MS = 180000; // git and Git Bash starts take tens of seconds on a PC loaded by other jobs
  const SHORT_RUN_TIMEOUT_SECONDS = 15;
  const DEAD_PID = '2000000'; // above the pid range of Git Bash and of Windows in practice

  let testDir;
  let gitEnvironment;
  const forwardSlashes = text => text.replace(/\\/g, '/');

  function findBash() {
    if (process.platform !== 'win32') return 'bash';
    const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim();
    if (!execPath) return null;
    const candidate = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe');
    return fs.existsSync(candidate) ? candidate : null;
  }
  const findPython = () => ['python', 'python3'].find(candidate => spawnSync(candidate, ['-I', '-B', '-c', 'pass'], { timeout: RUN_TIMEOUT_MS }).status === 0);
  const bash = findBash();
  const python = findPython();
  const noBash = () => (bash ? false : 'Git Bash was not found next to git');
  const noPython = () => (python ? false : 'python was not found');

  before(() => {
    testDir = path.join(SCRATCH_BASE, `long-run-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(testDir, { recursive: true });
    const globalConfig = path.join(testDir, 'gitconfig');
    fs.writeFileSync(globalConfig, '');
    gitEnvironment = {
      ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
    };
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function writeFile(relative, text) {
    const file = path.join(testDir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  }

  function runPython(script, args) {
    const result = spawnSync(python, ['-I', '-B', '-X', 'utf8', script, ...args], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    return { code: result.status, out: result.stdout, err: result.stderr };
  }

  function git(directory, ...args) {
    const result = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  function makeRepo(name, branch = 'main') {
    const repo = path.join(testDir, name);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', branch);
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', 'base.txt');
    git(repo, 'commit', '-q', '-m', 'base');
    return repo;
  }

  // ---- batch_plan.py ----

  const BAD_PLANS = [
    ['a duplicate id', [{ id: 'A', sev: 'H' }, { id: 'A', sev: 'M' }], /duplicate id A/],
    ['an unknown severity', [{ id: 'A', sev: 'X' }], /A has sev 'X'/],
    ['an item without an id', [{ sev: 'H' }], /no id/],
    ['an id that is a list', [{ id: ['A'], sev: 'H' }], /id must be a string/],
    ['waits given as a string', [{ id: 'A', sev: 'H', waits: 'B' }], /A has waits 'B'; use a list of strings/],
    ['files that are not a list', [{ id: 'A', sev: 'H', files: { a: 1 } }], /A has files .*; use a list of strings/],
    ['a wait on an unknown item', [{ id: 'A', sev: 'H', waits: ['Z'] }], /unknown item Z/],
    ['an ordinary item that waits on a last item', [{ id: 'N', sev: 'H', waits: ['L'] }, { id: 'L', sev: 'L', last: true }], /N waits on L, which is a 'last' item/],
  ];
  for (const [name, items, message] of BAD_PLANS) {
    test(`batch_plan.py exits 2 with one line for ${name}`, { skip: noPython() }, () => {
      const result = runPython(BATCH_PLAN, [writeFile(`plan-${crypto.randomBytes(3).toString('hex')}.json`, JSON.stringify(items))]);
      assert.equal(result.code, 2, result.err);
      assert.match(result.err, message);
      assert.equal(result.err.trim().split('\n').length, 1, 'more than one line');
    });
  }

  test('batch_plan.py exits 2 with one line for a missing file and for invalid JSON', { skip: noPython() }, () => {
    const missing = runPython(BATCH_PLAN, [path.join(testDir, 'no-such-items.json')]);
    assert.equal(missing.code, 2, missing.err);
    assert.match(missing.err, /cannot read .* as JSON/);
    assert.doesNotMatch(missing.err, /Traceback/);
    const broken = runPython(BATCH_PLAN, [writeFile('broken-items.json', '[{')]);
    assert.equal(broken.code, 2, broken.err);
    assert.doesNotMatch(broken.err, /Traceback/);
  });

  test('batch_plan.py still puts items that share a file into successive batches', { skip: noPython() }, () => {
    const items = [{ id: 'A', sev: 'H', files: ['x'] }, { id: 'B', sev: 'M', files: ['x'] }, { id: 'C', sev: 'L', files: ['y'] }];
    const result = runPython(BATCH_PLAN, [writeFile('good-items.json', JSON.stringify(items))]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /B1: A\(H\), C\(L\)/);
    assert.match(result.out, /B2: B\(M\)/);
  });

  // ---- pair_scan.py ----

  function scanTree(name, files) {
    const root = path.join(testDir, name);
    for (const [relative, text] of Object.entries(files)) writeFile(path.join(name, relative), text);
    return root;
  }

  test('pair_scan.py: --src "src/**/*.ts" scans only src (a file of another folder is not reported)', { skip: noPython() }, () => {
    const root = scanTree('scan-scope', { 'src/x.ts': 'bus.emit("inside")\n', 'other/y.ts': 'bus.emit("outside")\n' });
    const result = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events', '--src', 'src/**/*.ts']);
    assert.match(result.out, /PRODUCED-NOT-CONSUMED\s+inside\s+src\/x\.ts:1/);
    assert.doesNotMatch(result.out, /outside/);
  });

  test('pair_scan.py: a bare "**/*.ts" glob still reaches files at the root and in any folder', { skip: noPython() }, () => {
    const root = scanTree('scan-bare', { 'top.ts': 'bus.emit("top")\n', 'a/b/deep.ts': 'bus.emit("deep")\n' });
    const result = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events']);
    assert.match(result.out, /top\s+top\.ts:1/);
    assert.match(result.out, /deep\s+a\/b\/deep\.ts:1/);
  });

  test('pair_scan.py: a glob class such as "**/*.[jt]s" matches, and "[!j]" excludes', { skip: noPython() }, () => {
    const root = scanTree('scan-class', { 'a.js': 'bus.emit("from-js")\n', 'b.ts': 'bus.emit("from-ts")\n', 'c.py': 'bus.emit("from-py")\n' });
    const result = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events', '--src', '**/*.[jt]s']);
    assert.match(result.out, /from-js/);
    assert.match(result.out, /from-ts/);
    assert.doesNotMatch(result.out, /from-py/);
    const negated = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events', '--src', '**/*.[!j]s']);
    assert.match(negated.out, /from-ts/);
    assert.doesNotMatch(negated.out, /from-js/);
  });

  test('pair_scan.py: a tests folder at any depth counts as tests, with "tests", "tests/" or by default', { skip: noPython() }, () => {
    const root = scanTree('scan-tests', { 'pkg/tests/t.ts': 'bus.on("k")\n', 'pkg/main.ts': 'bus.emit("k")\n' });
    for (const extra of [[], ['--tests', 'tests'], ['--tests', 'tests/']]) {
      const result = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events', ...extra]);
      assert.match(result.out, /TEST-ONLY-CONSUMER\s+k /, `${extra.join(' ')}: ${result.out}`);
    }
  });

  test('pair_scan.py reports the right line for matches late in a file', { skip: noPython() }, () => {
    const root = scanTree('scan-lines', { 'a.ts': `${'// filler\n'.repeat(41)}bus.emit("late")\r\nbus.emit("later")\n` });
    const result = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events']);
    assert.match(result.out, /late\s+a\.ts:42/);
    assert.match(result.out, /later\s+a\.ts:43/);
  });

  test('pair_scan.py: --skip-dir skips a folder, --include-dir scans a default-skipped one, binary files are never read', { skip: noPython() }, () => {
    const root = scanTree('scan-dirs', { 'gen/g.ts': 'bus.emit("gen")\n', 'addons/p.ts': 'bus.emit("addon")\n', 'pic.png': 'bus.emit("pixels")\n' });
    const result = runPython(PAIR_SCAN, ['--root', root, '--preset', 'js-events', '--skip-dir', 'gen', '--include-dir', 'addons', '--src', '**/*']);
    assert.match(result.out, /addon\s+addons\/p\.ts:1/);
    assert.doesNotMatch(result.out, /gen\s/);
    assert.doesNotMatch(result.out, /pixels/);
  });

  // ---- stop_math.py ----

  test('stop_math.py reads 5pm and 5:30am, and needs --ci', { skip: noPython() }, () => {
    const pm = runPython(STOP_MATH, ['--stop', '5pm', '--now', '09:00', '--ci', '30m', '--item', 'M=1h']);
    assert.equal(pm.code, 0, pm.err);
    assert.match(pm.out, /hard stop\s+\w+ 17:00/);
    assert.match(pm.out, /wrap-up block 0:42:00: CI 30m/);
    const am = runPython(STOP_MATH, ['--stop', '5:30am', '--now', '01:00', '--ci', '0m', '--item', 'M=1h']);
    assert.match(am.out, /hard stop\s+\w+ 05:30/);
    const noCi = runPython(STOP_MATH, ['--stop', '05:00']);
    assert.equal(noCi.code, 2);
    assert.match(noCi.err, /--ci/);
  });

  test('stop_math.py: a bad time exits 2 with one line, and a stop far past tomorrow gets a warning', { skip: noPython() }, () => {
    const bad = runPython(STOP_MATH, ['--stop', '25:99', '--ci', '0m']);
    assert.equal(bad.code, 2);
    assert.equal(bad.err.trim().split('\n').length, 1);
    assert.doesNotMatch(bad.err, /Traceback/);
    const rolled = runPython(STOP_MATH, ['--stop', '05:00', '--now', '06:00', '--ci', '0m', '--item', 'M=1h']);
    assert.match(rolled.out, /WARNING .*tomorrow/);
    const overnight = runPython(STOP_MATH, ['--stop', '05:00', '--now', '22:00', '--ci', '0m', '--item', 'M=1h']);
    assert.doesNotMatch(overnight.out, /WARNING/);
  });

  test('stop_math.py names the owner defaults when no --item is given', { skip: noPython() }, () => {
    const result = runPython(STOP_MATH, ['--stop', '05:00', '--now', '22:00', '--ci', '10m']);
    assert.match(result.out, /owner's 2026-10-07 numbers/);
    assert.match(result.out, /last new M/);
  });

  // ---- leftovers.mjs and worktree.mjs ----

  const runLeftovers = (...args) => spawnSync(process.execPath, [LEFTOVERS, ...args], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });

  test('leftovers.mjs says PRUNABLE (git worktree prune) for a worktree whose folder is gone, not KEEP unmerged work', () => {
    const repo = makeRepo('lo2-missing');
    const worktree = path.join(testDir, 'lo2-missing-wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'lo2/branch', worktree);
    fs.rmSync(worktree, { recursive: true, force: true });
    const result = runLeftovers('--repo', repo);
    assert.match(result.stdout, /changed-files=missing .*PRUNABLE \(folder is missing: git worktree prune\)/, result.stdout);
    assert.doesNotMatch(result.stdout, /KEEP/);
  });

  test('leftovers.mjs finds the base branch itself: master repo, no --base, no "cannot compare main" line', () => {
    const repo = makeRepo('lo2-master', 'master');
    git(repo, 'branch', 'side');
    const result = runLeftovers('--repo', repo);
    assert.match(result.stdout, /branch    side  merged=true/, result.stdout);
    assert.doesNotMatch(result.stdout, /cannot compare main/);
    assert.match(result.stdout, /cannot compare master with origin\/master/);
  });

  test('leftovers.mjs ignores an origin/HEAD that names a branch with no local copy and compares with main', () => {
    const repo = makeRepo('lo2-remote-only');
    git(repo, 'branch', 'side');
    git(repo, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    const result = runLeftovers('--repo', repo);
    assert.match(result.stdout, /branch    side  merged=true/, result.stdout);
    assert.match(result.stdout, /cannot compare main with origin\/main/);
    assert.doesNotMatch(result.stdout, /develop/);
  });

  // A canned netstat -ano text: a server on ::1 only (an IPv6 socket), a translated "LISTENING" word, and a connected socket that must not count.
  test('leftovers.mjs names the owner of a port listening on ::1 only, whatever language the state word is in', async () => {
    const server = net.createServer();
    const listening = await new Promise(resolve => { server.once('error', () => resolve(false)); server.listen(0, '::1', () => resolve(true)); });
    if (!listening) return; // this PC has no IPv6 loopback
    try {
      const port = server.address().port;
      const netstatFile = writeFile('netstat-canned.txt', [
        '  Proto  Local Address          Foreign Address        State           PID',
        '  TCP    0.0.0.0:135            0.0.0.0:0              ABHOEREN        1111',
        `  TCP    [::1]:${port}          [::]:0                 ABHOEREN        4242`,
        `  TCP    127.0.0.1:${port}      127.0.0.1:50000        ESTABLISHED     9999`,
      ].join('\r\n'));
      const repo = makeRepo('lo2-ipv6');
      const result = runLeftovers('--repo', repo, '--ports', String(port), '--netstat-file', netstatFile);
      assert.match(result.stdout, new RegExp(`port ${port} in use on ::1 \\(pid/name 4242\\)`), result.stdout);
    } finally {
      server.close();
    }
  });

  test('leftovers.mjs dates a worktree by a source file even when node_modules is huge and sorts first', () => {
    const repo = makeRepo('lo2-newest');
    const worktree = path.join(testDir, 'lo2-newest-wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'lo2/newest', worktree);
    const NODE_MODULES_FILES = 2100; // more than the scan limit
    const heavy = path.join(worktree, 'node_modules', 'pkg');
    fs.mkdirSync(heavy, { recursive: true });
    for (let index = 0; index < NODE_MODULES_FILES; index++) fs.writeFileSync(path.join(heavy, `f${index}.js`), '');
    fs.mkdirSync(path.join(worktree, 'zz-src'));
    const future = new Date(Date.now() + 3600 * 1000);
    fs.writeFileSync(path.join(worktree, 'zz-src', 'new.js'), 'x');
    fs.utimesSync(path.join(worktree, 'zz-src', 'new.js'), future, future);
    const old = new Date(Date.now() - 72 * 3600 * 1000);
    for (let index = 0; index < NODE_MODULES_FILES; index++) fs.utimesSync(path.join(heavy, `f${index}.js`), old, old);
    const result = runLeftovers('--repo', repo);
    assert.match(result.stdout, /last-activity=\S+ \S+ age=-\d/, `the newest source file was not found: ${result.stdout}`);
  });

  // A stat-dirty tracked file makes a plain `git status` rewrite the worktree's index; with GIT_OPTIONAL_LOCKS=0 it does not.
  function indexOfWorktreeIsUntouchedBy(name, runIt) {
    const repo = makeRepo(name);
    const worktree = path.join(testDir, `${name}-wt`);
    git(repo, 'worktree', 'add', '-q', '-b', `${name}/branch`, worktree);
    const indexFile = path.join(git(worktree, 'rev-parse', '--absolute-git-dir'), 'index');
    const content = fs.readFileSync(path.join(worktree, 'base.txt'));
    const later = new Date(Date.now() + 5000);
    fs.writeFileSync(path.join(worktree, 'base.txt'), content);
    fs.utimesSync(path.join(worktree, 'base.txt'), later, later);
    const before = fs.readFileSync(indexFile);
    runIt(repo, worktree);
    assert.deepEqual(fs.readFileSync(indexFile), before, 'the read-only run rewrote the worktree index');
    spawnSync('git', ['-C', worktree, 'status', '--porcelain'], { env: { ...gitEnvironment, GIT_OPTIONAL_LOCKS: '1' } });
    assert.notDeepEqual(fs.readFileSync(indexFile), before, 'sanity: a plain git status should refresh the index in this setup');
  }

  test('leftovers.mjs runs git status without taking index.lock (GIT_OPTIONAL_LOCKS=0)', () => {
    indexOfWorktreeIsUntouchedBy('lo2-locks', repo => runLeftovers('--repo', repo));
  });

  test('worktree.mjs list runs git status without taking index.lock (GIT_OPTIONAL_LOCKS=0)', () => {
    indexOfWorktreeIsUntouchedBy('wt2-locks', repo => {
      const result = spawnSync(process.execPath, [WORKTREE, 'list', '--repo', repo], { encoding: 'utf8', env: gitEnvironment, timeout: RUN_TIMEOUT_MS });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    });
  });

  // ---- the lock of merge_item.sh and par_run.sh ----

  function runMergeItem(repo, branch, extraEnvironment = {}) {
    const environment = { ...gitEnvironment, MAIN: forwardSlashes(repo), TMPDIR: forwardSlashes(testDir), ...extraEnvironment };
    const result = spawnSync(bash, [forwardSlashes(MERGE_ITEM), branch], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  function makeFeatureBranch(repo, branch) {
    git(repo, 'switch', '-q', '-c', branch);
    fs.writeFileSync(path.join(repo, `${branch.replace('/', '-')}.txt`), 'feature\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', branch);
    git(repo, 'switch', '-q', 'main');
  }

  // A Git Bash process that stays alive until its stdin closes; resolves with its (Git Bash) pid.
  function startHolder() {
    const child = spawn(bash, ['-c', 'echo $$; read -r _'], { stdio: ['pipe', 'pipe', 'ignore'] });
    return new Promise(resolve => child.stdout.once('data', chunk => resolve({ child, pid: String(chunk).trim() })));
  }

  test('merge_item.sh takes over a lock whose holder pid is gone, at once, and merges', { skip: noBash() }, () => {
    const repo = makeRepo('mi2-dead');
    makeFeatureBranch(repo, 'feat/dead');
    const lock = path.join(repo, '.git', 'merge_item.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner'), `${DEAD_PID} ${Math.floor(Date.now() / 1000)}\n`);
    const result = runMergeItem(repo, 'feat/dead');
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /MERGED/);
    assert.ok(!fs.existsSync(lock), 'the lock was left behind');
  });

  // Two waiters find the same dead-pid lock stale at once: only one may take it over, so the merges run one after the other.
  test('merge_item.sh: two runs competing for one dead-pid lock merge one after the other (one MERGED, one MAIN_MOVED, never two holders)', { skip: noBash() }, async () => {
    const repo = makeRepo('mi2-race');
    makeFeatureBranch(repo, 'feat/one');
    makeFeatureBranch(repo, 'feat/two');
    const lock = path.join(repo, '.git', 'merge_item.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner'), `${DEAD_PID} ${Math.floor(Date.now() / 1000)}\n`);
    const runAsync = branch => new Promise(resolve => {
      const environment = { ...gitEnvironment, MAIN: forwardSlashes(repo), TMPDIR: forwardSlashes(testDir) };
      const child = spawn(bash, [forwardSlashes(MERGE_ITEM), branch], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      child.on('close', code => resolve({ code, output }));
    });
    const results = await Promise.all([runAsync('feat/one'), runAsync('feat/two')]);
    assert.deepEqual(results.map(result => result.code).sort(), [0, 12], JSON.stringify(results));
    assert.ok(results.some(result => /MAIN_MOVED/.test(result.output)), JSON.stringify(results));
    assert.ok(!fs.existsSync(lock), 'the lock was left behind');
    assert.ok(!fs.existsSync(`${lock}.steal`), 'the steal guard was left behind');
  });

  test('merge_item.sh gives up with exit 14 LOCK_TIMEOUT and names the live holder', { skip: noBash() }, async () => {
    const repo = makeRepo('mi2-held');
    makeFeatureBranch(repo, 'feat/held');
    const lock = path.join(repo, '.git', 'merge_item.lock');
    const holder = await startHolder();
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner'), `${holder.pid} ${Math.floor(Date.now() / 1000)}\n`);
      const result = runMergeItem(repo, 'feat/held', { MERGE_LOCK_WAIT: '2' });
      assert.equal(result.code, 14, result.output);
      assert.match(result.output, /LOCK_TIMEOUT/);
      assert.match(result.output, new RegExp(`held by pid ${holder.pid}`));
      assert.ok(fs.existsSync(lock), 'the live holder lost its lock');
      assert.notEqual(git(repo, 'rev-parse', 'main'), git(repo, 'rev-parse', 'feat/held'));
    } finally {
      holder.child.stdin.end();
    }
  });

  test('par_run.sh takes over a lock whose holder pid is gone and runs the key', { skip: noBash() }, () => {
    const worktree = path.join(testDir, 'pr2-dead');
    fs.mkdirSync(worktree, { recursive: true });
    const key = 'dead-key';
    const checksum = spawnSync(bash, ['-c', `printf '%s' '${key}' | cksum | cut -d' ' -f1`], { encoding: 'utf8' }).stdout.trim();
    const lock = path.join(testDir, 'par_run_locks', `${key}-${checksum}`);
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'owner'), `${DEAD_PID} ${Math.floor(Date.now() / 1000)}\n`);
    const outFile = path.join(testDir, 'pr2-dead.txt');
    const environment = { ...process.env, TMPDIR: forwardSlashes(testDir), RUN_TIMEOUT: String(SHORT_RUN_TIMEOUT_SECONDS) };
    const result = spawnSync(bash, [forwardSlashes(PAR_RUN), forwardSlashes(worktree), '1', forwardSlashes(outFile), 'true {}', key], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(fs.readFileSync(outFile, 'utf8'), /dead-key rc=0/);
    assert.ok(!fs.existsSync(lock), 'the lock was left behind');
  });

  test('par_run.sh records rc=75 lock-timeout for a key whose lock stays held by a live holder', { skip: noBash() }, async () => {
    const worktree = path.join(testDir, 'pr2-held');
    fs.mkdirSync(worktree, { recursive: true });
    const key = 'held-key';
    const checksum = spawnSync(bash, ['-c', `printf '%s' '${key}' | cksum | cut -d' ' -f1`], { encoding: 'utf8' }).stdout.trim();
    const lock = path.join(testDir, 'par_run_locks', `${key}-${checksum}`);
    const holder = await startHolder();
    try {
      fs.mkdirSync(lock, { recursive: true });
      fs.writeFileSync(path.join(lock, 'owner'), `${holder.pid} ${Math.floor(Date.now() / 1000)}\n`);
      const outFile = path.join(testDir, 'pr2-held.txt');
      const environment = { ...process.env, TMPDIR: forwardSlashes(testDir), PAR_LOCK_WAIT: '3', RUN_TIMEOUT: String(SHORT_RUN_TIMEOUT_SECONDS) };
      const result = spawnSync(bash, [forwardSlashes(PAR_RUN), forwardSlashes(worktree), '1', forwardSlashes(outFile), 'true {}', key], { encoding: 'utf8', env: environment, timeout: RUN_TIMEOUT_MS });
      assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
      assert.match(fs.readFileSync(outFile, 'utf8'), /held-key rc=75 .*lock-timeout/);
      assert.match(result.stderr, /held by pid/);
      assert.ok(fs.existsSync(lock), 'the live holder lost its lock');
    } finally {
      holder.child.stdin.end();
    }
  });

  // ---- skill texts ----

  const skillText = (...parts) => fs.readFileSync(path.join(SKILLS_DIR, ...parts), 'utf8');
  const isClaude = target.id === 'claude';
  const usesPowerShell = target.id === 'codex' || target.id === 'copilot';

  test('the tier text of parallel-helpers names Claude models only in the claude render', () => {
    const files = [['parallel-helpers', 'SKILL.md'], ['parallel-helpers', 'reference.md'], ['parallel-helpers', 'evals', 'evals.json']];
    for (const file of files) {
      const text = skillText(...file);
      if (isClaude) continue;
      assert.doesNotMatch(text, /Opus|Sonnet|Agent call/, file.join('/'));
    }
    const skill = skillText('parallel-helpers', 'SKILL.md');
    assert.match(skill, isClaude ? /\*\*Opus \+ high\*\*/ : /reviewer tier for design, refactors and unclear work/);
    assert.match(skill, /heavy-job slots/);
  });

  test('owner-report names SendUserFile and artifact pages only in the claude render', () => {
    const text = skillText('owner-report', 'SKILL.md');
    if (isClaude) { assert.match(text, /SendUserFile/); return; }
    assert.doesNotMatch(text, /SendUserFile|artifact/i);
    assert.match(text, /Markdown pack in the plan folder/);
  });

  test('worktree-item-pipeline names resume/pre (item-pipeline.js options) only where that script ships', () => {
    const text = skillText('worktree-item-pipeline', 'SKILL.md');
    assert.equal(/with `resume`/.test(text), isClaude);
    assert.match(text, /heavy-job slots/);
    assert.match(text, /scripts\/lock\.sh/);
    assert.doesNotMatch(skillText('worktree-item-pipeline', 'references', 'integrator-protocol.md'), /MAIN=<MAIN> bash/);
  });

  test('skills that name POSIX scripts give the PowerShell form where the shell is PowerShell', () => {
    for (const file of [['worktree-item-pipeline', 'SKILL.md'], ['flake-triage', 'SKILL.md'], ['worktree-item-pipeline', 'references', 'integrator-protocol.md']]) {
      const text = skillText(...file);
      assert.equal(/bash\.exe/.test(text), usesPowerShell, file.join('/'));
      assert.match(text, /`\$env:NAME='value';`|NAME=value bash/, file.join('/'));
    }
  });

  test('scripts are named with an interpreter and the skills folder: batch_plan, pair_scan, repeat_run, par_run', () => {
    assert.match(skillText('audit-swarm-to-fix-batches', 'SKILL.md'), /python -I -X utf8 "[^"]*\/audit-swarm-to-fix-batches\/scripts\/batch_plan\.py"/);
    assert.match(skillText('wired-one-end-hunter', 'SKILL.md'), /python -I -X utf8 "[^"]*\/wired-one-end-hunter\/scripts\/pair_scan\.py"/);
    assert.match(skillText('flake-triage', 'SKILL.md'), /bash "[^"]*\/flake-triage\/scripts\/repeat_run\.sh"/);
    assert.match(skillText('worktree-item-pipeline', 'SKILL.md'), /heavy\.mjs" -- bash "[^"]*\/worktree-item-pipeline\/scripts\/par_run\.sh"/);
  });

  test('portable commands: no head or bare date in program-ledger, no list_sessions or fixed --ci 48m outside claude and stop_math', () => {
    const ledger = skillText('program-ledger', 'SKILL.md');
    assert.doesNotMatch(ledger, /\| head -1/);
    assert.match(ledger, /Get-Date -Format/);
    const pacing = skillText('usage-pacing-and-stable-stop', 'SKILL.md');
    assert.doesNotMatch(pacing, /--ci 48m/);
    assert.match(pacing, /--ci <measured>/);
    assert.equal(/list_sessions/.test(pacing), isClaude);
    if (usesPowerShell) assert.match(pacing, /ask them to paste/);
  });

  test('the auditor brief points at rg -uu, never at Bash grep, and keeps the one kinds list', () => {
    const briefs = skillText('audit-swarm-to-fix-batches', 'references', 'briefs.md');
    assert.doesNotMatch(briefs, /Bash grep/);
    assert.match(briefs, /rg -uu/);
    const skill = skillText('audit-swarm-to-fix-batches', 'SKILL.md');
    assert.doesNotMatch(skill, /exploits \(repeatable rewards\), wired on one end/);
    assert.match(skill, /More than 6 agents need the user's opt-in/);
  });

  test('flake-triage proof standard repeats the one failing test, not the suite', () => {
    assert.match(skillText('flake-triage', 'SKILL.md'), /of the one failing test or file \(never the whole suite/);
  });

  test('the scripts of the pipeline and flake-triage default their scratch folder to this client temp folder', { skip: noBash() }, () => {
    for (const script of [MERGE_ITEM, PAR_RUN, path.join(SKILLS_DIR, 'flake-triage', 'scripts', 'repeat_run.sh')]) {
      const text = fs.readFileSync(script, 'utf8');
      assert.match(text, new RegExp(`TMPDIR:-/tmp/${target.tempName}\\}`), path.basename(script));
      assert.doesNotMatch(text, /TMPDIR:-\/tmp\}/, path.basename(script));
    }
  });
});

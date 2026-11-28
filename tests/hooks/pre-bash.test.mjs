// Runs every case in tests/core/pre-bash.cases.json through hooks/cc/pre-bash.js and checks its exit code and output.
// The cases run against the scratch render of each client whose guards read Bash as POSIX shell (claude, opencode);
// the copilot and codex adapter tests run the PowerShell cases. The hook-body tests (size cap, hang inputs, bracket
// depth, broken shell-policy.json) run against every client, their shell commands in that client's dialect.
// The hooks run with TEMP and TMP pointed at a scratch folder, never the real %TEMP%\<client>.
// expect: 0 = allowed, 2 = blocked, "ask" = allowed with a confirmation request, "deny" = refused by a permission
// decision (plan mode), "silent" = allowed with no output.
// Optional: reason = text the block message (or the confirmation reason) must contain, so the case proves which rule
// fired; cwd = the directory the hook is started in (placeholders allowed), mode = the permission mode.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { credentialPathCases, fillPlaceholders, foreignRootCases, guardFileCases, loadCases, placeholderValues, toGitBashPath } from '../core/pre-bash-cases.mjs';
import { REPO_DIR, ALL_CLIENTS, BASH_CLIENTS, describeEachClient, hookEnvironment, makeScratchTemp, SCRATCH_BASE } from '../support/rendered-clients.mjs';

const DEFAULT_CWD = REPO_DIR.replace(/\\/g, '/');
const HOOK_TIMEOUT_MS = 10000;
// the hooks' TEMP: a scratch folder, so no hook log reaches the real %TEMP%\<client>
const TEMP_ROOT = makeScratchTemp('pre-bash-temp');

// The hook's stdout, stderr and exit status, as spawnSync gives them (status null when the timeout killed it).
function spawnHook(hook, input, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hook], { env, timeout: HOOK_TIMEOUT_MS });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status: signal ? null : status, stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8') }));
    child.stdin.on('error', () => {}); // a hook that exits before reading all of its input
    child.stdin.end(input);
  });
}

// The helpers that run one rendered client's pre-bash hook and check what it did. tempRoot = the hooks' TEMP; each
// harness reads only its own hooks.log, so harnesses with their own tempRoot can run hooks at the same time.
function createHarness(target, tempRoot = TEMP_ROOT) {
  const TREE_DIR = target.treeDir;
  const HOOK = path.join(TREE_DIR, 'hooks', 'cc', 'pre-bash.js');
  const PLACEHOLDERS = placeholderValues(TREE_DIR, REPO_DIR, tempRoot);
  const TEMP_NAME = PLACEHOLDERS['@@TEMP_NAME@@'];

  // The command with its @@NAME@@ placeholders filled in; null when one has no value on this machine.
  function resolveCommand(command) {
    return fillPlaceholders(command, PLACEHOLDERS);
  }

  function hookInput(command, options) {
    return JSON.stringify({
      tool_name: options.tool || 'Bash',
      tool_input: options.background ? { command, run_in_background: true } : { command },
      cwd: options.cwd || DEFAULT_CWD,
      permission_mode: options.mode || 'default',
    });
  }

  // a crash is logged as "<hook>: error: ..." and, for a guard that fails open, exits 0: no case may pass through one
  function checkResultOfRun(result, logSizeBefore) {
    const errorLines = hookLogAppendedSince(logSizeBefore).split('\n').filter(line => /: error: /.test(line));
    assert.deepEqual(errorLines, [], 'the hook logged an internal error');
    return { status: result.status, stdout: result.stdout || '', stderr: (result.stderr || '').trim() };
  }

  function runHook(command, options = {}) {
    const logSizeBefore = hookLogSize();
    const result = spawnSync(process.execPath, [options.hook || HOOK], { input: hookInput(command, options), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
      env: hookEnvironment(tempRoot, options.env) });
    return checkResultOfRun(result, logSizeBefore);
  }

  // runHook without blocking the test process, so other harnesses' cases run meanwhile.
  async function runHookAsync(command, options = {}) {
    const logSizeBefore = hookLogSize();
    const result = await spawnHook(options.hook || HOOK, hookInput(command, options), hookEnvironment(tempRoot, options.env));
    return checkResultOfRun(result, logSizeBefore);
  }

  const LOG_FILE = path.join(tempRoot, TEMP_NAME, 'hooks.log');

  function hookLogSize() {
    try {
      return fs.statSync(LOG_FILE).size;
    } catch {
      return 0;
    }
  }

  // What the hook appended to hooks.log since `size` (the whole file when it was rotated meanwhile).
  function hookLogAppendedSince(size) {
    if (hookLogSize() === 0) return '';
    const content = fs.readFileSync(LOG_FILE);
    return (content.length >= size ? content.subarray(size) : content).toString('utf8');
  }

  function hookOutput(stdout) {
    return stdout.trim() === '' ? null : JSON.parse(stdout).hookSpecificOutput;
  }

  function permissionDecision(stdout) {
    const output = hookOutput(stdout);
    return output ? output.permissionDecision : null;
  }

  function checkResult(result, expect, reason) {
    const details = `stderr: ${result.stderr || '(none)'}; stdout: ${result.stdout || '(none)'}`;
    if (reason !== undefined) {
      const decided = expect === 'ask' || expect === 'deny';
      const message = decided ? hookOutput(result.stdout).permissionDecisionReason : result.stderr;
      assert.ok(message.includes(reason), `expected the message to name "${reason}"; ${details}`);
    }
    if (expect === 'ask' || expect === 'deny') {
      assert.equal(result.status, 0, details);
      assert.equal(permissionDecision(result.stdout), expect, details);
    } else if (expect === 'silent') {
      assert.equal(result.status, 0, details);
      assert.equal(result.stdout, '', details);
      assert.equal(result.stderr, '', details);
    } else {
      assert.equal(result.status, expect, details);
      // allowed means no decision at all: a plan-mode deny with exit 0 is no pass either
      if (expect === 0) assert.ok(!['ask', 'deny'].includes(permissionDecision(result.stdout)), details);
    }
  }

  return { HOOK, TEMP_NAME, resolveCommand, runHook, runHookAsync, checkResult };
}

// The case tests run this many hooks at once, each harness with its own scratch TEMP (so its hooks.log check sees
// only its own case); every case is still its own test, checked and reported by name. One per core, but no more than
// the free RAM holds at HOOK_RAM_BYTES per hook process (a hook's node is ~50 MB; the rest is room for its children),
// so a small PC (8 GB, under 1 GB free) does not page and run the hooks out of their time budgets.
const HOOK_RAM_BYTES = 128 * 1024 * 1024;
const CASE_CONCURRENCY = Math.max(1, Math.min(os.availableParallelism(), Math.floor(os.freemem() / HOOK_RAM_BYTES)));

// CASE_CONCURRENCY harnesses for one client; withHarness lends one to a case while it runs.
function createHarnessPool(target) {
  const free = Array.from({ length: CASE_CONCURRENCY }, (_, index) => {
    const tempRoot = makeScratchTemp(`pre-bash-temp-${target.id}-${index}`);
    // the client's temp folder exists from the start in every harness, as it does once the first hook has logged
    fs.mkdirSync(path.join(tempRoot, target.tempName), { recursive: true });
    return createHarness(target, tempRoot);
  });
  return async function withHarness(body) {
    const harness = free.pop();
    assert.ok(harness, `more than ${CASE_CONCURRENCY} cases ran at once`);
    try {
      return await body(harness);
    } finally {
      free.push(harness);
    }
  };
}

describeEachClient(BASH_CLIENTS, target => {
  const TREE_DIR = target.treeDir;
  const { TEMP_NAME, resolveCommand, runHook, checkResult } = createHarness(target);
  // one cases file for every client, its placeholders filled in for this client's tree
  const CASES = loadCases();
  const TIMING_RUNS = 5;
  // Each long command is timed against a one-word command run right before it, both with the whole node start-up, so
  // a busy PC slows both alike; a quadratic scan makes the long one many times slower (seconds against ~0.1 s).
  // Measured 2026-11-16 on a quiet PC: 1.3 to 2.3 times.
  const TIMING_RATIO_LIMIT = 4;
  const BASELINE_COMMAND = 'echo x';
  const TIMING_COMMAND_BYTES = 5000;

  function timedRun(command) {
    const start = process.hrtime.bigint();
    const result = runHook(command);
    const milliseconds = Number(process.hrtime.bigint() - start) / 1e6;
    assert.equal(result.status, 0, result.stderr);
    return milliseconds;
  }

  function median(values) {
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.floor(sorted.length / 2)];
  }

  // Median of TIMING_RUNS ratios long / one-word, each pair run back to back.
  function assertCloseToBaseline(command) {
    const ratios = [];
    const longTimes = [];
    const baselineTimes = [];
    for (let run = 0; run < TIMING_RUNS; run++) {
      const baseline = timedRun(BASELINE_COMMAND);
      const long = timedRun(command);
      baselineTimes.push(baseline);
      longTimes.push(long);
      ratios.push(long / baseline);
    }
    const ratio = median(ratios);
    assert.ok(ratio < TIMING_RATIO_LIMIT,
      `${command.length} bytes take ${ratio.toFixed(1)} times a one-word command (median ${median(longTimes).toFixed(0)} ms against ${median(baselineTimes).toFixed(0)} ms)`);
  }

  const withHarness = createHarnessPool(target);
  describe('cases', { concurrency: CASE_CONCURRENCY }, () => {
    // Every foreignRoots entry of this client, generated from its client.json (tests/core/pre-bash-cases.mjs).
    for (const testCase of foreignRootCases(TREE_DIR)) {
      test(`foreign root: ${testCase.name} -> ${testCase.expect}`, () => withHarness(async harness => {
        harness.checkResult(await harness.runHookAsync(testCase.command, { tool: testCase.tool, env: testCase.env }), testCase.expect, testCase.reason);
      }));
    }

    // Every installed guard of this client (<config dir>/hooks/ and its guardFiles), generated the same way.
    for (const testCase of guardFileCases(TREE_DIR)) {
      test(`installed guard: ${testCase.name} -> ${testCase.expect}`, () => withHarness(async harness => {
        harness.checkResult(await harness.runHookAsync(testCase.command, { tool: testCase.tool }), testCase.expect, testCase.reason);
      }));
    }

    // Every credential store of this client (client.json credentialPaths) in a scratch home, config dir and variable
    // folder, the file present (SECRETS-06).
    for (const testCase of credentialPathCases(TREE_DIR, makeScratchTemp('pre-bash-credentials'))) {
      fs.mkdirSync(path.dirname(testCase.file), { recursive: true });
      fs.writeFileSync(testCase.file, '{}\n');
      test(`credential store: ${testCase.name} -> ${testCase.expect}`, () => withHarness(async harness => {
        harness.checkResult(await harness.runHookAsync(testCase.command, { tool: testCase.tool, env: testCase.env }), testCase.expect, testCase.reason);
      }));
    }

    for (const testCase of CASES) {
      const mode = testCase.mode ? ` [${testCase.mode}]` : '';
      const background = testCase.background ? ' [background]' : '';
      const where = testCase.cwd ? ` (in ${testCase.cwd})` : '';
      const name = `${testCase.tool} ${JSON.stringify(testCase.command)}${mode}${background}${where} -> ${testCase.expect}`;
      const unresolved = resolveCommand(testCase.command) === null || (testCase.cwd !== undefined && resolveCommand(testCase.cwd) === null);
      const skip = unresolved ? 'a placeholder has no value on this machine' : false;
      test(name, { skip }, () => withHarness(async harness => {
        // the placeholders of the harness's own TEMP, the folder its hook runs with
        const command = harness.resolveCommand(testCase.command);
        const cwd = testCase.cwd === undefined ? undefined : harness.resolveCommand(testCase.cwd);
        harness.checkResult(await harness.runHookAsync(command, { ...testCase, cwd }), testCase.expect, testCase.reason);
      }));
    }
  });

  // Shell writes outside the temp folder: allowed into an existing work folder outside every git work tree, refused
  // inside a repo, into a folder that does not exist, or into this client's own config dir.
  test('a shell write into a work folder outside every repo -> 0; into a repo, a missing folder or the config dir -> 2', () => {
    const scratch = makeScratchTemp('pre-bash-work');
    const work = path.join(scratch, 'work').replace(/\\/g, '/');
    const repo = path.join(scratch, 'repo').replace(/\\/g, '/');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    checkResult(runHook(`echo x > "${work}/out.txt"`), 0);
    checkResult(runHook('echo x > out.txt && echo y >> notes.md', { cwd: work }), 0);
    checkResult(runHook(`node build.js | tee "${work}/build.log"`), 0);
    checkResult(runHook(`echo x > "${repo}/src/f.txt"`), 2, 'shell writes to');
    checkResult(runHook('echo x > f.txt', { cwd: `${repo}/src` }), 2, 'shell writes to');
    checkResult(runHook(`echo x > "${work}/missing/out.txt"`), 2, 'shell writes to');
    checkResult(runHook(`echo x > "${work}/$NAME.txt"`), 2, 'shell writes to');
    // a bare repo, a junction that leads into a repo, the home folder itself and the app-data folder
    const bare = path.join(scratch, 'bare.git');
    for (const entry of ['objects', 'refs']) fs.mkdirSync(path.join(bare, entry), { recursive: true });
    fs.writeFileSync(path.join(bare, 'HEAD'), 'ref: refs/heads/main\n');
    checkResult(runHook(`echo x > "${bare.replace(/\\/g, '/')}/hooks-probe"`), 2, 'shell writes to');
    if (process.platform === 'win32') {
      fs.symlinkSync(repo, path.join(work, 'link'), 'junction');
      checkResult(runHook(`echo x > "${work}/link/src/f.txt"`), 2, 'shell writes to');
    }
    checkResult(runHook(`echo x > "${os.homedir().replace(/\\/g, '/')}/probe.txt"`), 2, 'shell writes to');
    if (process.env.APPDATA) checkResult(runHook(`echo x > "${process.env.APPDATA.replace(/\\/g, '/')}/probe.txt"`), 2, 'shell writes to');
  });

  // dotnet run: a console project runs to its end; a web SDK, WinExe or launchSettings.json applicationUrl project, or
  // one that cannot be read, is a server or a window (G4G5-03)
  test('dotnet run is refused for a web, window or unreadable project and allowed for a console project', () => {
    const scratch = makeScratchTemp('pre-bash-dotnet');
    const projects = {
      console: '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>',
      web: '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
      window: '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>WinExe</OutputType></PropertyGroup></Project>',
      launch: '<Project Sdk="Microsoft.NET.Sdk"></Project>',
      worker: '<Project Sdk="Microsoft.NET.Sdk.Worker"></Project>',
      blazor: '<Project Sdk="Microsoft.NET.Sdk.BlazorWebAssembly"></Project>',
      aspire: '<Project Sdk="Microsoft.NET.Sdk"><Sdk Name="Aspire.AppHost.Sdk" Version="9.0.0" /></Project>',
      maui: '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><UseMaui>true</UseMaui></PropertyGroup></Project>',
    };
    for (const [name, text] of Object.entries(projects)) {
      fs.mkdirSync(path.join(scratch, name), { recursive: true });
      fs.writeFileSync(path.join(scratch, name, `${name}.csproj`), text);
    }
    fs.mkdirSync(path.join(scratch, 'launch', 'Properties'));
    fs.writeFileSync(path.join(scratch, 'launch', 'Properties', 'launchSettings.json'), '{"profiles":{"x":{"applicationUrl":"http://localhost:5000"}}}');
    fs.mkdirSync(path.join(scratch, 'empty'));
    const root = scratch.replace(/\\/g, '/');
    const REFUSAL = 'dev servers are not started from';
    checkResult(runHook(`dotnet run --project ${root}/console -- --help`), 0);
    checkResult(runHook(`dotnet run --project=${root}/console/console.csproj`), 0);
    checkResult(runHook('dotnet run -c Release', { cwd: `${root}/console` }), 0);
    checkResult(runHook(`dotnet run --project ${root}/web`), 2, REFUSAL);
    checkResult(runHook(`dotnet run --project ${root}/window`), 2, REFUSAL);
    checkResult(runHook(`dotnet run --project ${root}/launch`), 2, REFUSAL);
    checkResult(runHook(`dotnet run --project ${root}/empty`), 2, REFUSAL);
    checkResult(runHook(`dotnet run --project ${root}/missing`), 2, REFUSAL);
    checkResult(runHook('dotnet run', { cwd: `${root}/web` }), 2, REFUSAL);
    for (const name of ['worker', 'blazor', 'aspire', 'maui']) {
      checkResult(runHook(`dotnet run --project ${root}/${name}`), 2, REFUSAL);
    }
    // -p names the project that runs, not the one in the current folder
    checkResult(runHook(`dotnet run -p ${root}/worker`, { cwd: `${root}/console` }), 2, REFUSAL);
    checkResult(runHook(`dotnet run -p ${root}/console`, { cwd: `${root}/worker` }), 0);
  });

  // A search or a catch-all glob that reaches a secret file on disk reads it, as the Grep tool's search would: rg lists
  // the files its flags choose (hidden and ignored ones only with -u/--hidden), cat dir/* matches them (SECRETS-05)
  test('rg and a catch-all glob are refused when they reach a secret file on disk', () => {
    const scratch = makeScratchTemp('pre-bash-secret-search');
    fs.mkdirSync(path.join(scratch, 'keys'), { recursive: true });
    fs.mkdirSync(path.join(scratch, 'src'), { recursive: true });
    // fake secret files: their names, not their contents, make them secret
    fs.writeFileSync(path.join(scratch, 'keys', 'id_ed25519'), 'fake\n');
    fs.writeFileSync(path.join(scratch, '.env'), 'FAKE=1\n');
    fs.mkdirSync(path.join(scratch, 'app'), { recursive: true });
    fs.writeFileSync(path.join(scratch, 'app', '.env'), 'FAKE=1\n');
    fs.writeFileSync(path.join(scratch, 'src', 'app.ts'), 'export {};\n');
    const root = scratch.replace(/\\/g, '/');
    const options = { cwd: root };
    const REFUSAL = 'never read secrets from the shell';
    checkResult(runHook('rg BEGIN keys', options), 2, 'id_ed25519 is a secret file this search would read');
    checkResult(runHook('rg -l BEGIN', options), 2, REFUSAL);
    checkResult(runHook('rg -uu PASSWORD app', options), 2, '.env is a secret file this search would read');
    checkResult(runHook('rg -uu PASSWORD', options), 2, REFUSAL);
    checkResult(runHook('rg --hidden -e PASSWORD .', options), 2, REFUSAL);
    checkResult(runHook(`rg -n BEGIN "${root}/keys"`), 2, REFUSAL);
    checkResult(runHook('cat keys/*', options), 2, REFUSAL);
    checkResult(runHook('Get-Content keys/*', { ...options, tool: 'PowerShell' }), 2, REFUSAL);
    // PowerShell's * matches the dot name .env, bash's * does not
    checkResult(runHook('Get-Content *', { ...options, tool: 'PowerShell' }), 2, REFUSAL);
    checkResult(runHook('cat *', options), 0);
    // no secret file among the files read: plain rg skips the hidden .env, src and -g '*.ts' hold none
    checkResult(runHook('rg PASSWORD src', options), 0);
    checkResult(runHook('rg PASSWORD app', options), 0);
    checkResult(runHook('rg -uu PASSWORD src', options), 0);
    checkResult(runHook("rg -g '*.ts' BEGIN", options), 0);
    checkResult(runHook('rg --files', options), 0);
    checkResult(runHook('cat src/*', options), 0);
    checkResult(runHook('ls keys/*', options), 0);
    // rg searches its input, not the folder
    checkResult(runHook('echo x | rg BEGIN', options), 0);
    // a cd before the search by ;, a line break, ||, a subshell or pushd (Set-Location, sl, Push-Location) may have
    // moved it into the folder (rr-late review 2, LG)
    const inSrc = { cwd: `${root}/src` };
    for (const command of ['cd ../keys; rg BEGIN', 'cd ../keys\nrg BEGIN', '(cd ../keys; rg BEGIN)', 'pushd ../keys; rg BEGIN',
      'cd ../keys || rg BEGIN']) {
      checkResult(runHook(command, inSrc), 2, 'id_ed25519 is a secret file this search would read');
    }
    for (const command of ['Set-Location ../keys; rg BEGIN', 'sl ../keys; rg BEGIN', 'Push-Location ../keys; rg BEGIN',
      'cd ../keys\nrg BEGIN']) {
      checkResult(runHook(command, { ...inSrc, tool: 'PowerShell' }), 2, 'id_ed25519 is a secret file this search would read');
    }
    // every folder the line changed to stays (cd -, popd and Pop-Location go back; a failed cd stays), a glued -Path:
    // value, a quoted $( ) of fixed text and a for-loop variable are followed (final review LG-1..3)
    for (const command of ['cd ../keys; cd ../src; cd -; rg BEGIN', 'cd ../keys; cd ../nosuch; rg BEGIN',
      'pushd ../keys; pushd ../src; popd; rg BEGIN', "pwsh -c 'Set-Location -Path:../keys; rg BEGIN'",
      'cd "$(printf %s ../keys)"; rg BEGIN', 'for d in ../keys; do cd "$d"; rg BEGIN; done',
      'for d in ../src ../keys; do cd $d; rg BEGIN; done']) {
      checkResult(runHook(command, inSrc), 2, 'id_ed25519 is a secret file this search would read');
    }
    for (const command of ['cd ../keys; Push-Location ../src; Pop-Location; rg BEGIN', 'Set-Location -Path:../keys; rg BEGIN',
      'Push-Location -LiteralPath:../keys; rg BEGIN', 'Set-Location -LP:../keys; rg BEGIN', 'cd -Path:..\\keys; rg BEGIN']) {
      checkResult(runHook(command, { ...inSrc, tool: 'PowerShell' }), 2, 'id_ed25519 is a secret file this search would read');
    }
    checkResult(runHook('rg BEGIN', inSrc), 0);
    checkResult(runHook('cd ../src; rg BEGIN', inSrc), 0);
    checkResult(runHook('cd ../app; cd ../src; rg BEGIN', inSrc), 0);
    checkResult(runHook('Set-Location ../src; rg BEGIN', { ...inSrc, tool: 'PowerShell' }), 0);
    checkResult(runHook('Set-Location -PassThru ../src; rg BEGIN', { ...inSrc, tool: 'PowerShell' }), 0);
    // a followed cd to a Git Bash path (/tmp is TEMP) is searched there; a pipe after a ) still feeds rg
    const tempIsRoot = { ...inSrc, env: { TEMP: root, TMP: root } };
    checkResult(runHook('cd /tmp/keys && rg BEGIN', tempIsRoot), 2, 'id_ed25519 is a secret file this search would read');
    checkResult(runHook('cd /tmp/keys && diff <(echo a) <(echo b) | rg BEGIN', tempIsRoot), 0);
    checkResult(runHook('cd ../keys && diff <(echo a) <(echo b) | rg BEGIN', inSrc), 0);
    checkResult(runHook('cd ../keys && diff <(echo a) <(echo b) | rg BEGIN .', inSrc), 2, REFUSAL);
  });

  // The refusals name rg, fd and tokei: on a PC without them the hint says how to install them and what to use meanwhile
  // (Z6-05, G4G5-10)
  test('a refusal that names a missing tool says how to install it and what to use meanwhile', () => {
    const emptyPath = makeScratchTemp('pre-bash-no-tools');
    const withoutTools = { PATH: emptyPath };
    const INSTALL_NOTE = 'not installed';
    checkResult(runHook('grep -r foo .', { env: withoutTools }), 2, `Use: rg (${INSTALL_NOTE}`);
    checkResult(runHook('grep -r foo .', { env: withoutTools }), 2, 'meanwhile git grep -n');
    checkResult(runHook('findstr foo x.txt', { env: withoutTools }), 2, `Use: rg (${INSTALL_NOTE}`);
    checkResult(runHook('find . -name x', { env: withoutTools }), 2, `Use: fd (${INSTALL_NOTE} → skill fresh-pc-setup; meanwhile git ls-files)`);
    checkResult(runHook('wc -l a.txt', { env: withoutTools }), 2, `tokei (${INSTALL_NOTE}`);
    checkResult(runHook('grep -r foo .'), 2, 'Use: rg.');
  });

  // The refusal of a sleep holds no loop or curl advice; a loop holds the tail advice, and the curl advice only when
  // it names a request tool (G4G5-06)
  test('the wait refusals are short for a sleep and name curl only for a loop that requests', () => {
    const MAX_SLEEP_HINT_BYTES = 150;
    const sleepRefusal = runHook('sleep 40');
    // each client's own way to wait (client.json waitHint, from its phrases.json wait-hint): no other client's mechanism
    checkResult(sleepRefusal, 2, `Use: ${target.client.waitHint}`);
    assert.doesNotMatch(sleepRefusal.stderr, /curl|tail -n 20/);
    const hint = sleepRefusal.stderr.slice(sleepRefusal.stderr.indexOf('Use: '));
    assert.ok(Buffer.byteLength(hint) < MAX_SLEEP_HINT_BYTES, hint);
    const plainLoop = runHook('while true; do sleep 1; done');
    checkResult(plainLoop, 2, 'tail -n 20');
    assert.doesNotMatch(plainLoop.stderr, /curl/);
    checkResult(runHook('while ! curl -fs localhost:3000; do sleep 1; done'), 2, 'curl --retry 30');
  });

  // Reverse-engineering targets (core/hooks/cc/re-artifacts.js): git add, stage, update-index --add, mv and commit -a
  // refuse a target of .agents/project/re/targets.json or a built-in file type, only in a repo that has .agents/project/re/.
  describe('reverse-engineering targets', () => {
    const GIT_ARGUMENTS = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
    const REFUSAL = 'would stage';

    function git(folder, ...args) {
      return spawnSync('git', [...GIT_ARGUMENTS, ...args], { cwd: folder, encoding: 'utf8', timeout: 20000 });
    }

    // A repo in a scratch folder: `files` (name -> text) written, `tracked` of them committed, `reFolder` = whether it has
    // .agents/project/re/ (with `targets`, text of targets.json, when given), .gitignore = `ignore`.
    function makeRepo(name, { files, tracked = [], reFolder = false, targets, ignore = '' }) {
      const folder = path.join(makeScratchTemp(`pre-bash-re-${name}`), 'repo');
      fs.mkdirSync(folder, { recursive: true });
      git(folder, 'init', '-q');
      if (reFolder) fs.mkdirSync(path.join(folder, '.agents', 'project', 're'), { recursive: true });
      if (targets !== undefined) fs.writeFileSync(path.join(folder, '.agents', 'project', 're', 'targets.json'), targets);
      fs.writeFileSync(path.join(folder, '.gitignore'), ignore);
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
        fs.writeFileSync(path.join(folder, file), text);
      }
      if (tracked.length > 0) {
        git(folder, 'add', '-f', '.gitignore', ...tracked);
        assert.equal(git(folder, 'commit', '-q', '-m', 'start').status, 0);
      }
      return folder.replace(/\\/g, '/');
    }

    const TARGETS = JSON.stringify({ targets: [{ name: 'mygame', sha256: 'ab', patterns: ['target/**', '*.dat', '/dumps/'] }] });
    const SOURCES = { 'src/app.ts': 'a', 'notes.md': 'n' };
    const ARTIFACTS = { 'game.ISO': 'x', 'bios.bin': 'x', 'fw/img.uf2': 'x', 'Proj.rep/x.txt': 'x', 'p.gpr': 'x', 'save.dat': 'x',
      'target/dump.txt': 'x', 'dumps/a.txt': 'x', 're-work/x.iso': 'x', 'tool.Exe': 'x' };

    test('a target or a built-in type is refused in every form; sources and ignored files pass', () => {
      const repo = makeRepo('block', { files: { ...SOURCES, ...ARTIFACTS, 'ok/readme.txt': 'r' }, tracked: ['src/app.ts', 'tool.Exe'],
        reFolder: true, targets: TARGETS, ignore: 're-work/\n' });
      fs.writeFileSync(path.join(repo, 'tool.Exe'), 'changed');
      const blocked = ['git add game.ISO', 'git add -- bios.bin', 'git stage fw/img.uf2', 'git add .', 'git add -A', 'git add --all', 'git add -u',
        'git add fw', 'git add Proj.rep', 'git add p.gpr', 'git add save.dat', 'git add target', 'git add dumps', 'git add -f re-work/x.iso',
        'git add notes.md game.ISO', 'git update-index --add game.ISO', 'git update-index --add --cacheinfo 100644,e69de29bb2d1d6434b8b29ae775ad8c2e48c5391,x.iso',
        'git mv src/app.ts app.iso', 'git commit -a -m x', 'git commit -am x', 'git commit --all -m x', 'git commit -m x --all'];
      for (const command of blocked) checkResult(runHook(command, { cwd: repo }), 2, REFUSAL);
      // from a sub folder, with -C, in PowerShell
      checkResult(runHook('git add ../game.ISO', { cwd: `${repo}/src` }), 2, REFUSAL);
      checkResult(runHook(`git -C "${repo}" add game.ISO`, { cwd: DEFAULT_CWD }), 2, REFUSAL);
      checkResult(runHook('git add game.ISO', { cwd: repo, tool: 'PowerShell' }), 2, REFUSAL);
      checkResult(runHook('git add game.ISO', { cwd: repo }), 2, 'keep targets in <temp>/re/<target>/');
      checkResult(runHook('git add target', { cwd: repo }), 2, 'target "mygame"');
      const allowed = ['git add src/app.ts', 'git add notes.md ok', 'git add ok/readme.txt', 'git add re-work', 'git status', 'git commit -m x',
        'git update-index --refresh', 'git update-index --add notes.md', 'git log --oneline'];
      for (const command of allowed) checkResult(runHook(command, { cwd: repo }), 0);
    });

    // RR-FG-03: a commit with paths takes only those paths, so a target staged earlier is no reason to refuse it; -i or a
    // plain commit takes the index, so it is.
    test('git commit with paths ignores a staged target it would not commit, but not with -i or without paths', () => {
      const repo = makeRepo('commit-paths', { files: { ...SOURCES, 'game.ISO': 'x' }, tracked: ['src/app.ts'], reFolder: true, targets: TARGETS });
      fs.writeFileSync(path.join(repo, 'src/app.ts'), 'changed');
      assert.equal(git(repo, 'add', '-f', 'game.ISO').status, 0);
      for (const command of ['git commit -m x src/app.ts', 'git commit -m x -- src/app.ts']) checkResult(runHook(command, { cwd: repo }), 0);
      for (const command of ['git commit -m x', 'git commit -i -m x src/app.ts', 'git commit --include -m x src/app.ts', 'git commit -m x game.ISO',
        'git commit -am x']) checkResult(runHook(command, { cwd: repo }), 2, REFUSAL);
    });

    test('a repo whose changes are sources only, or without .agents/project/re/, takes the same files', () => {
      const clean = makeRepo('clean', { files: SOURCES, tracked: ['src/app.ts'], reFolder: true, targets: TARGETS });
      fs.writeFileSync(path.join(clean, 'src/app.ts'), 'changed');
      for (const command of ['git add .', 'git add -A', 'git add --all', 'git stage src', 'git mv src/app.ts src/app2.ts',
        'git commit -am x', 'git commit --all -m x']) checkResult(runHook(command, { cwd: clean }), 0);
      // no targets.json: the built-in list alone
      const builtIn = makeRepo('builtin', { files: { ...SOURCES, 'a.nes': 'x' }, reFolder: true });
      checkResult(runHook('git add .', { cwd: builtIn }), 2, REFUSAL);
      checkResult(runHook('git add notes.md', { cwd: builtIn }), 0);
      const withoutRe = makeRepo('no-re', { files: { ...SOURCES, ...ARTIFACTS }, tracked: ['tool.Exe'] });
      fs.writeFileSync(path.join(withoutRe, 'tool.Exe'), 'changed');
      for (const command of ['git add .', 'git add -A', 'git add game.ISO bios.bin', 'git stage fw', 'git update-index --add game.ISO',
        'git commit -am x']) checkResult(runHook(command, { cwd: withoutRe }), 0);
    });

    test('git names from a sub folder, a Git Bash -C, pathspec files, unknown names and deletions', () => {
      const repo = makeRepo('review', { files: { ...SOURCES, ...ARTIFACTS, 'target/t.txt': 'x', 'old.iso': 'x', 'tool.list': 'tool.Exe\n',
        'src.list': 'src/app.ts\n' }, tracked: ['src/app.ts', 'tool.Exe', 'target/t.txt', 'old.iso'], reFolder: true, targets: TARGETS });
      fs.writeFileSync(path.join(repo, 'tool.Exe'), 'changed');
      fs.writeFileSync(path.join(repo, 'target/t.txt'), 'changed');
      fs.rmSync(path.join(repo, 'old.iso'));
      const inSource = { cwd: `${repo}/src` };
      // 1: git prints names from the repo top, the pattern is from the top too
      checkResult(runHook('git add ../target', inSource), 2, REFUSAL);
      checkResult(runHook('git add -A', inSource), 2, REFUSAL);
      checkResult(runHook('git commit -am x', inSource), 2, REFUSAL);
      checkResult(runHook('cd src && git add -u', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git add app.ts', inSource), 0);
      // 3: a Git Bash path after -C
      checkResult(runHook(`git -C ${toGitBashPath(repo)} add game.ISO`, { cwd: DEFAULT_CWD }), 2, REFUSAL);
      checkResult(runHook(`git -C ${toGitBashPath(repo)} status`, { cwd: DEFAULT_CWD }), 0);
      // 4 and 11: a pathspec file, from standard input or a file
      checkResult(runHook('git add --pathspec-from-file=-', { cwd: repo }), 2, 'could not be checked');
      checkResult(runHook('git add --pathspec-from-file tool.list', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git commit -m x --pathspec-from-file=tool.list', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git commit -m x --pathspec-from-file=src.list', { cwd: repo }), 0);
      // 5: names from xargs, fd -x and variables cannot be listed
      for (const command of ['ls | xargs git add', 'fd -t f | xargs -n1 git add', 'fd -t f -x git add {}', 'git add $files', 'git mv $a $b']) {
        checkResult(runHook(command, { cwd: repo }), 2, 'could not be checked');
      }
      checkResult(runHook('git commit -m "$msg"', { cwd: repo }), 0);
      // 6: a deleted target is no new target
      const cleanup = makeRepo('cleanup', { files: { ...SOURCES, 'old.iso': 'x' }, tracked: ['src/app.ts', 'old.iso'], reFolder: true });
      fs.rmSync(path.join(cleanup, 'old.iso'));
      for (const command of ['git add -A', 'git add old.iso', 'git commit -am x']) checkResult(runHook(command, { cwd: cleanup }), 0);
      // 7 and 8: abbreviations, and --index-info adds without --add
      checkResult(runHook('git update-index --ad game.ISO', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git update-index --index-info', { cwd: repo }), 2, 'could not be checked');
      checkResult(runHook('git update-index --add --stdin', { cwd: repo }), 2, 'could not be checked');
      // 10: an interactive add may stage any tracked change
      checkResult(runHook('git add -p', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git add --patch', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git add -p src/app.ts', { cwd: repo }), 0);
      // 2: a one-off config must not run code in the listing
      const marker = path.join(makeScratchTemp('pre-bash-re-marker'), 'pwned.txt').replace(/\\/g, '/');
      const quiet = makeRepo('fsmonitor', { files: SOURCES, tracked: ['src/app.ts'], reFolder: true, targets: TARGETS });
      fs.writeFileSync(path.join(quiet, 'src/app.ts'), 'changed');
      runHook(`git -c "core.fsmonitor=echo pwned > ${marker}" add -u`, { cwd: quiet });
      runHook(`git --config-env=core.fsmonitor=X add -u`, { cwd: quiet, env: { X: `echo pwned > ${marker}` } });
      assert.equal(fs.existsSync(marker), false, 'the listing run executed core.fsmonitor');
    });

    // every file below a folder, as "<relative path>:<size>"
    function objectFiles(folder) {
      const found = [];
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) found.push(...objectFiles(full));
        else found.push(full);
      }
      return found;
    }

    test('commit --pathspec-from-file is read in Node (no object written, no lock); dry runs stage nothing; --git-dir and --work-tree count', () => {
      const repo = makeRepo('round3', { files: { ...SOURCES, 'tool.Exe': 'x', 'tool.list': 'tool.Exe\n', 'quoted.list': '"tool.Exe"\r\n',
        'src.list': 'src/app.ts\n', 'game.ISO': 'x' }, tracked: ['src/app.ts', 'tool.Exe'], reFolder: true, targets: TARGETS });
      fs.writeFileSync(path.join(repo, 'tool.Exe'), 'changed once more');
      fs.writeFileSync(path.join(repo, 'nul.list'), 'tool.Exe\0');
      fs.writeFileSync(path.join(repo, 'up.list'), '../tool.Exe\n');
      const objectsBefore = objectFiles(path.join(repo, '.git', 'objects')).length;
      checkResult(runHook('git commit -m x --pathspec-from-file=tool.list', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git commit -m x --pathspec-from-file=quoted.list', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git commit -m x --pathspec-from-file=nul.list --pathspec-file-nul', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git commit -m x --pathspec-from-file=src.list', { cwd: repo }), 0);
      checkResult(runHook('git commit -m x --pathspec-from-file=missing.list', { cwd: repo }), 2, 'could not be checked');
      checkResult(runHook('git commit -m x --pathspec-from-file=../up.list', { cwd: `${repo}/src` }), 2, REFUSAL);
      assert.equal(objectFiles(path.join(repo, '.git', 'objects')).length, objectsBefore, 'the hook wrote a git object');
      assert.equal(fs.existsSync(path.join(repo, '.git', 'index.lock')), false);
      // a dry run stages nothing; a message that looks like the flag is no dry run
      for (const command of ['git add -n game.ISO', 'git add --dry-run .', 'git add -nA', 'git stage --dry-run -A', 'git commit --dry-run -a',
        'git mv -n src/app.ts app.iso']) checkResult(runHook(command, { cwd: repo }), 0);
      checkResult(runHook('git commit -am "--dry-run"', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git add -- game.ISO', { cwd: repo }), 2, REFUSAL);
      // --git-dir, --work-tree and GIT_DIR / GIT_WORK_TREE point at the repo from anywhere
      const gitDir = `${repo}/.git`;
      for (const command of [`git --git-dir=${gitDir} --work-tree=${repo} add game.ISO`, `git --git-dir ${gitDir} --work-tree ${repo} add game.ISO`,
        `GIT_DIR=${gitDir} GIT_WORK_TREE=${repo} git add game.ISO`, `git --work-tree=${repo} add game.ISO`]) {
        checkResult(runHook(command, { cwd: DEFAULT_CWD }), 2, REFUSAL);
      }
      checkResult(runHook('git --git-dir=.git add game.ISO', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook(`git --git-dir=${gitDir} --work-tree=${repo} add notes.md`, { cwd: DEFAULT_CWD }), 0);
      checkResult(runHook(`GIT_DIR=${gitDir} GIT_WORK_TREE=${repo} git add notes.md`, { cwd: DEFAULT_CWD }), 0);
    });

    test('target globs: ** folders, [classes]', () => {
      const patterns = ['**/x', 'a/**/b', 'cls[0-9].dat', 'neg[!0-9].dat', 'top/**'];
      const repo = makeRepo('globs', { files: { barx: '1', x: '1', 'q/x': '1', 'a/b': '1', 'a/m/b': '1', 'a/mb': '1', 'cls1.dat': '1', 'clsa.dat': '1',
        'nega.dat': '1', 'neg1.dat': '1', 'top/y': '1' }, reFolder: true, targets: JSON.stringify({ targets: [{ name: 'g', patterns }] }) });
      for (const name of ['x', 'q/x', 'a/b', 'a/m/b', 'cls1.dat', 'nega.dat', 'top/y']) checkResult(runHook(`git add ${name}`, { cwd: repo }), 2, REFUSAL);
      for (const name of ['barx', 'a/mb', 'clsa.dat', 'neg1.dat']) checkResult(runHook(`git add ${name}`, { cwd: repo }), 0);
    });

    test('gitignore escapes of re_workspace.py in a pattern match the escaped name (F6-02)', () => {
      const patterns = ['/My\\ Target/', '/app\\[1\\]/', 'plain\\dir/x.dat'];
      const repo = makeRepo('escapes', { files: { 'My Target/a.txt': '1', 'app[1]/b.txt': '1', 'My Other/c.txt': '1', 'plain/dir/x.dat': '1' },
        reFolder: true, targets: JSON.stringify({ targets: [{ name: 'e', patterns }] }) });
      for (const name of ['My Target/a.txt', 'app[1]/b.txt', 'plain/dir/x.dat']) checkResult(runHook(`git add -f "${name}"`, { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git add -f "My Other/c.txt"', { cwd: repo }), 0);
    });

    test('a git global flag with a separate value does not hide the subcommand (F6-01)', () => {
      const repo = makeRepo('attr', { files: { 'game.ISO': 'x', 'notes.md': 'n' }, reFolder: true });
      checkResult(runHook('git --attr-source HEAD add -f game.ISO', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git --shallow-file x add game.ISO', { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git --attr-source HEAD add notes.md', { cwd: repo }), 0);
    });

    test('a git dry run that fails is a failed listing, an unmatched name is not (F6-07)', () => {
      const repo = makeRepo('lock', { files: SOURCES, reFolder: true });
      const lock = path.join(repo, '.git', 'index.lock');
      fs.writeFileSync(lock, '');
      checkResult(runHook('git add notes.md', { cwd: repo }), 2, 'could not be checked');
      fs.rmSync(lock);
      checkResult(runHook('git add notes.md', { cwd: repo }), 0);
      checkResult(runHook('git add missing.txt', { cwd: repo }), 0);
      // a translated git prints the unmatched-name message in another language: the listing reads it in English
      const translated = { cwd: repo, env: { LC_ALL: 'de_DE.UTF-8', LANGUAGE: 'de', LANG: 'de_DE.UTF-8' } };
      checkResult(runHook('git add missing.txt', translated), 0);
    });

    test('a commit checks what is staged, whatever put it there (F6-08); a message after -qm is no pathspec (F6-06)', () => {
      const repo = makeRepo('staged', { files: { ...SOURCES, 'a.iso': 'x', 'plain.txt': 'p' }, tracked: ['src/app.ts', 'plain.txt'], reFolder: true, targets: TARGETS });
      checkResult(runHook('git commit -m x', { cwd: repo }), 0);
      assert.equal(git(repo, 'add', '-f', 'a.iso').status, 0);
      for (const command of ['git commit -m x', 'git commit -qm x', 'git commit --amend --no-edit']) checkResult(runHook(command, { cwd: repo }), 2, REFUSAL);
      checkResult(runHook('git commit --dry-run', { cwd: repo }), 0);
      assert.equal(git(repo, 'rm', '-q', '--cached', 'a.iso').status, 0);
      checkResult(runHook('git commit -m x', { cwd: repo }), 0);
      // a message that looks like a pathspec: nothing is staged by it
      fs.writeFileSync(path.join(repo, 'plain.txt'), 'changed');
      fs.writeFileSync(path.join(repo, 'tool.Exe'), 'x');
      assert.equal(git(repo, 'add', '-f', 'tool.Exe').status, 0);
      assert.equal(git(repo, 'commit', '-q', '-m', 'tool').status, 0);
      fs.writeFileSync(path.join(repo, 'tool.Exe'), 'changed');
      checkResult(runHook('git commit -qm "*"', { cwd: repo }), 0);
      checkResult(runHook('git commit -q -m x -a', { cwd: repo }), 2, REFUSAL);
    });

    test('a file with the size and SHA-256 of a target is refused under any name (F6-09)', () => {
      const bytes = 'firmware bytes';
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const targets = JSON.stringify({ targets: [{ name: 'blob', sha256, size: bytes.length, patterns: [] }, { name: 'folder', sha256, patterns: [] }] });
      const repo = makeRepo('hash', { files: { 'vendor/blob.dat2': bytes, 'vendor/other.dat2': 'x'.repeat(bytes.length), 'vendor/short.dat2': 'x', ...SOURCES },
        reFolder: true, targets });
      checkResult(runHook('git add vendor/blob.dat2', { cwd: repo }), 2, 'a copy of target "blob"');
      checkResult(runHook('git add vendor/other.dat2', { cwd: repo }), 0);
      checkResult(runHook('git add vendor/short.dat2 notes.md', { cwd: repo }), 0);
    });

    test('a git-<name> program on PATH runs before an alias of that name, so no alias lookup is needed (F6-10)', () => {
      const repo = makeRepo('external', { files: SOURCES });
      assert.equal(git(repo, 'config', 'alias.zzext', 'reset --hard').status, 0);
      checkResult(runHook('git zzext', { cwd: repo }), 2, 'never discard changes you did not make');
      // git for Windows does not run a git-<name>.cmd as a program: the alias still runs
      const batchOnly = makeScratchTemp('pre-bash-external-cmd');
      fs.writeFileSync(path.join(batchOnly, 'git-zzext.cmd'), '@echo off\r\n');
      const withBatch = { cwd: repo, env: { PATH: `${batchOnly}${path.delimiter}${process.env.PATH || process.env.Path}` } };
      checkResult(runHook('git zzext', withBatch), 2, 'never discard changes you did not make');
      const programs = makeScratchTemp('pre-bash-external');
      fs.writeFileSync(path.join(programs, 'git-zzext'),'#!/bin/sh\n', { mode: 0o755 });
      const withProgram = { cwd: repo, env: { PATH: `${programs}${path.delimiter}${process.env.PATH || process.env.Path}` } };
      checkResult(runHook('git zzext', withProgram), 0);
    });

    test('an unreadable targets.json refuses only the staging commands', () => {
      for (const [name, text] of [['broken', '{ nope'], ['shape', '{"targets": 3}'], ['patterns', '{"targets":[{"name":"x","patterns":[1]}]}']]) {
        const repo = makeRepo(`bad-${name}`, { files: SOURCES, tracked: ['src/app.ts'], reFolder: true, targets: text });
        for (const command of ['git add src/app.ts', 'git stage .', 'git commit -am x', 'git mv src/app.ts b.ts', 'git update-index --add notes.md']) {
          checkResult(runHook(command, { cwd: repo }), 2, 'targets.json');
        }
        for (const command of ['git status', 'git commit -m x', 'git log --oneline', 'git diff', 'git update-index --refresh']) {
          checkResult(runHook(command, { cwd: repo }), 0);
        }
      }
    });
  });

  // A duplicate adds run time and no coverage, and hides which of two copies a later edit was meant for.
  test('pre-bash.cases.json holds no case twice', () => {
    const seen = new Map();
    const duplicates = [];
    CASES.forEach((testCase, index) => {
      const key = JSON.stringify([testCase.tool, testCase.command, testCase.mode || null, testCase.cwd || null, testCase.background || null]);
      if (seen.has(key)) duplicates.push(`case ${index + 1} repeats case ${seen.get(key) + 1}: ${key}`);
      else seen.set(key, index);
    });
    assert.deepEqual(duplicates, []);
  });

  // A realistic multi-line command of about 5 KB: cd chains, pipes, heredocs into temp, git and search calls.
  function timingCommand() {
    const lines = [];
    for (let index = 0; lines.join('\n').length < TIMING_COMMAND_BYTES; index++) {
      lines.push(`cd /tmp/${TEMP_NAME}/build-${index} && npm run build -- --mode production 2>&1 | head -n 40`);
      lines.push(`rg -n --glob '*.ts' "export function step${index}" src/ | head -n 20`);
      lines.push(`cat > /tmp/${TEMP_NAME}/notes-${index}.md <<'EOF'\n# Step ${index}\nconst value = a > b ? "x" : 'y';\nEOF`);
      lines.push(`git -C "${DEFAULT_CWD}" log --oneline -n 5 -- src/step${index}.ts`);
      lines.push(`node scripts/check.js --input "data/${index}.json" > /tmp/${TEMP_NAME}/check-${index}.txt 2>&1 || echo "failed ${index}"`);
    }
    return lines.join('\n');
  }

  test(`a ~${TIMING_COMMAND_BYTES / 1000} KB command takes under ${TIMING_RATIO_LIMIT} times a one-word command (median of ${TIMING_RUNS})`, () => {
    assertCloseToBaseline(timingCommand());
  });

  // A ~10 KB pipeline is the shape that was quadratic (feedsShell rescanned the rest per command);
  // the ;-chain and &&-chain are the other long shapes. Each must stay well under the hook timeout.
  const LONG_CHAIN_BYTES = 10000;
  function longChain(joiner) {
    const parts = [];
    while (parts.join(joiner).length < LONG_CHAIN_BYTES) parts.push('echo x');
    return parts.join(joiner);
  }

  for (const [label, joiner] of [['|', ' | '], [';', ' ; '], ['&&', ' && ']]) {
    test(`a ~${LONG_CHAIN_BYTES / 1000} KB ${label}-chain takes under ${TIMING_RATIO_LIMIT} times a one-word command (median of ${TIMING_RUNS})`, () => {
      assertCloseToBaseline(longChain(joiner));
    });
  }

});

describeEachClient(ALL_CLIENTS, target => {
  const { HOOK, TEMP_NAME, runHook, checkResult } = createHarness(target);
  // the command form per shell dialect: 'tool-name' (claude, opencode) reads a Bash tool call as POSIX shell
  const POWERSHELL = target.client.shellDialect === 'powershell';
  const FIND_COMMAND = POWERSHELL ? 'cd x; Get-ChildItem -Recurse' : 'cd x && find .';
  const FIND_REASON = POWERSHELL ? 'Get-ChildItem -Recurse is blocked' : 'find is blocked';

  test('a command over the size cap is blocked rather than risk a timeout', () => {
    // harmless commands only, so the block can come from the cap alone
    const command = 'echo x; '.repeat(9000);
    assert.ok(command.length > 64 * 1024);
    const result = runHook(command);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /too large to check/);
  });

  test('a large heredoc over the size cap is pointed to the edit tool', () => {
    const command = `cat > /tmp/${TEMP_NAME}/data.txt <<'EOF'\n${'line of data\n'.repeat(6000)}EOF`;
    assert.ok(command.length > 64 * 1024);
    const result = runHook(command);
    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes(`${target.client.toolNames.edit} tool for large text`), result.stderr);
  });

  // Inputs that once hung the hook (a timed-out hook lets the command run): each must end quickly, blocked or not.
  const HANG_INPUTS = [
    ['PowerShell', "$a = @'\ntext\n'@\n$b = @'"],
    ['PowerShell', '"@ #"\n@"'],
    ['Bash', `cat ${'*'.repeat(30)}b`],
    ['Bash', Array.from({ length: 2000 }, () => `${'*'.repeat(30)}b`).join(' ').replace(/^/, 'cat ')],
    ['PowerShell', '{'.repeat(65000)],
    ['PowerShell', '{\n'.repeat(32000)],
    ['Bash', '{ '.repeat(32000)],
    // a Start-Process list with a computed part, 3,000 items 10 deep and 15,000 flat (final review GPS-6)
    ['PowerShell', `Start-Process git -ArgumentList ${'@('.repeat(10)}${Array(3000).fill("'a'").join(',')},(Get-Date)${')'.repeat(10)}`],
    ['PowerShell', `Get-Content @(${Array(15000).fill("'a'").join(',')},(gd))`],
  ];
  const HANG_LIMIT_MS = 2000;
  // Milliseconds of one hook run, node start-up included.
  function timedHookRun(command, tool) {
    const started = performance.now();
    const result = runHook(command, { tool });
    return { result, milliseconds: performance.now() - started };
  }
  for (const [tool, command] of HANG_INPUTS) {
    // The limit is for the hook's check of the input: a one-word command run right before gives the start-up time
    // (node, the hook's modules, its log) to take off, so a slow start on a busy PC does not count.
    test(`checked within ${HANG_LIMIT_MS / 1000} s beyond the hook's start-up: ${tool} ${JSON.stringify(command.slice(0, 40))}`, () => {
      const startup = timedHookRun('echo x', tool);
      assert.equal(startup.result.status, 0, startup.result.stderr);
      const { result, milliseconds } = timedHookRun(command, tool);
      const checking = milliseconds - startup.milliseconds;
      assert.ok(checking < HANG_LIMIT_MS, `took ${milliseconds.toFixed(0)} ms, ${checking.toFixed(0)} ms beyond a one-word command's ${startup.milliseconds.toFixed(0)} ms`);
      assert.notEqual(result.status, null, 'the hook was killed');
    });
  }

  test('the size cap counts bytes, not characters', () => {
    const command = `echo ${'é'.repeat(40000)}`;
    assert.ok(command.length < 64 * 1024 && Buffer.byteLength(command) > 64 * 1024);
    const result = runHook(command);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /too large to check/);
  });

  // The hook's own time budget ends 2 s before the client's timeout; a command that cannot be checked by then is refused.
  const PATHOLOGICAL_INPUTS = [
    ['4000 dot-source words', 'PowerShell', `${'. '.repeat(4000)}git status`, /chains more than 5 dot-source/],
    // about 0.7 ms per root: 16000 short names (base 36, under the 64 KiB cap) outlast the budget on a fast PC too
    ['16000 rg roots', 'Bash', `rg foo ${Array.from({ length: 16000 }, (_, index) => index.toString(36)).join(' ')}`, /takes too long to check/],
    ['5000 call-operator pairs', 'PowerShell', '& $x '.repeat(5000), /takes too long to check/],
  ];
  for (const [label, tool, command, expectedMessage] of PATHOLOGICAL_INPUTS) {
    test(`pathological input is refused within the hook's time: ${label}`, () => {
      const started = performance.now();
      const result = runHook(command, { tool });
      const milliseconds = performance.now() - started;
      assert.equal(result.status, 2, `status ${result.status} after ${milliseconds.toFixed(0)} ms; ${result.stderr}`);
      assert.match(result.stderr, expectedMessage);
      assert.ok(milliseconds < HOOK_TIMEOUT_MS, `took ${milliseconds.toFixed(0)} ms`);
    });
  }

  for (const [label, hookName, input] of [
    ['pre-bash', 'pre-bash.js', { tool_name: 'Bash', tool_input: { command: 'echo x' } }],
    ['pre-read', 'pre-read.js', { tool_name: 'Read', tool_input: { file_path: 'x.txt' } }],
    ['pre-edit-write', 'pre-edit-write.js', { tool_name: 'Write', tool_input: { file_path: 'x.txt', content: 'x' } }],
  ]) {
    test(`${label} refuses (exit 2) when it crashes inside`, () => {
      const folder = path.join(TEMP_ROOT, TEMP_NAME, `test-${crypto.randomBytes(6).toString('hex')}`);
      fs.cpSync(path.dirname(HOOK), folder, { recursive: true });
      try {
        // proc.js's field() is what every guard reads its input with, tool_input first
        const procFile = path.join(folder, 'proc.js');
        fs.writeFileSync(procFile, fs.readFileSync(procFile, 'utf8').replace(
          'function field(object, name) {', 'function field(object, name) {\n  if (name === \'tool_input\') throw new Error(\'boom\');'));
        const result = spawnSync(process.execPath, [path.join(folder, hookName)], { input: JSON.stringify({ ...input, cwd: DEFAULT_CWD }),
          encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, env: hookEnvironment(TEMP_ROOT) });
        assert.equal(result.status, 2, result.stderr);
        assert.match(result.stderr, /internal error, so it refuses this/);
      } finally {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
      }
    });
  }

  test('a bracket nest deeper than the cap is blocked', () => {
    const result = runHook(`echo ${'('.repeat(150)}`);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /too deep to check/);
  });

  // audit3 Z1-01, L4-03: Claude Code claims the quick sweep inside pre-bash.js (client.json quickSweepInPreBash), so a shell call
  // costs no second hook process; the other clients claim it in their adapter or plugin, and pre-bash.js leaves it alone.
  // The marker file is the claim; tests run with AGENT_SWEEP_NO_CHILD=1, which claims without starting a run.
  const MINUTE_MS = 60 * 1000;

  function freshTempRoot(label) {
    return fs.mkdtempSync(path.join(SCRATCH_BASE, `pre-bash-${label}-`));
  }

  test('the quick sweep is claimed by pre-bash only where client.json says so, once per interval', () => {
    const tempRoot = freshTempRoot('quick');
    const harness = createHarness(target, tempRoot);
    const marker = path.join(tempRoot, harness.TEMP_NAME, 'sweep.last');
    harness.checkResult(harness.runHook('echo x'), 'silent');
    if (!target.client.quickSweepInPreBash) {
      assert.equal(fs.existsSync(marker), false, 'this client claims the quick sweep elsewhere');
      return;
    }
    assert.ok(fs.existsSync(marker), 'the first call records its run');
    const recent = new Date(Date.now() - MINUTE_MS);
    fs.utimesSync(marker, recent, recent);
    harness.runHook('echo x');
    assert.equal(fs.statSync(marker).mtimeMs, recent.getTime(), 'a call within the interval starts nothing');
    const outdated = new Date(Date.now() - 10 * MINUTE_MS);
    fs.utimesSync(marker, outdated, outdated);
    harness.runHook('echo x');
    assert.ok(fs.statSync(marker).mtimeMs > recent.getTime(), 'an outdated marker is claimed again');
  });

  // The claiming call starts sweep.js --orphans (a stand-in that logs its arguments after a delay) and does not wait for it.
  test('the call that claims the quick sweep starts sweep.js --orphans without waiting for it', { skip: !target.client.quickSweepInPreBash }, () => {
    const tempRoot = freshTempRoot('quick-run');
    const copy = path.join(tempRoot, 'hooks-copy');
    fs.cpSync(path.dirname(HOOK), copy, { recursive: true });
    const logFile = path.join(tempRoot, 'stub-sweep.log');
    fs.writeFileSync(path.join(copy, 'sweep.js'),
      "setTimeout(() => require('fs').appendFileSync(process.env.STUB_SWEEP_LOG, process.argv.slice(2).join(' ') + '\\n'), 3000);\n");
    const harness = createHarness(target, tempRoot);
    harness.checkResult(harness.runHook('echo x', { hook: path.join(copy, 'pre-bash.js'), env: { STUB_SWEEP_LOG: logFile, AGENT_SWEEP_NO_CHILD: '' } }), 'silent');
    assert.equal(fs.existsSync(logFile), false, 'the hook waited for the sweep');
    const deadline = Date.now() + 30000;
    while (!fs.existsSync(logFile) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    assert.equal(fs.readFileSync(logFile, 'utf8'), '--orphans\n');
  });

  test('a broken quick-sweep.js never refuses or delays a shell call', { skip: !target.client.quickSweepInPreBash }, () => {
    const tempRoot = freshTempRoot('quick-broken');
    const copy = path.join(tempRoot, 'hooks-copy');
    fs.cpSync(path.dirname(HOOK), copy, { recursive: true });
    fs.writeFileSync(path.join(copy, 'quick-sweep.js'), "throw new Error('boom');\n");
    const harness = createHarness(target, tempRoot);
    harness.checkResult(harness.runHook('echo x', { hook: path.join(copy, 'pre-bash.js') }), 'silent');
    harness.checkResult(harness.runHook(FIND_COMMAND, { hook: path.join(copy, 'pre-bash.js') }), 2, FIND_REASON);
  });

  // A copy of the hooks folder in <scratch temp>/<temp name>/test-<random> whose shell-policy.json `edit` rewrites (null deletes it).
  function hooksWithPolicy(edit) {
    const folder = path.join(TEMP_ROOT, TEMP_NAME, `test-${crypto.randomBytes(6).toString('hex')}`);
    fs.cpSync(path.dirname(HOOK), folder, { recursive: true });
    const policyFile = path.join(folder, 'shell-policy.json');
    const content = edit(fs.readFileSync(policyFile, 'utf8'));
    if (content === null) fs.rmSync(policyFile);
    else fs.writeFileSync(policyFile, content);
    return folder;
  }

  function withPolicy(edit, check) {
    const folder = hooksWithPolicy(edit);
    try {
      check(path.join(folder, 'pre-bash.js'));
    } finally {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
    }
  }

  const POLICY_UNREADABLE = 'every command (shell-policy.json is unreadable)';
  // A broken ask list once crashed the hook on its first ask check, which let every later block of the line through.
  const BROKEN_POLICIES = [
    ['missing', () => null],
    ['truncated', text => text.slice(0, Math.floor(text.length / 2))],
    ['malformed (words is not a list of lists)', text => {
      const policy = JSON.parse(text);
      policy.ask[0].words = 'push';
      return JSON.stringify(policy);
    }],
    // an empty argPattern would match every argument of the command
    ['malformed (an empty argPattern)', text => {
      const policy = JSON.parse(text);
      policy.ask[0].argPattern = '';
      return JSON.stringify(policy);
    }],
    ['malformed (argNotLast is no boolean)', text => {
      const policy = JSON.parse(text);
      policy.ask[0].argNotLast = 'yes';
      return JSON.stringify(policy);
    }],
    ['malformed (skipBefore is no list of words)', text => {
      const policy = JSON.parse(text);
      policy.ask[0].skipBefore = '--check';
      return JSON.stringify(policy);
    }],
  ];
  for (const [label, edit] of BROKEN_POLICIES) {
    test(`a ${label} shell-policy.json: every block still runs and every command needs confirmation`, () => {
      withPolicy(edit, hook => {
        checkResult(runHook(FIND_COMMAND, { hook }), 2, FIND_REASON);
        checkResult(runHook('ls; git reset --hard', { hook }), 2, 'never discard changes');
        checkResult(runHook('echo x', { hook }), 'ask', POLICY_UNREADABLE);
        checkResult(runHook('echo x', { hook, mode: 'plan' }), 'deny', POLICY_UNREADABLE);
        checkResult(runHook('echo x', { hook, mode: 'bypassPermissions' }), 'silent');
      });
    });
  }

  test('a shell-policy.json with a BOM is read as usual', () => {
    withPolicy(text => `\uFEFF${text}`, hook => {
      checkResult(runHook(FIND_COMMAND, { hook }), 2, FIND_REASON);
      checkResult(runHook('echo x', { hook }), 'silent');
      checkResult(runHook('git push', { hook }), 'ask', 'git push');
    });
  });

  // The refusal says where an exact PID comes from; TaskStop only where the client shows background tasks (G10G11-13)
  test('the stop-by-name refusal names the recorded PID, and TaskStop only where the client has background tasks', () => {
    const result = runHook(POWERSHELL ? 'Stop-Process -Name node' : 'pkill node');
    checkResult(result, 2, '(Start-Process -PassThru).Id');
    const hasBackgroundTasks = target.client.backgroundTasks.launched.length > 0;
    assert.equal(result.stderr.includes('TaskStop'), hasBackgroundTasks, result.stderr);
  });
});

// Every refusal text pre-bash.js gives as a string literal (stop('...'), lib.block(HOOK, '...')) is named by a case's
// reason, so dropping a rule leaves a case red. The literals below are covered by another test, or cannot be reached by a
// case; each entry says where.
describe('every refusal text of pre-bash.js has a case', () => {
  const SOURCE = fs.readFileSync(path.join(REPO_DIR, 'core', 'hooks', 'cc', 'pre-bash.js'), 'utf8');
  const COVERED_ELSEWHERE = new Map([
    ['the command takes too long to check before the hook times out', 'pathological input: 16000 rg roots (this file)'],
    ['the command chains more than', 'pathological input: 4000 dot-source words (this file)'],
    ['the command is over', 'a command over the size cap (this file)'],
    ['the command nests brackets more than', 'a bracket nest deeper than the cap (this file)'],
    ['search root has too many {...} alternatives to check', 'the parse refuses a group over 64 alternatives first (case "a {...} group has more than")'],
    ['search root glob matches too many folders near other clients', 'needs more than 500 real folders (tests/core/search-roots.test.mjs has the junction cases)'],
    ['the files this rg search would read could not be listed in time for secret files', 'needs an rg listing that times out'],
  ]);
  const LITERAL = /\b(?:stop|lib\.block)\(\s*(?:HOOK,\s*)?(['"`])((?:\\.|(?!\1).)*)\1/g;
  const MIN_CHUNK_LENGTH = 8;

  // The literal's fixed text pieces (the parts between ${...}), lower case, long enough to name a rule.
  const chunksOf = literal => literal.replace(/\\(.)/g, '$1').split(/\$\{[^}]*\}/).map(piece => piece.toLowerCase().trim())
    .filter(piece => piece.length >= MIN_CHUNK_LENGTH);
  const literals = [...SOURCE.matchAll(LITERAL)].map(match => match[2]);

  test('the scan finds the refusal texts', () => {
    assert.ok(literals.length > 50, `found ${literals.length}`);
  });

  test('no allowance names a text the source no longer has', () => {
    for (const covered of COVERED_ELSEWHERE.keys()) {
      assert.ok(literals.some(literal => literal.includes(covered)), covered);
    }
  });

  test('every refusal text is named by a case reason or covered elsewhere', () => {
    const reasons = loadCases().filter(entry => entry.reason).map(entry => String(entry.reason).toLowerCase());
    const missing = literals.filter(literal => {
      if ([...COVERED_ELSEWHERE.keys()].some(covered => literal.includes(covered))) return false;
      return !chunksOf(literal).some(chunk => reasons.some(reason => reason.includes(chunk) || (reason.length >= MIN_CHUNK_LENGTH && chunk.includes(reason))));
    });
    assert.deepEqual(missing, [], 'add a case with a reason naming each of these refusal texts');
  });
});

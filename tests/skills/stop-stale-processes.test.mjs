// Checks which processes skills/stop-stale-processes/scripts/stale-processes.mjs lists as STOP (sure leftovers) and ASK
// (the user decides), and what --stop and --stop-ids stop. It runs on a fixed Windows process list
// (AGENT_SWEEP_STATE_FILE), Git Bash table (AGENT_SWEEP_MSYS_FILE), second CPU sample (AGENT_SWEEP_SECOND_STATE_FILE)
// and netstat output (AGENT_SWEEP_NETSTAT_FILE) with TEMP in a scratch folder, dry (AGENT_SWEEP_DRY) except in the one
// test that stops throwaway processes of its own. It runs against the scratch render of every client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient, fullRunTest } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SCRIPT = path.join(target.treeDir, 'skills', 'stop-stale-processes', 'scripts', 'stale-processes.mjs');
  const RUN_TIMEOUT_MS = 30000;
  const MINUTE_MS = 60 * 1000;
  const HOUR_MS = 60 * MINUTE_MS;
  const MISSING_PARENT = 999991;
  const DEAD_LEADER = 50;
  const MSYS_INIT = 1;
  const STOP_WAIT_MS = 3000;
  const GIT_TOOLS = 'C:\\Program Files\\Git\\usr\\bin';
  const GIT_LAUNCHER = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const NODE = 'C:\\Program Files\\nodejs\\node.exe';
  const CLAUDE_BASH = `"${GIT_LAUNCHER}" -c "(( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404 )) && \\builtin printf . >> \\"$__CLAUDE_MARK_PATH\\" && eval npm test"`;
  const hasOpenSessionForms = Array.isArray(target.client.shellToolForms) && target.client.shellToolForms.length > 0;
  // the open-session part needs the client's recorded shell-tool forms (client.json shellToolForms)
  const testIf = condition => (name, body) => test(name, {
    skip: condition ? false : `${target.id} ${hasOpenSessionForms ? 'records' : 'records no'} shell-tool forms in client.json`,
  }, body);

  let testDir;
  let stateFile;
  let secondStateFile;
  let msysFile;
  let netstatFile;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(path.join(testDir, target.tempName), { recursive: true });
    stateFile = path.join(testDir, 'state.json');
    secondStateFile = path.join(testDir, 'state2.json');
    msysFile = path.join(testDir, 'msys.txt');
    netstatFile = path.join(testDir, 'netstat.txt');
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  function testEnvironment(changes = {}) {
    return {
      ...process.env,
      TEMP: testDir,
      TMP: testDir,
      AGENT_SWEEP_DRY: '1',
      AGENT_SWEEP_STATE_FILE: stateFile,
      AGENT_SWEEP_SECOND_STATE_FILE: secondStateFile,
      AGENT_SWEEP_MSYS_FILE: msysFile,
      AGENT_SWEEP_NETSTAT_FILE: netstatFile,
      ...changes,
    };
  }

  function runScript(args, changes = {}) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { env: testEnvironment(changes), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  }

  // procs: Windows processes; msysRows: [gitBashPid, windowsPid, parentPid, sessionPid, ignoredSignalsHex?];
  // secondProcs: the list 10 s later (default: the same); listening: [pid, port] pairs
  function writeState(procs, { msysRows = [], secondProcs = procs, listening = [] } = {}) {
    fs.writeFileSync(stateFile, JSON.stringify({ procs }));
    fs.writeFileSync(secondStateFile, JSON.stringify({ procs: secondProcs }));
    fs.writeFileSync(msysFile, msysRows.map(row => row.join(' ')).join('\n'));
    fs.writeFileSync(netstatFile, listening.map(([pid, port]) => `  TCP    127.0.0.1:${port}    0.0.0.0:0    LISTENING    ${pid}`).join('\n'));
  }

  function processInfo(id, parentId, name, ageMs, extra = {}) {
    return { i: id, pp: parentId, n: name, p: `C:\\x\\${name}`, c: name, t: Date.now() - ageMs, k: 0, ...extra };
  }

  function linesOf(stdout, verdict) {
    return stdout.split('\n').filter(line => line.startsWith(`${verdict} `));
  }

  function listedIds(stdout, verdict) {
    return linesOf(stdout, verdict).map(line => Number(line.split(/\s+/)[1])).sort((left, right) => left - right);
  }

  function wouldStop(stdout) {
    return [...stdout.matchAll(/would stop (\d+)/g)].map(match => Number(match[1]));
  }

  // the client's own session process and old processes under it, for the open-session tests
  const CLIENT = 300;
  const clientProcess = () => processInfo(CLIENT, 1, 'claude.exe', 5 * HOUR_MS);
  const shellJob = (id, ageMs, extra = {}) => processInfo(id, CLIENT, 'bash.exe', ageMs, { p: GIT_LAUNCHER, c: CLAUDE_BASH, ...extra });

  test('orphans: sure leftovers are STOP, other agent-kind orphans are ASK, the user\'s apps and Windows\' own are not listed', () => {
    writeState([
      // Git's find left by a killed shell (its session leader is gone)
      processInfo(101, MISSING_PARENT, 'find.exe', MINUTE_MS, { p: `${GIT_TOOLS}\\find.exe` }),
      // a node a killed Git Bash shell left behind, idle
      processInfo(102, MISSING_PARENT, 'node.exe', HOUR_MS, { p: NODE, c: 'node server.js' }),
      // a Git tool started with nohup by a shell that was then killed
      processInfo(103, MISSING_PARENT, 'tail.exe', HOUR_MS, { p: `${GIT_TOOLS}\\tail.exe`, c: 'tail -f log' }),
      // a parentless node with no Git Bash entry: no proof of who started it
      processInfo(104, MISSING_PARENT, 'node.exe', HOUR_MS, { p: NODE, c: 'node watch.js' }),
      // the user's tray apps and Windows' own programs
      processInfo(105, MISSING_PARENT, 'docfetcher-daemon-windows.exe', 27 * HOUR_MS, { p: 'C:\\Program Files (x86)\\DocFetcher\\docfetcher-daemon-windows.exe' }),
      processInfo(106, MISSING_PARENT, 'OneDrive.Sync.Service.exe', HOUR_MS, { p: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.Sync.Service.exe' }),
      processInfo(107, MISSING_PARENT, 'node.exe', HOUR_MS, { p: 'C:\\Windows\\System32\\node.exe' }),
      // a process whose parent is alive is no orphan
      processInfo(200, 1, 'explorer.exe', 9 * HOUR_MS, { p: 'C:\\Windows\\explorer.exe' }),
      processInfo(108, 200, 'node.exe', HOUR_MS, { p: NODE }),
    ], {
      msysRows: [[40, 101, DEAD_LEADER, DEAD_LEADER], [41, 102, DEAD_LEADER, DEAD_LEADER], [42, 103, DEAD_LEADER, DEAD_LEADER, '0000000000000001']],
    });
    const result = runScript([]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(listedIds(result.stdout, 'STOP'), [101, 102]);
    assert.deepEqual(listedIds(result.stdout, 'ASK'), [103, 104]);
    assert.match(result.stdout, /nothing was stopped \(list only\)/);
    assert.deepEqual(wouldStop(result.stdout), []);
  });

  // Seen live 2026-12-20: `bash -c "tools/run_suites.sh ..."` under heavy.mjs replaced itself with the script; the
  // script's bash leads its own Git Bash session with init as parent, and its Windows parent (a helper of that exec) is
  // gone, while the stub that ran `-c` lives on under the job's launcher. A running job, not a leftover.
  test('orphans: a script a live `bash -c` stub replaced itself with is no orphan; without the stub it is', () => {
    const MSYS_BASH = `${GIT_TOOLS}\\bash.exe`;
    const SCRIPT_ARGUMENTS = 'tools/run_suites.sh -j 2 smoke_a smoke_b';
    const runningJob = [
      clientProcess(),
      processInfo(400, CLIENT, 'node.exe', 20 * MINUTE_MS, { p: NODE, c: `node heavy.mjs -- ${SCRIPT_ARGUMENTS}` }),
      processInfo(401, 400, 'bash.exe', 20 * MINUTE_MS, { p: GIT_LAUNCHER, c: `"${GIT_LAUNCHER}" -c "${SCRIPT_ARGUMENTS}"` }),
      processInfo(402, 401, 'bash.exe', 20 * MINUTE_MS, { p: MSYS_BASH, c: `"${MSYS_BASH}" -c "${SCRIPT_ARGUMENTS}"` }),
    ];
    const script = processInfo(403, MISSING_PARENT, 'bash.exe', 20 * MINUTE_MS - 1, { p: MSYS_BASH, c: `"${MSYS_BASH}" ${SCRIPT_ARGUMENTS}` });
    const godot = processInfo(404, 403, 'Godot_v4.7.2-stable_win64.exe', MINUTE_MS, { p: 'C:\\Apps\\Godot\\Godot_v4.7.2-stable_win64.exe' });
    const msysRows = [[501, 403, MSYS_INIT, 501], [502, 404, 501, 501]];

    writeState([...runningJob, script, godot], { msysRows });
    const live = runScript([]);
    assert.equal(live.status, 0, live.stderr);
    assert.deepEqual([...listedIds(live.stdout, 'STOP'), ...listedIds(live.stdout, 'ASK')], [], live.stdout);

    const STUB = 402;
    writeState([...runningJob.filter(processEntry => processEntry.i !== STUB), script, godot], { msysRows });
    const killed = runScript([]);
    assert.equal(killed.status, 0, killed.stderr);
    assert.deepEqual(listedIds(killed.stdout, 'STOP'), [403, 404], 'the stub is gone: the script was left behind');
  });

  test('orphans: a STOP line takes the processes below it along, children first, and a console host stays', () => {
    writeState([
      // a heavy.mjs run whose caller is gone, with its job shell, the test run under it and a console host
      processInfo(400, MISSING_PARENT, 'node.exe', HOUR_MS, { p: NODE, c: `"${NODE}" C:\\Users\\u\\.cfg\\scripts\\heavy.mjs -- node tools/run-tests.mjs` }),
      processInfo(401, 400, 'node.exe', HOUR_MS - 1000, { p: NODE, c: 'node tools/run-tests.mjs' }),
      processInfo(402, 401, 'node.exe', HOUR_MS - 2000, { p: NODE, c: 'node --test a.test.mjs' }),
      processInfo(403, 400, 'conhost.exe', HOUR_MS - 1000, { p: 'C:\\Windows\\System32\\conhost.exe' }),
    ]);
    const result = runScript(['--stop']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(listedIds(result.stdout, 'STOP'), [400, 401, 402]);
    assert.deepEqual(wouldStop(result.stdout), [402, 401, 400]);
  });

  testIf(hasOpenSessionForms)('open sessions: an old idle shell-tool job is STOP; busy, listening, looping, new or young ones are not', () => {
    const procs = [
      clientProcess(),
      // idle for 10 s, 3 h old, with an idle node under it
      shellJob(501, 3 * HOUR_MS),
      processInfo(502, 501, 'node.exe', 3 * HOUR_MS - 1000, { p: NODE, c: 'node server.js' }),
      // busy during the sample
      shellJob(503, 3 * HOUR_MS),
      // a dev server under it listens on a port
      shellJob(504, 3 * HOUR_MS),
      processInfo(505, 504, 'node.exe', 3 * HOUR_MS - 1000, { p: NODE, c: 'node dev.js' }),
      // a wait loop
      shellJob(506, 3 * HOUR_MS, { c: `${CLAUDE_BASH.slice(0, -1)} && until grep -q done log; do sleep 5; done"` }),
      // starts a new process during the sample
      shellJob(507, 3 * HOUR_MS),
      // too young
      shellJob(508, 30 * MINUTE_MS),
      // an MCP server of the session: not a shell-tool job
      processInfo(509, CLIENT, 'cmd.exe', 5 * HOUR_MS, { p: 'C:\\Windows\\System32\\cmd.exe', c: 'cmd.exe /d /s /c "npx @playwright/mcp@latest"' }),
      // the PowerShell tool's form, idle and old
      processInfo(510, CLIENT, 'cmd.exe', 3 * HOUR_MS, { p: 'C:\\Windows\\System32\\cmd.exe',
        c: 'cmd.exe /q /d /s /c ""chcp.com" 65001 >nul & "pwsh.exe" -NoProfile -NonInteractive -Command "$__claudeCodeScript = 1""' }),
      processInfo(511, 510, 'pwsh.exe', 3 * HOUR_MS - 1000, { p: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', c: 'pwsh.exe -NoProfile -NonInteractive -Command "$__claudeCodeScript = 1"' }),
      // a heavy.mjs job waiting in line for a slot: idle, still useful
      shellJob(513, 3 * HOUR_MS),
      processInfo(514, 513, 'node.exe', 3 * HOUR_MS - 1000, { p: NODE, c: `"${NODE}" C:/Users/u/.cfg/scripts/heavy.mjs -- npm test` }),
      // a monitor that follows a log
      shellJob(515, 3 * HOUR_MS),
      processInfo(516, 515, 'tail.exe', 3 * HOUR_MS - 1000, { p: `${GIT_TOOLS}\\tail.exe`, c: `"${GIT_TOOLS}\\tail.exe" -n 0 -f build.log` }),
    ];
    const later = procs.map(entry => (entry.i === 503 ? { ...entry, k: entry.k + 5000 } : entry));
    later.push(processInfo(512, 507, 'git.exe', 0, { p: 'C:\\Program Files\\Git\\cmd\\git.exe' }));
    writeState(procs, { secondProcs: later, listening: [[505, 3000]] });
    const result = runScript(['--stop']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(listedIds(result.stdout, 'STOP'), [501, 502, 510, 511]);
    assert.deepEqual(listedIds(result.stdout, 'ASK'), [503, 504, 506, 507, 513, 515]);
    const askLine = id => linesOf(result.stdout, 'ASK').find(line => line.includes(` ${id} `));
    assert.match(askLine(504), /listens on port 3000/);
    assert.match(askLine(506), /wait or monitor loop/);
    assert.match(askLine(513), /heavy\.mjs job/);
    assert.match(askLine(515), /wait or monitor loop/);
    assert.deepEqual(wouldStop(result.stdout), [502, 501, 511, 510]);
  });

  testIf(hasOpenSessionForms)('open sessions: --min-age-minutes lowers the age a job must reach', () => {
    writeState([clientProcess(), shellJob(601, 30 * MINUTE_MS)]);
    assert.deepEqual(listedIds(runScript([]).stdout, 'STOP'), []);
    assert.deepEqual(listedIds(runScript(['--min-age-minutes', '20']).stdout, 'STOP'), [601]);
  });

  testIf(!hasOpenSessionForms)('open sessions: a client without shellToolForms judges only orphans', () => {
    writeState([clientProcess(), shellJob(701, 5 * HOUR_MS), processInfo(702, CLIENT, 'node.exe', 5 * HOUR_MS, { p: NODE })]);
    const result = runScript([]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual([...listedIds(result.stdout, 'STOP'), ...listedIds(result.stdout, 'ASK')], []);
  });

  testIf(hasOpenSessionForms)('orphans: a shell-tool job whose session process is gone is STOP with its children', () => {
    writeState([
      processInfo(801, MISSING_PARENT, 'bash.exe', HOUR_MS, { p: GIT_LAUNCHER, c: CLAUDE_BASH }),
      processInfo(802, 801, 'node.exe', HOUR_MS - 1000, { p: NODE, c: 'node server.js' }),
    ]);
    const result = runScript(['--stop']);
    assert.deepEqual(listedIds(result.stdout, 'STOP'), [801, 802]);
    assert.deepEqual(wouldStop(result.stdout), [802, 801]);
  });

  fullRunTest(target)('--stop-ids stops an approved ASK line with what is below it, and refuses a PID that starts no line', () => {
    writeState([
      processInfo(901, MISSING_PARENT, 'python.exe', HOUR_MS, { p: 'C:\\Python\\python.exe', c: 'python serve.py' }),
      processInfo(902, 901, 'python.exe', HOUR_MS - 1000, { p: 'C:\\Python\\python.exe', c: 'python worker.py' }),
      processInfo(903, MISSING_PARENT, 'node.exe', HOUR_MS, { p: NODE, c: 'node other.js' }),
    ]);
    const listed = runScript([]);
    assert.deepEqual(listedIds(listed.stdout, 'ASK'), [901, 903]);
    assert.match(linesOf(listed.stdout, 'ASK')[0], /\(\+1 below\)/);
    const approved = runScript(['--stop-ids', '901']);
    assert.equal(approved.status, 0, approved.stderr);
    assert.deepEqual(wouldStop(approved.stdout), [902, 901]);
    // 902 is listed only below 901: approving it alone, or an unknown PID, stops nothing
    for (const id of ['902', '903,123456']) {
      const refused = runScript(['--stop-ids', id]);
      assert.equal(refused.status, 2);
      assert.match(refused.stdout, /refused: \d+ starts no STOP or ASK line/);
      assert.deepEqual(wouldStop(refused.stdout), []);
    }
  });

  fullRunTest(target)('the listing masks secrets in command lines', () => {
    writeState([processInfo(950, MISSING_PARENT, 'node.exe', HOUR_MS, { p: NODE, c: 'node deploy.js --token s3cr3tvalue123 --api-key=abcdef' })]);
    const result = runScript([]);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /s3cr3tvalue123|abcdef/);
    assert.match(result.stdout, /--token \*\*\*/);
  });

  fullRunTest(target)('bad arguments exit 2 and stop nothing', () => {
    writeState([processInfo(960, MISSING_PARENT, 'find.exe', MINUTE_MS, { p: `${GIT_TOOLS}\\find.exe` })], { msysRows: [[43, 960, DEAD_LEADER, DEAD_LEADER]] });
    for (const args of [['--stop-ids'], ['--stop-ids', '1,x'], ['--min-age-minutes', '0'], ['--force']]) {
      const result = runScript(args);
      assert.equal(result.status, 2, `${args.join(' ')}: ${result.stdout}`);
      assert.deepEqual(wouldStop(result.stdout), []);
    }
  });

  function startTime(pid) {
    const script = `([DateTimeOffset](Get-Process -Id ${pid}).StartTime).ToUnixTimeMilliseconds()`;
    return Number(spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout.trim());
  }

  fullRunTest(target)('--stop stops a real process by its PID, and leaves one whose start time no longer matches (exit 1)', { skip: process.platform !== 'win32' }, async () => {
    const kept = spawn('ping', ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    const stopped = spawn('ping', ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    const keptDone = new Promise(resolve => kept.on('close', resolve));
    const stoppedDone = new Promise(resolve => stopped.on('close', resolve));
    try {
      // listed as orphaned Playwright MCP servers; the first with a start time that no longer matches, as after PID reuse
      const mcpServer = { p: NODE, c: 'node C:\\x\\npx\\node_modules\\@playwright/mcp\\cli.js' };
      writeState([
        processInfo(kept.pid, MISSING_PARENT, 'node.exe', 0, { ...mcpServer, t: startTime(kept.pid) - 5000 }),
        processInfo(stopped.pid, MISSING_PARENT, 'node.exe', 0, { ...mcpServer, t: startTime(stopped.pid) }),
      ]);
      const result = runScript(['--stop'], { AGENT_SWEEP_DRY: '0' });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, new RegExp(`^stopped ${stopped.pid} `, 'm'));
      assert.match(result.stdout, new RegExp(`^not stopped ${kept.pid} `, 'm'));
      // ping would end by itself only after about 30 s
      const ended = await Promise.race([stoppedDone.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), STOP_WAIT_MS))]);
      assert.ok(ended, 'the matching process is stopped');
      assert.equal(kept.exitCode, null, 'the process with a different start time keeps running');
    } finally {
      kept.kill();
      stopped.kill();
      await Promise.all([keptDone, stoppedDone]);
    }
  });
});

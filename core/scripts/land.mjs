// Lands a reviewed worktree branch in one call and prints one JSON line. Usage:
//   node {{agents:config-dir}}/scripts/land.mjs --repo <main checkout> --branch <name> --gate "<cmd>" [--post "<cmd>"]
//     [--message <text>] [--push-helper gh:<user>] [--no-push] [--base main] [--remote origin] [--timeout <minutes>]
// Steps, stopping at the first failure: (1) merge the base branch into the branch, in its worktree; a conflict goes to
// merge-keep-both.mjs (--theirs-first: the base's lines first) and, when that refuses, the merge is aborted; (2) run --gate in the worktree; (3) merge --no-ff
// into the base branch of --repo under a short lock (<git common dir>/land.lock, holding the owner's pid; a dead owner's
// lock is taken over), exactly the commit the gate ran on (a branch that moved during the gate stops the landing), only
// when that commit still contains the base (else exit 12: main moved, redo the merge and the gate); (4) push, never forced; (5) run --post in --repo;
// (6) remove the worktree from a cwd outside it and delete a leftover folder; (7) delete the branch locally and, when it exists on the remote and
// the push worked and its tip is already merged, there (a lease on that tip, never a force). --gate and --post run through
// bash (Git Bash on Windows) with a timeout (the whole process tree is killed on expiry), so $HOME, ~ and single quotes work. Run this script from a folder outside the
// worktree: a parent process whose cwd is inside it keeps Windows from deleting it; the script then reports the exact
// command to run instead of crashing.
// --push-helper gh:<user> pushes with `gh auth token -u <user>` as the password (the helper list is reset first).
// JSON fields: ok, failedStep, state (what the repo looks like now), detail, mergeSha, gateExit, pushOk (null = not
// attempted), postExit (null = not run), cleanupOk (null = not reached). Exit: 0 landed, 1 refused or failed, 2 usage,
// 12 main moved before the merge.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const MAIN_MOVED_EXIT_CODE = 12;
const GIT_TIMEOUT_MS = 120000;
const PUSH_TIMEOUT_MS = 300000;
const DEFAULT_COMMAND_TIMEOUT_MINUTES = 30;
// Overridable so tests need not wait a minute for a held lock.
const LOCK_WAIT_MS = Number(process.env.LAND_LOCK_WAIT_MS) > 0 ? Number(process.env.LAND_LOCK_WAIT_MS) : 60000;
const LOCK_STALE_MS = 600000; // only for a lock folder with no readable owner file
const LOCK_OWNER_MAX_HOLD_MS = 30 * 60000; // above the most git calls held under the lock (about 11 × GIT_TIMEOUT_MS)
const TAKEOVER_GUARD_STALE_MS = 60000; // a takeover guard folder older than this was left by a crashed taker
const LOCK_OWNER_FILE = 'owner.json';
// the owner's process start time, as written and as Windows reports it, differ by the moment node needs to start up
const OWNER_START_TOLERANCE_MS = 30000;
const OWNER_START_LOOKUP_TIMEOUT_MS = 15000;
const TIMED_OUT_STATUS = 124;
const KILL_GRACE_MS = 5000;
// how long a command's output pipes may stay open after its shell exited (a background program may hold them)
const PIPE_DRAIN_MS = 2000;
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024; // spawnSync's 1 MiB default would kill git on a huge diffstat
const COMMAND_MAX_OUTPUT_CHARS = 64 * 1024; // only the tail is reported
const LOCK_POLL_MS = 500;
const DETAIL_MAX_CHARS = 600;
const IS_WINDOWS = process.platform === 'win32';
const HELPER_USER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const KEEP_BOTH_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'merge-keep-both.mjs');
const USAGE_TEXT = 'usage: node land.mjs --repo <path> --branch <name> --gate "<cmd>" [--post "<cmd>"] [--message <text>] '
  + '[--push-helper gh:<user>] [--no-push] [--base main] [--remote origin] [--timeout <minutes>]';

const result = {
  ok: false, failedStep: null, state: 'nothing changed', detail: null,
  mergeSha: null, gateExit: null, pushOk: null, postExit: null, cleanupOk: null,
};

// A stop at the first failure: the step, what the repo looks like now, why, and the exit code.
class Stop extends Error {
  constructor(step, state, detail, exitCode = FAILED_EXIT_CODE) {
    super(detail);
    this.step = step;
    this.state = state; // null keeps the state the run had reached
    this.exitCode = exitCode;
  }
}

function parseArgs(argv) {
  const options = { baseBranch: 'main', remote: 'origin', timeoutMinutes: DEFAULT_COMMAND_TIMEOUT_MINUTES, noPush: false };
  const valueFlags = {
    '--repo': 'repo', '--branch': 'branch', '--gate': 'gate', '--post': 'post', '--message': 'message',
    '--push-helper': 'pushHelper', '--base': 'baseBranch', '--remote': 'remote', '--timeout': 'timeoutMinutes',
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === '--no-push') {
      options.noPush = true;
    } else if (valueFlags[flag] && index + 1 < argv.length) {
      options[valueFlags[flag]] = argv[++index];
    } else {
      throw new Stop('usage', 'nothing changed', `unknown option or missing value: ${flag}. ${USAGE_TEXT}`, USAGE_EXIT_CODE);
    }
  }
  for (const required of ['repo', 'branch', 'gate']) {
    if (!options[required]) throw new Stop('usage', 'nothing changed', `missing --${required}. ${USAGE_TEXT}`, USAGE_EXIT_CODE);
  }
  options.timeoutMinutes = Number(options.timeoutMinutes);
  if (!(options.timeoutMinutes > 0)) throw new Stop('usage', 'nothing changed', '--timeout must be a positive number of minutes', USAGE_EXIT_CODE);
  options.message = options.message || `Merge branch '${options.branch}'`;
  options.helperArgs = buildHelperArgs(options.pushHelper);
  return options;
}

// gh:<user> becomes git -c options; the user is checked because it ends up inside a shell helper string.
export function buildHelperArgs(pushHelper) {
  if (!pushHelper) return [];
  const match = /^gh:(.+)$/.exec(pushHelper);
  if (!match || !HELPER_USER_PATTERN.test(match[1])) {
    throw new Stop('usage', 'nothing changed', '--push-helper must be gh:<user> with a plain GitHub user name', USAGE_EXIT_CODE);
  }
  const user = match[1];
  const helper = `!f(){ echo username=${user}; echo "password=$(gh auth token -u ${user})"; }; f`;
  return ['-c', 'credential.helper=', '-c', `credential.helper=${helper}`];
}

// Windows paths differ in case only; elsewhere case matters.
function samePath(first, second) {
  const normalize = filePath => (IS_WINDOWS ? path.resolve(filePath).toLowerCase() : path.resolve(filePath));
  return normalize(first) === normalize(second);
}

function tail(text) {
  const trimmed = (text || '').trim();
  return trimmed.length > DETAIL_MAX_CHARS ? `...${trimmed.slice(-DETAIL_MAX_CHARS)}` : trimmed;
}

// Runs git without a terminal prompt; never throws.
function git(cwd, args, timeout = GIT_TIMEOUT_MS) {
  const run = spawnSync('git', args, {
    cwd, encoding: 'utf8', timeout, maxBuffer: MAX_GIT_OUTPUT_BYTES, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return { status: run.status ?? -1, out: (run.stdout || '').trim(), err: tail(run.stderr || run.error?.message || run.stdout) };
}

function gitOrStop(step, state, cwd, args) {
  const run = git(cwd, args);
  if (run.status !== 0) throw new Stop(step, state, `git ${args.join(' ')}: ${run.err}`);
  return run.out;
}

// The folder of the worktree that has the branch checked out, or null.
function findWorktree(repo, branch) {
  const listing = gitOrStop('checks', 'nothing changed', repo, ['worktree', 'list', '--porcelain']);
  let currentPath = null;
  for (const line of listing.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) currentPath = line.slice('worktree '.length);
    if (line === `branch refs/heads/${branch}`) return path.resolve(currentPath);
  }
  return null;
}

// The worktree is removed with --force after the merge, so anything it holds that is not committed would be lost.
// The flags list untracked files and submodule changes whatever status.showUntrackedFiles or diff.ignoreSubmodules say.
const CLEAN_TREE_STATUS = ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'];

function requireCleanWorktree(step, state, worktree) {
  if (gitOrStop(step, state, worktree, CLEAN_TREE_STATUS) !== '') {
    throw new Stop(step, state, `the worktree ${worktree} has uncommitted or untracked files: commit them or move them away`);
  }
}

function runChecks(options) {
  const { repo, branch, baseBranch, remote } = options;
  const toplevel = gitOrStop('checks', 'nothing changed', repo, ['rev-parse', '--show-toplevel']);
  if (!samePath(toplevel, repo)) throw new Stop('checks', 'nothing changed', `--repo ${repo} is not the root of a checkout`);
  const current = gitOrStop('checks', 'nothing changed', repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (current !== baseBranch) throw new Stop('checks', 'nothing changed', `the main checkout is on ${current}, not ${baseBranch}; switch it with git -C "${repo}" switch ${baseBranch} when it has no work in progress`);
  if (gitOrStop('checks', 'nothing changed', repo, ['status', '--porcelain', '--untracked-files=no']) !== '') {
    throw new Stop('checks', 'nothing changed', `${baseBranch} has uncommitted changes in ${repo}: commit or stash them first`);
  }
  for (const ref of [baseBranch, branch]) {
    if (git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`]).status !== 0) {
      throw new Stop('checks', 'nothing changed', `no local branch ${ref} in ${repo}`);
    }
  }
  if (Number(gitOrStop('checks', 'nothing changed', repo, ['rev-list', '--count', `${baseBranch}..${branch}`])) === 0) {
    throw new Stop('checks', 'nothing changed', `${branch} is not ahead of ${baseBranch}: nothing to land`);
  }
  const worktree = findWorktree(repo, branch);
  if (!worktree || samePath(worktree, repo)) throw new Stop('checks', 'nothing changed', `${branch} is not checked out in a separate worktree; create one with git -C "${repo}" worktree add "<folder>" ${branch}`);
  requireCleanWorktree('checks', 'nothing changed', worktree);
  if (!options.noPush && git(repo, ['remote', 'get-url', remote]).status !== 0) {
    throw new Stop('checks', 'nothing changed', `no remote ${remote} in ${repo} (use --no-push to land without a push)`);
  }
  if (!options.noPush) requireRemoteNotAhead(options);
  return worktree;
}

// A base branch that the remote has moved past would make the push fail after the whole gate ran: stop before it.
function requireRemoteNotAhead(options) {
  const { repo, remote, baseBranch, helperArgs } = options;
  const fetch = git(repo, [...helperArgs, 'fetch', '--quiet', remote, baseBranch], PUSH_TIMEOUT_MS);
  if (fetch.status !== 0 && /couldn't find remote ref/.test(fetch.err)) return; // the push creates the branch
  if (fetch.status !== 0) throw new Stop('checks', 'nothing changed', `git fetch ${remote} ${baseBranch}: ${fetch.err} (use --no-push to land without a push)`);
  const remoteTip = gitOrStop('checks', 'nothing changed', repo, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}']);
  if (git(repo, ['merge-base', '--is-ancestor', remoteTip, `refs/heads/${baseBranch}`]).status !== 0) {
    throw new Stop('checks', 'nothing changed', `${remote}/${baseBranch} has commits that local ${baseBranch} lacks: run git -C "${repo}" pull --ff-only ${remote} ${baseBranch}, then land again`);
  }
}

// Step 1: the branch gets the base branch merged in; append-only conflicts are resolved by keeping both sides.
function mergeBaseIntoBranch(options, worktree) {
  const { baseBranch, branch } = options;
  const merge = git(worktree, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-edit', '--no-stat', baseBranch]);
  if (merge.status === 0) return;
  const conflicted = git(worktree, ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--diff-filter=U']).out.split('\0').filter(Boolean);
  const abortedState = `merge aborted, ${branch} and ${baseBranch} unchanged`;
  if (conflicted.length === 0) {
    git(worktree, ['merge', '--abort']);
    throw new Stop('merge-main', abortedState, `merging ${baseBranch} into ${branch} failed: ${merge.err}`);
  }
  const keepBoth = spawnSync(process.execPath, [KEEP_BOTH_SCRIPT, '--theirs-first', ...conflicted.map(file => path.join(worktree, file))], {
    encoding: 'utf8', timeout: GIT_TIMEOUT_MS,
  });
  if (keepBoth.status !== 0) {
    git(worktree, ['merge', '--abort']);
    throw new Stop('merge-main', abortedState, `conflict in ${conflicted.join(', ')}; merge-keep-both refused: ${tail(keepBoth.stderr)}`);
  }
  const finish = git(worktree, ['add', '--', ...conflicted]);
  const commit = finish.status === 0 ? git(worktree, ['commit', '--no-edit', '-q']) : finish;
  if (commit.status !== 0) {
    git(worktree, ['merge', '--abort']);
    throw new Stop('merge-main', abortedState, `could not finish the resolved merge: ${commit.err}`);
  }
}

// Git's bash on Windows (a bare "bash" there can be the WSL launcher); "bash" elsewhere.
function findBash() {
  if (!IS_WINDOWS) return 'bash';
  const execPath = git(process.cwd(), ['--exec-path']).out;
  const gitBash = execPath ? path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe') : '';
  return gitBash && fs.existsSync(gitBash) ? gitBash : 'bash';
}

// Kills a process and everything it started: Windows has no process groups, so taskkill walks the tree; elsewhere the
// command was started as its own group leader (detached) and the group gets the signal.
function killProcessTree(pid) {
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', timeout: GIT_TIMEOUT_MS });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // the group is already gone
  }
}

// Runs a bash command (gate, post) with a timeout; resolves { status, output }. On timeout the whole process tree is
// killed, so no gate grandchild keeps running (and holding the heavy slot) after the landing stopped.
function runShell(command, cwd, timeoutMinutes) {
  return new Promise(resolve => {
    const child = spawn(findBash(), ['-c', command], { cwd, detached: !IS_WINDOWS, stdio: ['ignore', 'pipe', 'pipe'] });
    let collected = '';
    let timedOut = false;
    let finished = false;
    let shellExited = false;
    const timeoutNote = `\ntimed out after ${timeoutMinutes} minutes; process tree killed`;
    const collect = chunk => {
      collected = (collected + chunk.toString('utf8')).slice(-COMMAND_MAX_OUTPUT_CHARS);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const finish = (status, extra = '') => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ status, output: tail(`${collected}${extra}`) });
    };
    const timer = setTimeout(() => {
      // an exited shell has its status already and its pid may belong to another program by now: kill nothing then
      if (shellExited) return;
      timedOut = true;
      killProcessTree(child.pid);
      // a pipe held open by a process that survived the kill must not hang the landing
      setTimeout(() => finish(TIMED_OUT_STATUS, timeoutNote), KILL_GRACE_MS).unref();
    }, timeoutMinutes * 60000);
    child.on('error', error => finish(-1, `\n${error.message}`));
    // The command ends with its shell, not with its pipes: a background program that outlives it holds them open.
    child.on('exit', code => {
      shellExited = true;
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(timedOut ? TIMED_OUT_STATUS : code ?? -1, timedOut ? timeoutNote : '');
      }, PIPE_DRAIN_MS).unref();
    });
    child.on('close', code => finish(timedOut ? TIMED_OUT_STATUS : code ?? -1, timedOut ? timeoutNote : ''));
  });
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// { pid, startedAt } written inside the lock folder, or null when missing or unreadable.
function readLockOwner(lockDir) {
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(lockDir, LOCK_OWNER_FILE), 'utf8'));
    return Number.isInteger(owner.pid) ? owner : null;
  } catch {
    return null;
  }
}

// This process's start time in ms since 1970, on the clock Windows reports for every process.
function ownStartTime() {
  return Math.round(Date.now() - process.uptime() * 1000);
}

// What Windows says about a pid's start time, asked once per pid (a waiting landing polls), or null when unknown.
const processStartTimes = new Map();
function processStartTime(pid) {
  if (processStartTimes.has(pid)) return processStartTimes.get(pid);
  const script = `try { ([DateTimeOffset](Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds() } catch { '' }`;
  let result;
  for (const shell of ['pwsh', 'powershell.exe']) {
    result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: OWNER_START_LOOKUP_TIMEOUT_MS });
    if (result.error?.code !== 'ENOENT') break;
  }
  const startedAt = result.status === 0 && /^\d+$/.test((result.stdout || '').trim()) ? Number(result.stdout.trim()) : null;
  processStartTimes.set(pid, startedAt);
  return startedAt;
}

// A live pid that started at another time than the lock owner wrote down belongs to another program (Windows reused it).
function ownerPidWasReused(owner) {
  if (typeof owner.processStartedAt !== 'number') return false;
  const actual = processStartTime(owner.pid);
  return actual !== null && Math.abs(actual - owner.processStartedAt) > OWNER_START_TOLERANCE_MS;
}

// A lock is stale when its owner process is dead, was reused by another program or the owner is older than
// LOCK_OWNER_MAX_HOLD_MS. A lock without a readable owner (a landing that died between mkdir
// and the owner file, or an older land.mjs) is stale only after LOCK_STALE_MS.
function lockIsStale(lockDir) {
  const owner = readLockOwner(lockDir);
  if (owner) return !isProcessAlive(owner.pid) || !(Date.now() - Date.parse(owner.startedAt) < LOCK_OWNER_MAX_HOLD_MS) || ownerPidWasReused(owner);
  const ageMs = Date.now() - (fs.statSync(lockDir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
  return ageMs > LOCK_STALE_MS;
}

// Takes a stale lock over race-safely: takeovers are serialized by a second mkdir lock (the guard), the stale verdict
// is checked under it, and the folder is renamed, never deleted in place. Best effort: a failure keeps the wait loop going.
function removeStaleLock(lockDir) {
  const guard = `${lockDir}.takeover`;
  try {
    fs.mkdirSync(guard);
  } catch {
    return; // another landing is taking over
  }
  try {
    if (!lockIsStale(lockDir)) return;
    const graveyard = `${lockDir}.stale-${process.pid}-${Date.now()}`;
    fs.renameSync(lockDir, graveyard);
    fs.rmSync(graveyard, { recursive: true, force: true });
  } catch {
    // the folder is gone or busy: the wait loop tries again
  } finally {
    fs.rmSync(guard, { recursive: true, force: true });
  }
}

// A guard folder left by a taker that crashed would block every takeover: remove it once it is old.
function removeOldTakeoverGuard(lockDir) {
  const guard = `${lockDir}.takeover`;
  const ageMs = Date.now() - (fs.statSync(guard, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
  if (ageMs > TAKEOVER_GUARD_STALE_MS) fs.rmSync(guard, { recursive: true, force: true });
}

// The lock lives in the repo's own git folder (shared by all its worktrees), so every agent client's land.mjs, each
// with its own temp folder, waits for the same lock.
function lockDirFor(repo) {
  const commonDir = gitOrStop('merge', null, repo, ['rev-parse', '--git-common-dir']);
  return path.join(path.resolve(repo, commonDir), 'land.lock');
}

function acquireLock(repo) {
  const lockDir = lockDirFor(repo);
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(lockDir);
      try {
        fs.writeFileSync(path.join(lockDir, LOCK_OWNER_FILE), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), processStartedAt: ownStartTime() }));
      } catch (ownerError) {
        fs.rmSync(lockDir, { recursive: true, force: true });
        throw ownerError;
      }
      return () => {
        try {
          fs.rmSync(lockDir, { recursive: true, force: true });
        } catch (error) {
          // the owner pid is dead after this run ends, so the next run takes the lock over
          result.warnings = [...(result.warnings || []), `lock folder ${lockDir} not removed: ${error.code || error.message}`];
        }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      removeOldTakeoverGuard(lockDir);
      removeStaleLock(lockDir);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
    }
  }
  const owner = readLockOwner(lockDir);
  const ownerText = owner ? ` (owner pid ${owner.pid}, held for ${Math.round((Date.now() - Date.parse(owner.startedAt)) / 60000)} min; taken over once the owner has ended or after 30 min)` : '';
  throw new Stop('merge', null, `another landing holds the lock ${lockDir}${ownerText}`);
}

// Step 3: optimistic merge under a short lock: the branch must already contain the base (merge_item.sh protocol).
// The lock is this script's own, so the base's tip is read under it and the new merge commit must have that tip as its
// first parent: a landing that skipped the lock shows up as exit 12 instead of a silent mix.
// Only the commit the gate ran on (gatedSha) is merged: a branch that moved during the gate stops the landing.
function mergeIntoBase(options, gatedSha) {
  const { repo, branch, baseBranch, message } = options;
  const release = acquireLock(repo);
  try {
    // Someone may have switched the main checkout during the gate: merge only into the base branch.
    const current = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
    if (current !== baseBranch) {
      throw new Stop('merge', null, `the main checkout switched to ${current} while the gate ran, not ${baseBranch}: nothing merged`);
    }
    const branchTip = git(repo, ['rev-parse', `refs/heads/${branch}`]).out;
    if (branchTip !== gatedSha) {
      throw new Stop('merge', null, `${branch} moved during the gate (gated ${gatedSha.slice(0, 8)}, now ${branchTip.slice(0, 8)}): nothing merged; run the gate on the new tip and land again`);
    }
    const baseTip = git(repo, ['rev-parse', 'HEAD']).out;
    const contains = git(repo, ['merge-base', '--is-ancestor', baseTip, gatedSha]).status;
    if (contains === 1) {
      throw new Stop('merge', `main moved: ${baseBranch} has new commits, nothing merged; redo the merge into ${branch} and the gate`, `${baseBranch} moved after ${branch} was prepared`, MAIN_MOVED_EXIT_CODE);
    }
    if (contains !== 0) throw new Stop('merge', null, `git merge-base could not compare ${baseBranch} and ${branch}`);
    if (git(repo, ['status', '--porcelain', '--untracked-files=no']).out !== '') {
      throw new Stop('merge', null, `${baseBranch} got uncommitted changes while the gate ran`);
    }
    const merge = git(repo, ['merge', '--no-ff', '--no-stat', '-m', message, gatedSha]);
    if (merge.status !== 0) throw failedMergeStop(options, baseTip, merge.err);
    if (git(repo, ['rev-parse', 'HEAD^1']).out !== baseTip) {
      // A merge commit already sits on the base, so this is not "nothing merged" (exit 12): say how to undo it.
      result.mergeSha = git(repo, ['rev-parse', '--short', 'HEAD']).out;
      throw new Stop('merge', `${baseBranch} moved while merging: it now holds the merge ${result.mergeSha} onto a moved ${baseBranch}, not gated and not pushed; undo with git -C "${repo}" reset --keep ${baseTip}, then land again`, `${baseBranch} moved during the merge`);
    }
    return git(repo, ['rev-parse', '--short', 'HEAD']).out;
  } finally {
    release();
  }
}

// A merge that failed partway may leave no MERGE_HEAD for --abort: reset --merge is safe because the base was clean.
function failedMergeStop(options, baseTip, mergeError) {
  const { repo, baseBranch, branch } = options;
  git(repo, ['reset', '--merge']);
  const restored = git(repo, ['rev-parse', 'HEAD']).out === baseTip && git(repo, ['status', '--porcelain', '--untracked-files=no']).out === '';
  const state = restored
    ? `${baseBranch} unchanged and clean; ${branch} has ${baseBranch} merged in; worktree kept`
    : `${baseBranch} is NOT clean after the failed merge: run git status in ${repo} (it was at ${baseTip})`;
  return new Stop('merge', state, `merge --no-ff ${branch}: ${mergeError}`);
}

// The commands that finish a landing by hand, for the state text after a stop.
function remainingCommands(options, worktree, steps) {
  const { repo, branch, remote, baseBranch } = options;
  const commands = [];
  if (steps.push) commands.push(`git -C "${repo}" push ${remote} ${baseBranch}`);
  if (steps.post && options.post) commands.push(`post command: ${options.post} (in ${repo})`);
  commands.push(`git -C "${repo}" worktree remove --force "${worktree}"`, `git -C "${repo}" branch -d ${branch}`);
  if (!options.noPush) commands.push(`git -C "${repo}" push ${remote} --delete ${branch} (only when it exists on ${remote} and is merged)`);
  return commands.join('; ');
}

function pushBase(options, worktree) {
  const { repo, remote, baseBranch, helperArgs } = options;
  const push = git(repo, [...helperArgs, 'push', remote, baseBranch], PUSH_TIMEOUT_MS);
  result.pushOk = push.status === 0;
  if (!result.pushOk) {
    if (/non-fast-forward|fetch first/.test(push.err)) {
      const baseTip = git(repo, ['rev-parse', 'HEAD^1']).out;
      throw new Stop('push', `merged locally, not pushed: ${baseBranch} holds the merge ${result.mergeSha}, not gated against the new commits on ${remote}/${baseBranch}; worktree and branch kept; undo with git -C "${repo}" reset --keep ${baseTip}, then git -C "${repo}" pull --ff-only ${remote} ${baseBranch}, then land again`, push.err);
    }
    throw new Stop('push', `merged locally, not pushed: ${baseBranch} holds the merge ${result.mergeSha}; worktree and branch kept; a rerun stops at "not ahead", so run by hand: ${remainingCommands(options, worktree, { push: true, post: true })}`, push.err);
  }
}

// Deletes the branch on the remote only when its tip is already in the base; the lease names that tip, so a push from
// elsewhere in between makes the delete fail instead of losing commits. Returns a problem text or null.
function deleteRemoteBranch(options) {
  const { repo, branch, remote, baseBranch, helperArgs } = options;
  const ref = `refs/heads/${branch}`;
  const onRemote = git(repo, [...helperArgs, 'ls-remote', '--exit-code', '--heads', remote, ref], PUSH_TIMEOUT_MS);
  if (onRemote.status === 2) return null;
  if (onRemote.status !== 0) return `ls-remote: ${onRemote.err}`;
  const remoteTip = onRemote.out.split(/\s+/)[0];
  if (git(repo, ['merge-base', '--is-ancestor', remoteTip, 'HEAD']).status !== 0) {
    return `${remote}/${branch} (${remoteTip.slice(0, 8)}) has commits that are not merged into ${baseBranch}: kept; look at them, then delete it by hand`;
  }
  const deleted = git(repo, [...helperArgs, 'push', remote, '--delete', branch, `--force-with-lease=${ref}:${remoteTip}`], PUSH_TIMEOUT_MS);
  return deleted.status === 0 ? null : `remote branch delete: ${deleted.err}`;
}

// Removes the worktree and deletes the branch locally and, after a successful push, on the remote.
function cleanUp(options, worktree) {
  const { repo, branch } = options;
  const problems = [];
  // Our own cwd must not be inside the worktree; a parent process's cwd cannot be moved, that case is reported below.
  process.chdir(repo);
  const removeCommand = `git -C "${repo}" worktree remove --force "${worktree}" (run it from a folder outside the worktree), then git -C "${repo}" worktree prune`;
  const remove = git(repo, ['worktree', 'remove', '--force', worktree]);
  if (remove.status !== 0) problems.push(`worktree remove failed (${remove.err}); run: ${removeCommand}`);
  if (remove.status === 0 && fs.existsSync(worktree)) {
    try {
      fs.rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch (error) {
      problems.push(`the folder ${worktree} could not be deleted (${error.code || error.message}); delete it by hand`);
    }
  }
  git(repo, ['worktree', 'prune']);
  if (fs.existsSync(worktree) && remove.status === 0 && problems.length === 0) problems.push(`the folder ${worktree} is still there`);
  // branch -d compares with the branch's upstream when it has one; what counts here is that the base holds it
  const mergedIntoBase = git(repo, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD']).status === 0;
  const deleteLocal = mergedIntoBase ? git(repo, ['branch', '-D', branch]) : { status: 1, err: `${branch} is not merged into ${options.baseBranch}` };
  if (deleteLocal.status !== 0) problems.push(`deleting branch ${branch} failed (${deleteLocal.err}); run it again after the worktree is gone`);
  if (result.pushOk === true) {
    const remoteProblem = deleteRemoteBranch(options);
    if (remoteProblem) problems.push(remoteProblem);
  }
  result.cleanupOk = problems.length === 0;
  if (problems.length > 0) {
    const how = options.noPush ? 'locally (--no-push)' : 'and pushed';
    throw new Stop('cleanup', `landed ${how}, but cleanup is incomplete`, problems.join('; '));
  }
}

async function land(options) {
  const worktree = runChecks(options);
  result.state = 'nothing changed';
  mergeBaseIntoBranch(options, worktree);

  result.state = `main unchanged; ${options.branch} has ${options.baseBranch} merged in; worktree kept`;
  const gatedSha = gitOrStop('gate', result.state, worktree, ['rev-parse', 'HEAD']);
  const gate = await runShell(options.gate, worktree, options.timeoutMinutes);
  result.gateExit = gate.status;
  if (gate.status !== 0) throw new Stop('gate', result.state, `gate exited ${gate.status}: ${gate.output}`);
  // a file the gate (or someone during it) left in the worktree would be deleted with it
  requireCleanWorktree('gate', result.state, worktree);

  result.mergeSha = mergeIntoBase(options, gatedSha);
  result.state = `merged locally, not pushed: ${options.baseBranch} holds the merge ${result.mergeSha}`;
  if (!options.noPush) pushBase(options, worktree);

  if (options.post) {
    result.state = `merged${options.noPush ? ' locally' : ' and pushed'}; the post command failed; worktree and branches kept; a rerun stops at "not ahead", so run by hand: ${remainingCommands(options, worktree, { post: true })}`;
    const post = await runShell(options.post, options.repo, options.timeoutMinutes);
    result.postExit = post.status;
    if (post.status !== 0) throw new Stop('post', result.state, `post exited ${post.status}: ${post.output}`);
  }
  cleanUp(options, worktree);
  result.ok = true;
  result.state = `landed${options.noPush ? ' locally (--no-push)' : ' and pushed'}; worktree and branch removed`;
}

async function main() {
  let exitCode = FAILED_EXIT_CODE;
  try {
    await land(parseArgs(process.argv.slice(2)));
    exitCode = 0;
  } catch (error) {
    if (error instanceof Stop) {
      result.failedStep = error.step;
      result.detail = error.message;
      if (error.state !== null) result.state = error.state;
      exitCode = error.exitCode;
    } else {
      // Anything unexpected (a locked folder, a full disk) still ends in a JSON line with the state reached so far.
      result.failedStep = 'internal';
      result.detail = tail(error?.stack || String(error));
      result.state = `${result.state}; an internal error stopped the run: check git status in the repo`;
    }
  }
  console.log(JSON.stringify(result));
  return exitCode;
}

// Importing the file (for its helper builder, in tests) must not start a landing.
if (path.resolve(fileURLToPath(import.meta.url)).toLowerCase() === path.resolve(process.argv[1] || '').toLowerCase()) {
  process.exitCode = await main();
}

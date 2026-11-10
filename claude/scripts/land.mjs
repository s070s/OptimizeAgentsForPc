// Lands a reviewed worktree branch in one call and prints one JSON line. Usage:
//   node ~/.claude/scripts/land.mjs --repo <main checkout> --branch <name> --gate "<cmd>" [--post "<cmd>"]
//     [--message <text>] [--push-helper gh:<user>] [--no-push] [--base main] [--remote origin] [--timeout <minutes>]
// Steps, stopping at the first failure: (1) merge the base branch into the branch, in its worktree; a conflict goes to
// merge-keep-both.mjs and, when that refuses, the merge is aborted; (2) run --gate in the worktree; (3) merge --no-ff
// into the base branch of --repo under a short lock, only when the branch still contains the base (else exit 12: main
// moved, redo the merge and the gate); (4) push, never forced; (5) run --post in --repo; (6) remove the worktree from
// a cwd outside it and delete a leftover folder; (7) delete the branch locally and, when it exists on the remote and
// the push worked, there. --post and the gate run through the shell with a timeout.
// --push-helper gh:<user> pushes with `gh auth token -u <user>` as the password (the helper list is reset first).
// JSON fields: ok, failedStep, state (what the repo looks like now), detail, mergeSha, gateExit, pushOk (null = not
// attempted), postExit (null = not run), cleanupOk (null = not reached). Exit: 0 landed, 1 refused or failed, 2 usage,
// 12 main moved before the merge.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const MAIN_MOVED_EXIT_CODE = 12;
const GIT_TIMEOUT_MS = 120000;
const PUSH_TIMEOUT_MS = 300000;
const DEFAULT_COMMAND_TIMEOUT_MINUTES = 30;
const LOCK_WAIT_MS = 60000;
const LOCK_STALE_MS = 600000;
const LOCK_POLL_MS = 500;
const DETAIL_MAX_CHARS = 600;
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
    this.state = state;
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
function buildHelperArgs(pushHelper) {
  if (!pushHelper) return [];
  const match = /^gh:(.+)$/.exec(pushHelper);
  if (!match || !HELPER_USER_PATTERN.test(match[1])) {
    throw new Stop('usage', 'nothing changed', '--push-helper must be gh:<user> with a plain GitHub user name', USAGE_EXIT_CODE);
  }
  const user = match[1];
  const helper = `!f(){ echo username=${user}; echo "password=$(gh auth token -u ${user})"; }; f`;
  return ['-c', 'credential.helper=', '-c', `credential.helper=${helper}`];
}

function tail(text) {
  const trimmed = (text || '').trim();
  return trimmed.length > DETAIL_MAX_CHARS ? `...${trimmed.slice(-DETAIL_MAX_CHARS)}` : trimmed;
}

// Runs git without a terminal prompt; never throws.
function git(cwd, args, timeout = GIT_TIMEOUT_MS) {
  const run = spawnSync('git', args, {
    cwd, encoding: 'utf8', timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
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

function runChecks(options) {
  const { repo, branch, baseBranch, remote } = options;
  const toplevel = gitOrStop('checks', 'nothing changed', repo, ['rev-parse', '--show-toplevel']);
  if (path.resolve(toplevel) !== path.resolve(repo)) throw new Stop('checks', 'nothing changed', `--repo ${repo} is not the root of a checkout`);
  const current = gitOrStop('checks', 'nothing changed', repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (current !== baseBranch) throw new Stop('checks', 'nothing changed', `the main checkout is on ${current}, not ${baseBranch}`);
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
  if (!worktree || worktree === path.resolve(repo)) throw new Stop('checks', 'nothing changed', `${branch} is not checked out in a separate worktree`);
  if (gitOrStop('checks', 'nothing changed', worktree, ['status', '--porcelain']) !== '') {
    throw new Stop('checks', 'nothing changed', `the worktree ${worktree} has uncommitted or untracked files: commit them or move them away`);
  }
  if (!options.noPush && git(repo, ['remote', 'get-url', remote]).status !== 0) {
    throw new Stop('checks', 'nothing changed', `no remote ${remote} in ${repo} (use --no-push to land without a push)`);
  }
  return worktree;
}

// Step 1: the branch gets the base branch merged in; append-only conflicts are resolved by keeping both sides.
function mergeBaseIntoBranch(options, worktree) {
  const { baseBranch, branch } = options;
  const merge = git(worktree, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-edit', baseBranch]);
  if (merge.status === 0) return;
  const conflicted = git(worktree, ['diff', '--name-only', '--diff-filter=U']).out.split(/\r?\n/).filter(Boolean);
  const abortedState = `merge aborted, ${branch} and ${baseBranch} unchanged`;
  if (conflicted.length === 0) {
    git(worktree, ['merge', '--abort']);
    throw new Stop('merge-main', abortedState, `merging ${baseBranch} into ${branch} failed: ${merge.err}`);
  }
  const keepBoth = spawnSync(process.execPath, [KEEP_BOTH_SCRIPT, ...conflicted.map(file => path.join(worktree, file))], {
    encoding: 'utf8', timeout: GIT_TIMEOUT_MS,
  });
  if (keepBoth.status !== 0) {
    git(worktree, ['merge', '--abort']);
    throw new Stop('merge-main', abortedState, `conflict in ${conflicted.join(', ')} is not append-only: ${tail(keepBoth.stderr)}`);
  }
  const finish = git(worktree, ['add', '--', ...conflicted]);
  const commit = finish.status === 0 ? git(worktree, ['commit', '--no-edit', '-q']) : finish;
  if (commit.status !== 0) {
    git(worktree, ['merge', '--abort']);
    throw new Stop('merge-main', abortedState, `could not finish the resolved merge: ${commit.err}`);
  }
}

// Runs a shell command (gate, post) with a timeout; returns { status, output }.
function runShell(command, cwd, timeoutMinutes) {
  const run = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: timeoutMinutes * 60000 });
  const timedOut = run.error?.code === 'ETIMEDOUT';
  const status = run.status ?? (timedOut ? 124 : -1);
  return { status, output: tail(`${run.stdout || ''}\n${run.stderr || ''}${run.error ? `\n${run.error.message}` : ''}`) };
}

function acquireLock(repo) {
  const key = crypto.createHash('sha1').update(path.resolve(repo).toLowerCase()).digest('hex').slice(0, 12);
  const lockDir = path.join(os.tmpdir(), 'claude', `land-${key}.lock`);
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(lockDir);
      return () => fs.rmSync(lockDir, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const ageMs = Date.now() - fs.statSync(lockDir, { throwIfNoEntry: false })?.mtimeMs;
      if (ageMs > LOCK_STALE_MS) fs.rmSync(lockDir, { recursive: true, force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
    }
  }
  throw new Stop('merge', 'nothing changed', `another landing holds the lock ${lockDir}`);
}

// Step 3: optimistic merge under a short lock: the branch must already contain the base (merge_item.sh protocol).
function mergeIntoBase(options) {
  const { repo, branch, baseBranch, message } = options;
  const release = acquireLock(repo);
  try {
    const contains = git(repo, ['merge-base', '--is-ancestor', baseBranch, branch]).status;
    if (contains === 1) {
      throw new Stop('merge', `main moved: ${baseBranch} has new commits, nothing merged; redo the merge into ${branch} and the gate`, `${baseBranch} moved after ${branch} was prepared`, MAIN_MOVED_EXIT_CODE);
    }
    if (contains !== 0) throw new Stop('merge', 'nothing changed', `git merge-base could not compare ${baseBranch} and ${branch}`);
    if (git(repo, ['status', '--porcelain', '--untracked-files=no']).out !== '') {
      throw new Stop('merge', 'nothing merged', `${baseBranch} got uncommitted changes while the gate ran`);
    }
    const merge = git(repo, ['merge', '--no-ff', '-m', message, branch]);
    if (merge.status !== 0) {
      git(repo, ['merge', '--abort']);
      throw new Stop('merge', `merge aborted, ${baseBranch} unchanged`, `merge --no-ff ${branch}: ${merge.err}`);
    }
    return git(repo, ['rev-parse', '--short', 'HEAD']).out;
  } finally {
    release();
  }
}

function pushBase(options) {
  const { repo, remote, baseBranch, helperArgs } = options;
  const push = git(repo, [...helperArgs, 'push', remote, baseBranch], PUSH_TIMEOUT_MS);
  result.pushOk = push.status === 0;
  if (!result.pushOk) {
    throw new Stop('push', `merged locally, not pushed: ${baseBranch} holds the merge ${result.mergeSha}; worktree and branch kept; fix the push and run git push ${remote} ${baseBranch}`, push.err);
  }
}

// Removes the worktree and deletes the branch locally and, after a successful push, on the remote.
function cleanUp(options, worktree) {
  const { repo, branch, remote, helperArgs } = options;
  const problems = [];
  // A process whose cwd is inside the worktree keeps Windows from deleting it.
  process.chdir(repo);
  const remove = git(repo, ['worktree', 'remove', '--force', worktree]);
  if (remove.status !== 0) problems.push(`worktree remove: ${remove.err}`);
  if (fs.existsSync(worktree) && remove.status === 0) {
    fs.rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  git(repo, ['worktree', 'prune']);
  if (fs.existsSync(worktree)) problems.push(`the folder ${worktree} is still there`);
  const deleteLocal = git(repo, ['branch', '-d', branch]);
  if (deleteLocal.status !== 0) problems.push(`branch -d: ${deleteLocal.err}`);
  if (result.pushOk === true) {
    const onRemote = git(repo, [...helperArgs, 'ls-remote', '--exit-code', '--heads', remote, branch], PUSH_TIMEOUT_MS);
    if (onRemote.status === 0) {
      const deleteRemote = git(repo, [...helperArgs, 'push', remote, '--delete', branch], PUSH_TIMEOUT_MS);
      if (deleteRemote.status !== 0) problems.push(`remote branch delete: ${deleteRemote.err}`);
    } else if (onRemote.status !== 2) {
      problems.push(`ls-remote: ${onRemote.err}`);
    }
  }
  result.cleanupOk = problems.length === 0;
  if (problems.length > 0) {
    throw new Stop('cleanup', `landed and pushed, but cleanup is incomplete: ${problems.join('; ')}`, problems.join('; '));
  }
}

function land(options) {
  const worktree = runChecks(options);
  result.state = 'nothing changed';
  mergeBaseIntoBranch(options, worktree);

  result.state = `main unchanged; ${options.branch} has ${options.baseBranch} merged in; worktree kept`;
  const gate = runShell(options.gate, worktree, options.timeoutMinutes);
  result.gateExit = gate.status;
  if (gate.status !== 0) throw new Stop('gate', result.state, `gate exited ${gate.status}: ${gate.output}`);

  result.mergeSha = mergeIntoBase(options);
  result.state = `merged locally, not pushed: ${options.baseBranch} holds the merge ${result.mergeSha}`;
  if (!options.noPush) pushBase(options);

  if (options.post) {
    result.state = `merged${options.noPush ? '' : ' and pushed'}; the post command failed; worktree and branches kept`;
    const post = runShell(options.post, options.repo, options.timeoutMinutes);
    result.postExit = post.status;
    if (post.status !== 0) throw new Stop('post', result.state, `post exited ${post.status}: ${post.output}`);
  }
  cleanUp(options, worktree);
  result.ok = true;
  result.state = `landed${options.noPush ? ' locally (--no-push)' : ' and pushed'}; worktree and branch removed`;
}

function main() {
  let exitCode = 0;
  try {
    land(parseArgs(process.argv.slice(2)));
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    result.failedStep = error.step;
    result.detail = error.message;
    result.state = error.state;
    exitCode = error.exitCode;
  }
  console.log(JSON.stringify(result));
  return exitCode;
}

process.exitCode = main();

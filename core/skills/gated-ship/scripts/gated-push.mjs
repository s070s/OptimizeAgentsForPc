// Gated push: runs the check chain, then the end-to-end command N times, and pushes the tested commit only if every
// step exited 0, the working tree stayed clean and HEAD is still the tested SHA. Prints pass/fail counts.
// Usage:
//   node gated-push.mjs --repo <path> --chain "<cmd1> && <cmd2> && ..." [--step "<cmd>"]... [--e2e "<cmd>" --runs 2]
//                       [--remote origin] [--branch main] [--dry-run] [--log <file>] [--step-timeout <minutes, default 30>]
//   node gated-push.mjs --repo <path> --from-log <file> [--remote origin] [--branch main]
// --chain is split on "&&" outside quotes so each command is reported separately; --step adds more commands after it.
// At least one check is required: with none the script refuses (exit 2) instead of pushing an untested commit.
// Commands run through the platform shell (cmd.exe on Windows, /bin/sh elsewhere); environment variables pass through.
// --dry-run runs every check but does not push. --from-log pushes without rerunning the checks, only when that log's
// last SUMMARY is a passed dry run of the commit HEAD is on now and of this run's branch.
// A step (or e2e run) that exceeds --step-timeout is killed with its whole process tree and counts as failed.
// The first failed e2e run ends the gate (reason "e2e run <n>/<N> failed"); the counts stay in the SUMMARY.
// A step's output is shown as it comes; when it fails, its last lines are repeated next to the FAIL line (and in --log).
// With --from-log the same --chain/--step/--e2e/--remote must be given again: the dry run's SUMMARY holds their hash.
// HEAD must be on --branch (or detached, e.g. a temp merge worktree): a feature checkout is never pushed onto main.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

// A credential prompt or dead network must not hang a background gate forever. GATED_PUSH_TIMEOUT_MS: tests only.
const PUSH_TIMEOUT_MS = Number(process.env.GATED_PUSH_TIMEOUT_MS ?? 180_000);
const DEFAULT_STEP_TIMEOUT_MINUTES = 30;
const FAILED_STEP_TAIL_LINES = 40;
const RECENT_OUTPUT_CHARS = 20_000;
const PIPE_DRAIN_MS = 2000; // after the step's shell exits, how long its output pipes may stay open
const KNOWN_FLAGS = new Set(["--repo", "--chain", "--step", "--e2e", "--runs", "--remote", "--branch", "--dry-run", "--log", "--step-timeout", "--from-log"]);

function readArguments(argv) {
  const options = { step: [] };
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index].replace(/^--/, "");
    if (key === "dry-run") { options.dryRun = true; continue; }
    const value = argv[++index];
    if (value === undefined || KNOWN_FLAGS.has(value)) { console.error(`--${key} needs a value`); process.exit(2); }
    if (key === "step") options.step.push(value);
    else options[key] = value;
  }
  return options;
}

// Split "a && b" into commands, but not on an "&&" inside single or double quotes.
function splitChain(chain) {
  const parts = []; let current = ""; let quote = null;
  for (let index = 0; index < chain.length; index++) {
    const char = chain[index];
    if (quote) { if (char === quote) quote = null; current += char; continue; }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === "&" && chain[index + 1] === "&") { parts.push(current); current = ""; index++; continue; }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function git(repo, args, extra = {}) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", ...extra });
  const timedOut = result.error?.code === "ETIMEDOUT";
  return { ok: result.status === 0, timedOut, output: (result.stdout || "").trim(), error: (result.stderr || result.error?.message || "").trim() };
}

function log(options, line) {
  console.log(line);
  if (options.log) appendFileSync(options.log, line + "\n");
}

// Kills a process and everything it started: taskkill walks the tree on Windows; elsewhere the step runs as its own
// process group (detached) and the group gets the signal.
function killProcessTree(pid) {
  if (process.platform === "win32") { spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", timeout: 30_000 }); return; }
  try { process.kill(-pid, "SIGKILL"); } catch { /* the group is already gone */ }
}

// Runs one step with a timeout; resolves { passed, timedOut }. On timeout the whole process tree is killed.
function runCommand(options, command) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, { cwd: options.repo, shell: true, stdio: ["inherit", "pipe", "pipe"], env: process.env, detached: process.platform !== "win32" });
    let recentOutput = ""; // the end of what the step printed (stdout and stderr), for the failure report
    const passOn = (stream, chunk) => {
      stream.write(chunk);
      recentOutput = (recentOutput + chunk.toString()).slice(-RECENT_OUTPUT_CHARS);
    };
    child.stdout.on("data", (chunk) => passOn(process.stdout, chunk));
    child.stderr.on("data", (chunk) => passOn(process.stderr, chunk));
    let timedOut = false;
    let settled = false;
    let shellExited = false;
    const settle = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const seconds = Math.round((Date.now() - started) / 1000);
      const passed = !timedOut && exitCode === 0;
      if (!passed) {
        const tail = recentOutput.split(/\r?\n/).filter((line) => line.trim()).slice(-FAILED_STEP_TAIL_LINES);
        if (tail.length) log(options, `--- last ${tail.length} lines of the failed step ---\n${tail.join("\n")}\n---`);
      }
      const label = timedOut ? `TIMEOUT  limit=${stepTimeoutMs / 1000}s` : `${exitCode === 0 ? "PASS" : "FAIL"}  exit=${exitCode}`;
      log(options, `${label}  ${seconds}s  ${command}`);
      resolve({ passed, timedOut });
    };
    const timer = setTimeout(() => {
      // an exited shell has its status already and its pid may belong to another program by now: kill nothing then
      if (shellExited) return;
      timedOut = true;
      killProcessTree(child.pid);
      setTimeout(() => settle(1), 5_000).unref(); // a survivor holding the handle must not hang the gate
    }, stepTimeoutMs);
    child.on("error", () => settle(1));
    // The step ends with its shell, not with its pipes: a background program that outlives it holds them open.
    child.on("exit", (code) => {
      shellExited = true;
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        settle(code ?? 1);
      }, PIPE_DRAIN_MS).unref();
    });
    child.on("close", (code) => settle(code ?? 1));
  });
}

function stateProblem(repo, testedSha) {
  const head = git(repo, ["rev-parse", "HEAD"]).output;
  if (head !== testedSha) return `HEAD moved from ${testedSha} to ${head} during the checks`;
  const dirty = git(repo, ["status", "--porcelain", "--untracked-files=no"]).output;
  if (dirty) return `tracked files changed during the checks:\n${dirty}`;
  return null;
}

// One hash of everything the gate was asked to run, so --from-log can tell a dry run of other checks from this one.
function gateHash(options, steps, e2eRuns, remote) {
  const request = JSON.stringify({ steps, e2e: options.e2e ?? null, e2eRuns, remote });
  return createHash("sha256").update(request).digest("hex").slice(0, 16);
}

function finish(options, summary, exitCode) {
  log(options, "SUMMARY " + JSON.stringify(summary));
  process.exit(exitCode);
}

// The last SUMMARY of a --dry-run log counts as "tested" only when everything passed on this exact commit.
function dryRunProblem(file, testedSha, branch, gate) {
  if (!existsSync(file)) return `log not found: ${file}`;
  const line = readFileSync(file, "utf8").split(/\r?\n/).filter((text) => text.startsWith("SUMMARY ")).pop();
  if (!line) return "no SUMMARY line in the log";
  let previous; try { previous = JSON.parse(line.slice("SUMMARY ".length)); } catch { return "unreadable SUMMARY line"; }
  if (previous.testedSha !== testedSha) return `the log tested ${previous.testedSha}, HEAD is ${testedSha}`;
  if (previous.branch !== branch) return `the log tested branch ${previous.branch}, this run pushes ${branch}`;
  if (previous.gateHash !== gate) return "the log's dry run used other checks, e2e command or remote than this call (give the same --chain/--step/--e2e/--runs/--remote)";
  const allPassed = previous.stepsTotal > 0 && previous.stepsPassed === previous.stepsTotal && previous.e2ePassed === previous.e2eTotal;
  if (!allPassed || !String(previous.reason ?? "").startsWith("dry run")) return "the log is not a fully passed dry run";
  return null;
}

const options = readArguments(process.argv.slice(2));
if (!options.repo) { console.error("missing --repo"); process.exit(2); }
const steps = [...splitChain(options.chain ?? ""), ...options.step];
const e2eRuns = options.e2e ? Number(options.runs ?? 1) : 0;
if (!options["from-log"] && !steps.length) { console.error("no checks given (--chain/--step); refusing to push an untested commit"); process.exit(2); }
if (options.e2e && !(Number.isInteger(e2eRuns) && e2eRuns >= 1)) { console.error("--runs must be an integer >= 1"); process.exit(2); }
const stepTimeoutMinutes = Number(options["step-timeout"] ?? DEFAULT_STEP_TIMEOUT_MINUTES);
if (!(stepTimeoutMinutes > 0)) { console.error("--step-timeout must be a positive number of minutes"); process.exit(2); }
const stepTimeoutMs = stepTimeoutMinutes * 60_000;
const remote = options.remote ?? "origin";
const current = git(options.repo, ["branch", "--show-current"]).output;
const branch = options.branch ?? current;
if (current && branch && current !== branch) { console.error(`HEAD is on ${current}, not ${branch}; merge into ${branch} first (--no-ff)`); process.exit(2); }

const testedSha = git(options.repo, ["rev-parse", "HEAD"]).output;
if (!testedSha) { console.error(`not a git repo or no commits: ${options.repo}`); process.exit(2); }
const summary = { testedSha, branch, stepsPassed: 0, stepsTotal: steps.length, e2ePassed: 0, e2eTotal: e2eRuns, pushed: false, gateHash: gateHash(options, steps, e2eRuns, remote) };
const startProblem = git(options.repo, ["status", "--porcelain", "--untracked-files=no"]).output;
if (startProblem) { summary.reason = "uncommitted changes before the checks"; finish(options, summary, 1); }
if (!branch) { summary.reason = "detached HEAD and no --branch given"; finish(options, summary, 1); }

if (options["from-log"]) {
  const problem = dryRunProblem(options["from-log"], testedSha, branch, summary.gateHash);
  if (problem) { summary.reason = `--from-log refused: ${problem}`; finish(options, summary, 1); }
  summary.fromLog = options["from-log"];
} else {
  log(options, `gated-push ${testedSha} → ${remote}/${branch} (${steps.length} steps, e2e ×${e2eRuns})`);
  for (const step of steps) {
    const outcome = await runCommand(options, step);
    if (!outcome.passed) { summary.reason = `${outcome.timedOut ? "step timed out" : "step failed"}: ${step}`; finish(options, summary, 1); }
    summary.stepsPassed++;
  }
  for (let run = 1; run <= e2eRuns; run++) {
    const outcome = await runCommand(options, options.e2e);
    if (!outcome.passed) { summary.reason = `e2e run ${run}/${e2eRuns} ${outcome.timedOut ? "timed out" : "failed"}; the remaining runs were not started`; finish(options, summary, 1); }
    summary.e2ePassed++;
  }
}

const problem = stateProblem(options.repo, testedSha);
if (problem) { summary.reason = problem; finish(options, summary, 1); }
if (options.dryRun) { summary.reason = "dry run: all checks passed, push skipped"; finish(options, summary, 0); }

// Push the exact tested commit, not whatever the branch points to by then. No prompts: fail instead of hanging.
const push = git(options.repo, ["push", remote, `${testedSha}:refs/heads/${branch}`], {
  timeout: PUSH_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
});
summary.pushed = push.ok;
if (push.timedOut) summary.reason = `push timed out after ${PUSH_TIMEOUT_MS / 1000}s (credential prompt or network)`;
else if (!push.ok) summary.reason = `push refused: ${push.error.split("\n").slice(-3).join(" ")}`;
finish(options, summary, push.ok ? 0 : 1);

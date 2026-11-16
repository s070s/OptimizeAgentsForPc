// Watches the CI runs of one commit ONCE (gh run watch, no polling loop), and retries a run once when its failure log
// matches a known flaky pattern. Prints one line per run and a JSON summary; exit 0 only when every run succeeded.
// Usage: node ci-check.mjs --repo <owner/name> --sha <commit> [--flaky "<regex>"]... [--no-rerun] [--timeout <minutes>]
// --timeout is the overall deadline for everything below (default 30 minutes, decimals allowed). When it passes, a
// running gh is killed, "CI unchecked: timed out ..." is printed and the exit code is 3 (1 = failed or unchecked, 2 = usage).
// Needs the GitHub CLI `gh`, already signed in. Never prints tokens. When gh is missing or answers garbage, it prints
// "CI unchecked: <reason>" and exits 1 — never a pass.
// A run that is already on attempt 2+ (someone retried it) is not retried again.
// Testing: set GH_BIN to a Node script that answers like gh, and CI_CHECK_WAIT_MS to shorten the waits.
import { spawnSync } from "node:child_process";

const RUN_APPEAR_TRIES = 6;          // a just-pushed commit needs a few seconds before its runs exist
const RUN_APPEAR_WAIT_MS = Number(process.env.CI_CHECK_WAIT_MS ?? 10_000);
const RERUN_START_TRIES = 6;         // after "gh run rerun" the old attempt stays completed for a few seconds
const FAILED_LOG_LINES_SHOWN = 25;
const DEFAULT_TIMEOUT_MINUTES = 30;
const TIMED_OUT_EXIT_CODE = 3;

class Unchecked extends Error {}
class TimedOut extends Unchecked {}

let deadline = Infinity; // set from --timeout before the first gh call

function readArguments(argv) {
  const options = { flaky: [] };
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index].replace(/^--/, "");
    if (key === "no-rerun") { options.noRerun = true; continue; }
    const value = argv[++index];
    if (value === undefined || value.startsWith("--")) { console.error(`--${key} needs a value`); process.exit(2); }
    if (key === "flaky") options.flaky.push(value);
    else options[key] = value;
  }
  return options;
}

function gh(args) {
  const [command, prefix] = process.env.GH_BIN ? [process.execPath, [process.env.GH_BIN]] : ["gh", []];
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new TimedOut("timed out before gh could be asked again");
  const result = spawnSync(command, [...prefix, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: remaining });
  if (result.error && result.error.code === "ETIMEDOUT") throw new TimedOut(`timed out while waiting for gh ${args.slice(0, 2).join(" ")}`);
  const error = (result.error ? `${command}: ${result.error.message}` : (result.stderr || "").trim()).slice(0, 300);
  return { ok: result.status === 0, output: result.stdout || "", error };
}

// gh output that must be JSON; anything else means CI could not be checked.
function ghJson(args) {
  const result = gh(args);
  if (!result.ok && !result.output.trim()) throw new Unchecked(`gh ${args.slice(0, 2).join(" ")} failed: ${result.error || "no output"}`);
  try { return JSON.parse(result.output); } catch { throw new Unchecked(`gh ${args.slice(0, 2).join(" ")} returned no JSON: ${result.error || result.output.slice(0, 200)}`); }
}

function sleep(milliseconds) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new TimedOut("timed out while waiting for the runs");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(milliseconds, remaining));
}

// Waits for the runs to appear, then until the list stops growing: several workflows on one push appear one by one.
function findRuns(options) {
  const list = () => ghJson(["run", "list", "-R", options.repo, "--commit", options.sha, "--json", "databaseId,workflowName,status,conclusion", "--limit", "50"]);
  let runs = [];
  for (let attempt = 1; attempt <= RUN_APPEAR_TRIES && !runs.length; attempt++) {
    runs = list();
    if (!runs.length) sleep(RUN_APPEAR_WAIT_MS);
  }
  for (let attempt = 1; runs.length && attempt <= RUN_APPEAR_TRIES; attempt++) {
    sleep(RUN_APPEAR_WAIT_MS);
    const again = list();
    if (again.length === runs.length) break;
    runs = again;
  }
  return runs;
}

function viewRun(options, runId, fields) {
  return ghJson(["run", "view", String(runId), "-R", options.repo, "--json", fields]);
}

function watchOnce(options, runId) {
  gh(["run", "watch", String(runId), "-R", options.repo, "--exit-status"]); // non-zero on a failed run: read the view
  return viewRun(options, runId, "conclusion,status,attempt,jobs");
}

function failedLog(options, runId) {
  return gh(["run", "view", String(runId), "-R", options.repo, "--log-failed"]).output;
}

// After "gh run rerun" wait until the new attempt exists, so the watch is on the retry and not the old failure.
function rerunAndWatch(options, runId, attemptBefore, result) {
  const rerun = gh(["run", "rerun", String(runId), "-R", options.repo, "--failed"]);
  if (!rerun.ok) { result.rerunError = rerun.error; return null; }
  for (let attempt = 1; attempt <= RERUN_START_TRIES; attempt++) {
    const view = viewRun(options, runId, "attempt,status");
    if (view.attempt > attemptBefore || view.status !== "completed") return watchOnce(options, runId);
    sleep(RUN_APPEAR_WAIT_MS);
  }
  result.rerunError = "the rerun did not start in time";
  return null;
}

function checkRun(options, run) {
  let view = watchOnce(options, run.databaseId);
  const result = { workflow: run.workflowName, runId: run.databaseId, conclusion: view.conclusion, attempt: view.attempt, retried: false };
  if (view.conclusion === "success") return result;
  let logText = failedLog(options, run.databaseId);
  const flakyMatch = options.flakyRegexes.find((regex) => regex.test(logText));
  if (flakyMatch && (view.attempt ?? 1) > 1) result.note = `matches the known flake but attempt ${view.attempt} is already a retry; not retrying again`;
  else if (flakyMatch && !options.noRerun) {
    result.flakyMatch = options.flaky[options.flakyRegexes.indexOf(flakyMatch)];
    const after = rerunAndWatch(options, run.databaseId, view.attempt ?? 1, result);
    if (after) {
      result.retried = true;
      view = after;
      result.conclusion = view.conclusion;
      result.attempt = view.attempt;
      if (view.conclusion === "success") return result;
      logText = failedLog(options, run.databaseId);
    }
  }
  result.failedJobs = (view.jobs || []).filter((job) => job.conclusion === "failure").map((job) => job.name);
  result.logTail = logText.split("\n").filter((line) => /error|fail|✗/i.test(line)).slice(0, FAILED_LOG_LINES_SHOWN);
  return result;
}

const options = readArguments(process.argv.slice(2));
const timeoutMinutes = Number(options.timeout ?? DEFAULT_TIMEOUT_MINUTES);
if (!(timeoutMinutes > 0)) { console.error("--timeout needs a number of minutes above 0"); process.exit(2); }
deadline = Date.now() + timeoutMinutes * 60_000;
if (!options.repo || !options.sha) { console.error("usage: --repo <owner/name> --sha <commit> [--flaky <regex>]..."); process.exit(2); }
try { options.flakyRegexes = options.flaky.map((pattern) => new RegExp(pattern)); }
catch (error) { console.error(`invalid --flaky pattern: ${error.message}`); process.exit(2); }

try {
  const runs = findRuns(options);
  if (!runs.length) { console.log(JSON.stringify({ sha: options.sha, runs: [], note: "CI unchecked: no CI run found for this commit" })); process.exit(1); }
  const results = runs.map((run) => checkRun(options, run));
  for (const result of results) console.log(`${result.conclusion === "success" ? "PASS" : "FAIL"}  ${result.workflow}  run ${result.runId}${result.retried ? "  (retried once: known flake)" : ""}`);
  const passed = results.filter((result) => result.conclusion === "success").length;
  console.log(JSON.stringify({ sha: options.sha, passed, total: results.length, results }, null, 1));
  process.exit(passed === results.length ? 0 : 1);
} catch (error) {
  if (!(error instanceof Unchecked)) throw error;
  console.log(JSON.stringify({ sha: options.sha, note: `CI unchecked: ${error.message}` }));
  process.exit(error instanceof TimedOut ? TIMED_OUT_EXIT_CODE : 1);
}

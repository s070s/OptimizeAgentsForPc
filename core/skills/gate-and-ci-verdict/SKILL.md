---
name: gate-and-ci-verdict
description: Use before saying tests, build or CI pass, are green or verified; before merge/push; when CI is red or suspiciously fast, or a test run hangs. Not for flakes (flake-triage).
---

# Gate and CI verdict

**A run is green only when it exited 0 AND logged no error marker AND finished inside its timeout AND actually ran the tests it was meant to run.** Exit code alone has lied in both directions: a null-dereference regression stayed "green" on CI for weeks because the runner printed a script error and still exited 0; a sweep reported "failed" because its last line was a `grep -c` that found zero matches.

REQUIRED BACKGROUND: `finish-checklist` (evidence before claims). This skill supplies what "evidence" means for test and CI runs.

**Adapter:** `adapters/<project>.md` holds the test commands, the error markers, the debug mode, the CI repo and summary line. Other skills (worktree-item-pipeline, flake-triage) read their test facts from this adapter. Without one, discover: the runner (package.json scripts, Makefile, CI yaml), how it reports failures, which strings mean "error" even at exit 0. A {{agents:project-profile}} found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## The verdict rule

The commands in this skill (`timeout`, `sed`, `${PIPESTATUS[0]}`, `verdict.sh`) are Git Bash; from a PowerShell shell run them through Git Bash (`heavy.mjs` without `--pwsh` does).

1. Run bounded and non-interactive: `timeout --kill-after=10 <limit> <cmd> < /dev/null > <log> 2>&1`. Without `< /dev/null` a debugger prompt waits forever; without `timeout` a hang never ends.
2. Strip ANSI colour codes before grepping (`sed 's/\x1b\[[0-9;]*m//g'`).
3. FAIL if any: exit code non-zero (124/137 = hung and killed: almost always an error inside an async path, not slowness), an error marker from the adapter, a "nothing matched / 0 tests ran" condition, fewer tests than expected.
4. Never judge by one pass string: runners print several formats (four different pass formats coexisted in one project).
5. Debug/strict modes (adapter, e.g. Godot `-d`, `NODE_OPTIONS=--trace-warnings`, `-Werror`) belong in the local gate, under timeout; they turn errors into hangs, so CI stays on the plain mode.

`scripts/verdict.sh` implements 1-3: `verdict.sh -t 300 -e '^SCRIPT ERROR|debug>' -- <cmd...>` prints `VERDICT PASS|FAIL (<reason>) log=<path>` and exits 0/1. A run that reports 0 tests fails, even with exit 0, unless `-z` allows it.

### Shell traps that fake an exit code

| Trap | Effect | Use instead |
|---|---|---|
| `cmd \| tail; echo $?` | status of `tail` | `${PIPESTATUS[0]}` read immediately, or log to a file |
| `echo ...; echo exit=${PIPESTATUS[0]}` | an intervening command reset it | capture `rc=$?` on the next line |
| script ending `grep -c FAIL log` or `[ -n "$x" ] && echo` | exits 1 when nothing failed | end with an explicit `exit $rc` |
| CI step `shell: bash` | runs as `bash -e -o pipefail`: a loop stops at the first failing test | put loops in a script with its own `set -uo pipefail` and no `-e` (red runs once ended after 60 of 358 suites in 6 min) |
| selector or glob matching nothing | "0 failed" = green | treat an empty selection as an error |

Relation to `gated-ship`: gated-ship executes "check, then push, then look at CI"; this skill defines what counts as passing at each step and how to read a CI run. When both apply, follow gated-ship's flow with this verdict rule.

## Gate ladder

| Level | Runs | When |
|---|---|---|
| Item | new tests (both modes) + every test that references a changed file or class | before review and before merge |
| After each merge | union of the tests touched by every item merged since the last gate | parallel branches pass alone and still break together |
| Phase gate | full suite, both modes, in a **detached gate worktree** (`git worktree add --detach <dir> main`, rebuild caches there) | phase end, before a release, before a stable stop |
| CI | the pushed SHA, watched to completion | after every push that changes code, only with `ci=github-actions` (Settings in {{agents:instruction-file}}); `ci=off` → no CI level, report "CI: off by setting" |

Rerun any red alone 3 times before calling it a flake, then treat it with `flake-triage`. Never run gates in the main checkout when its caches go stale between merges (adapter), and never run two sweeps over the same tests at once if they share state on disk.

## Reading CI

1. Find the run **for the pushed SHA**, not "the latest run": `gh run list` and `workflow_runs[0]` right after a push can still show the previous run. `scripts/ci_watch.sh <owner/repo> <sha> [poll=60] [appear_timeout=600] [overall_timeout=1800]` (exit 3 = CI UNCHECKED: timed out while a run was queued or running; exit 2 = gh missing or not signed in, no run appeared, or GH_API_FAILED (the API call failed 3 times: CI unchecked)) filters by `head_sha`, waits for every run to complete, and prints per-job conclusions, durations and the summary line (`CI_SUMMARY_RE`).
2. Judge by the log's summary line (e.g. `N suite(s): N passed, 0 failed`), the FAIL list and the job duration, not the badge. A red job far shorter than usual stopped early; a green job far shorter than usual ran less than you think.
3. Never write "CI green" or "verified" into a report or doc without a run id you read. If `gh` is missing or its token expired, say "CI unchecked" (a doc once said "verified" while the package job had been red for 12 days, 2026-09-09..21).
4. Report elapsed and expected time while waiting.
5. Red with no code cause: artifact storage quota full (an 80 MB artifact per push fills a private repo's quota), expired caches, a renamed release asset, a tool version pin that moved locally but not in CI.

## Writing runners and CI

- One runner script shared by local and CI, so parity is structural. Version pins in CI move with the local toolchain.
- Assert the real artifact (exists, size above a floor) instead of trusting an exporter's or bundler's exit code.
- `timeout-minutes` on every job; upload logs on `failure() || cancelled()` (a timeout is a cancel).
- A partial run (selected tests) must not produce a release artifact.
- Put a "VERIFICATION BOUNDARY" comment at the top of the workflow: what has and has not been confirmed on a real runner.
- After editing any text that states the verdict rule, grep for the inverted phrasing ("judged by exit code"): it was reintroduced four times in one merge (2026-09-28).

## Common mistakes

| Mistake | Fix |
|---|---|
| "exit 0, so it passed" | verdict rule, all four conditions |
| Hang treated as slow machine | read the log for an error before rerunning |
| CI judged by the newest row | filter by the pushed SHA |
| Badge read, log not | summary line + FAIL list + duration |
| Gate run in the main checkout | detached gate worktree |
| Pushing "to check CI" when only a verdict was asked | verdict first; push only when the user or a standing rule authorizes it |

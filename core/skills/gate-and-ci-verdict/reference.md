# gate-and-ci-verdict — reference

## Gate ladder

| Level | Runs | When |
|---|---|---|
| Item | new tests (both modes) + every test that references a changed file or class | before review and before merge |
| After each merge | union of the tests touched by every item merged since the last gate | parallel branches pass alone and still break together |
| Phase gate | full suite, both modes, in a **detached gate worktree** (`git worktree add --detach <dir> main`, rebuild caches there) | phase end, before a release, before a stable stop |
| CI | the pushed SHA, watched to completion | after every push that changes code, only with `ci=github-actions` (Settings in {{agents:instruction-file}}); `ci=off` → no CI level, report "CI: off by setting" |

Rerun any red alone 3 times before calling it a flake, then treat it with `flake-triage`. Never run gates in the main checkout when its caches go stale between merges (adapter), and never run two sweeps over the same tests at once if they share state on disk.

## Reading CI

Only with `ci=github-actions`; with `ci=off` the answer is "CI: off by setting" (unless the user reports a CI failure: then read it).

1. Find the run **for the pushed SHA**, not "the latest run": `gh run list` and `workflow_runs[0]` right after a push can still show the previous run. One watcher does it: `node "{{agents:skills-dir}}/gated-ship/scripts/ci-check.mjs" --repo <owner/name> --sha <sha> [--flaky "<regex>"] [--summary-re "<regex>"] --timeout <minutes>` (details and exit codes: gated-ship `reference.md`). It filters by commit, watches every run once, and prints per-job conclusion and seconds plus the last log lines matching `--summary-re`. Set `--timeout` above the longest job in the adapter (default 30 minutes; a 47-minute job needs 75).
2. Judge by the log's summary line (e.g. `N suite(s): N passed, 0 failed`), the FAIL list and the job duration, not the badge. A red job far shorter than usual stopped early; a green job far shorter than usual ran less than you think.
3. Never write "CI green" or "verified" into a report or doc without a run id you read. If `gh` is missing or its token expired, say "CI unchecked" (a doc once said "verified" while the package job had been red for 12 days, 2026-09-09..21).
4. Report elapsed and expected time while waiting.
5. Red with no code cause: artifact storage quota full (an 80 MB artifact per push fills a private repo's quota), expired caches, a renamed release asset, a tool version pin that moved locally but not in CI.

`scripts/ci_watch.sh <owner/repo> <sha> [poll=60] [appear_timeout=600] [overall_timeout=1800]` is the older poller (polls `gh api` from 20 s up to `poll` seconds, prints a line only when a status changes; per-job conclusions, durations and `CI_SUMMARY_RE` lines from each finished job's log). Its exit codes differ from ci-check.mjs: 0 = every run succeeded, 1 = a run failed, 2 = CI unchecked (no run, gh missing or not signed in, `GH_API_FAILED`), 3 = timed out. Prefer ci-check.mjs; use this one only where node is not available.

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

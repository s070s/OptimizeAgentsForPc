# gated-ship — reference

## gated-push.mjs
- `--repo` = local checkout path. `--chain` is split on `&&` outside quotes; `--step "<cmd>"` adds one command as is
  (use it for a command with `||`, `;` or a quoted `&&`).
- Commands run through the platform shell: cmd.exe on Windows, `/bin/sh` elsewhere. Bash-only syntax (`VAR=x cmd`,
  `MSYS_NO_PATHCONV=1 cmd`, `$(…)`) fails there as a FAIL step. Set environment variables in the shell that launches
  the script — PowerShell `$env:BASE_URL = "http://127.0.0.1:3200"`, Git Bash `export BASE_URL=…` — they pass through.
- Refusals, exit 2 (nothing run): no `--chain`/`--step` (a push with zero checks would push untested code); `--runs`
  not an integer ≥ 1; HEAD on a branch other than `--branch` (merge first; a detached temp merge worktree is allowed);
  a flag without a value; `--step-timeout` not a positive number.
- Stops, exit 1, with `reason` in the SUMMARY: tracked changes before the checks; a failed step; a step or e2e run over `--step-timeout` (minutes, default 30; its whole process tree is killed, reason `step timed out` or `(a run timed out)`); e2e passed < N;
  HEAD moved or tracked files changed during the checks; the push refused or timed out (3 min,
  `GIT_TERMINAL_PROMPT=0`: a credential prompt fails instead of hanging the background job).
- `--from-log <file>`: pushes without running checks only when the file's last `SUMMARY` is a passed `--dry-run` of the
  commit HEAD is on now and of the same `--branch`, with at least one step. Anything else → refused.
- Untracked files are not checked (`--untracked-files=no`). Before the gate, list them; delete only the files a
  helper or this job created (name each one in the report), and ask about the rest — never `git clean`.
- An e2e command that repeats itself runs with `--runs 1`; report it as the gate counts it plus the inner runs, e.g.
  `e2e <c>/<d> (each run = <k> runs of <command>)`, with `<k>` from the command line, so nobody reads a doubled count.
- The script runs the chain and then the e2e runs in one process, in `--repo`, with no hook between them. So the e2e
  server is started before the gate, from a detached worktree of the tested commit (`<Repo>-wt-e2e`, SKILL step 3),
  never from `--repo`: a build step there would rewrite the output folder under a running server. That worktree is
  not `--repo`, so the gate's HEAD and clean-tree checks are unaffected; the server's own files there are ignored.
  Stop it by PID and remove the worktree in step 7.

## ci-check.mjs
- `--repo` = GitHub `owner/name`. Needs a signed-in `gh`; never prints tokens.
- Finds the runs of `--sha` (waits up to 6 × 10 s for them to appear, then until the list stops growing so a second
  workflow is not missed), watches each once, prints `PASS|FAIL <workflow> run <id>` and a JSON summary. Exit 0 only
  when every run succeeded.
- Known flake (`--flaky <regex>`, repeatable; invalid regex → exit 2): reruns the failed jobs once, waits until the new
  attempt has started (otherwise the watch would return the old failure at once), watches again. A run already on
  attempt 2+ gets `note: … already a retry` and no rerun. A refused rerun is reported as `rerunError`.
- `gh` missing, an error or non-JSON answer, or no run for the commit → `{"note": "CI unchecked: <reason>"}`, exit 1.
- Tests: `GH_BIN=<node script that answers like gh>` and `CI_CHECK_WAIT_MS=10` exercise every path without GitHub.

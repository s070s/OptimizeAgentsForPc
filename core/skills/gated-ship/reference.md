# gated-ship — reference

## gated-push.mjs
- A failed or timed-out step prints its last 40 lines before its FAIL line (also into `--log`); a passing step prints only what it prints itself. A flag value may start with `--` (e.g. `--flaky "--foo"`) unless it is exactly another flag of this script.
- `--repo` = local checkout path. `--chain` is split on `&&` outside quotes; `--step "<cmd>"` adds one command as is
  (use it for a command with `||`, `;` or a quoted `&&`).
- Commands run through the platform shell: cmd.exe on Windows, `/bin/sh` elsewhere. Bash-only syntax (`VAR=x cmd`,
  `MSYS_NO_PATHCONV=1 cmd`, `$(…)`) fails there as a FAIL step. Set environment variables in the shell that launches
  the script — PowerShell `$env:BASE_URL = "http://127.0.0.1:3200"`, Git Bash `export BASE_URL=…` — they pass through.
- Refusals, exit 2 (nothing run): no `--chain`/`--step` (a push with zero checks would push untested code); `--runs`
  not an integer ≥ 1; HEAD on a branch other than `--branch` (merge first; a detached temp merge worktree is allowed);
  a flag without a value; `--step-timeout` not a positive number.
- Stops, exit 1, with `reason` in the SUMMARY: tracked changes before the checks; a failed step; a step or e2e run over `--step-timeout` (minutes, default 30; its whole process tree is killed, reason `step timed out`); an e2e run that failed or timed out (the gate stops there: `e2e run <n>/<N> failed`, the later runs do not start; `e2ePassed` counts the runs before it);
  HEAD moved or tracked files changed during the checks; the push refused or timed out (3 min,
  `GIT_TERMINAL_PROMPT=0`: a credential prompt fails instead of hanging the background job).
- `--from-log <file>`: pushes without running checks only when the file's last `SUMMARY` is a passed `--dry-run` of the
  commit HEAD is on now, of the same `--branch`, and of the same checks: repeat `--chain`/`--step`/`--e2e`/`--runs`/`--remote`
  exactly (the SUMMARY holds their `gateHash`), with at least one step. Anything else → refused.
- Untracked files are not checked (`--untracked-files=no`). Before the gate, list them; delete only the files a
  helper or this job created (name each one in the report), and ask about the rest — never `git clean`.
- An e2e command that repeats itself runs with `--runs 1`; report it as the gate counts it plus the inner runs, e.g.
  `e2e <c>/<d> (each run = <k> runs of <command>)`, with `<k>` from the command line, so nobody reads a doubled count.
- The script runs the chain and then the e2e runs in one process, in `--repo`, with no hook between them. So the e2e
  server is started before the gate, from a detached worktree of the tested commit (`<Repo>-wt-e2e`, SKILL step 3),
  never from `--repo`: a build step there would rewrite the output folder under a running server. That worktree is
  not `--repo`, so the gate's HEAD and clean-tree checks are unaffected; the server's own files there are ignored.
  Stop it by PID and remove the worktree in step 7.

## land.mjs
A reviewed worktree branch lands in one call with
`node "{{agents:config-dir-home}}/scripts/land.mjs" --repo <main checkout> --branch <name> --gate "<cmd>" [--post "<cmd>"] [--message <text>] [--push-helper gh:<user>] [--no-push] [--timeout <minutes>]`:
it merges main in (append-only conflicts via merge-keep-both.mjs, anything else aborts), runs the gate in the
worktree, merges exactly the commit the gate ran on `--no-ff` under a lock (exit 12 = main moved: rerun; a commit added to the branch during the gate stops it with "moved during the gate": land again), pushes without force, runs `--post`, removes
the worktree and deletes the branch locally and on origin (only when origin's tip is already merged). `--gate` and
`--post` run through bash (Git Bash on Windows), so `$HOME`, `~` and single quotes work there. `--timeout` (default 30 minutes) kills the gate's or post's whole process tree; `gateExit`/`postExit` is then 124. Run it from a folder
outside the worktree: a parent shell whose cwd is inside it keeps Windows from deleting it, and the script then
reports `failedStep: "cleanup"` with the exact command to run. After a failed push or post a rerun stops at "not
ahead": `state` lists the commands to finish by hand. It prints one JSON line (`ok`, `failedStep`, `state`,
`detail`, `mergeSha`, `gateExit`, `pushOk`, `postExit`, `cleanupOk`); report from it.{{agents:gated-ship-push}} It does not
replace this skill's gate for a project with a profile: pass that gate's chain as `--gate`. Write the gate as
`node {{agents:config-dir}}/scripts/heavy.mjs --gate --cache -- <suite>` (`--gate` goes ahead of waiting scoped runs and
waits up to 30 minutes for a slot, not 5): when main has not moved, the merge leaves the reviewed tree
as it was and the gate reprints the pass the implementer or reviewer already got on it instead of running again.
That wait counts against land's `--timeout` (default 30 minutes): pass `--timeout` above 30 plus the suite's minutes.

## ci-check.mjs
- `--repo` = GitHub `owner/name`. Needs a signed-in `gh`; never prints tokens.
- Finds the runs of `--sha` (waits up to 6 × 10 s for them to appear, then until the list stops growing so a second
  workflow is not missed), watches each once, prints `PASS|FAIL <workflow> run <id>` and a JSON summary. Exit 0 only
  when every run succeeded.
- Known flake (`--flaky <regex>`, repeatable; invalid regex → exit 2): reruns the failed jobs once, waits until the new
  attempt has started (otherwise the watch would return the old failure at once), watches again. A run already on
  attempt 2+ gets `note: … already a retry` and no rerun. A refused rerun is reported as `rerunError`.
- `gh` missing, an error or non-JSON answer, or no run for the commit → `{"note": "CI unchecked: <reason>"}`, exit 1.
- Prints each job's name, conclusion and seconds (also in the JSON `jobs`); `--summary-re <regex>` adds the last 5 log lines of each run that match it (`summary`). A failed run's `logTail` holds the LAST 25 error lines, timestamps stripped, each cut at 300 characters (no error line: the last lines of the log). `gh run watch` that returns while the run is still going is repeated until the run is completed or the deadline passes.
- `--no-rerun` reports a known flake without rerunning it. A value may start with `--` unless it is exactly another flag of this script.
- `--timeout <minutes>` (default 30, decimals allowed) must exceed the longest job: a project whose CI job takes 47 minutes needs `--timeout 75`.
- Tests: `GH_BIN=<node script that answers like gh>` and `CI_CHECK_WAIT_MS=10` exercise every path without GitHub.

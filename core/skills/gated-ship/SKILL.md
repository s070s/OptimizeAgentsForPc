---
name: gated-ship
description: Use when finished work should land on a remote branch (merge and push, ship it) or CI failed after a push with a known flaky error. Not for live site deploys (visual-safe-deploy).
---

# Gated ship

Push only what was actually tested. A human-run sequence of "checks passed, now push" fails in two quiet ways: a
check's failure gets missed in long output, or the branch moves (a merge, a helper commit) between the checks and
the push. The script closes both gaps: it records the SHA first, stops at the first non-zero exit, re-checks HEAD and
the working tree at the end, and pushes `<testedSha>:<branch>` — never "whatever the branch is now".

Relation to gate-and-ci-verdict: this skill runs "check, push, look at CI"; that one decides what counts as passing —
apply its verdict rule to every output here. Relation to visual-safe-deploy: a push that deploys a live site belongs
to it; this skill only does that push as its step 7, after its comparison and the Owner's go. A failure that is not
on the profile's known-flake list and passes on rerun is a bug for flake-triage, not a retry.

Script paths are in this skill's folder: `node "{{agents:skills-dir}}/gated-ship/scripts/<script>"` (the quoted
`$HOME` form works in PowerShell and Git Bash; `~` does not reach node from PowerShell). Quote paths with spaces.

## 0. Read the project profile first
Read {{agents:project-profile}} (walk up from the working directory). You need: the repos and which push is a
production deploy, the full check chain, the e2e command + run count + its environment, the GitHub `owner/repo`,
known flaky CI patterns, and the git policy (standing go to push?). If missing, ask the user once for: the check
command(s); the e2e command (or none) and how many runs; the remote/branch; whether a push there deploys anything;
whether you may push after green checks; known flaky CI errors (or none). Write the profile and continue.

## Steps
1. **Target and permission.** Name the repo and branch from the request. Ambiguous (several repos fit) → ask; never
   default to a production-deploy repo. If the profile marks this repo/branch as a production deploy (a live client
   site), stop and use visual-safe-deploy — a push there changes what the client's visitors see, and unit checks do
   not show that. Otherwise go ahead only with the profile's standing go for this repo and branch or the user's go
   for this job ("merge and push" is that go; it never skips the gate); else ask once ("All checks pass on <sha>.
   Push to <branch>?").
   **Push review** (the `workflow:` line's `review_push`, default `agent`; `review=off` or `review_push=off`: none):
   before `land.mjs` or any push, run `node {{agents:config-dir-home}}/scripts/workflow.mjs review-kind --range <upstream>..HEAD --config-dir "{{agents:config-dir-home}}"`
   (no upstream: `--range <remote default branch>..HEAD`, e.g. `origin/HEAD..HEAD`; `--range HEAD` only for a repo the remote does not have yet); it lists the commits that had only a self-review. One `reviewer` pass over that range
   (never a lighter review), every finding fixed and committed, then the gate; nothing listed: no review. With
   `push=never` it runs once at the end of the work. A worktree branch counts its commits the same way.
2. **Clean state and merge.** Commit everything that belongs in the push; the gate refuses tracked changes. Untracked
   files (`git status --porcelain`): delete only those a helper or this job created, listed by name (from the
   helper's report or your own commands); list every other one and ask — it may be the user's unsaved work, which
   exists nowhere else. Land branches with
   `git merge --no-ff` (busy main checkout: a detached temp worktree, parallel-helpers step 4.2). Don't run a build in
   a checkout whose dev server is running. A reviewed worktree branch lands in one call with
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
3. **Prepare the e2e environment** the profile describes (server on a free port, temp data folders, temp secrets file
   that does not exist). The e2e server never runs in `--repo`: the chain's build (e.g. `npm run build`) would break a
   server running in the same checkout or give false e2e failures. Start it from a second, detached checkout of the
   tested commit: `git -C <repo> worktree add --detach "<workspace>\<Repo>-wt-e2e" HEAD`, dependencies per the profile
   (e.g. a real node_modules copy with robocopy, not a junction), then start the profile's server command with that worktree
   as its working directory {{agents:owner-started-server}}), never a background
   shell (a Playwright `webServer` stays allowed); note the server's PID. The gate still runs (chain + e2e) in `--repo`, with `BASE_URL` pointing at
   that server. A `--dry-run` that includes `--e2e` needs the server too; one without `--e2e` does not.
4. **Run the gate** (long — run it {{agents:gated-ship-1}}), as one line (a trailing `\` continues a line only in bash):
   ```
   node "{{agents:skills-dir}}/gated-ship/scripts/gated-push.mjs" --repo <local path> --chain "<profile check chain>" --e2e "<profile e2e command>" --runs <N> --remote origin --branch <branch> --log <scratch>/gate.log
   ```
   - Environment variables (BASE_URL, E2E_SITES_DIR, TEMP/TMP, the temp secrets path): set them in the shell that
     launches the script; commands run in cmd.exe on Windows, so no `VAR=x cmd` inside `--chain` (`reference.md`).
   - An e2e command that repeats itself (e.g. its own `--runs 2`) gets `--runs 1`, or it runs N×N times.
   - `--dry-run` runs every check without pushing (no go yet, or the user wants to look first). It merges nothing
     and skips step 6, because CI runs only after a push; the report says both ("no merge, no push, CI not watched:
     nothing was pushed"). After the go, with HEAD still on the dry run's `testedSha`, push with
     `--from-log <that log>` instead of rerunning the checks.{{agents:gated-ship-push}}
   - The last line is `SUMMARY {…}` (`stepsPassed/stepsTotal`, `e2ePassed/e2eTotal`, `pushed`, `reason`); report
     counts from it after the run, never from the profile and never written before the run. Refusals, other options
     and how to report an e2e command with its own runs: `reference.md`.
5. **On failure:** read the failing command's output (the log), fix the cause, commit, rerun the whole gate. Don't
   push by hand around the gate. A go means "push when the gate passes": "push it anyway" on a failed result is not a
   go for that result; after the fix only a fully passed rerun pushes. A step that rewrites tracked files (generated code) makes the gate stop with
   "tracked files changed" — commit the regenerated files and rerun. A local `--no-ff` merge stays unpushed meanwhile:
   fix forward (commit the fix on top, rerun). To abandon the merge instead, ask first, then
   `git reset --keep origin/<branch>` — the feature branch keeps its commits.
6. **Watch CI once** after a real push, only with `ci=github-actions` (order: the project's `workflow.json`, then the `Settings:` line of its
   {{agents:instruction-file}}, then the user file; the `workflow:` line printed at session start shows the two files' values); with `ci=off` skip this step and report "CI: off by setting", never "CI unchecked":
   ```
   node "{{agents:skills-dir}}/gated-ship/scripts/ci-check.mjs" --repo <owner/name> --sha <testedSha> --flaky "<pattern>" [--flaky "<pattern>"] [--timeout <minutes>]
   ```
   (`--repo` here is the GitHub `owner/name`, not the local path.) It watches every workflow of the commit once and
   reruns a known-flake failure once (never a run already on attempt 2+). Run it {{agents:gated-ship-2}} polling loop,
   cron or wake-up around it. Judge the result by gate-and-ci-verdict's rule (summary line, duration vs usual).
   `--timeout` is the overall deadline in minutes (default 30); on timeout it prints `CI unchecked: timed out` and
   exits 3, which is not a pass.
   `CI unchecked: <reason>` (gh missing, bad answer, no run) is reported as unchecked, never as green.
   **CI failed outside a gate run** ("CI failed after my push with <error>"): open the failed log
   (`gh run view <id> --log-failed`) and confirm the profile's flaky pattern is really in it, check the run's attempt
   number, then run ci-check.mjs as above — it retries at most once.
7. **Stop the e2e server** by its PID (never kill by name), then remove its worktree
   (`cd <repo>; git worktree remove --force <workspace>/<Repo>-wt-e2e`, then `git worktree prune`){{agents:gated-ship-worktree}}, and
   delete the temp folders the run created (only those; others: list and ask).
8. **Report:** "<branch> <sha> pushed — checks <a>/<b>, e2e <c>/<d>, CI <e>/<f> (<retried once: flake>)" or the first
   failure with its reason and what you did. Use the owner-report format when the reader is non-technical.

## Done checklist
- [ ] Repo/branch confirmed; not a production deploy (else visual-safe-deploy); go to push confirmed
- [ ] Gate summary: all steps passed, e2e N/N, `pushed: true`
- [ ] CI checked once; a known flake retried at most once; final result stated (dry run: "CI not watched, nothing pushed"; `ci=off`: "CI: off by setting")
- [ ] Only untracked files this job or its helpers created deleted, each named; the rest listed and asked about
- [ ] e2e server ran from the detached `<Repo>-wt-e2e` worktree, never in `--repo` where the chain builds
- [ ] e2e server stopped by PID, its worktree removed and pruned, temp folders removed
- [ ] Counts reported from the SUMMARY line

## Hard rules
- Never push a production-deploy repo from this skill except as visual-safe-deploy's final push after its OK.
- Never push when any step or e2e run failed, when HEAD moved, or when the tree changed during the checks.
- Never force-push or rebase a shared branch; merges land `--no-ff` before the gate runs.
- Follow the profile's Forbidden section. Never read secrets or tokens (no `gh auth token`); e2e uses temp,
  non-existent secrets files. Never contact a real client from a test.
- Retry a CI failure only when it matches a profile flaky pattern, and only once; anything else is a real failure.
- Keep the repo's line endings.

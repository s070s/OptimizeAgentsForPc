---
name: worktree-item-pipeline
description: Use when several independent items (bugs, plan items, fix batches) should be built in parallel, each in its own git worktree, reviewed adversarially and merged as approved. Not for one change on one branch (git-gh) or parallel-helpers.
---

# Worktree item pipeline

Per item: **implement** in an isolated worktree -> **adversarial review** (fresh reviewer, at most 3 rounds) -> **integrate** (rebase, rebuild caches, run the right tests, locked merge, cleanup). Items stream independently: one item can merge while another is still in review. Main moves under every integrator, so the merge is optimistic: rebase and test outside a lock, move the pointer inside it, retry when main moved.

**Adapter:** `adapters/<project>.md` (main checkout, spec locator, hot-spot files, merge style, cache rebuild, test discovery). Test commands and the verdict rule come from `gate-and-ci-verdict/adapters/<project>.md`. Without adapters, discover them and write both before the first batch. A `.claude/project-profile.md` found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

Relation to `parallel-helpers`: that skill splits one job into helpers and the lead merges them in a fixed order at the end. Use this one when items arrive in batches over a long program, each needs its own adversarial review, and several integrators merge concurrently as soon as each item is approved.

## Batch sizing

- At most 3 items per workflow, at most 4 in flight overall, sized to CPU: agents per workflow <= cores - 2. On a 6-core machine ~16 concurrent test processes saturated the CPU and flakes rose (2026-10-07).
- Items in flight touch **disjoint files**. Items sharing a hot-spot file (adapter list) are serialized: the later one starts after the earlier one merges ("Conflicts/waits" line in its spec).
- Commit shared prerequisites to main **before** fan-out: a worktree sees only committed state (5 agents stalled on an uncommitted helper, 2026-08-16).
- Multi-agent workflows need the user's opt-in; take a usage reading first (`usage-pacing-and-stable-stop`).

## Item brief (every agent prompt carries it)

Spec location (one block, not the whole plan) and "verify every claim against current code; report `stale`/`wrong` with evidence rather than build what is not broken"; batch-mates and the hot spots they share; items merged recently that touched the same area; **"start every shell command with `cd <worktree> &&`"** (a `cd` that applied only to a background job ran suites in the main checkout for an hour); **"run commands in the foreground and do not end your turn until `git status` is clean"** (subagents get no background notifications: two agents ended with 38 files uncommitted); "search gitignored folders with `rg -uu` (the Grep tool and plain `rg` skip them; recursive `grep` is blocked)"; never edit the plan or ledger; never merge or push; commits carry no AI attribution (no `Co-Authored-By` or "Generated with" lines: the CLAUDE.md Git rule).

## Stages

**Implement** (isolated worktree): report branch and path; `git merge --ff-only main` first (worktrees can be created from a stale commit) and verify `HEAD == main`; rebuild caches; write the regression test first and record the red run (real producer into real consumer: see `wired-one-end-hunter`); fix at the root; green in every mode; run every test that references a changed file or class; atomic commits with explicit `git add` paths. Return a structured report: branch, path, status `done|stale|wrong|blocked`, commits, red runs, green runs, tests to rerun, deviations, open concerns, and the **evidence table** (one row per requirement and acceptance criterion: claim | evidence | measured or predicted) with a "Not verified" list. A claim with no evidence is verified before the report or listed there: an untested central claim failed a whole review round (2026-11-10).

Every agent call sets model and effort (the template's `MODELS`): implement and fix Sonnet + medium, review and integrate never below Opus + high.

**Review** (fresh agent, no edits, no commits; the coordinator pastes the implementer's evidence table into the review brief, since a reviewer cannot see the implementer's reply): check the evidence table first (a row per requirement, each citation really shows its claim), then read `git diff main...HEAD` and the spec; hunt for masked symptoms and missed sibling sites, unmet requirements, one-ended wiring, caller regressions, lifecycle/order bugs, tests that would pass without the fix, missing red evidence, new warnings, duplication, staged machine-local files, missing docs. **Re-run the key tests itself** through `heavy.mjs --cache` (a pass the implementer got on the same commit is reprinted, not rerun). Round 1 reads everything and reports every finding at once. Approve unless a blocker or major remains; minors alone are an approval whose minors the integrator fixes first, together with any late problem the approval lists, every severity. Not approved -> a fix round in the same worktree (new commits, no history rewrite, final run through `heavy.mjs --cache`) covering every finding of every severity, then re-review of the earlier findings and the fix diff only (a late problem in untouched code blocks only as a blocker; narrow fixes: the CLAUDE.md Agents rule on fresh vs resumed agents); after round 3 the item stops as `not_approved`. A non-approval after 3 rounds is usually a design fork: decide it (D-row) and relaunch with one more fix round.

**Integrate** (one agent per approved item; full protocol in `references/integrator-protocol.md`):
1. Clean `git status`; `git rebase main`; resolve conflicts keeping **both** intents. Same behaviour implemented twice -> keep one. Doc conflicts: keep both, renumber, fix counts once at the end. Generated files (translations, lockfiles, caches): regenerate, never hand-merge. A genuine design collision -> `git rebase --abort`, status `needs_owner`.
2. Rebuild caches **before** any test (a rebase brings new classes; stale caches made debug-mode tests hang to their timeout).
3. Tests: NEW (added by the branch) in every mode + TOUCHED (any test mentioning a changed file or class) + the implementer's list.
4. A red test: rerun alone once -> green = load flake (record); red -> run it on main in a detached worktree -> red there too = pre-existing (record, do not fix); else a regression: fix at the root, new commit. Never weaken an assertion.
5. Merge only via `scripts/merge_item.sh` (exit 0 merged; 12 main moved -> rebase, rebuild, rerun NEW + tests touched by the new main commits, retry; 11 branch or base missing -> no retry, report it; 10 not a fast-forward; 13 machine-local hunk failed to re-apply).
6. After a verified merge (`git log main` shows the tip): `git worktree remove <wt>` (no `--force`: if it refuses, something uncommitted is left: report it), prune, `git branch -d`, as separate commands. **Never chain branch deletion after a merge that can fail**: a branch was lost that way (recovered with `git fsck --lost-found`; unreachable commits survive until gc, ~2 weeks).

## Coordinator duties

- After each merge, run the **union of tests touched by every item merged since the last gate**: branches that pass alone break together (one item removed a function another item still called, 2026-10-07; five such fix commits in the F&C program).
- Re-verify self-reports: `git log --oneline main`, rerun the item's new test on merged main. Agent reports are data, not truth.
- Record each result in the ledger (SHAs, rounds, flakes, decisions, follow-ups). Relaunch not-approved items with `resume` (one more fix round) or integrate-only with `pre`; an integrator that says it was "forced before the test run finished" was interrupted: relaunch with `pre`.
- Run gates in a detached worktree, never in the main checkout (`gate-and-ci-verdict`).

## Tools

| File | Use |
|---|---|
| `scripts/merge_item.sh` | locked, optimistic merge of one rebased branch into the main checkout (env `MAIN`, `LOCAL_FILES`, `MERGE_STYLE=ff|no-ff`; `LOCAL_FILES` is newline-separated, one path per line, names with spaces are fine, and a space-separated list is read as one path) |
| `scripts/par_run.sh` | run N test commands in parallel in a worktree with per-test locks; refuses the main checkout; `{}` is replaced by the key as one quoted argument (write `{}` without quotes), and log and lock names carry a checksum of the key |
| `scripts/item-pipeline.js` | Workflow script template: copy to `<repo>/.claude/workflows/<project>-pipeline.js` (the Workflow tool refuses a `scriptPath` outside the working directory), fill the ADAPTER block, launch with `Workflow({scriptPath, args:[{id,title,notes,agent?,pre?,resume?}]})` |
| `references/integrator-protocol.md` | the integrator's full steps and report schema |
| `references/recovery.md` | broken/stale/locked worktrees, lost branches, uncommitted agent work, orphan processes, journals |

## Common mistakes

| Mistake | Fix |
|---|---|
| Tests run before rebase | rebase, rebuild caches, then test |
| "Each branch was green" | union of touched tests after each merge |
| Merge inside a long-held lock | lock only the pointer move; tests outside |
| Trusting "done" | re-run the new test on merged main |
| Reviewer that only reads the diff | the reviewer re-runs the tests itself; say so whenever you describe or launch the pipeline |
| Asking "go?" after the user said to run it | an explicit request to run the batch is the opt-in; take the usage reading and launch |
| Hand-merged generated file | regenerate |
| `git branch -d` chained after merge | separate step after verifying the merge |

---
name: usage-pacing-and-stable-stop
description: Use before launching any batch of agents, workflows or long test sweeps; when the user sets a budget or deadline ("spend freely until the reset", "stop at 05:00", "before 70% of the 5-hour limit", "do not spend my weekly usage"); when a usage limit is near or was hit; and whenever the user says "stop for now", "stop at a clean boundary", "wrap up" or asks to finish the session. Not for estimating feature effort, single short tasks with no budget concern, or the notes/memory/pending-cleanup part of closing a session (session-closeout).
---

# Usage pacing and stable stop

Plan usage is a budget with a hard edge, and the user's remaining capacity may belong to other work. Two rules carry everything: **read usage before every batch**, and **plan backwards from the stop** so every started unit lands green before it. A smaller finished change beats a larger one cut off by a limit.

**Adapter:** `adapters/<project>.md` (owner's gates, stop rules, wrap-up wording, item and CI durations, machine size). Without one, use the defaults below and ask the user once for any stop time. A `.claude/project-profile.md` found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## Before every batch

1. Read usage fresh: `mcp__ccd_session_mgmt__get_usage` (load it with ToolSearch `select:mcp__ccd_session_mgmt__get_usage`). Log `| time | 5h % | weekly % | note |` in the program ledger (see `program-ledger`). Usage is per account: a new account starts a new row. If no usage tool exists, say so once and pace by time plus the user's stated limits; never pretend to know the numbers (a "before 90% of 5-hour usage" rule ran blind for weeks in 2026-08).
2. Start the batch only if all gates pass (defaults; the adapter or a dated owner instruction overrides):
   - 5-hour window at most 40% used;
   - weekly window rose fewer than 13 points since the first reading of the local day;
   - weekly window below 90%.
3. Check the clock against the stop time (below) and the machine: in-flight items sized to CPU (adapter), other heavy sessions running? (`list_sessions`). Contention produces flakes, and flakes cost more usage than they save.
4. After the first two batches compute points per item and update the estimate.

A stop time ("work until the reset at 05:00") is a deadline, not permission to spend faster: keep the default gates unless the user also says to spend freely. Owner pacing words are literal and time-boxed: "spend freely until the reset" means unused capacity before the reset is lost, so relax the 5-hour gate (start nothing new at >= 85%) but keep the weekly cap. Record every override in the ledger with the quote and its end time.

## Hard stop: work backwards

`last start for an item of size X = stop - (longest observed duration of X) - wrap-up block`

The wrap-up block covers: everything merged, push, CI to the end, fix red, cleanup, ledger, report. Run `python scripts/stop_math.py --stop 05:00 --item M=3h12 --item S=2h15 --ci 48m` for the times. Evidence-based defaults (2026-10-07, 4 items in flight): M items took up to 3.2 h, S about 2.25 h, CI 48 min, so a 05:00 stop gave **no new M after ~00:45, no new S after ~01:45, everything merged by ~04:00**.

- Never start a large or critical item close to the boundary just because a slot is free: finishing already-designed held work is the better use (2026-09-27: four big items deliberately not started 1.5 h before a stop).
- **Never schedule a self-resume** (no CronCreate, ScheduleWakeup or `/loop`) for a long program unless the user asks for one in this session; the window after a reset may be reserved for the user's own work (owner rule 2026-10-07 18:40). Print `PAUSED: <reason>. Resume with: resume` and stop.

## On a breach or a stop request

1. Launch nothing new, and do not offer to squeeze in "just one small item". Check what is actually running (background tasks, workflows, `git worktree list`) before saying "nothing is running".
2. Items with 0 commits that just started: stop them, remove their worktrees and branches.
3. Nearly-done items: let them finish, review and merge.
4. Approved but unmerged when time runs out: park on `wip/<id>` with the tip SHA and finishing instructions in the ledger's RESUME line.
5. Then the wrap-up. On a gate breach with nothing left to land, print `PAUSED: <reason>. Resume with: resume` and stop.

A workflow killed by a usage limit resumes from cache (`Workflow({scriptPath, resumeFromRunId})`); agents that errored are **unverified**, not "rejected" or "refuted" (2026-09-03: 23 of 28 agents errored).

## Wrap-up (stable stop)

Use the user's own wording if the adapter records it, and execute every clause. Default sequence:

1. Every unit finished or rolled back. A unit lands only through its normal gate: rebase, tests green, then merge; never "merge now, test after" to beat the clock. Main builds and the touched tests are green locally.
2. Commit (atomic, project conventions). Commit is not push.
3. Push only if pushing is authorized (adapter standing rule or the user's words this session); otherwise report how many commits are ready and stop there. Before pushing: `git fetch` then `git rev-list --left-right --count origin/main...HEAD` and say how many commits will publish (a push once carried 11 commits, not the 3 expected).
4. Watch CI on the pushed SHA to the end and judge it (see `gate-and-ci-verdict`); report elapsed and expected time while waiting. A docs-only push needs no polling: check once later.
5. Red: fix at the root, push again, watch again.
6. Cleanup: worktrees (`git worktree remove` + `prune`), merged branches, stashes, temp logs, scratch files, background processes you started (by PID), finished driver documents. **List every deleted path** in the report.
7. Final ledger entry ("STOPPED AT A CLEAN BOUNDARY", CI run id and verdict, flakes to sweep, RESUME line).
8. Report: merged, pushed, CI verdict, what is parked, next step.

Clean-stop acceptance: CI green on the pushed SHA; `main == origin/main`; no worktrees, extra branches, stashes or test processes; working tree holds only known machine-local edits.

Relation to `session-closeout`: this skill owns the budget gates, the hard-stop schedule and the merge/push/CI part of the wrap-up; run session-closeout (when installed) for project notes, memory and recording cleanups that could not be done.

## While running

- Keep the coordinator's context lean: delegate reading, ask agents for compact returns, print short status lines.
- Every status or waiting message names each background task and what it is FOR; "waiting on agents" alone reads as a stall.
- Mechanical items may run on a cheaper model; audits, reviews and designs stay on the strongest one (adapter).

## Common mistakes

| Mistake | Fix |
|---|---|
| Launching a batch without a fresh reading | Gate step 1, every batch |
| Computing deadlines from a guessed clock | `date`; ledger times drifted 3.5-4 h once |
| Self-scheduled resume after the stop | Forbidden unless asked this session |
| "CI is green" without watching it | gate-and-ci-verdict |
| Cleanup that deletes silently | List every deleted path |

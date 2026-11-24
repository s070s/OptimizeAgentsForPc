---
name: program-ledger
description: Use when work spans sessions, compactions or days (multi-batch program, fix campaign), on resume, progress?, hand off, or at session start when a ledger may exist. Not for one sitting's plan.
---

# Program ledger

Run long programs from two files outside the repo: a **plan** (the spec, stable) and a **ledger** (the only live state, newest entry first, every entry ending in a `RESUME:` line). Every fact in either file is a snapshot that goes stale: verify against git before acting on it.

**Adapter:** read `adapters/<project>.md` in this skill's folder (`<project>` = the main checkout's folder name, lowercased; the first line of `git worktree list`). If none exists, discover the fields in "Adapter fields" below at run time and offer to write one. A {{agents:project-profile}} found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## Files

| File | Holds | Never holds |
|---|---|---|
| `<plans_dir>/<project>-<program>.md` (plan) | phases/packages, item blocks (`#### <ID> <title>`), decision rows D-nn, supersession table, reconciliation map, traceability checklists | live status |
| `<plans_dir>/<project>-<program>.ledger.md` | entries (newest first), usage log, batch table, estimate | specs |

Why outside the repo: no commit churn, survives worktree resets, readable by parallel sessions. Why two files: plans grow huge (a 288 KB plan is normal); the ledger stays small and the newest entry is the first thing read. Agents working on items **never edit either file** - the coordinator owns them. Templates: `assets/ledger-template.md`, `assets/plan-skeleton.md`.

## Ledger entries

Shape (copy it):

```
- 2026-10-07 22:55 local. <ID> MERGED <sha> (<n> commits, <r> review rounds, new test <name>); <ID2> stale (evidence: <sha/file:line>).
  Flakes: <suite + mode + "green alone 3x">. Decisions: D47, D48. Follow-ups routed: <finding> -> <later ID>.
  In flight: <workflow ids>, worktrees <paths>, branches <names>. Usage 5h 31% / weekly 54%. Pushed a1b2..c3d4, CI <run id> green.
  OWNER (22:40, verbatim): "<quote>" -> interpreted as: <rule>.
  RESUME: <next items in order> -> <next gate> -> <push/CI>. Constraints: <standing rules that bind the next step>.
```

Rules:
- Take the timestamp from the machine (the time line of the session-start note or the prompt, else the shell's clock: `Get-Date -Format 'yyyy-MM-dd HH:mm zzz'` in PowerShell, `date '+%Y-%m-%d %H:%M %Z'` in Git Bash), never from your sense of time: guessed ledger times drifted 3.5-4 h from the real clock (2026-10-07), which breaks every deadline computed from them.
- Write an entry after every state change (item started, in review, merged, stale/wrong/blocked), every gate, every usage reading and every owner instruction. Statuses: `todo, in-progress, in-review, done (SHAs), merged->OWNER_ID, dropped (D-row), stale, wrong (evidence), blocked (owner)`.
- Owner instructions go in **verbatim with time and your interpretation**. Rules change mid-program (a hard stop replaced the plan's self-resume rule on 2026-10-07 18:40); the quote is what the next session obeys.
- The `RESUME:` line must be executable by a stranger: item IDs, order, gate, and what is parked where (branch + tip SHA + "complete-looking / in progress, 5 commits + 1 WIP").
- Re-derive counts (open tasks, suites, findings) with a command every time; never copy a number from an older entry. Board totals drifted 140 -> 43 once because nobody recounted (2026-09-08).

## In-flight table

The top of the ledger (and of a session's `wip.md`) is one table of what is running now, **edited in place**, never appended to: after a compaction the session resumes from it without searching task outputs for a lost agent id (2026-11-10).

```
| Task | Worktree | Branch | Agent (role, id) | State | Next step |
|---|---|---|---|---|---|
| BP-P18-65 | ../HG-p18-65 | bp-p18-65-collide | implementer abd2c9... | building | review, gate, land |
```

- Add the row in the same message as the agent launch; update it with the result; delete it when the task lands and add one `Done` line (`ID sha, rounds`).
- `wip.md` keeps only this table, `Done`, `Next`, `Decisions`, `Blockers` and one `Updated: <time>, usage <n>%` line; history belongs in git and the handoff files, not in a growing timestamp log that every resume re-reads.
- Size: about 300 characters per row or line, the whole file under 8 KB (the post-edit hook notes a bigger one: a 244-line wip with 3-5 KB lines cost every resume, 2026-11-17); `Done` keeps the last 10 lines, older ones are in git and the handoff files.

## Decisions (D-nn)

Plan table `| # | Decision | Effect |` (Effect = item/package IDs touched). Numbering continues across programs.
- **Delegated forks** (the user said "move on with your recommendations", or the program prompt delegates): pick the recommended option, record the D-row in the plan AND in any design doc it changes, report it in the next status line. Do not stop to ask.
- **Ask** ({{agents:program-ledger-1}}, recommended option first, one round of at most 4 questions) only for: irreversible actions outside the program, things only a human can do (logins, hardware, legal/branding), confirmations the harness requires.
- A rule that replaces an older one goes in the supersession table `| Older rule | Superseded by | Where |` so two documents never both claim authority.

## Program start: reconciliation map

Before the first batch, map **every** open unit of work - board/plan tasks, follow-ups, the previous program's remainder, audit seeds, prose-only "known gap/TODO/deferred" notes - to exactly one of: a package/phase, merged into another ID, dropped (D-row), owner-only (with reason). "Nothing missing" is the acceptance test. Prose-only work has no ID, so every count skips it: grep prose for `known gap|still open|not done|deferred|TODO` (25 hidden tasks surfaced this way on 2026-09-25).

Setting up a program, finish with this check: plan file has every item block complete (`#### <ID>`, files, **red test**, acceptance, **conflicts/waits**), decisions table, supersessions, reconciliation map; ledger has the header (statuses), a first entry ending in RESUME, the usage log; and the **resume protocol below is written into the ledger header**, so a session that has never seen this skill can still resume correctly. Your setup message to the user states the operating rules in plain words: ledger entries newest first, each ending in a RESUME line; resume = read the RESUME line, verify with git, take a usage reading, then continue; hand-off = a self-contained block printed in chat.

Per package keep a **traceability checklist**: every requirement line of its spec -> item(s) + test(s); the package is done only when every line is ticked with evidence (SHA, test name, result).

## Resume protocol

1. Read the ledger's newest entry and its `RESUME:` line (if several ledgers exist, the one marked live wins; superseded ones carry "SUPERSEDED by ..." as their newest entry).
2. Verify the snapshot: `git log --oneline -10`, `git status --short`, `git worktree list`, `git branch`; are recorded workflows/background tasks still running?
3. Reconcile: in-flight in the ledger but no worktree -> check `git log main` for the merge; merged -> record; missing -> relaunch. Held branches -> finish/review/merge before new work.
4. Take a usage reading before launching anything (see `usage-pacing-and-stable-stop`).
5. "resume" means continue without asking. Write an entry recording what you found.
6. No ledger at all: look in `plans_dir` and the repo's plan/todo files and `git log` for the last program; if exactly one candidate exists, resume it and say so; ask only if two are plausible (a bare "Resume" with no ledger cost a round-trip on 2026-10-07).

When two owner instructions conflict, the most recent one wins; record both quotes and the resolution in the ledger.

## Owner phrasings (defaults; adapter may extend)

| User says | Do |
|---|---|
| resume / resume development | continue from the newest RESUME line, no questions |
| resume until all is finished | batch after batch; stop only for a genuine owner decision or a hard limit |
| progress? | short status (merged, in flight with what each task is FOR, next), start nothing |
| stop for now | finish in-flight items, wrap up, launch nothing new |
| stop at a clean boundary [without truncated work] | every started item finishes and merges; nothing half-done |
| do 1-4 / do B-37 | exactly those; an offer not named is declined |
| acceptance criteria: ... | report against every line; list what cannot be done and why |
| only print in chat | strictly read-only |

When the reader is a non-technical owner or client, format the status with `owner-report` (if installed). Status lines and "waiting" turns must say what each background task is for and what happens when it ends; "waiting on agents" alone was read as a stall three times (2026-08-21, 09-27, 10-04).

## Hand-off and close-out

- Hand-off to another session/account/PC: print a **self-contained block in chat** (standing rules verbatim, exact state with SHAs, next step, caveats) and write it to the ledger. Usage numbers are per account: the new account starts a new usage-log row.
- Do not rename files or memory entries that a program prompt cites by name; add a pointer instead.
- Close-out: move durable lessons into repo docs/memory, write a final entry (`CLOSED` or `SUPERSEDED by <file>`), then delete driver documents whose work is complete (if the project's rules say so) and list the deleted paths.

## Adapter fields

`plans_dir`, `program file names`, `item ID scheme`, `spec block locator` (e.g. `grep -n "^#### <ID> "`), `board files + open-task count command`, `program prompt path`, `timezone`, `memory names cited by prompts`, extra owner phrasings.

## Common mistakes

| Mistake | Fix |
|---|---|
| Trusting the ledger's SHA/count without git | Step 2 of resume, always |
| Status kept only in chat or memory | Ledger entry per state change |
| Asking the user a delegated design fork | D-row, recommended option, report |
| Two "live" documents | Supersession entry in the old one |
| Counting tasks from headers | Re-derive with grep, include prose-only work |

---
name: parallel-helpers
description: Use when one big job (fix all 31 audit findings, a plan naming several helpers) should be split among Agent helpers working at once in one repo. Load before opening the findings list. Not for worktree-item-pipeline.
---

# Parallel helpers

Run a big job as several Agent helpers working at once, each isolated in its own git worktree, with the lead
(you) planning, merging and checking. Isolation is the point: helpers that share a checkout break each other's
builds and git state.

Relation to worktree-item-pipeline: use that one when items arrive in batches over a long program, each needs its own
adversarial review and merges as soon as approved; use this one for one job split once and merged by the lead in a
set order. Also related: audit-swarm-to-fix-batches (audit → batches), usage-pacing-and-stable-stop (budget before
launching), gated-ship (every push).

Script paths are in this skill's folder: `node "$HOME/.config/opencode/skills/parallel-helpers/scripts/worktree.mjs" …` —
the quoted `$HOME` form works in PowerShell and Git Bash; `~` does not reach node from PowerShell.

## 0. Read the project profile first
Read `.opencode/project-profile.md` (else `.claude/project-profile.md`) at the project root (walk up from the working directory). You need: repos,
worktree recipe, node_modules recipe, quick and full check chains, e2e command, commit message style, branch prefixes,
max helpers, forbidden paths, temp-folder pattern, standing git go.
If it is missing, ask the user once for: repo path + main branch; the check command(s); the e2e command (or none);
whether you may merge and push after checks; any paths that must never be read. Write the profile (sections as in
`reference.md` → "Profile sections") and continue.

**Which repo.** Take it from the request or the plan. If it could be more than one repo, ask — never default to a repo
whose push is a production deploy (profile "Live client sites"): a wrong guess changes what a client's visitors see.
A part that must change such a repo is not merged or pushed here; finish the rest and hand it to visual-safe-deploy.

## 1. Plan the split
1. **Check what already exists:** `node "$HOME/.config/opencode/skills/parallel-helpers/scripts/worktree.mjs" list --repo <repo>`
   shows each worktree's branch, commits ahead of main, changed files and node_modules kind. Resume a worktree that
   belongs to this job (tell its helper to continue); never touch a worktree with work you did not start — list it, ask.
2. Write a short resumable plan `plans/<n>-<name>/PLAN.md` (or the profile's plan location) from `reference.md` →
   "Plan": goal; a table **helper | worktree path | branch | model + effort | files owned**, filled for every helper before
   launch; the merge order; the contract (if any); the **Drift** line; what the lead checks. A PLAN.md already
   there: extend it. Every plan or launch message you write restates the table and pastes this Drift line word for
   word — never "as in scenario N" or "as above" (a helper without its own named worktree and branch ends up in a
   shared checkout; one without the line rebases or waits):
   `Drift: when main moves or a merge conflicts, the lead aborts the merge and asks the helper (a fresh helper in the same worktree) to run`
   `` `git merge main` in its own branch, keep both sides, rerun its checks and report the new head (never a rebase). ``
3. Split by **file ownership**, not by topic: two helpers editing the same file = conflicts. Shared files go to one
   owner (default: the UI helper owns text catalogues, the last helper in merge order owns shared docs); others keep
   such edits minimal and list them.
4. If parts depend on each other (one writes an API another calls), the lead writes a **binding interface contract**
   in ONE place (the plan's "Contract" section) from the code: names, signatures, field shapes, wire shapes,
   defaults, error codes, the owner of each piece. Every value is fixed **before the producing and the consuming
   helpers start** — a value you cannot find in the code or plan → ask the user first, then launch them together.
   Why: a producer started on a guessed default bakes it in, and the consumer codes against a different one.
   Helpers code against it and must not change it. With a fixed contract, dependent helpers start **in parallel**
   (mock the other side); only the merge order waits. Template: `reference.md` → "Contract".
5. Pick model **and effort** per part, and set both on every Agent call: **Opus + high** for design, refactors and
   unclear work; **Sonnet + medium** for clearly specified fixes, sweeps and tests. A reviewer or verifier agent, and
   any agent that merges into main, never runs below Opus + high. At most the profile's helper limit (default 6) at
   once.

## 2. Write the rules file
One file all helpers read (`plans/<n>/HELPER-RULES.md`), from `reference.md` → "Rules file" (or the profile's
template closest to this job, with every plan-specific value re-filled). A helper does only what this file says, so
check it has each line before launching — these are the ones that went missing before:
- [ ] "IMPLEMENTATION task; ignore any operator chat question" (operator messages reach running helpers)
- [ ] worktree path, branch, base SHA (`git rev-parse main` now), node_modules recipe (copy = build/e2e, junction =
      quick chain only), temp-folder rule
- [ ] every command starts with `cd "<worktree>" &&` or uses `git -C "<worktree>"`; checks run in the foreground; the
      helper does not end its turn until `git status` in its worktree is clean (helpers get no background
      notifications, and uncommitted work is lost at cleanup)
- [ ] the exact check chain it runs (quick or full, from the profile) and that it must pass before the report
- [ ] safety: the profile's Forbidden section; no push, no merge into main, no git/build in the main checkouts
- [ ] code style and commit format, with no AI attribution (no `Co-Authored-By` or "Generated with" lines: the
      AGENTS.md Git rule; a profile that asks for a trailer is outdated)
- [ ] report format, ≤ 40 lines, with the evidence table (one row per requirement: claim | evidence | measured or
      predicted) and a "Not verified" list

## 3. Start the helpers
- Create worktrees yourself or let each helper do it:
  `node "$HOME/.config/opencode/skills/parallel-helpers/scripts/worktree.mjs" add --repo <repo> --name <wt-folder> --branch <branch> --node-modules copy|junction|none`.
  Use `copy` when the helper must build or run a server, `junction` for typecheck/lint/test only.
- Launch all independent helpers **in one message** (`subagent` calls in one message run in parallel). Prompt template:
  `reference.md` → "Helper prompt". The `subagent` tool has no worktree isolation of its own (an isolation option elsewhere would create a second,
  auto-named worktree and the helper would edit the wrong tree): give each helper its worktree path in the brief.
- Work with no contract that needs other parts' code (e.g. a refactor of files they change) starts after they merge.

## 4. Review and merge (lead only)
For each finished helper, in the plan's merge order (none given: producers before consumers, `reference.md`):
1. Read the report. Check `git -C <wt> log main..<branch> --oneline` and `git -C <wt> status --porcelain` (stray
   files at the repo root are common; in CRLF repos `git diff --ignore-cr-at-eol` tells real edits from line-ending
   noise). Spot-read the riskiest diff.
2. **Merge where it cannot disturb other work.** A branch can be checked out in only one worktree, and the main
   checkout usually has `main`, so never create a second worktree "on main":
   - main checkout idle (clean `git status`, no dev server or editor in it) → `git -C <repo> merge --no-ff <branch>`;
   - busy → a detached temp worktree: `git -C <repo> worktree add --detach <tmp> main`,
     `git -C <tmp> merge --no-ff <branch>`, gate and push from there with gated-ship (`--repo <tmp> --branch main`);
     later, when the main checkout is idle, `git -C <repo> merge --ff-only origin/main`.
3. **Conflicts and drift** (the plan's Drift line): hand-resolve only a handful of lines (about 10) in files you
   understand where both sides clearly add. More than that, or a branch that fell behind main: `git merge --abort`
   and ask the helper (a fresh helper in the same worktree) to run `git merge main` **in its own
   branch**, resolve keeping both sides and rerun its checks; then merge again `--no-ff`. Never rebase a helper's
   branch or merge it into main with conflicts resolved blind.
4. **Push only through gated-ship**, after the full check chain + e2e pass on the merged commit. "Merge and push when
   done" (or the profile's standing go for this repo and branch) is the go to push without asking again — it is not
   a waiver of the gate. With neither, ask once.
5. Reply to the helper's open questions or record them for the user.

## 5. Clean up
When everything is merged and pushed:
- `node "$HOME/.config/opencode/skills/parallel-helpers/scripts/worktree.mjs" remove --repo <repo> --name <wt-folder> --branch <branch>`
  per helper: unlinks every junction and link inside it (node_modules at any depth), removes the worktree, deletes
  the branch only if merged. It removes only a linked worktree that `git worktree list` names for `--repo`; it
  refuses (exit 1, JSON `reason`, nothing deleted) the main checkout, any unlisted folder, a locked worktree (the
  user checks why and runs `git worktree unlock`), a folder where `git status` fails, and a worktree with uncommitted
  or untracked files (lists them): those files exist nowhere else — read them, ask the user, and only then add
  `--force`. Never leave your shell's cwd inside a worktree you remove.
- Stop any servers the helpers started; delete their temp folders (profile pattern). Anything locked → tell the
  user and record it as a pending item (session-closeout skill).
- Update the plan with the result (commits, what is left) and tell the user (owner-report format).

## Done checklist
- [ ] Repo confirmed; existing worktrees checked; plan with the helper table (worktree path, branch, model, files),
      merge order, one contract (if needed) with every value fixed before its helpers start
- [ ] The step-1.2 Drift line pasted word for word in every plan and launch message (no "as in scenario N")
- [ ] Rules file has every line of the step-2 list; helpers launched together
- [ ] Each branch reviewed, merged `--no-ff` in order, pushed only through the gate
- [ ] Cleanup done (no forced removal without the user's OK) or listed as pending

## Hard rules
- Follow the profile's Forbidden section for you and every helper (secrets, client contact, installs, paid plans):
  helpers run unattended, so a breach is found only after it happened. Never read secrets or tokens.
- Helpers never push, never merge into main, never run git or builds in the main checkouts.
- Ask before visible or destructive git actions (push, merge to main, deleting unmerged work) unless the profile
  grants a standing go for that repo and branch; a production-deploy repo never inherits one.
- Keep the repo's line endings (CRLF repos: edit with Edit/Write or node, never `sed -i`).

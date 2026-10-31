# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Plans: `plans/<n>-<name>/PLAN.md` (profile "Worktrees and parallel helpers"); the profile's `RESUME.md` beside it IS the ledger: newest entry first, every entry ending in a RESUME line.
- Item IDs: "plan NN" (commit subjects end `(plan NN)`), branches `feat/p<plan>-<id>`; worktrees `<Repo>-wt-p<plan>-<id>` in the workspace root.
- State lines to keep in step with the ledger: profile "Bookkeeping (session closeout)" (CLAUDE.md "Current state", `plans/00-PROJECT-CONTEXT.md`, memory, `todos/DONE.log`); closing the session itself is the session-closeout skill.
- Owner approvals are quoted in commit bodies ("Owner OK 2026-10-09"): copy the same quote into the ledger entry.
- Status for the Owner uses the profile's "Reports to the Owner" format (owner-report skill).

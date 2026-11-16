---
name: code-health
description: "Run a project's tests and every analyzer, linter and type check its stack has, and fix all findings at the root. Use when asked to clean up, lint, type-check or improve the code health of a project."
---

Every build, test and tool run below is a heavy job: `node {{agents:config-dir}}/scripts/heavy.mjs -- <cmd>`. Output goes to
`<temp>/code-health/`, never into the repo.

1. Plan: `node "{{agents:code-health-1}}/../optimize-performance/scripts/plan.mjs" <project folder> --roles tests,analyze`.
   "install now" → run it (skill fresh-pc-setup, `-DryRun` first). "only after the user agrees" → ask-first ({{agents:instruction-file}}), one batched question.
   "by hand" → tell the user. The project's own scripts (package.json, justfile, mise tasks) come before the printed
   commands.
2. Read the tech guides the plan prints before changing code.
3. Tests first: they must pass. A failure → skill debug-protocol, fixed before any analyzer work.
4. Baseline: run every analyzer, linter and type check the plan prints; record the finding count per tool in
   `<temp>/code-health/before.md`.
5. Fix findings at the root, tool by tool, and rerun the tool after each batch. Never silence a finding: no disable
   comments, no ignore entries, no lowered severities or relaxed rules. An auto-fix (`--fix`, `dotnet format`) is fine
   when its diff is reviewed.
6. Rerun the tests and every tool until all are clean. A finding that cannot be fixed without a design decision → ask.
7. Report: before/after finding counts per tool, the fixes by `path:line`, and the tools that could not run with the
   reason.

Rules: no behavior change beyond what a finding requires; unrelated code stays untouched.

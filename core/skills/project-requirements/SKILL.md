---
name: project-requirements
description: "Record numbered requirements (FR, NFR, BR, edge cases). Use when scoping a feature."
---

# Project requirements

Turns a request into testable requirements in `.agents/project/REQUIREMENTS.md`, so tasks and reviews can point at IDs. With `requirements=full` on the `workflow:` line it runs for every task before the plan step, and records every functional and non-functional requirement, business rule and edge case.

## Gather
- Read the request, the existing docs (README, specs, issues) and the code paths it touches (current behaviour).
- Clarifying questions follow the `clarify` key of the workflow line: `off` asks nothing, `blockers` only when blocked; otherwise one batch, only where the answer changes a requirement. Everything else becomes a stated assumption.

## REQUIREMENTS.md
1. **Context:** goal, users, in scope, out of scope.
2. **Functional** - `| ID | Requirement | Source | Verification |`, IDs `FR-001`, `FR-002`, ...: one observable behaviour per row ("When X, the app shows Y").
3. **Non-functional** - `| ID | Category | Requirement | Target | Verification |`, IDs `NFR-###`. Category: performance, security, reliability, scalability, maintainability, compatibility, observability, accessibility, usability. Target is measurable (number and unit, or a named standard such as WCAG 2.2 AA); no target yet → open question.
4. **Business rules** - `| ID | Rule | Source | Verification |`, IDs `BR-###`: domain rules that must always hold.
5. **Edge cases** - `| ID | Case | Expected behaviour | Guards | Verification |`, IDs `EC-###`; Guards names the FR it protects. Walk through: empty, missing and null input, limits (0, 1, max, max + 1), invalid and hostile input, duplicates, interrupted and repeated actions, concurrency, dates, time zones and clock changes, slow, timeouts and offline, permissions, very large data, non-ASCII text and paths with spaces, upgrade from the previous version.
6. **Assumptions** (`A-###`) and **Open questions** (`Q-###`: the question, why it matters, who answers).

Verification methods: `unit_test`, `integration_test`, `e2e_test`, `benchmark`, `security_scan`, `source_inspection`, `manual_verification`.

## Rules
- Source column: the owner (with date), a doc path, or `path:line` in the code.
- Requirements are atomic and testable: no "fast" or "easy" without a target.
- IDs are never reused or renumbered. A dropped requirement keeps its row; its Verification cell is replaced by `dropped: <reason>` (the cell must start with `dropped:`, so `tasks.mjs coverage` skips it).
- `node "{{agents:config-dir-home}}/scripts/tasks.mjs" requirements` checks this file: unique well-formed IDs, a measurable target on every NFR, every edge case guarding an existing FR, a listed verification method, a source where the table has one.
- Skill project-tasks turns these IDs into task files.

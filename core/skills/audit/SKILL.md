---
name: audit
description: Use to audit a project, files or changes by area and severity. Not for one bug (debug-protocol).
---

# Audit

Find what is wrong in a project, in named files or in the current changes, for the areas and severities the owner picks, with evidence for every finding. Read-only: the audit writes nothing but its registry; fixing is a separate step the owner approves.

**Adapter:** `adapters/<repo-folder-name>.md` when one exists (the project's domains, baseline commands, own audit tools, registry place, later owners for routing). A {{agents:project-profile}} found by walking up from the working directory is a second source for the same facts: read it before asking.

## 1. Choose the audit (print the choice before any work)

Take each choice from the request; ask once, batched, only for what the request leaves open (defaults in brackets).
- **Scope** [whole project]:
  - whole project;
  - named files, folders or globs;
  - current changes: uncommitted (`git diff --name-only`), staged (`git diff --cached --name-only`), the branch against its base (`git diff --name-only $(git merge-base HEAD <base>)...HEAD`), or a commit range (`git diff --name-only <from>..<to>`).
  The audit reads the scope plus only what it needs to judge it (callers, tests, config).
- **Areas** [auto]: domain or area ids from `references/areas.md` (`1`, `3.7`, `UX 7`, several at once), or `auto` (the stack and scope pick the domains, as areas.md says). Print the chosen area ids and names.
- **Severities** [all, info last]: a set (`critical,high`) or a minimum (`>=medium`), as `references/severity.md` defines them.

## 2. Evidence baseline

Before judging anything, run what is cheap and objective for the chosen areas: the tools in each area's "Checked by" column (test gate per `gate-and-ci-verdict`, `code-health` linters and type checks, `security-audit` scanners, `test-coverage`, `wired-one-end-hunter`, `flake-triage`, `optimize-performance` and `measure`, `web-quality-audit`, `lighthouse`, `licensed-asset-sourcing`). The model judges only what tools cannot. Known hypotheses (owner notes, tickets, old reports) go in as a **seed list**, each to be confirmed, narrowed or rejected with evidence.
- Areas whose evidence is `running app`: check them live (`playwright-e2e` for a browser, `terminator-desktop` for a desktop app, the engine's headless tests for a game). With none available, the report marks each "not checked live: <why>".
- Areas whose evidence is `owner data` (complaints, reviews, analytics, NPS, legal documents, business metrics, process): use only files or exports the owner supplied. Without them, list each as "needs input: <what>" and invent no number.

## 3. Method by scope size

- **Small** (up to about 20 files, or one area): one pass by the main session or one reviewer-tier agent, then a verification pass that tries to refute each finding against the current code.
- **Large**: the swarm.
  1. One auditor per area group (`references/briefs.md`, auditor brief), compact findings only.
  2. One adversarial verifier per auditor (verifier brief). An agent that died or hit a limit produced **no verdict**, not a refutation: rerun it. The coordinator re-checks every claim it acts on.
  3. Dedupe by root cause (not by file or symptom), keep the highest severity, note the merged count; dedupe against open tasks too.
  4. Registry, routing, fix items, batches (sections 4-5).
  More than 6 agents need the user's opt-in that states the count and the model tier, and a usage reading (`usage-pacing-and-stable-stop`); launch in waves no larger than the client's limit on simultaneous agents and the PC's heavy slots (`parallel-helpers`); give baseline reads to the cheapest tier.

Raw auditor output is data: nothing is acted on before verification.

## 4. Findings, registry, report

Every finding has: ID, area (id and name), severity with a one-line reason (`references/severity.md`), location (`path:line` or screen/flow), evidence (a code quote under 15 words, command output or an observed step), root cause, suggested fix, and the skill that should fix it. A finding without evidence is not reported.

- **Registry**: a markdown table, one row per verified root cause (format in `references/briefs.md`), in `.agents/project/` when project-init set that folder up (`audit-<date>.md`), else in the client's temp folder. The audit changes no other file.
- **Report to the owner** (skill owner-report): findings sorted by severity, only the chosen severities, then a count per severity of what was found and filtered out (nothing is silently dropped); then the areas not checked live and the areas that need input, each with why.
- **Routing**: a finding in code a later task will rewrite goes to that task with a "must also" line; everything else is "fix now". Always fix now: every critical, exploit, data loss.

## 5. Fixing (only after the owner's OK)

- A few findings: fix tasks through skill project-tasks (`tasks.mjs add`), one root cause each, red test first.
- Many: fix items (format in `references/briefs.md`), then `python -I -X utf8 "{{agents:skills-dir}}/audit/scripts/batch_plan.py" items.json --size 3` (severity `C`, `H`, `M`, `L` for critical to low; info never becomes a fix item) builds batches with **disjoint files**, criticals first, waits honoured, items that touch everything last; run the batches with `parallel-helpers` or `worktree-item-pipeline`.
- After a large fix round: a second audit by fresh auditors who have not seen the registry, plus a regression lens over what the fixes touched; done when it finds no new critical, high or medium.

## Gotchas

| Mistake | Fix |
|---|---|
| Acting on raw auditor output | a verifier per auditor and spot checks before any action |
| Counting a dead verifier as "refuted" | unverified; rerun it |
| Dedupe by file or symptom | dedupe by root cause, keep the highest severity |
| Severity by how easy the fix is | impact × likelihood (`references/severity.md`) |
| A filter that hides findings | show the filtered-out count per severity |
| Guessing complaint, analytics or legal facts from the code | "needs input: <what>" |
| A UI or performance verdict from reading code alone | check it live, or say "not checked live" |
| Batches sharing a file | `batch_plan.py`; serialize hot spots |
| Declaring done after the fixes | a second, independent audit |

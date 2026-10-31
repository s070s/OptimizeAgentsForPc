---
name: audit-swarm-to-fix-batches
description: Use when asked to find everything wrong with a codebase or a release candidate, to verify a "feature-complete" or "no known bugs" claim, to run a full/pre-release/quality audit, to triage a large pile of findings from many reviewers or tools, or to turn an issue list into ordered fix work. Not for reviewing one diff (code-review, superpowers:requesting-code-review) or debugging one known bug (superpowers:systematic-debugging).
---

# Audit swarm to fix batches

Many narrow auditors find more than one broad one, but their raw output is noisy: unverified, duplicated, mis-ranked. The pipeline is **evidence baseline -> lensed auditors -> adversarial verifier per auditor -> dedupe by root cause -> severity + routing -> registry -> fix items -> disjoint-file batches -> second independent audit**. Precedent: 25 auditors + 25 verifiers (50 agents, ~2.6 h) produced 360 raw findings -> 347 confirmed -> 249 root-cause rows -> 45 fix items in 15 batches (2026-10-07); an earlier swarm turned a false "feature-complete" claim into 48 verified defects (2026-09-24).

**Adapter:** `adapters/<project>.md` (domains, cross-cutting lenses, baseline commands, existing audit tools, where the registry lives, later packages that own code). Large swarms need the user's opt-in and a usage reading (`usage-pacing-and-stable-stop`). A `.claude/project-profile.md` found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## 1. Evidence baseline (before any auditor)

Run what is cheap and objective: the full test gate in every mode (`gate-and-ci-verdict`), a warnings sweep, end-to-end/harness runs, scene/page boots, the project's static auditors, a one-end scan (`wired-one-end-hunter`). Auditors receive this baseline so they verify against reality instead of re-deriving it. Known hypotheses (owner notes, playtest reports, old tickets) go in as a **seed list**, each to be confirmed, narrowed, or rejected as stale/wrong with evidence.

## 2. Auditors

- Fan out by **domain** (one per subsystem) **plus cross-cutting lenses** (tests/CI health, data and content integrity, build/release, performance and memory, save/load and security, docs-vs-code drift, accessibility/UX).
- Every auditor gets the kinds checklist (`references/briefs.md`): correctness, crashes/hangs/softlocks, data loss, progression/flow blockers, exploits (repeatable rewards), wired on one end, lifetime bugs, timing/determinism, performance, leaks, UI/UX, accessibility, localization, data integrity, build/export, test health (false-green, depends-on-bug, flaky, missing coverage), security, docs drift, licensing.
- Return format: **compact findings only** (id, kind, severity, title, evidence `file:line`, repro or failing-test idea, "verified against live code: yes/no"). Never file dumps. Read-only.

## 3. Adversarial verification

One verifier per auditor tries to **refute** each finding against the live code (stale? already guarded? wrong file? severity inflated?). Verdicts: confirmed, severity-changed, refuted, unverified. An agent that died or hit a usage limit produced **no verdict**, not a refutation. The coordinator re-checks every load-bearing claim it acts on (an auditor's "two assignments" was ~40 in another class).

## 4. Dedupe, severity, routing

- **Dedupe by root cause**, not by symptom or file: keep the highest severity, list merged ids and count in the row title. Also dedupe against open plan items and the backlog.
- Severity scale (`references/briefs.md`): Critical = crash, hang, softlock, data loss, blocker, broken build/CI, core system dead, reproducible exploit. High = feature broken/unreachable/one-ended, wrong user-visible behaviour, measurable perf problem, session-length leak, accessibility blocker, false-green test on important behaviour. Medium = partial function, minor visible defect, inconsistent numbers, dead code, duplicated knowledge, missing tests for risky code, stale docs. Low = cosmetic.
- **Routing:** a finding inside code a later package will rewrite goes to that package with an explicit "must also: <requirement>" line appended to its acceptance; everything else is "fix now". Always fix now: every Critical, every exploit, data loss, softlock.

## 5. Registry and fix items

Registry row: `| id | sev | kind | title [domains; n merged] | evidence | route | fix item |`, ordered C, H, M, L. A summary table: counts before and after dedupe, routed now / later / log-only, seeds not filed with reasons.

Fix item = one root cause (or a tight cluster in the same files), with: covered rows, defects with `file:line`, "fix at the root", "red test (real producer -> real consumer)", files (hot spots flagged), "conflicts/waits" (items that must merge first), acceptance.

## 6. Batches

`scripts/batch_plan.py items.json --size 3` builds batches of at most 3 items with **disjoint files**, Criticals first, honouring waits; items that touch everything (allowlists, docs/count truth) are flagged `last` and go after all others; it prints the serialized hot-file chains. Execute batches with `worktree-item-pipeline`; one commit per root cause, red test first.

## 7. Second audit

After the fixes, repeat steps 1-4 with **fresh auditors who have not seen the registry**, plus a regression lens over everything the fixes touched. Fix what they find, then run an independent re-audit: the acceptance is **zero new Critical/High/Medium**. Report: found by severity and kind, fixed, stale/wrong, routed, notable root causes, residual (must be zero), lessons.

## Common mistakes

| Mistake | Fix |
|---|---|
| Acting on raw auditor output | verifier per auditor + coordinator spot checks |
| Counting a dead verifier as "refuted" | unverified; rerun it |
| Dedupe by file or symptom | dedupe by root cause, keep max severity |
| Fixing code a later package rewrites | route with a "must also" line |
| Batches sharing a file | batch_plan.py; serialize hot spots |
| Declaring done after the fixes | second, independent audit with residual zero |

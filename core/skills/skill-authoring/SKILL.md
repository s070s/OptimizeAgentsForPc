---
name: skill-authoring
description: "Use when creating or reworking an agent skill: layout, trigger-first description, scripts, evals, budget."
---

# Skill authoring

How to write a skill that loads at the right moment, stays short, and leaves mechanical work to scripts. The first part holds for a skill in any project; "In TailorAgents" adds this repo's own steps.

## Folder layout
One folder per skill, named like the skill (lowercase, hyphens). Only what the skill needs:
- `SKILL.md` (required): frontmatter, then the body.
- `scripts/`: the commands the body runs (see "Scripts, not model work").
- `references/`: long reference text (tables, catalogues, worked cases) the body names with when to read it.
- `assets/`: templates and files the skill copies or fills.
- `adapters/<repo-folder-name>.md`: what differs for one project (its commands, paths, pins); the body says to read the adapter of the current repo when one exists.
- `evals/evals.json`: the scenarios that check the skill (see "Evals").

## Frontmatter
- `name` equals the folder name.
- `description` starts with when to use it, in the words a user types ("Use when ...", "Use before ...", or the task itself), then names the skill for the nearest wrong case: "Not for X (skill Y)". No summary of the body: the description only decides whether the skill loads.
- As short as the trigger allows: every installed skill's description is in the agent's context every session, so the descriptions share one budget.
- Quote the description (`"..."`) when it contains `: `, or YAML reads the rest as a key.

## Body
- At most 500 lines. Long reference text goes to `references/<topic>.md`, named in the body with the moment to read it ("read `references/recovery.md` when a run stops half-way"). A reference file is read only when named, so its size costs nothing until then.
- Steps the agent follows, in order, each with its check; a table where the content is a lookup (symptom → cause → fix).
- One source per rule: point to the rule or the other skill ("as the tests rule says", "skill debug-protocol") instead of copying it. A copy drifts the first time one side changes.
- A "Gotchas" section: the mistakes this skill exists to prevent, one line each, with the evidence when the source has it (the incident, the measured time, the error text). A skill without gotchas usually restates what the model already does.
- Name what the skill is not for in the body too, with the skill to use instead, when a near case is likely.

## Scripts, not model work
Anything mechanical (finding files, parsing output, counting, renaming in bulk, checking a format) goes into a script the body calls; the body says what to run and how to read the result, not the steps for the model to do by hand.
- Node 24 (`.mjs`, built-in modules only) or PowerShell 7 (`.ps1`); no new dependencies.
- Non-interactive: arguments in, no prompts; exits non-zero on failure with one line saying why.
- Small output: the result the agent needs (a verdict, a short list, a path), never a dump; long output goes to a file the script names.
- Every path quoted; works with spaces in paths and without optional tools (a missing tool is a stated skip, not a crash).

## Evals
`evals/evals.json`: `{ "skill_name": "<name>", "evals": [ { "id", "name", "project", "prompt", "expected_output", "assertions": [ ... ] } ] }`.
- At least three scenarios: the main case, a near case where the skill must refuse or hand over to another skill, and one set in a project other than the one the skill came from (`project` names it), so the skill is shown to be general.
- `prompt` is what a user would type. `assertions` are checkable statements about the agent's behaviour ("runs the script before reading files", "asks before deleting"), never "does it well".
- To run one: a fresh subagent that may read only the skill folder gets the `prompt` and answers with what it would do, step by step; a second pass checks each assertion against that answer, pass or fail with the line that shows it. Fix the skill (not the assertion) when a correct reading of the skill would fail it.

## In TailorAgents
- The skill lives in `core/skills/<name>/` and installs for every client. The body stays client-agnostic: no client-only tool names, paths or commands. Text that must differ per client goes in a named slot (`agents:<slot>` in double braces) filled from every `clients/<client>/phrases.json`; `tools/render.mjs` refuses an unknown slot and a slot no file uses. A file only one client needs goes in `clients/<client>/files/` and gets a row in `docs/PARITY.md`.
- Add the skill's rendered paths to each `tests/render-fresh/<client>.paths.txt` (in sorted place), and a line to the README's skill list.
- Descriptions: `tests/repo.test.mjs` prints each client's total against the 8000-character budget; keep each client under 7850. Shorten your own description first; shorten others only in a separate commit.
- Run the scoped tests: `tests/repo.test.mjs`, `tests/render.test.mjs`, `tests/render-fresh.test.mjs` and `tests/isolation/static.test.mjs`, through the project's test command (AGENTS.md).

## Gotchas
- A description that summarises the body instead of naming the trigger loads late or never.
- A skill that copies a rule keeps the old text after the rule changes: point to it.
- A body that walks the model through file searches and parsing costs tokens on every use and gets it wrong sometimes: a script does it the same way each time.
- Evals that only use the source project prove the skill works there, not that it is general.

---
name: project-tasks
description: "Turn requirements into task files. Use to plan, start, finish, resume tasks."
---

# Project tasks

One self-contained JSON file per task in `.agents/project/tasks/` (schema 2.3); `TASKS.md` and the resume point are generated. The script owns the files and the tracking; you own the cut and the wording.

`T` below = `node "{{agents:config-dir-home}}/scripts/tasks.mjs"`. Run it anywhere inside the repo.

## Plan tasks
1. Read `REQUIREMENTS.md`, `CONVENTIONS.md`, `ARCHITECTURE.md`, `STACK.md` and `config.json` in `.agents/project/`. No folder yet → skill project-init first.
2. Cut the work by the task rules in `{{agents:config-dir}}/project/ROWS.md` (Cutting tasks). A requirement that is missing or ambiguous is asked of the owner before the rows are written (as the workflow `clarify` level allows), never guessed.
3. Write the rows as one JSON array in a scratch file outside the repo: `id` (`<prefix>-001`, prefix from `config.json`), `title` (imperative), `objective`, `order`, `depends_on`, requirements with the IDs from `REQUIREMENTS.md`, `ac` (every row: expected behaviour, each with its `verification_method`), `files`, `commands`, `guidance`, `out_of_scope` where the line is not obvious, `source_ref` (for example `REQUIREMENTS.md FR-003`). All row fields: `{{agents:config-dir}}/project/ROWS.md` (Row fields).
4. Validation commands must exist in the repo (a package script, task or file that is there); `config.json` `validation_commands` are added to every task.
5. `T requirements` (the file itself must be sound), then `T import <rows.json>` (it refuses to overwrite; `--force` only to replace your own fresh import), then `T check`. One more task later: `T add <id> --title … --objective … --criteria … --verify <method>`.

## Work a task
- Resume: `T next` (the resume task), then `T show <id>` for its title, objective, dependencies, files, criteria and commands; read `tasks/<id>.json` only when more is needed; `T show <id> --full` adds the fixed texts (rules, checks, retry limit, report format), which task files no longer hold.
- Before starting: a requirement of the task that is missing or ambiguous is a specific question to the owner (as the workflow `clarify` level allows) or `blocked_owner`, never a guess; work stays inside the task's scope (ROWS.md, Cutting tasks).
- Start: `T set <id> doing --base <short sha of HEAD> --branch <branch>` (refused while a dependency is open, `--force` overrides; refused once the template's `retry_policy.max_attempts` attempts are used, `--retry` allows one more; a repeated `doing` is no new attempt).
- Done: after its commit, `T set <id> done --commit <sha> --result AC-001=pass:"<evidence>"`, one `--result` per acceptance criterion (a failing one: `fail:"<evidence>"`; then the task is not done).
- Stuck: `T set <id> blocked --error "<what failed>" --note "<how to resume>"`; owner needed: `T set <id> blocked_owner --reason "<why only the owner>" --action "<what the owner does>" --resume "<when work resumes>"` (all three required unless the file has them).
- Too big: skill task-decompose, then `T split <id> <rows.json>`.
- Change a task: `T edit <id> [--title …] [--objective …] [--order N] [--depends-on a,b | --no-depends-on] [--files path=purpose] [--criteria text] [--requirements "FR-001=text"]`; never the status.
- Drop: `T drop <id> --reason "<reason>"`; never delete a task once work started, never reuse its ID (`T coverage` counts a dropped task for nothing).
- Status, git and timestamp fields change only through `set` and `drop`; do not edit the files by hand, `TASKS.md` and `index.json` are rebuilt after every command (`T build` after any other change).
- `T check` before every commit that touches `.agents/project/`; it must print ok.
- A project still in a handoffs folder: `T adopt <handoffs project folder>` copies it in (source untouched), then `T check`.

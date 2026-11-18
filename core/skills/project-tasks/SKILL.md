---
name: project-tasks
description: "Turn requirements into task files. Use to plan, start, finish, resume tasks."
---

# Project tasks

One self-contained JSON file per task in `.agents/project/tasks/` (schema 2.1); `TASKS.md` and the resume point are generated. The script owns the files and the tracking; you own the cut and the wording.

`T` below = `node "{{agents:config-dir-home}}/scripts/tasks.mjs"`. Run it anywhere inside the repo.

## Plan tasks
1. Read `REQUIREMENTS.md`, `CONVENTIONS.md`, `ARCHITECTURE.md`, `STACK.md` and `config.json` in `.agents/project/`. No folder yet → skill project-init first.
2. Cut the work: each task is one reviewable change that a fresh agent can do from its file alone; order by dependency; every owner-only step (sign-in, device test, approval, purchase) is its own task with status `blocked_owner` and `human` (`reason`, `action_required`, `resume_condition`).
3. Write the rows as one JSON array in a scratch file outside the repo. Per row: `id` (`<prefix>-001`, prefix from `config.json`), `title` (imperative), `objective`, `order`, `depends_on`, `fr` and `br` as `{id, description}` with the IDs from `REQUIREMENTS.md`, `nfr` (`id`, `category`, `description`, `target`, `verification_method`), `ac` (`description`, `verification_method`, `requirement_ids` naming this task's requirement IDs; cite guarded `EC-###` in the description), `files` (`path`, `purpose`), `commands`, `guidance`, `in_scope`, `out_of_scope`, `source_ref` (for example `REQUIREMENTS.md FR-003`). All row fields: `{{agents:config-dir}}/project/README.md`.
4. Validation commands must exist in the repo (a package script, task or file that is there); `config.json` `validation_commands` are added to every task.
5. `T import <rows.json>` (it refuses to overwrite; `--force` only to replace your own fresh import), then `T check`.

## Work a task
- Resume: `TASKS.md` → `▶ RESUME HERE` → `tasks/<id>.json`.
- Start: `T set <id> doing --base <short sha of HEAD> --branch <branch>`.
- Done: after its commit, `T set <id> done --commit <sha>`.
- Stuck: `T set <id> blocked --error "<what failed>" --note "<how to resume>"`; owner needed: `T set <id> blocked_owner --reason "<why only the owner>" --action "<what the owner does>" --resume "<when work resumes>"` (all three required unless the file has them).
- Drop: `T set <id> done --note "dropped: <reason>"`; never delete a task once work started, never reuse its ID (`T coverage` counts a dropped task for nothing).
- Status, git and timestamp fields change only through `set`. Content fields may be edited by hand; run `T build` afterwards.
- `T check` before every commit that touches `.agents/project/`; it must print ok.
- A project still in a handoffs folder: `T adopt <handoffs project folder>` copies it in (source untouched), then `T check`.

---
name: project-tasks
description: "Turn requirements into task files. Use to plan, start, finish, resume tasks."
---

# Project tasks

One self-contained JSON file per task in `.agents/project/tasks/` (schema 2.3); `TASKS.md` and the resume point are generated. The script owns the files and the tracking; you own the cut and the wording.

`T` below = `node "{{agents:config-dir-home}}/scripts/tasks.mjs"`. Run it anywhere inside the repo.

## Plan tasks
1. Read `REQUIREMENTS.md`, `CONVENTIONS.md`, `ARCHITECTURE.md`, `STACK.md` and `config.json` in `.agents/project/`. No folder yet → skill project-init first.
2. Cut the work by the task rules below. A requirement that is missing or ambiguous is asked of the owner before the rows are written (as the workflow `clarify` level allows), never guessed.
3. Write the rows as one JSON array in a scratch file outside the repo: `id` (`<prefix>-001`, prefix from `config.json`), `title` (imperative), `objective`, `order`, `depends_on`, requirements with the IDs from `REQUIREMENTS.md`, `ac` (every row: expected behaviour, each with its `verification_method`), `files`, `commands`, `guidance`, `out_of_scope` where the line is not obvious, `source_ref` (for example `REQUIREMENTS.md FR-003`). All row fields: Row fields below.
4. Validation commands must exist in the repo (a package script, task or file that is there); `config.json` `validation_commands` are added to every task.
5. `T requirements` (the file itself must be sound), then `T import <rows.json>` (it refuses to overwrite; `--force` only to replace your own fresh import), then `T check`. One more task later: `T add <id> --title … --objective … --criteria … --verify <method>`.

## Work a task
- Resume: `T next` (the resume task), then `T show <id>` for its title, objective, dependencies, files, criteria and commands; read `tasks/<id>.json` only when more is needed; `T show <id> --full` adds the fixed texts (rules, checks, retry limit, report format), which task files no longer hold.
- Before starting: a requirement of the task that is missing or ambiguous is a specific question to the owner (as the workflow `clarify` level allows) or `blocked_owner`, never a guess; work stays inside the task's scope (task rules below).
- Start: `T set <id> doing --base <short sha of HEAD> --branch <branch>` (refused while a dependency is open, `--force` overrides; refused once the template's `retry_policy.max_attempts` attempts are used, `--retry` allows one more; a repeated `doing` is no new attempt).
- Done: after its commit, `T set <id> done --commit <sha> --result AC-001=pass:"<evidence>"`, one `--result` per acceptance criterion (a failing one: `fail:"<evidence>"`; then the task is not done). Under `tests=tdd` the evidence carries each behaviour's failing and passing run (`RED …`, `GREEN …`, skill tdd).
- Stuck: `T set <id> blocked --error "<what failed>" --note "<how to resume>"`; owner needed: `T set <id> blocked_owner --reason "<why only the owner>" --action "<what the owner does>" --resume "<when work resumes>"` (all three required unless the file has them).
- Too big: skill task-decompose, then `T split <id> <rows.json>`.
- Change a task: `T edit <id> [--title …] [--objective …] [--order N] [--depends-on a,b | --no-depends-on] [--files path=purpose] [--criteria text] [--requirements "FR-001=text"]`; never the status.
- Drop: `T drop <id> --reason "<reason>"`; never delete a task once work started, never reuse its ID (`T coverage` counts a dropped task for nothing).
- Status, git and timestamp fields change only through `set` and `drop`; do not edit the files by hand, `TASKS.md` and `index.json` are rebuilt after every command (`T build` after any other change).
- `T check` before every commit that touches `.agents/project/`; it must print ok.
- A project still in a handoffs folder: `T adopt <handoffs project folder>` copies it in (source untouched), then `T check`.

## Task rules
Every task (a task file, a row, a subtask) meets all seven:
1. **Atomic scope**: one clearly defined job, said in one sentence with no "and"; a fresh agent can do it from its file alone.
2. **Size limit**: at most about 300 changed lines (aim for 100 to 300). Bigger, several components or open design choices → skill task-decompose, then `T split`.
3. **Independent testing**: its result is checkable on its own, without a later task, and it leaves the build and tests green.
4. **No assumptions**: a missing or ambiguous requirement is never guessed or filled with invented behaviour.
5. **Clarification first**: such a gap is a specific question to the owner before implementation, as the workflow `clarify` level allows (`normal` and `thorough` ask; `blockers` asks when no safe default exists; `off` decides and names the choice in the report); a gap that waits for the owner makes the task `blocked_owner`.
6. **Scope control**: no unrelated changes, refactoring or extra functionality; `out_of_scope` names what is left out where the line is not obvious.
7. **Explicit completion criteria**: expected behaviour and acceptance criteria, each with how it is checked (`ac` with `verification_method`, or `done_when` and `verify`; a row without either gets only its objective as its criterion, which is not enough).

Order by real dependencies only: a task never depends on a later-ordered one (`T check` reports that and cycles). Every owner-only step (sign-in, device test, approval, purchase) is its own `blocked_owner` task.

## Row fields
The one list of what a row (`import`, `split`) may hold; `id`, `title` and `objective` are required. A key outside this list is refused (nothing is written), because it would otherwise be dropped silently.
- Tracking: `order`, `status`, `depends_on`, `owner_required`, `human` (`reason`, `action_required`, `resume_condition`), `blocked_by`, `resume_note`, `base_commit`, `branch`, `created_at`, `completed_at`, `done_date`, `done_commit`. `split` sets `parent_id` itself.
- Requirements: `fr` and `br` (texts, which get task-local IDs `FR-L001`, `BR-L001` that `coverage` ignores, or `{id, description}` to keep the IDs of `REQUIREMENTS.md`), `nfr` (`id`, `category`, `description`, `target`, `verification_method`).
- Acceptance: `ac` (`description`, `verification_method`, `requirement_ids` naming the task's own requirement IDs; cite a guarded `EC-###` in the description), or `done_when` and `verify` for one criterion.
- Context: `files` (`path`, `purpose`), `components`, `commands` (`command`, `purpose`, `required`), `guidance`, `in_scope`, `out_of_scope`, `technical`, `additional`, `background`, `stack`, `runtime_versions`, `target_projects`, `source_type`, `source_ref`.
- Constraints: `allow_new_dependencies`, `allowed_packages`, `forbidden_packages`, `restricted_paths`, `allow_deletion`.

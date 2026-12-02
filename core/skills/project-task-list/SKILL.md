---
name: project-task-list
description: "Build the complete task list from the spec, every requirement covered."
---

# Complete task list

Turns `SPEC.md` and `REQUIREMENTS.md` into the full set of task files in `.agents/project/tasks/`, so the project can be built from them alone. The file format, the import and the status commands are skill project-tasks; this skill decides what the tasks are and proves nothing is missing.

`T` below = `node "{{agents:config-dir-home}}/scripts/tasks.mjs"`.

## Inputs
`SPEC.md`, `REQUIREMENTS.md`, `STACK.md`, `CONVENTIONS.md`, `ARCHITECTURE.md` and `config.json` in `.agents/project/`, and the existing `tasks/` (extend, never duplicate). Missing spec or requirements → skill project-spec first.

## Build the list
1. **Inventory** - list every requirement ID (FR, NFR, BR, EC) and every spec item that needs work: each flow, entity, interface, error path, migration.
2. **Groups, in this order** - foundation (project set-up, tooling, test set-up, CI only with `ci=github-actions` in the workflow line), data and migrations, core logic per flow, interfaces per surface, error handling, non-functional work (performance, security, accessibility, observability), docs, release and owner checks.
3. **Cut** - by the task rules below; too big for them → skill task-decompose. A gap or ambiguity in the spec or requirements is asked of the owner (as the workflow `clarify` level allows), never filled by a guess.
4. **Order** - `depends_on` from real dependencies only; foundation first (`T check` reports a later-ordered dependency and cycles).
5. **Fill every row** as skill project-tasks step 3 describes; the row fields are in skill project-tasks (Row fields). Requirement IDs go in `fr`, `br`, `nfr` as `{id, description}` (plain texts get task-local IDs that cover nothing); `commands` must exist in the repo.
6. **Owner steps** - each owner-only step (sign-in, device test, approval, purchase) is its own `blocked_owner` task with `human` filled in.
7. `T requirements`, `T import <rows.json>`, then `T check`. A gap found later: `T add` one task or `T edit` a row.

## Prove it is complete
- `T coverage` must print ok: every live requirement ID is named by at least one task, and no task names an ID that `REQUIREMENTS.md` lacks. Each gap gets a task or a row in an existing task, then run it again.
- Walk the spec once more: every flow, interface state and error path is in some task's scope.
- Every task has at least one acceptance criterion with a verification method, and the last task of each group runs that group's tests.
- Every task meets the task rules below.

## Task rules
Every task meets all seven:
1. **Atomic scope**: one clearly defined job, said in one sentence with no "and"; a fresh agent can do it from its file alone.
2. **Size limit**: at most about 300 changed lines (aim for 100 to 300). Bigger, several components or open design choices → skill task-decompose.
3. **Independent testing**: its result is checkable on its own, without a later task, and it leaves the build and tests green.
4. **No assumptions**: a missing or ambiguous requirement is never guessed or filled with invented behaviour.
5. **Clarification first**: such a gap is a specific question to the owner before implementation, as the workflow `clarify` level allows (`normal` and `thorough` ask; `blockers` asks when no safe default exists; `off` decides and names the choice in the report); a gap that waits for the owner makes the task `blocked_owner`.
6. **Scope control**: no unrelated changes, refactoring or extra functionality; `out_of_scope` names what is left out where the line is not obvious.
7. **Explicit completion criteria**: expected behaviour and acceptance criteria, each with how it is checked (`ac` with `verification_method`, or `done_when` and `verify`; a row without either gets only its objective as its criterion, which is not enough).

## Rules
- Exactly one task owns each change; shared code is its own task that the others depend on (no copies across tasks).
- Report: number of tasks per group, the coverage line, and the owner tasks.

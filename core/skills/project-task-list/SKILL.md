---
name: project-task-list
description: "Build the complete task list from the spec, every requirement covered."
---

# Complete task list

Turns `SPEC.md` and `REQUIREMENTS.md` into the full set of task files in `.agents/project/tasks/`, so the project can be built from them alone. The file format, the import and the status commands are skill project-tasks; this skill decides what the tasks are and proves nothing is missing.

`T` below = `node {{agents:config-dir}}/scripts/tasks.mjs`.

## Inputs
`SPEC.md`, `REQUIREMENTS.md`, `STACK.md`, `CONVENTIONS.md`, `ARCHITECTURE.md` and `config.json` in `.agents/project/`, and the existing `tasks/` (extend, never duplicate). Missing spec or requirements → skill project-spec first.

## Build the list
1. **Inventory** - list every requirement ID (FR, NFR, BR, EC) and every spec item that needs work: each flow, entity, interface, error path, migration.
2. **Groups, in this order** - foundation (project set-up, tooling, test set-up, CI only if the workflow asks for it), data and migrations, core logic per flow, interfaces per surface, error handling, non-functional work (performance, security, accessibility, observability), docs, release and owner checks.
3. **Cut** - each task is one reviewable change that a fresh agent can do from its file alone and that leaves the build and tests green. Too big for that (several components, open design choices, more than about a day) → skill task-decompose.
4. **Order** - `depends_on` from real dependencies only; foundation first; a task never depends on a later one.
5. **Fill every row** as skill project-tasks step 3 describes: requirement IDs in `fr`, `br`, `nfr`; `ac` naming those IDs (edge cases cited by `EC-###`); `files`, `commands` that exist in the repo, `guidance`, `in_scope`, `out_of_scope`, `source_ref`.
6. **Owner steps** - every sign-in, purchase, device test or approval is its own `blocked_owner` task with `human` filled in.
7. `T import <rows.json>`, then `T check`.

## Prove it is complete
- `T coverage` must print ok: every live requirement ID is named by at least one task, and no task names an ID that `REQUIREMENTS.md` lacks. Each gap gets a task or a row in an existing task, then run it again.
- Walk the spec once more: every flow, interface state and error path is in some task's scope.
- Every task has at least one acceptance criterion with a verification method, and the last task of each group runs that group's tests.

## Rules
- Exactly one task owns each change; shared code is its own task that the others depend on (no copies across tasks).
- IDs are never reused; a removed task is set to done with a note or kept with `dropped` in its title, never deleted after work started.
- Report: number of tasks per group, the coverage line, and the owner tasks.

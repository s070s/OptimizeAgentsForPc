---
name: task-decompose
description: "Split a task into small self-contained subtasks a cheaper model can do."
---

# Task decomposition for smaller models

The strongest model makes every decision; the subtasks only carry them out. Apply it to any task, and again to any subtask that is still too big, as many levels as needed.

## A subtask is small enough when all hold
- **One outcome** in one sentence, with no "and".
- **No open decision**: design, naming, data shape, library and error behaviour are already decided and written in the brief.
- **Bounded**: one module or a few closely related files, roughly 150 changed lines or fewer, one test file to extend.
- **Self-contained**: the brief alone is enough; it names every file to read (`path:line` ranges), every file it may change, and the exact interfaces it must call or provide (signatures, types, example inputs and outputs).
- **Checkable**: acceptance criteria a script can check (a test, a command and its expected output, a `rg` that must or must not match).
- **Leaves the build green** and does not depend on a later subtask.
A subtask that fails any of these is split again.

## Steps
1. **Understand the whole task** first: read the task file, its requirements, the code it touches. Decide the design here, once: write the interfaces between the parts (function signatures, data shapes, file layout) into the parent task's `guidance`.
2. **Split along seams**: interface first (types, signatures, stubs that build), then each implementation behind it, then wiring, then tests for each edge case, then docs. Shared code is its own subtask that the others depend on.
3. **Write each brief** (for task files: rows for skill project-tasks; else a numbered list in the plan):
   - goal (one sentence) and why it exists (the requirement IDs);
   - files to read, files it may change, files it must not touch;
   - the exact change: signatures, data shapes, error messages, the constants to use; existing helpers to reuse (`path:line`);
   - commands: build, the scoped test command, formatter or linter;
   - acceptance criteria, each with its check;
   - boundaries: no installs, commits, pushes, renames outside its files, or new dependencies unless stated;
   - what to report: changed files, commands run with results, anything that did not fit.
4. **Order** by `depends_on`; mark which subtasks can run in parallel (no shared files).
5. **Assign the tier**: mechanical edits fully spelled out → cheapest; implementation with a clear brief → mid; anything still needing judgment → split further, or keep it for the strongest.
6. **Verify each result** like a tool run: diff stat, the acceptance checks, the scoped tests. Wrong or incomplete → make the brief more exact (missing fact, example, file) and run it once more, one tier up; never retry the same brief on the same tier.
7. **Integrate**: after the last subtask, the strongest model reviews the combined diff against the parent task's acceptance criteria and runs its tests.

## Rules
- Repeat the split for any subtask that a run shows is still too big; the method has no depth limit.
- A brief never says "as discussed" or "see above": it carries the facts itself.
- Record subtasks as task files when the project uses `.agents/project/tasks/` (IDs `<parent>-a`, `<parent>-b` or the next free IDs; import the subtasks with `node "{{agents:config-dir-home}}/scripts/tasks.mjs"`, skill project-tasks); otherwise keep them in the plan. The subtasks get a lower `order` than the parent and carry the parent's requirement IDs they implement as `{id, description}`. The parent becomes the integration step (step 7), so the resume point reaches it last: import refuses existing IDs and `set` cannot change `depends_on`, so set the parent's `depends_on` = every subtask by hand in its task file (`tracking.depends_on` is hand-editable; only status, git and timestamp fields need `set`), then run `build` and `check` of the same script.

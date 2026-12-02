---
name: task-decompose
description: "Split a task into small self-contained subtasks a cheaper model can do."
---

# Task decomposition for smaller models

The strongest model makes every decision; the subtasks only carry them out. Apply it to any task, and again to any subtask that is still too big, as many levels as needed.
## A subtask is small enough when all hold
- **One outcome** in one sentence, with no "and".
- **No open decision**: design, naming, data shape, library and error behaviour are already decided and written in the brief. A decision the requirements leave open is never guessed: it is a specific question to the owner before any subtask starts, as the workflow `clarify` level allows.
- **Bounded**: one module or a few closely related files, roughly 150 changed lines or fewer (a task the strongest model keeps: at most about 300, aim for 100 to 300), one test file to extend.
- **Self-contained**: the brief alone is enough; it names every file to read (`path:line` ranges), every file it may change, and the exact interfaces it must call or provide (signatures, types, example inputs and outputs).
- **Checkable on its own**: expected behaviour and acceptance criteria, each with a check a script can run (a test, a command and its expected output, a `rg` that must or must not match), without any other subtask.
- **Scoped**: no unrelated changes, refactoring or extra functionality; what is out of scope is named where the line is not obvious.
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
   - expected behaviour and acceptance criteria, each with its check;
   - boundaries: what is out of scope; no unrelated changes, refactoring or extra functionality; no installs, commits, pushes, renames outside its files, or new dependencies unless stated;
   - what to report: changed files, commands run with results, anything that did not fit.
4. **Order** by `depends_on`; mark which subtasks can run in parallel (no shared files).
5. **Assign the tier**: mechanical edits fully spelled out → cheapest; implementation with a clear brief → mid; anything still needing judgment → split further, or keep it for the strongest.
6. **Verify each result** like a tool run: diff stat, the acceptance checks, the scoped tests. Wrong or incomplete → make the brief more exact (missing fact, example, file) and run it once more, one tier up; never retry the same brief on the same tier.
7. **Integrate**: after the last subtask, the strongest model reviews the combined diff against the parent task's acceptance criteria and runs its tests.

## Rules
- Repeat the split for any subtask that a run shows is still too big; the method has no depth limit.
- A brief never says "as discussed" or "see above": it carries the facts itself.
- Record subtasks as task files when the project uses `.agents/project/tasks/`; otherwise keep them in the plan. Write the subtask rows (IDs `<parent>-a`, `<parent>-b` or the next free IDs; row fields: skill project-tasks, Row fields; each carries the parent's requirement IDs it implements as `{id, description}`) and run `node "{{agents:config-dir-home}}/scripts/tasks.mjs" split <parent id> <rows.json>`, then `check`. `split` gives the subtasks a lower `order` than the parent and makes the parent depend on all of them, so the resume point reaches it last as the integration step (step 7).

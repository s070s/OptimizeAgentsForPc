---
name: workflow
description: "Show or set workflow leniency: questions, plan, tests, review, commit, push. {{agents:skill-invoke}}workflow"
---

# Workflow

Twenty-one settings decide how much ceremony the agent adds to a task. They live in two JSON files: the user file `{{agents:config-dir}}/workflow.json` and the project file `<project root>/.agents/project/workflow.json`. Effective value = default, overridden by the user file, overridden by the project file.

The `workflow:` line printed at session start is authoritative for the session. Follow it over any remembered setting. A project file beats the user file. The line names only the keys a file sets (`workflow: defaults` when none does; every other key is at its default), and `ci` and `flow` are marked `(user)` when the user file sets them. A linked git worktree without its own `.agents/project` folder uses the main worktree's. Their order of precedence: the project file (marked under "project overrides"), then a `Settings:` line in the project's instruction file, then the user file (`(user)`), then the defaults (`ci=off`, `flow=per-task`). A line with `(ignored: …)` names keys in a file that the script skipped (unknown key or invalid value), or `whole file` when the file is not valid JSON or not an object; `(project file not read: …)` means git could not locate the project root (git not found, timed out or failed), so only the user file applies. Fix the file with `{{agents:skill-invoke}}workflow set` or `reset`.

## Usage

| Command | Does |
|---|---|
| `{{agents:skill-invoke}}workflow` | show effective values and where each comes from, then the menu below |
| `{{agents:skill-invoke}}workflow <strategy>` | write a strategy (preset) for everything: `strict`, `effective`, `tdd`, `balanced`, `autonomous`, `efficient` or `prototype` (table below) |
| `{{agents:skill-invoke}}workflow area a=level ...` | write one level for single areas (`planning`, `tests`, `review`, `git`), e.g. `area tests=efficient review=effective` |
| `{{agents:skill-invoke}}workflow set k=v ...` | change single keys, e.g. `set tests=tdd commit=ask`, or `set test_gate=push` (the related tests after each task, the whole suite must pass before every push) |
| `{{agents:skill-invoke}}workflow values` | list every key with its allowed values, every area level and the strategies |
| `{{agents:skill-invoke}}workflow reset` | delete the user file (back to defaults) |
| add `--project` | write or reset the project file instead of the user file |

Run it with: `node "{{agents:config-dir-home}}/scripts/workflow.mjs" <show|preset <name>|area a=level ...|set k=v ...|reset|line|values|review-kind> [--project] --config-dir "{{agents:config-dir-home}}"`. `show --json` gives the values with their sources. Keys, values, areas and levels given to `set` and `area` are case-insensitive; preset names and the files are lower-case. A bad key, value, area or level, a key or area given twice, or `tests=tdd` or `tests=end` with `test_writing=off` exits 1 and writes nothing; so does a settings file that is not valid JSON or not an object (fix or reset it first). The config dir must be absolute or start with `~`. A change applies from the next session; the current line stays as printed.

## Strategies (most thorough first)
| Strategy | Purpose |
|---|---|
| `strict` | every check at its most thorough: full planning, failing test first, the whole suite before every commit, strict review of every task, asks before commit and push |
| `effective` | the same planning and tests, an agent review of every task, the whole suite before every push, automatic commits |
| `tdd` | the defaults, but a failing test first (skill tdd) and the whole suite once after the last task |
| `balanced` | the defaults |
| `autonomous` | the defaults without mid-way questions: asks only when blocked, commits on its own, asks once before a push; tests and review stay on |
| `efficient` | least usage that still ends checked: tests written first and run once at the end, one review at the end |
| `prototype` | almost nothing: no tests, no review, never pushes |

## Strategies and areas
Three steps of detail, coarse to fine: a strategy, one level per area, a single key. The five level names mean the same in every area: `strict` = the most thorough value of every key; `effective` = most checks without an approval per commit; `balanced` = the defaults; `efficient` = least usage that still ends tested and reviewed once; `prototype` = almost no checks, never pushes. Each cell lists the values in the order of the area's keys.

| Area | Keys | strict | effective | balanced | efficient | prototype |
|---|---|---|---|---|---|---|
| planning | clarify, plan, requirements, tasks, docs, report | thorough, full, full, files, on, full | thorough, full, full, files, on, full | normal, brief, light, list, on, brief | blockers, brief, off, list, on, brief | off, off, off, off, off, brief |
| tests | tests, test_each_task, test_end, test_scope, test_gate | tdd, on, on, all, commit | tdd, on, on, all, push | after, on, off, all, off | first, off, on, all, off | off, off, off, related, off |
| review | review, review_small, review_at, review_push | strict, 40, task, agent | agent, 80, task, agent | sized, 80, auto, agent | sized, 80, end, off | off, 80, auto, off |
| git | commit, push | ask, ask | auto, ask | auto, ask | auto, ask | auto, never |

A level strategy (`preset <name>`) writes its level in all four areas plus `implement=on`; `tdd` and `autonomous` write `balanced` with their changes (`values` lists them): every key except `ci`, `flow` and `deadline`. `area` writes only the keys of the areas it names and leaves the rest as they are. Any key can then be changed on its own with `set`; `implement`, `deadline`, `ci`, `flow` and `review_always` are changed only with `set`.

## Menu (no arguments)
Only a bare `workflow` with no argument starts the menu; every typed form (a strategy, `area`, `set`, `reset`, `values`, each with or without `--project`) just runs. Run `show` and print its effective values first; `show --json` gives each key's value and source. Ask with {{agents:workflow-menu-tool}}; with no such tool, use a {{agents:workflow-menu-fallback}} answered by its number. The script stays the only writer of the files: never edit them by hand.
1. Action: "change values" or "reset to defaults". Reset: ask the scope (as in step 2), show the keys that file sets, each going back to the value it gets without that file (the user file's or the default, from `show --json`), then run `reset` (with `--project` for this project) after a yes, run `show` and print the new effective values; after a no, change nothing. Change values: go on with step 2.
2. Scope: "this project only" (adds `--project`) or "default for all projects" (the user file).
3. Detail: "one strategy for everything", "a level per area" or "single settings".
   - One strategy: the seven strategies, most thorough first, each with its purpose from the strategy table (split into rounds as the question tool needs).
   - A level per area: ask which areas to change (several allowed): planning, tests, review, git. Then for each picked area ask its level, each option with what it does in that area in plain words (from the table and "What each level means"), the current one marked when the area's keys match a level exactly.
4. Single settings: ask which areas to change (several allowed): Planning (`clarify`, `plan`, `requirements`, `tasks`, `deadline`, `docs`, `report`), Tests (`tests`, `test_each_task`, `test_end`, `test_scope`, `test_gate`), Review (`review`, `review_small`, `review_at`, `review_push`), Git (`commit`, `push`), Other (`implement`, `ci`, `flow`). Then ask which keys of each picked area to change (several allowed). Then for each picked key list its allowed values in the table's order, each with the one-line meaning from the table "What each level means" below (the allowed values also print with `values`), and mark the current value (with the user-file scope, the value in the user file from `show --json`: source `user`, else the default). Do not restate a second list. A value the user types instead (an "Other" answer) goes to the script as given; it refuses a bad one. `review_always` takes globs, asked as typed text, and only with `--project` (the script refuses it for the user file).
5. Show the command that will run (`preset <name>`, `area a=level ...` or `set k=v ...`, with `--project` when chosen) and the keys that change, old value to new. With the user-file scope, name each picked key whose source is `project` as "still overridden in this project by the project file", here and after the run. After a yes, run it; then run `show` and print the new effective values. If the script exits 1, show its message, say nothing was written, and go back to step 3 (step 2 for a project-root error). After a no, change nothing.

## What each level means

Every list of a key's values (this table, `values`, the menus) puts them most detailed, safest and most time-consuming first, as the strategies run from `strict` to `prototype`. Where safest and most detailed differ, safest comes first: `push=never` does the least but publishes nothing; `commit=ask` before `auto` and `off` (an approval per commit, and a committed history to go back to).

| Key | Level | Agent behaviour |
|---|---|---|
| clarify | thorough | confirm scope, edge cases and acceptance criteria before planning |
| | normal | ask once, batched, what changes the plan or result |
| | blockers | ask only when blocked (no safe default, or an ask-first item) |
| | off | never ask; decide and state the choice in the report |
| plan | full | a full plan with edge cases, failure scenarios and the checks as steps |
| | brief | a short plan (steps, risks) before code |
| | off | no written plan; start work |
| requirements | full | every functional and non-functional requirement, business rule and edge case recorded in REQUIREMENTS.md through skill project-requirements before the plan, each with acceptance criteria; the report maps each to evidence |
| | light | restate the request as a short checklist |
| | off | no requirement list |
| tasks | files | task files through skill project-tasks (`node {{agents:config-dir}}/scripts/tasks.mjs`): each names the files it touches and its test and follows that skill's task rules |
| | list | a task list for work with 3 or more steps; each item is one clearly defined job of at most ~300 changed lines with its own check and acceptance criteria, no unrelated work, no guessed requirements |
| | off | no task breakdown |
| deadline | ask | each new task starts by asking for its target completion time, then tracks it with skill estimate-deadline |
| | off | the default: a deadline only when the user asks for one |
| implement | on | write the code |
| | off | analysis and plan only; change no files |
| tests | tdd | a failing test first for each behaviour, then the code (skill tdd) |
| | first | write the change's tests first (happy paths, errors, edge cases), then the code |
| | after | the default: the code, then tests for every changed behaviour (in the project's existing test setup; a new setup is ask-first) |
| | off | write no new tests |
| test_each_task | on | the default: after each task, run the tests related to it (the changed code, its dependents and the tests that read the changed files) |
| | off | no test runs while working |
| test_end | on | one run after the last task, on the committed tree, covering what `test_scope` says |
| | off | the default: no run at the end |
| test_scope | all | the default: the end run is the whole suite |
| | related | the end run is the tests related to the whole change |
| test_gate | commit | the whole suite passes before every commit |
| | push | the whole suite passes on the exact tree before every push; nothing is pushed while it fails |
| | off | the default: no gate |
| review | strict | same, plus a re-review after every fix round, at most 2, then the main session |
| | agent | one `reviewer` pass per task, fix every finding; re-review only after a Critical/High fix, at most once (global Agents rules) |
| | sized | the default: self-review of the diff for a small low-risk change, else one `reviewer` pass as under `agent`; risky = built-in guard, security, permission, installer, migration, CI or dependency paths, or the project's `review_always` globs |
| | self | review your own diff |
| | off | no review |
| review_small | 40, 80, 150 | `sized` only: the most changed lines (added + deleted) a self-review may cover; default 80 |
| review_at | task | after each task, before its commit |
| | auto | as `flow` says (per-task: after each task; batch: once over the whole diff) |
| | end | once over the whole diff, after the last task |
| | push | once over everything not yet pushed, before the push |
| review_push | agent | the default: before a push, one `reviewer` pass over the unpushed commits that had only a self-review (the range); never a lighter review |
| | off | no review before a push |
| commit | ask | ask before each commit |
| | auto | commit at each working boundary |
| | off | never commit; leave changes uncommitted |
| push | never | never push |
| | ask | ask before every push |
| | auto | a standing instruction: push the current branch to its upstream after the checks pass |
| docs | on | update README and docs in the same change |
| | off | do not touch docs unless the task names them |
| report | full | changes, commands run, evidence per requirement, what is not verified |
| | brief | fewest words that carry every needed fact |
| ci | github-actions | keep the project's workflows working; after a push, watch CI once |
| | off | never add, edit or wait for CI; every check runs locally |
| flow | per-task | implement, the task's related tests (`test_each_task`), review, fix, commit for each task; the end run (`test_end`) after the last |
| | batch | implement all tasks, each task's related tests, the end run, one review of the whole diff, fix, commit |

## Combinations
- `tests=off` writes no tests; the runs still happen as `test_each_task`, `test_end` and `test_gate` say (existing tests).
- `test_each_task=off`: no scoped or single-test runs during the work, the per-task flow included.
- `review=off` wins over `review_at` and `review_push`.
- `push=never`: the push review runs once at the end of the work.
- A gate tied to an event that never happens (`test_gate=push` or `review_at=push` with `push=never`; `test_gate=commit` with `commit=off`) runs once at the end instead.
- `test_end=on` runs on the final tree, after the last commit when commits are allowed.
- An older `workflow.json` (with `full_suite`, `test_writing`, or `tests=scoped`, `full`, `end` or `related`) is converted to these keys by `show` and by any write; `line` reads it converted without writing. `tests=tdd` or `off` alone is read with its new meaning.

## What is enforced
Most levels are instructions to the agent. Hooks check two: the stop check skips its "uncommitted changes" reminder when `commit=off` and, when `commit=ask`, tells the agent to ask before committing; every `git push`, and every `land.mjs` run without `--no-push` and `gated-push.mjs` run without `--dry-run`, needs the user's approval: a dialog in Claude Code (none in bypassPermissions mode, where it counts as approved; refused in plan mode until the plan is approved) and OpenCode, a Codex prompt rule in Codex for `git push` and a guard refusal there for the two scripts, and a guard refusal in Copilot (ask in chat; the user runs the push). OpenCode's own rule also asks for `land.mjs --no-push` (its rules cannot leave out one flag). `push=never` and the full-suite and review gates before a push are followed by the agent, not by a hook. The size call of `review=sized` is a tool result, not the agent's guess: `node "{{agents:config-dir-home}}/scripts/workflow.mjs" review-kind [--base <ref>|--range <a>..<b>|--range <ref>] [--json] --config-dir "{{agents:config-dir-home}}"` prints `self` or `agent` with the reason (changed lines against `review_small`, risky paths); with `--range` it lists each commit and the ones the push review must cover. A change that touches only documentation (`.md`, `.mdx` and `.rst` files, none under a `.agents/project`, rules, skills, agents, commands, instructions or prompts folder, none risky; code under `docs/` is not documentation) is `self` whatever its size, reason `docs only`. It is read-only.

A level never overrides a hard rule: ask-first items, the built-in safety rules and a project's own instructions stay in force. `push=auto` covers only a normal push of the current branch to its upstream; a force push and any push or merge into main, shared or others' branches stay ask-first.

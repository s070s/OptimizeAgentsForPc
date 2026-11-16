---
name: workflow
description: "Show or set workflow leniency: questions, plan, tests, review, commit, push. /workflow"
---

# Workflow

Thirteen settings decide how much ceremony the agent adds to a task. They live in two JSON files: the user file `{{agents:config-dir}}/workflow.json` and the project file `<project root>/.agents/project/workflow.json`. Effective value = default, overridden by the user file, overridden by the project file.

The `workflow:` line printed at session start is authoritative for the session. Follow it over any remembered setting. A project file beats the user file.

## Usage

| Command | Does |
|---|---|
| `/workflow` | show effective values and where each comes from |
| `/workflow <preset>` | write a preset (`strict`, `balanced`, `fast`, `prototype`) |
| `/workflow set k=v ...` | change single keys, e.g. `set tests=tdd commit=ask` |
| `/workflow reset` | delete the user file (back to defaults) |
| add `--project` | write or reset the project file instead of the user file |

Run it with: `node "{{agents:config-dir}}/scripts/workflow.mjs" <show|preset <name>|set k=v ...|reset|line> [--project] --config-dir "{{agents:config-dir}}"`. `show --json` gives the values with their sources. A bad key or value exits 1 and writes nothing. A change applies from the next session; the current line stays as printed.

Presets: `strict` = clarify thorough, plan full, requirements full, tasks files, implement on, tests tdd, review strict, commit ask, push ask, docs on, report full. `balanced` = the defaults. `fast` = clarify blockers, plan off, requirements off, tasks off, tests scoped, review self, commit auto, push ask, docs off, report brief. `prototype` = clarify off, plan off, requirements off, tasks off, tests off, review off, commit auto, push never, docs off, report brief. A preset changes only the keys it names (`ci` and `flow` stay unless named; `balanced` names them).

## What each level means

| Key | Level | Agent behaviour |
|---|---|---|
| clarify | off | never ask; decide and state the choice in the report |
| | blockers | ask only when blocked (no safe default, or an ask-first item) |
| | normal | ask once, batched, what changes the plan or result |
| | thorough | confirm scope, edge cases and acceptance criteria before planning |
| plan | off | no written plan; start work |
| | brief | a short plan (steps, risks) before code |
| | full | a full plan with edge cases, failure scenarios and the checks as steps |
| requirements | off | no requirement list |
| | light | restate the request as a short checklist |
| | full | numbered requirements with acceptance criteria; the report maps each to evidence |
| tasks | off | no task breakdown |
| | list | a task list for work with 3 or more steps |
| | files | a task list naming the files each task touches and its test |
| implement | on | write the code |
| | off | analysis and plan only; change no files |
| tests | off | run no tests |
| | scoped | run the tests for the changed code and its dependents |
| | full | scoped tests plus the full suite once at the end |
| | tdd | failing test first, then the code; plus the full suite once at the end |
| review | off | no review |
| | self | review your own diff |
| | agent | one `reviewer` agent pass, then fix |
| | strict | `reviewer` agent, fix, re-review until it finds nothing |
| commit | off | never commit; leave changes uncommitted |
| | ask | ask before each commit |
| | auto | commit at each working boundary |
| push | never | never push |
| | ask | ask before every push |
| | auto | push after the checks pass |
| docs | off | do not touch docs unless the task names them |
| | on | update README and docs in the same change |
| report | brief | fewest words that carry every needed fact |
| | full | changes, commands run, evidence per requirement, what is not verified |
| ci | off | never add, edit or wait for CI; every check runs locally |
| | github-actions | keep the project's workflows working; after a push, watch CI once |
| flow | per-task | implement, scoped tests, review, fix, commit for each task; full suite once at the end |
| | batch | implement all tasks, scoped tests, full suite, one review of the whole diff, fix, commit |

A level never overrides a hard rule: ask-first items, the built-in safety rules and a project's own instructions stay in force. `push=auto` does not approve a force push; `commit=auto` does not approve a commit on a shared branch.

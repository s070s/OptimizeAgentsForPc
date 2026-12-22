---
name: tdd
description: "Use for test-first work: TDD, tests=tdd, red-green. Not for coverage (test-coverage)."
---

# Test-driven development

Tests come before the functionality and define what it must do. The workflow level `tests=tdd` loads this skill; you can ask for it under any other level (the default stays `tests=after`).

## Before the first test
1. Define the expected behaviour as a list of behaviours, taken from the task's requirements and acceptance criteria: the normal case, errors and edge cases included. A requirement that is missing or ambiguous is asked, not guessed (as the workflow `clarify` level allows).
2. Use the project's existing test setup and its scoped test command (find how neighbouring tests are written and run). No test setup for this code: adding one is ask-first.
3. A bug fix follows the same order: a test that reproduces the bug comes before the fix.

## Cycle, one behaviour at a time
Keep each step small: one failing test, not a batch written up front.

1. **Red**: write one test for the next behaviour; assert the exact expected result. Run it before writing any implementation, filtered to itself.
2. **Check the Red**: it must fail for the intended reason, the missing behaviour. A syntax error, a missing import, a wrong path, a test the runner never picked up or a broken setup is not Red: fix the test or setup and run again. A new function may need an empty stub so that the failure is about behaviour.
3. A test that passes at once is wrong or already covered: fix it or drop it before going on.
4. **Green**: write the smallest code that makes it pass. Run the test and the related tests.
5. **Refactor**: clean up with all tests still green (skill maintainable-code); rerun them after the cleanup. Then take the next behaviour.

## Tests are not bent to the code
- Never change a test merely to make an implementation pass. A failing test means the code is wrong until shown otherwise.
- After Red a test changes only when the requirement itself was misread; name the change and its reason in the report, then check Red again.
- Never weaken, skip or delete an assertion to get green: no `.skip` or `.only`, no disabled lint, no lowered severity.

## Proof
Record both runs for every behaviour, when they happen (a failing run cannot be produced afterwards without undoing the code):

```
RED <test name>: <first line of the failure>
GREEN <test name>: pass (<command>)
```

- The work is a task: put the lines in its done evidence (`tasks.mjs set <id> done --result`, skill project-tasks).
- Always put them in the report too, and as the only record when there is no task.

## Code a test cannot drive first
Generated files, pure configuration, visual look and the like: name each in the report as not driven by a test, with the check used instead (regenerate and compare, the tool's own validation, a screenshot).

## Runs
Scoped runs while working, as the tests rule says. The full suite runs as the `workflow:` line says (`tdd` strategy: once, after the last task).

## Gotchas
- Code first, test second: the test then describes what the code does, not what it should do. Write the test first.
- Red from a typo or a bad import proves nothing: read the failure message.
- Several tests written at once hide which one drove which code.
- Refactoring while a test is red mixes two problems: get green first.
- Not for measuring or raising coverage of existing code (skill test-coverage), nor for chasing a flaky test (skill flake-triage).

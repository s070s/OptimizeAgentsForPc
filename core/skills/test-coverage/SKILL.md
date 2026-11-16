---
name: test-coverage
description: "Measure a project's test coverage, add tests for uncovered behavior-critical code and check test quality with mutation testing. Use when asked to improve coverage, add missing tests or find weak tests."
---

Every build, test and tool run below is a heavy job: `node {{agents:config-dir}}/scripts/heavy.mjs -- <cmd>`. Output goes to
`<temp>/test-coverage/`, never into the repo.

1. Plan: `node "{{agents:test-coverage-1}}/../optimize-performance/scripts/plan.mjs" <project folder> --roles tests,coverage,mutation`.
   "install now" → run it (skill fresh-pc-setup, `-DryRun` first). "only after the user agrees" (including project
   dependencies such as a coverage package) → ask-first ({{agents:instruction-file}}), one batched question. "by hand" → tell the user.
2. Read the tech guides the plan prints before writing code. Tests must pass first.
3. Baseline: run the coverage command; record total and per-file coverage in `<temp>/test-coverage/before.md`.
4. Pick the uncovered code that matters: business rules, branches, error paths, parsing, security checks, edge cases.
   Skip generated code, trivial getters and glue; a line count is not the goal.
5. Add tests in the project's existing test setup, in its style and folders (no setup yet → ask before adding one).
   Each test asserts behavior (results, errors), not implementation; no sleeps, no network, fixed time zone and seeds.
   A test that fails on correct-looking code found a bug: skill debug-protocol.
6. Mutation run where the plan offers a tool (on the changed or critical modules first, it is slow): each surviving
   mutant shows a test that does not check enough; strengthen that test, then rerun.
7. Rerun tests and coverage. Report: before/after coverage (total and per file touched), mutation score if run, tests
   added by `path:line`, and the tools that could not run.

Rules: never lower a threshold, exclude files from coverage or skip tests to raise a number.

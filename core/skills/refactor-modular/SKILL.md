---
name: refactor-modular
description: "Refactor, dedupe or split code: DRY, single responsibility, behaviour kept."
---

# Refactor: DRY, single responsibility, modular

Changes structure only: every observable behaviour, output, error and public interface stays the same unless the owner asked otherwise.

## 1. Safety net first
- Run the tests that cover the code (the changed modules and what depends on them) and record the result. Code with no tests around it → write characterization tests in the project's existing test setup first (they pin today's behaviour, bugs included); no test setup at all → adding one is ask-first.
- Start from a clean tree (commit first, as the workflow line's `commit` allows, or note the starting commit).

## 2. Find the problems with tools, not by eye
- Duplication: `ast-grep` patterns for repeated shapes, `rg -c` for repeated literals and calls, and the stack's analyzers (skill code-health).
- Size and complexity: `tokei` per file, the linter's complexity rules; long functions, deep nesting (more than 2 levels), long parameter lists.
- Responsibility: a file or function whose description needs "and" (parses and validates and saves), a module imported for one small part, a change that always touches the same set of files together, global state shared across modules.
- List each finding with `path:line` and the smell before changing anything.

## 3. Plan the target
- One responsibility per function and per module; name each by what it does.
- One source per rule, constant and piece of knowledge; callers depend on it instead of copying it.
- Abstract only on a second real use; three similar lines that differ in meaning are not duplication.
- Small interfaces between modules: pass data in, return results; no reaching into another module's internals; dependencies point one way (no cycles).
- Keep the project's existing structure, naming and idioms; follow its conventions for where new modules go.

## 4. Change in small steps
One mechanical move per step: extract function, extract module, move, rename (every reference updated with `rg -F` or ast-grep, docs included), replace duplicate with call, inline, introduce parameter object, split file. After each step: build and the covering tests green, then commit as the workflow line's `commit` allows (one refactor kind per commit, message in the repo's style). A failing step is undone, not patched forward.

## 5. Finish
- Diff review: no behaviour change (same outputs, errors, logs, public signatures), no dead code left, no new dependency, no unrelated reformatting.
- Run the formatter and linter on the changed files and the full covering test set.
- Report: findings fixed (`path:line` before → after), what was left and why (for example no second use yet), test result.

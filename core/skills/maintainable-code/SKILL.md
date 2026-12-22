---
name: maintainable-code
description: "Refactor, dedupe, split, clean up code; cut tech debt; design lasting code."
---

# Maintainable code

Pick the part: changing code that exists (cleanup, refactor, dedupe, split, technical debt) → "Existing code"; writing new code that has to last → "New code", after step 1 of "Existing code" when it goes into an existing repo. Restructuring keeps every observable behaviour, output, error and public interface the same unless the owner asked otherwise. The always-on Code rules apply throughout.

## Existing code
### 0. Read before changing
- Read `.agents/project/CONVENTIONS.md` and `ARCHITECTURE.md`; none and the repo is new to you → skill project-conventions. Read the neighbouring files of each file to change.
- Follow their naming, coding standards and architectural patterns: a new or moved name, file or module looks like its neighbours.
- Respect the work of earlier developers: before removing or reshaping something odd, find why it is there (`git log -L`, `git blame`, its tests); a reason that still holds stays.
- Prefer consistency over a new pattern: reuse the existing helper, error handling and layering. Never swap an existing pattern for a preferred one; when the pattern itself is the problem, report it and ask.

### 1. Safety net first
- Run the tests that cover the code (the changed modules and what depends on them) and record the result. Code with no tests around it → write characterization tests in the project's existing test setup first (they pin today's behaviour, bugs included); no test setup at all → adding one is ask-first.
- Start from a clean tree (commit first, as the workflow line's `commit` allows, or note the starting commit).

### 2. Find the problems with tools, not by eye
- Duplication: `ast-grep` patterns for repeated shapes, `rg -c` for repeated literals and calls, and the stack's analyzers (skill code-health).
- Size and complexity: `tokei` per file, the linter's complexity rules; long functions, deep nesting (more than 2 levels), long parameter lists.
- Responsibility: a file or function whose description needs "and" (parses and validates and saves), a module imported for one small part, a change that always touches the same set of files together, global state shared across modules.
- Unnecessary abstractions and dead weight (search for callers and implementers): an interface or base class with one implementation, a wrapper that only forwards, an option or parameter nobody varies, code nobody calls.
- List each finding with `path:line` and the smell before changing anything.

### 3. Plan the target
- One responsibility per function and per module; name each by what it does.
- One source per rule, constant and piece of knowledge; callers depend on it instead of copying it.
- Abstract only on a second real use; three similar lines that differ in meaning are not duplication. An abstraction that does not earn its place is inlined.
- Small interfaces between modules: pass data in, return results; no reaching into another module's internals; dependencies point one way (no cycles).
- Keep the project's existing structure, naming and idioms; follow its conventions for where new modules go.

### 4. Change in small steps
One mechanical move per step: extract function, extract module, move, rename (every reference updated with `rg -F` or ast-grep, docs included), replace duplicate with call, inline, introduce parameter object, split file. After each step: build and the covering tests green, then commit as the workflow line's `commit` allows (one refactor kind per commit, message in the repo's style). A failing step is undone, not patched forward.

### 5. Finish
- Diff review: no behaviour change (same outputs, errors, logs, public signatures), no dead code left, no new dependency, no unrelated reformatting.
- Run the formatter and linter on the changed files and the full covering test set.
- Report: findings fixed (`path:line` before → after), what was left and why (for example no second use yet), test result.

## New code
Check the design before writing and the diff after it.
1. Easy to maintain, extend and evolve: name the module that owns the feature and fit the existing architecture; a likely next change should touch one place. Public interfaces stay as small as the callers need, and their behaviour is tested.
2. Little technical debt and complexity: the smallest design that meets the stated need; reuse what the repo, the standard library or an installed dependency already does before adding code or a dependency (ask-first).
3. Simplicity, modularity, separation of concerns: input and output (UI, files, network, database) apart from the decisions, so the logic is testable without them; one responsibility per module; dependencies point one way.
4. Scalability, performance, resources: note the stated load and data growth, then choose data structures and algorithms for it; no unbounded memory, query or retry; close what you open. A speed problem or target → skill optimize-performance.
5. No short-term fix with a long-term cost: fix the root cause, not the symptom (no copied block, hard-coded special case or swallowed error). A workaround that cannot be avoided gets a comment with its reason and when to remove it, and a line in the report.

Long term is not speculative: an abstraction still needs a second real use, and a scalability or performance step needs a stated or measured need.

## Gotchas
- A "cleanup" that changes an error message, log line or default is a behaviour change: ask first.
- A new pattern beside the old one leaves two to maintain.
- Code that looks dead may be reached by name (reflection, config, routes, scripts): search for the string too.

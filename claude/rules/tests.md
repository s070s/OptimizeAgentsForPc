---
paths:
  - "**/*.test.*"
  - "**/*.spec.*"
  - "**/*Tests.cs"
  - "**/*Test.cs"
  - "**/test/**"
  - "**/tests/**"
  - "**/__tests__/**"
  - "**/*.Tests/**"
  - "**/vitest.config.*"
  - "**/jest.config.*"
  - "**/playwright.config.*"
---

## Tests
- Scope every run to the changed code and what depends on it: the runner's related/changed mode when it has one, else the test files/packages that reference the changed modules (find references with `rg`/ast-grep); monorepo: the affected package or the workspace filter (`--filter`, `affected`, `-p`), never the root all-packages task; quiet reporter, never `--watch`; failures → rerun only those. A project task that runs everything is no reason to run everything: pass scoping args or call the runner directly. Intermediate commits need only these green.
- A failing test means the code is wrong until shown otherwise: change its expectation only when the task intentionally changed that behavior. A failure you cannot tie to your diff → verify it on HEAD first (CI log via `gh run view <id> --log-failed`, else a `<temp>` worktree of HEAD); pre-existing and outside the task → report, don't fix.
- Full suite: only when I ask, or when dependents cannot be enumerated (dependency upgrade, build/test config, global test setup); at most once per task, in the background while you continue, never interrupted; store its duration in project memory.

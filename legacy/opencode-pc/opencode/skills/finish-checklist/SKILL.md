---
name: finish-checklist
description: "Final checks before reporting: re-read the request, formatter and linter, build, scoped tests, live-check, stop processes, commit, delete wip. Use at the end of every task."
---

"Tests" = the rules-tests skill: load it before running tests.
6. Finish: re-read the original request and confirm every part is done. The checks that cover what changed, scaled to the change (text or docs only → formatter only; one module → build and its tests; runtime behavior → live-check), all run in this session: formatter/linter `--fix` on changed files, build, scoped tests (Tests), live-check when runtime behavior changed (web: Playwright MCP, `browser-gate.mjs` or a Playwright test; Lighthouse only when I ask or the task is page performance; desktop: terminator MCP); fix new errors/warnings (compiler, debugger, output, node/config); stop every process this session started (servers, watchers, test runners, browsers); every issue found during the work (caused by it or not) is fixed and re-checked, so the report has no issues or follow-up list; commit (Git); delete the `wip` memory; report. Done/passed means this session's tool output showed it (a `heavy.mjs --cache` hit names the tree and time of the pass it reprints: it counts as run; report it as cached); a check you could not run → name it and why, never report it as passed.

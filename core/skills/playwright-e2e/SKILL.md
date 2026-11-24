---
name: playwright-e2e
description: "Run and write Playwright E2E tests and live-check web apps through the Playwright MCP. Use when web runtime behavior changed."
---

Input pacing (own app vs internet site) → skill automation-pacing: read it before the first browser action. Browser profiles: TEMP and TMP = <temp>/browser-profiles for every run, every browser and context closed in finally, MCP browser_close when done; never kill a browser by name.
  - Web: E2E with Playwright per project (`@playwright/test` dev dependency → ask; `npx playwright install chromium`): `node {{agents:config-dir}}/scripts/heavy.mjs --gate -- env TEMP="<temp>/browser-profiles" TMP="<temp>/browser-profiles" npx playwright test --reporter=dot` (the override sits inside the job, so heavy.mjs keeps its own locks and logs in the real temp folder; `env` runs in heavy.mjs's Git Bash, from any client shell) (`-g '<name>'`, `--project=chromium`, `--workers=` the heavy slots of `rules/machine.md`), failures → `--last-failed --reporter=line`; `webServer` with `reuseExistingServer: true` in the config is the one allowed server start; never `--headed`, `--ui`, `show-report`. Live-check via Playwright MCP: `browser_navigate` → `browser_snapshot` (accessibility tree) not screenshots; `browser_console_messages`/`browser_network_requests` for errors; `browser_close` when done.

## Self-test pages in one command (browser-gate)
A page with an in-browser self-test runs without the MCP (no leftover page, no `.playwright-mcp` folder): `node {{agents:config-dir}}/scripts/browser-gate.mjs --url <url> --ready "<js expr>" --run "<js expr, may return a promise>" [--summary "<js fn(results) -> {total,pass,failures:[{name,detail}]}>"] [--viewport 1280x720] [--timeout <seconds, default 60>]`. Run it under heavy.mjs ({{agents:background-mode}}) and read only the summary: one JSON line (`ok`, `total`, `pass`, `failures`, `pageErrors`, `pageErrorCount`; on a failed stage `stage` and `error`), exit 0 only when everything passed. Uncaught page errors are listed and counted but do not fail the gate: the self-test result decides. Without `--summary` the run result must be an array of `{name, pass, detail}`. Dialogs are accepted; headless Chromium with TEMP/TMP in `<temp>/browser-profiles`, closed in finally (timeout and Ctrl+C included). It uses an installed Playwright (current folder, `npm root -g`, or the npx cache) and installs nothing; `PLAYWRIGHT_CORE` (or `PLAYWRIGHT_CORE_DIR`) names the playwright-core folder explicitly.
Example (the page is served by the project's preview server):
```
node {{agents:config-dir}}/scripts/heavy.mjs -- node {{agents:config-dir}}/scripts/browser-gate.mjs \
  --url "<preview url>" --ready "<js expr>" --run "<js expr>" --timeout <seconds>
```
The default 60 s timeout stops a long self-test: set `--timeout` above the measured run. Project examples: `adapters/<project>.md`.

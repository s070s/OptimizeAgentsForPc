---
name: playwright-e2e
description: "Run and write Playwright E2E tests and live-check web apps through the Playwright MCP. Use when web runtime behavior changed."
---

Input pacing (own app vs internet site) → skill automation-pacing: read it before the first browser action. Browser profiles: TEMP and TMP = <temp>/browser-profiles for every run, every browser and context closed in finally, MCP browser_close when done; never kill a browser by name.
  - Web: E2E with Playwright per project (`@playwright/test` dev dependency → ask; `npx playwright install chromium`): `TEMP="<temp>/browser-profiles" TMP="$TEMP" node ~/.claude/scripts/heavy.mjs -- npx playwright test --reporter=dot` (`-g '<name>'`, `--project=chromium`, `--workers=` the heavy slots of `rules/machine.md`), failures → `--last-failed --reporter=line`; `webServer` with `reuseExistingServer: true` in the config is the one allowed server start; never `--headed`, `--ui`, `show-report`. Live-check via Playwright MCP: `browser_navigate` → `browser_snapshot` (accessibility tree) not screenshots; `browser_console_messages`/`browser_network_requests` for errors; `browser_close` when done.

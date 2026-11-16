# OptimizeAgentsForPc

One source for the global agent set-up of Claude Code, OpenCode 2, GitHub Copilot and OpenAI Codex on Windows. `install.ps1` installs one client or any selection.

- No CI: the test suite is the only check. Run it after every change under `core/`, `clients/`, `tools/`, `installer/`, `install.ps1`, `sync.ps1` or `legacy/`: `node --test "tests/**/*.test.mjs"` (golden render check) and `node <your client's config dir>/scripts/heavy.mjs --cache -- node tools/test.mjs` (renders each client into its git-ignored `legacy/<client>-pc/<tree>/` folder, then runs the two legacy suites one after the other; a folder argument to `node --test` fails on Node 24 and later). Commit first so `--cache` can reuse a pass.
- Installed trees are built, never edited in place: `node tools/render.mjs <client> <output folder>` copies `core/` and `clients/<client>/files/` (the client's files win) and fills each `{{agents:<slot>}}` marker from `clients/<client>/phrases.json`. Edit the sources; `legacy/<client>-pc/<tree>/` is overwritten by every test run.
- Every bug found in a guard gets a case in the pre-bash cases file (or the matching test) in the same change; the suite, not an agent re-review, is the regression check.
- Isolation: an installed client tree names only its own config dir and its own temp folder (`%TEMP%\claude`, `%TEMP%\opencode`, `%TEMP%\copilot`, `%TEMP%\codex`). Never make one client read or write another client's folders.
- Client facts (paths, hook payloads, permission formats) come from the client's docs or a probe of the installed version, recorded with source and date in `docs/CLIENT-FACTS.md` before code relies on them. Never run a client against the real config dir from a test: use a scratch home.
- `legacy/claude-pc/` and `legacy/opencode-pc/` hold the two merged repos with their full history; they shrink as files move into `core/` and `clients/` and are removed when the move is complete.
- No secrets, `rules/machine.md`, `pc-profile.json`, `.claude.json`, `auth.json` or `*.bak-*` in the repo. No AI attribution in commits.

# OpenCode set-up for Windows

One source of truth for the global OpenCode configuration (`%USERPROFILE%\.config\opencode`): rules, skills, agents, commands, guard plugin, permissions, MCP servers. Versioned here, applied to any PC with one script. It is the OpenCode counterpart of the Claude Code repo `OptimizeClaudeForPc`: everything that has an OpenCode equivalent is translated, what has none is listed under "Not translated" with the reason and the closest substitute. Both repos can be installed on the same PC (see "Next to Claude Code").

Target: **OpenCode 2** as OpenCode Desktop ships it (2.0.29, winget `Anomaly.OpenCode.Desktop`, with its own bundled CLI). The npm package `opencode-ai` is the older 1.x line, which rejects this config; `docs/OPENCODE-FACTS.md` lists every fact the repo relies on, each with its source.

## Layout

| path | what it is |
|---|---|
| `opencode/` | the config tree as it runs: `AGENTS.md` (global rules), `opencode.json` (permissions, MCP servers, instructions; no model, no secrets, no shell path; the config-dir path as the `<CFG>`/`<CFGW>` tokens), `opencode.meta.json` (names of the secret values left out), `env.json`, `agents/`, `commands/`, `plugins/`, `skills/`, `hooks/`, `scripts/` |
| `opencode/plugins/guards.js` | the one plugin file OpenCode loads (`{ id, setup }`); it only hands OpenCode's plugin context to `hooks/guard-core.mjs` |
| `opencode/hooks/guard-core.mjs` | registers the hooks, turns OpenCode tool calls and events into the JSON the guard scripts read, runs them, and turns their answer into a thrown error, a permission dialog, a system-prompt note or a follow-up message |
| `opencode/hooks/cc/*.js` | the guard scripts, the same decision code the Claude Code hooks use: `pre-bash.js` (shell commands), `pre-edit-write.js` (lockfiles, secret and generated files, silenced checks), `post-edit-write.js` (eslint/biome/ruff fixes, PSScriptAnalyzer findings), `session-start.js`, `user-prompt-submit.js`, `stop.js`, `sweep.js`, `lib.js` |
| `opencode/agents/` | `searcher`, `implementer`, `reviewer` (subagents; tools by permission rules; model and effort per PC, see below) |
| `opencode/commands/` | `/orient`, `/finish`, `/deadline` |
| `opencode/skills/` | 42 skills (the Claude skills with tool names translated, plus `rules-csharp`, `rules-powershell`, `rules-justfile`, `rules-tests`); `fresh-pc-setup/inventory.json` is the toolkit inventory (~390 tools, 3 MCP servers in 34 groups) |
| `opencode/scripts/` | `heavy.mjs` (CPU-heavy jobs: heavy slots, calm PC, below-normal priority, logs in `%TEMP%\claude\logs`, `--cache`), `land.mjs`, `merge-keep-both.mjs`, `browser-gate.mjs` |
| `bootstrap.ps1` | new or existing PC: reads the hardware, installs the toolkit and OpenCode Desktop, copies the tree, merges `opencode.json` (and moves an OpenCode 1 config to the 2.x keys); prints the steps only a person can do |
| `sync.ps1` | source PC: copies the live config dir back into `opencode/`, so `git status` shows the drift |
| `docs/OPENCODE-FACTS.md` | what the repo knows about OpenCode 2.0.29, with the source of each fact |
| `tests/` | `node --test "tests/*.test.mjs"` (local only: the repo has no CI): guard decisions through the plugin wrapper, the guard scripts, `heavy.mjs`, a scratch-folder bootstrap and sync, the skill scripts, static checks of the JSON, agents, commands, skills and inventory |
| `AGENTS.md` | rules for working on this repo itself |

## New PC, step by step

Windows 10 or 11 with `winget`. A normal user account is enough; only some optional tools (Docker Desktop, PostgreSQL, MySQL) ask for admin.

1. **Install the prerequisites.** Open Windows PowerShell (Start, type `powershell`) and run:

   ```powershell
   winget install -e --accept-package-agreements --accept-source-agreements Git.Git Microsoft.PowerShell GitHub.cli Anomaly.OpenCode.Desktop
   ```

   Node.js is not needed up front: the toolkit in step 5 installs it through `mise`, and the guard plugin starts its scripts with it. Do not install `opencode-ai` from npm: that is OpenCode 1, which rejects this config.

2. **Close that window and open a new one** with PowerShell 7 (Start, type `pwsh`), so the new programs are on PATH. Check: `git --version` and `gh --version` print a version.

3. **Sign in to GitHub** (the repo is private): `gh auth login` (GitHub.com, HTTPS, log in with a web browser), then `gh auth setup-git`, so `git clone` and `git push` use that login.

4. **Sign in to a model provider:** open OpenCode Desktop and connect your provider there. The sign-in is stored in OpenCode's own data folder (`%USERPROFILE%\.local\share\opencode`), never in this repo. Note the model ids you want, for example `anthropic/claude-sonnet-5-5`.

5. **Get the repo, preview, apply:**

   ```powershell
   cd $HOME
   gh repo clone s070s/OptimizeOpenCodeForPC
   cd OptimizeOpenCodeForPC
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -Model <provider/model> -AgentModel searcher=<provider/cheap-model>#low,implementer=<provider/mid-model>#medium,reviewer=<provider/strongest-model>#high
   ```

   The dry run changes nothing and lists what would be installed and written. The real run takes from a few minutes (essentials) to an hour or more (everything). `-Model` and `-AgentModel` are optional: without them the step list at the end tells you to choose the models yourself (providers differ per PC, so the repo never carries one). Give the agents different tiers: a cheap fast model for `searcher`, a mid one for `implementer`, your strongest for `reviewer`; `#low`, `#medium`, `#high` is the reasoning effort (the provider's variant).

6. **Do the printed "steps only you can do"**, at the end of the output. Always: quit OpenCode completely (the desktop app from its tray icon, and every terminal running `opencode`) and start it again, because OpenCode reads its config only at start. Sometimes: `GITHUB_MCP_TOKEN` for the github MCP server, an optional antivirus exclusion for `%TEMP%\claude` and the toolchain folders.

7. **Check:** in OpenCode Desktop, the agent picker shows `searcher`, `implementer` and `reviewer`; a `find . -name x` request is refused with "hook pre-bash: find is blocked"; `Get-Content $HOME\.config\opencode\rules\machine.md` shows this PC's hardware and heavy-job slots.

### What step 5 asks

It asks what to install: `1` everything (many GB; Docker Desktop, PostgreSQL, MySQL and others ask for admin), `2` essentials only (the default), or `3` essentials plus the groups you pick from a numbered list (single tool names work too). Without a console, choose with parameters instead: `-Set All`, `-Set Essentials`, or `-Optional python,hyperfine,unity` (group or item names from `inventory.json`; the MCP servers `playwright`, `microsoft-docs` and `github` by their name). A chosen group or tool brings the runtime it needs (`needs`). A non-interactive run without either reuses the PC's last choice, else installs the essentials only. Items left out are never uninstalled. MCP servers are written into `opencode.json` switched off (`"disabled": true`): every enabled server is a process in every session; turn one on in the project that needs it.

`-SkipToolkit` and `-SkipOpenCode` (old name `-SkipCli`) skip the toolkit and the OpenCode Desktop install (config files are still applied).

### Updating a PC that already has it

```powershell
cd $HOME\OptimizeOpenCodeForPC
git pull
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1
```

Then quit and start OpenCode again as in step 6.

Re-running is safe: identical files are skipped, changed files are backed up as `<file>.bak-<timestamp>`, files that exist only on the PC stay. A file an earlier run installed that the repo has since removed (for example a deleted skill) is moved to such a backup, unless you changed it on this PC; `repo-files.json` in the config dir records what was installed.

`opencode.json` is merged, not replaced. The PC's own keys stay (`model`, `providers`, `agents.*.model`, `shell`, anything else of yours); the repo wins for each key it defines; in `permissions` the repo's rules come first and the PC's own after them (OpenCode uses the last matching rule), and for an action and resource both have a rule for, the repo's rule is kept; MCP servers of your own stay and so does your on/off choice for a server you already have. A config an OpenCode 1 set-up wrote is moved to the 2.x names on the way: `autoupdate` → `update`, `permission` → `permissions` rules (`bash` → `shell`, `task` → `subagent`, `write`/`patch` → `edit`), each `agent.<name>.model` and `variant` → `agents.<name>.model` as `provider/model#variant`, a flat `mcp` map → `mcp.servers` with `enabled` → `disabled`. `shell` is set to this PC's Git Bash unless the PC chose another shell (OpenCode's own default on Windows is Windows PowerShell 5.1, which the rules and the guard do not expect). A file with comments (JSONC syntax in `opencode.json`) is left alone and reported: rewriting it would drop the comments. An `opencode.jsonc` next to it is merged by OpenCode itself.

`sync.ps1` refuses to run while repo files are newer than the live copy or missing from it (changes pulled but not yet applied with `bootstrap.ps1`), so it never reverts them; `-Force` overrides, `-DryRun` lists every file it would copy into the repo or delete from it. Inventory MCP servers this PC did not choose keep their repo entries.

## Next to Claude Code

Both set-ups can live on one PC; `OptimizeClaudeForPc` installs into `~/.claude`, this repo into `~/.config/opencode`, and neither writes into the other's folder.

- **Order:** either order works. Run the toolkit once: the two inventories install the same tools, so the second bootstrap can take `-SkipToolkit`.
- **Shared on purpose:** `%TEMP%\claude` (heavy-job slots, logs, `--cache` results, browser profiles, the sweep). Both `heavy.mjs` copies use the same lock format, so the heavy-job budget is PC-wide across both tools.
- **Rules:** OpenCode 2 reads `AGENTS.md` only, never `~/.claude/CLAUDE.md`, so Claude Code's rules do not load in OpenCode.
- **Skills:** OpenCode 2 also reads `~/.claude/skills`. A skill both repos have (the same 38 names) loads once, from this repo's copy in `~/.config/opencode/skills`; a skill that only Claude Code has (from a Claude plugin you added yourself, for example) also shows up in OpenCode. No setting turns that scan off in OpenCode 2 (`OPENCODE_DISABLE_CLAUDE_CODE` was OpenCode 1's).
- **Node:** both guard sets start `node` from PATH; the toolkit's `mise` Node serves both.

## Fitted to each PC

Nothing about the source PC's hardware is copied. `bootstrap.ps1` reads the PC it runs on (Windows version, CPU cores and threads, RAM, drive types, antivirus, pwsh version, Git Bash path) and writes:

- `rules/machine.md` in the config dir: those facts for the agent, the heavy-job limit (one per 3 CPU threads, at least 1), the free-RAM floor (RAM / 8, at least 2 GB) and the optional groups and items chosen; `opencode.json` `instructions` loads it;
- `pc-profile.json`: the same values and your install choice (read by the guard scripts, `heavy.mjs` and `setup.ps1`);
- `opencode.json` `shell`: this PC's Git Bash.

Run it again after a hardware change. OpenCode has no setting that caps concurrent subagents, so the heavy-slot limit is a rule in `AGENTS.md`, not a setting.

## Settings

`opencode/AGENTS.md` starts with two settings: `ci=off` (default; never add, edit or wait for CI workflows, checks run locally) or `ci=github-actions`, and `flow=per-task` (default; implement, test, review and commit each task before the next) or `flow=batch` (implement everything, then each task's tests, the full suite and one review). Change the default there, or override it in one project with a line like `Settings: ci=github-actions` in that project's `AGENTS.md`.

## How the Claude Code hooks became a plugin

OpenCode 2 has no hook processes; it has plugins that run inside its own process. `opencode/plugins/guards.js` is such a plugin. It does not rewrite the guard logic: it starts the same scripts the Claude Code hooks are (`opencode/hooks/cc/*.js`, in Node, found on PATH because OpenCode's own `process.execPath` is `opencode-cli.exe`), hands them the JSON payload they already read, and translates the answer.

| Claude Code hook | OpenCode 2 hook or event | What happens |
|---|---|---|
| `PreToolUse` Bash, PowerShell: `pre-bash.js`, `sweep.js --quick` | `tool` `execute.before` for `shell` | a block (exit code 2) becomes a thrown error that OpenCode shows to the model; an ask becomes OpenCode's own permission dialog (the `permission` `evaluate` hook of the same call raises its effect to `ask`, with the guard's reason) |
| `PreToolUse` Edit, Write: `pre-edit-write.js` | `tool` `execute.before` for `edit`, `write`, `patch` | a block is a thrown error; every file of a patch is checked |
| `PostToolUse` Edit, Write: `post-edit-write.js` | `tool` `execute.after` | a failing fixer or a finding is added to the tool's result |
| `SessionStart`: `session-start.js`, `sweep.js --report` | `session` `context` (first request of a user-facing agent); once at plugin load (sweep) | time, git status, git log and the task list are added to the system prompt (only text that stays the same all session goes there, so the provider's prompt cache holds); a compaction request gets the wip note (`session` `compaction`) |
| `UserPromptSubmit`: `user-prompt-submit.js` | `session` `prompt` | the time and the session's elapsed time (and busy orphans) are stored in the user message's metadata and added to that message in every request (`session` `context`), so the chat never shows it and older messages never change |
| `Stop`: `stop.js` | event `session.execution.succeeded` | a refusal (wip memory exists, uncommitted changes since the session started, AI attribution on HEAD) is sent once as a follow-up message (`ctx.session.synthetic`) in the same session, so a plan session stays in plan; a closing question, the second finish, and a turn that did not succeed (stopped, failed) pass |
| `SessionEnd`: `sweep.js` | the plugin's cleanup | the sweep of leftover test browsers runs when OpenCode unloads the plugin |
| `settings.json` `env` | `shell` `create.before` | `env.json` is added to the environment of every shell command |

Every internal failure fails open (logged to `%TEMP%\claude\hooks.log`), like the Claude hooks. Scripts run as asynchronous child processes, so a slow one never blocks OpenCode. The plan agent maps to the plan mode of the scripts (they refuse the ask-first commands); every other agent maps to the default mode, where `pre-bash.js` answers `ask` and the guard turns that into OpenCode's dialog, whatever form the command has (`bash -c "…"`, `xargs rm`, `env X=1 rm …` included). If `node` is not on PATH no guard can run: the system prompt then says `guards inactive`.

## Permissions

- OpenCode's permission dialog is the confirmation for `git push`, branch deletes, `gh pr merge`, `mise use`, package installs (`npm`, `pnpm`, `yarn`, `bun`, `pip`, `uv`), `rm` and `Remove-Item` with their aliases, and the commands that run other commands from a read-only tool (`fd -x`, `rg --pre`, `git diff --output`): the guard asks for every form `pre-bash.js` asks about; the `ask` rules in `opencode.json` ask for the plain forms on their own too, as the backstop when no guard runs. `opencode run --auto` approves every `ask`, which is the Bypass mode of the rules; anything explicitly `deny` stays denied. `pre-bash.js` keeps the other blocks (find, recursive grep, stash, reset, dev servers, shell writes into the repo, ...).
- `deny`: `git checkout -- *`, `git clean`, `git reset --hard*`, and reading `.env`, `.env.*`, `.envrc`, `mise.local.toml` (`.env.example` stays readable).
- The plan agent (Tab switches between `build` and `plan`) edits no file and the guard refuses the ask-first commands. `opencode.json` has no top-level `edit` rule on purpose: the build agent allows edits by default, and a top-level edit allow-all would come after the plan agent's own edit deny (the last match wins) and let it edit.
- The `pre-bash` guard reads command text, so it guards against mistakes, not against a command built to slip past it; it fails closed where it can (text nested too deep, a command over 64 KB). Git's own state and the dialog for `git push` are the backstop.

## Changing the configuration

1. Edit a file under `opencode/` (then `bootstrap.ps1` applies it here) or under `~/.config/opencode` directly (then step 2). `opencode/` is the only source of the rules.
2. `pwsh -NoProfile -NonInteractive -File .\sync.ps1`, review `git status` (new untracked files) and `git diff`, commit.
3. Other PCs: `git pull`, then `bootstrap.ps1`.

After changing anything under `opencode/hooks/`, `opencode/plugins/`, `opencode/scripts/`, `bootstrap.ps1`, `sync.ps1` or `opencode/skills/fresh-pc-setup/`, run `node --test "tests/*.test.mjs"` (several minutes; through `heavy.mjs`). Every bug found in a guard gets a case in `tests/pre-bash.cases.json` (or the matching `tests/*.test.mjs`).

## Never in the repo

OpenCode's data folder (`auth.json`, `mcp-auth.json`, the session database, logs), `service.json` (the background server's password), `package.json`/`bun.lock` and `node_modules` that OpenCode creates in the config dir, `projects/` (the memory folder), `*.bak-*`, `rules/machine.md`, `pc-profile.json`, `repo-files.json`, the per-PC keys of `opencode.json` (`model`, `small_model`, `provider`, `providers`, `enabled_providers`, `disabled_providers`, `username`, `shell`, each agent's `model` and `variant`), secret files (`.env`, `.env.*`, `.envrc`, `mise.local.toml`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `settings.local.json`; the root `.gitignore` ignores them too), and any `mcp.servers.*.headers`/`mcp.servers.*.environment` or `env.json` value whose name (KEY, TOKEN, SECRET, PASSWORD, PAT, CRED, AUTH, COOKIE, SESSION, DSN, CONN ...) or value (`Bearer`/`Basic`, a URL with user:password@, a known token prefix, a JWT, one 32+ character word) looks secret; a `{env:NAME}` reference is not a secret and stays (`opencode.meta.json` lists the names to set again).

## Not translated

| Claude Code feature | Why OpenCode 2 has no equivalent | Closest substitute here |
|---|---|---|
| Claude Code's default mode asking before shell commands outside the allow list and before edits | OpenCode's built-in default allows shell commands and edits; `opencode.json` starts with a `shell` allow-all (so only the listed `ask` and `deny` rules and the guard stop a command) and has no top-level `edit` rule | a PC that wants Claude's stricter default adds its own rules to its `opencode.json` for actions and resources the repo has no rule for (for example `{ "action": "edit", "resource": "*", "effect": "ask" }`): bootstrap keeps them after the repo's |
| `PermissionRequest` hook and the permission modes (Bypass, Plan, the `mode bypassPermissions` prompt line) | there is no permission-mode concept a plugin can read | `opencode run --auto` for Bypass, the `plan` agent for Plan, the guard's dialogs and the `ask` rules; the rules say an auto-approved run or an answered dialog is the approval; the prompt line is not printed |
| `Stop` hook that blocks the stop | OpenCode cannot hold a session open | the same checks run when a turn succeeds and a refusal is sent as one follow-up message |
| `SessionEnd` hook | there is no session-end event | the plugin's cleanup (OpenCode unloads it) runs the sweep; a long-lived OpenCode sweeps later |
| Path-scoped rules (`rules/*.md` with `paths:`) | `instructions` globs load always, not by file | skills `rules-csharp`, `rules-powershell`, `rules-justfile`, `rules-tests`, loaded on demand by the `skill` tool (`AGENTS.md` says when); `rules/machine.md` loads through `instructions` |
| `settings.json` `env` | no `env` key in the config | `env.json` through the shell `create.before` hook: shell commands only, not OpenCode itself |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | no concurrency cap | the heavy-slot rule in `AGENTS.md` |
| `BASH_MAX_TIMEOUT_MS`, `USE_BUILTIN_RIPGREP`, `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | Claude Code settings | none needed |
| `attribution` / `includeCoAuthoredBy` (no AI trailer in commits) | no such setting | the `AGENTS.md` Git rule plus the stop guard, which flags a session commit with an attribution trailer (also `opencode`) |
| `model`, `effortLevel`, `outputStyle`, `modelSettings`, `tui`, `agentPushNotifEnabled`, `skipWorkflowUsageWarning` | per PC or Claude-only | `bootstrap.ps1 -Model/-AgentModel`, the desktop's model picker, `#variant` on a model |
| Agent `model: sonnet/opus/haiku` and `effort` | providers differ per PC | the agents carry a comment; `agents.<name>.model` in `opencode.json` sets `provider/model#variant` per PC (`-AgentModel` writes it) |
| Agent `tools:` allowlists | agents have permission rules, not tool lists | `permissions:` in the agent file (`edit`, `shell`, `subagent`, `webfetch`, `websearch` denied as the role needs) |
| Claude plugins (16 in the inventory): playwright, github, microsoft-docs | OpenCode has MCP servers, not Claude plugins | the three become `mcp.servers` entries (off by default) |
| Claude plugins: superpowers, feature-dev, skill-creator, plugin-dev, mcp-apps, mcp-server-dev, mcp-tunnels, preset-cli-skills, frontend-design, superdesign, modern-web-guidance, playground, unity | they are bundles of Claude Code skills, agents, commands and hooks | not installed; OpenCode also reads `~/.claude/skills`, so a skill such a plugin put there shows up |
| Plugin marketplaces (`claude plugin install`, `known_marketplaces.json`) and `plugins.json` | no marketplace for Claude plugins | `plugins/guards.js`; `opencode plugin add <package>` for OpenCode plugins |
| Project memory (`MEMORY.md`, `wip.md` in Claude's project folder) | OpenCode has no memory | a folder convention: `~/.config/opencode/projects/<project slug>/memory/wip.md`; the stop guard reads it; it is not loaded automatically |
| `${CLAUDE_SKILL_DIR}` in skills | no skill-folder variable | the skills carry the absolute path `$HOME/.config/opencode/skills/<skill>` |
| `PowerShell` tool | OpenCode has one shell tool | Git Bash as `shell`; PowerShell through `pwsh -NoProfile -NonInteractive -Command` (`rules-powershell`); `pre-bash.js` still knows the PowerShell dialect (set `OPENCODE_GUARDS_DIALECT=powershell` if `shell` is ever PowerShell) |
| `NotebookEdit`, `ExitPlanMode`, `ToolSearch` | no such tools | none needed; `AskUserQuestion` is the `question` tool |
| `Agent` tool options `model`, `effort`, `isolation`, `run_in_background`, `SendMessage` to a running helper | the `subagent` tool names an agent only | the agent files; a fresh helper in the same worktree instead of a message |
| Workflow tool and its script template (`worktree-item-pipeline/scripts/item-pipeline.js`) | no Workflow tool | the skill's briefs, one `subagent` call per implementer, reviewer and integrator |
| `.claude/launch.json` and the preview tools (`preview_start`) | no server manager | dev servers are refused by `pre-bash.js`; you start one in your own terminal; `serve-static.mjs` and Playwright `webServer` remain |
| Artifact tool, Claude Desktop browser, Claude in Chrome | Claude apps | Markdown files, Playwright MCP, `browser-gate.mjs` |
| Usage tool (`mcp__ccd_session_mgmt__get_usage`), session tools of the desktop app | Claude Desktop | `opencode stats` (no plan limits) |
| `hooks/cc/permission-request.js`; tests `permission-modes`, `replay-pre-bash.mjs` (replays Claude Code transcripts), the `item-pipeline.js` tests, the `plugins.json` and Claude plugin tests | they test what is not translated | replaced by `tests/guard-core.test.mjs`, `tests/modes.test.mjs` and the OpenCode bootstrap/sync tests |
| Claude `skills/*/evals` run by subagents | graded by Claude | the evals files are kept as scenarios; they are not run by any test |

The adapters in the skills (`adapters/cyberjank.md`, `adapters/restoria.md`, ...) are project facts of the owner and were copied unchanged; some still name `~/.claude/plans/` and `.claude/project-profile.md`, which are the owner's files on disk (the skills read `.opencode/project-profile.md` first, then `.claude/project-profile.md`).

## Verified, and not verified

Verified with OpenCode 2.0.29 (the desktop's bundled CLI) in a scratch home with this repo's tree and a real `opencode run` (the free built-in model): the plugin loads; `find` is refused with the guard's message; `git push` becomes a permission request; the session-start text and the per-prompt note reach the model; a turn that leaves an uncommitted file gets the stop guard's follow-up message and the model acts on it, once; the three agents load with their rules and a per-PC `#variant` model; the converted config is accepted. Not verified inside the desktop app's own window (the same engine runs there, but its dialogs were not clicked through), and not whether OpenCode Desktop offers an auto-approve setting of its own. `docs/OPENCODE-FACTS.md` marks the source of each fact.

# OpenCode set-up for Windows

One source of truth for the global OpenCode configuration (`%USERPROFILE%\.config\opencode`): rules, skills, agents, commands, guard plugin, permissions, MCP servers. Versioned here, applied to any PC with one script. It is the OpenCode counterpart of the Claude Code repo `OptimizeClaudeForPc`: everything that has an OpenCode equivalent is translated, what has none is listed under "Not translated" with the reason and the closest substitute.

Target: **OpenCode CLI 1.19.5**, installed from npm. OpenCode 2.x (winget's `Anomaly.OpenCode`, the current docs site) uses another config shape and refuses this repo's `opencode.json`; `docs/OPENCODE-FACTS.md` lists every fact the repo relies on, each with its source.

## Layout

| path | what it is |
|---|---|
| `opencode/` | the config tree as it runs: `AGENTS.md` (global rules), `opencode.json` (permissions, MCP servers, instructions; no model, no secrets; the config-dir path as the `<CFG>`/`<CFGW>` tokens), `opencode.meta.json` (names of the secret values left out), `env.json`, `agents/`, `commands/`, `plugins/`, `skills/`, `hooks/`, `scripts/` |
| `opencode/plugins/guards.js` | the one plugin file OpenCode loads; it only wires OpenCode's events to `hooks/guard-core.mjs` |
| `opencode/hooks/guard-core.mjs` | turns OpenCode tool calls and events into the JSON the guard scripts read, runs them, and turns their answer into a thrown error, a system-prompt note or a follow-up prompt |
| `opencode/hooks/cc/*.js` | the guard scripts, the same decision code the Claude Code hooks use: `pre-bash.js` (shell commands), `pre-edit-write.js` (lockfiles, secret and generated files, silenced checks), `post-edit-write.js` (eslint/biome/ruff fixes, PSScriptAnalyzer findings), `session-start.js`, `user-prompt-submit.js`, `stop.js`, `sweep.js`, `lib.js` |
| `opencode/agents/` | `searcher`, `implementer`, `reviewer` (subagents; tools by permission; model and effort per PC, see below) |
| `opencode/commands/` | `/orient`, `/finish`, `/deadline` |
| `opencode/skills/` | 42 skills (the Claude skills with tool names translated, plus `rules-csharp`, `rules-powershell`, `rules-justfile`, `rules-tests`); `fresh-pc-setup/inventory.json` is the toolkit inventory (~390 tools, 3 MCP servers in 34 groups) |
| `opencode/scripts/` | `heavy.mjs` (CPU-heavy jobs: heavy slots, calm PC, below-normal priority, logs in `%TEMP%\claude\logs`, `--cache`), `land.mjs`, `merge-keep-both.mjs`, `browser-gate.mjs` |
| `bootstrap.ps1` | new or existing PC: reads the hardware, installs the toolkit and the OpenCode CLI, copies the tree, merges `opencode.json`; prints the steps only a person can do |
| `sync.ps1` | source PC: copies the live config dir back into `opencode/`, so `git status` shows the drift |
| `docs/OPENCODE-FACTS.md` | what the repo knows about OpenCode 1.19.5, with the source of each fact |
| `tests/` | `node --test "tests/*.test.mjs"` (local only: the repo has no CI): guard decisions through the plugin wrapper, the guard scripts, `heavy.mjs`, a scratch-folder bootstrap and sync, the skill scripts, static checks of the JSON, agents, commands, skills and inventory |
| `AGENTS.md` | rules for working on this repo itself |

## New PC, step by step

Windows 10 or 11 with `winget`. A normal user account is enough; only some optional tools (Docker Desktop, PostgreSQL, MySQL) ask for admin.

1. **Install the prerequisites.** Open Windows PowerShell (Start, type `powershell`) and run:

   ```powershell
   winget install -e --accept-package-agreements --accept-source-agreements Git.Git Microsoft.PowerShell GitHub.cli OpenJS.NodeJS.LTS
   ```

   Node.js is only here to install OpenCode in step 3; the toolkit in step 6 installs its own through `mise`, which then takes over. Do not install OpenCode with winget: `Anomaly.OpenCode` is the 2.x release.

2. **Close that window and open a new one** with PowerShell 7 (Start, type `pwsh`), so the new programs are on PATH. Check: `git --version`, `gh --version`, `node --version` each print a version.

3. **Install OpenCode 1.19.5:** `npm install -g opencode-ai@1.19.5`, then `opencode --version` prints `1.19.5`. (If you skip this, `bootstrap.ps1` installs it in step 6 once the toolkit has put Node on PATH.)

4. **Sign in to GitHub** (the repo is private): `gh auth login` (GitHub.com, HTTPS, log in with a web browser), then `gh auth setup-git`, so `git clone` and `git push` use that login.

5. **Sign in to a model provider:** `opencode auth login`, pick your provider and finish in the browser or paste the key when OpenCode asks. The sign-in is stored in OpenCode's own data folder (`%USERPROFILE%\.local\share\opencode\auth.json`), never in this repo. Note the model id (`opencode models <provider>` lists them), for example `anthropic/claude-sonnet-5-5`.

6. **Get the repo, preview, apply:**

   ```powershell
   cd $HOME
   gh repo clone s070s/OptimizeOpenCodeForPC
   cd OptimizeOpenCodeForPC
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -Model <provider/model> -AgentModel searcher=<provider/cheap-model>,implementer=<provider/mid-model>,reviewer=<provider/strongest-model>
   ```

   The dry run changes nothing and lists what would be installed and written. The real run takes from a few minutes (essentials) to an hour or more (everything). `-Model` and `-AgentModel` are optional: without them the step list at the end tells you to set the models in `opencode.json` yourself (providers differ per PC, so the repo never carries one). Give the agents different tiers: a cheap fast model for `searcher`, a mid one for `implementer`, your strongest for `reviewer` (and `agent.<name>.variant` for the reasoning effort: low, medium, high).

7. **Do the printed "steps only you can do"**, at the end of the output. Always: quit OpenCode completely (every terminal and the desktop app) and start it again, because OpenCode reads its config only at start. Sometimes: a user environment variable (`OPENCODE_DISABLE_CLAUDE_CODE=1` when `~/.claude` exists, so Claude Code's rules and skills do not load twice; `GITHUB_MCP_TOKEN` for the github MCP server), an optional antivirus exclusion for `%TEMP%\claude` and the toolchain folders.

8. **Check:** in a new `pwsh` window, `opencode debug config` prints the merged config (the guard plugin appears under `plugin`), `opencode agent list` lists `searcher`, `implementer` and `reviewer`, `opencode debug skill` lists the skills, and `Get-Content $HOME\.config\opencode\rules\machine.md` shows this PC's hardware and heavy-job slots.

### What step 6 asks

It asks what to install: `1` everything (many GB; Docker Desktop, PostgreSQL, MySQL and others ask for admin), `2` essentials only (the default), or `3` essentials plus the groups you pick from a numbered list (single tool names work too). Without a console, choose with parameters instead: `-Set All`, `-Set Essentials`, or `-Optional python,hyperfine,unity` (group or item names from `inventory.json`; the MCP servers `playwright`, `microsoft-docs` and `github` by their name). A chosen group or tool brings the runtime it needs (`needs`). A non-interactive run without either reuses the PC's last choice, else installs the essentials only. Items left out are never uninstalled. MCP servers are written into `opencode.json` switched off (`enabled: false`): every enabled server is a process in every session; turn one on in the project that needs it.

`-SkipToolkit` and `-SkipCli` skip the toolkit and the OpenCode CLI install (config files are still applied).

### Updating a PC that already has it

```powershell
cd $HOME\OptimizeOpenCodeForPC
git pull
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1
```

Then quit and start OpenCode again as in step 7.

Re-running is safe: identical files are skipped, changed files are backed up as `<file>.bak-<timestamp>`, files that exist only on the PC stay. A file an earlier run installed that the repo has since removed (for example a deleted skill) is moved to such a backup, unless you changed it on this PC; `repo-files.json` in the config dir records what was installed.

`opencode.json` is merged, not replaced. The PC's own keys stay (`model`, `provider`, `agent.*.model`, anything else of yours); the repo wins for each key it defines; in a permission pattern map the repo's patterns come first and the PC's own after them, because OpenCode uses the last matching pattern; MCP servers of your own stay and so does your enabled/disabled choice for a server you already have. A file with comments (JSONC syntax in `opencode.json`) is left alone and reported: rewriting it would drop the comments. An `opencode.jsonc` next to it is merged by OpenCode itself.

`sync.ps1` refuses to run while repo files are newer than the live copy or missing from it (changes pulled but not yet applied with `bootstrap.ps1`), so it never reverts them; `-Force` overrides, `-DryRun` lists every file it would copy into the repo or delete from it. Inventory MCP servers this PC did not choose keep their repo entries.

## Fitted to each PC

Nothing about the source PC's hardware is copied. `bootstrap.ps1` reads the PC it runs on (Windows version, CPU cores and threads, RAM, drive types, antivirus, pwsh version, Git Bash path) and writes:

- `rules/machine.md` in the config dir: those facts for the agent, the heavy-job limit (one per 3 CPU threads, at least 1), the free-RAM floor (RAM / 8, at least 2 GB) and the optional groups and items chosen; `opencode.json` `instructions` loads it;
- `pc-profile.json`: the same values and your install choice (read by the guard scripts, `heavy.mjs` and `setup.ps1`).

Run it again after a hardware change. OpenCode has no setting that caps concurrent subagents, so the heavy-slot limit is a rule in `AGENTS.md`, not a setting.

## Settings

`opencode/AGENTS.md` starts with two settings: `ci=off` (default; never add, edit or wait for CI workflows, checks run locally) or `ci=github-actions`, and `flow=per-task` (default; implement, test, review and commit each task before the next) or `flow=batch` (implement everything, then each task's tests, the full suite and one review). Change the default there, or override it in one project with a line like `Settings: ci=github-actions` in that project's `AGENTS.md`.

## How the Claude Code hooks became a plugin

OpenCode 1.19.5 has no hook processes; it has plugins that run inside its own process. `opencode/plugins/guards.js` is such a plugin. It does not rewrite the guard logic: it starts the same scripts the Claude Code hooks are (`opencode/hooks/cc/*.js`, in Node, found on PATH because OpenCode's own `process.execPath` is `opencode.exe`), hands them the JSON payload they already read, and translates the answer.

| Claude Code hook | OpenCode event | What happens |
|---|---|---|
| `PreToolUse` Bash, PowerShell: `pre-bash.js`, `sweep.js --quick` | `tool.execute.before` for `bash` | a block (exit code 2) becomes a thrown error that OpenCode shows to the model |
| `PreToolUse` Edit, MultiEdit, Write: `pre-edit-write.js` | `tool.execute.before` for `edit`, `write`, `multiedit`, `apply_patch` | the same; every file of a patch is checked |
| `PostToolUse` Edit, Write: `post-edit-write.js` | `tool.execute.after` | a failing fixer or a finding is appended to the tool's output |
| `SessionStart`: `session-start.js`, `sweep.js --report` | the first `chat.message` of a primary agent; once at plugin load (sweep) | time, git status, git log and the task list are added to the system prompt (`experimental.chat.system.transform`; only text that stays the same all session goes there, so the provider's prompt cache holds); after a compaction the wip note is added (`experimental.session.compacting`) |
| `UserPromptSubmit`: `user-prompt-submit.js` | `chat.message` | the time and the session's elapsed time (and busy orphan processes) are appended to that user message as a text part (`experimental.chat.messages.transform`), so only the newest message changes |
| `Stop`: `stop.js` | `event` `session.idle` | a refusal (wip memory exists, uncommitted changes since the session started, AI attribution on HEAD) is sent once as a follow-up prompt (`client.session.promptAsync`, in the agent and model of the newest user message, so a plan session stays in plan); a closing question, the second idle, and a turn ended with Esc pass |
| `SessionEnd`: `sweep.js` | `dispose` | the sweep of leftover test browsers runs when OpenCode exits |
| `settings.json` `env` | `shell.env` | `env.json` is added to the environment of every bash command |

Every internal failure fails open (logged to `%TEMP%\claude\hooks.log`), like the Claude hooks. Scripts run as asynchronous child processes, so a slow one never blocks OpenCode. The plan agent maps to the plan mode of the scripts (they refuse the ask-first commands); every other agent maps to the default mode, where `pre-bash.js` answers `ask`: if the live `opencode.json` has an `ask` pattern that matches one of the plain commands of the line (a port of OpenCode's matcher, checked per command as OpenCode does, split at `&&`, `||`, `;`, `|`, `&` and line breaks), OpenCode's own dialog is the question; a line with syntax the guard does not model (groups, subshells, `$( )`, backticks, comments, heredocs, `if`/`for`/`case`/`time` blocks) counts as no match; if not (`bash -c "..."`, `xargs rm`, `env X=1 rm`, ...) OpenCode would show no dialog, so the guard refuses and tells the model to rerun it as a plain top-level command. If `node` is not on PATH no guard can run: the system prompt then says `guards inactive`.

## Permissions

- OpenCode's `ask` dialog is the confirmation for `git push`, branch deletes, `gh pr merge`, `mise use`, package installs (`npm`, `pnpm`, `yarn`, `bun`, `pip`, `uv`), `rm` and `Remove-Item` with their aliases, and the commands that run other commands from a read-only tool (`fd -x`, `rg --pre`, `git diff --output`). `opencode --auto` (or `opencode run --auto`) approves every `ask`, which is the Bypass mode of the rules; anything explicitly `deny` stays denied. In Claude Code the `pre-bash` hook asked for these; here the patterns in `opencode.json` do (`git push*` also as `git -C * push*` and `git -c * push*`, installs also as `npm -* install*`, `* -m pip install*`, bare `yarn`), the guard refuses the forms no pattern covers, and `pre-bash.js` keeps the other blocks (find, recursive grep, stash, reset, dev servers, shell writes into the repo, ...). `git -C * push*` and `git -c * push*` cannot be anchored with wildcards, so a few harmless commands such as `git -C x log --grep push` also show the dialog.
- `deny`: `git checkout -- *`, `git clean`, `git reset --hard*`, and reading `.env`, `.env.*`, `.envrc`, `mise.local.toml` (`.env.example` stays readable).
- The plan agent (Tab switches between `build` and `plan`) edits no file and the guard refuses the ask-first commands. `opencode.json` has no top-level `edit` rule on purpose: the build agent allows edits by default, and a top-level `"edit": "allow"` would come after the plan agent's own `edit deny` (the last match wins) and let it edit.
- The `pre-bash` hook reads command text, so it guards against mistakes, not against a command built to slip past it; it fails closed where it can (text nested too deep, a command over 64 KB). Git's own state and the `ask` for `git push` are the backstop.

## Changing the configuration

1. Edit a file under `opencode/` (then `bootstrap.ps1` applies it here) or under `~/.config/opencode` directly (then step 2). `opencode/` is the only source of the rules.
2. `pwsh -NoProfile -NonInteractive -File .\sync.ps1`, review `git status` (new untracked files) and `git diff`, commit.
3. Other PCs: `git pull`, then `bootstrap.ps1`.

After changing anything under `opencode/hooks/`, `opencode/plugins/`, `opencode/scripts/`, `bootstrap.ps1`, `sync.ps1` or `opencode/skills/fresh-pc-setup/`, run `node --test "tests/*.test.mjs"` (about 2 to 3 minutes through `heavy.mjs`). Every bug found in a guard gets a case in `tests/pre-bash.cases.json` (or the matching `tests/*.test.mjs`).

## Never in the repo

OpenCode's data folder (`auth.json`, `mcp-auth.json`, the session database, logs), `package.json`/`bun.lock` and `node_modules` that OpenCode creates in the config dir, `projects/` (the memory folder), `*.bak-*`, `rules/machine.md`, `pc-profile.json`, `repo-files.json`, the per-PC keys of `opencode.json` (`model`, `small_model`, `provider`, `enabled_providers`, `disabled_providers`, `username`, each agent's `model` and `variant`), secret files (`.env`, `.env.*`, `.envrc`, `mise.local.toml`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `settings.local.json`; the root `.gitignore` ignores them too), and any `mcp.*.headers`/`mcp.*.environment` or `env.json` value whose name (KEY, TOKEN, SECRET, PASSWORD, PAT, CRED, AUTH, COOKIE, SESSION, DSN, CONN ...) or value (`Bearer`/`Basic`, a URL with user:password@, a known token prefix, a JWT, one 32+ character word) looks secret; a `{env:NAME}` reference is not a secret and stays (`opencode.meta.json` lists the names to set again).

## Not translated

| Claude Code feature | Why OpenCode 1.19.5 has no equivalent | Closest substitute here |
|---|---|---|
| Claude Code's default mode asking before shell commands outside the allow list and before edits | OpenCode's built-in default allows bash and edits; `opencode.json` sets `"*": "allow"` for bash (so only the listed `ask` patterns and `deny` rules stop a command) and has no top-level `edit` rule | a PC that wants Claude's stricter default adds its own `"bash": { "*": "ask", ... }` and `"edit": "ask"` to its `opencode.json`: bootstrap keeps them (the PC's own patterns come after the repo's, and the last match wins), except that it removes a top-level `"edit": "allow"` an earlier version of this repo wrote |
| `PermissionRequest` hook and the permission modes (Bypass, Plan, the `mode bypassPermissions` prompt line) | there is no permission-mode concept a plugin can read, and no hook before a dialog (only `permission.ask`) | `opencode --auto` for Bypass, the `plan` agent for Plan, `ask` patterns in `opencode.json`; the rules say an `--auto` run or an answered dialog is the approval; the prompt line is not printed |
| `Stop` hook that blocks the stop | OpenCode cannot hold a session open; `session.idle` fires after the turn | the same checks run on `session.idle` and a refusal is sent as one follow-up prompt |
| `SessionEnd` hook | there is no session-end event | `dispose` (OpenCode exits) runs the sweep; a long-lived OpenCode sweeps later |
| `SessionStart` and `UserPromptSubmit` hooks that print into context | no such events | the first and each `chat.message` compute the text; it goes into the system prompt |
| Path-scoped rules (`rules/*.md` with `paths:`) | `instructions` globs load always, not by file | skills `rules-csharp`, `rules-powershell`, `rules-justfile`, `rules-tests`, loaded on demand by the `skill` tool (`AGENTS.md` says when); `rules/machine.md` loads through `instructions` |
| `settings.json` `env` | no `env` key in the 1.x config (a key is silently dropped) | `env.json` through the `shell.env` hook: bash commands only, not OpenCode itself |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | no concurrency cap | the heavy-slot rule in `AGENTS.md` |
| `BASH_MAX_TIMEOUT_MS`, `USE_BUILTIN_RIPGREP`, `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | Claude Code settings | none needed; `OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS` exists as a process variable but is experimental and not set |
| `attribution` / `includeCoAuthoredBy` (no AI trailer in commits) | no such setting | the `AGENTS.md` Git rule plus the stop guard, which flags a session commit with an attribution trailer (also `opencode`) |
| `model`, `effortLevel`, `outputStyle`, `modelSettings`, `tui`, `agentPushNotifEnabled`, `skipWorkflowUsageWarning` | per PC or Claude-only | `bootstrap.ps1 -Model/-AgentModel`, `/models`, `agent.<name>.variant` |
| Agent `model: sonnet/opus/haiku` and `effort` | providers differ per PC | the agents carry a comment; `agent.<name>.model` and `.variant` in `opencode.json` set per PC (`-AgentModel` writes the model) |
| Agent `tools:` allowlists | agents have permissions, not tool lists | `permission:` in the agent file (`edit: deny`, `bash: deny`, `task: deny`, ...) |
| Claude plugins (16 in the inventory): playwright, github, microsoft-docs | OpenCode has MCP servers, not Claude plugins | the three become `mcp` entries (off by default) |
| Claude plugins: superpowers, feature-dev, skill-creator, plugin-dev, mcp-apps, mcp-server-dev, mcp-tunnels, preset-cli-skills, frontend-design, superdesign, modern-web-guidance, playground, unity | they are bundles of Claude Code skills, agents, commands and hooks | not installed; OpenCode also reads `~/.claude/skills` unless `OPENCODE_DISABLE_CLAUDE_CODE` is set, so a PC that has them in Claude Code keeps their skills |
| Plugin marketplaces (`claude plugin install`, `known_marketplaces.json`) and `plugins.json` | no marketplace; plugins are files or npm packages | `plugins/guards.js`; `opencode plugin <npm module>` for others |
| Project memory (`MEMORY.md`, `wip.md` in Claude's project folder) | OpenCode has no memory | a folder convention: `~/.config/opencode/projects/<project slug>/memory/wip.md`; the stop guard reads it; it is not loaded automatically |
| `${CLAUDE_SKILL_DIR}` in skills | no skill-folder variable | the skills carry the absolute path `$HOME/.config/opencode/skills/<skill>` |
| `PowerShell` tool | OpenCode has only the bash tool (Git Bash on Windows) | PowerShell through `pwsh -NoProfile -NonInteractive -Command` (`rules-powershell`); `pre-bash.js` still knows the PowerShell dialect (set `OPENCODE_GUARDS_DIALECT=powershell` if the bash tool is ever PowerShell) |
| `NotebookEdit`, `AskUserQuestion` (as a tool of Claude Code), `ExitPlanMode`, `ToolSearch` | no such tools | `question` where `OPENCODE_ENABLE_QUESTION_TOOL` is set, else a plain message |
| `Agent` tool options `model`, `effort`, `isolation`, `run_in_background`, `SendMessage` to a running helper | the `task` tool names an agent only | the agent files; a fresh helper in the same worktree instead of a message |
| Workflow tool and its script template (`worktree-item-pipeline/scripts/item-pipeline.js`) | no Workflow tool | the skill's briefs, one `task` per implementer, reviewer and integrator |
| `.claude/launch.json` and the preview tools (`preview_start`) | no server manager | dev servers are refused by `pre-bash.js`; you start one in your own terminal; `serve-static.mjs` and Playwright `webServer` remain |
| Artifact tool, Claude Desktop browser, Claude in Chrome | Claude apps | Markdown files, Playwright MCP, `browser-gate.mjs` |
| Usage tool (`mcp__ccd_session_mgmt__get_usage`), session tools of the desktop app | Claude Desktop | `opencode stats --days 1` (no plan limits) |
| `hooks/cc/permission-request.js`; tests `permission-modes`, `replay-pre-bash.mjs` (replays Claude Code transcripts), the `item-pipeline.js` tests, the `plugins.json` and Claude plugin tests | they test what is not translated | replaced by `tests/guard-core.test.mjs`, `tests/modes.test.mjs` and the OpenCode bootstrap/sync tests |
| Claude `skills/*/evals` run by subagents | graded by Claude | the evals files are kept as scenarios; they are not run by any test |

The adapters in the skills (`adapters/cyberjank.md`, `adapters/restoria.md`, ...) are project facts of the owner and were copied unchanged; some still name `~/.claude/plans/` and `.claude/project-profile.md`, which are the owner's files on disk (the skills read `.opencode/project-profile.md` first, then `.claude/project-profile.md`).

## Not verified

A real `opencode run` (1.19.5, scratch home, config applied by `bootstrap.ps1`) loaded the plugin and ran its `chat.message` hook (the session-start files appeared), then stopped at the model call (`Free usage limit reached`; a provider sign-in was not part of this work). The other hooks are exercised in the tests with the exact argument shapes of the plugin type definitions. Not confirmed inside a live session: that a throw from `tool.execute.before` reaches the model as the tool's error, that `experimental.chat.system.transform` text reaches the model, that `session.idle` plus `promptAsync` starts a new turn, that `permission.bash` patterns with `*` inside a word (`fd *-x*`) match as intended and that `external_directory` accepts `*/Temp/claude/*`, that an absolute path in `instructions` loads and the exact argument names of the `bash`, `edit`, `write` and `apply_patch` tools. `docs/OPENCODE-FACTS.md` marks each of these. OpenCode 1.19.5 formats nothing unless the config enables formatters (its start-up log says so), which is why `post-edit-write.js` does the formatting.

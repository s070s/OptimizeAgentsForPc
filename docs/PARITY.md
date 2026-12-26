# Client parity

Everything each client's render holds, item by item, and what the other clients have instead. `node tools/parity-inventory.mjs` lists the items of the four renders (skills, OpenCode commands, agents and roles, rules, hook events, MCP servers, Claude Code plugins, shell environment variables, the top-level keys of each client's own config files, the guard data in `hooks/cc/client.json`, and every other rendered file: guard hooks, adapters, helper scripts); `tests/parity.test.mjs` fails when an item has no row, a row names an item no render holds, or a cell does not match the render. So a client that gains an item fails the test until every other client's cell says what it has instead, in both directions.

A cell is `present` (the client's render holds the item), `equivalent: <what the client has instead>` or `gap: <why the client has none, with the source>`. A supportable item a client lacks is added to it, so there is no "missing" cell. A skill's other files need no row of their own while every client has them (the skill's row covers them). Sources: `docs/CLIENT-FACTS.md` (named by client and row) and `docs/OPENCODE-FACTS.md` (by section); checked 2026-12-22. Unknown support is a gap until a client's docs or a probe show it.

## Matrix

### Present in every client

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `agent:implementer` | present | present | present | present |
| `agent:reviewer` | present | present | present | present |
| `agent:searcher` | present | present | present | present |
| `event:permission-request` | present | present | present | present |
| `event:post-tool-use` | present | present | present | present |
| `event:pre-tool-use` | present | present | present | present |
| `event:session-end` | present | present | present | present |
| `event:session-start` | present | present | present | present |
| `event:stop` | present | present | present | present |
| `event:user-prompt-submit` | present | present | present | present |
| `file:SKILLS-INDEX.md` | present | present | present | present |
| `file:hooks/cc/boot.js` | present | present | present | present |
| `file:hooks/cc/client.js` | present | present | present | present |
| `file:hooks/cc/client.json` | present | present | present | present |
| `file:hooks/cc/foreign.js` | present | present | present | present |
| `file:hooks/cc/fsutil.js` | present | present | present | present |
| `file:hooks/cc/git.js` | present | present | present | present |
| `file:hooks/cc/lib.js` | present | present | present | present |
| `file:hooks/cc/patch.js` | present | present | present | present |
| `file:hooks/cc/paths.js` | present | present | present | present |
| `file:hooks/cc/post-edit-write.js` | present | present | present | present |
| `file:hooks/cc/pre-bash.js` | present | present | present | present |
| `file:hooks/cc/pre-edit-write.js` | present | present | present | present |
| `file:hooks/cc/pre-read.js` | present | present | present | present |
| `file:hooks/cc/proc.js` | present | present | present | present |
| `file:hooks/cc/procscan.js` | present | present | present | present |
| `file:hooks/cc/quick-sweep.js` | present | present | present | present |
| `file:hooks/cc/re-artifacts.js` | present | present | present | present |
| `file:hooks/cc/secrets.js` | present | present | present | present |
| `file:hooks/cc/session-start.js` | present | present | present | present |
| `file:hooks/cc/shell-policy.json` | present | present | present | present |
| `file:hooks/cc/spellings.js` | present | present | present | present |
| `file:hooks/cc/stop.js` | present | present | present | present |
| `file:hooks/cc/sweep.js` | present | present | present | present |
| `file:hooks/cc/timefmt.js` | present | present | present | present |
| `file:hooks/cc/user-prompt-submit.js` | present | present | present | present |
| `file:hooks/cc/waitloop.js` | present | present | present | present |
| `file:hooks/cc/wip.js` | present | present | present | present |
| `file:project/README.md` | present | present | present | present |
| `file:project/task-template.jsonc` | present | present | present | present |
| `file:scripts/browser-gate.mjs` | present | present | present | present |
| `file:scripts/heavy.mjs` | present | present | present | present |
| `file:scripts/land.mjs` | present | present | present | present |
| `file:scripts/merge-keep-both.mjs` | present | present | present | present |
| `file:scripts/tasks.mjs` | present | present | present | present |
| `file:scripts/workflow.mjs` | present | present | present | present |
| `guard:agentWaitLoopForms` | present | present | present | present |
| `guard:attributionPatterns` | present | present | present | present |
| `guard:backgroundTasks` | present | present | present | present |
| `guard:compactNote` | present | present | present | present |
| `guard:configDirDefault` | present | present | present | present |
| `guard:configDirEnv` | present | present | present | present |
| `guard:credentialPaths` | present | present | present | present |
| `guard:devServerHint` | present | present | present | present |
| `guard:foreignRoots` | present | present | present | present |
| `guard:gitBashEnv` | present | present | present | present |
| `guard:guardFiles` | present | present | present | present |
| `guard:hookBudgetsMs` | present | present | present | present |
| `guard:id` | present | present | present | present |
| `guard:instructionFile` | present | present | present | present |
| `guard:localInstructionFile` | present | present | present | present |
| `guard:ownedPaths` | present | present | present | present |
| `guard:questionTools` | present | present | present | present |
| `guard:shellDialect` | present | present | present | present |
| `guard:tempName` | present | present | present | present |
| `guard:toolNames` | present | present | present | present |
| `guard:waitHint` | present | present | present | present |
| `rule:global` | present | present | present | present |
| `rule:powershell` | present | present | present | present |
| `rule:tests` | present | present | present | present |
| `skill:ast-grep` | present | present | present | present |
| `skill:audit` | present | present | present | present |
| `skill:automation-pacing` | present | present | present | present |
| `skill:clarify-form` | present | present | present | present |
| `skill:client-content-guard` | present | present | present | present |
| `skill:code-health` | present | present | present | present |
| `skill:debug-protocol` | present | present | present | present |
| `skill:dependency-upgrades` | present | present | present | present |
| `skill:estimate-deadline` | present | present | present | present |
| `skill:find-and-search` | present | present | present | present |
| `skill:finish-checklist` | present | present | present | present |
| `skill:flake-triage` | present | present | present | present |
| `skill:fresh-pc-setup` | present | present | present | present |
| `skill:gate-and-ci-verdict` | present | present | present | present |
| `skill:gated-ship` | present | present | present | present |
| `skill:git-gh` | present | present | present | present |
| `skill:git-history-ops` | present | present | present | present |
| `skill:jq-yq` | present | present | present | present |
| `skill:licensed-asset-sourcing` | present | present | present | present |
| `skill:lighthouse` | present | present | present | present |
| `skill:maintainable-code` | present | present | present | present |
| `skill:measure` | present | present | present | present |
| `skill:optimize-performance` | present | present | present | present |
| `skill:orient` | present | present | present | present |
| `skill:owner-report` | present | present | present | present |
| `skill:parallel-helpers` | present | present | present | present |
| `skill:persona-roles` | present | present | present | present |
| `skill:persona-users` | present | present | present | present |
| `skill:playwright-e2e` | present | present | present | present |
| `skill:program-ledger` | present | present | present | present |
| `skill:project-conventions` | present | present | present | present |
| `skill:project-docs` | present | present | present | present |
| `skill:project-init` | present | present | present | present |
| `skill:project-requirements` | present | present | present | present |
| `skill:project-spec` | present | present | present | present |
| `skill:project-task-list` | present | present | present | present |
| `skill:project-tasks` | present | present | present | present |
| `skill:prompt-builder` | present | present | present | present |
| `skill:re-dynamic` | present | present | present | present |
| `skill:re-firmware` | present | present | present | present |
| `skill:re-game` | present | present | present | present |
| `skill:re-managed` | present | present | present | present |
| `skill:re-native` | present | present | present | present |
| `skill:re-spec` | present | present | present | present |
| `skill:re-start` | present | present | present | present |
| `skill:re-triage` | present | present | present | present |
| `skill:re-verify` | present | present | present | present |
| `skill:repomix` | present | present | present | present |
| `skill:security-audit` | present | present | present | present |
| `skill:session-closeout` | present | present | present | present |
| `skill:skill-authoring` | present | present | present | present |
| `skill:source-verified-research` | present | present | present | present |
| `skill:stop-stale-processes` | present | present | present | present |
| `skill:tailor-cv` | present | present | present | present |
| `skill:task-decompose` | present | present | present | present |
| `skill:tasks-runtimes` | present | present | present | present |
| `skill:tdd` | present | present | present | present |
| `skill:tech-guides` | present | present | present | present |
| `skill:terminator-desktop` | present | present | present | present |
| `skill:test-coverage` | present | present | present | present |
| `skill:usage-pacing-and-stable-stop` | present | present | present | present |
| `skill:visual-safe-deploy` | present | present | present | present |
| `skill:web-quality-audit` | present | present | present | present |
| `skill:windows-agent-traps` | present | present | present | present |
| `skill:windows-dev-env` | present | present | present | present |
| `skill:windows-pc-diagnose` | present | present | present | present |
| `skill:wired-one-end-hunter` | present | present | present | present |
| `skill:workflow` | present | present | present | present |
| `skill:worktree-item-pipeline` | present | present | present | present |

### Commands (OpenCode's `commands/`)

The other clients run a skill by name, so a command that loads a skill is that skill (CLIENT-FACTS: Claude Code "Skill and command invocation", Copilot "Skill invocation, custom commands", Codex "Skill invocation, custom prompts": custom prompts are deprecated). OpenCode keeps the commands because it has no skill shortcut of that kind.

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `command:deadline` | equivalent: skill `/estimate-deadline` | present | equivalent: skill `$estimate-deadline` | equivalent: skill `/estimate-deadline` |
| `command:finish` | equivalent: skill `/finish-checklist` | present | equivalent: skill `$finish-checklist` | equivalent: skill `/finish-checklist` |
| `command:maintainable-code` | equivalent: skill `/maintainable-code` | present | equivalent: skill `$maintainable-code` | equivalent: skill `/maintainable-code` |
| `command:orient` | equivalent: skill `/orient` | present | equivalent: skill `$orient` | equivalent: skill `/orient` |
| `command:project-conventions` | equivalent: skill `/project-conventions` | present | equivalent: skill `$project-conventions` | equivalent: skill `/project-conventions` |
| `command:project-init` | equivalent: skill `/project-init` | present | equivalent: skill `$project-init` | equivalent: skill `/project-init` |
| `command:project-requirements` | equivalent: skill `/project-requirements` | present | equivalent: skill `$project-requirements` | equivalent: skill `/project-requirements` |
| `command:project-spec` | equivalent: skill `/project-spec` | present | equivalent: skill `$project-spec` | equivalent: skill `/project-spec` |
| `command:project-task-list` | equivalent: skill `/project-task-list` | present | equivalent: skill `$project-task-list` | equivalent: skill `/project-task-list` |
| `command:project-tasks` | equivalent: skill `/project-tasks` | present | equivalent: skill `$project-tasks` | equivalent: skill `/project-tasks` |
| `command:reverse-engineer` | equivalent: skill `/re-start` | present | equivalent: skill `$re-start` | equivalent: skill `/re-start` |
| `command:task-decompose` | equivalent: skill `/task-decompose` | present | equivalent: skill `$task-decompose` | equivalent: skill `/task-decompose` |
| `command:workflow` | equivalent: skill `/workflow` | present | equivalent: skill `$workflow` | equivalent: skill `/workflow` |

### Shell environment

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `env:BASH_MAX_TIMEOUT_MS` | present | equivalent: the `shell` tool's own `timeout` per call (OPENCODE-FACTS §9, built-in tools) | gap: Claude Code's own variable (CLIENT-FACTS Claude Code "Settings `env` variables"); no Codex setting for the longest shell timeout is recorded | gap: Claude Code's own variable; no Copilot setting for it is recorded |
| `env:CI` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | present | equivalent: subagents are built in (`subagent` tool, OPENCODE-FACTS §9); agent teams are Claude Code's own | equivalent: `spawn_agent`, on by default (CLIENT-FACTS Codex "Agents") | equivalent: custom agents as subagents (`subagents.agents`, CLIENT-FACTS Copilot "Settings keys used") |
| `env:DIRENV_LOG_FORMAT` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:FORCE_COLOR` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:GH_PAGER` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:GIT_PAGER` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:GIT_TERMINAL_PROMPT` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:NO_COLOR` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:PAGER` | present | present | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `env:USE_BUILTIN_RIPGREP` | present | gap: Claude Code's switch from its bundled `rg` to the PC's; OpenCode records no bundled `rg` (OPENCODE-FACTS §6) | gap: Codex ships its own `rg.exe` (CLIENT-FACTS Codex "winget install"); no setting to swap it is recorded | gap: no such setting is recorded (CLIENT-FACTS Copilot "Settings keys used") |

### Hook events

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `event:pre-compact` | equivalent: SessionStart with `source: "compact"` sends the compact note (`hooks/cc/session-start.js`) | present | present | present |
| `event:subagent-stop` | present | gap: no event that can hold a subagent's session open (OPENCODE-FACTS §8) | gap: the event exists, but its only check (background tasks still running in the agent's transcript) needs a background-task pattern of Codex's transcript, which no probe has recorded (`backgroundTasks` in its `client.json` is empty) | gap: the event exists (subagentStop), same reason as Codex |

### Files

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `file:codex-hooks.json` | equivalent: `settings.json` `hooks` | equivalent: `plugins/guards.js` | present | equivalent: `tailor-agents.hooks.json` |
| `file:codex.meta.json` | equivalent: `settings.meta.json` | gap: `opencode.json` holds no secrets or path tokens that need one | present | equivalent: `copilot.meta.json` |
| `file:config.toml` | equivalent: `settings.json` | equivalent: `opencode.json`, `env.json` | present | equivalent: `settings.json`, `mcp-config.json` |
| `file:copilot.meta.json` | equivalent: `settings.meta.json` | gap: `opencode.json` holds no secrets or path tokens that need one | equivalent: `codex.meta.json` | present |
| `file:env.json` | equivalent: `settings.json` `env` | present | equivalent: `config.toml` `[shell_environment_policy]` | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `file:hooks/cc/permission-request.js` | present | equivalent: `opencode.json` permissions and the guards plugin's `evaluate` hook (OPENCODE-FACTS §10) | equivalent: `hooks/codex-adapter.mjs permission-request` | equivalent: `hooks/copilot-adapter.mjs permission-request` |
| `file:hooks/codex-adapter.mjs` | equivalent: `settings.json` runs the hooks of `hooks/cc/` directly (their native payload) | equivalent: `hooks/guard-core.mjs` | present | equivalent: `hooks/copilot-adapter.mjs` |
| `file:hooks/codex-asks.mjs` | equivalent: pre-bash's `ask` (CLIENT-FACTS Claude Code "`ask`") | equivalent: the `opencode.json` ask rules generated from `shell-policy.json` (slot `opencode-shell-asks`) | present | equivalent: the adapter refuses an ask with the ask hint (CLIENT-FACTS Copilot "`ask`") |
| `file:hooks/copilot-adapter.mjs` | equivalent: `settings.json` runs the hooks of `hooks/cc/` directly (their native payload) | equivalent: `hooks/guard-core.mjs` | equivalent: `hooks/codex-adapter.mjs` | present |
| `file:hooks/guard-core.mjs` | equivalent: `settings.json` runs the hooks of `hooks/cc/` directly (their native payload) | present | equivalent: `hooks/codex-adapter.mjs` | equivalent: `hooks/copilot-adapter.mjs` |
| `file:mcp-config.json` | equivalent: the `playwright`, `microsoft-docs` and `github` plugins, and `claude mcp add -s local` per project (skill fresh-pc-setup) | equivalent: `opencode.json` `mcp.servers` | equivalent: `config.toml` `[mcp_servers.*]` | present |
| `file:opencode.json` | equivalent: `settings.json` | present | equivalent: `config.toml` | equivalent: `settings.json`, `mcp-config.json` |
| `file:plugins.json` | present | gap: Claude Code plugins come from Claude's plugin marketplaces; OpenCode loads only its own plugin files (OPENCODE-FACTS §5, §8) | gap: Codex has plugins and marketplaces of its own, but its docs do not say Claude Code plugins work there (CLIENT-FACTS Codex "Plugins") | gap: Copilot has plugins and marketplaces of its own, but its docs do not say Claude Code plugins work there (CLIENT-FACTS Copilot "Plugins") |
| `file:plugins/guards.js` | equivalent: `settings.json` `hooks` | present | equivalent: `codex-hooks.json` | equivalent: `tailor-agents.hooks.json` |
| `file:rules/tailor-agents.rules` | equivalent: pre-bash's `ask` for the commands of `shell-policy.json` | equivalent: the `opencode.json` ask rules generated from `shell-policy.json` | present | equivalent: the adapter refuses those commands with the ask hint (CLIENT-FACTS Copilot "`ask`") |
| `file:settings.json` | present | equivalent: `opencode.json`, `env.json` | equivalent: `config.toml`, `codex-hooks.json` | present |
| `file:settings.meta.json` | present | gap: `opencode.json` holds no secrets or path tokens that need one | equivalent: `codex.meta.json` | equivalent: `copilot.meta.json` |
| `file:tailor-agents.hooks.json` | equivalent: `settings.json` `hooks` | equivalent: `plugins/guards.js` | equivalent: `codex-hooks.json` | present |

### Guard data (`hooks/cc/client.json`)

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `guard:clientProcessNames` | present | gap: OpenCode's shell processes are not recorded; CLIENT-FACTS records Claude Code's only (row "Shell tool's process (2.1.353)") | gap: the command line of Codex's tool shell is not captured (CLIENT-FACTS Codex "Shell on Windows") | gap: Copilot's shell processes are not recorded |
| `guard:guardSwitches` | present | gap: no setting that switches the config dir's plugins off is recorded (OPENCODE-FACTS §5, §8) | gap: whether a project's `.codex/config.toml` can switch the user's hooks off is not recorded (CLIENT-FACTS Codex "Hook config") | present |
| `guard:nativeGitStatus` | present | gap: not needed: OpenCode shows no git block of its own, so session-start prints the git status itself | gap: not needed: Codex shows no git block of its own | gap: not needed: Copilot shows no git block of its own |
| `guard:quickSweepInPreBash` | present | equivalent: the guards plugin starts the quick sweep in its own process (`hooks/cc/quick-sweep.js` header) | equivalent: `hooks/codex-adapter.mjs` starts it | equivalent: `hooks/copilot-adapter.mjs` starts it |
| `guard:readOnlyModes` | present | equivalent: the built-in `plan` agent denies edits itself (OPENCODE-FACTS §10) | present | equivalent: plan mode blocks project file changes itself (CLIENT-FACTS Copilot "`permissionRequest` deny, `interrupt`, sandbox-bypass exception") |
| `guard:shellToolForms` | present | gap: OpenCode's shell processes are not recorded; CLIENT-FACTS records Claude Code's only (row "Shell tool's process (2.1.353)") | gap: the command line of Codex's tool shell is not captured (CLIENT-FACTS Codex "Shell on Windows") | gap: Copilot's shell processes are not recorded |
| `guard:switchSettingsFolder` | gap: not needed: Claude Code's project settings folder is its config dir's name, `.claude` | gap: not needed: no guard switch (row `guard:guardSwitches`) | gap: not needed: no guard switch (row `guard:guardSwitches`) | present |
| `guard:version` | gap: not needed: only Copilot reads every `*.json` under `hooks/` as a hook file (CLIENT-FACTS Copilot "Hook folder scan") | gap: not needed, same reason | gap: not needed, same reason | present |

### MCP servers

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `mcp:ghidra-mcp` | equivalent: `claude mcp add -s local ghidra-mcp ...` per project (skill fresh-pc-setup) | present | present | present |
| `mcp:github` | equivalent: plugin `github` | present | present | equivalent: Copilot's built-in GitHub MCP server (CLIENT-FACTS Copilot "MCP config") |
| `mcp:microsoft-docs` | equivalent: plugin `microsoft-docs` | present | present | present |
| `mcp:playwright` | equivalent: plugin `playwright` | present | present | present |
| `mcp:rea` | equivalent: `claude mcp add -s local ... rea ...` per project (skill fresh-pc-setup) | present | present | present |

### Claude Code plugins (`plugins.json`)

The gap reasons are those of `file:plugins.json`: OpenCode loads only its own plugin files (OPENCODE-FACTS §5, §8); Codex and Copilot have plugin marketplaces of their own, but their docs do not say Claude Code plugins work there (CLIENT-FACTS Codex and Copilot "Plugins").

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `plugin:feature-dev` | present | gap: see `file:plugins.json`; the agents `searcher` and `reviewer` cover part of it | gap: see `file:plugins.json`; the roles `searcher` and `reviewer` cover part of it | gap: see `file:plugins.json`; the agents `searcher` and `reviewer` cover part of it |
| `plugin:frontend-design` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:github` | present | equivalent: MCP server `github` | equivalent: MCP server `github` | equivalent: the built-in GitHub MCP server |
| `plugin:mcp-apps` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:mcp-server-dev` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:mcp-tunnels` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:microsoft-docs` | present | equivalent: MCP server `microsoft-docs` | equivalent: MCP server `microsoft-docs` | equivalent: MCP server `microsoft-docs` |
| `plugin:modern-web-guidance` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:playground` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:playwright` | present | equivalent: MCP server `playwright` | equivalent: MCP server `playwright` | equivalent: MCP server `playwright` |
| `plugin:plugin-dev` | present | gap: see `file:plugins.json` (it builds Claude Code plugins) | gap: see `file:plugins.json` (it builds Claude Code plugins) | gap: see `file:plugins.json` (it builds Claude Code plugins) |
| `plugin:preset-cli-skills` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:skill-creator` | present | equivalent: skill `skill-authoring` | equivalent: skill `skill-authoring` | equivalent: skill `skill-authoring` |
| `plugin:superdesign` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:superpowers` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `plugin:unity` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |

### Rules

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `rule:csharp` | present | equivalent: inlined into `AGENTS.md` (generated slot `rule-csharp-body`) | equivalent: inlined into the `AGENTS.md` block (generated slot `rule-csharp-body`) | present |
| `rule:justfile` | present | equivalent: inlined into `AGENTS.md` (generated slot `rule-justfile-body`) | equivalent: inlined into the `AGENTS.md` block (generated slot `rule-justfile-body`) | present |

### Settings (top-level keys of each client's own config files)

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `setting:agentPushNotifEnabled` | present | gap: Claude Code's push to the phone; no such key is recorded (OPENCODE-FACTS §2, root keys) | gap: no such key is recorded (CLIENT-FACTS Codex) | gap: no such key is recorded (CLIENT-FACTS Copilot "Settings keys used") |
| `setting:agents` | equivalent: `agents/*.md` | equivalent: `agents/*.md` | present | equivalent: `agents/*.agent.md` and `settings.json` `subagents` |
| `setting:attribution` | present | equivalent: the guards refuse attribution text (`hooks/cc/client.json` `attributionPatterns`) | equivalent: the guards refuse attribution text (`attributionPatterns`) | equivalent: `includeCoAuthoredBy: false` |
| `setting:effortLevel` | present | gap: the effort is part of a model id (`#variant`, OPENCODE-FACTS §2), the PC's own choice | gap: `model_reasoning_effort` is set per agent role (`agents/*.toml`); the main session's is the PC's own | equivalent: `subagents.agents.<name>.effortLevel` per agent; the main session's is the PC's own |
| `setting:enabledPlugins` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `setting:env` | present | equivalent: `env.json` | equivalent: `[shell_environment_policy]` | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `setting:experimental` | equivalent: the built-in `TodoWrite` tool needs no setting | present | equivalent: `update_plan` (CLIENT-FACTS Codex "Payload, other tools") | gap: no todo setting is recorded; the adapter passes `update_todo`, a name not confirmed (CLIENT-FACTS Copilot gaps) |
| `setting:extraKnownMarketplaces` | present | gap: see `file:plugins.json` | gap: see `file:plugins.json` | gap: see `file:plugins.json` |
| `setting:hooks` | present | equivalent: `plugins/guards.js` | equivalent: `codex-hooks.json` | equivalent: `tailor-agents.hooks.json` |
| `setting:ignoredSkillsLocations` | gap: not needed: Claude Code reads only its own skills folder (CLIENT-FACTS Claude Code gaps) | equivalent: its own copy of every skill wins and a `skill` deny rule hides one (CLIENT-FACTS OpenCode gaps) | gap: a skills opt-out is not probed (CLIENT-FACTS Codex "Skills opt-out") | present |
| `setting:includeCoAuthoredBy` | equivalent: `attribution` | equivalent: the guards refuse attribution text (`attributionPatterns`) | equivalent: the guards refuse attribution text (`attributionPatterns`) | present |
| `setting:instructions` | equivalent: `CLAUDE.md` and `rules/` | present | equivalent: the `AGENTS.md` block with `rules/machine.md` inline | equivalent: `instructions/*.instructions.md` |
| `setting:mcp` | equivalent: plugins and `claude mcp add -s local` (row `file:mcp-config.json`) | present | equivalent: `[mcp_servers.*]` | equivalent: `mcp-config.json` |
| `setting:mcp_servers` | equivalent: plugins and `claude mcp add -s local` (row `file:mcp-config.json`) | equivalent: `mcp.servers` | present | equivalent: `mcp-config.json` |
| `setting:model` | present | gap: the model is the PC's own choice; install.ps1 keeps a PC's agent models (`clients/opencode/install.ps1`) | gap: the top-level `model` is the PC's own (install.ps1 keeps it) | gap: the model is the PC's own; the set-up writes none |
| `setting:modelSettings` | present | gap: a per-model compaction window is not recorded (OPENCODE-FACTS §2 lists `compaction`, not probed) | gap: a per-model compaction window is not recorded | gap: a per-model compaction window is not recorded |
| `setting:outputStyle` | present | gap: no output-style setting is recorded (OPENCODE-FACTS §2, root keys) | gap: no output-style setting is recorded | gap: no output-style setting is recorded (CLIENT-FACTS Copilot "Settings keys used") |
| `setting:permissions` | present | present | equivalent: `rules/tailor-agents.rules` and `codex-adapter.mjs permission-request` | equivalent: `copilot-adapter.mjs` denies and `permission-request` |
| `setting:sandbox_workspace_write` | gap: Claude Code has no sandbox here (CLIENT-FACTS Claude Code "Sandbox default") | gap: no sandbox is recorded (OPENCODE-FACTS §8) | present | gap: no sandbox (CLIENT-FACTS Copilot "Sandbox default") |
| `setting:share` | gap: no session-share setting is recorded for Claude Code | present | gap: no session-share setting is recorded | gap: no session-share setting is recorded |
| `setting:shell_environment_policy` | equivalent: `settings.json` `env` | equivalent: `env.json` | present | gap: no setting sets the shell tool's environment (CLIENT-FACTS Copilot "Shell tool environment") |
| `setting:skipWorkflowUsageWarning` | present | gap: no Workflow tool (OPENCODE-FACTS §8) | gap: no Workflow tool | gap: no Workflow tool |
| `setting:subagents` | equivalent: agent frontmatter `model`, `effort` (CLIENT-FACTS Claude Code "Agents") | equivalent: agent frontmatter `model` (OPENCODE-FACTS §4) | equivalent: `agents/*.toml` role files | present |
| `setting:tui` | present | gap: Claude Code's renderer choice; no such key is recorded (OPENCODE-FACTS §2) | gap: no such key is recorded | gap: no such key is recorded |
| `setting:update` | gap: no update setting is recorded for Claude Code | present | gap: no update setting is recorded | gap: no update setting is recorded |

### Skill files

| Item | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `skill-file:worktree-item-pipeline/scripts/item-pipeline.js` | present | equivalent: skill text: one implementer, reviewer and integrator per item as subagents, from the skill's briefs (slot `worktree-item-pipeline-3`) | equivalent: the same skill text, with `spawn_agent` | equivalent: the same skill text |

## Files a client leaves out (manifest `exclude`)

| Path | Client | Instead |
|---|---|---|
| `agents/` | Codex | agent roles in `config.toml` and `agent-roles/*.toml` |
| `rules/csharp.md` | OpenCode | inlined into the rules file (generated slot `rule-csharp-body`) |
| `rules/justfile.md` | OpenCode | inlined into the rules file (generated slot `rule-justfile-body`) |
| `rules/csharp.md` | Codex | inlined into the `AGENTS.md` block (generated slot `rule-csharp-body`) |
| `rules/justfile.md` | Codex | inlined into the `AGENTS.md` block (generated slot `rule-justfile-body`) |

## Client-only wording (phrase slots with text for some clients and empty for others)

`text: ...` is the client's own wording; any other cell says why the slot is empty there.

| Slot | Claude Code | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `fresh-pc-setup-shared-ps1-1` | text: `Invoke-ClaudeJson`, which reads Claude's plugin list | gap: no Claude plugins (row `file:plugins.json`) | gap: same | gap: same |
| `gated-ship-push` | wording only: pre-bash's ask shows Claude Code's question | wording only: the ask rules show OpenCode's dialog | text: the guard refuses the push step; the user runs it | text: same as Codex |
| `gated-ship-worktree` | wording only: the ask shows Claude Code's question | wording only: the ask shows OpenCode's dialog | text: a forward-slash path so Codex's rule asks | text: the guard refuses `git worktree remove --force` |
| `global-frontmatter` | wording only: `CLAUDE.md` needs no frontmatter | wording only: `AGENTS.md` needs none | wording only: `AGENTS.md` needs none | text: `applyTo: "**"` (CLIENT-FACTS Copilot "`applyTo` patterns") |
| `heavy-background` | text: "or run it in the background" (Claude's background shell) | gap: no background shell recorded | gap: no background shell recorded | gap: an async shell is not probed |
| `heavy-shell` | wording only: Claude Code's Bash tool is Git Bash | wording only: OpenCode's `shell` is Git Bash (OPENCODE-FACTS §2) | text: (Git Bash; `--pwsh` for PowerShell) | text: same as Codex |
| `parallel-helpers-4` | text: "SendMessage, or" (message a running helper) | gap: no tool to message a running subagent recorded | text: `send_input` | gap: no tool to message a running subagent recorded |
| `rule-powershell-2` | text: "no hook noise," | wording only: the rule is the same | wording only | wording only |
| `session-closeout-1` | text: `.claude/launch.json` (the desktop app's preview servers) | gap: no launch file | gap: no launch file | gap: no launch file |
| `skills-index-1` | wording only: Claude Code's memory folder is its own, nothing to add | text: OpenCode has no memory of its own | text: separate from Codex's own memories | text: separate from Copilot's own memory |
| `tech-guides-command-line-bash-1` | text: "Claude Code" before the hook name | wording only: each client names its own hook | wording only | wording only |
| `worktree-item-pipeline-recovery-2` | text: read the Workflow run's `journal.jsonl` first | gap: no Workflow tool, so no journal; the recovery steps after it are the same | gap: same | gap: same |

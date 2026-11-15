# OpenCode facts this repo relies on

Checked on 2026-11-15 against OpenCode CLI **1.19.5** (the version of a local `npm install opencode-ai@1.19.5` folder). Every fact names its source:

- **[help]** the CLI's own `--help` output.
- **[probe]** a run of `opencode.exe` 1.19.5 with every config and data folder pointed at a scratch folder (`USERPROFILE`, `HOME` and the `XDG_*` variables), looking at `opencode debug config`, `debug paths`, `debug skill`, `debug agent` and `agent list`, or at a probe plugin that logged what it saw.
- **[skill]** the text of the built-in skill `customize-opencode`, which 1.19.5 ships and prints with `opencode debug skill` (the closest thing to an official statement of the 1.x config shapes).
- **[types]** the type definitions of `@opencode-ai/plugin` 1.19.5 and `@opencode-ai/sdk` (`dist/index.d.ts`, `dist/gen/types.gen.d.ts`) that OpenCode installs next to a config dir.
- **[binary]** a string search in `opencode.exe` (a name that exists in the program; its exact meaning is not proven by this).
- **[docs]** a page of https://opencode.ai/docs, fetched on the date above.
- **[old setup]** the owner's earlier OpenCode set-up notes, which checked the 1.x docs on 2026-11-02.

## 0. The one fact that shapes everything: 1.x and 2.x differ

| Fact | Source |
|---|---|
| OpenCode 2 exists. `winget search opencode` lists `Anomaly.OpenCode` 2.2.7 and `Anomaly.OpenCode.Desktop` 2.0.29. The npm package `opencode-ai` is still 1.19.5 (`npm view opencode-ai version`). | probe (winget, npm) |
| https://opencode.ai/docs now documents 2.x: a `permissions` **array** of `{action, resource, effect}` with the action `shell`, `agents`, `commands`, `plugins`, `providers`, `skills`, `subagent` tool. 1.19.5 does not accept that: it stops with `V2 permissions are not supported by OpenCode V1. Use V1 "permission" rules or run opencode2. permissions`. | docs (permissions, config, agents, tools); probe (a config with `permissions`) |
| 1.19.5 uses the 1.x shape: `permission` (object keyed by tool, `allow`/`ask`/`deny`, pattern maps), `agent`, `command`, `plugin`, `mcp`, `instructions`, `formatter`. | skill; probe (`debug config` accepted and echoed them); old setup |
| `opencode upgrade --major` "upgrade[s] to OpenCode 2 and remove[s] OpenCode 1"; a plain `upgrade` stays on 1.x. | help (`opencode upgrade --help`) |
| So this repo targets 1.x: the CLI is installed with `npm install -g opencode-ai@1.19.5` (not winget), `opencode.json` uses the 1.x keys, and `autoupdate` is `notify`. | decision, from the rows above |

Where the 2.x docs and 1.19.5 disagree, 1.19.5's behaviour (rows marked probe/skill/types) is what the repo follows.

## 1. Install and CLI

| Fact | Source |
|---|---|
| `opencode.exe` is `node_modules\opencode-windows-x64\bin\opencode.exe`, a self-contained program; `opencode --version` prints `1.19.5`. | probe |
| Commands: `opencode [project]` (TUI), `run [message..]`, `serve`, `web`, `attach`, `acp`, `mcp` (`add`, `list`, `auth`, `logout`, `debug`), `providers` (alias `auth`; `list`, `login [url]`, `logout`), `agent` (`list`), `models [provider]`, `stats`, `export`, `import`, `session`, `plugin <module>` (`-g`, `-f`), `upgrade [target]` (`-m curl\|npm\|pnpm\|bun\|brew\|choco\|scoop`, `--major`), `uninstall`, `github`, `pr`, `db`, `debug`. | help |
| `opencode providers login` is the sign-in; `opencode auth login` works through the alias. | help |
| `debug` subcommands: `config` (resolved config), `paths`, `skill`, `agent <name>`, `info`, `lsp`, `rg`, `file`, `snapshot`, `startup`, `scrap`, `v2`, `wait`. | help |
| Global flags: `--pure` (run without external plugins), `--print-logs`, `--log-level`. `run`/default: `-m provider/model`, `--agent`, `--variant`, `--format default\|json`, `--auto` ("auto-approve permissions that are not explicitly denied (dangerous!)"), `-c`, `-s`. | help |
| `opencode stats` has `--days`, `--tools`, `--models`, `--project`. | help |
| The docs' install page lists a standalone Windows zip and says "Windows package managers are not supported". It does not recommend WSL (the old setup note says the docs once did). | docs (/docs/); old setup |

## 2. Where the config lives (Windows)

| Fact | Source |
|---|---|
| Global config dir: `%USERPROFILE%\.config\opencode` (`opencode debug paths` prints `config`), data `%USERPROFILE%\.local\share\opencode`, cache `.cache\opencode`, state `.local\state\opencode`, temp `%TEMP%\opencode`. `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_CACHE_HOME` / `XDG_STATE_HOME` move them. | probe (`debug paths`, with and without `XDG_*`) |
| Files read from the global dir: `opencode.json` / `opencode.jsonc`, `AGENTS.md`, and the folders below. Credentials (`auth.json`) are in the data folder, not here. | skill; docs (rules); probe |
| Project config: `./opencode.json`, `./opencode.jsonc` or `.opencode/opencode.json` (walks up to the worktree root); project overrides global; scopes are deep-merged. | skill |
| `OPENCODE_CONFIG_DIR` adds one more config dir on top of the global one (an agent file and an `opencode.json` inside it were merged into the result). It does not replace the global dir. Also: `OPENCODE_CONFIG` (extra file), `OPENCODE_CONFIG_CONTENT` (inline JSON), `OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_PURE`. | probe; skill; binary |
| Config is loaded once at start; a running session keeps the old config. | skill |
| The config has no `env` key: `{"env": {...}}` raised no error but the key is absent from `opencode debug config`. Environment for commands comes from the plugin hook `shell.env` (section 8). | probe |
| `{env:NAME}` and `{file:path}` substitute inside JSON strings (a missing one becomes an empty string); `${NAME}` is not substituted. | skill; docs (config) |

## 3. Folder names

Both the singular and the plural spelling were loaded in 1.19.5 (an `agent/` file and an `agents/` file, a `command/` and a `commands/` file, all appeared in `debug config`). This repo uses the plural names, which the 2.x docs and [old setup] also use.

| Folder in the config dir | What | Source |
|---|---|---|
| `agents/<name>.md` (or `agent/`) | agent files; the file name is the agent name | probe; skill |
| `commands/<name>.md` (or `command/`) | slash commands; the file name is the command name | probe; skill |
| `skills/<name>/SKILL.md` (or `skill/`) | skills; also read: `~/.claude/skills/*/SKILL.md` and `~/.agents/skills/*/SKILL.md` | probe (`debug skill` listed the folder's skill); skill; docs (skills) |
| `plugins/*.js` and `plugins/*.ts` (or `plugin/`) | plugins, loaded without a config entry | probe (`debug config` showed `plugin: ["file:///.../plugins/probe.js"]`); skill |
| any other folder (`hooks/`, `scripts/`, `rules/`, `projects/`) | ignored by OpenCode; this repo uses them for its own files | probe (nothing complained) |

## 4. `opencode.json` (1.x)

| Fact | Source |
|---|---|
| Keys: `$schema` (`https://opencode.ai/config.json`), `username`, `model`, `small_model`, `default_agent`, `shell`, `logLevel`, `share` (`manual\|auto\|disabled`), `autoupdate` (`true\|false\|"notify"`), `snapshot`, `instructions` (array of paths/globs/URLs), `skills` (`{paths, urls}`), `references`, `agent`, `command`, `provider`, `disabled_providers`, `enabled_providers`, `mcp`, `plugin`, `permission`, `formatter`, `lsp`, `experimental`, `tool_output`, `compaction`. Unknown keys: the skill says they are rejected; a probe with `env` was silently dropped. | skill; probe |
| `model` is `provider/model-id` (always with a provider prefix). Agents take `model` and `variant` (the provider's reasoning effort, e.g. `high`). | skill; types (`variant`) |
| Providers differ per PC, so the repo sets no `model`, `small_model` or `provider`. | decision |
| Global `AGENTS.md` is `~/.config/opencode/AGENTS.md`; the project's `AGENTS.md` (also `CLAUDE.md`) is read from the cwd upward; all instruction files are combined. `~/.claude/CLAUDE.md` is read when no global `AGENTS.md` exists. `OPENCODE_DISABLE_CLAUDE_CODE=1` turns off all `.claude` support; `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` only `CLAUDE.md`; `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1` only `.claude/skills`; `OPENCODE_DISABLE_EXTERNAL_SKILLS=1` all external skill scans. | docs (rules); skill; binary |
| `instructions` entries are file paths or globs, or URLs (5 s fetch timeout). An absolute path is used here for `rules/machine.md` (the `<CFG>` token becomes the config dir). | docs (rules) |
| `opencode debug config` hides header values (`"Authorization": "***"`). | probe |

## 5. Agents

| Fact | Source |
|---|---|
| File: YAML frontmatter plus a body; the body is the prompt (do not also put `prompt:` in the frontmatter). Frontmatter fields: `name, model, variant, description, mode, hidden, color, steps, options, permission, disable, temperature, top_p`; any other field is moved into `options`. | skill; probe (`debug config` showed the body as `prompt`) |
| `mode`: `primary`, `subagent` or `all`. Built-in: `build`, `plan` (primary), `general`, `explore` (subagent), hidden `compaction`, `title`, `summary`. The `plan` agent denies edits. | skill; probe (`agent list`) |
| `permission:` inside an agent file overrides the top-level `permission`. | skill; probe |
| A subagent started by the `task` tool takes its model from its agent (or the parent's when none is set). The 2.x docs name the tool `subagent`; 1.19.5's permission key is `task`. | skill (permission keys); docs |

## 6. Permissions (1.x)

| Fact | Source |
|---|---|
| Per tool: `"allow"`, `"ask"`, `"deny"`, or an object `{pattern: action}`; **the last matching pattern wins**, so the catch-all `"*"` goes first. Keys: `read, edit, glob, grep, list, bash, task, external_directory, todowrite, question, webfetch, websearch, lsp, doom_loop, skill`; `todowrite, question, webfetch, websearch, doom_loop` take a flat action only. `edit` covers `write`, `patch` and `multiedit`. | skill; old setup |
| The default ruleset of the `build` agent: everything `allow`, `doom_loop: ask`, `external_directory: ask` (with exceptions for OpenCode's own tool-output and temp folders and for each skill folder), `.env` reads `ask`. | probe (`opencode debug agent build`) |
| `ask` shows a dialog in the TUI; `opencode --auto` / `opencode run --auto` approves every permission that is not explicitly `deny`. | help |
| Bash patterns: `"git push *"` style, wildcard `*`; the old setup used `"rm *"`, `"Remove-Item *"` as `ask` patterns. Whether a bash pattern also gates PowerShell is not documented: the repo only runs the bash tool (Git Bash). | old setup |
| A plugin can see and change a pending ask with the `permission.ask` hook (`output.status = "ask"\|"deny"\|"allow"`). This repo does not use it. | types |

## 7. Skills

| Fact | Source |
|---|---|
| `SKILL.md` frontmatter: `name`, `description` (a skill without a description is not offered to the model), optional `license`, `compatibility`, `metadata`. The skill id comes from the folder; the portable rule is lowercase kebab case, 1 to 64 characters, matching the folder name. | skill; docs (skills) |
| The model loads a skill with the `skill` tool; the user can load one with `@skill-id`. `permission.skill` can `allow`, `ask` or `deny` skills by id. | docs (skills) |
| `opencode debug skill` printed the skills of the scratch config dir plus the skills of the real `~/.claude/skills` (the external scan uses the real home even when `USERPROFILE` is redirected) and the built-in `customize-opencode`. | probe |
| Skills may carry other files (scripts, references) next to `SKILL.md`; the skill text refers to them by path (no `${...}` variable for the skill folder exists in 1.x). | docs (skills); this repo |

## 8. Plugins (1.x)

| Fact | Source |
|---|---|
| A plugin file is `export default async function (input) { return hooks }` (or any named export); every export of the file is called as a plugin, so helpers live in another module. A file in `plugins/` loads without a config entry. Plain `.js` with `import` statements of Node built-ins worked with no install step. | skill; probe |
| The plugin input: `{ client, project, directory, worktree, experimental_workspace, serverUrl, $ }`. `directory` was the cwd of the process; `worktree` was `/` outside a git repo. | types; probe |
| Plugins run inside `opencode.exe` (a Bun program): `process.execPath` is `opencode.exe`, `typeof Bun` is `"object"`, `process.versions.node` is a Node-compatible `26.3.0`. A plugin that must start `node` scripts therefore starts `node` from PATH. | probe |
| The plugin was loaded by `opencode agent list` and `opencode debug config` too (not only by a chat session). | probe |
| In a real `opencode run` (free model `opencode/big-pickle`, config applied by `bootstrap.ps1` to a scratch home) the model call failed with `Free usage limit reached`, but before it the guard plugin's `chat.message` hook had run with the real session id: `session-start.js` wrote `session-<id>.start` and `.snapshot` into the scratch temp folder, and the startup sweep wrote `busy-orphans.seen`. That shows the plugin loads in a real run, `chat.message` fires with `sessionID`, and a `node` child process starts from inside OpenCode. The log also showed `shell tool using shell` with Git's `usr\bin\bash.exe` (the bash tool runs Git Bash) and `init count=43` (the 42 skills of this repo plus the built-in one). | probe |
| Hooks and their shapes: `event({event})`, `config(cfg)`, `chat.message(input{sessionID,agent?,model?,messageID?}, output{message,parts})`, `chat.params`, `chat.headers`, `permission.ask(permission, output{status})`, `command.execute.before`, `tool.execute.before(input{tool,sessionID,callID}, output{args})`, `tool.execute.after(input{tool,sessionID,callID,args}, output{title,output,metadata})`, `shell.env(input{cwd,sessionID?,callID?}, output{env})`, `tool.definition`, `experimental.chat.system.transform(input{sessionID?,model}, output{system: string[]})`, `experimental.chat.messages.transform(input{}, output{messages:[{info, parts}]})` (the guard plugin appends a synthetic text part to a user message there), `experimental.session.compacting(input{sessionID}, output{context: string[], prompt?})`, `experimental.compaction.autocontinue`, `experimental.text.complete`, `dispose()`, plus object-shaped `tool`, `auth`, `provider`. | types (`@opencode-ai/plugin` `index.d.ts`) |
| A tool call is refused by throwing from `tool.execute.before` (the pattern used by OpenCode's own plugin examples); the SDK types do not state it. | not proven by a live run |
| Events (the `event` hook): `session.created`, `session.updated`, `session.deleted`, `session.idle` (`properties.sessionID`), `session.compacted`, `session.error`, `session.status`, `session.diff`, `message.updated`, `message.part.updated`, `permission.updated`, `permission.replied`, `file.edited`, `command.executed`, `todo.updated`, `vcs.branch.updated`, `server.connected`, `tui.*`, `pty.*`, `lsp.*`, `installation.updated`. There is no session-end or user-prompt-submit event. | types (`types.gen.d.ts`) |
| SDK calls used: `client.session.messages({path:{id}, query:{limit}})` returns `{data: [{info{role}, parts[]}]}`; `client.session.promptAsync({path:{id}, body:{parts:[{type:"text", text}]}})` sends a message without waiting. Parts: `{type:"text", text, synthetic?}`, `{type:"tool", tool, state{input,...}}`. | types |
| The 2.x docs describe a different plugin API (`Plugin.define`, `@opencode/plugin`, a `plugins` key). It does not apply to 1.19.5. | docs (build/plugins) |

## 9. Tools

Tool ids found as strings in the program (not proven by live calls): `bash`, `edit`, `write`, `multiedit`, `apply_patch`, `read`, `grep`, `glob`, `list`, `webfetch`, `websearch`, `todowrite`, `skill`, `task`, `question`, `lsp`. Argument names found as strings: `filePath`, `oldString`, `newString`, `replaceAll`, `content`, `patchText`, `workdir`, `command`, `timeout`. The `question` tool is enabled by `OPENCODE_ENABLE_QUESTION_TOOL`. Sources: binary; types (`tool` is the string id in `tool.execute.*`).

The guard plugin maps `edit`, `write`, `multiedit` and `apply_patch`/`patch` to the Claude hook payloads and leaves every other tool alone; a tool it does not know passes.

## 10. MCP servers

| Fact | Source |
|---|---|
| `mcp` is an object keyed by server name. Local: `{type:"local", command:[...], enabled, environment:{}}`; remote: `{type:"remote", url, enabled, headers:{}}`; `type` is required, `command` is an array, `enabled:false` switches a server off. `{env:VAR}` works in header values. | skill |
| `opencode mcp add\|list\|auth\|logout\|debug`. | help |

## 11. Formatters

The skill lists `"formatter": false` (turns formatting off). With a config that has no `formatter` key, a real run of 1.19.5 logged `all formatters are disabled` (and `all LSPs are disabled`), so nothing is formatted unless the config enables formatters. The repo leaves `formatter` unset and formats and lints through its own step (`hooks/cc/post-edit-write.js`: prettier, eslint --fix, biome, ruff, rustfmt, gofmt, PSScriptAnalyzer). Sources: skill; probe (`opencode run --print-logs --log-level DEBUG`, which stopped at the model call); docs (formatters).

## 12. Environment variables found in the program

`OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_PURE`, `OPENCODE_DISABLE_DEFAULT_PLUGINS`, `OPENCODE_DISABLE_CLAUDE_CODE`, `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT`, `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS`, `OPENCODE_DISABLE_EXTERNAL_SKILLS`, `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_MODELS_FETCH`, `OPENCODE_GIT_BASH_PATH`, `OPENCODE_ENABLE_QUESTION_TOOL`, `OPENCODE_PERMISSION`, `OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS`, `OPENCODE_SERVER_PASSWORD`, `OPENCODE_DB`. Source: binary.

## 13. Not found in OpenCode 1.19.5 (the README's "Not translated" list builds on this)

A Stop or SessionEnd hook, a UserPromptSubmit hook, a PermissionRequest hook with permission modes (the nearest: `permission.ask`, the `plan` agent, `--auto`), a SessionStart hook (the nearest: the first `chat.message` of a session), an `env` section in the config, a project memory folder, plan-mode approval, per-agent concurrency limits, a model/effort pair on the `task` tool, a Workflow tool, an Artifact/preview tool, a plugin marketplace, a usage-reading tool (the nearest: `opencode stats`). Sources: probe; types; docs; absence in the strings above (absence is not a proof).

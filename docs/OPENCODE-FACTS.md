# OpenCode facts this repo relies on

Checked on 2026-11-15 against **OpenCode 2.0.29**, the version OpenCode Desktop (winget `Anomaly.OpenCode.Desktop`) bundles as `%LOCALAPPDATA%\Programs\@opencodedesktop\resources\opencode-cli.exe` (OpenCode Desktop 2.3.0, probed on this PC on 2026-11-17, installs into `@opencode-aidesktop` instead; `clients/opencode/install.ps1` looks in both). Section 9 lists what the 2.3 types and docs changed; where it differs from a probe of 2.0.29 below, section 9 is what the code follows. Every fact names its source:

- **[probe]** a run of that `opencode-cli.exe` with every config and data folder pointed at a scratch folder (`USERPROFILE`, `HOME` and the `XDG_*` variables), with a probe plugin that logged every hook event it received (`opencode run --format json`, the free built-in model), or `opencode debug config|agents|paths`.
- **[types]** the type definitions of `@opencode/plugin` 2.3.0 (`dist/promise/*.d.ts`), read from the npm package.
- **[schema]** https://opencode.ai/config.json, fetched on the date above.
- **[docs]** a page of https://opencode.ai/docs (the V2 pages, including `/docs/migrate-v1/` and `/docs/build/plugins/migrate-v1/`), fetched on the date above.

## 0. OpenCode 1 and 2

| Fact | Source |
|---|---|
| OpenCode Desktop runs its own bundled CLI (2.x), not an `opencode` on PATH. The npm package `opencode-ai` is still the 1.x line (1.19.5); winget `Anomaly.OpenCode` is the 2.x CLI. | probe; docs |
| OpenCode 2 reads an OpenCode 1 config: it converts `permission`, `autoupdate`, the flat `mcp` map and the like in memory (`opencode debug config` printed a `permissions` array and `update` for a 1.x file) and leaves the file as it is. A 1.x plugin does not load: `failed to load plugin … Plugin must export a default definition with an id and an effect or setup function`. | probe |
| OpenCode 1.19.5 rejects 2.x configs (`V2 permissions are not supported by OpenCode V1`), so the repo targets OpenCode 2 only. | probe (2026-11-15, on 1.19.5) |
| A 2.x `run` starts a background server (`opencode-cli.exe serve --service`) that outlives the command; `opencode service stop` ends it. | probe |

## 1. Where the config lives (Windows)

| Fact | Source |
|---|---|
| Global config dir: `%USERPROFILE%\.config\opencode`; data `.local\share\opencode`, cache `.cache\opencode`, state `.local\state\opencode`, temp `%TEMP%\opencode`. `XDG_*` move them (`opencode debug paths`). | probe |
| `OPENCODE_CONFIG` (a custom config file path) and `OPENCODE_CONFIG_DIR` (a custom config directory) move OpenCode's config; both are in `ownedPaths`, so the other clients refuse them. | docs (https://opencode.ai/docs/config/); probe 2.3.0, 2026-11-25 (section 11, row "Config order": both are read, `OPENCODE_CONFIG_DIR` in place of the config dir) |
| The config is read at start; the desktop app and the background service keep the old config until restarted. | docs; probe |
| OpenCode 2 writes `service.json` (the background server's password) into the config dir. | probe |
| OpenCode keeps its login tokens in `auth.json` and its MCP servers' OAuth tokens in `mcp-auth.json`, both in the data dir (`~/.local/share/opencode`, or `$XDG_DATA_HOME/opencode`). `client.json` `credentialPaths` lists these four paths; the guards refuse each by whole path (the same names elsewhere stay readable). | docs (https://opencode.ai/docs/providers/); SECRETS-06 live probe (guard refusals in a scratch home); 2026-11-25 |

## 2. `opencode.json` (2.x)

| Fact | Source |
|---|---|
| Root keys: `$schema`, `shell`, `model`, `default_agent`, `update` (`disable\|notify\|auto`), `share` (`manual\|auto\|disabled`), `username`, `permissions`, `policies`, `agents`, `snapshots`, `watcher`, `formatter`, `lsp`, `media`, `tool_output`, `mcp`, `compaction`, `skills`, `commands`, `instructions`, `references`, `websearch`, `plugins`, `worktree`, `warming`, `providers`, `experimental`; deprecated 1.x names are still listed (`permission`, `agent`, `command`, `plugin`, `autoupdate`, `provider`, `small_model`, …). | schema |
| `shell` is a string: the program the shell tool and terminals run. Without it the shell tool on Windows ran **Windows PowerShell 5.1** (`powershell.EXE`); with `"shell": "C:\\Program Files\\Git\\bin\\bash.exe"` it ran Git Bash (`$0` = `/usr/bin/bash`). | schema; probe |
| `experimental.todo: true` gives agents the `todowrite` tool. | schema; docs (config) |
| `instructions` entries are paths, globs or URLs; an absolute path is used for `rules/machine.md`. The model saw its text. | schema; probe |
| `mcp.servers.<name>`: `{type: "local", command: [...], environment?, disabled?}` or `{type: "remote", url, headers?, disabled?}`; `disabled: true` switches a server off (1.x: `enabled: false`); `timeout` is `{catalog, execution}`. `{env:NAME}` works in values. | schema; docs (mcp-servers, migrate-v1) |
| `agents.<name>.model` is `provider/model#variant`; `opencode debug agents` showed a JSON `agents.reviewer.model` of `anthropic/claude-opus-5-5#high` merged into the Markdown agent `reviewer` as `{providerID, id, variant: "high"}`. | probe; docs (agents) |
| Global `AGENTS.md` (`~/.config/opencode/AGENTS.md`) and the project's `AGENTS.md` are read; **`CLAUDE.md` is not** (a `~/.claude/CLAUDE.md` marker never reached the model). | docs (instructions, migrate-v1); probe |

## 3. Permissions (2.x)

| Fact | Source |
|---|---|
| `permissions` is an ordered list of `{action, resource, effect}`; `effect` is `allow\|ask\|deny`; **the last matching rule wins**; agent rules come after the global ones. `*` matches any text including `/`, `?` one character, a pattern ending in ` *` also matches the bare command, backslashes count as `/`, case is ignored on Windows. | docs (permissions) |
| Actions: `read`, `edit` (covers `edit`, `write`, `patch`), `glob`, `grep`, `shell`, `subagent`, `skill`, `question`, `webfetch`, `websearch`, `external_directory`, `execute`, `<server>_<tool>` for MCP tools. 1.x `bash` is `shell`, `task` is `subagent`. | docs (permissions, migrate-v1) |
| A shell call's resource is the command text (`resources: ["echo probe-shell"]`). | probe |
| `opencode run` cannot show a dialog: an `ask` comes back to the model as `This non-interactive run cannot ask the user for permission, so the request was rejected`; `run --auto` approves every permission that is not explicitly denied. | probe; help (`run --help`) |

## 4. Agents, commands, skills

| Fact | Source |
|---|---|
| Agent files: `agents/<name>.md` in the config dir; frontmatter `description`, `mode` (`primary\|subagent\|all`), `model` (`provider/model#variant`), `permissions` (a list of rules), `steps`, `hidden`, `color`, `disabled`; the body is the system prompt. A file that uses `permissions` is read as 2.x and its 1.x fields are dropped. Built-in: `build`, `plan`, `general`, `explore`, hidden `compaction`, `title`, `summary`. | docs (agents); probe (`debug agents` listed this repo's three agents with their rules) |
| The first `opencode debug agents` call right after the background server starts printed `[]`; the next call listed the agents. | probe |
| Commands: `commands/<name>.md`, frontmatter `description`, `agent`, `model`, `subagent`; the body is the template (`$ARGUMENTS`). | docs (commands) |
| Skills: `skills/<id>/SKILL.md` in the config dir, plus `~/.claude/skills` and `~/.agents/skills`. A skill id in both the config dir and `~/.claude/skills` loaded once, from the config dir (its description, not the `~/.claude` copy's); a skill only in `~/.claude/skills` loaded too. `ctx.skill.list()` listed 46 skills for this repo's 42 plus built-ins and the probe's. No V2 page names a variable that turns the `~/.claude` scan off. | probe; docs (skills) |

## 5. Plugins (2.x)

| Fact | Source |
|---|---|
| A `.js` file directly in `plugins/` of the config dir is loaded; its default export must be `{ id, setup(ctx) }` (`Plugin.define` only returns its argument); `setup` may return a cleanup function. Plain `.js` importing Node built-ins needs no install. | types (`plugin.d.ts`); docs (build/plugins); probe |
| Plugins run inside `opencode-cli.exe` (`process.execPath`), so a plugin that starts `node` scripts takes `node` from PATH. `ctx.location.directory` is the project folder. | probe |
| `ctx.tool.hook("execute.before", e)`: `e = {tool, sessionID, agent, messageID, id, input}`; a thrown Error reached the model as the tool's error, word for word. | types; probe |
| `ctx.permission.hook("evaluate", e)` runs after `execute.before` of the same call (`e.source.id` is the call's `id`): `{sessionID, agent, action, resources, metadata?, source, effect, message?}`; setting `effect = "ask"` turned an allowed shell command into a permission request. | types; probe |
| `ctx.tool.hook("execute.after", e)`: `e.status` `completed` with `e.result = {output, content: [{type: "text", text}], metadata}`, or `error` with `e.error`; a text part pushed onto `e.result.content` reached the model. | types; probe |
| `ctx.shell.hook("create.before", e)`: `{command, cwd, timeout, shell, env}`; a value set in `e.env` was in the command's environment. | types; probe |
| `ctx.session.hook("prompt", e)`: `{sessionID, messageID, prompt: {text, files}, metadata?, delivery}`; `metadata` set here is stored on the user message and comes back as `message.metadata` in later `context` events. | types; probe |
| `ctx.session.hook("context", e)`: every model request, `{sessionID, agent, model, system: [{type: "text", text}], messages: [{role, content: [...], metadata?}], tools, options}`; text pushed onto `e.system` and onto a user message's `content` reached the model. It also runs for OpenCode's own `title` requests. | types; probe |
| `ctx.session.hook("compaction", e)`: the compaction request, the same shape as `context`. | types |
| `ctx.session.hook("experimental.idle", e)` did not fire in `opencode run`. | probe |
| `ctx.event.subscribe()` streams events: `session.created`, `session.execution.started`, `session.step.started`, `session.text.ended` (`text`), `session.step.ended`, `session.execution.succeeded`, `session.inbox.*`, `session.renamed`, `session.usage.updated`, … (`properties.sessionID`). | types; probe |
| `ctx.session.synthetic({sessionID, text})` after `session.execution.succeeded` queued the text and started a new turn in that session (the model answered it). | types; probe |

## 6. Tools (2.x)

Probe-observed ids and inputs: `shell {command, workdir?, timeout?}`, `write {path, content}`, `edit {path, oldString, newString, replaceAll?}`, `read {path}`, `glob`, `grep`, `question`, `patch {patchText}` (only for some models), `skill`, `subagent`, `execute` (Code Mode), `webfetch`, `websearch`. 1.x used `bash`, `filePath`, `multiedit`, `apply_patch`, `task`. Sources: probe; docs (tools).

## 7. Formatters

OpenCode formats nothing unless the config enables its formatters (`formatter: true` or entries); the repo leaves `formatter` unset and formats and lints through its own step (`hooks/cc/post-edit-write.js`). Sources: docs (formatters).

## 8. Not found in OpenCode 2.0.29 (the README's "Not translated" list builds on this)

A hook that holds a session open the way Claude Code's Stop hook does (the nearest: a follow-up message after `session.execution.succeeded`), a SessionEnd event (the nearest: the plugin's cleanup), permission modes a plugin can read (the nearest: the `plan` agent, `--auto`), a project memory folder, per-agent concurrency limits, a model/effort pair on the `subagent` tool, a Workflow tool, an Artifact/preview tool, a plugin marketplace for Claude plugins, a usage-reading tool (the nearest: `opencode stats`). Sources: types; docs; probe.

## 9. OpenCode 2.3 (what changed since the 2.0.29 probe)

Read on 2026-11-18 from the 2.3.0 type definitions (**[types 2.3]**: `@opencode/plugin` `dist/promise/session.d.ts`, `@opencode/schema` `dist/session.d.ts` and `dist/session-event.d.ts`, read on unpkg.com) and the docs pages named. Not probed on 2.3: a fact marked "not probed" may differ in the running app.

| Fact | Source |
|---|---|
| Event payloads are under `data`, not `properties` as 2.0.29 sent them: `session.created` `data: {sessionID, parentID?, ...}`, `session.execution.succeeded\|failed\|interrupted` `data: {sessionID, ...}` (interrupted: `reason` `user\|shutdown\|superseded\|inactivity`), `session.synthetic` `data: {sessionID, text, description?, metadata?}`. | types 2.3 |
| A session's info has an optional `parentID` (the session that started it: a `subagent` call's child session) and an optional `agent`; `session.created` carries the `parentID`. | types 2.3 |
| Session hooks: `fork`, `prompt`, `context`, `compaction`, `generate`, `title` (its own event, with an optional `result` that skips the model request), `model.request`, `retry`, `experimental.idle` and a few transport ones. Whether `context` still runs for title requests on 2.3 is not probed. A prompt's `delivery` is `steer\|queue`. | types 2.3 |
| Built-in tools: `read`, `glob`, `grep`, `edit`, `write`, `patch`, `shell`, `webfetch`, `websearch`, `experimental_image_generate`, `question`, `skill`, `subagent`, `execute`. `shell` takes `workdir`, `timeout` and `background` ("Set `background` to true for a dev server or another long-running process"). An MCP tool's id and permission action is `<server>_<tool>`. `subagent` takes an agent, a `description` and a `prompt`, no model; it returns the child session's id, which continues that child. | docs (https://opencode.ai/docs/tools/) |
| This setup does not use `shell` `background` (decision of e8a6a70, kept in audit3 Z5-05): the stop guard tracks background tasks through `client.json` `backgroundTasks`, which is empty for OpenCode because no launch or finish text of a background shell is known, so a background run could outlive its agent unseen; how its output and a finish reach the model is not probed. The rules therefore say "background shells are not used here" and run long jobs in one foreground `heavy.mjs` call. | repo decision, 2026-11-24 |
| Skills: a Markdown file directly in a skills folder is a skill (`skills/review.md`); below it only files named `SKILL.md` count. On an id clash the config dir's copy beats `~/.claude/skills` and `~/.agents/skills`, as the 2.0.29 probe showed (section 4; not re-probed on 2.3); the page also lists the project's `.opencode/skills` and explicit `skills` config entries as sources. No variable or config key stops the `~/.claude/skills` or `~/.agents/skills` scan; a `skill` permission rule with `deny` hides matching skills. No `OPENCODE_DISABLE_CLAUDE_CODE*` variable is named on the config or skills page (not probed). | docs (https://opencode.ai/docs/skills/, https://opencode.ai/docs/config/) |
| Config files: JSON and JSONC (`opencode.json(c)`), the global `~/.config/opencode/` one first, then the project's from its root down to the folder OpenCode runs in, then every `.opencode/` config (each overrides every direct file), the system config last; keys that do not clash are kept. Which of `opencode.json` and `opencode.jsonc` wins when one folder holds both is not documented. `shell` sets "the shell used by the terminal and shell tools". | docs (https://opencode.ai/docs/config/) |
| The plugin's `ctx.session` holds the client's session API, `get` among it: `ctx.session.get({ sessionID })` resolves to the session's info (`id`, optional `parentID` and `agent`, ...); `synthetic` takes `{sessionID, text, id?, description?, metadata?, delivery?, resume?}`. | types (`@opencode/plugin` 2.3.0 `dist/promise/session.d.ts`: `SessionDomain` = `SessionApi` + hooks; `@opencode/client` 2.3.2 `dist/promise/client.d.ts` and `dist/promise/generated/types.d.ts`: `SessionGetInput {sessionID}`, `SessionInfo`; read on unpkg.com 2026-11-18); probe 2.3.0, 2026-11-25 (section 10, row "`ctx.session.get`") |
| Live run on 2.3.0: `opencode-cli run` of OpenCode Desktop 2.3.0 with this repo's install (free model) showed a guard refusal thrown in `execute.before` reaching the model, the session-start note pushed in `session.hook("context")` reaching it, and the stop check's follow-up turn (`ctx.session.synthetic` after `session.execution.succeeded`) running in the background service and showing in the saved session. It does not show which field the event payload used: the guards read `data` and fall back to `properties`. Not exercised by it: `effect = "allow"` in `evaluate`, the `plan` agent's edit rule and `ctx.session.get` (all three probed on 2026-11-25, sections 10 and 11), `shell` `background`. | README "Verified" (OpenCode 2), 2026-11-17 |
| Live check 2026-11-27 on 2.3.0 after the audit3 install: `opencode-cli run` (bundled `%LOCALAPPDATA%\Programs\@opencode-aidesktop\resources\opencode-cli.exe`, free model) got `find` refused with "hook pre-bash: find is blocked. Use: fd."; `opencode-cli service stop` afterwards left no `opencode-cli` process. | live |

## 10. Permission evaluation without dialogs (read 2026-11-24)

Read from the OpenCode 2 docs pages named on 2026-11-24, then probed on 2026-11-25 with OpenCode Desktop 2.3.0's bundled `%LOCALAPPDATA%\Programs\@opencode-aidesktop\resources\opencode-cli.exe` (`opencode v2.3.0`) by its full path, as section 0 describes: scratch `USERPROFILE`, `HOME` and `XDG_*`, a probe plugin (`evaluate` and `execute.before` logging, `ctx.session.get` per call), `opencode run --format json` with the free `opencode/big-pickle` and `opencode/deepseek-v4.1-flash-free` models.

| Fact | Source |
|---|---|
| "If no rule matches, the effect is `ask`"; the effects are `allow`, `deny` and `ask`; the last matching rule wins; global rules come first, an agent's rules are appended after. The built-in `plan` agent "allows questions and denies edits except files under `~/.opencode/plan`". | docs (https://opencode.ai/docs/permissions/); probe 2.3.0, 2026-11-25: `opencode run --agent plan` asked to `edit` a project file got the tool error `Cannot use edit to modify files outside the Plan directory: <home>\.opencode\plan` and the file stayed unchanged; the denied edit fired `execute.before` but no `evaluate` event (a deny never reaches the hook); the model of the first runs declined to call `edit` at all |
| A subagent "uses its own configured permissions", not its parent's. | docs (https://opencode.ai/docs/agents/); probe 2.3.0, 2026-11-25: a `subagent` call (`general`) ran a child session whose `read` call evaluated with `agent=general`; its own rules were not told apart from the global ones in that run |
| `ctx.session.get({ sessionID })` on 2.3.0: the child session of a `subagent` call returned `{id, parentID: <the calling session>, agent: "general"}`; a top-level `build` session returned `{id}` only (no `parentID`), a `plan` session `{id, agent: "plan"}`. | probe 2.3.0, 2026-11-25 |
| The plugin hook `ctx.permission.hook("evaluate", async (event) => {...})` gets `sessionID, agent?, action, resources, metadata?, source?, effect, message?`; setting `event.effect = "allow"` allows the call; an explicit configured `deny` "never reaches the hook". The guards use this to lift every `ask` except the `edit` action to `allow` (no dialogs in plan mode or for shell commands), while their own pending asks keep the dialog. | docs (https://opencode.ai/docs/build/plugins/server); probe 2.3.0, 2026-11-25: with a config rule `external_directory` `*` `ask`, `opencode run` rejected a `read` outside the project (`This non-interactive run cannot ask the user for permission, so the request was rejected`); with a plugin whose `evaluate` set `effect = "allow"` on that ask (log: `before=ask after=allow`), the same `read` ran and returned the file's text |

## 11. What the guards plugin assumes without a recorded source (listed 2026-11-25)

`clients/opencode/files/hooks/guard-core.mjs` relies on the items below, which no type or docs row above holds. The probes of 2026-11-25 (OpenCode 2.3.0, section 10's set-up) settled the first two; the others stay unrecorded.

| Assumption | Status |
|---|---|
| Code Mode: the tool calls an `execute` script makes do not fire `execute.before`, so the guards refuse `execute`. A reading of the 2.3 binary (audit A4, 2026-11) points to them firing. | probe 2.3.0, 2026-11-25: `execute` exists and fired `execute.before` for itself; its script saw no `read` tool (`Unknown tool 'read'. Did you mean tools.opencode.read_mcp_resource?`), so the scratch set-up had no tool to call from a script and no nested call was observed; whether an MCP tool's nested call fires `execute.before` is not settled, so the refusal stays |
| Config order: the guards read the files in OpenCode's own order, which `opencode-cli debug config` listed (later wins) with one distinct `shell` per place: the config dir (`%USERPROFILE%\.config\opencode`, or `OPENCODE_CONFIG_DIR` when set: it takes the config dir's place and the default dir is then not read), `OPENCODE_CONFIG` (after the config dir, before the project), the project's files (run in a subfolder, the git root's file was listed; the order of folders between the root and the working folder is the docs'), then their `.opencode/` files, then the system config `%ProgramData%\opencode` last; in one folder `opencode.json` comes before `opencode.jsonc`, so the `.jsonc` wins. | probe 2.3.0, 2026-11-25 (`opencode-cli debug config`, a scratch `ProgramData`; the background service stopped between runs, because it keeps the environment it started with) |
| `ctx.event.subscribe({ signal })` takes an `AbortSignal` that ends the stream, and the cleanup function `setup` returns is awaited when OpenCode closes. | not recorded (section 5 records only that `setup` may return a cleanup function) |
| Tool ids `todoread` and `invalid` (OpenCode's own, passed unguarded); `session.text.ended` still sent on 2.3 with a `text` field (section 5 records it for 2.0.29). | not recorded for 2.3 |
| A share link holds `opencode.ai/s/` (an attribution pattern of `hooks/cc/client.json`). | not recorded |
| `OPENCODE_GIT_BASH_PATH` names Git Bash for the scripts (`gitBashEnv` of `hooks/cc/client.json`): a variable of the old OptimizeOpenCodeForPc scripts (`.agents/project/DESIGN.md`, "Measured differences between A and B", scripts); whether OpenCode itself reads it is not recorded. | not recorded |

# Client facts

Facts each client port relies on (rule: `AGENTS.md`, "Client facts"). `Verified`: `run` = seen on this PC (Windows 11), `doc` = documented only, not run. A fact that is not listed was not checked. Raw probe artifacts stay outside the repo (copilot and codex probe folders under the owner's `%TEMP%`, 2026-11-16). Sources named `legacy/...` are files of the T0 merge commit 50166dd (read them with `git show 50166dd:<path>`); the `legacy/` folder was removed in T16.

## Claude Code

Version: the installed release on the owner's PC (not re-probed for this file; facts come from the repo's working hooks and Claude Code docs). Date: 2026-11-16. OS: Windows 11.

| Fact | Value | Source | Verified |
|---|---|---|---|
| Config home | `%USERPROFILE%\.claude`; env `CLAUDE_CONFIG_DIR` overrides it | `legacy/claude-pc/claude/hooks/cc/lib.js:150-152`; `legacy/claude-pc/bootstrap.ps1:22` | run |
| Global instructions | `<cfg>/CLAUDE.md`; project `CLAUDE.md` (may `@import` `AGENTS.md`); size cap not recorded | `legacy/claude-pc/claude/CLAUDE.md`; `CLAUDE.md` of this repo | run |
| Skills | `<cfg>/skills/<id>/SKILL.md` | `legacy/claude-pc/claude/skills/` | run |
| Agents | `<cfg>/agents/*.md`; frontmatter `tools`, `model`, `effort` | `.agents/project/DESIGN.md:9` | run |
| Hook config | `<cfg>/settings.json`, key `hooks.<Event>[{matcher, hooks:[{type:"command", command, timeout}]}]` | `legacy/claude-pc/claude/settings.json:64-146` | run |
| Events used | SessionStart (matcher `startup`), UserPromptSubmit, PreToolUse, PostToolUse, PermissionRequest, Stop, SubagentStop (2026-11-18), SessionEnd | `legacy/claude-pc/claude/settings.json:64-146` | run |
| Payload (stdin JSON) | `tool_name`, `tool_input`, `cwd`, `session_id`, `permission_mode`, `transcript_path`, `stop_hook_active` | `.agents/project/DESIGN.md:20`; `legacy/claude-pc/claude/hooks/cc/stop.js:114` | run |
| Shell tool names | `Bash`, `PowerShell` (matcher `Bash\|PowerShell`); edit tools `Edit`, `MultiEdit`, `Write`, `NotebookEdit` with `file_path`, `old_string`, `new_string`, `content` | `legacy/claude-pc/claude/settings.json:98,113`; `.agents/project/DESIGN.md:22` | run |
| Block | exit 2 + stderr text; the stderr reason reaches the model | `legacy/claude-pc/claude/hooks/cc/lib.js:93-96`; seen this session (a blocked `wc` printed its replacement hint) | run |
| Block / ask via JSON | stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny\|ask","permissionDecisionReason":"..."}}` | `legacy/claude-pc/claude/hooks/cc/pre-bash.js:2085-2117` | run |
| `ask` | supported (PreToolUse `permissionDecision:"ask"`) | `legacy/claude-pc/claude/hooks/cc/pre-bash.js:2092` | run |
| PermissionRequest allow | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` | `legacy/claude-pc/claude/hooks/cc/permission-request.js:31` | run |
| Context injection | SessionStart and UserPromptSubmit plain stdout is added as context | `legacy/claude-pc/claude/hooks/cc/session-start.js:74`; `user-prompt-submit.js:46-50` | run |
| Stop continuation | Stop hook exit 2 + stderr makes the model continue; `stop_hook_active:true` on the forced turn (guard against loops) | `legacy/claude-pc/claude/hooks/cc/stop.js:114-134` | run |
| Trust gates | none for user-level `settings.json` hooks | not needed by any repo code | doc |
| Shell on Windows | Git Bash (path in env `CLAUDE_CODE_GIT_BASH_PATH`); the `PowerShell` tool is separate | `legacy/claude-pc/bootstrap.ps1:491`; `.agents/project/DESIGN.md:6` | run |
| Sandbox default | none; permission modes `default`, plan, bypassPermissions | `legacy/claude-pc/claude/hooks/cc/pre-bash.js:2083-2095` | run |
| Native config we merge | `settings.json` (`env`, `hooks`, permissions, plugins), `plugins.json` | `legacy/claude-pc/bootstrap.ps1:392-580`; `.agents/project/DESIGN.md:38` | run |
| Data outside `~/.claude` | folders `%APPDATA%\Claude` (exists) and `%LOCALAPPDATA%\claude-cli-nodejs` (exists); `~/.local/share/claude` and `~/.local/state/claude` (absent here, listed as the XDG-style spellings); existence only, contents not read. The other clients list them in `foreignRoots`, Claude's `ownedPaths` | probe of this PC, 2026-11-17 | run |
| Background tasks in the transcript | a `run_in_background` shell's tool result: `Command running in background with ID: <id>. Output is being written to: ...`; a background agent's: `Async agent launched successfully. ... agentId: <id>`; each finish arrives as a user entry `<task-notification>\n<task-id><id></task-id>...<status>completed</status>` (also inside a subagent's transcript for its own tasks); a task stopped with TaskStop gets no notice, only the stop's tool result `{"message":"Successfully stopped task: <id> (<command>)",...}` | session and subagent transcripts of this PC, 2026-11-18 | run |
| Subagent transcript, SubagentStop | `<transcript without .jsonl>/subagents/agent-<agentId>.jsonl`; SubagentStop payload `hook_event_name:"SubagentStop"`, `agent_id`, `agent_transcript_path`, `stop_hook_active`; exit 2 + stderr keeps the agent working | folder seen on this PC 2026-11-18; payload fields from the Claude Code hooks docs | doc |
| A background shell's process | `bash.exe -c "source <snapshot> ... && eval '<command>' < /dev/null && pwd -P >| <temp>/claude-<n>-cwd"`, a direct child of `claude.exe`, with its own `bash.exe` child; the command line carries neither the task id nor the output file | probe of this PC, 2026-11-18 | run |
| Claude desktop app package | folder `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc` (exists; the MSIX package of the Claude desktop app); existence only. Listed in Claude's `ownedPaths` and the other clients' `foreignRoots` | probe of this PC, 2026-11-17 | run |

### Gaps and workarounds (Claude Code)
- Size cap of `CLAUDE.md` and the opt-out of foreign skill folders are not recorded: none are needed (Claude reads only its own tree).
- Plan/bypass logic and `permission-request.js` exist for Claude Code and OpenCode only (`.agents/project/DESIGN.md:24`).

## OpenCode 2

Version: 2.0.29 (OpenCode Desktop's bundled `opencode-cli.exe`; plugin types `@opencode/plugin` 2.3.0). Date: 2026-11-15. OS: Windows 11. All facts below are copied from `docs/OPENCODE-FACTS.md` (line numbers in Source); `run` there = its probe.

| Fact | Value | Source | Verified |
|---|---|---|---|
| Config home | `%USERPROFILE%\.config\opencode`; data `.local\share\opencode`, cache `.cache\opencode`, state `.local\state\opencode`, temp `%TEMP%\opencode`; `XDG_*` variables move them | OPENCODE-FACTS.md:23; `opencode debug paths` | run |
| Global instructions | `<cfg>/AGENTS.md` and the project's `AGENTS.md`; `CLAUDE.md` is not read; `instructions` entries (paths, globs, URLs) add files; size cap not recorded | OPENCODE-FACTS.md:34,37 | run |
| Skills scanned | `<cfg>/skills/<id>/SKILL.md`, plus `~/.claude/skills` and `~/.agents/skills`; the config dir's copy wins on an id clash; no documented opt-out | OPENCODE-FACTS.md:55 | run |
| Agents | `<cfg>/agents/<name>.md`; frontmatter `description`, `mode`, `model` (`provider/model#variant`), `permissions` (list), `steps`, `hidden`, `color`, `disabled` | OPENCODE-FACTS.md:52 | run |
| Hook mechanism | JS plugin in `<cfg>/plugins/*.js`, default export `{ id, setup(ctx) }`; no `hooks.json` | OPENCODE-FACTS.md:61 | run |
| Events | `ctx.tool.hook("execute.before"\|"execute.after")`, `ctx.permission.hook("evaluate")`, `ctx.shell.hook("create.before")`, `ctx.session.hook("prompt"\|"context"\|"compaction")`, `ctx.event.subscribe()` (`session.execution.succeeded`, ...) | OPENCODE-FACTS.md:63-71 | run |
| Payload names | tool ids `shell {command, workdir?, timeout?}`, `write {path, content}`, `edit {path, oldString, newString, replaceAll?}`, `patch {patchText}`; hook event `{tool, sessionID, agent, messageID, id, input}` | OPENCODE-FACTS.md:63,76 | run |
| Block | throw an Error in `execute.before`; the message reaches the model word for word | OPENCODE-FACTS.md:63 | run |
| `ask` | `ctx.permission.hook("evaluate")` with `effect = "ask"` turns an allowed call into a permission request; in `opencode run` an ask is rejected | OPENCODE-FACTS.md:46,64 | run |
| Context injection | push text onto `e.system` or a user message's `content` in `session.hook("context")`; it reached the model | OPENCODE-FACTS.md:68 | run |
| Stop continuation | no Stop hook; nearest: `ctx.session.synthetic({sessionID, text})` after `session.execution.succeeded` starts a new turn | OPENCODE-FACTS.md:72,84 | run |
| Trust gates | none found | OPENCODE-FACTS.md | run |
| Shell on Windows | Windows PowerShell 5.1 by default; root key `shell` (string) switches it, e.g. Git Bash | OPENCODE-FACTS.md:32 | run |
| Permissions | `permissions` list of `{action, resource, effect}`, effect `allow\|ask\|deny`, last match wins; `opencode run --auto` approves all not denied | OPENCODE-FACTS.md:43,46 | doc + run |
| Native config we merge | `opencode.json`: `shell`, `model`, `permissions`, `agents`, `instructions`, `mcp.servers`, `experimental.todo`, `skills`, `plugins` | OPENCODE-FACTS.md:31-36; https://opencode.ai/config.json | doc |
| Desktop app data | folder `%APPDATA%\ai.opencode.desktop` (exists); existence only. Listed in OpenCode's `ownedPaths` and the other clients' `foreignRoots` | probe of this PC, 2026-11-17 | run |
| Config overrides | `OPENCODE_CONFIG` (a custom config file path) and `OPENCODE_CONFIG_DIR` (a custom config directory) move the config; both are in OpenCode's `ownedPaths` | OPENCODE-FACTS.md:24 | doc; not probed on 2.3 |
| OpenCode 1 | 1.x configs are converted in memory by 2.x; 1.x rejects 2.x configs; repo targets 2 only | OPENCODE-FACTS.md:15-16 | run |

### Gaps and workarounds (OpenCode 2)
- Skills from `~/.claude/skills` and `~/.agents/skills` are also loaded and cannot be switched off: keep OpenCode's skill ids a superset so its own copy wins; probe a 2.x opt-out (`.agents/project/DESIGN.md:33`).
- No Stop hook, SessionEnd, permission modes, project memory folder: use the follow-up message after `session.execution.succeeded`, plugin cleanup, the `plan` agent and `--auto` (OPENCODE-FACTS.md:84).
- Plugins run inside `opencode-cli.exe`; a plugin that starts `node` needs `node` on PATH (OPENCODE-FACTS.md:62).
- Only `read {path}` is recorded of the read tools; the input names of `glob`, `grep` and `list` are not: the guards plugin hands their input to `pre-read.js` as it is, which checks every text field (a `grep` `pattern` as text). Probe the names before relying on one field.
- The desktop app and background service keep the old config until restarted; `opencode service stop` ends the service (OPENCODE-FACTS.md:17,24).

## GitHub Copilot CLI

Version: 1.0.112 (`C:\Users\GS\AppData\Local\GitHubCopilotCLI\copilot.exe`). Date: 2026-11-16. OS: Windows 11 native. Probed in a scratch `COPILOT_HOME`, non-interactive `-p --allow-all-tools`. Docs: https://docs.github.com/en/copilot/reference/hooks-configuration; also `copilot help config`, `copilot help environment`, `copilot skill --help`.

| Fact | Value | Source | Verified |
|---|---|---|---|
| Config home | `%USERPROFILE%\.copilot`; env `COPILOT_HOME` moves config.json, settings.json, hooks/, skills/, agents/, copilot-instructions.md, instructions/, session-state/, logs/; not moved: cache (`COPILOT_CACHE_HOME`, `%LOCALAPPDATA%\copilot`); sign-in stays outside it | probe with scratch `COPILOT_HOME`; `copilot help environment` | run |
| Global instructions | `$COPILOT_HOME/copilot-instructions.md`, `$COPILOT_HOME/instructions/*.instructions.md` (`applyTo` frontmatter); repo `AGENTS.md`, `CLAUDE.md`, `.github/instructions/*.instructions.md`, `.github/copilot-instructions.md`; `~/.claude/CLAUDE.md` not read; size cap not recorded; `applyTo` runtime filtering not tested | `copilot instruction list` | run |
| Skills scanned | project `.github/skills`, `.agents/skills`, `.claude/skills`; personal `$COPILOT_HOME/skills` and `~/.agents/skills`; `~/.claude/skills` NOT read; also plugins and `skillDirectories` | `copilot skill list` | run |
| Skills opt-out | `ignoredSkillsLocations` (list) in user `settings.json` (`copilot config ignoredSkillsLocations <path>`); absolute and `~/...` paths work; a relative `.claude/skills` did NOT hide the project's folder; also `disabledSkills`, `disabledHooks`, `disableAllHooks` | probe | run |
| Agents | `$COPILOT_HOME/agents/*.agent.md`, `.github/agents/*.agent.md`, `.claude/agents/*.md`; `~/.claude/agents` not read (doc); `~/.agents` agents not tested | `copilot --agent nonexistent` listing | run |
| Hook config | `$COPILOT_HOME/hooks/*.json`, repo `.github/hooks/*.json`, inline `hooks` key in settings files, plugin `hooks.json`, agent frontmatter, policy files; all merged, every match runs; `~/.claude/settings.json` not read | probe; docs | run + doc |
| Hook schema | `{"version":1,"hooks":{"<event>":[{"type":"command","bash"\|"powershell"\|"command"\|"exec"+"args","cwd","env","timeoutSec"(30),"matcher"}]}}`; also `type:"http"`, `type:"prompt"` | docs; forms `bash`, `powershell`, `command`, `exec`+`args` all fired | run |
| Events | sessionStart, sessionEnd, userPromptSubmitted, userPromptTransformed, preToolUse, postToolUse, postToolUseFailure, agentStop, subagentStart, subagentStop, errorOccurred, preCompact, notification, permissionRequest; observed firing: all of these except subagent*, errorOccurred, preCompact, notification | probe; docs | run + doc |
| Payload, camelCase event | `{sessionId, timestamp (epoch ms), cwd, toolCallId, toolName, toolArgs (object)}`; postToolUse adds `toolResult:{resultType,textResultForLlm}` | `payloads.jsonl` of the probe | run |
| Payload, PascalCase event (`PreToolUse`) | Claude-shaped `{hook_event_name, session_id, timestamp (ISO), cwd, tool_use_id, tool_name, tool_input}`; Stop: `{transcript_path, stop_reason, stop_hook_active}` | probe | run |
| Tool names and args | Windows shell `powershell` (`Bash` in PascalCase events): args `{command, description, mode, initial_wait}`; `edit` `{path, old_str, new_str}` (not `file_path`/`old_string`, also in PascalCase); `view {path}` | probe | run |
| Block | preToolUse stdout `{"permissionDecision":"deny","permissionDecisionReason":"..."}` with exit 0: reason reaches the model; PascalCase `PreToolUse` same | probe | run |
| Block by exit code | exit 2 blocks, but stderr is NOT forwarded (model sees only "hook errored"); non-zero exit fails closed, timeout fails open (doc) | probe; docs | run + doc |
| `ask` | `permissionDecision:"ask"` in `-p` is a deny (reason shown); interactive prompt not run | probe; docs | run (`-p`) / doc |
| Context injection | sessionStart stdout `{"additionalContext":"..."}` reached the model; userPromptSubmitted `additionalContext` also reached it (docs say it is dropped: undocumented behaviour) | probe | run |
| Stop continuation | agentStop stdout `{"decision":"block","reason":"..."}` forces another turn (reason becomes a new prompt; `stop_hook_active:true`); cap 8 consecutive blocks (doc) | probe; docs | run + doc |
| Trust gate | repo hooks skipped in an untrusted folder (`trustedFolders` in `$COPILOT_HOME/config.json`; `COPILOT_ALLOW_ALL=true` also trusts but approves all tools); user-level hooks are not gated | probe | run |
| Shell on Windows | PowerShell 7 (tool `powershell`, flags `-NoProfile -NoLogo`, setting `powershellFlags`); Git Bash was on PATH and not used for the agent shell; a hook's `bash` field ran under Git Bash | probe | run |
| Hook environment | `COPILOT_CLI=1`, `COPILOT_HOME`, `COPILOT_HOOK_DIR`, `COPILOT_PROJECT_DIR`, `CLAUDE_PROJECT_DIR` (= repo root); cwd = repo root; stdin = payload; config `env` and relative `cwd` applied | probe | run |
| Node hook on Windows | `"powershell": "node C:/path/hook.mjs label"` works (forward slashes) | probe | run |
| Sandbox default | none; `COPILOT_ALLOW_ALL=true` / `--allow-all-tools` approve tools | probe | run |
| Native config we merge | `$COPILOT_HOME/settings.json` (JSON: `hooks`, `ignoredSkillsLocations`, `skillDirectories`, `disabledSkills`, `powershellFlags`, `model`); `mcp-config.json` (MCP servers); `config.json` is CLI-managed state (JSONC; `trustedFolders`) and is not changed by us | probe; docs (`mcp-config.json`) | run (settings, config) / doc (mcp) |
| PascalCase hook file | a flat list per event, `{"version":1,"hooks":{"PreToolUse":[{"type":"command","exec":"node","args":["C:/x/hook.mjs","pre-tool"],"timeoutSec":30}]}}`, fires with `exec`+`args` (no shell); SessionStart payload `{hook_event_name, session_id, timestamp, cwd, source:"new", initial_prompt}`; `{"additionalContext":"..."}` on stdout reached the model | probe 2026-11-16 | run |
| Tool names in PascalCase `PreToolUse` | `Bash {command, description}`, `Read {path}`, `Grep {pattern, paths, output_mode}`, `Glob {pattern, paths}`; `Edit` with a patch-style model (raw tool `apply_patch`) carries tool_input as a STRING patch (`*** Begin Patch` / `*** Update File: <abs path>` / `*** Add File:` / `-old` / `+new` / `*** End Patch`); other models send `{path, old_str, new_str}` | probe 2026-11-16 (`payloads.jsonl`) | run |
| Session transcript | `transcript_path` = `$COPILOT_HOME/session-state/<id>/events.jsonl`; lines `{type, data}`: `user.message` (`data.content`), `assistant.message` (`data.content` text, `data.toolRequests[{toolCallId, name, arguments}]` with raw names `powershell`, `view`, `apply_patch`, `grep`, `glob`), `tool.execution_start`, `hook.start`/`hook.end` (`hookType`, `success`) | probe 2026-11-16 | run |
| Hook folder scan | every `*.json` below `hooks/`, subfolders included, is read as a hook file: `hooks/cc/client.json` and `hooks/cc/shell-policy.json` without a `hooks` object each logged `Invalid hook configuration ... hooks must be an object` (the other hook files still ran); both therefore carry `"version":1,"hooks":{}` (no hooks; the guards ignore the two keys) | probe and smoke run 2026-11-16 (Copilot log) | run |
| MCP config | `mcp-config.json`: `{"mcpServers":{"<name>":{"type":"local","command":"npx","args":[...],"tools":["*"]}` or `{"type":"http","url":"...","tools":["*"]}}}` (as `copilot mcp add` writes it); `copilot mcp disable <name>` writes settings.json `disabledMcpServers`; a GitHub MCP server is built in | `copilot mcp add/disable` in a scratch home, 2026-11-16 | run |
| Live smoke run of this repo's install | `install.ps1 -Clients copilot` into a scratch home, then `copilot -p ... --allow-all-tools` (1.0.112, model chosen by Copilot) with `COPILOT_HOME` there: every hook event fired (sessionStart, userPromptSubmitted, preToolUse, postToolUse, agentStop, sessionEnd); `git push` and `Remove-Item` came back as denies with the ask hint, a read of `~/.claude/...` as the foreign-folder deny, all three reasons shown to the model; a patch edit in the project passed; Stop blocked once with "uncommitted changes" (sent as the next prompt), the model committed, and the second Stop passed; the commit had no Co-authored-by trailer (`includeCoAuthoredBy: false`); no hook-config error in the log. Not seen: a PostToolUse `additionalContext` reaching the model (no lint finding occurred) | smoke run 2026-11-16 | run |
| Settings keys used | `includeCoAuthoredBy` (default true; we set false), `ignoredSkillsLocations`, `disabledMcpServers`, `subagents.agents.<name>.{model, effortLevel, contextTier}`, `askUser` (question tool `ask_user`) | `copilot help config` 1.0.112 | doc (CLI help) |
| Hook switches | `disableAllHooks` (default false) turns off every repo and user hook; `disabledHooks` lists hooks "discovered but not executed" by content-hash keys (which hook file a key means is not shown); policy hooks ignore both; `hooks` in user settings.json are user-level inline hooks | `copilot help config` 1.0.112, 2026-11-16 | doc (CLI help) |
| User's own shell at the prompt | `shellShortcut` (on by default): a lone `$` then Enter at the prompt opens an interactive shell in the session directory, local trusted sessions only; no `!<command>` form is documented | `copilot help config`, `copilot help commands` 1.0.112, 2026-11-16 | doc (CLI help) |
| `write_powershell` arguments | assumed `{shellId, input}` with key tokens such as `{enter}` in `input` (the adapter reads `command` or `input`, turns `{enter}` into a newline, refuses an input with a line-editing, history, Tab or Escape key (`{backspace}`, arrows, `{home}`/`{end}`, page keys, function keys, `{shift+…}`/`{ctrl+…}`/`{alt+…}`) and keeps any other `{Word}` as text); not recorded: the one probe run (2026-11-16) never called it, because the async shell runs `-NonInteractive` and its `Read-Host` failed at once | probe attempt; CLI help has no tool reference | not verified |

### Gaps and workarounds (GitHub Copilot CLI)
- Deny via stdout JSON with exit 0, never exit 2 + stderr (the model would not see the reason).
- Skills: add `~/.agents/skills` (and the project's foreign folders if needed) to `ignoredSkillsLocations` as absolute or `~/` paths.
- Edit payload names differ (`path`, `old_str`, `new_str`; tool `powershell`): the adapter maps them; use matcher `powershell|bash`, or PascalCase `PreToolUse` with matcher `Bash`.
- Repo hooks need a trusted folder: install ours under `$COPILOT_HOME/hooks/` (not gated).
- The shell is PowerShell: guards written for bash syntax also need PowerShell forms (`Remove-Item`, `Set-Content`, `>`).
- `ask` is a deny in `-p`/autopilot: refuse with a hint instead.
- postToolUse says `success` even when the shell exited non-zero (exit code only in the text).
- Not verified: interactive ask prompt, `modifiedArgs`, postToolUse `additionalContext`/`modifiedResult`, subagent/errorOccurred/notification/preCompact firing, repo `.claude/settings.json` hooks, `applyTo` filtering, `~/.agents/agents`.
- This repo (T10): `hooks/optimize-agents.json` runs `hooks/copilot-adapter.mjs` for SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop and sessionEnd. It hands each payload to the shared guards in `hooks/cc/` and answers in Copilot's form: a refusal is a stdout deny with exit 0; a pre-bash ask is a deny that tells the model to ask the user in chat, who then runs the command (a lone `$` and Enter at the prompt opens a shell); a patch that deletes a file is refused the same way. pre-tool fails closed (a guard that is missing, crashes or runs out of the event's time is a deny); the other events fail open. Each event has one deadline, its `timeoutSec` less 3 s. Stop turns `events.jsonl` into the transcript shape `stop.js` reads. Copilot loads only `instructions/`, so the session-start context carries `rules/machine.md` and the workflow line.

## OpenAI Codex CLI

Version: codex-cli 0.169.0 (model `gpt-6-luna`). Date: 2026-11-16. OS: Windows 11 native. Probed with `codex exec` in a scratch `CODEX_HOME`. Docs: https://developers.openai.com/codex/hooks, /codex/rules, /codex/config-reference, /codex/guides/agents-md, /codex/skills.

| Fact | Value | Source | Verified |
|---|---|---|---|
| Config home | `%USERPROFILE%\.codex`; env `CODEX_HOME` moves config.toml, hooks.json, AGENTS.md, rules/, skills/, sessions/; does not move `$HOME/.agents/skills` | probe run 24; docs | run |
| Global instructions | `$CODEX_HOME/AGENTS.override.md` else `$CODEX_HOME/AGENTS.md` (first non-empty), then repo root down to cwd `AGENTS.override.md` / `AGENTS.md` (+ `project_doc_fallback_filenames`); cap 32 KiB (`project_doc_max_bytes`) | probe run 24; docs agents-md | run (files) / doc (cap) |
| Skills scanned | `$CODEX_HOME/skills/<name>/SKILL.md`, `<repo or cwd..root>/.agents/skills/<name>/SKILL.md` (both seen); `$HOME/.agents/skills` documented as user scope but its read was not verified (an overridden `USERPROFILE`/`HOME` did not redirect it); SKILL.md needs `name` and `description` | probe run 24; docs skills | run + doc |
| Skills opt-out | not probed | - | - |
| Agents | roles in `config.toml`: `[agents.<name>]` `description` (shown when Codex picks an agent type) and `config_file` (a TOML config layer for the role, relative to the declaring config file; keys such as `model_reasoning_effort`, `developer_instructions`); `agents.default_subagent_model`, `agents.max_concurrent_threads_per_session`; spawned with `spawn_agent` (`features.multi_agent`, on by default) | docs config-reference (2026-11-16) | doc |
| Rules matching | the generated `rules/optimize-agents.rules` loads; `git push origin main` and `Remove-Item -Recurse x` match their `prompt` rule; `remove-item x` matches nothing (exact letters); `pwsh -Command "git status; git push"` as an argument list matches nothing (`execpolicy check` does not split wrappers) | `codex execpolicy check --rules <render>/rules/optimize-agents.rules -- <argv>` in a scratch `CODEX_HOME`, 2026-11-16 | run |
| Hook config | `$CODEX_HOME/hooks.json` or `[hooks]` in `config.toml`; project `<repo>/.codex/hooks.json` / `config.toml` (only if the project is trusted); all layers merge; `features.hooks` stable, default on | probe (`codex features list`); docs | run |
| Hook schema | `{"hooks":{"<Event>":[{"matcher":"regex","hooks":[{"type":"command","command":"...","timeout":600,"commandWindows":"..."}]}]}}`; also `type:"mcp_tool"`; timeout in seconds (default 600) | docs hooks; 7 events registered and fired | run |
| Events | PreModelRequest, PostModelRequest, PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart, SessionEnd, UserPromptSubmit, SubagentStart, SubagentStop, Stop, Interrupt; fired in exec: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd | docs; app-server enum `HookEventName`; probe | run + doc |
| Payload, common | `session_id`, `transcript_path`, `cwd` (backslashes), `hook_event_name`, `model`, `permission_mode` | `payloads.jsonl` | run |
| Payload, shell tool | `tool_name:"Bash"`, `tool_input:{command}` = the inner script text (even though PowerShell runs it) | `payloads.jsonl` | run |
| Payload, edit tool | `tool_name:"apply_patch"` (matcher also accepts `Edit`/`Write`), `tool_input:{command}` = full patch text with absolute forward-slash paths; no `file_path` field | `payloads.jsonl`; docs | run |
| Payload, other | PreToolUse adds `turn_id`, `tool_use_id`; PostToolUse adds `tool_response` (string); Stop adds `stop_hook_active`, `last_assistant_message`; SessionStart `source` | `payloads.jsonl` | run |
| Block | stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}`, or exit 2 + stderr; the model sees `Command blocked by PreToolUse hook: <reason>. Command: <command>`; legacy `{"decision":"block"}` documented, not run | probe runs 14, 18 | run |
| Fail-open cases | exit 1 or other errors, `permissionDecision:"ask"`, and unsupported fields (`continue:false`, `stopReason`, `suppressOutput`) all fail open (tool runs) | probe runs 13-19 | run |
| Other blocks | PostToolUse `{"decision":"block","reason"}` replaces the tool result; UserPromptSubmit `{"decision":"block"}` rejects the prompt before any model call | probe runs 20, 21 | run |
| `ask` | not supported in hooks (fails open); use `.rules` `decision="prompt"` | probe run 19; rules docs | run |
| Context injection | SessionStart plain stdout and UserPromptSubmit `hookSpecificOutput.additionalContext` reached the model as developer context; SessionStart JSON form and UserPromptSubmit plain stdout documented, not run; output over ~2500 tokens spills to a file with a preview | probe run 12; docs | run + doc |
| Stop continuation | Stop `{"decision":"block","reason":"..."}` continues (reason becomes a new prompt); next Stop has `stop_hook_active:true`; exit 2 + stderr documented, not run | probe run 12 | run |
| Trust gates | new or changed hooks are skipped silently in `codex exec` until trusted; trust = `[hooks.state.'<key>'] trusted_hash = "sha256:..."` in `config.toml`, key `<abs hooks.json>:<event_snake>:<group>:<handler>`; editing a command re-untrusts it; managed hooks (`requirements.toml`) need no review | probe runs 1, 2, 19 | run |
| Shell on Windows | PowerShell 7: hooks run as `pwsh.exe -NoProfile -Command "<command>"`; tools run `pwsh.exe -Command '<script>'` via `exec_command` and the code-mode host | probe (parent process of a hook; run 11) | run |
| Sandbox defaults | `codex exec` without config: `approval: never`, `sandbox: read-only` (every shell command rejected); `-s workspace-write` hung at start (cause not verified); `-s danger-full-access` worked (hooks see `permission_mode:"bypassPermissions"`) | probe runs 4, 10, 11 | run |
| `write_stdin` | whether PreToolUse fires for `write_stdin` (chars typed into a running `exec_command` tty session) is not probed yet; the adapter refuses every `exec_command` with `tty: true` (Codex applies no prompt rule to later `write_stdin` text), and checks `write_stdin` `chars` like a shell command (whole lines only, control keys refused, every ask refused), so it is safe either way | review (2026-11-16) | not probed |
| Rules | `$CODEX_HOME/rules/*.rules` (Starlark `prefix_rule`), also under `danger-full-access`; `forbidden` refuses before running and shows the justification; `prompt` in exec is refused (`AskForApproval` Never); `git status; git push` is split by pwsh `;` and matched; scripts with variables, redirects, substitutions or wildcards are one opaque command | probe runs 22-23; `codex execpolicy check`; docs rules | run |
| Process list in the sandbox | whether a sandboxed Codex shell (`workspace-write`) sees other processes' command lines in `Get-CimInstance Win32_Process` is not probed yet; `heavy.mjs` reads them to count other clients' heavy jobs, and when the command line of every node process comes back empty it says so once and counts only Codex's own jobs | review (2026-11-16) | not probed |
| Native config we merge | `config.toml`: the tables between `# >>> optimize-agents` and `# <<< optimize-agents` (`tools/toml-merge.mjs`; a table the PC defines itself wins; tables Codex appends inside the block, such as `[hooks.state."..."]`, are moved below it); `hooks.json`: one group per event, found by its `codex-adapter.mjs` command and replaced in place (trust keys hold the group's position); `AGENTS.md`: the block between `<!-- >>> optimize-agents` and `<!-- <<< optimize-agents -->`, with `rules/machine.md` inline. Written whole: `rules/optimize-agents.rules`, `agents/*.toml` | `clients/codex/install.ps1` | run (scratch-home tests) |

### Gaps and workarounds (OpenAI Codex CLI)
- Hooks need trust: non-interactive `codex exec --dangerously-bypass-hook-trust`, or pre-write the hash through the experimental app-server (`hooks/list` then `config/batchWrite` of `hooks.state."<key>".trusted_hash`); the installer lists the `/hooks` review as a manual step.
- Exit code 2 collapses to 1 under `pwsh -Command` (fail-open): end the command with `; exit $LASTEXITCODE`, or use the JSON deny on stdout.
- No `ask` in hooks: generate `.rules` `prefix_rule(..., decision="prompt")`, else refuse with a hint (put the recommended alternative in `justification`).
- Shell tool is called `Bash` but runs PowerShell: decide the dialect from `client.json.shellDialect`, not from `tool_name`.
- Edits arrive as `apply_patch` patch text: split into one Edit per file.
- Instruction cap 32 KiB: budget test for the rendered `AGENTS.md`.
- `workspace-write` sandbox hung and `read-only` rejects everything: sandbox setup (`writable_roots` for `%TEMP%\codex`) is unverified.
- Environment blocker: started from inside the Claude Desktop MSIX container, the mise shim resolves to a virtualized path, the code-mode host cannot start and no shell tool runs. Workaround used: copy `codex.exe`, `codex-code-mode-host.exe`, `rg.exe`, resources and `codex-package.json` (same layout) outside AppData and run that copy. Not verified from a normal terminal; test the port there.
- `CODEX_HOME` under `%TEMP%` prints a warning about helper binaries; set `TEMP`/`TMP` elsewhere for the codex process.
- Reading of the real `~/.agents/skills` and a skills opt-out are not verified. The installer puts the skills there (the documented user scope, the brief's choice); `$CODEX_HOME/skills` is read too (seen, undocumented) but holds nothing of this repo.
- The adapter counts an ask as covered only for unquoted words of letters, digits and `_ . / - : =`, several commands joined only by `;` (the one PowerShell separator probed above; `&&`, `||` and `|` are not verified, so a chain with them counts as opaque, and `@`, as in `node@22`, is left out); every other form of an ask-first command is refused with a hint. Under `--dangerously-bypass-approvals-and-sandbox` (approval never) Codex rejects the commands its prompt rules cover, while the guards let them through (Bypass mode).
- Not verified live (the MSIX blocker above; no sign-in from a test): the installed hooks firing under `/hooks` trust, the role files' keys, `writable_roots` for `%TEMP%\codex`, `npx` as an MCP `command` on Windows.

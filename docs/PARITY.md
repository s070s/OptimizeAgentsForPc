# Client parity

What exists for Claude Code only, and what OpenCode, Codex and Copilot have instead. "gap" means the client has no equivalent, with the reason. `tests/parity.test.mjs` fails when a Claude-only file, a manifest exclusion or a Claude-only phrase slot appears without a row here.

Checked 2026-12-22 against the client facts in `docs/CLIENT-FACTS.md` and `docs/OPENCODE-FACTS.md`.

## Claude-only files (`clients/claude/files/`)

| File | OpenCode | Codex | Copilot |
|---|---|---|---|
| `hooks/cc/client.json` | its own `hooks/cc/client.json` | its own `hooks/cc/client.json` | its own `hooks/cc/client.json` |
| `hooks/cc/permission-request.js` | `opencode.json` permissions (ask, allow, deny per action), generated from the same policy | `hooks/codex-adapter.mjs permission-request` | `hooks/copilot-adapter.mjs permission-request` |
| `plugins.json` | gap: Claude Code plugins come from Claude's plugin marketplaces; OpenCode loads only its own plugin files (`plugins/guards.js`) | gap: Codex has no plugin marketplace of this kind | gap: Copilot has no plugin marketplace of this kind |
| `settings.json` | `opencode.json`, `env.json` | `config.toml`, `codex-hooks.json`, `rules/tailor-agents.rules` | `settings.json`, `tailor-agents.hooks.json`, `mcp-config.json` |
| `settings.meta.json` | gap: `opencode.json` holds no secrets or path tokens that need one | `codex.meta.json` | `copilot.meta.json` |
| `skills/worktree-item-pipeline/scripts/item-pipeline.js` | skill text: one implementer, reviewer and integrator per item as subagents, from the skill's briefs (slot `worktree-item-pipeline-3`) | the same skill text, with `spawn_agent` | the same skill text |

## Files a client leaves out (manifest `exclude`)

| Path | Client | Instead |
|---|---|---|
| `agents/` | Codex | agent roles in `config.toml` and `agent-roles/*.toml` |
| `rules/csharp.md` | OpenCode | inlined into the rules file (generated slot `rule-csharp-body`) |
| `rules/justfile.md` | OpenCode | inlined into the rules file (generated slot `rule-justfile-body`) |
| `rules/csharp.md` | Codex | inlined into the `AGENTS.md` block (generated slot `rule-csharp-body`) |
| `rules/justfile.md` | Codex | inlined into the `AGENTS.md` block (generated slot `rule-justfile-body`) |

## Hook events

| Claude Code event | OpenCode | Codex | Copilot |
|---|---|---|---|
| SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd | the guards plugin runs the same hooks | the same events, through `codex-adapter.mjs` | the same events, through `copilot-adapter.mjs` |
| PermissionRequest | `opencode.json` permissions | PermissionRequest | permissionRequest |
| SubagentStop | gap: no event that can hold a subagent's session open (OPENCODE-FACTS) | gap: the event exists, but its only check (background tasks still running in the agent's transcript) needs a background-task pattern of Codex's transcript, which no probe has recorded (`backgroundTasks` in its `client.json` is empty) | gap: the event exists (subagentStop), same reason as Codex |

## Claude-only wording (phrase slots empty for another client)

| Slot | Claude text | OpenCode | Codex | Copilot |
|---|---|---|---|---|
| `fresh-pc-setup-shared-ps1-1` | `Invoke-ClaudeJson`, which reads Claude's plugin list | gap: no Claude plugins (see `plugins.json`) | gap: same | gap: same |
| `heavy-background` | "or run it in the background" (Claude's background shell) | gap: no background shell recorded | gap: no background shell recorded | gap: an async shell is not probed |
| `parallel-helpers-4` | "SendMessage, or" (message a running helper) | gap: no tool to message a running subagent recorded | `send_input` | gap: no tool to message a running subagent recorded |
| `rule-powershell-2` | "no hook noise," | wording only: the rule is the same | wording only | wording only |
| `session-closeout-1` | `.claude/launch.json` (the desktop app's preview servers) | gap: no launch file | gap: no launch file | gap: no launch file |
| `tech-guides-command-line-bash-1` | "Claude Code" before the hook name | wording only: each client names its own hook | wording only | wording only |
| `worktree-item-pipeline-recovery-2` | read the Workflow run's `journal.jsonl` first | gap: no Workflow tool, so no journal; the recovery steps after it are the same | gap: same | gap: same |

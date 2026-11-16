# OptimizeOpenCodeForPc handoff

## State (2026-11-15 20:05)
- Owner's own work, pulled 2026-11-15 20:00 (PR #1 `opencode-2-desktop` merged, branch deleted; main 33449a5 = origin): port to OpenCode 2 (OpenCode Desktop 2.0.29), because the 1.x guard plugin did not load there, so no guard ran. `plugins/guards.js` exports `{ id, setup }`; guard-core uses the 2.x hooks (tool execute before/after, permission evaluate, shell create, session prompt/context/compaction, event stream); a pre-bash "ask" raises the call to OpenCode's own permission dialog, so the 1.x ask-coverage splitter is gone; the stop check runs on `session.execution.succeeded` and sends one follow-up via `session.synthetic`. Config moved to 2.x keys (`permissions`, `mcp.servers`, per-PC `agents.<name>.model`); bootstrap installs OpenCode Desktop with winget instead of npm `opencode-ai` 1.x, migrates a 1.x `opencode.json`, and sets the shell to Git Bash (2.x defaults to Windows PowerShell 5.1); `-SkipOpenCode` (alias `-SkipCli`). Also 13e86b1: the git checkout test quotes the repo path. Suite on 33449a5: 1006 pass, 0 fail, 1 skipped. Not applied to this PC (bootstrap would install OpenCode Desktop; the owner's call).
- Before that: repo `C:\Users\GS\Desktop\Dev\OptimizeOpenCodeForPc`, pushed as the private repo https://github.com/s070s/OptimizeOpenCodeForPC (main 60e3bf0, 15 commits). Owner request 2026-11-15 14:52: "make a new equivalent repo project to the OptimizePcForClaude but for OpenCode. Translate everything to it and push it as a new Private repository on s070s".
- Full suite 1011 pass, 0 fail, 1 skipped (symlink test; Windows needs the privilege). `bootstrap.ps1 -DryRun` against a scratch home exits 0.
- Reviews: Opus review FAIL (2 High, 5 Medium, 9 Low) → all fixed; re-review FAIL (ask coverage matched the whole command line) → per-command split; two more rounds found bypasses in the split (heredocs, groups, `time`, comments, `${...}`, bare CR, PowerShell escapes) → the splitter was changed to handle only plain command lines and fail closed on everything else (8ad0afd, 60e3bf0). The last review's four findings were applied as specified; no review ran after 60e3bf0.
- Not verified in a live model session (free models were at their usage limit): the guard error reaching the model, `experimental.chat.messages.transform` reaching the model, `promptAsync` starting a turn. README "Not verified" lists them.

## How to test
- `node ~/.claude/scripts/heavy.mjs --cache -- node --test "tests/*.test.mjs"` from the repo.
- Target is OpenCode Desktop 2.x (2.0.29, winget) since 33449a5. The old 1.x hints (`opencode.exe debug config` / `debug agent <name>` of the 1.19.5 binary in `C:\Users\GS\Desktop\OpenCode vs Claude\node_modules\opencode-windows-x64\bin\`) no longer describe the shipped config.

## Next steps
`TASKS.md`.

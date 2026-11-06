# OptimizeClaudeForPc

- After changing anything under `claude/hooks/`, `claude/scripts/`, `bootstrap.ps1`, `sync.ps1` or `claude/skills/fresh-pc-setup/`: `node --test "tests/*.test.mjs"` (about 35 s; CI runs the same on every push). A folder argument (`tests/`) fails on Node 24.
- Every bug found in a hook gets a case in `tests/pre-bash.cases.json` (or the matching `tests/*.test.mjs`) in the same change; the suite, not an agent re-review, is the regression check.
- After changing `claude/hooks/cc/pre-bash.js`, before committing: `node ~/.claude/scripts/heavy.mjs -- node tests/replay-pre-bash.mjs` replays this PC's real transcript commands through the HEAD and the working-tree hook (exit 1 = new blocks or hook timeouts; look at each, a false block gets a fix and a case). Local only, not in CI.

Tasks, spec and resume point: C:\Users\GS\Desktop\handoffs\OptimizeClaudeForPc\ (TASKS.md, SPEC.md, HANDOFF.md). Move the resume point with: node C:\Users\GS\Desktop\handoffs\tools\tasks.mjs set OptimizeClaudeForPc <task_id> <status> --commit <sha>

# OptimizeClaudeForPc

- After changing anything under `claude/hooks/`, `claude/scripts/`, `bootstrap.ps1`, `sync.ps1` or `claude/skills/fresh-pc-setup/`: `node --test "tests/*.test.mjs"` (about 35 s; CI runs the same on every push). A folder argument (`tests/`) fails on Node 24.
- Every bug found in a hook gets a case in `tests/pre-bash.cases.json` (or the matching `tests/*.test.mjs`) in the same change; the suite, not an agent re-review, is the regression check.

# Machine-tuned Claude setup + global CLAUDE.md

## Context
Every Claude session on this PC should make faster, better tool calls, tuned to this machine, and should share one global CLAUDE.md built from the generic rules in the project CLAUDE.md files.

**Machine (inspected):**
- Hardware: i5-9600K (6 cores / 6 threads), 32 GB RAM, RTX 2060 SUPER, Windows 11 Home 26300.
- Drives: C: NVMe (183 GB free), D: SATA SSD "OldSSD", E: 2 TB HDD.
- Antivirus: ESET (Defender is passive).
- Software: pwsh 7.6.6, Git 2.55 with Git Bash at `C:\Program Files\Git\bin\bash.exe`, Node, Python 3.14, gh, dotnet, winget, Claude Code 2.1.229.
- **rg and jq are not installed.** winget offers ripgrep 15.2.0 (`BurntSushi.ripgrep.MSVC`) and jq 1.8.2 (`jqlang.jq`).
- winget on this PC adds each package folder to the user PATH (no `Links` dir), as it did for Just and Claude Code.

**Target file:** `C:\Users\GS\.claude\CLAUDE.md`. It does not exist yet. `C:\Users\gsotiropoulos` does not exist (user confirmed).

**Sources consolidated (generic parts only):**
- `Doc Sites\Restoria CMS and Businesses\.claude\CLAUDE.md`, `PSXizer\.claude\CLAUDE.md`, `ScoreShaper\ScoreShaper\.claude\CLAUDE.md` (the same 9-rule block).
- `Cyberjank\Cyberjank\.claude\CLAUDE.md`: the user rules from line 149 on. The Godot MCP Pro block is excluded.
- `RYF\ResetYourFuture\CLAUDE.md`.
- The generic guardrails in `Restoria\.claude\CLAUDE.md`, `Restoria\CLAUDE.md` and `dr-karafotias\CLAUDE.md`: secrets, docs sync, free tier, quoting paths, `git archive`, dev servers, npm install, UTC.
- Excluded:
  - TestProj tutorial bootstrap.
  - Restoria client, deploy and current-state content.
  - The Next.js AGENTS.md.
  - Project paths.

**How the conflicts were resolved:**
- **Shell:** pwsh is the default and Git Bash is used for POSIX scripts. A project's own shell rule wins.
- **Finished docs:** remove them, or archive them if the project says so.
- **Merging to main:** ask first, unless a standing instruction covers it.
- **Overall:** the project CLAUDE.md wins on any conflict.

## Steps
1. **Install tools** (user approved):
   `winget install --id BurntSushi.ripgrep.MSVC -e --accept-package-agreements --accept-source-agreements`
   `winget install --id jqlang.jq -e --accept-package-agreements --accept-source-agreements`
   - Read the user Path from the registry to confirm it now contains both package folders.
   - Run each exe by full path: `rg --version` should report 15.2.0 and `jq --version` should report jq-1.8.2.
2. **Tune `C:\Users\GS\.claude\settings.json` → `env`.** Merge these keys and keep every other key, including `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`:
   | Key | Value | Why (default) |
   |---|---|---|
   | `USE_BUILTIN_RIPGREP` | `"0"` | Grep uses system rg 15.2: faster traversal on big trees and gitignore fixes (bundled) |
   | `CLAUDE_CODE_GIT_BASH_PATH` | `"C:\\Program Files\\Git\\bin\\bash.exe"` | Skips auto-detection (auto) |
   | `BASH_DEFAULT_TIMEOUT_MS` | `"300000"` | ESET plus Windows make npm, dotnet and Godot headless runs slow (120000) |
   | `BASH_MAX_TIMEOUT_MS` | `"1200000"` | Full test sweeps fit in one call (600000) |
   | `BASH_MAX_OUTPUT_LENGTH` | `"50000"` | Fits the 1M-context Opus; larger output still spills to a file (30000) |
   - Deliberately left alone:
     - `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` stays at its default of 10. Read-only tools are bound by disk speed on the NVMe, and subagents by the API, not by the 6 cores.
     - `RIPGREP_CONFIG_PATH` stays unset, because it would silently change how Grep behaves.
   - The new `env` keys take effect in new sessions.
3. **Write `C:\Users\GS\.claude\CLAUDE.md`**, 38 lines:

```markdown
# Global rules (all projects; a project CLAUDE.md wins on conflict)

## Machine
- Windows 11, i5-9600K 6 cores/6 threads, 32 GB RAM, NVMe C: (D: SATA SSD, E: HDD — slow). Shells: PowerShell 7.6 by default, Git Bash for POSIX scripts. Always quote paths (many contain spaces).
- Batch independent read-only tool calls in one message; run at most ~4 CPU-heavy jobs (builds, test suites, headless engines) at once.
- Antivirus is ESET: slow installs/builds/temp churn are usually scanning; use a project's AV-excluded work folder when it names one.

## Search & data tools
- Prefer the Grep/Glob tools (system ripgrep 15.2). In a shell use `rg` / `rg --files -g '<glob>'`, never Select-String, findstr, grep -r or Get-ChildItem -Recurse for searching.
- `rg` skips gitignored and hidden files: retry with `-uu` before concluding something is absent. Use `-F` for literals, `-t <type>`, `-l`/`-c` to keep output small.
- JSON: use `jq` 1.8.2 (`-r`, `-c`) or `gh … --json <fields> --jq '<filter>'`; never parse JSON with regex. In pwsh, wrap jq filters in single quotes.
- jq 1.8: `--indent 0` no longer compacts (use `-c`); `tonumber` rejects padded strings (`trim` first); new `trim`/`ltrim`/`rtrim`, `trimstr`, `toboolean`, `skip/2`, `add/1`, `@urid`.
- Never start dev servers from a shell; use the preview tools / `.claude/launch.json`.

## Working style
- Efficiency first: reuse context, skip unneeded reasoning, tool calls and subagents; ask only essential questions; smallest complete solution; stop when done.
- Follow project patterns, dependencies, formatting, encoding and line endings. Ask before adding a dependency or running `npm install`/`npm ci` yourself.
- Finish every request: build, test and live-check; fix new errors and warnings (compiler, debugger, output, node/config warnings) before calling it done.

## Code
- Beginner-readable: full-word names, clear intermediate variables, simple flow, early returns, correct guards, error handling and input validation, at most 2 nesting levels, basic language features.
- Short single-purpose functions; named constants for meaningful values; brief why-comments for non-obvious code.
- DRY/KISS/SRP: one source per rule or constant, small interfaces, low coupling; abstract only on a second real use; preserve existing behavior.
- Pick suitable data structures/algorithms; move repeated work out of loops when it matters.

## Git
- Small atomic commits at each working boundary, clear messages, after reviewing the diff. Use worktrees for independent parallel tasks; remove stale/merged ones.
- Ask before destructive or externally visible actions (push, force, reset, branch delete, merging into main/shared/others' branches) unless a standing instruction covers it.
- Never `git archive | tar` on Windows (mangles non-ASCII names); use `git read-tree` or `git worktree`.

## Docs, secrets, money
- Update README/docs in the same change when scripts, env vars, structure, setup or stack change; regenerate generated docs, never hand-edit. Remove a driving plan/doc once its work is done (archive instead if the project says so).
- Never read, print or commit secrets, keys, tokens or `.env*`; tests use temp/mock secrets.
- Free tiers only: any paid service → stop and ask.
- CI runs on UTC: pin time zones in tests.

## Reports
- Plain, non-technical language, at most 2 sentences per statement. Where relevant: Changes; Issues; Questions for me; Steps only I can do.
```

## Verification
- `(Get-Content C:\Users\GS\.claude\CLAUDE.md).Count` should be 40 or less.
- `jq . C:\Users\GS\.claude\settings.json` should succeed, which shows the JSON is still valid. jq is used here as the first real-world test.
- In this session, run `rg --version` and `jq --version` by full path. Then, in a **new** Claude session, which inherits the new PATH and env:
  - `rg --version` and `jq --version` should resolve.
  - A Grep tool call should return results, which confirms system rg is in use.
  - `/memory` should list the user CLAUDE.md.
- **If Grep fails in the new session** (rg not on PATH): remove `USE_BUILTIN_RIPGREP` and recheck PATH.

## Human-only (optional)
- Restart the Claude desktop app so all sessions pick up the new PATH.
- Optionally add ESET exclusions for `C:\Users\GS\Desktop\Dev` build/temp folders. This is a security setting, so you make that change yourself.

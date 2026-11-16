# OptimizeClaudeForPc: specification and manual

## 1. Purpose and status
This repo is the single source of truth for the global Claude Code configuration (`~/.claude`) on Windows: rules, skills, agents, hooks, settings and plugin lists. One script applies it to a PC (`bootstrap.ps1`); another copies a PC's live config back into the repo (`sync.ps1`).
Status on 2026-11-11: `main` at `46387da`, pushed, clean. OC-IMP-01..07 done; nothing queued.

## 2. Stack and versions
- Node.js 24 (this PC runs v24.22.1). Hooks are plain Node; tests use the built-in `node:test` runner, no dependencies.
- PowerShell 7 (`#Requires -Version 7`; this PC has 7.6.9). `Set-StrictMode -Version 3.0`.
- PSScriptAnalyzer (newest installed, imported by the analyzer test).
- No CI: GitHub Actions are off for the repo (2026-11-07, OC-STRIP-GHA); every check runs locally.
- Git and Git Bash; Claude Code CLI.

## 3. Repository layout and key files
- `claude/`: the config tree as it runs: `CLAUDE.md` (the global rules), `settings.json` (no secrets; config-dir path stored as `<CFG>` / `<CFGW>` tokens), `settings.meta.json` (names of env keys left out), `plugins.json`, `skills/`, `agents/`, `rules/`, `hooks/cc/`, `scripts/`.
- `claude/hooks/cc/`: `lib.js`, `pre-bash.js`, `pre-edit-write.js`, `post-edit-write.js`, `permission-request.js`, `session-start.js`, `stop.js`, `sweep.js`, `user-prompt-submit.js`.
- `claude/scripts/heavy.mjs`: the heavy-job runner.
- `claude/skills/fresh-pc-setup/inventory.json`: about 390 tools and 16 plugins in 37 groups, tagged essential or optional.
- `claude/skills/tech-guides/`, `claude/skills/optimize-performance/` (with `scripts/plan.mjs`, `stacks.json`, `--roles`), and `code-health`, `security-audit`, `dependency-upgrades`, `test-coverage` on the same planner.
- `bootstrap.ps1`, `sync.ps1`: installer and back-sync.
- `tests/`: `bootstrap`, `ci-scripts`, `heavy`, `hook-lib`, `optimize-performance`, `permission-modes`, `pre-bash`, `pre-edit-write`, `repo`, `skill-pipeline`, `skill-scripts`, `stop`, `sweep`, `sync` tests (`*.test.mjs`), `pre-bash.cases.json`, `replay-pre-bash.mjs`.
- `CLAUDE.md` (repo root): rules for working on this repo. `README.md`: user manual.
- Reference only: `CLAUDE.md.template`. `claude/` has moved on; splitting the template again would overwrite later changes. The original generator prompt (`Final Set Up Prompt.md`) was deleted (git history keeps it).

## 4. Architecture and data
- Flow: edit under `claude/` then run `bootstrap.ps1`, or edit `~/.claude` then run `sync.ps1`. Other PCs: `git pull`, then `bootstrap.ps1`.
- `bootstrap.ps1` reads the PC (Windows version, CPU cores/threads, RAM, drives, antivirus, pwsh, Git Bash path), writes `~/.claude/rules/machine.md` and `~/.claude/pc-profile.json`, installs the toolkit from the inventory (essentials, all, or a picked set; groups pull in the runtimes they need), copies the config tree, merges `settings.json`, installs plugins, and prints the steps only a person can do. Identical files are skipped; changed files are backed up as `<file>.bak-<timestamp>`; files an earlier run installed that the repo removed are moved to a backup unless changed locally (`repo-files.json` records them). Heavy limits per PC: heavy slots = one per 3 CPU threads (min 1), free-RAM floor = RAM / 8 (min 2 GB), `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` = 2 per slot.
- `sync.ps1` copies the live config into `claude/` so `git status` shows drift. It never copies `.claude.json`, credentials, `projects/`, history, todos, shell snapshots, plugin caches or `*.bak-*`. Env values whose name or value looks secret are left out. It refuses to run while repo files are newer than the live copy, and refuses to overwrite a differing repo `settings.json` / `plugins.json` newer than its sources (`-Force` overrides). It keeps repo entries for inventory plugins the PC did not install.
- Hooks: pre-bash reads shell command text per dialect (Bash, PowerShell, nested shells) and blocks or asks; pre-edit-write blocks check-silencing code and secret/lockfile/generated edits (also NotebookEdit); stop checks wip and uncommitted work; permission-request approves every dialog in Bypass and all but edits in plan mode (pre-bash refuses its confirmation items in plan mode); user-prompt-submit prints the Bypass line that approves the rules' ask-first items; session-start prints load and hardware-change notices; sweep stops orphaned test processes and deletes stale browser profiles; every hook keeps its child processes inside the timeout from `settings.json`.
- `heavy.mjs` runs a CPU-heavy job: waits for a slot and a calm PC, runs at below-normal priority, logs to `%TEMP%\claude\logs`, prints a summary, appends to `%TEMP%\claude\durations.jsonl` (last 2000 runs). Exit codes: the command's own; 75 no slot within 5 min; 2 usage error (`--` is required); 127 shell could not start.

## 5. Features: done and planned
Done (see `TASKS.md` for the grouped history): per-PC fitting; inventory-driven toolkit and plugin install; safe two-way sync; locked-profile prevention with the sweep; the heavy-job runner; the pre-bash/pre-edit-write/stop/session-start/sweep hooks; Bypass-mode confirmations via the pre-bash hook instead of `permissions.ask`; tech-guides and optimize-performance skills; the test suite and the local replay check; 2026-11-07: `ci`/`flow` settings in `claude/CLAUDE.md`, no-prompt Bypass and plan modes, no-leftover-issues report rules, four planner-based skills, GitHub Actions stripped.
Planned: nothing queued.

## 6. Owner rules and decisions
No decision-ID log exists. Standing rules (full text in the repo `CLAUDE.md`, `claude/CLAUDE.md` and memory `feedback-locked-folders-prevention.md`):
- 2026-10-31 (George): no rule may tell sessions to keep a list file of locked folders; prevent locks. 2026-11-04: "The global rules win"; the old list file and the notes pointing to it were removed.
- 2026-10-31 decisions: serena dropped; Playwright plugin disabled at user scope and enabled per project; heavy budget = floor(threads/3), min 1, PC-wide, below-normal priority.
- Heavy plugins install switched off. No AI attribution in commits; ask before push.
- 2026-11-07 (George): settings `ci=off` (projects may opt in) and `flow=per-task` by default; Bypass and plan mode must never stop on a permission dialog; issues found during work, related or not, are fixed in the task, and reports list no follow-ups.

## 7. How to set up, build, test, run and release
- Test: `node --test "tests/*.test.mjs"` (about 35 s; the only check, no CI; do not pass a folder on Node 24).
- Replay after a `pre-bash.js` change: `node ~/.claude/scripts/heavy.mjs -- node tests/replay-pre-bash.mjs` (exit 1 = new blocks; check each; a false block gets a fix and a case). Local only.
- New PC: `pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun`, then without `-DryRun`. Options: `-Set All|Essentials|Pick`, `-Optional a,b`, `-SkipToolkit`, `-SkipPlugins`, `-ConfigDir`.
- Pull the live config: `pwsh -NoProfile -NonInteractive -File .\sync.ps1` (`-DryRun`, `-Force`), review `git status` / `git diff`, commit.
- Release: commit on `main`, push after the owner approves; the local suite must pass. Remote `https://github.com/s070s/OptimizeClaudeForPC.git`.

## 8. Conventions
- Match existing code; every hook bug gets a case in `tests/pre-bash.cases.json` or the matching test. The suite is the regression check.
- Repo files are written with the Write/Edit tools, LF endings. Commit messages are long, descriptive sentences in the repo's existing style.
- Never commit secrets, `.claude.json`, `projects/`, `*.bak-*`, `rules/machine.md`, `pc-profile.json`.

## 9. Gotchas
- A folder argument (`tests/`) fails on Node 24.
- The hook guards against mistakes, not deliberate bypass; it asks outside Bypass mode. It blocks `ls -R` and `wc` (use `eza -T`, `rg -c`).
- A `permissions.ask` rule shows a dialog even in Bypass mode, so the config has none.
- GetFullPath expands 8.3 short names (CI's RUNNER~1); sync tokenizes both forms.
- Memory links `[[project-setup-files]]`, which does not exist (task `OC-FIX-01`).

## 10. Open owner items
- `OC-OWN-NEXT`: choose the next work. The sources do not say whether the owner steps from the 2026-10-31 plan (restart Windows once, antivirus exclusion for `%TEMP%\claude\browser-profiles`) were done.

## 11. Glossary
- Heavy slot: a PC-wide permit to run one CPU-heavy job. Sweep: the hook that stops orphaned test processes and deletes stale browser profiles. Replay: the local check that runs real past commands through two versions of pre-bash. Config dir: `~/.claude`. Tokens `<CFG>` / `<CFGW>`: the config-dir path in repo files.

## 12. Sources
- HANDOFF.md (state, rules, commands); repo `CLAUDE.md`, `README.md`, `bootstrap.ps1` / `sync.ps1` headers, `tests/` names, `git log` (2026-10-25 to 2026-11-04); memory `feedback-locked-folders-prevention.md`; the three plans in `archive/` (decisions of 2026-10-31, the machine-tuning plan, the test-suite and heavy.mjs plan); `claude/skills/fresh-pc-setup/inventory.json` header for groups.

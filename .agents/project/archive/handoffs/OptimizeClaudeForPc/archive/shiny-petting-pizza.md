# Plan: move checks Claude now does by hand into scripts, so they cost no usage

## Context
You asked which parts can run 100% reliably without Claude usage.

**Already free.** Install, sync, PC detection, the tool inventory, all hooks (they run outside the model) and the skill scripts.

**Still costing usage.** These are mechanical, but Claude does them by reading and reasoning each time:
- Checking the hook changes cost the most this session: about 5 review and fix rounds of Opus agents running hand-written test cases.
- Before every heavy job, Claude does the CPU/RAM check, sets low priority, sends output to a temp file and reads its tail.
- Every session loads the rules text in full.
- It noticing a hardware change depends on Claude remembering to rerun bootstrap.

**Goal.** A script or hook does each of these the same way every time. Claude keeps only the judgment work.

Facts checked on this PC:
- Only Pester 3.4 is installed, so the plan uses Node's built-in test runner and needs no install.
- The repo is private: GitHub gives 2,000 free CI minutes a month, and Windows runners count double.
- The gh token has the `workflow` scope, so a workflow file can be pushed.
- `sync.ps1` copies only `$TreeFolders` (skills, agents, commands, rules, hooks); `bootstrap.ps1` copies the whole `claude/` tree.

## 1. Repo test suite + CI (biggest saving)
Everything runs with one command, `node --test tests/`. Node's built-in runner needs no dependency and no install; PowerShell parts run through `pwsh` child processes.
- **`tests/pre-bash.test.mjs` + `tests/pre-bash.cases.json`:** every must-block, must-pass and ask case from this session's review rounds, about 150 (Bash and PowerShell, dialects, git reset/restore). Each case is piped to `claude/hooks/cc/pre-bash.js` and the exit code and ask JSON are checked. A timing case keeps a 5 KB command under 200 ms.
- **`tests/pre-edit-write.test.mjs`:** silencer and skip cases, and a MultiEdit null case.
- **`tests/stop.test.mjs`:** temp git repos and transcripts covering the snapshot, an untracked nested folder, null content blocks, a closing question and attribution. It reuses `dirtySignatures` from `claude/hooks/cc/lib.js` to build the snapshots.
- **`tests/repo.test.mjs`, static checks:**
  - JSON files parse;
  - `SKILL.md` frontmatter is valid, and the skill descriptions together stay under 8,000 chars;
  - `inventory.json` ids are unique, and every `needs` and group exists;
  - `settings.json` has no `ask` rules.
- **`tests/bootstrap.test.mjs`:**
  - runs `bootstrap.ps1 -ConfigDir <temp scratch> -Set Essentials -SkipToolkit -SkipPlugins` against a seeded `settings.json`;
  - asserts that deny and ask rules and env values are retired, that the PC's own rules are kept, and that a retired repo file moves to backup;
  - runs `sync.ps1 -DryRun` against a scratch dir;
  - runs `Invoke-ScriptAnalyzer` on the three `.ps1` files, skipped with a notice where the module is missing.

  Before relying on scratch runs, check that `bootstrap.ps1` with `-ConfigDir` writes nothing outside that dir (registry PATH, git config).
- **`.github/workflows/test.yml`** (`windows-latest`, on push and PR): checkout, setup-node LTS, `Install-Module PSScriptAnalyzer -Force` (on the CI runner only), then `node --test tests/`. It takes about 2 min per run, well inside the free minutes.
- **Repo `CLAUDE.md`** (new, 2 lines): "after changing hooks or scripts run `node --test tests/`; every bug found gets a case in `tests/*.cases.json`". Future hook changes are then checked by the suite, with a reviewer only for design-level review.

## 2. Heavy-job wrapper (removes per-job reasoning)
- **New `claude/scripts/heavy.mjs`** (Node, no dependency, the same runtime as the hooks), run as `node ~/.claude/scripts/heavy.mjs [--pwsh] -- <command>`. It runs the command through Git Bash (path from `pc-profile.json` `gitBash`), or through pwsh with `--pwsh`. Steps:
  - reads `pc-profile.json` for the heavy slots and RAM floor; if the file is missing, it uses 1 slot and 2 GB and prints a notice.
  - **Slot:** counts lock files in `<temp>\claude\heavy\`, one per running job, each holding its PID; locks of dead PIDs are dropped first. With no slot free or the load too high (CPU ≥ 70 %, sampled from `os.cpus()` over 1 s, or `os.freemem()` below the floor), it waits in 30 s polls for up to 5 min, then exits with code 75 and a clear message.
  - **Run:** spawns the command, then sets it to `os.constants.priority.PRIORITY_BELOW_NORMAL`. Output goes to `<temp>\claude\logs\<time>-<first word>.log`.
  - **Report:** prints only the exit code, the duration, the log path and the last 20 lines; the command's own exit code is passed through. The lock is removed in `finally` and on SIGINT/SIGTERM.
  - **Durations:** each run appends its command, duration and exit code to `<temp>\claude\durations.jsonl`.
- `claude/skills/estimate-deadline/SKILL.md`: take measured durations from `durations.jsonl`.
- `sync.ps1`: add `'scripts'` to `$TreeFolders`, so the live copy syncs back.
- `claude/CLAUDE.md` Machine section: the load, priority, log and polling paragraph becomes one line naming `heavy.mjs`.
- Not done: rewriting commands in the hook (`updatedInput`). Silently rewriting a command is surprising, and the one-line rule steers well enough.

## 3. Hardware-change notice at session start
- `claude/hooks/cc/session-start.js` compares `os.cpus().length` with `pc-profile.json` `threads`, and `os.totalmem()` (rounded to GB, ±1 GB) with `ramGb`. When either differs, it prints one line: "hardware changed since bootstrap: run bootstrap.ps1 -SkipToolkit -SkipPlugins". If the profile is missing, it prints a one-line notice instead.
- A case in `tests/session-start.test.mjs` covers it, using a temp `CLAUDE_CONFIG_DIR` with an edited profile.

## 4. Smaller always-loaded rules
- `claude/CLAUDE.md` loads in every session. Shorten the text that hooks and scripts now enforce: the heavy-job procedure (step 2), the browser-profile sweep and cleanup details, and the reserved-name explanation.
- Keep one short line per blocked area, because each blocked try costs a retry turn. Removing the hint completely would raise usage, not lower it.
- Measure the characters before and after and report the saving.

## Not done, since each needs judgment
Coding, debugging, design review, writing reports, choosing what to test, and estimating new kinds of work. A script can't do these reliably.

## Files
- New: `tests/*`, `.github/workflows/test.yml`, `CLAUDE.md` (repo root), `claude/scripts/heavy.mjs`.
- Changed: `claude/hooks/cc/session-start.js`, `claude/CLAUDE.md`, `claude/skills/estimate-deadline/SKILL.md`, `sync.ps1` (`$TreeFolders`), `README.md` (layout, tests, heavy.mjs).

## Verification
- `node --test tests/` passes locally. Push only after you approve it; then the CI run must pass (`gh run view`).
- A deliberate regression, for example removing the `posix &&` arithmetic guard in `pre-bash.js`, makes its cases fail. Revert it afterwards.
- `heavy.mjs`:
  - two parallel calls with the slots set to 1 in a scratch profile: the second waits;
  - killing a run leaves a stale lock, which the next run drops;
  - the log file exists, only the summary is printed, and the exit code is passed through.
- The session-start notice appears with an edited profile.
- The `CLAUDE.md` size is reported before and after. Then apply bootstrap to this PC and commit.

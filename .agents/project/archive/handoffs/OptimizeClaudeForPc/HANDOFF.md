# OptimizeClaudeForPc handoff - 2026-11-07 10:45

New sessions open in `C:\Users\GS\Desktop\handoffs` and work on the repo path `C:\Users\GS\Desktop\Dev\OptimizeClaudeForPc`. Say "resume OptimizeClaudeForPc".

**First check:** another session was working on this repo until at least 16:54 on 2026-11-04 (commits until 16:52, push at 16:54). Run `git log -n 5 --format='%h %ad %s' --date=iso` and `git status -sb`; if there are newer commits or uncommitted changes, ask George whether that session is still running before editing anything.

## State
- Single source of truth for the global Claude Code setup on Windows: rules, skills, agents, hooks, settings and plugin lists under `claude/`, applied to a PC with `bootstrap.ps1` and pulled back with `sync.ps1`. PowerShell + Node hooks and tests; no CI (GitHub Actions off since 2026-11-07).
- 2026-11-10: `main` at `fa5c608`, pushed (origin/main equals it): `ci`/`flow` settings and ask-first rules (`7b1ac80`), PermissionRequest hook for Bypass/plan mode (`17056b1`), four planner-based skills (`b285e1d`), GitHub Actions stripped (`fa5c608`, OC-STRIP-GHA done).
- Remote `https://github.com/s070s/OptimizeClaudeForPC.git`. Branches `fix/la-hooks` and `fix/lb-installer` were merged and removed 2026-11-04.
- About 15 commits today. Newest first: sync tokenizes both the given and the 8.3-expanded config dir (`0b6607a`); README on what sync keeps on a PC with fewer plugins (`7a2b836`); `plugins.json` marks microsoft-docs, modern-web-guidance, superpowers, unity disabled (`e262bab`); sync keeps repo `enabledPlugins` for missing plugins, permission order, sorted `plugins.json` (`eacdeeb`); pre-bash hook refinements (`56653ef`, `7b58b3b`, `5130cd0`); atomic writes of shared busy-orphan/session files (`c6fb0b9`); sweep stops only Git's `find.exe` (`6236817`); NotebookEdit checked like Edit/Write (`1259fc8`); CI actions pinned to SHAs, PSScriptAnalyzer 1.25.0 (`25160be`); whole-path token replacement (`df45c68`).
- 2026-11-15 20:00, owner's own work pulled (PR #1 `both-on-one-pc` merged, branch deleted; main 6d4e049 = origin): README section "Next to OpenCode" (both set-ups on one PC: separate config dirs, the toolkit once, the shared `%TEMP%\claude` heavy-job budget and sweep; OpenCode 2 reads no CLAUDE.md and loads its own copy of each shared skill) (bab9228); the git checkout test quotes the repo path, so it passes in a folder with a space (e4758e6). Suite on 6d4e049: 994 pass, 0 fail, 1 skipped. No bootstrap needed (README and tests only).
- 2026-11-15: OC-IMP-08 done and pushed (main 2f9bdc8), applied with bootstrap: `heavy.mjs --cache` (a pass of the same command on the same clean git tree and cwd within 24 h is reprinted, not rerun; `HEAVY_NO_CACHE=1` forces a run; cache in `%TEMP%\claude\heavy-cache`), review rules (first pass reports everything, re-reviews judge only the fix diff and fail only on Critical/High/Medium, at most 2), scratch kept until a task lands.
- 2026-11-11: OC-IMP-01..07 done and pushed (main 46387da): evidence tables before review, one fix round with narrow agents, the /tmp-in-code hook, wip/ledger in-flight table, merge-keep-both.mjs, land.mjs, browser-gate.mjs; applied with bootstrap. No queued work. Earlier: The three old plans in `~/.claude/plans` were all done (checked against the git log) and are copied to `archive/`.

## Where things are
- `SPEC.md`: purpose, layout, architecture, how to build/test, conventions, gotchas.
- `TASKS.md` (generated): task order and the resume point. The resume point is the next task in TASKS.md (none queued after OC-IMP-07).
- `archive/`: the three old plans (read-only history). `docs/`: none needed.
- Reference only in the repo: `CLAUDE.md.template` (splitting it again would overwrite later changes). `Final Set Up Prompt.md` was deleted (git history keeps it).

## Next steps
See `TASKS.md`. After any change under `claude/hooks/`, `claude/scripts/`, `bootstrap.ps1`, `sync.ps1` or `claude/skills/fresh-pc-setup/`: run the full suite; after `pre-bash.js` changes also the replay (below).

## Rules (from the repo CLAUDE.md and memory)
- No GitHub Actions in this repo (owner 2026-11-06; done 2026-11-07): never add workflows here; checks run locally. Other projects: `ci` setting in `claude/CLAUDE.md` (default off, a project may opt in).
- Every hook bug gets a case in `tests/pre-bash.cases.json` (or the matching `tests/*.test.mjs`) in the same change: "The suite, not an agent re-review, is the regression check."
- George, 2026-10-31: "No rule or instruction may tell sessions to keep a list file of locked folders." Prevent locks instead: leftovers only in `%TEMP%\claude\browser-profiles`; the sweep hook cleans at session start/end; browsers launched with TEMP/TMP there and closed in `finally`; processes stopped by exact PID only.
- Never put secrets, `.claude.json`, `projects/`, `*.bak-*`, `rules/machine.md` or `pc-profile.json` in the repo.
- Heavy plugins (playwright, superpowers, unity, microsoft-docs, modern-web-guidance, github) install switched off.
- The pre-bash hook guards against mistakes, not deliberate bypass; its confirmations are silent in Bypass, refused in plan mode and a dialog elsewhere, instead of `permissions.ask` rules; `permission-request.js` approves every other dialog in Bypass and all but edits in plan mode. It blocks `ls -R` and `wc` (use `eza -T`, `rg -c`).
- No AI attribution in commits; ask before push.

## How to test/run
- Suite: `node --test "tests/*.test.mjs"` (~35 s alone, ~145 s beside the replay; the only check; a folder argument `tests/` fails on Node 24).
- Hook replay before committing a `pre-bash.js` change: `node ~/.claude/scripts/heavy.mjs -- node tests/replay-pre-bash.mjs` (replays this PC's real transcript commands; exit 1 = new blocks: check each, a false block gets a fix + a case). Local only.
- New PC: `pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun`, then without `-DryRun`.
- Pull live config into the repo: `pwsh -NoProfile -NonInteractive -File .\sync.ps1` (`-DryRun`, `-Force`), review `git status` / `git diff`, commit.
- Flow: edit under `claude/` then bootstrap, or edit `~/.claude` then sync. Other PCs: `git pull`, then `bootstrap.ps1`.

## Stale or conflicting
- Memory links `[[project-setup-files]]`, which does not exist. Not settled by the sources: it is task `OC-FIX-01` (memory edit is outside this folder).
- Settled 2026-11-04 (George: "The global rules win"): `Desktop\Locked folders.txt` and every project note that told sessions to keep it (CareerOps, HTML Games, Restoria, PSXizer memories, the Breakpoint handoff) were deleted or fixed.

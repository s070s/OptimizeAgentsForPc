# Plan: speed, locked folders and PC overload in the set-up prompt and template

## Context
The two repo files (`Final Set Up Prompt.md`, `CLAUDE.md.template`) produced the live config on this PC. Three problems showed up in use:
1. **Locked folders**: ~1,400 leftover test-browser profiles (Playwright `playwright_chromiumdev_profile-*`, Lighthouse, custom `ctk-chrome-*`/`flm-profile-*`/`tmp-p6x-*` folders, `HeadlessChrome*`) spread over `%TEMP%`, `restoria-work`, repo folders and scratchpads; each a new folder per run; browsers killed or never closed; only a reboot frees them. A worktree folder stayed held by the session whose cwd was inside it.
2. **PC overload** (session "PC performance diagnosis", 2026-10-31): 5 orphaned `find.exe` crawling `/` from dead Git Bash sessions (73 % CPU), 5 Playwright MCP copies (4 orphaned, from the user-scope `playwright` plugin that every session starts), RAM at 24/32 GB, rule allows 4 heavy jobs on a 6-thread CPU, nothing runs at lower priority.
3. **Slow completion**: pwsh hooks still installed on this PC (~0.8 s per tool call; the prompt already switched to Node on 2026-10-26 but was never re-run), Lighthouse + live-check on every UI change, checks not scaled to the change.
Also the repo still carries serena (skill, MCP add, `.serena/memories` in the stop hook) while the live config dropped it (rg + ast-grep, Claude's project memory folder).

User decisions (asked 2026-10-31): drop serena; Playwright plugin disabled at user scope, enabled per project; heavy-job budget = `floor(threads/3)`, min 1 (6 threads → 2), PC-wide, below-normal priority; **no "locked folders list" instruction** — prevent locks, and when they still happen keep all leftovers in one folder.

Acceptance: both files usable on any PC; hooks/prompt names verified against docs (done this session: SessionEnd exists, reasons `clear|resume|logout|prompt_input_exit|other`, cannot block, 1.5 s shared budget raised by a per-hook `timeout` up to 60 s; plugin `install/enable/disable --scope user|project|local`, project overrides user; `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` default 20, v2.1.217+; `nice -n 10` in Git Bash sets BelowNormal, verified on this PC).

## Files
- `CLAUDE.md.template` — the rules text (pre-split source). Edit lines only; never retype unrelated lines.
- `Final Set Up Prompt.md` — Parts A–E. The split map, replacement lines, hooks table, test matrix, verify numbers and Part E must stay consistent with the template.
- Memory: one `feedback` file (prevention over lists; leftovers in one place) + `MEMORY.md` line.

## 1. `CLAUDE.md.template` edits

### Drop serena (match the live `~/.claude/CLAUDE.md` wording where it exists)
- L4 `1. Orient`: serena chain → `read the project CLAUDE.md and Claude's project memory (a `wip.md` there = unfinished work → resume from it, no re-exploration)`; keep the batched git/task-list shell call, docs, tokei/eza parts.
- L8 `5. Do:` → `memory file `wip.md` in Claude's project memory folder (…; never committed)`.
- L14: drop `serena edits,`. L26: `(Edit tool, serena symbol edits)` → `(Edit tool)`.
- L35 `MCP:` bullet: drop the serena add and the `serena_config.yml` line; keep only the per-project playwright/terminator sentence (becomes `MCP: only in projects that need them …`).
- L45 `Navigate code`: rewrite serena-free: Grep/Glob tools and `rg -F` for references, `ast-grep` for structure, Read tool line ranges, big files via rg/jq/head — and move it into `skills/find-and-search` (split map).
- L66: `find_referencing_symbols` → `rg -F`/ast-grep. L78: `serena/`rg`` → ``rg`/ast-grep`.

### Load budget and priority (Machine, Agents)
- L16: `max ~4 CPU-heavy jobs (…) at once` → `at most {{heavy slots}} CPU-heavy jobs (builds, test suites, headless browsers, Lighthouse, hyperfine) at once PC-wide — other sessions, agents and my own work count; the SessionStart hook prints the load line; before each heavy job re-check (CPU ≥ 70 % or free RAM < 4 GB → wait, 30 s polls, max 5 min, then ask); every heavy job at below-normal priority (Git Bash `nice -n 10 <cmd>`, pwsh `Start-Process -PriorityClass BelowNormal`)`.
- New Machine line: `Sessions: the budget is PC-wide; archive/close a session when its task is done (an open session keeps its MCP servers, browsers and shells alive); never leave a session's cwd inside a worktree you will delete`.
- Agents: `at most {{heavy slots}} agents that build or test at once (search-only agents are not heavy)`.
- L46 Web: `--workers=2` → `--workers={{heavy slots}}`.

### Locked-folder prevention (Machine L20, Web L46, Lighthouse)
- L20 extended / new line `Test browsers`: launch only through something that closes them (Playwright `browser.close()`/`context.close()` in `finally`, MCP `browser_close`, Lighthouse's own exit); never kill a browser, test runner or search by name — by exact PID only, and only one this session started; every browser-launching command (Playwright test, Lighthouse, custom scripts) runs with `TEMP` and `TMP` set to `<temp>/browser-profiles` (created first) so every profile lands in that one folder; a persistent profile (`--user-data-dir`, `launchPersistentContext`) = one fixed folder per project and purpose inside it, reused, never a new folder per run; before the session ends: browsers closed, their processes gone, profile folders deleted with 3 retries 2 s apart; still locked → leave it there (the sweep hook retries at every session start and end), never create a sibling.
- New line `Searches and long commands`: every search scoped to the project folder (never a drive root, `/`, `~`, `$HOME`); every command has a timeout; stop every process this session started before it ends.
- L9 Finish: `plus Lighthouse when UI/perf changed` → `Lighthouse only when I ask or the task is page performance`; add `checks scale with the change: text/docs/config-only → formatter only; one module → its tests`.
- L46 Web bullet: add the `TEMP`/`TMP` override and workers placeholder; Lighthouse sentence: same override.

### Recompute the template facts
After edits: line count, bytes, non-whitespace count (Part A's pwsh one-liner), and the line numbers of the changed/placeholder lines → used in Part A step 1, Part C and Part B step 6.

## 2. `Final Set Up Prompt.md` edits

### Header / Part A
- L3: add `re-checked 2026-10-31: SessionEnd, plugin scopes, CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS, nice`.
- New change note (after L11): what this revision fixes (locked profiles, orphan processes, load budget, serena dropped, Playwright per project).
- Part A new step: a PC set up before 2026-10-26 still runs pwsh hooks → re-run Part B (hooks become Node); close other building/testing sessions before the run.
- L18 and Part C L222: new expected numbers.

### Part B session rules / pre-decided
- L33 name list: add `SessionEnd`, `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, `claude plugin enable/disable --scope`. 
- L51 `[Q2]` text: drop `and the serena MCP`. L56 bundle-serena rule: delete.
- New pre-decided: `{{heavy slots}}` = `max(1, floor(threads/3))` from inspect.ps1; `nice` presence reported (Git Bash `command -v nice`).

### Step 1 inspect
- Git Bash tool loop: add `nice`. pwsh JSON: threads already collected; add count of running `chrome.exe --headless`, `find.exe`, `@playwright/mcp` node processes with a dead parent (inventory only).

### Step 2 research
- env-vars page: add `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`. hooks page: add SessionEnd (reasons, budget, `timeout`). plugins cli-reference: `enable`/`disable` `--scope` values and override behaviour (always, not only with a bundle).

### Step 4a settings
- env: `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` = `4` (documented default 20; reason: 6-thread PC, agents that build/test count against the budget).
- hooks: add `sweep.js` rows (below). Merge filter `ours` regex: add `sweep`.

### Step 4b split map / replacement lines
- Remove row `skills/serena-navigate`; add the serena-free `Navigate code` bullet to the `find-and-search` row.
- Replacement `1. Orient` → the live wording (`… → read the project CLAUDE.md and its memory (incl. `wip.md`); navigate code with `rg` and ast-grep. The SessionStart hook already printed …`).
- Index line (L144): drop `serena-navigate`; `wip → serena memories` → `wip → Claude's project memory`.
- fresh-pc-setup description: drop `serena MCP`. Delete the `serena-navigate` description bullet.
- lighthouse description: `Use only when asked or for a page-performance task.`
- playwright-e2e prefix line: add `Browser profiles → `<temp>/browser-profiles` (TEMP/TMP override), close every browser in `finally`.`
- Placeholder table: `{{heavy slots}}` → computed value (appears in Machine, Agents and the playwright-e2e skill after the split).
- Dropped/moved line list updated to the new template line numbers.

### Step 4c hooks
- `session-start.js`: `compact` line → `read the wip memory in Claude's project memory folder`; on `startup` only: run `sweep.js --report` and print its one load line.
- New `sweep.js` (SessionStart matcher `startup`, timeout 20; SessionEnd all reasons, `timeout` 60): one pwsh `-File hooks/cc/sweep.ps1` call (`Get-CimInstance Win32_Process` once, `Select-Object ProcessId, ParentProcessId, Name, CommandLine`): (a) orphans = processes named `find.exe`, `chrome.exe`, `chrome-headless-shell.exe`, `msedge.exe`, `node.exe`, `lighthouse*` whose command line matches `--headless|--user-data-dir=.*browser-profiles|playwright_chromiumdev_profile|@playwright/mcp|lighthouse` (find.exe: any) and whose `ParentProcessId` is not a live PID → `Stop-Process -Id` each, log to hooks.log; the user's own browsers (no `--headless`, no test profile) never match; (b) folders under `<temp>/browser-profiles` plus top-level `%TEMP%` folders matching `playwright_chromiumdev_profile-*`, `lighthouse.*`, `HeadlessChrome*`, last write > 1 h ago and named in no running process's command line → delete (3 tries); failures counted, never listed to a file; (c) with `--report` (SessionStart) stdout one line: `load: cpu N % | free RAM N GB | heavy slots N | orphans stopped N | profiles deleted N, still locked N (<temp>/browser-profiles)`; SessionEnd prints nothing. Fail open; never `Stop-Process -Name`.
- `pre-bash.js` additions: prefix words `timeout`, `nice`, `env`, `caffeinate`; block `taskkill … /IM`, `Stop-Process … -Name`, `pkill`, `killall` → `stop by exact PID, only a process this session started`; block `fd`/`rg`/`find`/`Get-ChildItem` whose search root is `/`, `/c`, `C:\`, `C:/`, `~`, `$HOME`, `$USERPROFILE` → `scope the search to the project folder`; block `playwright test` / `lighthouse` when the command has no `browser-profiles` in a `TEMP=` assignment → `run with TEMP and TMP set to <temp>/browser-profiles`.
- `stop.js`: wip path = `<config dir>/projects/<cwd or repo top with non-alphanumerics → '-'>/memory/wip.md` (as the live stop.ps1 does); `git status --porcelain -- .` without `':!.serena'`; message text `wip memory exists`.
- `pre-compact.js` text: `update the wip memory now`.
- Test matrix additions: pre-bash blocked `taskkill /F /IM chrome.exe`, `Stop-Process -Name node`, `pkill chrome`, `timeout 60 find / -name x`, `fd x /`, `rg -n x C:/`, `npx playwright test`; allowed `Stop-Process -Id 123`, `taskkill /F /PID 123`, `fd x src`, `TEMP="C:/…/Temp/claude/browser-profiles" TMP="$TEMP" nice -n 10 npx playwright test --reporter=dot`, `nice -n 10 npm run build`; stop → wip case via `CLAUDE_CONFIG_DIR=$TMPC/t/cfg` with a fake `projects/<slug>/memory/wip.md` → 2; sweep → `--report` run on the live PC prints the load line and stops nothing when no orphan exists (output shown), malformed stdin → 0, `node --check`.

### Step 4d setup.ps1
- Drop the serena MCP add and the `serena_config.yml` line; no `serena@` plugin check. Add `New-Item -Force` of `$env:TEMP\claude\browser-profiles`.

### Step 5c / Part E
- Remove the serena rows and the `claude plugin install serena@…` fallback line (user uninstalled it; a serena plugin found installed → listed as leftover).
- Playwright row: `installed at user scope, disabled there; enabled per project`; fallback adds `claude plugin disable playwright@claude-plugins-official --scope user`; per-project line documented: `claude plugin enable playwright@claude-plugins-official --scope project` (or `local`). Step 5c: a row marked `disabled at user scope` → `claude plugin disable … --scope user --json` after install (already-disabled → `already_in_goal_state` = ok).
- Status paragraph (L300): drop `serena → connection closed`.

### Step 6 verify / step 7 report
- Template-only line list and counts recomputed from the edited template; split-output numbers (`64 lines / 10804`) replaced by `reported by the run` (no fixed number).
- Verify adds: `sweep.js --report` printed a load line; `hooks` has SessionEnd entry; `.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS=="4"`.
- Report "Steps only I can do" adds: restart Windows once to free profiles locked before this run; antivirus exclusion for `%TEMP%\claude\browser-profiles`; per project `claude plugin enable playwright … --scope project`; fix or remove MCP servers that fail at every start (github auth, postman sign-in) — each costs start-up time.

## 3. Memory
`feedback-locked-folders-prevention.md`: prevent locks (one profile folder, graceful close, sweep), no list file; leftovers in one place. Add to `MEMORY.md`.

## 4. Verification
- `rg -n -i serena` on both files → nothing (except the leftover rule and Part E "found installed → leftover").
- `rg -n '\{\{' CLAUDE.md.template` → placeholders only in Machine, Agents, Web lines (list them in step 4b's table).
- Every anchor/marker named in the split map occurs exactly once: `rg -c -F '<anchor>' CLAUDE.md.template` for each row.
- Counts: pwsh one-liner from Part A on the edited template → the numbers written into Part A L18, Part C, step 6.
- Hook pseudocode cross-check: every rule in the pre-bash table has a matrix case; sweep description names stdin fields only from the hooks page (`session_id`, `cwd`, `source`, `reason`).
- `git diff --stat`; commit in repo style (`Prevent locked browser profiles, cap PC load and drop serena`).

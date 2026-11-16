# Claude Code set-up for Windows

One source of truth for the global Claude Code configuration (`~/.claude`): rules, skills, agents, hooks, settings and plugins. Versioned here, applied to any PC with one script.

## Layout

| path | what it is |
|---|---|
| `claude/` | the config tree as it runs: `CLAUDE.md`, `settings.json` (no secrets, config-dir path as `<CFG>`/`<CFGW>` tokens), `settings.meta.json` (names of the env keys left out), `plugins.json`, `skills/`, `agents/`, `rules/`, `hooks/cc/`, `scripts/` |
| `claude/scripts/heavy.mjs` | runs a CPU-heavy job the way the rules ask: waits for a free heavy slot and a calm PC, below-normal priority, full output to `%TEMP%\claude\logs`, a short summary, durations to `%TEMP%\claude\durations.jsonl` (last 2000 runs, program name and a hash, no full command); `--` before the command is required; the CPU check applies only while no other heavy job runs; `--cache` (test suites and gates) reprints a pass of the same command on the same clean git tree and cwd from the last 24 h (`%TEMP%\claude\heavy-cache`) instead of rerunning it, `HEAVY_NO_CACHE=1` forces a run; exit code: the command's own, 75 no slot within 5 min, 2 usage error, 127 the shell could not start |
| `tests/` | `node --test "tests/*.test.mjs"`: the hooks' block/pass cases, the Stop hook, `heavy.mjs`, a scratch-folder bootstrap and sync run, the optimize-performance planner, static checks of the JSON, skills, tech guides and inventory; it runs locally only (the repo has no CI and GitHub Actions are off); `node tests/replay-pre-bash.mjs` replays this PC's real transcript commands through the HEAD and the working-tree `pre-bash` hook and lists changed verdicts |
| `CLAUDE.md` | rules for working on this repo itself (run the tests, add a case per bug) |
| `claude/skills/fresh-pc-setup/inventory.json` | the inventory: ~390 tools and 16 plugins in 37 groups (languages, databases, containers, security…), tagged `essential` (always installed) or `optional` (your choice); items with no Windows package are listed with the reason (`kind: reference`), tools bundled with another are `kind: included` |
| `claude/skills/tech-guides/` | objective rules per tech (correctness, performance, security, errors by severity, bad practices, edge cases), each sourced from official docs; `SKILL.md` indexes the guides, `guide-format.md` is the format the tests check |
| `claude/skills/optimize-performance/` | test, analyze, profile and speed up an app: `scripts/plan.mjs` reads the project's files and `stacks.json` (per-stack tools from the inventory, plus an "Any repository" entry for cross-stack scanners) and prints the ready command per role and the tools still missing; `--roles a,b` prints only those roles |
| `claude/skills/code-health/`, `security-audit/`, `dependency-upgrades/`, `test-coverage/` | the same planner for analyzers, linters and type checks; vulnerable packages, secrets and static security scans; outdated packages upgraded one at a time; coverage and mutation gaps; each fixes what it finds |
| `bootstrap.ps1` | new or existing PC: reads the PC's hardware, toolkit install, config tree, `settings.json` merge, plugins; prints the steps only a person can do |
| `sync.ps1` | source PC: copies the live `~/.claude` back into `claude/`, so `git status` shows the drift |
| `CLAUDE.md.template` | the original rules text the generator split into `claude/`; reference only |

## New PC, step by step

Windows 10 or 11 with `winget` (App Installer, present on current Windows). A normal user account is enough; only some optional tools (Docker Desktop, PostgreSQL, MySQL) ask for admin.

1. **Install the four prerequisites.** Open Windows PowerShell (Start, type `powershell`) and run:

   ```powershell
   winget install -e --accept-package-agreements --accept-source-agreements Git.Git Microsoft.PowerShell GitHub.cli Anthropic.ClaudeCode
   ```

   Optional, the desktop app: `winget install -e --accept-package-agreements --accept-source-agreements Anthropic.Claude`.

2. **Close that window and open a new one** with PowerShell 7 (Start, type `pwsh`), so the new programs are on PATH. Check: `git --version`, `gh --version`, `claude --version` each print a version.

3. **Sign in to GitHub** (the repo is private): `gh auth login` (GitHub.com, HTTPS, log in with a web browser), then `gh auth setup-git`, so `git clone` and `git push` use that login.

4. **Sign in to Claude:** run `claude`, type `/login`, finish in the browser, then `/exit`. Doing this before step 6 lets the same run install the plugins (without it, step 6 skips them and asks you to run it again).

5. **Get the repo:**

   ```powershell
   cd $HOME
   gh repo clone s070s/OptimizeClaudeForPC
   cd OptimizeClaudeForPC
   ```

6. **Preview, then apply:**

   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1
   ```

   The dry run changes nothing and lists what would be installed and written. The real run takes from a few minutes (essentials) to an hour or more (everything).

7. **Do the printed "steps only you can do"**, at the end of the output. Always: quit Claude Desktop completely (tray icon, Quit) and close every Claude Code terminal, then relaunch, so PATH, env and hooks reload. Sometimes: env values to set again (secrets are never in the repo), an optional antivirus exclusion for `%TEMP%\claude` and the toolchain folders.

8. **Check:** in a new `pwsh` window, `Get-Content $HOME\.claude\rules\machine.md` shows this PC's hardware and heavy-job slots, and `claude plugin list` lists the plugins (the heavy ones switched off).

### What step 6 asks

It asks what to install: `1` everything (many GB; Docker Desktop, PostgreSQL, MySQL and others ask for admin), `2` essentials only (the default), or `3` essentials plus the groups you pick from a numbered list (single tool names work too). Without a console, choose with parameters instead: `-Set All`, `-Set Essentials`, or `-Optional python,hyperfine,unity` (group or item names from `inventory.json`; plugins by their short name). A chosen group or tool brings the runtime it needs (`needs`), e.g. `rust` brings rustup and cargo-binstall. A non-interactive run without either reuses the PC's last choice, else installs the essentials only. Items left out are never uninstalled. Plugins that add a lot of text to every session (playwright, superpowers, unity, microsoft-docs, modern-web-guidance, github) install switched off; turn one on in a project that needs it with `claude plugin enable <id> --scope project`.

`-SkipToolkit` and `-SkipPlugins` skip those two parts (config files and settings are still applied).

### Updating a PC that already has it

```powershell
cd $HOME\OptimizeClaudeForPC
git pull
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1
```

Then quit and relaunch Claude as in step 7.

Re-running is safe: identical files are skipped, changed files are backed up as `<file>.bak-<timestamp>`, files that exist only on the PC stay. A file an earlier run installed that the repo has since removed (for example a deleted skill) is moved to such a backup, unless you changed it on this PC; `~/.claude/repo-files.json` records what was installed.

`sync.ps1` refuses to run while repo files are newer than the live copy or missing from it (changes pulled but not yet applied with `bootstrap.ps1`), so it never reverts them, and refuses to overwrite a repo `settings.json` or `plugins.json` that differs from what it would write and is newer than every live file it is built from; `-Force` overrides. Inventory plugins this PC did not install keep their repo entries in `plugins.json` and `settings.json`, and permission rules keep the repo's order, so a sync from a PC with fewer plugins changes nothing it does not have to. `-DryRun` lists every file it would copy into the repo or delete from it.

## Next to OpenCode

The OpenCode counterpart `OptimizeOpenCodeForPc` can be installed on the same PC; it installs into `~/.config/opencode`, this repo into `~/.claude`, and neither writes into the other's folder.

- **Order:** either order works. Run the toolkit once: the two inventories install the same tools, so the second bootstrap can take `-SkipToolkit`.
- **Shared on purpose:** `%TEMP%\claude` (heavy-job slots, logs, `--cache` results, browser profiles, the sweep). Both `heavy.mjs` copies use the same lock format, so the heavy-job budget is PC-wide across both tools; each tool's sweep stops only orphans (processes whose parent is gone), never the other tool's live browsers or shells.
- **Rules and skills:** OpenCode 2 (what OpenCode Desktop runs) reads `AGENTS.md` only, never `~/.claude/CLAUDE.md`. It also reads `~/.claude/skills`, but every skill of this repo has a same-named copy in the OpenCode repo, and OpenCode loads that one.

## Fitted to each PC

Nothing about the source PC's hardware is copied. `bootstrap.ps1` reads the PC it runs on (Windows version, CPU cores and threads, RAM, drive types, antivirus, pwsh version, Git Bash path) and writes:

- `~/.claude/rules/machine.md`: those facts for Claude, the heavy-job limit (one per 3 CPU threads, at least 1), the free-RAM floor (RAM ÷ 8, at least 2 GB) and the optional groups and items chosen;
- `~/.claude/pc-profile.json`: the same values and your install choice (read by the session hooks and `setup.ps1`);
- `settings.json` env: `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` (2 per heavy-job slot) and `CLAUDE_CODE_GIT_BASH_PATH`.

Run it again after a hardware change.

## Settings

`claude/CLAUDE.md` starts with two settings: `ci=off` (default; never add, edit or wait for CI workflows, checks run locally) or `ci=github-actions`, and `flow=per-task` (default; implement, test, review and commit each task before the next) or `flow=batch` (implement everything, then each task's tests, the full suite and one review). Change the default there, or override it in one project with a line like `Settings: ci=github-actions` in that project's `CLAUDE.md`.

## Permission modes

- Bypass permissions: the `permission-request` hook approves every permission dialog Claude Code would still show (for example the Desktop app's critical-path `rm` check), and the `UserPromptSubmit` hook prints `mode bypassPermissions`, which makes the rules' ask-first items (installs, push, deletions…) approved. Paid services and the built-in safety rules (passwords, payments, account creation) are never approved by a mode.
- Plan: the same hook approves every dialog except edits (plan mode keeps blocking those until the plan is approved); the `pre-bash` hook refuses its confirmation items below instead of asking, so nothing that changes things runs while planning.
- Other modes: dialogs as usual. With a `PermissionRequest` hook configured, Claude Code denies a critical-path `rm` outside Bypass instead of asking.
- Still shown in every mode, by design: questions (AskUserQuestion), the plan approval, approvals for messages from other sessions, and the Desktop app's own browser-site and artifact approvals, which settings cannot reach.

Claude Code shows a dialog for every `permissions.ask` rule even in Bypass permissions mode, so the config has none. The confirmations for `git push`, branch deletes, `gh pr merge`, `mise use`; installs (`npm install`/`ci`/`add`, `pnpm add`/`install`, `yarn add`/`install`, `bun add`/`install`, `pip install`, `uv add`, `uv pip install`); `rm` and `Remove-Item` with its PowerShell aliases (`del`, `erase`, `rd`, `ri`, `rm`, `rmdir`); and commands that run other commands or write files from a read-only tool (`fd -x`/`-X`/`--exec`/`--exec-batch`, `rg --pre`, `git diff|log|show|format-patch --output`) come from the `pre-bash` hook instead: none in Bypass, refused in Plan, a dialog in the other modes. `bootstrap.ps1` removes those old ask rules from a PC and names any other ask rule it finds.

The `pre-bash` hook reads the command text, so it guards against mistakes, not against a command built to slip past it: a value it cannot see (a variable holding `stash`, a script file it does not open) gets through. It fails closed where it can — text nested too deep, a command over 64 KB, brackets over 100 deep, text piped into a shell it cannot read — because a hook that crashes or times out lets the command run. Git's own state (commits, the reflog) and `git push` asking first are the backstop for what it misses.

## Changing the configuration

1. Edit a file under `claude/` (then `bootstrap.ps1` applies it here) or under `~/.claude` directly (then step 2). `claude/` is the only source of the rules: `CLAUDE.md.template` is the original rules text, kept for reference; the old generator prompt was deleted (git history keeps it), and splitting the template again would overwrite later changes.
2. `pwsh -NoProfile -NonInteractive -File .\sync.ps1`, review `git status` (new untracked files) and `git diff`, commit.
3. Other PCs: `git pull`, then `bootstrap.ps1`.

## Never in the repo

`.claude.json`, credentials, `projects/`, history, todos, shell snapshots, plugin caches, `*.bak-*`, the per-PC `autoMode` profile, `rules/machine.md`, `pc-profile.json`, the two PC-derived env keys, secret files (`.env`, `.env.*`, `.envrc`, `mise.local.toml`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `settings.local.json`; the root `.gitignore` ignores them too), and any `settings.json` env value whose name (KEY, TOKEN, SECRET, PASSWORD, PAT, CRED, AUTH, COOKIE, SESSION, DSN, CONN …) or value (`Bearer`/`Basic`, a URL with user:password@, a known token prefix, a JWT, one 32+ character word) looks secret (`settings.meta.json` lists the names to set again).

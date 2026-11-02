# Claude Code set-up for Windows

One source of truth for the global Claude Code configuration (`~/.claude`): rules, skills, agents, hooks, settings and plugins. Versioned here, applied to any PC with one script.

## Layout

| path | what it is |
|---|---|
| `claude/` | the config tree as it runs: `CLAUDE.md`, `settings.json` (no secrets, config-dir path as `<CFG>`/`<CFGW>` tokens), `settings.meta.json` (names of the env keys left out), `plugins.json`, `skills/`, `agents/`, `rules/`, `hooks/cc/` |
| `claude/skills/fresh-pc-setup/inventory.json` | the inventory: ~390 tools and 16 plugins in 36 groups (languages, databases, containers, security…), tagged `essential` (always installed) or `optional` (your choice); items with no Windows package are listed with the reason (`kind: reference`), tools bundled with another are `kind: included` |
| `bootstrap.ps1` | new or existing PC: reads the PC's hardware, toolkit install, config tree, `settings.json` merge, plugins; prints the steps only a person can do |
| `sync.ps1` | source PC: copies the live `~/.claude` back into `claude/`, so `git status` shows the drift |
| `Final Set Up Prompt.md` | the generator: a Claude Code prompt that builds the tree from the rules text; used only when the rules change |
| `CLAUDE.md.template` | the rules text the prompt splits into `claude/` |

## New PC

A fresh Windows install has no Git, PowerShell 7 or Claude Code. Install them first from any PowerShell window, then open a new window so they are on PATH:

```powershell
winget install -e --accept-package-agreements --accept-source-agreements Git.Git Microsoft.PowerShell Anthropic.ClaudeCode
winget install -e --accept-package-agreements --accept-source-agreements Anthropic.Claude  # optional: Claude Desktop
```

Then, in the new window:

```powershell
git clone https://github.com/s070s/OptimizeClaudeForPC.git
cd OptimizeClaudeForPC
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1
```

It asks what to install: `1` everything (many GB; Docker Desktop, PostgreSQL, MySQL and others ask for admin), `2` essentials only (the default), or `3` essentials plus the groups you pick from a numbered list (single tool names work too). Without a console, choose with parameters instead: `-Set All`, `-Set Essentials`, or `-Optional python,hyperfine,unity` (group or item names from `inventory.json`; plugins by their short name). A chosen group or tool brings the runtime it needs (`needs`), e.g. `rust` brings rustup and cargo-binstall. A non-interactive run without either reuses the PC's last choice, else installs the essentials only. Items left out are never uninstalled.

Then do the printed "steps only you can do": sign in (`claude` then `/login`, `gh auth login`), quit and relaunch Claude, optional antivirus exclusion. `-SkipToolkit` and `-SkipPlugins` skip those steps.

Re-running is safe: identical files are skipped, changed files are backed up as `<file>.bak-<timestamp>`, files that exist only on the PC stay.

## Fitted to each PC

Nothing about the source PC's hardware is copied. `bootstrap.ps1` reads the PC it runs on (Windows version, CPU cores and threads, RAM, drive types, antivirus, pwsh version, Git Bash path) and writes:

- `~/.claude/rules/machine.md`: those facts for Claude, the heavy-job limit (one per 3 CPU threads, at least 1), the free-RAM floor (RAM ÷ 8, at least 2 GB) and the optional groups and items chosen;
- `~/.claude/pc-profile.json`: the same values and your install choice (read by the session hooks and `setup.ps1`);
- `settings.json` env: `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` (2 per heavy-job slot) and `CLAUDE_CODE_GIT_BASH_PATH`.

Run it again after a hardware change.

## Bypass permissions mode

Claude Code shows a dialog for every `permissions.ask` rule even in Bypass permissions mode, so the config has none. The confirmations for `git push`, branch deletes, `gh pr merge`, `mise use`, `npm install`/`ci`, `rm` and `Remove-Item` come from the `pre-bash` hook instead: a dialog in the other modes, none in Bypass. `bootstrap.ps1` removes those old ask rules from a PC and names any other ask rule it finds.

## Changing the configuration

1. Edit the rules in `CLAUDE.md.template` and run the prompt (`Final Set Up Prompt.md`, Part A), or edit a file under `~/.claude` directly.
2. `pwsh -NoProfile -NonInteractive -File .\sync.ps1`, review `git diff`, commit.
3. Other PCs: `git pull`, then `bootstrap.ps1`.

## Never in the repo

`.claude.json`, credentials, `projects/`, history, todos, shell snapshots, plugin caches, `*.bak-*`, the per-PC `autoMode` profile, `rules/machine.md`, `pc-profile.json`, the two PC-derived env keys, and any `settings.json` env key whose name looks like a secret (`settings.meta.json` lists the names to set again).

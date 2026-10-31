# Claude Code set-up for Windows

One source of truth for the global Claude Code configuration (`~/.claude`): rules, skills, agents, hooks, settings and plugins. Versioned here, applied to any PC with one script.

## Layout

| path | what it is |
|---|---|
| `claude/` | the config tree as it runs: `CLAUDE.md`, `settings.json` (no secrets, config-dir path as `<CFG>`/`<CFGW>` tokens), `settings.meta.json` (names of the env keys left out), `plugins.json`, `skills/`, `agents/`, `rules/`, `hooks/cc/` |
| `bootstrap.ps1` | new or existing PC: toolkit install, config tree, `settings.json` merge, plugins; prints the steps only a person can do |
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
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\bootstrap.ps1
```

Then do the printed "steps only you can do": sign in (`claude` then `/login`, `gh auth login`), quit and relaunch Claude, optional antivirus exclusion. `-SkipToolkit` and `-SkipPlugins` skip those steps; `-IncludeChrome` adds Chrome.

Re-running is safe: identical files are skipped, changed files are backed up as `<file>.bak-<timestamp>`, files that exist only on the PC stay.

## Changing the configuration

1. Edit the rules in `CLAUDE.md.template` and run the prompt (`Final Set Up Prompt.md`, Part A), or edit a file under `~/.claude` directly.
2. `pwsh -NoProfile -NonInteractive -File .\sync.ps1`, review `git diff`, commit.
3. Other PCs: `git pull`, then `bootstrap.ps1`.

## Never in the repo

`.claude.json`, credentials, `projects/`, history, todos, shell snapshots, plugin caches, `*.bak-*`, the per-PC `autoMode` profile, and any `settings.json` env key whose name looks like a secret (`settings.meta.json` lists the names to set again).

# Manual: install, configure, remove

Step-by-step guide for setting up this repo's agent set-up on a Windows PC by hand. The README has the overview; this file has every command.

Contents:
1. [Before you start](#1-before-you-start)
2. [Install](#2-install)
3. [Update or reinstall](#3-update-or-reinstall)
4. [Remove](#4-remove)
5. [Start fresh with one client](#5-start-fresh-with-one-client)
6. [Configure after installing](#6-configure-after-installing)
7. [Steps only you can do](#7-steps-only-you-can-do)
8. [Troubleshooting](#8-troubleshooting)

## 1. Before you start

- **Use a normal terminal.** Open Windows Terminal or a PowerShell 7 window. `install.ps1` and `uninstall.ps1` refuse to run inside an agent's desktop app (the Claude desktop app is a packaged app, so anything its shell installs lands in the app's private copy, not on the PC).
- **Close the client you change.** Close every window and terminal of a client before you remove its set-up; a running client is left alone. Installing over a running client works, but restart it afterwards so it loads the new set-up.
- **Prerequisites** (once per PC): Git, PowerShell 7.4 or later and the GitHub CLI. The installer brings Node itself (the toolkit step runs first).
  ```powershell
  winget install -e --id Git.Git
  winget install -e --id Microsoft.PowerShell
  winget install -e --id GitHub.cli
  ```
  Open a new PowerShell 7 window afterwards (the one that ran `winget` does not see the new commands yet).
- **Get the repo** (it is private, so sign in first):
  ```powershell
  gh auth login
  gh auth setup-git
  gh repo clone s070s/TailorAgents
  cd TailorAgents
  ```
- **Every command below runs from the repo folder.** Add `-DryRun` to any install or uninstall command to see what it would do without changing anything.

## 2. Install

### The clients

| Name | Client | Config dir | Temp folder |
|---|---|---|---|
| `claude` | Claude Code | `~/.claude` (or `CLAUDE_CONFIG_DIR`) | `%TEMP%\claude` |
| `opencode` | OpenCode 2 | `~/.config/opencode` (or `XDG_CONFIG_HOME\opencode`) | `%TEMP%\opencode` |
| `copilot` | GitHub Copilot CLI | `~/.copilot` (or `COPILOT_HOME`) | `%TEMP%\copilot` |
| `codex` | OpenAI Codex CLI | `~/.codex` (or `CODEX_HOME`) | `%TEMP%\codex` |

### Common installs

One client:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude
```
Several clients:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude,codex
```
All four:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients all
```
Leave out `-Clients` in a console and a menu asks which clients; a run that is not interactive needs it.

Each client touches only its own folders, so you can add another one later with another run.

### What one run does

1. The **toolkit** (command-line tools the agents use: ripgrep, jq, Node, mise and others), once for the PC.
2. For each client: its **desktop app and CLI** from winget, unless already installed (Claude: `Anthropic.Claude`, `Anthropic.ClaudeCode`; Codex: the ChatGPT app `OpenAI.ChatGPT`, which holds the Codex app, and `OpenAI.Codex`; Copilot: `GitHub.CopilotApp`, `GitHub.Copilot`; OpenCode: `Anomaly.OpenCode.Desktop`, `Anomaly.OpenCode`).
3. The client's **set-up**: rules (Claude: `CLAUDE.md`), skills, subagents, guard hooks and helper scripts, copied into its config dir.
4. Its **native config merged** (Claude: `settings.json`): the repo's keys go in, your own keys stay.
5. The **per-PC files** `pc-profile.json` and `rules/machine.md` (this PC's hardware).
6. A list of **steps only you can do** (section 7).

### Every install option

| Option | What it does |
|---|---|
| `-Clients <names>` | `claude`, `opencode`, `copilot`, `codex` (comma-separated) or `all` |
| `-DryRun` | List what would be created, replaced or merged, and which live files differ; write nothing |
| `-Set Essentials` | Toolkit: the essential tools only |
| `-Set All` | Toolkit: every essential and optional tool |
| `[-Set Pick] -Optional <groups or names>` | Toolkit: the essentials plus the optional groups or tools you name, e.g. `-Optional python,hyperfine`. A group can leave members out with `:-<member>`, e.g. `-Optional terminal-for-you:-bat:-delta` (a left-out member still comes when another chosen group has it or a chosen tool needs it) |
| `-RuntimeVersion Lts` / `Latest` | Toolkit: Node, Java (Temurin, Microsoft OpenJDK) and the .NET SDK at the newest LTS their vendor names at install time (default), or at the newest release (Microsoft OpenJDK has LTS builds only). Left out: a question in a console, else the PC's last choice, saved in `selection.json`. A vendor feed that does not answer within 15 s → the version pinned in `inventory.json`, and the run says so |
| `-SkipToolkit` | Install no tools, only the client set-ups |
| `-SkipPlugins` | Claude Code: skip its plugins |
| `-SkipApp` | Check and install no desktop app and no CLI |
| `-SkipCli` | Install the desktop apps only, no CLI |
| `-Model <provider/model>` | OpenCode: its model |
| `-AgentModel searcher=<provider/model>` | OpenCode: the model of one agent (only agents OpenCode, the repo or the PC defines) |
| `-CodexAgentModel searcher=<model-id>` | Codex: the model of `searcher`, `implementer` or `reviewer`, written as `model = "<id>"` into `agents/<role>.toml` (left out: a model line already there stays) |

**Toolkit menu.** Without `-Set`, an interactive console shows a menu. Enter keeps the PC's last choice (or means the essentials only on a first install). With "essentials + groups you pick", each group you choose then lists its optional members, all chosen; name or number the ones to leave out (Enter keeps them all). Essentials are never listed: they always install. A run that is not interactive uses the PC's last choice, else the essentials only. The choice is saved in `%LOCALAPPDATA%\TailorAgents\selection.json`, left-out members included (`terminal-for-you:-bat`), so keeping the last choice restores exactly those items; a `selection.json` from before, with plain group names, still works.

Example without any menu:
```powershell
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\install.ps1 -Clients all -Set Pick -Optional python,hyperfine
```

## 3. Update or reinstall

After `git pull`, run the same install command again. It is safe over an existing set-up, including one made by hand:

- Identical files are skipped.
- A file that would change is first backed up next to itself as `<file>.bak-<timestamp>` (only the newest backup of a file is kept).
- Files that exist only on the PC are never deleted. A file an earlier run installed and the repo has since removed is moved to such a backup, unless you changed it.
- Native config is merged, not replaced: Claude `settings.json`; OpenCode `opencode.json` and `env.json`; Copilot `settings.json` and `mcp-config.json`; Codex `config.toml` and `AGENTS.md` (one marked block each) and its `hooks.json` group. Your own keys (also inside objects), hooks, servers and text stay, and so do the line ends of your own text.
- OpenCode permission rules: where your PC and the repo both have a rule for the same thing, the stricter one stays. `opencode-repo-rules.json` beside `opencode.json` records the repo's rules, so the next run replaces those and keeps yours.
- A config file with comments, or one that is not plain JSON or TOML, is left alone and reported.
- Secrets are never written. A missing secret is listed as a step for you; the value is never printed.
- An old Claude or OpenCode set-up's toolkit choice is taken over into `selection.json`.

Codex only: where winget gives Codex no `codex` command (no Developer Mode, so no symbolic link), the installer puts a `codex.exe` hard link beside the program. Run the install again after each `winget upgrade OpenAI.Codex` to renew it.

## 4. Remove

### Parts

`uninstall.ps1` removes by part. Pick them with `-Parts`, or run it in a console without `-Parts`: it first asks whether to keep every client program, toolkit tool and Claude Code plugin, then asks about the `setup`, `backups` and `temp` parts one by one, and (unless you kept them all) shows one list of the programs and toolkit items on this PC, each marked `[keep]`, where you name or number the ones to uninstall. A run that is not interactive needs `-Parts`.

| Part | Removes |
|---|---|
| `setup` | The files install.ps1 put down (only those its `repo-files.json` lists), the repo's part of the native config, `pc-profile.json` and the machine rules. Your own keys, hooks, servers and text stay. |
| `backups` | The `*.bak-<timestamp>` files of earlier installs |
| `temp` | The client's temp folder (logs, caches, browser profiles) |
| `desktop` | The client's desktop app |
| `cli` | The client's command-line program |
| `app` | `desktop` and `cli` together |
| `toolkit` | Tools and Claude Code plugins you pick, from a menu or with `-Tools <names>` or `-Tools all` |
| `all` | Every part above |

Other options:

| Option | What it does |
|---|---|
| `-Clients <names>` | As for install |
| `-RemoveChanged` | Also remove files and config values you changed since the install, after backing them up (normally they stay and are listed as `kept (changed on this PC): ...`; in a console a question offers to take them too) |
| `-Tools <names>\|all` | With the `toolkit` part: which tools and plugins |
| `-KeepApps` | Keep every client program, toolkit tool and Claude Code plugin: only the `setup`, `backups` and `temp` parts are removed (`-Parts all -KeepApps` means those three). Not together with `-Tools` or `-Keep` |
| `-Keep <names>` | Keep these programs and toolkit items while the rest of the chosen parts go. Programs are named `<client>-desktop` and `<client>-cli` (`claude-desktop`, `codex-cli`); toolkit items by their name as the list shows it. With the `toolkit` part and no `-Tools`, every toolkit item except these goes. A name that is not on this PC stops the run |
| `-KeepMcpServers` | When a set-up goes, the repo's MCP server entries stay in the OpenCode, Copilot and Codex configs and become yours (Codex: the `[mcp_servers.*]` tables move out of the managed block) |
| `-DryRun` | List what would go; remove nothing. With `-KeepApps`, `-Keep`, `-KeepMcpServers` or the console list it also prints a `keeps: ...` line per thing that stays |

Safety built in:
- **Your hand edits are backed up first.** Before any of these goes, it is copied into one backup folder per run, in your home folder beside the clients' config folders: `%USERPROFILE%\TailorAgents-backup\<date-time>\<client>\<same path as in the config dir>` (Codex's skills under `codex\skills\`):
  - a set-up file you edited (rules, skills, scripts, hooks, agents), when `-RemoveChanged` or the console question takes it;
  - a config file that holds values you changed (Claude `settings.json`, Codex `config.toml`, Codex `AGENTS.md` when you edited text inside its managed block, and so on), before those values are taken out;
  - Copilot's repo hook file (you may have added your own hooks to it);
  - every `*.bak-*` file the `backups` part removes.

  The run prints that folder's path at the end (`backed up N file(s) before the uninstall changed or removed them, to: <path>`; a dry run prints `would back up` and a `would be backed up: ...` line per file). A file that cannot be copied stays where it is, and the run names it. To restore a file, copy it back. Not backed up: `rules/machine.md` and `pc-profile.json`, which the installer generates from this PC's hardware, and your session history, which the uninstall never touches.
- Everything removed goes to the **Recycle Bin**, and so does the old version of each config file it rewrites. An item the bin cannot take (larger than its size limit, on a drive without a bin or with it turned off, or a path over 259 characters) is kept in a run that is not interactive, and the issue says why (with both sizes when it is too big); in a console Windows asks before deleting a too-big item for good, and a No keeps it.
- A running client is left alone. Claude Code plugins follow the same rule from a plain terminal; run from inside a Claude Code session, they go anyway and a step says to restart it.
- Programs are removed the way they were installed (winget, npm or Claude Code's own installer). Removing a program keeps its sign-in, sessions, history and own settings. A packaged desktop app may lose its own data with it (Windows decides), so you may need to sign in again after a reinstall. The Claude desktop app keeps its data.
- A tool something still needs is refused, with the reason: Git and Node while a set-up stays, ripgrep (the guard hooks use it) while a set-up stays, uv for the skills' scripts, PowerShell 7, mise while a mise tool stays, a tool's runtime (Node for npm tools, uv for pipx tools), and the PC's own mise and npm tools that need Node or uv. Only PowerShell modules that PowerShellGet installed are offered (Windows' own old Pester is not). The shell profile lines and the PATH entry the toolkit added for a removed tool go with it (the PowerShell profile's PATH repair line with the last of mise and direnv); git config stays. An essential tool comes back with the next install unless you pass `-SkipToolkit`.
- In a run that is not interactive, `-Parts all` leaves the toolkit out unless `-Tools` or `-Keep` names tools.
- A kept program still counts: a tool it needs (Node for an npm-installed CLI, Git for Claude Code) is refused like any other needed tool.
- A config file it cannot clean (comments, a broken marker) keeps the set-up files it names, and the run says which file to fix.
- At the end every client is checked: its config still reads, names no removed file, and its command still starts.

### Recipes

See first what would go:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -Parts setup,backups,temp -DryRun
```
Remove one client's set-up, keep its program:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -Parts setup,backups,temp
```
Remove one client completely, program included:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -Parts setup,backups,temp,app -RemoveChanged
```
Remove every set-up, keep every program and tool:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients all -Parts setup,backups,temp
```
Remove every set-up part, keep every program, tool and plugin, and keep the MCP servers in the configs:
```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients all -Parts all -KeepApps -KeepMcpServers
```
Remove some toolkit tools:
```powershell
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients all -Parts toolkit -Tools hyperfine,python
```
Remove the programs and toolkit tools except a few:
```powershell
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients all -Parts app,toolkit -Keep claude-desktop,git,node -DryRun
```

## 5. Start fresh with one client

Removes every client's set-up and the other clients' programs, then installs one client (here Claude Code) anew. Your hand-edited files and earlier `*.bak-*` files are backed up on the way (section 4, "Safety built in"); each uninstall run prints its backup folder at the end. Close every Claude, Codex, Copilot and OpenCode window first, then open a normal PowerShell 7 window in your clone of the repo, for example:

```powershell
cd "$HOME\TailorAgents"
```
1. Check, then remove the other three clients. The dry runs list what would go, `changed on this PC (backed up before it goes): ...` lines name your edits, and `would be backed up: ...` lines show what goes into the backup folder:
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients copilot,opencode -Parts setup,backups,temp,app -RemoveChanged -DryRun
   ```
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients copilot,opencode -Parts setup,backups,temp,app -RemoveChanged
   ```
   Codex: `cli` removes the Codex CLI; the `desktop` part of Codex is the whole ChatGPT desktop app (`OpenAI.ChatGPT`), and Windows may remove its data with it, so it is left out here (add `,desktop` to remove it too):
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -Parts setup,backups,temp,cli -RemoveChanged -DryRun
   ```
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -Parts setup,backups,temp,cli -RemoveChanged
   ```
2. Check, then remove Claude's set-up (its app and CLI stay):
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients claude -Parts setup,backups,temp -RemoveChanged -DryRun
   ```
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients claude -Parts setup,backups,temp -RemoveChanged
   ```
3. Install Claude again (the toolkit menu asks which tools):
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude
   ```
4. Do the steps the installer lists at the end, then open Claude.

Your sessions, history, sign-in and memory folders (`~/.claude/projects`) stay; only the set-up is replaced. To also reset the workflow settings, run `/workflow reset` in Claude afterwards.

## 6. Configure after installing

### How much the agent asks, tests and reviews: `/workflow`

Type `/workflow` in Claude Code (Codex: `$workflow`) for a menu, or use a command directly:

| Command | Does |
|---|---|
| `/workflow` | Show the current values and where each comes from, then a menu: change values or reset to defaults, then this project or all projects |
| `/workflow strict` | Every check at its most thorough: full plan, failing test first, the whole suite before every commit, strict review of every task, asks before commit and push |
| `/workflow effective` | Most checks without an approval per commit: full plan, failing test first, reviewer agent on every task, the whole suite before every push, commits on its own |
| `/workflow tdd` | The defaults, but a failing test first and the whole suite once at the end |
| `/workflow balanced` | The defaults |
| `/workflow autonomous` | The defaults without mid-way questions: asks only when blocked, commits on its own, asks once before a push; tests and review stay on |
| `/workflow efficient` | Least usage that still ends checked: asks only when blocked, tests written first and all run once at the end, one review at the end |
| `/workflow prototype` | Almost nothing: no tests, no review, auto commit, never push |
| `/workflow area tests=efficient review=effective` | One level (`strict`, `effective`, `balanced`, `efficient`, `prototype`) for single areas: `planning`, `tests`, `review`, `git` |
| `/workflow set test_end=on test_scope=related` | Change single keys (tests, review, commit, push and the rest each on their own) |
| `/workflow values` | Every key with its allowed values, most detailed and safest first |
| `/workflow reset` | Back to the defaults |
| add `--project` | Only for the current repo (written to `.agents/project/workflow.json`) |

The settings for all projects live in `~/.claude/workflow.json`; a project file overrides them. A change applies from the next session. The full key list is in the installed `skills/workflow/SKILL.md`.

There are three steps of detail. A strategy sets everything. `area` sets one level for an area and leaves the others alone: Planning (questions, plan, requirements, tasks, docs, report), Tests (`tests`, `test_each_task`, `test_end`, `test_scope`, `test_gate`), Review (`review`, `review_small`, `review_at`, `review_push`) and Git (`commit`, `push`); a strategy is the same level in all four (`tdd` and `autonomous` are `balanced` with a few keys changed). `set` changes a single setting, after a strategy too. The menu offers the same three: "one strategy for everything", "a level per area" or "single settings". The table of what each level writes is in the installed `skills/workflow/SKILL.md`.

Two Planning settings change how work starts: `requirements=full` records every functional and non-functional requirement, business rule and edge case (skill project-requirements) before the plan, and `deadline=ask` makes each new task start by asking for its target completion time, which the agent then tracks (`/workflow set requirements=full deadline=ask`). `deadline` is changed only with `set`; no strategy touches it.

Five settings decide the tests. `tests` says how they are written: `tdd` (a failing test first), `first` (all of the change's tests first: happy paths, errors, edge cases), `after` (the default: code, then its tests) or `off` (none). `test_each_task` (on by default) runs the tests related to each task after it. `test_end` (off by default) adds one run after the last task, and `test_scope` says what that run covers: `all` (the whole suite) or `related` (the tests related to the whole change: the changed code, what depends on it and the tests that read the changed files). `test_gate` (`commit`, `push` or `off`) makes the whole suite pass before every commit or every push.

`efficient` writes the tests first, runs none while working and the whole suite once at the end: `/workflow set tests=first test_each_task=off test_end=on`. A `workflow.json` from before these settings (its old test settings) is converted the next time `/workflow` shows or changes the settings.

### Claude Code settings (`~/.claude/settings.json`)

The install merges the repo's keys (permissions, hooks, environment, model, effort, output style, plugins) into this file. Your own keys stay through every reinstall. You can:
- Change a value by hand or in Claude's own settings. A reinstall puts the repo's value back for the repo's keys, after backing up the file.
- Keep a change for good on every PC: run `sync.ps1` (below), commit, and install.

### Your own rules

- `~/.claude/CLAUDE.md` comes from `core/rules/global.md`; skills from `core/skills/`; subagents from `core/agents/`; hooks from `core/hooks/cc/`; Claude-only files from `clients/claude/files/`.
- To change them for good, edit those source files in the repo, then install again. A hand edit in `~/.claude` is backed up and replaced by the next install.
- A personal note that must survive reinstalls belongs in a file the repo does not install, for example a project's `CLAUDE.local.md`.
- See the change first: `pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude -DryRun` lists the live files that differ from the repo.

### Pulling config back into the repo: `sync.ps1`

```powershell
pwsh -NoProfile -File .\sync.ps1 -Client claude -DryRun
```
```powershell
pwsh -NoProfile -File .\sync.ps1 -Client claude
```
Copies the live native config (Claude `settings.json`, `plugins.json`; OpenCode `opencode.json`, `env.json`; Copilot `settings.json`, `mcp-config.json`; Codex the managed `config.toml` block) back into `clients/<client>/files/`, so `git diff` shows what changed. Secrets (token-like values anywhere in the file, and the value after a secret-named argument such as `--api-key`) and per-PC keys are left out; install keeps the PC's own values for them and lists the ones a PC lacks. Skills, hooks, scripts and rules are never synced back: edit them in the repo. If the repo file changed since this PC last installed or synced it (you pulled but did not install yet), the sync stops: run `install.ps1` first, or pass `-Force` to overwrite. What this PC last installed or synced is recorded in `%LOCALAPPDATA%\TailorAgents\sync-state.json`.

## 7. Steps only you can do

- **Sign in**: Claude Code (`claude`, then `/login`), Copilot CLI (`copilot`, then `/login`; needs a Copilot plan), Codex CLI (ChatGPT sign-in), and an OpenCode model provider (then choose the model).
- **Codex**: start `codex`, run `/hooks` once and approve the installed hooks; until then no guard runs. Codex's Windows sandbox may ask for a one-time set-up (a Windows prompt) the first time it writes a file.
- **GitHub**: `gh auth login`, then `gh auth setup-git`, so `git push` uses that login.
- **Restart** each client after its install.
- **Secrets**: set any secret value the installer lists.
- Optional: an antivirus exclusion for each client's temp folder (it holds the browser profiles) and the toolchain folders the installer names.

## 8. Troubleshooting

| Message or symptom | What to do |
|---|---|
| "Run install.ps1 from a normal terminal, not from inside a packaged desktop app ..." or "Run uninstall.ps1 from a normal terminal, not from inside the Claude desktop app ..." | Open Windows Terminal or PowerShell 7 outside the agent's app and run it there |
| "it is running (...), so nothing of it was removed" | Close every window and terminal of that client (Task Manager shows leftovers), then run again |
| "its plugins stayed" | Same: Claude Code was running; close it and run again |
| A config file "was left alone" (comments, not plain JSON/TOML) | Remove the comments or fix the file, then run again |
| `kept (changed on this PC): ...` | That is your edit and it stayed; add `-RemoveChanged` to back it up and remove it too |
| "... could not be backed up to ..., so it stayed" | The backup folder could not be written (disk full, a file in its place, a path too long); fix that, then run again |
| An item is too big for the Recycle Bin | Raise that drive's Recycle Bin limit, or delete the item by hand |
| A tool "stayed" with a reason | Something still needs it (the reason names what); remove that first or keep it |
| `heavy.mjs` exits 75 | No free heavy-job slot in time: wait for the other build or test run to finish |
| The agent says a guard refused a command | The guard hooks block risky commands; the message names the allowed alternative |
| `sync.ps1` stops: repo file changed | Run `install.ps1` first, or `sync.ps1 -Force` to overwrite the repo file |
| Codex: no guard runs | Run `/hooks` in `codex` once and approve |

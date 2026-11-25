# OptimizeAgentsForPc

One source for the global agent set-up of four coding agents on a Windows PC: rules, skills, subagents, guard hooks, helper scripts and the toolkit of command-line tools they use. You install one client or any selection; each gets its own copy, built from the same source.

The source lives in `core/` (shared by every client) and `clients/<client>/` (what differs). `install.ps1` builds each client's tree with `tools/render.mjs` and copies it into that client's own folders. Rendered trees are never committed.

## Clients and where they install

| Client | Config dir | Temp folder | Skills folder |
|---|---|---|---|
| Claude Code (`claude`) | `~/.claude` (or `CLAUDE_CONFIG_DIR`) | `%TEMP%\claude` | `~/.claude/skills` |
| OpenCode 2 (`opencode`) | `~/.config/opencode` (or `XDG_CONFIG_HOME\opencode`) | `%TEMP%\opencode` | `~/.config/opencode/skills` |
| GitHub Copilot CLI (`copilot`) | `~/.copilot` (or `COPILOT_HOME`) | `%TEMP%\copilot` | `~/.copilot/skills` |
| OpenAI Codex CLI (`codex`) | `~/.codex` (or `CODEX_HOME`) | `%TEMP%\codex` | `~/.agents/skills` (Codex's documented user skills folder; it also reads `CODEX_HOME/skills`, which this setup leaves empty) |

When the variable sets the config dir, the installed rules, skills and agents name that folder instead of the default, and so does OpenCode's `external_directory` allow rule for its own config dir (`install.ps1` renders with `tools/render.mjs --config-dir <dir>`).

The toolkit choice is stored once for the PC in `%LOCALAPPDATA%\OptimizeAgentsForPc\selection.json`; only the installer reads it. Next to it, `clients.json` records each installed client's config dir, install roots, temp folder and owned paths; only the installer writes it, and every client's guards read it, so they refuse another client's folders wherever its variable put them (a missing or broken file leaves the built-in defaults).

## Supported PCs

- Windows 11 x64 (the owner's desktop and laptop). Windows 10 22H2 with winget should work but is not tested.
- 4 or more CPU threads and 8 GB RAM or more. On a PC with little free RAM, `tools/run-tests.mjs` runs fewer test files at once (down to one), so the suite takes longer but does not page.
- PowerShell 7.4 or later, from winget or the Microsoft Store (the Store one works too), Git for Windows and Node 24 or later (the toolkit installs Node).
- Any drive: with or without 8.3 short names.

Optional features (the set-up and the hooks work without them; their tests skip with a reason):
- Playwright with a matching Chromium headless shell, for `scripts/browser-gate.mjs`.
- Python (or uv with a Python), Git Bash and PSScriptAnalyzer, for the scripts and checks that use them.
- Developer Mode (symbolic links): without it winget makes no `codex` link, and install.ps1 puts a `codex.exe` hard link beside the program instead.

`rg` (ripgrep) is part of the toolkit essentials: the read guard needs it to check a Grep for secret files and refuses the Grep without it.

## Install on a fresh PC

1. Install the prerequisites and sign in to GitHub (the repo is private):
   ```powershell
   winget install -e --id Git.Git
   winget install -e --id Microsoft.PowerShell
   winget install -e --id GitHub.cli
   ```
   Then open a new PowerShell 7 window (the one that ran `winget` does not see `gh` and `git` yet). Use a normal Windows Terminal or PowerShell window for every step here, not a shell inside an agent's desktop app: the Claude desktop app is a packaged app, so whatever its shell installs under `%LOCALAPPDATA%` (mise tools, the Codex CLI) lands in the app's private copy and the rest of the PC never sees it.
   ```powershell
   gh auth login
   gh auth setup-git
   gh repo clone s070s/OptimizeAgentsForPc
   cd OptimizeAgentsForPc
   ```
2. In the clone, from PowerShell 7.4 or later:
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude,codex
   ```
   - `-Clients` takes `claude`, `opencode`, `copilot`, `codex` or `all`. Left out in an interactive console, a menu asks.
   - `-DryRun` lists what would be created, replaced or merged, and which live files differ. It writes nothing.
   - `-Set All|Essentials|Pick` and `-Optional <names>` choose the toolkit without the menu. Without them a menu asks in an interactive console (Enter keeps the PC's last choice when there is one, else it means the essentials only); otherwise the PC's last choice is used, else the essentials only.
   - `-SkipToolkit` installs only the client set-ups, no tools.
   - Client options: `-SkipPlugins` (Claude Code plugins), `-SkipApp` (no desktop app and no CLI is checked or installed), `-SkipCli` (the desktop apps only), `-Model` (OpenCode's model) `-AgentModel` (OpenCode: the model of single agents, `searcher=provider/model`, only agents OpenCode, the repo or the PC defines) and `-CodexAgentModel` (Codex: `searcher=model-id`, only `searcher`, `implementer` and `reviewer`, written as `model = "<id>"` into `agents/<role>.toml`, where a model line already there is kept when the option is left out).

The toolkit step runs first (it brings Node, which the render needs). Then, per client: its desktop app and its CLI, each installed with winget unless it is already there (Claude: `Anthropic.Claude` and `Anthropic.ClaudeCode`; Codex: the ChatGPT app `OpenAI.ChatGPT`, which holds the Codex app, and `OpenAI.Codex`; Copilot: `GitHub.CopilotApp` and `GitHub.Copilot`; OpenCode: `Anomaly.OpenCode.Desktop` and `Anomaly.OpenCode`). Where winget gives Codex no `codex` command, the script links `codex.exe` to it, so run it again after each `winget upgrade OpenAI.Codex`. Then the tree, the merged native config and the per-PC files (`pc-profile.json`, `rules/machine.md`). At the end the script lists the steps only you can do.

## Install over an existing set-up

Running `install.ps1` again, or over a set-up made by hand, is safe:
- Identical files are skipped. A file that would change is first backed up next to itself as `<file>.bak-<timestamp>`; only the newest backup of a file is kept.
- Files that exist only on the PC are never deleted. A file an earlier run installed and the repo has since removed is moved to such a backup, unless it changed on the PC.
- Native config is merged, not replaced: Claude `settings.json`; OpenCode `opencode.json` and `env.json`; Copilot `settings.json` and `mcp-config.json`; Codex `config.toml` and `AGENTS.md` (one marked block each) and its `hooks.json` group. The PC's own keys (also inside objects), hooks, servers and text stay, and so do the line ends of its own text.
- OpenCode permission rules: where the PC and the repo both have a rule for the same thing, the stricter one stays. `opencode-repo-rules.json` beside `opencode.json` records the repo's rules, so the next run replaces those and keeps the PC's own.
- A config file with comments or that is not plain JSON or TOML is left alone and reported.
- Secrets are never written. When a needed secret value is not set, the installer lists it as a step only you can do; it never prints or writes the value.
- An old Claude or OpenCode set-up's toolkit choice is taken over into `selection.json`.

## One client or a selection

Each client is installed on its own and touches only its own folders, so `-Clients opencode` leaves Claude Code alone. Add a client later with another run.

## Removing a set-up: `uninstall.ps1`

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -DryRun
```
- `-Clients` works as for install.ps1. In an interactive console a question per part asks what goes; `-Parts` answers them (a run that is not interactive needs it): `setup`, `backups`, `temp`, `desktop`, `cli`, `app` (desktop and cli), `toolkit`, `all`.
  - `setup`: the files install.ps1 put down (only those its `repo-files.json` lists), the repo's part of the native config, `pc-profile.json` and the machine rules. The PC's own keys, hooks, servers and text stay.
  - `backups`: the `*.bak-<timestamp>` files of earlier installs. `temp`: the client's temp folder (logs, caches, browser profiles).
  - `desktop`, `cli`: the client's programs (winget, npm or Claude Code's own installer). Sign-in, sessions, history and the client's own settings stay in the client's folders. The one exception is a packaged desktop app: Windows may remove that app's own data with it, so the plan warns you may sign in again after a reinstall. The Claude desktop app keeps its data.
  - `toolkit`: tools and Claude Code plugins you pick, from a list or with `-Tools <names>|all`. A tool something still needs is refused, and the run names who needs it: Git and Node while a set-up stays, uv for the skills' scripts, mise while a mise tool stays, a tool's runtime (Node for npm tools, uv for pipx tools), PowerShell 7 itself, ripgrep (rg), which the guard hooks send grep, find and wc to, while a set-up stays, and the PC's own mise and npm tools that need Node or uv. Only PowerShell modules PowerShellGet installed are offered (Windows' own old Pester is not). The shell profile lines and the PATH entry setup.ps1 added for a removed tool go with it; git config stays. An essential tool comes back with the next `install.ps1` run unless you pass `-SkipToolkit`. In a run that is not interactive, `-Parts all` leaves the toolkit out unless `-Tools` names tools.
- A file or config value you changed since the install stays and is listed. A question, or `-RemoveChanged`, takes it too.
- Everything removed goes to the Recycle Bin, and so does the old version of each config file it rewrites. An item larger than the Recycle Bin's size limit, or on a drive without a bin (a network or removable drive, or a bin turned off for it), is not removed in a run that is not interactive: the issue names both sizes (raise the limit of that drive, or delete the item by hand); in a console Windows asks before deleting it for good, and a No keeps it.
- A config file it cannot clean (comments, a broken marker) keeps the set-up files it names, and the run says which file to fix.
- A client that is running is left alone: close it and run again. Claude Code plugins follow the same rule from a plain terminal; run from inside a Claude Code session (an agent), they go anyway and a step says to restart it.
- At the end every client is checked: its config still reads, names no removed file, and its command still starts.
- `-DryRun` lists what would go and writes nothing.

## Pulling config back: `sync.ps1`

`pwsh -NoProfile -File .\sync.ps1 -Client <client> [-DryRun]` copies one client's live native config (Claude `settings.json`, `plugins.json`; OpenCode `opencode.json`, `env.json`; Copilot `settings.json`, `mcp-config.json`; Codex the managed `config.toml` block) back into `clients/<client>/files/`, so `git diff` shows what changed. Secrets (token-like values anywhere in the file, not only in `env`, and the value after a secret-named argument such as `--api-key`) and per-PC keys are left out; install keeps the PC's own values for them and lists the ones a PC lacks. A repo file that changed since this PC last installed or synced it (a pull not installed yet) stops the sync until you run `install.ps1` or pass `-Force`; what this PC last installed or synced is recorded in `%LOCALAPPDATA%\OptimizeAgentsForPc\sync-state.json`. Skills, hooks, scripts and rules are edited in the repo and installed, never synced back.

## What you get

- `/workflow` (Codex: `$workflow`): shows or sets how much the agent asks, plans, tests, reviews, commits and pushes, including how big a change needs a `reviewer` pass instead of a self-review (`review=sized`, `review_small`), a review of the unpushed commits before a push (`review_push`), and when the full test suite and the review run (for example `/workflow set tests=scoped full_suite=push`: scoped tests while working, the full suite before every push). A change that touches only documentation (`.md`, `.mdx`, `.rst` outside the `.agents/project`, rules, skills, agents, commands, instructions and prompts folders) stays a self-review whatever its size. Presets `strict`, `balanced`, `fast`, `prototype`; `--project` for one repo.
- Project set-up skills, writing into the project's `.agents/project/` folder, which `project-init` makes `tracked` (committed), `ignored` (via `.gitignore`) or `local` (via `.git/info/exclude`):
  - `project-init`: `AGENTS.md`, a one-line `CLAUDE.md`, `STACK.md` and the folder.
  - `project-conventions`: the repo's conventions and architecture from its code.
  - `project-requirements`: numbered requirements with a verification method each.
  - `project-tasks`: one task file per task, `TASKS.md` and the resume point.
  - `project-spec`: a development specification (flows, data, interfaces, errors, edge cases, acceptance) on top of the requirements.
  - `project-task-list`: the complete task list from the spec; `tasks.mjs coverage` proves every requirement has a task.
- Work skills:
  - `refactor-modular`: refactor for DRY, single responsibility and reusable modules, behaviour unchanged, tests first.
  - `task-decompose`: split a task into small self-contained subtasks with exact briefs, repeated until a cheaper model can do each one.
- Reverse-engineering skills (scope and guardrails first; no DRM removal, online-game cheats or anti-cheat bypass, or antivirus evasion):
  - `re-start`: scope, permission, guardrails and routing.
  - `re-triage`: identify a file or app (format, packer, framework, engine).
  - `re-native`: native PE/ELF/Mach-O code with headless Ghidra.
  - `re-managed`: .NET, Java/Android, iOS, JS/Electron/WASM, web APIs, protocols.
  - `re-game`: game engines, assets, formats, console images.
  - `re-firmware`: firmware images: identify, extract, file system, raw images, QEMU user mode.
  - `re-dynamic`: runtime observation, sandboxed only.
  - `re-spec`: findings into requirements and tasks.
  - `re-verify`: parity checks of a rebuilt program against the original (`parity.py`, `PARITY.md`).

## Isolation

- Every installed tree names only its own config dir and its own temp folder. Logs, locks, caches, browser profiles and the PC profile all stay there.
- The guards refuse commands, edits and reads that touch another client's folders, with a hint to use the client's own copy.
- Copilot is told to skip `~/.agents/skills` (Codex's folder). OpenCode has no switch and also reads `~/.claude/skills` and `~/.agents/skills`; its own copy of every skill wins there, and a skill deny rule hides the other clients' `SKILLS-INDEX.md` (OpenCode keeps its own beside `AGENTS.md`).
- Shared on purpose: the toolkit choice file, a PC-wide count of running heavy jobs (read from the process list), the merge lock inside the target repo, and stopping Git's orphaned Unix tools. A client stops only its own browsers.

## Steps only the owner can do

- Sign in: Claude Code (`claude`, then `/login`), Copilot CLI (`copilot`, then `/login`; needs a Copilot plan), Codex CLI (ChatGPT sign-in), and an OpenCode model provider (then choose the model).
- Codex: start `codex`, run `/hooks` once and approve the installed hooks. Until then no guard runs. Codex's own Windows sandbox may also ask for a one-time set-up (a Windows prompt) the first time it writes a file.
- GitHub: `gh auth login`, then `gh auth setup-git`, so `git push` uses that login.
- Restart each client after its install, so it loads the new set-up.
- Set any secret value the installer lists.
- Optional: an antivirus exclusion for each client's temp folder (it holds the browser profiles) and the toolchain folders, which the installer names.

## Verified

Automated checks run on every test run, against scratch homes and scratch renders. Live checks were made with the real clients on the owner's PC (Windows 11) after `install.ps1 -Clients all` on 2026-11-16 (Claude Code) and 2026-11-17 (the other three, each in a scratch git repo: a read of another client's folder, a session start, and a file left uncommitted).

### Claude Code

| Check | Status |
|---|---|
| Render, isolation (static and dynamic), guards (all pre-bash cases), hooks, scripts, skills | tested automatically |
| Install, re-install over an existing set-up, sync | tested automatically; live install over the existing set-up (37 new, 39 replaced with backups) |
| Live: guard refusal reaches the model, session-start note arrives, stop check continues the turn | verified 2026-11-16, Claude Code 2.1.302 |

### OpenCode 2

| Check | Status |
|---|---|
| Render, isolation, guards (all pre-bash cases), plugin (guard-core), hooks, scripts, skills | tested automatically |
| Install (including the OpenCode 1 conversion), re-install, sync | tested automatically; live re-install over the existing set-up |
| Live: guard refusal reaches the model, session-start note arrives, stop check continues the turn | verified 2026-11-17, OpenCode Desktop 2.3.0 (`opencode-cli run`, free model; the stop check's follow-up turn runs in OpenCode's background service and shows in the saved session) |

### GitHub Copilot CLI

| Check | Status |
|---|---|
| Render, isolation, hook adapter, PowerShell guard cases, every ask refused with a hint, hooks, scripts, skills | tested automatically |
| Install, re-install, sync | tested automatically; live re-install over the existing set-up |
| Live: guard refusal reaches the model, session-start note arrives, stop check continues the turn | verified 2026-11-17, Copilot CLI 1.0.112 (`copilot -p`) |

### OpenAI Codex CLI

| Check | Status |
|---|---|
| Render, isolation, hook adapter, prompt rules for every ask, TOML merge, instruction size budget, hooks, scripts, skills | tested automatically |
| Install, re-install, sync | tested automatically; live re-install over the existing set-up |
| Live: guard refusal reaches the model, session-start note arrives, stop check continues the turn | verified 2026-11-17, Codex CLI 0.168.0 from winget (`codex exec`, after `/hooks` approval) |
| Codex version installed on the development PC; Codex's own matcher against the generated prompt rules | `codex-cli 0.170.0` (`codex --version`, 2026-11-25); `codex execpolicy check` in a scratch `CODEX_HOME`: all 49 rules match their own words and the words plus one argument with `prompt`, and the upper-case spelling of each matches nothing |

## Running the tests

Needs Node 24 or later, PowerShell 7.4 or later and Git for Windows; a few tests skip with a reason when Python, Playwright (or a Chromium that matches it) or PSScriptAnalyzer is missing. From the repo root:

```powershell
node tools/run-tests.mjs
```

The script runs `node --test` with as many test files at once as the free RAM holds (at most one per core less one; `AGENTS_TEST_CONCURRENCY=<n>` sets the number) and prints that number. `node --test` alone starts one file per core whatever the RAM, and on a small PC (8 GB) the installs and hooks of that many files page until the hooks' time budgets run out. Scoped runs name the files: `node tools/run-tests.mjs tests/hooks/pre-read.test.mjs`.

On a PC with this set-up installed, run it through the client's `heavy.mjs`, so it waits for a free heavy slot: `node <config dir>/scripts/heavy.mjs --cache -- node tools/run-tests.mjs`. Tests never touch the real config dirs: they use scratch renders and scratch homes under `%TEMP%\claude` (or `AGENTS_TEST_SCRATCH_DIR`).

After a change to `core/hooks/cc/pre-bash.js`, also run `node tools/replay-pre-bash.mjs [--base <ref>] --strict`, and once more with `--mode plan` and with `--mode bypassPermissions`: it replays this PC's Claude Code shell commands, each in its recorded folder, through the committed and the working-tree hook and lists every changed verdict, including "changed rules" (blocked by both for another reason). Exit 1 = new blocks, timeouts or errors; exit 2 = bad arguments or a failing base; exit 3 = new allows (with `--strict`).

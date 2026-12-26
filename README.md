# TailorAgents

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

Every client gets the same skills, agents, rules, guard hooks and helper scripts in its own form; [docs/PARITY.md](docs/PARITY.md) lists each item per client as present, its equivalent, or a gap with the reason (`node tools/parity-inventory.mjs` checks it against the renders).

The toolkit choice is stored once for the PC in `%LOCALAPPDATA%\TailorAgents\selection.json`; only the installer reads it. Next to it, `clients.json` records each installed client's config dir, install roots, temp folder and owned paths; only the installer writes it, and every client's guards read it, so they refuse another client's folders wherever its variable put them (a missing or broken file leaves the built-in defaults).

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

## Quick start

Full step-by-step guide: [docs/MANUAL.md](docs/MANUAL.md) (install, every option, update, remove, start fresh, configure, troubleshooting).

1. In a normal Windows Terminal or PowerShell 7 window (not a shell inside an agent's desktop app), install the prerequisites and get the repo:
   ```powershell
   winget install -e --id Git.Git
   winget install -e --id Microsoft.PowerShell
   winget install -e --id GitHub.cli
   ```
   Open a new PowerShell 7 window, then:
   ```powershell
   gh auth login
   gh auth setup-git
   gh repo clone s070s/TailorAgents
   cd TailorAgents
   ```
2. Install one client, several (`claude,codex`) or `all`; add `-DryRun` to see what would change:
   ```powershell
   pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude
   ```
3. Do the steps the installer lists at the end (sign in, restart the client).

| Task | Where |
|---|---|
| Every install option, toolkit menu (groups, and single members inside a group), runtime versions (LTS or latest) | [Install](docs/MANUAL.md#2-install) |
| Update after `git pull`, what is backed up and merged | [Update or reinstall](docs/MANUAL.md#3-update-or-reinstall) |
| Remove a set-up, a program or tools (`uninstall.ps1`; `-KeepApps`, `-Keep` and `-KeepMcpServers` keep programs, tools and MCP servers) | [Remove](docs/MANUAL.md#4-remove) |
| Remove everything and install one client anew | [Start fresh](docs/MANUAL.md#5-start-fresh-with-one-client) |
| `/workflow`, `settings.json`, your own rules, `sync.ps1` | [Configure](docs/MANUAL.md#6-configure-after-installing) |
| Sign-ins and other steps only you can do | [Steps only you can do](docs/MANUAL.md#7-steps-only-you-can-do) |
| Error messages | [Troubleshooting](docs/MANUAL.md#8-troubleshooting) |

## What you get

- `/workflow` (Codex: `$workflow`): shows or sets how much the agent asks, plans, tests, reviews, commits and pushes, including how big a change needs a `reviewer` pass instead of a self-review (`review=sized`, `review_small`), a review of the unpushed commits before a push (`review_push`), requirements first and a deadline per task (`requirements=full`, `deadline=ask`), how tests are written and which runs happen (`tests`, `test_each_task`, `test_end`, `test_scope`, `test_gate`; for example `/workflow set test_gate=push`: the whole suite passes before every push) and when the review runs. A change that touches only documentation (`.md`, `.mdx`, `.rst` outside the `.agents/project`, rules, skills, agents, commands, instructions and prompts folders) stays a self-review whatever its size. Strategies, most thorough first: `strict`, `effective`, `tdd`, `balanced`, `autonomous` (no mid-way questions), `efficient` (`tests=first`: tests written first, the whole suite run once at the end; one review at the end) and `prototype`; `area` sets one level (`strict`, `effective`, `balanced`, `efficient`, `prototype`) for planning, tests, review or git alone; `--project` for one repo.
- Project set-up skills, writing into the project's `.agents/project/` folder, which `project-init` makes `tracked` (committed), `ignored` (via `.gitignore`) or `local` (via `.git/info/exclude`):
  - `project-init`: `AGENTS.md`, a one-line `CLAUDE.md`, `STACK.md` and the folder.
  - `project-conventions`: the repo's conventions and architecture from its code.
  - `project-requirements`: numbered requirements with a verification method each.
  - `project-tasks`: one task file per task, `TASKS.md` and the resume point.
  - `project-spec`: a development specification (flows, data, interfaces, errors, edge cases, acceptance) on top of the requirements.
  - `project-task-list`: the complete task list from the spec; `tasks.mjs coverage` proves every requirement has a task.
- Work skills:
  - `orient`: orient in a project before planning (workflow step 1): `wip.md`, the git state and task list from the session start, only the files the task needs, a 5-line summary (OpenCode: also the `/orient` command).
  - `tdd`: test-first work (`tests=tdd` loads it, or ask for it): a failing test run before the code, small red-green-refactor steps, tests never bent to the code, both runs recorded as proof.
  - `maintainable-code`: refactor or clean up existing code (project conventions kept, behaviour unchanged, tests first) and design new code that stays easy to maintain.
  - `task-decompose`: split a task into small self-contained subtasks with exact briefs, repeated until a cheaper model can do each one.
  - `audit`: audit the whole project, named files or the current changes, for the areas you pick from a 14-domain catalog (or `auto`) and the severities you pick (critical, high, medium, low, info); one verified pass for small scopes, auditors with adversarial verifiers for large ones; read-only until you approve fixes.
  - `project-docs`: plan and set up a project's documentation system from a product description: the documents its kind of project needs, an index, templates with placeholders, links between them, and who keeps each current.
  - `persona-users`: write n profiles of an app's real end user groups (goals, device, limits, test missions), each trait with its source or marked assumed, ready for another skill to test or review the app with.
  - `persona-roles`: write n profiles of the professional roles an app needs (what each owns, its standards, questions and deliverables), ready for another skill to work, review or suggest with; a role never approves anything.
  - `source-verified-research`: answer research and fact-check questions from official and primary sources, one source per claim, with as-of dates, a confidence label and an honest "nothing found".
  - `prompt-builder`: write, improve or shorten a prompt or agent brief for Claude, any other LLM or any coding agent, with dated notes per target.
  - `windows-pc-diagnose`: find why Windows crashes, freezes or starts slowly: a read-only evidence report first (`collect.ps1`), then each fix only after you agree, with its rollback ready; elevated and GUI steps are yours.
  - `git-history-ops`: split staged changes into commits, collapse branches and worktrees into one, trial-merge without touching the work tree, or merge another repository, with a backup branch first and nothing pushed or rewritten without asking.
  - `skill-authoring`: write or rework a skill: folder layout, a description that names when to use it, a body of at most 500 lines, scripts for mechanical work, evals, and this repo's render and budget steps.
  - `clarify-form`: more than ~3 clarifying questions go out as one form with the recommended answers pre-selected and a note box each; you paste the answers back (Claude: an artifact; the other clients: a page in your browser).
  - `tailor-cv`: tailor a master CV (.docx or .pdf) to a pasted job posting: requirement-to-evidence map, questions before writing, the CV as .docx + .pdf in the master's look, private job notes with cover letter and interview prep (Word or LibreOffice does the conversions).
  - `stop-stale-processes`: on request, stop what any session left running (closed sessions' leftovers, idle old background jobs of open ones) by exact PID, ask about the unsure ones, report each stopped process; the user's own apps are never listed.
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

## Verified

Automated checks run on every test run, against scratch homes and scratch renders. Live checks were made with the real clients on the owner's PC (Windows 11) after `install.ps1 -Clients all` on 2026-11-16 (Claude Code) and 2026-11-17 (the other three, each in a scratch git repo: a read of another client's folder, a session start, and a file left uncommitted).

2026-12-26: commits after 7616908 are checked on Linux only. Install from 7616908 until the Windows check is recorded here.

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

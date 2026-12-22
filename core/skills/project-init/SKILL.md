---
name: project-init
description: "Set up a repo for agents: AGENTS.md, CLAUDE.md, STACK.md, .agents/. Use in a new repo."
---

# Project init

Sets up a repo so every agent client reads the same rules and records. The script does the file work; you decide what goes into the documents.

1. **Git mode.** Not named in the request → with `clarify=off` use `tracked` and state it in the report; with `clarify=blockers` ask only when blocked; otherwise ask once: `tracked` (the folder is committed), `ignored` (a `.gitignore` line, committed), `local` (a `.git/info/exclude` line; nothing leaves this PC).
2. **Folder.** `node {{agents:config-dir}}/scripts/tasks.mjs init --git <mode> [--title "<title>"] [--prefix <P>]`. It creates `.agents/project/` (`config.json`, `tasks/`, `memory/MEMORY.md`, `TASKS.md`) and never overwrites a file, so rerunning it is safe. Project facts agents learn go into `memory/<topic>.md`, one index line each in `MEMORY.md`.
3. **Stack → `.agents/project/STACK.md`.** Read the manifests and lockfiles: `package.json` with its lockfile, `pyproject.toml`/`uv.lock`, `*.csproj`/`global.json`/`Directory.Packages.props`, `Cargo.toml`/`Cargo.lock`, `go.mod`, `mise.toml`/`.tool-versions`, `Dockerfile`, engine project files. One table row per language, runtime, framework and major tool: name, version, the file the version comes from. Versions only from those files; none pinned → `not pinned`. Never guess a version. Copy the same into `config.json`: `stack` (`[{name, version}]`, version `null` when not pinned) and `runtime_versions`.
4. **Commands.** Find the build, test, lint, format and run commands the repo defines (package scripts, justfile, mise tasks, Makefile, README, CI files). Record only commands that exist; run each cheap one once to confirm it works. Put the test commands into `config.json` `validation_commands`.
5. **`AGENTS.md`** at the repo root, the canonical rules for every agent client, short: one-line purpose; the commands from step 4, each with what it does and how to scope a test run; `.agents/project/` and what each file holds; a pointer to `.agents/project/CONVENTIONS.md` (skill project-conventions writes it); project rules the owner states.
6. **`CLAUDE.md`** at the repo root holds exactly one line: `@AGENTS.md`.
7. **Existing `AGENTS.md` or `CLAUDE.md`: never overwrite.** Show the owner a merge proposal (what you would add, what conflicts) and write only after a yes. A `CLAUDE.md` with rules of its own: propose moving them into `AGENTS.md` and leaving `@AGENTS.md`.
8. A product's wider documentation set (guides, runbooks, templates) is skill project-docs, not these files.
9. **Finish.** `tasks.mjs check` prints ok. Report the git mode, the files created, and the open points (versions not pinned, commands not found).

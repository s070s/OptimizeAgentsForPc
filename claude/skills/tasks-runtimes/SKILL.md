---
name: tasks-runtimes
description: "Project tasks (just, mise tasks), pinned runtimes and env (mise, direnv). Use before running or defining project commands."
---

  - Tasks/runtimes/env: existing tasks first (`just -l`, `mise tasks`); wrap any ≥2-step command you will rerun as a `just` recipe (`-n` dry run, `just --fmt --unstable`); mise: `mise.toml` `[tools]`/`[env]`/`[tasks]` per project; `mise install` realizes pins (fine), `mise use` changes them (ask); `mise x -- <cmd>` when shims are not active; `mise.local.toml` and `.envrc` = secret files (gitignored): never read or print them; `mise trust`/`direnv allow` only after the user says they reviewed the file. direnv only where a project already has `.envrc`: `DIRENV_LOG_FORMAT= direnv exec . <cmd>` (bash).

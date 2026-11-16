---
name: find-and-search
description: "Orient in a repo, find files (fd, eza), search and navigate code (rg, ast-grep); human-only fzf, bat, delta. Use at the start of a code task and before any file or content search in a shell."
---

The session-start guard already printed git status, git log and the task list: skip that shell call. Every search stays inside the project folder (the pre-bash guard blocks drive roots and home).
1. Orient (before asking or planning): read the project AGENTS.md and the project's OpenCode memory, only the files the task needs (a `wip.md` there = unfinished work → resume from it, no re-exploration) (changes in `git status -sb` that were not made this session: leave them alone, never stash/discard/reset them); the docs the task concerns; unknown repo: `tokei -s lines` + `eza -T -L 2 --git-ignore -D` before reading any file.
  - Find files: `fd` (never `Get-ChildItem -Recurse`, `find`, `dir /s`): `fd -t f -e ts '<regex>' src`, `-E '<glob>'` exclude, `--max-results N`, `--changed-within 1d`; skips hidden/ignored → retry `-u` before concluding absent; bulk: `fd … -x <cmd> {}` / `-X <cmd>`. List/tree: `eza -la --git`, `eza -T -L <depth> --git-ignore [-D]` (never `tree`, `ls -R`).
  - Search content: grep/glob tools first (ripgrep); in a shell `rg` (never Select-String, findstr, grep -r): `-F` literals, `-t <type>`, `-g '<glob>'`, `-l`/`-c`, `-m N` per file, `-M 200` (cuts minified lines), `-C 2` only when needed, `--json | jq` for machine use; skips gitignored/hidden → retry `-uu`.
  - Navigate code: grep/glob tools (ripgrep) and `rg -F` for references and impact, `ast-grep` for structure (symbol patterns, not whole files); Read tool only for line ranges (`offset`/`limit`) of what you edit; a file over ~500 lines, a log or a data file → `rg`/`jq`/`head`, never whole. Durable facts (build/test commands, measured times, conventions, gotchas) → the project's OpenCode memory; read it before re-deriving.
  - Human-only, never invoke: `fzf` (except `… | fzf -f '<query>'` as non-interactive filter), `bat` (except `bat -A -pp <file>` to show line endings/invisible chars), `delta` (git skips the pager for non-TTY output anyway).

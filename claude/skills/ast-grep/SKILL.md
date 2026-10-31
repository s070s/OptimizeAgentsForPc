---
name: ast-grep
description: "Structural code search and codemods with ast-grep. Use for mechanical multi-file code changes or syntax-aware pattern search."
---

  - Code structure: `ast-grep run -p '<pattern>' -l <lang> [paths]` (`$X` one node, `$$$` many; single-quote patterns); files only: `--json=compact | jq -r '.[].file' | sort -u`; refactor across files: `-r '<rewrite>'` dry run → add `-U` → `git diff --stat`; repeatable/multi rules: `sgconfig.yml` + `ast-grep scan`. Prefer over per-file Edits for mechanical code changes.

---
name: git-gh
description: "Low-output git and gh commands in shells: status, diff, log, CI logs, PR checks. Use for any git or GitHub shell call."
---

- Git/GitHub in shells: small outputs (`git status -sb`, `diff --stat`, `diff --name-only`, `log --oneline -n 20`, always `-n` on `log -p`); anything that waits → `git --no-pager …`; `gh`: always `--json <fields> --jq '<filter>'`, `-L <n>`; CI: `gh run list -L 5`, `gh run view <id> --log-failed`, `gh pr checks`; `gh auth status` once per session before first use.
- Merge conflict only in append-only files (test lists, appendices, logs): `git config merge.conflictStyle diff3`, redo the merge, then `node {{agents:config-dir}}/scripts/merge-keep-both.mjs <file>...` keeps both sides (keeps CRLF and BOM, refuses any non-append block and changes nothing); `git add` the files.
- Splitting staged work into commits, collapsing branches, trial merges, merging another repo: skill git-history-ops.

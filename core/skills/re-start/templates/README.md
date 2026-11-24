# Templates of the reverse-engineering workspace

`re_workspace.py init <target-path>` (in `../scripts/`) copies `STATE.md`, `FINDINGS.md`, `CONTRACT.md` and `PARITY.md` into `.agents/project/re/` of the repo (an existing file is never overwritten; `<target-name>` and `<sha256>` in a new `STATE.md` are filled in).

## targets.json
`.agents/project/re/targets.json` lists the targets whose files must never be committed. A guard hook reads it.

```json
{"targets": [{"name": "app.exe", "sha256": "<hex>", "patterns": ["/app.exe", "/app-dump/"]}]}
```

- `name`: the target's file or folder name; one entry per name (a rerun updates it).
- `sha256`: hash of the target file; for a folder, a hash over its sorted relative paths and file hashes.
- `patterns`: `.gitignore`-style patterns (a trailing `/` = folder) relative to the repo root; the same lines are appended to the repo's `.gitignore`.

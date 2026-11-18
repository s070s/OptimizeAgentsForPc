# windows-dev-env — reference

## Line endings
- `git ls-files --eol <file>` → `i/lf w/crlf` means LF in the repo, CRLF on disk (core.autocrlf or .gitattributes).
- Tools that keep CRLF: the {{agents:windows-dev-env-reference-1}} tools, `scripts/edit-keep-eol.mjs`, node scripts that read → change → write
  and restore `\r\n`. Tools that strip it: Git Bash `sed -i`, `awk > file`, many heredoc rewrites.
- Damage check: `git diff --stat` shows every line of a file changed → endings flipped. To prove an edit touched only
  the intended lines, read the full `git diff` (`--stat` shows counts, not content).
- `edit-keep-eol.mjs` refuses files with mixed CRLF/LF (it would rewrite them whole) and non-UTF-8 files (they would
  come back with U+FFFD); use the file-edit tool there. Fix:
  `node -e` is unreliable in Git Bash (backslashes); write a small .mjs with the file-write tool that re-joins with `\r\n`.
- A fresh `git clone` can differ from an existing checkout only in endings of a few files; use the real checkout or
  `git update-index --assume-unchanged <file>` for test baselines.

## Temp folders and antivirus
- Real-time scanning of `%TEMP%` makes folder renames take seconds; e2e flows that create sites time out.
- Build/test override, only into the project's AV-excluded work folder (profile): `$env:TEMP = $env:TMP = "<excluded folder>\tmp-<id>"; New-Item -ItemType Directory -Force $env:TEMP`
  (Git Bash: `export TEMP=... TMP=...`). Delete the folder after the run. A folder under `%TEMP%` is still scanned.
- Test browsers always get `TEMP`/`TMP` = `<temp>/browser-profiles` (PowerShell `"{{agents:temp}}\browser-profiles"`);
  a persistent profile lives only under `<temp>/browser-profiles/persistent/<project>-<purpose>`; the {{agents:sweep-hook}} cleans leftovers.

## node_modules for worktrees
| need | method | can build/dev? |
|---|---|---|
| typecheck, lint, unit tests | junction: `New-Item -ItemType Junction -Path <wt>\node_modules -Target <repo>\node_modules` | no (bundlers reject it) |
| build, dev server, e2e | robocopy copy (`/E /MT:16`, exit ≤ 7 = ok, 1 = copied) | yes |
Remove a junction before deleting the worktree: `scripts/remove-folder.mjs --path <wt>\node_modules` (a junction
`--path` is unlinked only) or `[System.IO.Directory]::Delete("<wt>\node_modules")` (link only — never add `$true`).
`Remove-Item -Recurse` on a junction can delete the TARGET. Check first: `(Get-Item <path>).LinkType` → `Junction`.

## Deleting folders
1. `node "{{agents:skills-dir}}/windows-dev-env/scripts/remove-folder.mjs" --path <folder>`. Exit 0 = gone; 1 = a
   `refused` (drive root, home or above, main repo checkout, folder holding the cwd) or `locked` line.
   A `locked … (could not check or unlink: <links>; nothing deleted …)` line = a junction or symlink inside could not be removed and nothing was deleted: remove that link with `[System.IO.Directory]::Delete("<link>")` (never `$true`), then rerun.
2. "path too long": robocopy `/MIR` of an empty folder over it (the script does this).
3. "locked": the script names processes whose command line mentions the folder (often `chrome.exe --user-data-dir=<folder>`).
   The match ignores slash style and case. A holder this session started: `Stop-Process -Id <pid>`, retry. One it did
   not start: report PID + name and ask first (another session may use it). Still locked → after a restart; record a
   pending memory.
4. `takeown`/`icacls` rarely help with locks; don't escalate permissions.

## Git Bash vs PowerShell
- `MSYS_NO_PATHCONV=1 <cmd> /el` stops path conversion of slash arguments.
- Some CLIs are blocked by antivirus in one shell and not the other (profile says which).
- `git -C "<path with spaces>"` instead of `cd` keeps the cwd stable (cd into a worktree you later delete breaks the shell).

## Servers and builds
- One dev server per checkout (`.next` lock, port). A worktree's dev server must start with cwd inside it.
- Never `next build` / `npm run build` in a checkout whose dev or production server is running.
- Stale type errors from `.next/dev` or `tsconfig.tsbuildinfo` → delete them and rerun `tsc`.

## Headless Chrome without installs
- playwright-core: `npx playwright --version` once caches it under `%LOCALAPPDATA%\npm-cache\_npx\<hash>\node_modules\playwright-core`;
  load with `createRequire(import.meta.url)(<that folder>)`; set `PLAYWRIGHT_CORE` to pin it.
- `chromium.launch({ executablePath: process.env.CHROME_PATH })` — `CHROME_PATH` from the profile (default install:
  `C:/Program Files/Google/Chrome/Application/chrome.exe`).
- Antivirus HTTPS scanning can decompress responses: transfer sizes measured locally look bigger than real.

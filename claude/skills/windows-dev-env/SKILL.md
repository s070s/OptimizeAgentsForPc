---
name: windows-dev-env
description: Use when the Node/npm/Next.js toolchain misbehaves on a Windows PC — npm test, build or e2e slow or timing out (antivirus scanning %TEMP%), node_modules for a git worktree (copy vs junction, a bundler refusing a junction), a folder that will not delete (locked, path too long, junction inside), two dev servers in one checkout or a build breaking a running server, stale .next/tsbuildinfo type errors, or headless Chrome via playwright-core and the system Chrome. Not for scripted-edit, encoding, line-ending, shell-path or exit-code traps in any shell (windows-agent-traps).
---

# Windows dev environment

Relation to windows-agent-traps: that skill owns what any agent shell does wrong on Windows — scripted edits,
encoding, CRLF, Git Bash paths, exit codes, process killing. This one is the Node/Next.js toolchain; overlapping
recipes in both skills agree. In a Node-only repo, `edit-keep-eol.mjs` here is the no-Python equivalent of its
scripted-edit recipe.

Recipes that avoid the usual Windows traps. Read the matching section in `reference.md` when one applies; the two
scripts cover the most common ones. Script paths: `node "$HOME/.claude/skills/windows-dev-env/scripts/<file>"` (the
quoted `$HOME` form works in PowerShell and Git Bash; `~` does not reach node from PowerShell).

## 0. Read the project profile first
Read `.claude/project-profile.md` (walk up from the working directory): shell preference, line-ending rule, temp
folder pattern, node_modules recipe, browser paths (`CHROME_PATH`, `PLAYWRIGHT_CORE`), dev-server entries. If missing,
ask once: does the repo use CRLF in the working tree; may you set TEMP/TMP to a folder outside %TEMP% (which); is
there a system Chrome. Write the profile and continue.

## Quick rules
- **Line endings:** check with `git ls-files --eol <file>` (`w/crlf` = CRLF working tree). Edit with the Edit/Write
  tools (first choice) or a node script; never `sed -i` in Git Bash (it drops the CRs). Find-and-replace in one file
  that keeps its endings and BOM:
  `node "$HOME/.claude/skills/windows-dev-env/scripts/edit-keep-eol.mjs" --file <f> --find "<text>" --replace "<text>" [--all]`.
  Non-ASCII text (Greek): write the texts to UTF-8 files with the Write tool and pass `--find-file`/`--replace-file` —
  the console code page can mangle it on the command line, and a mangled find just reports "not found". The script
  refuses mixed-ending and non-UTF-8 files. Verify with the full `git diff` (not `--stat`): only the intended lines.
- **Slow tests/builds:** antivirus scans `%TEMP%`; set `TEMP` and `TMP` to a dedicated folder (profile pattern, e.g.
  `C:\Users\<me>\<project>-tmp-<id>\`) for test/build/editor runs, and delete it afterwards.
- **node_modules in a worktree:** `robocopy <repo>\node_modules <wt>\node_modules /E /MT:16 /NFL /NDL /NJH /NJS /NP`
  — exit code 1 means success (0–7 are fine). A junction (`New-Item -ItemType Junction`) is fast but bundlers
  (Turbopack/Next build, `next dev`) refuse it: junction = typecheck/lint/test only. Is it a junction?
  `(Get-Item <path>).LinkType` → `Junction`.
- **Remove a stubborn folder:** `node "$HOME/.claude/skills/windows-dev-env/scripts/remove-folder.mjs" --path <folder>`
  — a `--path` that is itself a junction is unlinked only (target untouched); junctions inside are unlinked before
  the delete; long paths are emptied by mirroring; locks are reported with the likely holder. It refuses a drive
  root, the home folder, a main repo checkout and a folder holding the cwd; exit 1 = something refused or still
  there. Never leave your shell's cwd inside a folder you remove.
- **Servers:** one dev server per checkout; never `build` in a checkout while its dev server or production server
  runs (the build replaces files under it). Start servers via the preview tools; worktree dev servers need cwd inside
  the worktree.
- **Headless Chrome:** playwright-core loaded with `createRequire` from the npm cache (`npx playwright --version`
  caches it) + `executablePath` of the system Chrome; no browser download. The in-app browser pane pauses animations
  and scrolling while hidden — use headless Chrome for anything timing-related.

## Done checklist
- [ ] Edited files keep their line endings (full `git diff` shows only the intended lines)
- [ ] TEMP/TMP override folders deleted after use
- [ ] No junction left that a later build will trip over; no folder left half-deleted
- [ ] Servers stopped before building in the same checkout

## Hard rules
- Never read secrets or tokens. No new packages (scripts use Node built-ins). Free tools only.
- Stop processes only by exact PID, never by name. A holder this session did not start (another session's Chrome,
  an editor): report its PID and name and ask before stopping it — killing it can break someone else's run; no
  answer → record a pending cleanup.
- Ask before deleting a folder you did not create; the user naming that folder in a request to delete it is the OK.

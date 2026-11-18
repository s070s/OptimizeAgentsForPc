# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `<workspace root>/Doc Sites/Restoria CMS and Businesses/.claude/project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Shell and file rules: profile "Shell and files" (PowerShell 7 preferred, Git Bash for `wrangler`; repo files are CRLF in the working tree: edit with the file-edit/write tools or node scripts, never `sed -i`; `TEMP`/`TMP` override). Node/Next toolchain problems: windows-dev-env skill.
- Paths contain spaces (`Restoria CMS and Businesses`): quote every path.
- Greek text everywhere (content, commit subjects with « » quotes): Python with `-X utf8`; check edits with `text_health.py` (Greek read as cp1252 shows as `Î`/`Ï` sequences); JSON may hold `\u03..` escapes: search both forms; commit messages from a UTF-8 file with `git commit -F`.
- Never read the profile's "Forbidden" paths, even when debugging paths.
- Worktrees are `<Repo>-wt-*` folders in the workspace root: `git worktree remove` first, then the folder (long node_modules paths or junctions: windows-dev-env's `remove-folder.mjs`).

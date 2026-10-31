# Adapter: CyberJank

- Executables: Godot `_console` exe at `/c/Users/GS/Desktop/Apps/Godot/Godot_v4.7.2-stable_win64_console.exe` (`tasklist //FI "IMAGENAME eq Godot_v4.7.2-stable_win64_console.exe"`); 7-Zip `C:\Program Files\7-Zip\7z.exe`; no ffmpeg, sox, Blender, pgrep. `gh` may be missing or its token expired: say "CI unchecked".
- Files: every tracked text file is LF, new files too (`.gitattributes * text=auto eol=lf`); `project.godot` carries an uncommitted machine-local Godot MCP Pro hunk (never stage it; `git diff project.godot` must show only your line).
- Gitignored and invisible to the Grep tool: `.claude/` (skills, agents, workflows, worktrees), `.godot/` (rule also in `docs/engineering_debugging.md` section 7).
- Orphan worktree copies under `.claude/worktrees/` "hide" global classes: deleting them is the sure fix. `.claude/.godotignore` (empty, 2026-08-16) is probably a no-op (Godot documents `.gdignore`).
- Godot-written files: the editor rewrites `project.godot` and open scenes (stale scene cache overwrites external `.tscn` edits: close or reload the scene first); ResourceSaver drops non-`@export` vars and default-valued exports (a missing line in a `.tres` means the default, e.g. no `origin =` = TECH = 0).
- Python is `python` (no `python3`).

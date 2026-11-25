---
name: windows-agent-traps
description: Use when running shell commands, scripted edits, git or processes on Windows (Git Bash, PowerShell, cmd) - heredocs, encoding, line endings, paths. Not for Node/npm (windows-dev-env).
---

# Windows agent traps

On Windows every layer (Git Bash/MSYS, PowerShell, Python's cp1252 default, Git's autocrlf, the agent's own tools) can silently change bytes, paths or exit codes. The failure mode is rarely an error: it is an edit that did nothing, a search that found nothing, or a mass edit that broke 1 file in 2,160. **Rule: after any scripted change, verify the bytes, not the exit code.**

**Adapter (optional):** `adapters/<project>.md` lists project-specific files and processes (machine-local files, engine/tool executables, caches). A {{agents:project-profile}} found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

Relation to `windows-dev-env`: that skill covers the Node/Next.js toolchain on Windows; this one covers what agents do in any shell (scripted edits, encoding, paths, exit codes, search blind spots, process control). Overlapping recipes (CRLF, Git Bash path mangling, folder removal) agree.

## Writing files and scripts

| Trap | What happens | Do instead |
|---|---|---|
| Heredoc with backticks, `$`, backslashes or big bodies | "unexpected EOF"; backslash+newline collapsed (7 GDScript line continuations lost across 6 files, 2026-09-03); ~30 KB heredoc -> `ENAMETOOLONG` | write the script/content/commit message with the file-write tool, then run it or `git commit -F <file>` |
| Python heredoc containing `"C:\Users..."` or a literal `\uXXXX` | unicode-escape SyntaxError (hit again while building these skills, 2026-10-10) | write the script with the file-write tool; raw strings `r"..."` or forward slashes |
| Python default encoding | cp1252 read/write turns an em-dash into three odd letters (mojibake); `print` of non-ASCII raises `UnicodeEncodeError` | `open(..., encoding="utf-8", newline="")`; run `python -I -X utf8` (`-I` ignores `PYTHONIOENCODING`/`PYTHONUTF8`) |
| Line endings | anchors written with `\n` never match a CRLF file: the edit is a silent no-op (4 times in one session) | `python -I -X utf8 "{{agents:skills-dir}}/windows-agent-traps/scripts/safe_edit.py" <file> <edits.json> [--dry-run]`; `edits.json` (write it with the file-write tool) is `[{"old": "...", "new": "...", "count": 1}]`; keeps EOL/BOM/encoding, asserts every anchor count, writes once |
| `jq` output on Windows (jq.exe) | stdout gets CRLF: a generated `settings.json` failed a CR check, and every `jq -r` value carried a trailing `\r`, so `[ -f "$path" ]` reported 5 existing files missing (2026-10-25) | `jq -b` (`--binary`) whenever jq output is written to a file or read by the shell |
| Counting CRLF with `grep -c $'\r'` in Git Bash | matches every line, "confirms" CRLF that is not there (sent four agents into CRLF fixes) | `python -I -X utf8 "{{agents:skills-dir}}/windows-agent-traps/scripts/text_health.py" <files or dirs> [--ext .md,.ts] [--staged] [--verbose]` (prints the files with a problem and one total; exit 2 = path missing) or `git ls-files --eol` |
| Multi-edit scripts | an anchor matching 0 or 2 times; a script that writes at the end persists nothing on abort; a resumed script dropped 10 edits | assert each anchor exactly once, apply in memory, write once, then re-read; after a mass edit, count results (2,159 of 2,160 = find the one) |
| Editing with the file-edit tool after a scripted edit | stale view of the file | re-read the file before the next edit |
| Partial staging via scripts | mojibake in the INDEX while the working tree looks fine | split hunks with a UTF-8 patch and `git apply --cached --recount <patch>` (index only), or safer, commit whole-file intermediates; `text_health.py --staged` before commit; undo with `git reset --mixed HEAD~1` |
| Non-ASCII text in JSON/JS sources | may be stored as `\uXXXX` escapes, so a search for the literal word misses them | search both forms: the literal and `json.dumps(word)` (e.g. `\u039a\u03bb...`); count each |
| Rename by regex | `\bword\b` hits comments, strings, other identifiers; `grep -v` filters hide consumers | search the OLD identifier globally after the rename, read every hit |

## Paths and shells

| Trap | Do instead |
|---|---|
| Git Bash rewrites a leading-slash argument into a Windows path (`git grep '/root/X'` matches nothing) | `MSYS_NO_PATHCONV=1`, or drop the leading slash (`-e root/X`) |
| A bare `/` argument is rewritten too: `rg --path-separator /` received `C:/Program Files/Git/` and failed (2026-10-25) | double it (`//`), or `MSYS_NO_PATHCONV=1` |
| `$HOME/...` or `~/...` under `MSYS_NO_PATHCONV=1`: the program gets `/c/Users/<user>/...` unconverted and reads `C:\c\Users\...` (2026-11-17) | write the home path as `C:/Users/<user>/...` (or `"$(cygpath -m ~)"/...`) in that command |
| Git Bash `/tmp` is not the Windows `/tmp` Python sees | use `<temp>` (`{{agents:temp}}`); pass `"$(cygpath -w "$p")"` to native tools |
| `/tmp/...` inside the quoted code of `node -e`, `python -c` or `pwsh -Command`: Git Bash converts plain arguments only, so the program reads `C:\tmp\...` (ENOENT, 2026-11-10; the {{agents:pre-bash-hook}} blocks it) | pass it as a plain argument (`node -e "...process.argv[1]" {{agents:temp-git-bash}}/x`, Git Bash converts it), read `process.env.TEMP` / `os.environ['TEMP']` in the code, or `"$(cygpath -m {{agents:temp-git-bash}}/x)"` (forward slashes); never `$TEMP` or `cygpath -w` inside the string: its backslashes are escapes (JS ENOENT, Python `unicodeescape` SyntaxError) |
| PowerShell vs Bash syntax mixed up (`rm -rf` in PowerShell, `$env:X` in Bash) | check which tool runs the command; PowerShell: `Remove-Item -Recurse -Force`, Bash: `rm -rf` |
| `rm -rf "$VAR"/*` blocked by a safety check (unset var = `/`) | literal absolute paths, or `"${VAR:?}"/*`; never retry through another tool to get around a block |
| `robocopy` exit 1-7 | success codes; only >= 8 is failure |
| `git add a b c` with one path that does not exist | stages NOTHING; check `git status` after every add |
| A pipe into `tail`, then `echo $?`; `a && b &` | the status is that of `tail`; the whole chain is backgrounded untracked: capture `rc=$?` on the command itself, background one command |
| A long job started with `&` or `nohup` | nobody is told when it ends and it may outlive the session: {{agents:background-mode}} |
| `bash script.sh \| head -1` where the script keeps writing and calls native tools: `echo: write error` after `head` exits, then the call hung until its timeout (twice, 2026-10-25) | redirect to a file under `<temp>` and `head` the file; run scripts that call native tools with `< /dev/null` |
| A loop that spawns one process per file (`wc` over a repo) | slow process start on Windows: timed out at 2 min; use one Python (or PowerShell `[IO.File]::ReadAllText`) pass |

## Search and tools

- The {{agents:tool-grep-glob}} tools honour `.gitignore`: inside ignored folders (`.claude/`, build dirs) they return **nothing, silently**. A dangling-reference check came back falsely clean this way. Use {{agents:tool-bash}} `rg -uu -n <pattern> <dir>` there (the hook blocks recursive `grep`; `-uu` makes rg search ignored folders), and say so in every subagent brief.
- GUI programs launched from a tool (`explorer.exe`, editors) outlive the command; native Save/Open dialogs block until a human acts: never open them unannounced.

## Processes

- No `pkill`/`pgrep` in Git Bash. List with `pwsh -NoProfile -NonInteractive -Command 'Get-Process <name>'` (bare `tasklist`/`taskkill` switches like `/FI` get rewritten as paths in Git Bash; if you need them, run them inside that pwsh call); kill by **exact PID** (`pwsh -NoProfile -NonInteractive -Command 'Stop-Process -Id <pid>'`). Killing by name or command-line pattern also kills shells, wrappers and other sessions' processes; never kill processes you did not start.
- Stopping a background task stops its wrapper, not the loop it started: two loops kept respawning test processes into one results file (2026-08-25). Kill the loop's shell, then the children, until the list stays empty.
- Network commands (git fetch/push, curl) get a `timeout`; a hung credential prompt looks like a stalled job.
- A permission classifier may deny a kill or a delete: let timeout-bounded jobs finish; do not work around the denial.

## Verify after every scripted change

`git diff --stat` (did the expected files change, by the expected amount?), `text_health.py` on touched files, run one affected test directly before trusting a mass loop (a loop's path munging once reported 0 of 128 suites).

## Common mistakes

| Mistake | Fix |
|---|---|
| "Edit succeeded" = changed | diff the bytes |
| Heredoc for anything non-trivial | the file-write tool + run the file |
| {{agents:tool-grep}} tool in `.claude/` | {{agents:tool-bash}} `rg -uu` |
| Kill by name | exact PID |
| Exit code of a pipeline | `rc=$?` on the command itself |

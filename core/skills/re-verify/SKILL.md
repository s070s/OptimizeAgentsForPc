---
name: re-verify
description: "RE: parity checks of a rebuilt program vs the original."
---

# Reverse engineering: parity checks

Scope and evidence rules: skill `re-start`. Acceptance criteria come from `re-spec` section 3. The checker is `{{agents:skills-dir}}/re-verify/scripts/parity.py` (standard library only): `uv run --no-project python -I "{{agents:skills-dir}}/re-verify/scripts/parity.py" <subcommand> ...`. Exit code 0 = match, 1 = difference, 2 = cannot check (tool missing, bad input).

## Subcommands
- `bytes <a> <b>`: equal, or the first difference with its offset and hex context from both files, and both sizes.
- `tree <dirA> <dirB>`: files only in A (missing), only in B (extra), and files with different content (size, SHA-256).
- `run <cases.json> [--tolerance 1e-6] --temp-name {{agents:temp-name}}`: runs the original and the rebuilt program on the same inputs and compares exit code, stdout and written files. Numbers in stdout compare within the stated tolerance (absolute or relative, whichever is looser); everything else must be equal. Each case has its own timeout; a timeout kills the program and the children it started. Each case line prints as soon as the case ends. The programs get a short environment (PATH, system folders, TEMP/TMP set to their work folder under `<temp>/re`, plus the case's `env`), not yours; `--inherit-env` passes the whole environment, for an original that needs USERPROFILE or APPDATA. Run the original only if you trust it; an untrusted one runs only inside the sandbox of `re-dynamic`. Format below.
- `funcs <original> <rebuilt> [--function <name>]`: per-function diff through `rz-diff` when rizin is installed; otherwise it says so and exits 2.

Add `--parity <id>` (with `--item "<text>"`, `--status green|yellow|red`, `--evidence "<text>"`) to any subcommand to record the result as one row of `.agents/project/re/PARITY.md` (the row of that id is replaced; `--repo` must be the repo root: a folder with neither `.agents/project/re` nor `.git` is refused). Without `--parity` nothing is written. The status defaults to green on a match and red on a difference; set `yellow` by hand for a partial match and name the gap in the evidence; `green` on a difference is refused. The evidence defaults to the command line.

### cases.json
```json
{"original": ["<path to original>"], "rebuilt": ["<path to rebuilt>"],
 "tolerance": 1e-6, "timeout": 30,
 "cases": [{"name": "case-1", "args": ["--x", "1"], "stdin": "text", "files": {"in.txt": "data"},
            "outputs": ["out.bin"], "timeout": 10, "env": {}}]}
```
Each case runs in a fresh temporary folder per program: the `files` are created there first, the `outputs` are compared afterwards. A timeout counts as exit code 124 and a difference unless both programs time out (the case line then says so).

Practical notes (measured: 287 cases, a .NET console as original and a Python script as rebuild):
- `parity.py` is a native Windows Python: every path inside `cases.json`, and the path of `cases.json` itself, must be a Windows path (`C:/Users/...`), not a Git Bash `/tmp/...` one (that fails with "No such file"). `python` and `python3` are not on the Git Bash PATH here (the Store shims fail): name the full `python.exe` path or `uv` in `rebuilt`.
- It starts both programs once per case, one after the other: 287 cases took about 4 minutes (each case line prints when it ends, the summary at the end). Run it in the background, keep a run under about 100 cases, or let the programs take several inputs per call (one case = one batch of inputs, printed one per line).
- One `--parity <id> --repo <repo>` row per requirement: split the cases by requirement into one cases file each.
- Negative control before trusting a green run: run the same cases against a copy of the rebuild with one rule deliberately removed; it must go red.

## Loop
1. Reverser (see `re-native`) writes or fixes the rebuilt code from findings; the behaviour contract is `CONTRACT.md`.
2. Checker (another agent or a fresh context) writes the parity cases from the requirements, runs `parity.py` and records each row in `PARITY.md` with the command as evidence.
3. A red or yellow row goes back to tracing: the reverser reads the first difference, finds the cause in the original (`re-native`, `re-dynamic`), updates `FINDINGS.md`, fixes the code; the checker reruns that row.
4. Three failed rounds on one item: write it under dead ends in `STATE.md` (item, three attempts, what is known), keep the row red, change approach or ask the owner.

The checker never edits the rebuilt code; the reverser never edits `PARITY.md` rows.

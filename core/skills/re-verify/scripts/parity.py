#!/usr/bin/env python3
"""Parity checks between an original target and a rebuilt one (skill re-verify).

Subcommands:
    bytes <a> <b>                       two files: equal, or the first difference
    tree <dirA> <dirB>                  two folders: missing, extra and different files
    run <cases.json> [--tolerance N] [--temp-name NAME] [--inherit-env]
                                        same inputs to both programs; exit code, stdout, written files.
                                        Work folders: <temp>/<NAME>/re (NAME default claude: pass the client's
                                        temp folder name). The programs get a small environment (PATH, system
                                        folders, TEMP set to their work folder, plus the case's env), not yours:
                                        --inherit-env passes the whole environment. Run an untrusted original
                                        only inside the sandbox of skill re-dynamic.
    funcs <original> <rebuilt> [--function NAME]   per function through rz-diff (rizin)

Add --parity <id> [--item TEXT] [--status green|yellow|red] [--evidence TEXT] to record the result
as one row of .agents/project/re/PARITY.md (under --repo, default the current folder, which must hold
.agents/project/re or .git). Status green is refused on a difference.

Exit code: 0 match, 1 difference, 2 cannot check.

Usage:
    uv run --no-project python -I parity.py <subcommand> ...
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

EXIT_MATCH, EXIT_DIFFERENT, EXIT_CANNOT = 0, 1, 2
CONTEXT_BYTES = 16
CHUNK_BYTES = 1 << 20
TIMEOUT_EXIT_CODE = 124
KILL_WAIT_SECONDS = 5
DEFAULT_TIMEOUT_SECONDS = 30
DEFAULT_TOLERANCE = 1e-6
DEFAULT_TEMP_NAME = "claude"
# What a program under test gets from the environment unless --inherit-env is given (TEMP, TMP and TMPDIR are the work folder).
SAFE_ENV_NAMES = ("PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "OS", "NUMBER_OF_PROCESSORS",
                  "PROCESSOR_ARCHITECTURE", "LANG", "LC_ALL")
PARITY_RELATIVE_PATH = os.path.join(".agents", "project", "re", "PARITY.md")
# The same text as core/skills/re-start/templates/PARITY.md (a test compares them).
PARITY_HEADER = (
    "# Parity\n\n"
    "One row per requirement or function. green = matches the original, yellow = partial (gap named "
    "in the evidence), red = differs or not checked yet. Rows are written by `parity.py` (skill `re-verify`).\n\n"
    "| id | item | status | evidence |\n"
    "|---|---|---|---|\n"
)
NUMBER_RE = re.compile(r"[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?")


def read_head(path: str) -> bytes:
    with open(path, "rb") as handle:
        return handle.read()


# ---------- bytes ----------
def compare_bytes(path_a: str, path_b: str) -> tuple[bool, str]:
    for path in (path_a, path_b):
        if not os.path.isfile(path):
            raise FileNotFoundError(path)
    size_a, size_b = os.path.getsize(path_a), os.path.getsize(path_b)
    offset = 0
    with open(path_a, "rb") as file_a, open(path_b, "rb") as file_b:
        while True:
            chunk_a = file_a.read(CHUNK_BYTES)
            chunk_b = file_b.read(CHUNK_BYTES)
            if chunk_a != chunk_b:
                common = min(len(chunk_a), len(chunk_b))
                index = next((i for i in range(common) if chunk_a[i] != chunk_b[i]), common)
                at = offset + index
                with open(path_a, "rb") as again_a, open(path_b, "rb") as again_b:
                    start = max(0, at - CONTEXT_BYTES)
                    again_a.seek(start)
                    again_b.seek(start)
                    window_a = again_a.read(2 * CONTEXT_BYTES)
                    window_b = again_b.read(2 * CONTEXT_BYTES)
                text = (f"different at offset {at} ({at:#x}); sizes {size_a} and {size_b}\n"
                        f"  a [{start:#x}] " + " ".join(f"{b:02x}" for b in window_a) + "\n"
                        f"  b [{start:#x}] " + " ".join(f"{b:02x}" for b in window_b))
                if at >= min(size_a, size_b):
                    text = f"one file is a prefix of the other; sizes {size_a} and {size_b}; first extra byte at offset {at} ({at:#x})"
                return False, text
            if not chunk_a:
                return True, f"equal ({size_a} bytes)"
            offset += len(chunk_a)


# ---------- tree ----------
def list_files(root: str) -> tuple[dict[str, str], int]:
    """(relative name -> path of every regular file and symlink, number of skipped pipes, devices and sockets)."""
    found = {}
    skipped = 0
    for current, _dirs, names in os.walk(root):
        for name in names:
            full = os.path.join(current, name)
            mode = os.lstat(full).st_mode
            if stat.S_ISREG(mode) or stat.S_ISLNK(mode):
                found[os.path.relpath(full, root).replace(os.sep, "/")] = full
            else:
                skipped += 1
    return found, skipped


def sha256_of(path: str) -> str:
    """The content hash of a file; a symlink (also a dangling one) counts by its link text."""
    digest = hashlib.sha256()
    if os.path.islink(path):
        digest.update(b"link:" + os.readlink(path).encode("utf-8", errors="replace"))
        return digest.hexdigest()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_BYTES), b""):
            digest.update(chunk)
    return digest.hexdigest()


def compare_tree(dir_a: str, dir_b: str) -> tuple[bool, str]:
    for folder in (dir_a, dir_b):
        if not os.path.isdir(folder):
            raise FileNotFoundError(folder)
    (files_a, skipped_a), (files_b, skipped_b) = list_files(dir_a), list_files(dir_b)
    skipped_note = f" (skipped {skipped_a} and {skipped_b} pipes, devices or sockets)" if skipped_a or skipped_b else ""
    missing = sorted(set(files_a) - set(files_b))
    extra = sorted(set(files_b) - set(files_a))
    different = []
    for name in sorted(set(files_a) & set(files_b)):
        size_a, size_b = os.lstat(files_a[name]).st_size, os.lstat(files_b[name]).st_size
        if size_a != size_b or sha256_of(files_a[name]) != sha256_of(files_b[name]):
            different.append(f"{name} (size {size_a} vs {size_b})")
    lines = [f"missing in B: {name}" for name in missing]
    lines += [f"extra in B: {name}" for name in extra]
    lines += [f"different: {entry}" for entry in different]
    if not lines:
        return True, f"equal ({len(files_a)} files){skipped_note}"
    return False, "\n".join(lines) + f"\n{len(missing)} missing, {len(extra)} extra, {len(different)} different{skipped_note}"


# ---------- run ----------
def numbers_close(text_a: str, text_b: str, tolerance: float) -> bool:
    if text_a == text_b:
        return True
    parts_a, parts_b = NUMBER_RE.split(text_a), NUMBER_RE.split(text_b)
    numbers_a, numbers_b = NUMBER_RE.findall(text_a), NUMBER_RE.findall(text_b)
    if parts_a != parts_b or len(numbers_a) != len(numbers_b):
        return False
    for number_a, number_b in zip(numbers_a, numbers_b):
        value_a, value_b = float(number_a), float(number_b)
        if abs(value_a - value_b) > tolerance * max(1.0, abs(value_a), abs(value_b)):
            return False
    return True


def same_content(data_a: bytes, data_b: bytes, tolerance: float) -> bool:
    if data_a == data_b:
        return True
    try:
        return numbers_close(data_a.decode("utf-8"), data_b.decode("utf-8"), tolerance)
    except UnicodeDecodeError:
        return False


def scratch_root(temp_name: str = DEFAULT_TEMP_NAME) -> str:
    """<temp>/<temp_name>/re: %TEMP% on Windows, else $TMPDIR or /tmp."""
    if os.name == "nt":
        base = os.environ.get("TEMP") or os.environ.get("TMP") or tempfile.gettempdir()
    else:
        base = os.environ.get("TMPDIR") or "/tmp"
    root = os.path.join(base, temp_name, "re")
    os.makedirs(root, exist_ok=True)
    return root


def inside_workdir(workdir: str, name: str) -> str:
    """The path of a case file name under the work folder; an absolute name or one leaving it is refused."""
    if not isinstance(name, str) or not name or os.path.isabs(name) or os.path.splitdrive(name)[0]:
        raise ValueError(f"case file name must be a relative path inside the work folder: {name!r}")
    root = os.path.realpath(workdir)
    target = os.path.realpath(os.path.join(root, name))
    if target == root or os.path.commonpath([root, target]) != root:
        raise ValueError(f"case file name leaves the work folder: {name!r}")
    return target


def program_environment(workdir: str, inherit_env: bool) -> dict:
    """The environment of a program under test: yours with --inherit-env, else a short allow-list with the work folder as temp."""
    if inherit_env:
        return dict(os.environ)
    env = {name: value for name, value in os.environ.items() if name.upper() in SAFE_ENV_NAMES}
    env.update({"TEMP": workdir, "TMP": workdir, "TMPDIR": workdir})
    return env


def kill_process_tree(process: subprocess.Popen) -> None:
    """Kill the program and the children it started: run()'s own timeout kills only the direct process."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, timeout=KILL_WAIT_SECONDS * 3)
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    process.kill()


def run_with_timeout(command: list[str], workdir: str, env: dict, stdin_bytes: bytes | None, timeout: float) -> dict:
    group_options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    process = subprocess.Popen(command, cwd=workdir, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               stdin=subprocess.DEVNULL if stdin_bytes is None else subprocess.PIPE, **group_options)
    try:
        stdout, _ = process.communicate(input=stdin_bytes, timeout=timeout)
        return {"code": process.returncode, "stdout": stdout, "timed_out": False}
    except subprocess.TimeoutExpired:
        kill_process_tree(process)
        try:
            stdout, _ = process.communicate(timeout=KILL_WAIT_SECONDS)
        except subprocess.TimeoutExpired:                    # a child that escaped the kill still holds the pipe
            stdout = b""
            process.stdout.close()
        return {"code": TIMEOUT_EXIT_CODE, "stdout": stdout or b"", "timed_out": True}


def run_program(command: list[str], case: dict, timeout: float, inherit_env: bool, temp_name: str) -> dict:
    workdir = tempfile.mkdtemp(prefix="parity-", dir=scratch_root(temp_name))
    try:
        for name in case.get("outputs") or []:
            inside_workdir(workdir, name)
        for name, content in (case.get("files") or {}).items():
            target = inside_workdir(workdir, name)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, "wb") as handle:
                handle.write(content.encode("utf-8") if isinstance(content, str) else bytes(content))
        env = {**program_environment(workdir, inherit_env), **(case.get("env") or {})}
        stdin_text = case.get("stdin")
        result = run_with_timeout(command + [str(arg) for arg in case.get("args", [])], workdir, env,
                                  None if stdin_text is None else stdin_text.encode("utf-8"), timeout)
        result["files"] = {}
        for name in case.get("outputs") or []:
            path = inside_workdir(workdir, name)
            result["files"][name] = read_head(path) if os.path.isfile(path) else None
        return result
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def compare_case(case: dict, original: dict, rebuilt: dict, tolerance: float) -> list[str]:
    problems = []
    if original["timed_out"] != rebuilt["timed_out"]:
        side = "original" if original["timed_out"] else "rebuilt"
        return [f"timeout in the {side} only"]
    if original["timed_out"]:
        return []
    if original["code"] != rebuilt["code"]:
        problems.append(f"exit code {original['code']} vs {rebuilt['code']}")
    if not same_content(original["stdout"], rebuilt["stdout"], tolerance):
        problems.append("stdout differs: " + first_text_difference(original["stdout"], rebuilt["stdout"]))
    for name in case.get("outputs") or []:
        data_a, data_b = original["files"].get(name), rebuilt["files"].get(name)
        if data_a is None or data_b is None:
            if data_a is not data_b:
                problems.append(f"file {name} written by {'original' if data_b is None else 'rebuilt'} only")
        elif not same_content(data_a, data_b, tolerance):
            problems.append(f"file {name} differs: " + first_text_difference(data_a, data_b))
    return problems


def first_text_difference(data_a: bytes, data_b: bytes) -> str:
    limit = min(len(data_a), len(data_b))
    index = next((i for i in range(limit) if data_a[i] != data_b[i]), limit)
    return f"first byte difference at offset {index}; sizes {len(data_a)} vs {len(data_b)}; original {data_a[index:index + 24]!r} rebuilt {data_b[index:index + 24]!r}"


def run_cases(cases_path: str, tolerance_override: float | None, inherit_env: bool = False,
              temp_name: str = DEFAULT_TEMP_NAME) -> tuple[bool, str]:
    """Runs every case, printing each case line as it finishes; returns the verdict and the summary line."""
    with open(cases_path, encoding="utf-8") as handle:
        spec = json.load(handle)
    original, rebuilt = spec.get("original"), spec.get("rebuilt")
    if not original or not rebuilt or not spec.get("cases"):
        raise ValueError("cases file needs original, rebuilt and cases")
    tolerance = tolerance_override if tolerance_override is not None else float(spec.get("tolerance", DEFAULT_TOLERANCE))
    default_timeout = float(spec.get("timeout", DEFAULT_TIMEOUT_SECONDS))
    failed = 0
    for index, case in enumerate(spec["cases"]):
        name = case.get("name", f"case-{index + 1}")
        timeout = float(case.get("timeout", default_timeout))
        result_a = run_program(list(original), case, timeout, inherit_env, temp_name)
        result_b = run_program(list(rebuilt), case, timeout, inherit_env, temp_name)
        problems = compare_case(case, result_a, result_b, tolerance)
        failed += bool(problems)
        note = " (both timed out)" if result_a["timed_out"] and result_b["timed_out"] else ""
        print(f"{'FAIL' if problems else 'ok  '} {name}{note}" + "".join(f"\n       {problem}" for problem in problems), flush=True)
    return failed == 0, f"{len(spec['cases']) - failed} of {len(spec['cases'])} cases match (tolerance {tolerance:g})"


# ---------- funcs ----------
# Assumed shape of `rz-diff -j -t functions A B` (rizin librz/main/rz-diff.c; rizin is not installed where this
# was written, so the parser accepts only what it can read with certainty): a JSON list (or an object holding the
# list under "functions" or "diff") with one object per function. A matched pair carries a number under
# "similarity" (0..1, 1.0 = identical); an unmatched function carries a "type"/"status"/"state" such as
# "new", "old", "added", "removed" or "unmatched" and no score. Any other shape means "cannot check".
SCORE_KEYS = ("similarity", "score", "ratio")
STATE_KEYS = ("type", "status", "state")
NAME_KEYS = ("name", "name_a", "name_b", "old", "new")
UNMATCHED_STATES = {"new", "old", "added", "removed", "deleted", "unmatched", "unmatch", "missing"}
LIST_KEYS = ("functions", "diff")


def function_entries(parsed) -> list | None:
    if isinstance(parsed, dict):
        # another non-empty list (say "added" or "unmatched") may hold functions the pairs do not show: never a match
        other_lists = [key for key, value in parsed.items()
                       if key not in LIST_KEYS and key != "files" and isinstance(value, list) and value]
        if other_lists:
            return None
        parsed = next((parsed[key] for key in LIST_KEYS if isinstance(parsed.get(key), list)), None)
    if not isinstance(parsed, list) or not parsed or not all(isinstance(entry, dict) for entry in parsed):
        return None
    return parsed


def entry_score(entry: dict) -> float | None:
    for key in SCORE_KEYS:
        value = entry.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return float(value)
    return None


def entry_unmatched(entry: dict) -> bool:
    return any(isinstance(entry.get(key), str) and entry[key].lower() in UNMATCHED_STATES for key in STATE_KEYS)


def judge_function_entries(entries: list) -> tuple[bool | None, str]:
    """True when every pair scores 1.0 and nothing is unmatched; None when an entry is not understood."""
    differences = []
    for entry in entries:
        label = next((entry[key] for key in NAME_KEYS if isinstance(entry.get(key), str)), "?")
        score = entry_score(entry)
        if entry_unmatched(entry):
            differences.append(f"{label}: unmatched")
        elif score is None:
            return None, f"rz-diff JSON entry not understood (no similarity score): {json.dumps(entry)[:200]}"
        elif score != 1.0:
            differences.append(f"{label}: similarity {score:g}")
    if differences:
        return False, "\n".join(differences)
    return True, f"all {len(entries)} functions match (similarity 1.0)"


def compare_functions(original: str, rebuilt: str, function: str | None) -> tuple[bool | None, str]:
    rz_diff = shutil.which("rz-diff")
    if not rz_diff:
        return None, "rz-diff not found: install rizin (skill re-start, tools.md) or diff two Ghidra exports as text"
    # exit 0 only says rz-diff ran; the verdict comes from the similarity scores in the JSON
    done = subprocess.run([rz_diff, "-j", "-t", "functions", original, rebuilt], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=600)
    if done.returncode != 0:
        return None, f"rz-diff failed (exit {done.returncode}): {((done.stdout or '') + (done.stderr or ''))[:300]}"
    try:
        entries = function_entries(json.loads(done.stdout))
    except ValueError:
        entries = None
    if entries is None:
        return None, f"rz-diff JSON output not understood: {(done.stdout or '')[:300]}"
    if function:
        entries = [entry for entry in entries if function in [value for value in entry.values() if isinstance(value, str)]]
        if not entries:
            return False, f"function {function} not listed in the rz-diff output of the two files"
    return judge_function_entries(entries)


# ---------- PARITY.md ----------
def cell(text: str) -> str:
    return " ".join(str(text).split()).replace("|", "\\|")


def is_parity_repo(repo: str) -> bool:
    """True for a folder that already holds the RE workspace or is a git root: PARITY.md is never created in a random folder."""
    return os.path.isdir(os.path.join(repo, os.path.dirname(PARITY_RELATIVE_PATH))) or os.path.exists(os.path.join(repo, ".git"))


def record_row(repo: str, row_id: str, item: str, status: str, evidence: str) -> str:
    path = os.path.join(repo, PARITY_RELATIVE_PATH)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    text = PARITY_HEADER
    if os.path.isfile(path):
        with open(path, encoding="utf-8", newline="") as handle:
            text = handle.read()
    newline = "\r\n" if "\r\n" in text else "\n"
    lines = text.replace("\r\n", "\n").split("\n")
    new_row = f"| {cell(row_id)} | {cell(item)} | {status} | {cell(evidence)} |"
    prefix = f"| {cell(row_id)} |"
    for position, line in enumerate(lines):
        if line.startswith(prefix):
            lines[position] = new_row
            break
    else:
        while lines and lines[-1] == "":
            lines.pop()
        lines.append(new_row)
        lines.append("")
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(newline.join(lines))
    return path


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Parity checks between an original and a rebuilt target.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, arguments in (("bytes", ["a", "b"]), ("tree", ["dir_a", "dir_b"]), ("run", ["cases"]),
                            ("funcs", ["original", "rebuilt"])):
        command = sub.add_parser(name)
        for argument in arguments:
            command.add_argument(argument)
        command.add_argument("--parity", help="row id to write into .agents/project/re/PARITY.md")
        command.add_argument("--item", help="what the row checks (default: the command)")
        command.add_argument("--status", choices=["green", "yellow", "red"])
        command.add_argument("--evidence", help="default: the command line")
        command.add_argument("--repo", default=".", help="repo root holding .agents/ (default: current folder)")
        if name == "run":
            command.add_argument("--tolerance", type=float, default=None)
            command.add_argument("--temp-name", default=DEFAULT_TEMP_NAME, help="the client's temp folder name under <temp> (default: claude)")
            command.add_argument("--inherit-env", action="store_true", help="give the programs your whole environment")
        if name == "funcs":
            command.add_argument("--function")
    args = parser.parse_args()

    if args.parity and not is_parity_repo(args.repo):
        print(f"cannot check: --repo {os.path.abspath(args.repo)} holds neither .agents/project/re nor .git; "
              "pass --repo <repo root> to record a row", file=sys.stderr)
        return EXIT_CANNOT
    try:
        if args.command == "bytes":
            matched, text = compare_bytes(args.a, args.b)
        elif args.command == "tree":
            matched, text = compare_tree(args.dir_a, args.dir_b)
        elif args.command == "run":
            matched, text = run_cases(args.cases, args.tolerance, args.inherit_env, args.temp_name)
        else:
            matched, text = compare_functions(args.original, args.rebuilt, args.function)
    # TypeError and AttributeError: a badly formed cases file (files as a list, a content of null) is "cannot check"
    except (OSError, ValueError, TypeError, AttributeError, json.JSONDecodeError, subprocess.SubprocessError) as error:
        print(f"cannot check: {error}", file=sys.stderr)
        return EXIT_CANNOT

    print(text)
    if matched is None:
        return EXIT_CANNOT
    if args.parity:
        status = args.status or ("green" if matched else "red")
        if status == "green" and not matched:
            print("not recorded: status green is refused on a difference (use yellow or red)", file=sys.stderr)
            return EXIT_DIFFERENT
        evidence = args.evidence or "parity.py " + " ".join(sys.argv[1:])
        path = record_row(args.repo, args.parity, args.item or args.command, status, evidence)
        print(f"recorded {args.parity} = {status} in {path}")
    return EXIT_MATCH if matched else EXIT_DIFFERENT


if __name__ == "__main__":
    sys.exit(main())

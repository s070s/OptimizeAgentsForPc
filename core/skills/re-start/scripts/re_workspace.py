#!/usr/bin/env python3
"""Create the reverse-engineering workspace of a target (skill re-start).

    uv run --no-project python -I re_workspace.py init <target-path> [--repo DIR] [--pattern GLOB ...] [--temp-name NAME] [--json]

What `init` does (safe to run again):
  - .agents/project/re/ in the repo (default: the current folder) gets STATE.md, FINDINGS.md, CONTRACT.md
    and PARITY.md from ../templates; a file that exists is never overwritten.
  - <temp>/re/<target-name>/ is created for copies, dumps and decompiled code
    (<temp> = %TEMP%\\<NAME> on Windows, $TMPDIR/<NAME> elsewhere; NAME = --temp-name, default claude: pass the
    client's temp folder name, the skill text does).
  - The SHA-256 of the target (a file; for a folder, a hash over its relative paths and file hashes) is
    recorded in .agents/project/re/targets.json: {"targets": [{"name", "sha256", "patterns": [...]}]}.
    A symlink counts by its link text; pipes, devices and sockets are skipped and counted. When the target changed
    since the last init, the old and new hash are printed and the "- SHA-256:" line of STATE.md is updated.
  - The target's ignore patterns are added to the repo's .gitignore (each line only once): `/<repo-relative path>`
    (escaped) for a target inside the repo, nothing for one outside it unless --pattern is given.

Exit code: 0 done, 2 cannot do it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
import tempfile

TEMPLATE_NAMES = ("STATE.md", "FINDINGS.md", "CONTRACT.md", "PARITY.md")
WORKSPACE_RELATIVE = os.path.join(".agents", "project", "re")
CHUNK_BYTES = 1 << 20
GITIGNORE_HEADING = "# reverse-engineering targets (re_workspace.py)"
DEFAULT_TEMP_NAME = "claude"
STATE_HASH_LINE_RE = re.compile(r"^(- SHA-256: )(.*?)(\r?)$", re.MULTILINE)


def temp_root(temp_name: str = DEFAULT_TEMP_NAME) -> str:
    if os.name == "nt":
        base = os.environ.get("TEMP") or os.environ.get("TMP") or tempfile.gettempdir()
    else:
        base = os.environ.get("TMPDIR") or "/tmp"
    return os.path.join(base, temp_name)


def sha256_of_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_BYTES), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_of_folder(path: str) -> tuple[str, int]:
    """(hash, number of skipped entries): a regular file counts by content, a symlink by its link text (a dangling
    one is fine); pipes, devices and sockets are skipped."""
    digest = hashlib.sha256()
    entries = []
    skipped = 0
    for current, _dirs, names in os.walk(path):
        for name in names:
            full = os.path.join(current, name)
            mode = os.lstat(full).st_mode
            if stat.S_ISREG(mode) or stat.S_ISLNK(mode):
                entries.append((os.path.relpath(full, path).replace(os.sep, "/"), full, stat.S_ISLNK(mode)))
            else:
                skipped += 1
    for relative, full, is_link in sorted(entries):
        content_hash = "link:" + os.readlink(full) if is_link else sha256_of_file(full)
        digest.update(f"{relative}\0{content_hash}\n".encode("utf-8"))
    return digest.hexdigest(), skipped


GITIGNORE_SPECIAL = "\\[]*?!# "


def escape_gitignore(text: str) -> str:
    """Backslash-escape what .gitignore reads as syntax."""
    return "".join("\\" + char if char in GITIGNORE_SPECIAL else char for char in text)


def default_patterns(target: str, repo: str) -> list[str]:
    """A rooted pattern for a target inside the repo; nothing for one outside (a bare name would hit other paths)."""
    target_real, repo_real = os.path.realpath(target), os.path.realpath(repo)
    try:
        if os.path.commonpath([target_real, repo_real]) != repo_real or target_real == repo_real:
            return []
    except ValueError:                                       # another drive
        return []
    relative = os.path.relpath(target_real, repo_real).replace(os.sep, "/")
    return ["/" + escape_gitignore(relative) + ("/" if os.path.isdir(target) else "")]


def copy_templates(templates_dir: str, workspace_dir: str, substitutions: dict[str, str]) -> list[str]:
    created = []
    os.makedirs(workspace_dir, exist_ok=True)
    for name in TEMPLATE_NAMES:
        destination = os.path.join(workspace_dir, name)
        if os.path.exists(destination):
            continue
        with open(os.path.join(templates_dir, name), encoding="utf-8", newline="") as handle:
            text = handle.read()
        for placeholder, value in substitutions.items():
            text = text.replace(placeholder, value)
        with open(destination, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        created.append(name)
    return created


def update_targets(targets_path: str, name: str, sha256: str, patterns: list[str]) -> str | None:
    """Write the target's entry; returns the hash the entry held before when it differs from the new one."""
    data = {"targets": []}
    if os.path.isfile(targets_path):
        with open(targets_path, encoding="utf-8") as handle:
            data = json.load(handle)
        if not isinstance(data.get("targets"), list):
            raise ValueError(f"{targets_path} has no targets list")
    entry = next((item for item in data["targets"] if item.get("name") == name), None)
    if entry is None:
        entry = {"name": name, "sha256": sha256, "patterns": []}
        data["targets"].append(entry)
    old_sha256 = entry.get("sha256")
    entry["sha256"] = sha256
    entry["patterns"] = list(dict.fromkeys(list(entry.get("patterns", [])) + patterns))
    with open(targets_path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(data, handle, indent=2)
        handle.write("\n")
    return old_sha256 if old_sha256 and old_sha256 != sha256 else None


def refresh_state_hash(state_path: str, old_sha256: str, new_sha256: str) -> bool:
    """Replace the "- SHA-256:" line of STATE.md only when it still holds the old hash."""
    if not os.path.isfile(state_path):
        return False
    with open(state_path, encoding="utf-8", newline="") as handle:
        text = handle.read()
    match = STATE_HASH_LINE_RE.search(text)
    if not match or match.group(2) != old_sha256:
        return False
    text = text[:match.start(2)] + new_sha256 + text[match.end(2):]
    with open(state_path, "w", encoding="utf-8", newline="") as handle:
        handle.write(text)
    return True


def append_gitignore(gitignore_path: str, patterns: list[str]) -> list[str]:
    text = ""
    if os.path.isfile(gitignore_path):
        with open(gitignore_path, encoding="utf-8", newline="") as handle:
            text = handle.read()
    newline = "\r\n" if "\r\n" in text else "\n"
    present = {line.strip() for line in text.splitlines()}
    added = [pattern for pattern in patterns if pattern not in present]
    if not added:
        return []
    prefix = "" if not text or text.endswith("\n") else newline
    heading = [] if GITIGNORE_HEADING in present else [GITIGNORE_HEADING]
    with open(gitignore_path, "a", encoding="utf-8", newline="") as handle:
        handle.write(prefix + "".join(line + newline for line in heading + added))
    return added


def init(target: str, repo: str, extra_patterns: list[str], temp_name: str = DEFAULT_TEMP_NAME) -> dict:
    if not os.path.exists(target):
        raise FileNotFoundError(f"target not found: {target}")
    if not os.path.isdir(repo):
        raise FileNotFoundError(f"repo folder not found: {repo}")
    name = os.path.basename(os.path.normpath(os.path.abspath(target)))
    skipped_special = 0
    if os.path.isdir(target):
        sha256, skipped_special = sha256_of_folder(target)
    else:
        sha256 = sha256_of_file(target)
    patterns = list(dict.fromkeys(default_patterns(os.path.abspath(target), repo) + extra_patterns))

    templates_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "templates")
    workspace_dir = os.path.join(repo, WORKSPACE_RELATIVE)
    created = copy_templates(templates_dir, workspace_dir, {"<target-name>": name, "<sha256>": sha256})
    scratch_dir = os.path.join(temp_root(temp_name), "re", name)
    os.makedirs(scratch_dir, exist_ok=True)
    old_sha256 = update_targets(os.path.join(workspace_dir, "targets.json"), name, sha256, patterns)
    state_updated = bool(old_sha256) and refresh_state_hash(os.path.join(workspace_dir, "STATE.md"), old_sha256, sha256)
    ignored = append_gitignore(os.path.join(repo, ".gitignore"), patterns)
    return {"name": name, "sha256": sha256, "patterns": patterns, "workspace": workspace_dir,
            "scratch": scratch_dir, "created": created, "gitignore_added": ignored,
            "changed_from": old_sha256, "state_hash_updated": state_updated, "skipped_special": skipped_special}


def main() -> int:
    parser = argparse.ArgumentParser(description="Reverse-engineering workspace of a target.")
    sub = parser.add_subparsers(dest="command", required=True)
    init_parser = sub.add_parser("init")
    init_parser.add_argument("target")
    init_parser.add_argument("--repo", default=".", help="repo root (default: current folder)")
    init_parser.add_argument("--pattern", action="append", default=[], help="extra ignore pattern (repeatable)")
    init_parser.add_argument("--temp-name", default=DEFAULT_TEMP_NAME,
                             help="the client's temp folder name under <temp> (default: claude)")
    init_parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        result = init(args.target, os.path.abspath(args.repo), args.pattern, args.temp_name)
    except (OSError, ValueError) as error:
        print(f"cannot init: {error}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"target {result['name']} sha256 {result['sha256']}")
        print(f"workspace {result['workspace']} (new: {', '.join(result['created']) or 'none'})")
        if result["changed_from"]:
            print(f"target changed: {result['changed_from']} -> {result['sha256']}"
                  + ("; STATE.md SHA-256 line updated" if result["state_hash_updated"] else "; STATE.md not touched, update its SHA-256 line"))
        if result["skipped_special"]:
            print(f"skipped {result['skipped_special']} special files (pipes, devices, sockets) in the hash")
        print(f"scratch {result['scratch']}")
        print(f"gitignore added: {', '.join(result['gitignore_added']) or 'nothing'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

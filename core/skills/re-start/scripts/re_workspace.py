#!/usr/bin/env python3
"""Create the reverse-engineering workspace of a target (skill re-start).

    uv run --no-project python -I re_workspace.py init <target-path> [--repo DIR] [--pattern GLOB ...] [--json]

What `init` does (safe to run again):
  - .agents/project/re/ in the repo (default: the current folder) gets STATE.md, FINDINGS.md, CONTRACT.md
    and PARITY.md from ../templates; a file that exists is never overwritten.
  - <temp>/re/<target-name>/ is created for copies, dumps and decompiled code
    (<temp> = %TEMP%\\{{agents:temp-name}} on Windows, $TMPDIR/{{agents:temp-name}} elsewhere).
  - The SHA-256 of the target (a file; for a folder, a hash over its relative paths and file hashes) is
    recorded in .agents/project/re/targets.json: {"targets": [{"name", "sha256", "patterns": [...]}]}.
  - The target's ignore patterns are added to the repo's .gitignore (each line only once): `/<repo-relative path>`
    (escaped) for a target inside the repo, nothing for one outside it unless --pattern is given.

Exit code: 0 done, 2 cannot do it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import tempfile

TEMPLATE_NAMES = ("STATE.md", "FINDINGS.md", "CONTRACT.md", "PARITY.md")
WORKSPACE_RELATIVE = os.path.join(".agents", "project", "re")
CHUNK_BYTES = 1 << 20
GITIGNORE_HEADING = "# reverse-engineering targets (re_workspace.py)"


def temp_root() -> str:
    if os.name == "nt":
        base = os.environ.get("TEMP") or os.environ.get("TMP") or tempfile.gettempdir()
    else:
        base = os.environ.get("TMPDIR") or "/tmp"
    return os.path.join(base, "{{agents:temp-name}}")


def sha256_of_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_BYTES), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_of_folder(path: str) -> str:
    digest = hashlib.sha256()
    entries = []
    for current, _dirs, names in os.walk(path):
        for name in names:
            full = os.path.join(current, name)
            entries.append((os.path.relpath(full, path).replace(os.sep, "/"), full))
    for relative, full in sorted(entries):
        digest.update(f"{relative}\0{sha256_of_file(full)}\n".encode("utf-8"))
    return digest.hexdigest()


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


def update_targets(targets_path: str, name: str, sha256: str, patterns: list[str]) -> None:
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
    entry["sha256"] = sha256
    entry["patterns"] = list(dict.fromkeys(list(entry.get("patterns", [])) + patterns))
    with open(targets_path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(data, handle, indent=2)
        handle.write("\n")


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


def init(target: str, repo: str, extra_patterns: list[str]) -> dict:
    if not os.path.exists(target):
        raise FileNotFoundError(f"target not found: {target}")
    if not os.path.isdir(repo):
        raise FileNotFoundError(f"repo folder not found: {repo}")
    name = os.path.basename(os.path.normpath(os.path.abspath(target)))
    sha256 = sha256_of_folder(target) if os.path.isdir(target) else sha256_of_file(target)
    patterns = list(dict.fromkeys(default_patterns(os.path.abspath(target), repo) + extra_patterns))

    templates_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "templates")
    workspace_dir = os.path.join(repo, WORKSPACE_RELATIVE)
    created = copy_templates(templates_dir, workspace_dir, {"<target-name>": name, "<sha256>": sha256})
    scratch_dir = os.path.join(temp_root(), "re", name)
    os.makedirs(scratch_dir, exist_ok=True)
    update_targets(os.path.join(workspace_dir, "targets.json"), name, sha256, patterns)
    ignored = append_gitignore(os.path.join(repo, ".gitignore"), patterns)
    return {"name": name, "sha256": sha256, "patterns": patterns, "workspace": workspace_dir,
            "scratch": scratch_dir, "created": created, "gitignore_added": ignored}


def main() -> int:
    parser = argparse.ArgumentParser(description="Reverse-engineering workspace of a target.")
    sub = parser.add_subparsers(dest="command", required=True)
    init_parser = sub.add_parser("init")
    init_parser.add_argument("target")
    init_parser.add_argument("--repo", default=".", help="repo root (default: current folder)")
    init_parser.add_argument("--pattern", action="append", default=[], help="extra ignore pattern (repeatable)")
    init_parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        result = init(args.target, os.path.abspath(args.repo), args.pattern)
    except (OSError, ValueError) as error:
        print(f"cannot init: {error}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"target {result['name']} sha256 {result['sha256']}")
        print(f"workspace {result['workspace']} (new: {', '.join(result['created']) or 'none'})")
        print(f"scratch {result['scratch']}")
        print(f"gitignore added: {', '.join(result['gitignore_added']) or 'nothing'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

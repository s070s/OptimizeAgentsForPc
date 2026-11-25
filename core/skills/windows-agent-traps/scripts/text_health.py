"""Report line endings, BOM, encoding and mojibake for files (the reliable replacement for `grep -c $'\\r'`).

usage: python -I -X utf8 text_health.py <file or dir> [...] [--ext .md,.gd,.ts] [--staged] [--verbose]
  --staged   check the staged versions (git show :path) of staged files instead (only those under the given paths,
             when there are any), to catch mojibake that a partial-staging script put into the INDEX while the
             working tree looks fine.
  --verbose  also print a line for every file that is fine (default: only the files with a problem, then one total).
Per file: CRLF count, LF-only count, BOM, UTF-8 validity, mojibake markers (UTF-8 read as cp1252, e.g. an em-dash
that shows as three odd letters). A file with a NUL byte is binary and skipped. Skipped folders: .git, node_modules,
dist, build, .next.
Exit 0 = every file is fine; 1 = a file is invalid UTF-8, has mixed endings or contains mojibake markers;
2 = a path does not exist, no path was given (without --staged) or a file could not be read.
"""
import os
import subprocess
import sys

# UTF-8 text read as cp1252, written as escapes so that this file does not contain the markers itself.
MOJIBAKE = ["\u00e2\u20ac", "\u00c3\u00a9", "\u00c3\u00b6", "\u00c2\u00a0", "\u00ce\u0091"]


def check(name, raw, verbose=False):
    """Print the verdict for one file; returns "ok", "bad" or "binary"."""
    if b"\0" in raw:
        if verbose:
            print(f"skip  {name} binary, skipped")
        return "binary"
    bad = []
    crlf = raw.count(b"\r\n")
    lf_only = raw.count(b"\n") - crlf
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        text = raw.decode("utf-8")
        moj = [m for m in MOJIBAKE if m in text]
    except UnicodeDecodeError:
        text, moj = None, []
        bad.append("NOT-UTF8")
    if crlf and lf_only:
        bad.append("MIXED-EOL")
    if moj:
        bad.append("MOJIBAKE " + " ".join(repr(m) for m in moj))
    eol = "CRLF" if crlf and not lf_only else "LF" if lf_only and not crlf else "-" if not crlf and not lf_only else "mixed"
    if bad or verbose:
        print(f"{'BAD ' if bad else 'ok  '}{eol:<5} {'BOM ' if bom else ''}{name} {' '.join(bad)}")
    return "bad" if bad else "ok"


SKIPPED_FOLDERS = {".git", "node_modules", "dist", "build", ".next"}  # whole path components only, so .github/ is still checked


def parse_arguments(argv):
    """Return (paths, extensions or None, staged, verbose). --ext takes ".md,.gd" as the next word or after an equals sign."""
    paths, exts, staged, verbose = [], None, False, False
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--staged":
            staged = True
        elif arg == "--verbose":
            verbose = True
        elif arg == "--ext" or arg.startswith("--ext="):
            if "=" in arg:
                value = arg.split("=", 1)[1]
            else:
                index += 1
                value = argv[index] if index < len(argv) else ""
            exts = tuple(e for e in value.split(",") if e) or None
        elif not arg.startswith("--"):
            paths.append(arg)
        index += 1
    return paths, exts, staged, verbose


def staged_files(paths):
    """Staged file names (only those under the given paths, when there are any), NUL-separated so spaces and
    non-ASCII names (which git quotes) survive."""
    command = ["git", "diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"]
    if paths:
        command += ["--", *paths]
    out = subprocess.run(command, capture_output=True).stdout
    return [os.fsdecode(name) for name in out.split(b"\0") if name]


def walk_files(root):
    found = []
    for folder, subfolders, names in os.walk(root):
        subfolders[:] = [d for d in subfolders if d not in SKIPPED_FOLDERS]
        found.extend(os.path.join(folder, name) for name in names)
    return found


def check_staged(paths, verbose, counts):
    for f in staged_files(paths):
        shown = subprocess.run(["git", "show", f":{f}"], capture_output=True)
        # An empty stdout with exit 0 is a legitimately empty file (.gitkeep); only a git failure is an error.
        if shown.returncode != 0:
            print(f"BAD  {f}: git show :{f} failed (cannot check the staged version)")
            counts["bad"] += 1
            continue
        counts[check(f"(index) {f}", shown.stdout, verbose)] += 1


def check_paths(paths, exts, verbose, counts):
    for p in paths:
        files = [p] if os.path.isfile(p) else walk_files(p)
        for f in sorted(files):
            if exts and not f.endswith(exts):
                continue
            try:
                with open(f, "rb") as handle:
                    raw = handle.read()
            except OSError as error:
                print(f"cannot read {f}: {error.strerror or error}", file=sys.stderr)
                counts["unreadable"] += 1
                continue
            counts[check(f, raw, verbose)] += 1


def main():
    paths, exts, staged, verbose = parse_arguments(sys.argv[1:])
    if not staged:
        if not paths:
            print("usage: text_health.py <file or dir> [...] [--ext .md,.gd] [--staged] [--verbose]", file=sys.stderr)
            return 2
        missing = [p for p in paths if not os.path.exists(p)]
        if missing:
            print(f"path does not exist: {', '.join(missing)}", file=sys.stderr)
            return 2
    counts = {"ok": 0, "bad": 0, "binary": 0, "unreadable": 0}
    if staged:
        check_staged(paths, verbose, counts)
    else:
        check_paths(paths, exts, verbose, counts)
    total = counts["ok"] + counts["bad"]
    binary_note = f", {counts['binary']} binary skipped" if counts["binary"] else ""
    print(f"checked {total} text files, {counts['bad']} with problems{binary_note}")
    if counts["unreadable"]:
        return 2
    return 1 if counts["bad"] else 0


if __name__ == "__main__":
    sys.exit(main())

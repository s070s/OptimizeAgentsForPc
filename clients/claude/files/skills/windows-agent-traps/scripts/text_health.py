"""Report line endings, BOM, encoding and mojibake for files (the reliable replacement for `grep -c $'\\r'`).

usage: python -I -X utf8 text_health.py <file or dir> [...] [--ext .md,.gd,.ts] [--staged]
  --staged  check the staged versions (git show :path) of staged files instead, to catch mojibake that a
            partial-staging script put into the INDEX while the working tree looks fine.
Per file: CRLF count, LF-only count, BOM, UTF-8 validity, mojibake markers (UTF-8 read as cp1252: "â€", "Ã", "Â").
Exit 1 if any file is invalid UTF-8, has mixed endings, or contains mojibake markers.
"""
import os
import subprocess
import sys

MOJIBAKE = ["â€", "Ã©", "Ã¶", "Â ", "Î\u0091"]  # â€ Ã© Ã¶ Â(nbsp) Î‘


def check(name, raw):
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
    print(f"{'BAD ' if bad else 'ok  '}{eol:<5} {'BOM ' if bom else ''}{name} {' '.join(bad)}")
    return not bad


SKIPPED_FOLDERS = {".git", "node_modules"}  # whole path components only, so .github/ is still checked


def parse_arguments(argv):
    """Return (paths, extensions or None, staged). --ext takes ".md,.gd" as the next word or after an equals sign."""
    paths, exts, staged = [], None, False
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--staged":
            staged = True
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
    return paths, exts, staged


def staged_files():
    """Staged file names, NUL-separated so spaces and non-ASCII names (which git quotes) survive."""
    out = subprocess.run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"],
                         capture_output=True).stdout
    return [os.fsdecode(name) for name in out.split(b"\0") if name]


def walk_files(root):
    found = []
    for folder, subfolders, names in os.walk(root):
        subfolders[:] = [d for d in subfolders if d not in SKIPPED_FOLDERS]
        found.extend(os.path.join(folder, name) for name in names)
    return found


def main():
    args, exts, staged = parse_arguments(sys.argv[1:])
    ok = True
    if staged:
        for f in staged_files():
            shown = subprocess.run(["git", "show", f":{f}"], capture_output=True)
            # An empty stdout with exit 0 is a legitimately empty file (.gitkeep); only a git failure is an error.
            if shown.returncode != 0:
                print(f"BAD  {f}: git show :{f} failed (cannot check the staged version)")
                ok = False
                continue
            ok &= check(f"(index) {f}", shown.stdout)
        return 0 if ok else 1
    for p in args:
        paths = [p] if os.path.isfile(p) else walk_files(p)
        for f in sorted(paths):
            if exts and not f.endswith(exts):
                continue
            ok &= check(f, open(f, "rb").read())
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

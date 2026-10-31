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


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    exts = None
    for a in sys.argv[1:]:
        if a.startswith("--ext"):
            exts = tuple(a.split("=", 1)[1].split(",")) if "=" in a else None
    ok = True
    if "--staged" in sys.argv:
        files = subprocess.run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACM"],
                               capture_output=True, text=True, encoding="utf-8").stdout.split()
        for f in files:
            raw = subprocess.run(["git", "show", f":{f}"], capture_output=True).stdout
            ok &= check(f"(index) {f}", raw)
        return 0 if ok else 1
    for p in args:
        paths = [p] if os.path.isfile(p) else [os.path.join(d, f) for d, _, fs in os.walk(p)
                                              if ".git" not in d for f in fs]
        for f in sorted(paths):
            if exts and not f.endswith(exts):
                continue
            ok &= check(f, open(f, "rb").read())
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

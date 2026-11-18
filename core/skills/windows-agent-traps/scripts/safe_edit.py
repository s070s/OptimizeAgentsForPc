"""Apply exact-text edits to a file safely on Windows: keeps its encoding, BOM and line endings, asserts every anchor.

usage: python -I -X utf8 safe_edit.py <file> <edits.json> [--dry-run]
edits.json: [{"old": "exact text", "new": "replacement", "count": 1}, ...]   (count defaults to 1)
Write edits.json with the file-write tool (never a heredoc: heredocs collapse backslashes and break on backticks).
Rules enforced:
  * the file is read as bytes; UTF-8 (with or without BOM) required, else abort (no silent cp1252 mojibake);
  * "old"/"new" use \n; they are converted to the file's own line ending (CRLF or LF) before matching;
  * every "old" must occur exactly "count" times in the CURRENT text (after earlier edits), else abort and write nothing;
  * all edits are applied in memory and written once, atomically; the result is re-read and checked.
Prints one line per edit and a summary; exit 0 on success, 1 on any failed assertion (file untouched).
"""
import json
import os
import sys
import tempfile


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    path, spec = sys.argv[1], sys.argv[2]
    dry = "--dry-run" in sys.argv[3:]
    raw = open(path, "rb").read()
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        text = raw[3:].decode("utf-8") if bom else raw.decode("utf-8")
    except UnicodeDecodeError as e:
        print(f"ABORT {path}: not UTF-8 ({e}); convert deliberately first")
        return 1
    crlf, lf = text.count("\r\n"), text.count("\n")
    eol = "\r\n" if crlf and crlf >= (lf - crlf) else "\n"
    # utf-8-sig: an edits.json saved with a BOM (Notepad, PowerShell 5) would otherwise crash json.load.
    edits = json.load(open(spec, encoding="utf-8-sig"))
    out = text
    for i, e in enumerate(edits, 1):
        old = e["old"].replace("\r\n", "\n").replace("\n", eol)
        new = e["new"].replace("\r\n", "\n").replace("\n", eol)
        want = int(e.get("count", 1))
        got = out.count(old)
        if got != want:
            print(f"ABORT edit {i}: anchor found {got}x, expected {want}x: {e['old'][:70]!r}")
            print("file untouched")
            return 1
        out = out.replace(old, new)
        print(f"ok edit {i}: {want}x {e['old'][:50]!r}")
    if out == text:
        print("no change")
        return 0
    data = (b"\xef\xbb\xbf" if bom else b"") + out.encode("utf-8")
    if dry:
        print(f"dry run: {len(edits)} edits, {len(raw)} -> {len(data)} bytes, eol={'CRLF' if eol == chr(13) + chr(10) else 'LF'}")
        return 0
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".safe_edit.")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    finally:
        # After a successful replace the temp name is gone; after any error it is removed here.
        if os.path.exists(tmp):
            os.remove(tmp)
    check = open(path, "rb").read()
    assert check == data, "re-read mismatch"
    mixed = check.count(b"\r\n") not in (0, check.count(b"\n"))
    print(f"wrote {path}: {len(edits)} edits, eol={'CRLF' if eol == chr(13) + chr(10) else 'LF'}{', BOM' if bom else ''}"
          f"{'  WARNING: mixed line endings' if mixed else ''}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

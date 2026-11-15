"""List a PUBLIC Google Drive folder tree without an API key or account.

usage: python -I -X utf8 gdrive_tree.py <FOLDER_ID> [--max-depth 6]
prints:  <relative/path><TAB><file_id>      (folders are recursed, not printed)
Download each file with:
  curl -sSLf -o "<path>" "https://drive.usercontent.google.com/download?id=<file_id>&export=download&confirm=t"
then check no HTML interstitials slipped in:  rg -uu -il "<html" <dir>
Uses the embeddedfolderview page (the layout can change: if nothing is printed for a folder that has files,
inspect the HTML and adjust ENTRY_RE).
"""
import argparse
import html
import re
import sys
import time
import urllib.request

UNSAFE_CHARS_RE = re.compile(r'[/\\:*?"<>|\x00-\x1f\x7f]')
# Windows device names are reserved with any extension (CON.txt too); superscript digits count for COM/LPT.
RESERVED_NAME_RE = re.compile(r"^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$", re.I)

ENTRY_RE = re.compile(
    r'<div class="flip-entry" id="entry-([\w-]+)".*?<a href="([^"]+)".*?<div class="flip-entry-title">(.*?)</div>',
    re.S)


def safe_component(title):
    """Turn a remote title into ONE safe path component: no separators, no Windows-forbidden characters, no
    leading/trailing dots or spaces, never "." / ".." and never a reserved device name like CON or NUL."""
    name = UNSAFE_CHARS_RE.sub("_", title).strip(" .")
    if not name:
        return "_"
    if RESERVED_NAME_RE.match(name.split(".", 1)[0].rstrip(" ")):
        return "_" + name
    return name


def fetch(folder_id):
    url = f"https://drive.google.com/embeddedfolderview?id={folder_id}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def walk(folder_id, prefix, depth, max_depth, seen):
    if depth > max_depth or folder_id in seen:
        return
    seen.add(folder_id)
    for entry_id, href, title in ENTRY_RE.findall(fetch(folder_id)):
        name = safe_component(html.unescape(title))
        path = f"{prefix}{name}"
        if "/drive/folders/" in href:
            time.sleep(0.3)
            walk(entry_id, path + "/", depth + 1, max_depth, seen)
        else:
            print(f"{path}\t{entry_id}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("folder_id")
    ap.add_argument("--max-depth", type=int, default=6)
    a = ap.parse_args()
    try:
        walk(a.folder_id, "", 0, a.max_depth, set())
    except Exception as e:  # network or layout change: say so plainly
        sys.exit(f"gdrive_tree: {e}")


if __name__ == "__main__":
    main()

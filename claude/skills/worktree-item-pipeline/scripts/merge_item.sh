#!/usr/bin/env bash
# usage: MAIN=<main checkout> [BASE=main] [LOCAL_FILES="project.godot"] [MERGE_STYLE=ff|no-ff] merge_item.sh <branch>
# Moves the main checkout's BASE branch to <branch> under a short global lock (seconds: never run tests inside it).
# Optimistic protocol: the caller rebases and tests OUTSIDE the lock; here we only check that <branch> already
# contains BASE and move the pointer. If someone merged meanwhile -> exit 12 (rebase, retest, retry).
# LOCAL_FILES: files with UNCOMMITTED machine-local edits in the main checkout (e.g. editor plugin hunks) that a
# fast-forward touching them would refuse to overwrite: their diff is saved, the file restored, the merge done,
# and the diff re-applied and unstaged.
# Exit: 0 "MERGED <tip>" | 10 merge failed | 12 MAIN_MOVED | 13 merged, but a local hunk did not re-apply (file reset
# to the committed version, patch path printed) | 2 usage
set -uo pipefail
br=${1:?usage: merge_item.sh <branch>}
M=${MAIN:?set MAIN to the main checkout path}
base=${BASE:-main}
style=${MERGE_STYLE:-ff}
tmp=${TMPDIR:-/tmp}
key=$(printf '%s' "$M" | cksum | cut -d' ' -f1)
lock=$tmp/merge_item_$key.lock
while ! mkdir "$lock" 2>/dev/null; do
  age=$(( $(date +%s) - $(stat -c %Y "$lock" 2>/dev/null || date +%s) ))
  [ "$age" -gt 600 ] && rmdir "$lock" 2>/dev/null
  sleep 2
done
trap 'rmdir "$lock" 2>/dev/null' EXIT
cd "$M" || exit 10
[ "$(git rev-parse --abbrev-ref HEAD)" = "$base" ] || { echo "main checkout is not on $base"; exit 10; }
git merge-base --is-ancestor "$base" "$br" || { echo "MAIN_MOVED"; exit 12; }

saved=()
for f in ${LOCAL_FILES:-}; do
  if git diff --name-only "$base" "$br" | grep -qxF "$f" && ! git diff --quiet -- "$f"; then
    p=$tmp/merge_item_${key}_$(printf '%s' "$f" | tr '/ ' '__').patch
    git diff -- "$f" > "$p" && git checkout -- "$f" && saved+=("$f|$p")
  fi
done
restore() {
  local rc=0 e f p
  for e in "${saved[@]}"; do
    f=${e%%|*}; p=${e#*|}
    if git apply --3way "$p" 2>/dev/null; then git restore --staged -- "$f" 2>/dev/null
    else
      # never leave conflict markers or an unmerged index in the main checkout: back to the committed file
      git reset -q -- "$f" 2>/dev/null; git checkout -- "$f"
      echo "LOCAL_HUNK_REAPPLY_FAILED $f: file reset to the committed version; re-apply by hand from $p"; rc=13
    fi
  done
  return $rc
}

if [ "$style" = no-ff ]; then
  out=$(git merge --no-ff --no-edit "$br" 2>&1)
else
  out=$(git merge --ff-only "$br" 2>&1)
fi
mrc=$?
restore; hrc=$?
if [ $mrc -ne 0 ]; then echo "$out"; exit 10; fi
echo "MERGED $(git rev-parse --short HEAD)"
[ $hrc -ne 0 ] && exit 13
exit 0

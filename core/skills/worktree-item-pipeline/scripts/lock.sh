#!/usr/bin/env bash
# Sourced by merge_item.sh and par_run.sh: a lock folder that records who holds it.
#   acquire_lock <lock folder> <stale seconds> <give-up seconds> <poll seconds> <label>
#     0 = this process holds the lock (it wrote "<pid> <start epoch>" into <lock>/owner); 1 = gave up waiting.
#   release_lock <lock folder>
# A lock is stale when its holder's pid is gone, or when it is older than <stale seconds> (a holder that wrote no
# owner file yet, or a pid that was reused). A stale lock is taken over by renaming it away, which only one waiter can
# do. While it waits it prints, every 30 s, who holds the lock and since when.
announce_every=30

lock_owner_epoch() { # the start time the holder recorded, else the folder's own modification time
  local epoch
  epoch=$(cut -d' ' -f2 "$1/owner" 2>/dev/null)
  case $epoch in ''|*[!0-9]*) epoch=$(stat -c %Y "$1" 2>/dev/null || date +%s) ;; esac
  echo "$epoch"
}

acquire_lock() {
  local lock=$1 stale_after=$2 give_up=$3 poll=$4 label=$5
  local waited=0 next_note=$announce_every pid epoch age
  while ! mkdir "$lock" 2>/dev/null; do
    epoch=$(lock_owner_epoch "$lock")
    pid=$(cut -d' ' -f1 "$lock/owner" 2>/dev/null)
    age=$(( $(date +%s) - epoch ))
    if [ "$age" -gt "$stale_after" ] || { [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; }; then
      # rename, not rmdir: of two waiters that both see a stale lock only one rename succeeds
      if mv "$lock" "$lock.stale.$$" 2>/dev/null; then rm -rf "$lock.stale.$$"; continue; fi
    fi
    if [ "$waited" -ge "$give_up" ]; then
      echo "$label: gave up after ${waited}s; the lock $lock is held by pid ${pid:-unknown} since $(date -d "@$epoch" '+%H:%M:%S' 2>/dev/null || echo "$epoch")" >&2
      return 1
    fi
    if [ "$waited" -ge "$next_note" ]; then
      echo "$label: waiting for the lock $lock, held since $(date -d "@$epoch" '+%H:%M:%S' 2>/dev/null || echo "$epoch") by pid ${pid:-unknown}" >&2
      next_note=$(( waited + announce_every ))
    fi
    sleep "$poll"
    waited=$(( waited + poll ))
  done
  echo "$$ $(date +%s)" > "$lock/owner"
  return 0
}

release_lock() {
  rm -f "$1/owner" 2>/dev/null
  rmdir "$1" 2>/dev/null
  return 0
}

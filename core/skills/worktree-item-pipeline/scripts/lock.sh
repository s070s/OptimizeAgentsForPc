#!/usr/bin/env bash
# Sourced by merge_item.sh and par_run.sh: a lock folder that records who holds it.
#   acquire_lock <lock folder> <stale seconds> <give-up seconds> <poll seconds> <label>
#     0 = this process holds the lock (it wrote "<pid> <start epoch>" into <lock>/owner); 1 = gave up waiting.
#   release_lock <lock folder>
# A lock is stale when its holder's pid is gone, or when it is older than <stale seconds> (a holder that wrote no
# owner file yet, or a pid that was reused). A stale lock is taken over under a short steal mutex (<lock>.steal): the
# waiter that holds it checks again that the owner is still the one it judged stale, and only then renames the lock away,
# so it can never rename away a fresh lock that another waiter created meanwhile. While it waits it prints, every 30 s,
# who holds the lock and since when.
announce_every=30

lock_owner_epoch() { # the start time the holder recorded, else the folder's own modification time
  local epoch
  epoch=$(cut -d' ' -f2 "$1/owner" 2>/dev/null)
  case $epoch in ''|*[!0-9]*) epoch=$(stat -c %Y "$1" 2>/dev/null || date +%s) ;; esac
  echo "$epoch"
}

lock_is_stale() { # <lock> <stale seconds>: the holder's pid is gone, or the lock is older than the limit
  local pid age
  pid=$(cut -d' ' -f1 "$1/owner" 2>/dev/null)
  age=$(( $(date +%s) - $(lock_owner_epoch "$1") ))
  [ "$age" -gt "$2" ] || { [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; }
}

# Take a stale lock away. $3 is the owner line (empty = none yet) the caller judged stale; it is compared again inside the mutex.
steal_stale_lock() {
  local lock=$1 stale_after=$2 judged=$3 guard="$1.steal" guard_age
  if [ -d "$guard" ]; then # a guard older than 30 s belongs to a waiter that died inside the steal
    guard_age=$(( $(date +%s) - $(stat -c %Y "$guard" 2>/dev/null || date +%s) ))
    [ "$guard_age" -gt 30 ] && rmdir "$guard" 2>/dev/null
  fi
  mkdir "$guard" 2>/dev/null || return 1
  if [ -d "$lock" ] && [ "$(cat "$lock/owner" 2>/dev/null)" = "$judged" ] && lock_is_stale "$lock" "$stale_after"; then
    mv "$lock" "$lock.stale.$$" 2>/dev/null && rm -rf "$lock.stale.$$"
  fi
  rmdir "$guard" 2>/dev/null
  return 0
}

acquire_lock() {
  local lock=$1 stale_after=$2 give_up=$3 poll=$4 label=$5
  local waited=0 next_note=$announce_every pid epoch owner_line
  while ! mkdir "$lock" 2>/dev/null; do
    epoch=$(lock_owner_epoch "$lock")
    owner_line=$(cat "$lock/owner" 2>/dev/null)
    pid=$(cut -d' ' -f1 "$lock/owner" 2>/dev/null)
    if lock_is_stale "$lock" "$stale_after"; then
      steal_stale_lock "$lock" "$stale_after" "$owner_line" && continue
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

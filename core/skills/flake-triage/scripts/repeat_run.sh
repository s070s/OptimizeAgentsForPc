#!/usr/bin/env bash
# usage: repeat_run.sh <N> [-P parallel_noise] -- cmd [args...]
# Runs cmd N times sequentially (the "alone" proof), judging each run with gate-and-ci-verdict's verdict.sh
# when VERDICT_SH points at it (else exit code + VERDICT_ERROR_RE). With -P K, K extra copies of the same
# command run concurrently as background load during every measured run (the "under load" proof).
# Each noise copy is stopped with all its child processes when its measured run ends (VERDICT_TIMEOUT, default 300 s,
# plus a 10 s kill grace at most). Its own timeout is only a backstop for a hard-killed script, set past that end, so
# the tree kill stops it and not its timeout: on Windows a timeout can miss a native grandchild such as node.
# Prints one line per run and a tally "PASS x/N"; exits 0 only when all N passed.
set -uo pipefail
n=${1:?N}; shift; noise=0
[ "${1:-}" = -P ] && { noise=$2; shift 2; }
[ "${1:-}" = -- ] && shift
[ $# -gt 0 ] || { echo "usage: repeat_run.sh N [-P K] -- cmd..." >&2; exit 2; }
t=${VERDICT_TIMEOUT:-300}; err=${VERDICT_ERROR_RE:-}
case $t in ''|*[!0-9]*) echo "repeat_run.sh: VERDICT_TIMEOUT must be whole seconds" >&2; exit 2 ;; esac
noise_backstop=$((t + 40))
pass=0

# The direct children of a process. Git Bash has no pgrep; its ps lists PID and PPID first, after a status letter on
# some lines (S for a stopped process), native programs (node) started from its shells included.
child_pids() {
  if command -v pgrep > /dev/null; then pgrep -P "$1"; return; fi
  ps | awk -v parent="$1" 'NR > 1 { offset = ($1 ~ /^[0-9]+$/) ? 0 : 1; if ($(2 + offset) == parent) print $(1 + offset) }'
}

# Stops a process and everything it started, children first. On Windows (Git Bash/MSYS) a plain kill misses native
# programs such as node or npx, so each process's Windows tree goes too (taskkill /T). That tree alone is not enough:
# Windows does not see a native grandchild under timeout and bash -c as part of it, so the walk follows the shell's own
# parent links. The process is frozen during the walk, so a shell cannot start its next command meanwhile.
kill_tree() {
  local pid=$1 child winpid
  kill -STOP "$pid" 2> /dev/null
  for child in $(child_pids "$pid" 2> /dev/null); do kill_tree "$child"; done
  if [ -r "/proc/$pid/winpid" ]; then
    winpid=$(cat "/proc/$pid/winpid")
    MSYS_NO_PATHCONV=1 taskkill /T /F /PID "$winpid" > /dev/null 2>&1
  fi
  kill "$pid" 2> /dev/null
  kill -CONT "$pid" 2> /dev/null
}

pids=()
stop_noise() { for p in "${pids[@]+"${pids[@]}"}"; do kill_tree "$p"; done; }
# Ctrl+C or a TERM signal stops the noise copies too, instead of leaving them to run until their own timeout.
trap 'stop_noise; exit 130' INT TERM

for i in $(seq 1 "$n"); do
  pids=()
  for _ in $(seq 1 "$noise"); do ( timeout --kill-after=10 "$noise_backstop" "$@" < /dev/null > /dev/null 2>&1 ) & pids+=($!); done
  scratch=${TMPDIR:-/tmp/{{agents:temp-name}}}; mkdir -p "$scratch"
  log=$(mktemp "$scratch/repeat.$i.XXXX.log")
  if [ -n "${VERDICT_SH:-}" ]; then
    line=$(bash "$VERDICT_SH" -t "$t" ${err:+-e "$err"} -l "$log" -- "$@"); rc=$?
  else
    timeout --kill-after=10 "$t" "$@" < /dev/null > "$log" 2>&1; rc=$?
    if [ $rc -eq 0 ] && [ -n "$err" ] && sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -qE -- "$err"; then rc=1; fi
    line="rc=$rc log=$log"
  fi
  stop_noise; wait 2>/dev/null
  [ $rc -eq 0 ] && pass=$((pass+1))
  echo "run $i/$n: $line"
done
echo "PASS $pass/$n (noise copies: $noise)"
[ "$pass" -eq "$n" ]

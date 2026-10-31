#!/usr/bin/env bash
# usage: repeat_run.sh <N> [-P parallel_noise] -- cmd [args...]
# Runs cmd N times sequentially (the "alone" proof), judging each run with gate-and-ci-verdict's verdict.sh
# when VERDICT_SH points at it (else exit code + VERDICT_ERROR_RE). With -P K, K extra copies of the same
# command run concurrently as background load during every measured run (the "under load" proof).
# Prints one line per run and a tally "PASS x/N"; exits 0 only when all N passed.
set -uo pipefail
n=${1:?N}; shift; noise=0
[ "${1:-}" = -P ] && { noise=$2; shift 2; }
[ "${1:-}" = -- ] && shift
[ $# -gt 0 ] || { echo "usage: repeat_run.sh N [-P K] -- cmd..." >&2; exit 2; }
t=${VERDICT_TIMEOUT:-300}; err=${VERDICT_ERROR_RE:-}
pass=0
for i in $(seq 1 "$n"); do
  pids=()
  for _ in $(seq 1 "$noise"); do ( "$@" < /dev/null > /dev/null 2>&1 ) & pids+=($!); done
  log=$(mktemp "${TMPDIR:-/tmp}/repeat.$i.XXXX.log")
  if [ -n "${VERDICT_SH:-}" ]; then
    line=$(bash "$VERDICT_SH" -t "$t" ${err:+-e "$err"} -l "$log" -- "$@"); rc=$?
  else
    timeout --kill-after=10 "$t" "$@" < /dev/null > "$log" 2>&1; rc=$?
    if [ $rc -eq 0 ] && [ -n "$err" ] && sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -qE -- "$err"; then rc=1; fi
    line="rc=$rc log=$log"
  fi
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null
  [ $rc -eq 0 ] && pass=$((pass+1))
  echo "run $i/$n: $line"
done
echo "PASS $pass/$n (noise copies: $noise)"
[ "$pass" -eq "$n" ]

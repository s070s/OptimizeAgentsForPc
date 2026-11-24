#!/usr/bin/env bash
# usage: verdict.sh [-t seconds] [-e error_regex] [-p required_pass_regex] [-l logfile] [-z] -- cmd [args...]
# Runs cmd bounded (timeout, stdin from /dev/null), logs to a file, strips ANSI codes, and judges:
#   FAIL if exit != 0 (124/137 = hung, killed), if error_regex matches a line, or if
#   required_pass_regex is given and does not match (e.g. '^# fail 0$' for node --test, or a test count), or if the log
#   says no tests ran (ZERO_TESTS_RE: '# tests 0', 'Ran 0 tests', 'collected 0 items', 'no tests found', ...),
#   unless another line reports a positive pass count (POSITIVE_PASS_RE): a run over several packages can print
#   "0 passed" for an empty one and "12 passed" for the rest.
#   -z allows a run with 0 tests (a command that is not a test runner).
# Prints one line: VERDICT PASS|FAIL (<reason>) log=<path>   and exits 0 (PASS) / 1 (FAIL) / 2 (usage).
# Without -l the log goes to ${TMPDIR:-/tmp}/{{agents:temp-name}}/logs (this client's temp folder).
# Defaults: -t ${VERDICT_TIMEOUT:-300}, -e "${VERDICT_ERROR_RE}" (empty = no marker check).
set -uo pipefail
t=${VERDICT_TIMEOUT:-300}; err=${VERDICT_ERROR_RE:-}; pass=""; log=""; allow_zero=0
# Totals that mean "nothing ran" in common runners. "0 passed;" is left out: cargo prints it for every target without
# tests; so is "no tests to run": go test prints it for every package a -run filter does not match.
ZERO_TESTS_RE='^# tests 0$|Tests:[[:space:]]+0 total|^Ran 0 tests|collected 0 items|no tests? (found|ran|are available|is available)|no test files found|(^|[^0-9.])0 (tests? )?(passing|passed)([^;]|$)'
POSITIVE_PASS_RE='^# pass [1-9]|(^|[^0-9.])[1-9][0-9]* (tests? )?(passing|passed)|Passed:[[:space:]]+[1-9]'
while [ $# -gt 0 ]; do
  case $1 in
    -t) t=$2; shift 2 ;;
    -e) err=$2; shift 2 ;;
    -p) pass=$2; shift 2 ;;
    -l) log=$2; shift 2 ;;
    -z) allow_zero=1; shift ;;
    --) shift; break ;;
    *) echo "usage: verdict.sh [-t s] [-e re] [-p re] [-l log] [-z] -- cmd..." >&2; exit 2 ;;
  esac
done
[ $# -gt 0 ] || { echo "verdict.sh: no command" >&2; exit 2; }
if [ -z "$log" ]; then
  log_dir="${TMPDIR:-/tmp}/{{agents:temp-name}}/logs"
  mkdir -p "$log_dir" || { echo "verdict.sh: cannot create $log_dir" >&2; exit 2; }
  log=$(mktemp "$log_dir/verdict.XXXXXX.log")
fi
timeout --kill-after=10 "$t" "$@" < /dev/null > "$log" 2>&1
rc=$?
# The ANSI-stripped copy is a file: a large log is not held in a shell variable and piped through grep up to four times.
clean="$log.clean"
trap 'rm -f "$clean"' EXIT
sed 's/\x1b\[[0-9;]*m//g' "$log" > "$clean"
reason=""
if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then reason="hung, killed after ${t}s"
elif [ "$rc" -ne 0 ]; then reason="exit $rc"
elif [ -n "$err" ] && grep -qE -- "$err" "$clean"; then reason="exit 0 but logged: $(grep -m1 -E -- "$err" "$clean" | cut -c1-160)"
elif [ -n "$pass" ] && ! grep -qE -- "$pass" "$clean"; then reason="exit 0 but required pass line /$pass/ missing"
elif [ "$allow_zero" -eq 0 ] && grep -qiE -- "$ZERO_TESTS_RE" "$clean" && ! grep -qiE -- "$POSITIVE_PASS_RE" "$clean"; then reason="exit 0 but 0 tests ran (pass -z if that is expected)"
fi
if [ -z "$reason" ]; then echo "VERDICT PASS (exit 0) log=$log"; exit 0; fi
echo "VERDICT FAIL ($reason) log=$log"
exit 1

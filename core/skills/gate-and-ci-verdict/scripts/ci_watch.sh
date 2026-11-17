#!/usr/bin/env bash
# usage: ci_watch.sh <owner/repo> <sha> [poll_seconds=60] [appear_timeout_seconds=600] [overall_timeout_seconds=1800]
# Watches every GitHub Actions run whose head_sha is <sha> (never "the newest run": right after a push that
# can still be the previous one) until all complete, then prints per-job conclusion + duration and, if
# CI_SUMMARY_RE is set (e.g. 'suite\(s\):'), the matching log lines. Exit 0 = every run succeeded,
# 1 = some run failed/cancelled, 2 = no run appeared / gh unavailable / the gh api call failed ("GH_API_FAILED"), 3 = the overall deadline passed while a run
# was still queued or running ("CI UNCHECKED: timed out"; a queued run would otherwise be waited for forever).
set -uo pipefail
repo=${1:?owner/repo}; sha=${2:?sha}; poll=${3:-60}; appear=${4:-600}; overall=${5:-1800}
command -v gh >/dev/null || { echo "gh not installed: CI UNCHECKED"; exit 2; }
gh auth status >/dev/null 2>&1 || { echo "gh not authenticated (token expired?): CI UNCHECKED"; exit 2; }
full=$(git rev-parse "$sha" 2>/dev/null || echo "$sha")
start=$(date +%s); fails=0
errfile=$(mktemp); trap 'rm -f "$errfile"' EXIT
while :; do
  rows=$(gh api "repos/$repo/actions/runs?head_sha=$full&per_page=100" \
    --jq '.workflow_runs[] | [.id, .name, .status, (.conclusion // "-"), .created_at] | @tsv' 2>"$errfile")
  api_rc=$?
  # A failed API call (network, rate limit, token) is not "no run": report it and stop.
  if [ "$api_rc" -ne 0 ]; then
    fails=$((fails+1))
    [ "$fails" -ge 3 ] && { echo "GH_API_FAILED (exit $api_rc, $fails calls in a row): $(head -c 300 "$errfile") - CI UNCHECKED"; exit 2; }
    sleep "$poll"; continue
  fi
  fails=0
  now=$(date +%s); el=$(( (now - start) / 60 ))
  if [ $((now - start)) -gt "$overall" ] && { [ -z "$rows" ] || printf '%s\n' "$rows" | awk -F'\t' '$3 != "completed" {found=1} END {exit !found}'; }; then
    echo "CI UNCHECKED: timed out after ${overall}s with runs on ${full:0:8} not completed"; exit 3
  fi
  if [ -z "$rows" ]; then
    [ $((now - start)) -gt "$appear" ] && { echo "no run for $full after ${appear}s"; exit 2; }
    echo "[$el min] waiting for a run on ${full:0:8}..."; sleep "$poll"; continue
  fi
  if ! printf '%s\n' "$rows" | awk -F'\t' '$3 != "completed" {found=1} END {exit !found}'; then break; fi
  echo "[$el min] $(printf '%s\n' "$rows" | awk -F'\t' '{printf "%s=%s ", $2, $3}')"
  sleep "$poll"
done
bad=0
while IFS=$'\t' read -r id name status concl created; do
  echo "RUN $id '$name' conclusion=$concl"
  gh api "repos/$repo/actions/runs/$id/jobs" --jq '.jobs[] | "  JOB \(.name): \(.conclusion) (\(.started_at) -> \(.completed_at))"'
  if [ -n "${CI_SUMMARY_RE:-}" ]; then
    gh run view "$id" -R "$repo" --log 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | grep -E -- "$CI_SUMMARY_RE" | tail -n 5 | sed 's/^/  LOG /'
  fi
  [ "$concl" = success ] || bad=1
done <<< "$rows"
echo "elapsed $(( ($(date +%s) - start) / 60 )) min"
exit $bad

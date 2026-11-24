---
name: gate-and-ci-verdict
description: Use before saying tests, build or CI pass, are green or verified; before merge/push; when CI is red or suspiciously fast, or a test run hangs. Not for flakes (flake-triage).
---

# Gate and CI verdict

**A run is green only when it exited 0 AND logged no error marker AND finished inside its timeout AND actually ran the tests it was meant to run.** Exit code alone has lied in both directions: a null-dereference regression stayed "green" on CI for weeks because the runner printed a script error and still exited 0; a sweep reported "failed" because its last line was a `grep -c` that found zero matches.

REQUIRED BACKGROUND: `finish-checklist` (evidence before claims). This skill supplies what "evidence" means for test and CI runs.

**Adapter:** `adapters/<project>.md` holds the test commands, the error markers, the debug mode, the CI repo and summary line. Other skills (worktree-item-pipeline, flake-triage) read their test facts from this adapter. Without one, discover: the runner (package.json scripts, Makefile, CI yaml), how it reports failures, which strings mean "error" even at exit 0. A {{agents:project-profile}} found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## The verdict rule

The commands in this skill (`timeout`, `sed`, `${PIPESTATUS[0]}`, `verdict.sh`) are Git Bash; from a PowerShell shell run them through Git Bash (`heavy.mjs` without `--pwsh` does).

1. Run bounded and non-interactive: `timeout --kill-after=10 <limit> <cmd> < /dev/null > <log> 2>&1`. Without `< /dev/null` a debugger prompt waits forever; without `timeout` a hang never ends.
2. Strip ANSI colour codes before grepping (`sed 's/\x1b\[[0-9;]*m//g'`).
3. FAIL if any: exit code non-zero (124/137 = hung and killed: almost always an error inside an async path, not slowness), an error marker from the adapter, a "nothing matched / 0 tests ran" condition, fewer tests than expected.
4. Never judge by one pass string: runners print several formats (four different pass formats coexisted in one project).
5. Debug/strict modes (adapter, e.g. Godot `-d`, `NODE_OPTIONS=--trace-warnings`, `-Werror`) belong in the local gate, under timeout; they turn errors into hangs, so CI stays on the plain mode.

`scripts/verdict.sh` implements 1-3: `bash "{{agents:skills-dir}}/gate-and-ci-verdict/scripts/verdict.sh" -t 300 -e '^SCRIPT ERROR|debug>' -- <cmd...>` prints `VERDICT PASS|FAIL (<reason>) log=<path>` and exits 0/1 (the log defaults to `<temp>/logs`; `-l <file>` names it). A run that reports 0 tests fails, even with exit 0, unless `-z` allows it or another line reports a positive pass count (a package without tests next to packages that ran). Through the PC's job gate the order is `node <config dir>/scripts/heavy.mjs --cache -- bash "<skills dir>/gate-and-ci-verdict/scripts/verdict.sh" -t <seconds> -- <cmd...>`: `-t` must exceed the measured duration of `<cmd>`; exit 124 means read the log for an error first, then check whether the limit was too short.

### Shell traps that fake an exit code

| Trap | Effect | Use instead |
|---|---|---|
| `cmd \| tail; echo $?` | status of `tail` | `${PIPESTATUS[0]}` read immediately, or log to a file |
| `echo ...; echo exit=${PIPESTATUS[0]}` | an intervening command reset it | capture `rc=$?` on the next line |
| script ending `grep -c FAIL log` or `[ -n "$x" ] && echo` | exits 1 when nothing failed | end with an explicit `exit $rc` |
| CI step `shell: bash` | runs as `bash -e -o pipefail`: a loop stops at the first failing test | put loops in a script with its own `set -uo pipefail` and no `-e` (red runs once ended after 60 of 358 suites in 6 min) |
| selector or glob matching nothing | "0 failed" = green | treat an empty selection as an error |

Relation to `gated-ship`: gated-ship executes "check, then push, then look at CI"; this skill defines what counts as passing at each step and how to read a CI run. When both apply, follow gated-ship's flow with this verdict rule.

## Gate ladder, reading CI, writing runners and CI, common mistakes

Item, merge, phase and CI levels, how to read a CI run, runner and workflow rules and the mistakes table: `reference.md`. The CI level runs only with `ci=github-actions` (Settings in {{agents:instruction-file}}); with `ci=off` report "CI: off by setting". Find the CI run for the pushed SHA, never the newest row: `node "{{agents:skills-dir}}/gated-ship/scripts/ci-check.mjs" --repo <owner/name> --sha <sha> --timeout <minutes above the longest job>`. Judge by the log's summary line, the FAIL list and the job duration, not the badge. Never write "CI green" without a run id you read; no `gh` or token → "CI unchecked".

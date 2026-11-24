---
name: flake-triage
description: Use when a test or CI check passes sometimes and fails other times, or hangs, or someone proposes rerun-until-green, sleep, longer timeout or skip. Not for always-failing tests (debug-protocol).
---

# Flake triage

A "flake" is a hypothesis, not a diagnosis. Most of the reds called flakes in this project's history were real: a product bug that showed 1 run in 6, a test racing its own fixture, an ordering difference between operating systems. **"Passed on rerun" is never a fix**, and loosening an assertion, adding a delay or skipping a check is never the fix either.

REQUIRED BACKGROUND: `debug-protocol` (root cause before fixes). Test commands and verdict rule: `gate-and-ci-verdict` (its adapter). Project injectors and pins: `adapters/<project>.md`. `scripts/repeat_run.sh` kills its noise copies with their child processes when a run ends or the script gets Ctrl+C or TERM (a hard kill of the script itself leaves them to their own timeout, VERDICT_TIMEOUT + 40 s, which on Windows can miss a native grandchild such as node). A {{agents:project-profile}} found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

Repeat one test with `bash "{{agents:skills-dir}}/flake-triage/scripts/repeat_run.sh" <N> [-P <K>] -- <the one failing test or file>`, started through `heavy.mjs` (no `--cache`: a cached pass is not a rerun). {{agents:posix-script}}

## Triage

```
red -> hang/timeout? -> read the log for an error first
    -> rerun ALONE 3x
         all green       -> LOAD-ONLY candidate  -> reproduce under injected load (step 4)
         some red        -> REAL NONDETERMINISM  -> instrument (step 3)
         all red         -> run on main (detached worktree)
                               red on main  -> PRE-EXISTING (record; fix as its own item)
                               green on main -> REGRESSION of this change (fix at root)
    -> red only on CI/other OS with a different but plausible result -> PLATFORM ORDER/PRECISION (step 5)
    -> red only after N runs -> STATE RATCHET (shared state survives between runs)
```

1. **Hang first.** A timeout (exit 124) is almost always an error inside an async path that never resumes, not a slow machine. Read the log for error markers before rerunning anything.
2. **Rerun alone 3x**, same mode as the red (debug-mode flakes and plain-mode flakes are different suites). Record suite + mode + results.
3. **Instrument, don't guess.** Compare cheap counters between a passing and a failing log (frames elapsed, items spawned, retries); probe the whole population, not one sample (`bots=12 with_target=12 target_visible=0` found an AI bug a timing theory missed); A/B against the unmodified file before blaming your change (an A/B proves a count is OLD, never that it is HARMLESS: an "old" exit-leak count was a real reference cycle). A warning that names its cause ("may be off-navmesh") is a diagnosis to check: compare the numbers it prints with the code that decided to print them, and make surviving warnings print the measured quantity. If the first fix does not change the symptom, stop stacking guesses and take a new measurement.
4. **Reproduce load-only failures deterministically** with the project's load injector (adapter) or by running the suite under the same parallelism that failed. A fix is proven only under the same reproduction.
5. **Platform differences:** directory listings are sorted on Windows/NTFS and arbitrary on Linux CI; floating-point and physics edge cases differ; compare the values drawn in the CI log with a local run of the same seed.

## Root causes and their fixes

| Cause | Signature | Fix |
|---|---|---|
| Waiting a fixed number of frames/ticks/ms, then reading once | fails under load or on slower CI runners | poll the condition with a cap, stop when true ("right target, right setup, just not yet true") |
| Two clocks: wall-clock deadline vs engine/game time | passes on a quiet machine, fails loaded | measure and wait in the system's own time or on its own state |
| Unseeded or global randomness, weather, time of day, ambient spawns | rare different outcome | seeded streams; pin weather/time; hold ambient spawners for the test |
| Unsorted directory scan feeding a seeded pick, list or save | green locally, red on CI with a plausible different value | sort every scan that feeds an ordered structure; guard it with a test |
| Shared on-disk state between runs or parallel copies (save files, temp dirs, ports, DB rows) | fails after N runs or when two sweeps overlap | per-test isolated state, reset at start; one sweep per suite set; per-test locks |
| Physics/space not settled; destroyed objects still present for a frame | rays report clear, leftover colliders hit | wait for real physics frames / the object's removal before asserting |
| Child process prints nothing under heavy load | empty capture, never a wrong one | relaunch on empty capture only; count attempts as evidence |
| Test passes only because of a bug, or asserts a proxy | goes red when a real fix lands | A/B the fix, ask what the test needed the old behaviour for; assert the real invariant |
| Test runner itself never launched (exit 127, empty log) | harness flake under load | treat as infrastructure: rerun is evidence, but cap parallelism |

Tests that depend on the bug, and proxy guards:
- Ask "what would change this assertion for a reason that is not a bug?": a hard-coded count, a duplicated list or an implied flag smells. Derive the expected value from the production source; for a planner, assert on the plan it outputs, not on one action's validity. Watch for tautologies (`check("...", true)`).
- A test branch that gets its setup by omission silently inverts when a default changes: state both branches. Long end-to-end tests assert liveness at the end; one that keeps its subject alive on purpose (god mode) says so.
- A convention copy-pasted instead of inherited is audited by enumerating what SHOULD hold it, not by reading the files that do; release an acquisition (pause, lock) on teardown, not only in the dismiss handler.
- Reports, briefs and review findings are snapshots: verify each premise at HEAD (`git log -S`), say plainly when it does not reproduce, and still fix the real residue.

## Proof standard

- A flake fix needs: root cause written in the commit message; **10 runs alone (each mode that failed) + 3 runs under the load that failed** of the one failing test or file (never the whole suite for each run; run the whole suite once at the end), all green; for CI-only causes, two green CI runs (one green run after a flake fix is weak evidence).
- One commit per suite; never mix a flake fix with a feature.
- Prove the test still has teeth: reintroduce the defect (or the old wait) and watch it go red.
- Unresolved: no silent quarantine. Leave the suspected mechanism and the repro recipe next to the assertion, record it in the ledger's "Flakes to sweep" list, and file an item.

## Inside a merge pipeline

Integrators rerun a red test alone once: green -> record as a load flake and continue; red -> main A/B -> pre-existing (record, don't fix in this item) or regression (fix). The coordinator sweeps the recorded flakes later with this skill; a flake list that only grows means CPU is oversubscribed (see `usage-pacing-and-stable-stop`).

## Common mistakes

| Mistake | Fix |
|---|---|
| Rerun until green, move on | classify, then fix the mechanism |
| Raising a timeout | find what it waits for; poll that |
| "Timing flake" without a measurement | counters across pass/fail logs first |
| Debugging a CI-only red locally only | compare drawn values/order with CI's log |
| Calling it "unfixable" | a 1-in-6 failure is a bug with a low trigger rate |

---
name: wired-one-end-hunter
description: Use when a feature is reported done and tests are green but nothing happens in real use; to audit for unlistened signals, never-read config keys, unreachable classes. Not for lint.
---

# Wired-one-end hunter

The most expensive defect class in a mature codebase is a system that is **built and tested but connected on one end only**: a producer nobody consumes, a consumer nobody feeds, a key written but never read, content no code path reaches. Every suite stays green because each test calls the consumer directly, joins the group itself, or asserts a hard-coded count. In one project this was the dominant class: 179 of 180 tech effects had no reader, 47 of 153 signals were never connected, a class's signature ability had zero consumers, enemy hacking had no caller at all.

**Adapter:** `adapters/<project>.md` lists the channel types, scan presets, test locations, existing static auditors and allowlists. Without one, build the channel inventory below from the code. A {{agents:project-profile}} found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## 1. Inventory the channels

| Channel | Producer side | Consumer side |
|---|---|---|
| Signals / events / message bus | emit, dispatch, publish | connect, listen, subscribe |
| Groups / tags / registries | add to group, register, tag | query group, lookup, iterate registry |
| Data fields (resources, JSON, DB columns, CMS fields) | authored/written | read by code that changes behaviour |
| Keys (save data, settings, metadata, feature flags, env vars) | set/write | get/read |
| Content ids (items, abilities, routes, templates) | referenced in data | resolved by a registry/loader |
| Entry points (actions, commands, endpoints, menu items, abilities) | defined | reachable from real input or a real caller |

## 2. Find one-ended candidates

- Read the feature's existing tests first: do they drive the real producer, or call the consumer / join the group / emit the signal themselves? Say which, with the line.
- `python -I -X utf8 "{{agents:skills-dir}}/wired-one-end-hunter/scripts/pair_scan.py" --root <repo> --preset <name>` (script `scripts/pair_scan.py`; `--src`, `--tests`, `--skip-dir` and `--include-dir` scope it: its header lists the forms) pairs producers with consumers per key and flags `PRODUCED-NOT-CONSUMED`, `CONSUMED-NOT-PRODUCED`, `TEST-ONLY-*`, `DECLARED-ONLY`. Presets: `godot-signals`, `godot-groups`, `js-events`; custom pairs with `--produce/--consume` regexes. It is a heuristic finder: runtime-built keys, reflection and data-driven dispatch give false positives.
- For each designed entry point, grep for a **non-test** caller. A caller that exists only under `tests/` counts as no caller.
- For each data field, find the line that reads it and changes behaviour; a field read only by a display or a debug dump is display-only, so **sweep every exported field of that resource** (one report of 4 display-only fields was really 6).
- Confirm every candidate by reading the code. Then classify: wire it, delete it (dead and unreachable, and no design doc or later package names the behaviour; git history keeps it), or file it as a task.

## 3. Prove it with the right test

- The red test drives the **real producer into the real consumer** and reads what the user would see or hold: boot the real scene/page/zone, fire the real input, assert the outcome. A test that calls the consumer directly, joins the group itself, emits the signal itself, or asserts a hard-coded list where code decides, proves nothing.
- Prove teeth: A/B the fix (save your fix with `git diff > <temp>/fix.patch`, revert it with the {{agents:wired-one-end-hunter-1}} tool, watch the test go red, re-apply the patch; `git stash` and restore are blocked, and only your own edits are touched). Long end-to-end tests get a liveness assertion (the scenario actually ran).
- If a fix turns other tests red, first ask whether they passed only because of the bug (an "unarmed victim" test was unarmed only because NPC weapons were never assigned). Do not revert the fix or weaken those tests: rewrite them to the real invariant.

## 4. Arming a dormant system: checklist

Before switching on something that was authored but never reached (each item cost a real defect when skipped):
1. **Both ends:** its input data exists and is valid; each of its outputs has a consumer.
2. **Disabled/broken-state gates:** siblings honour "destroyed / disabled / EMP'd / out of stock" (destroyed ATMs kept paying; disabled terminals kept working).
3. **Repeatable-reward printers:** one-shot, cooldown or cost per id; travel/reload must not reset it.
4. **Attribution:** who caused the effect is recorded before the effect resolves (kills credited nobody when the tag was written after the damage).
5. **Phantom ids:** every referenced id resolves; permissive consumers that ignore unknown ids hide typos.
6. **Latch lifetime vs reward lifetime:** a "done" flag must live at least as long as the reward it guards (per run, per save, per session); fix both the save end and the reset end.
7. **One real instance fires** in the running product, not only in a test fixture.

Arming one dead thing exposes the next one: budget for it, and file the gap as a task before arming it inside an unrelated cleanup.

## 5. Keep it from coming back

- A static auditor in the test suite (signals, groups, registry ids) with an **allowlist of today's one-ended items**; the item that wires something deletes its allowlist line, so the list only shrinks.
- After adding a collider, listener or interceptor to many actors, re-audit everything that queries that channel by default (a new interaction collider on every NPC broke every default-mask line-of-sight ray).

## Common mistakes

| Mistake | Fix |
|---|---|
| "Suite green, so it works in play" | real producer -> real consumer test |
| Trusting the scan output | read each candidate; scans are heuristics |
| Deleting a "dead" class a design doc still promises | check docs/plans first; route to the owning package |
| Arming without the checklist | the 7 checks, one real in-world fire |
| Allowlist that grows | wiring an item removes its line; new entries need a reason |

---
name: dependency-upgrades
description: "Upgrade a project's outdated packages safely, one package or one coupled group at a time, with build and tests after each. Use when asked to update, upgrade or bump dependencies."
---

Every build, test and tool run below is a heavy job: `node {{agents:config-dir}}/scripts/heavy.mjs -- <cmd>`. Output goes to
`<temp>/dependency-upgrades/`, never into the repo.

1. Plan: `node "{{agents:dependency-upgrades-1}}/../optimize-performance/scripts/plan.mjs" <project folder> --roles outdated,tests`.
   "install now" → run it (skill fresh-pc-setup, `-DryRun` first). "only after the user agrees" → ask-first ({{agents:instruction-file}}), one batched question.
   Upgrading packages is an install: ask first as `{{agents:config-dir}}/{{agents:instruction-file}}` says.
2. Baseline: tests (and the build) must pass before the first upgrade. Run the outdated command and write the list
   (package, current, wanted, latest) to `<temp>/dependency-upgrades/outdated.md`.
3. Order: security fixes first, then patch and minor versions, then majors. One package, or one tightly coupled group
   (a framework and its plugins), per change.
4. Major version: read its changelog and migration notes first; plan the code changes they require.
5. Upgrade with the package manager the lockfile names (`package-lock.json` → npm, `pnpm-lock.yaml` → pnpm,
   `uv.lock` → uv, NuGet through `dotnet`). The manager regenerates the lockfile; never edit it by hand and never
   create a second one.
6. Build and run the tests (read the tech guides the plan prints before changing code). Green → commit that upgrade
   alone. Red → fix the code for the new version or revert the upgrade; never leave one half-done.
7. Rerun the outdated command. Report: upgraded (old to new), skipped or reverted with the reason, what remains
   outdated.

Rules: no unrelated changes in an upgrade commit; a deprecated or abandoned package is reported, not silently replaced.

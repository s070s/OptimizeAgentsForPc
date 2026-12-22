---
name: fresh-pc-setup
description: "Install or repair the Windows toolkit: winget packages, mise runtimes, PSScriptAnalyzer, profiles, git config. Use when a Toolkit tool is missing."
---

Run from a normal terminal (setup.ps1 refuses to run inside a packaged desktop app such as the Claude desktop app): `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{{agents:fresh-pc-setup-1}}/scripts/setup.ps1"`; `-DryRun` first; always the essentials; no `-Only` = plus the optional items this PC chose (`pc-profile.json`; none recorded → essentials only); `-Only <group or id,…>` = plus those groups or tools and the runtimes they need (groups, ids, tiers in `inventory.json`, e.g. `-Only chrome` for Lighthouse, `-Only dotnet` for C#, `-Only cargo-deny`). Every step skips what is already there. `kind: reference` items are printed on one "by hand" line (ids; the reasons are in `inventory.json`, or run with `-Verbose`), never installed. Interactive sign-ins (`gh auth login`) → "Steps only I can do".
  - winget: id rejected → `winget search <name>`; exit -1978334967 = installed, restart Windows to finish. Lighthouse needs Chrome (`chrome` item) and is not installed: it runs as `npx -y lighthouse@13.6.0` on demand (mise's npm backend refuses it with a trust-policy error, 2026-10-31).
  - mise shims go on the user PATH so every shell, task and MCP resolves pinned runtimes without hooks; a tool's `needs` installs first; after any later `npm i -g`: `mise reshim`.
  - Shell profiles: mise and direnv lines run only when the tool is found; the PowerShell profile's first one adds the saved PATH entries a window started without. Lines older versions wrote are replaced in place; your own form of a hook stays.
  - Runtimes with an LTS line (`versionLine` items: node, jdk, openjdk21, dotnet-sdk) install at the newest LTS the vendor feed names (Adoptium, .NET releases-index), or the newest release with `-RuntimeVersion Latest`; without it, pc-profile.json's choice, else LTS. A feed that does not answer in 15 s → the pinned package, said so.
  - `release-zip` item (Ghidra): bump `version`, `url`, `sha256` and `folder` together for a new release; older folders stay.
  - MCP: {{agents:fresh-pc-setup-2}} server is a process in every session and its tool definitions cost context every turn){{agents:fresh-pc-setup-3}} in a project that needs {{agents:fresh-pc-setup-4}}.

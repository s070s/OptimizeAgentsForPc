---
name: repomix
description: "Pack repository context with repomix for an agent or for rg. Use when whole-module context is needed outside the main session."
---

  - Pack context (repomix): `repomix --style xml --compress --include '<globs>' -o <temp>/repomix.xml` (`--remove-comments`; `--remote owner/repo` to study a dependency; `--token-count-tree 100` to size dirs before reading); never Read the pack in the main session — hand its path to an agent or `rg` it; temp only, never committed; secret scan stays on.

---
name: re-native
description: "RE: native PE/ELF/Mach-O code via headless Ghidra."
---

# Reverse engineering: native code

Scope, guardrails and evidence rules: skill `re-start`.

## MCP first, export otherwise
When GhidraMCP (`ghidra-mcp`) is connected, use its tools for listing, decompiling and cross-references; otherwise use the headless export below. Its rename and comment tools change the open Ghidra project: work on a copy and keep the rename table in `FINDINGS.md` as well. Setup, the per-target headless server command, the optional `rea` server and their caveats: `re-start/tools.md`.

## Export, then read slices
1. Ghidra headless export (setup and commands: `references/ghidra-headless.md`): `"<ghidra>/support/analyzeHeadless.bat" "<temp>/re/<target>/ghidra" proj -import "<target>" -scriptPath "{{agents:skills-dir}}/re-native/scripts" -postScript DecompileExport.java "<temp>/re/<target>/decompiled.c"` writes all decompiled functions plus a program map (entry points, imports, exports, strings) to one text file.
2. Read the map first, then search the export with `rg` and read single functions; never load the whole file.
3. Start from what the requirements need: entry points, imports that name the behaviour (file, network, registry, UI), strings tied to features, exported functions of libraries.
4. Keep a rename table in `FINDINGS.md` (address, Ghidra name, meaning, evidence) so later reads use the meaning.
5. Rizin (`rizin -q -c "<commands>" <file>`) answers quick questions without a project: sections, imports, one function's disassembly.

## Two roles
Split the work: a reverser proposes what a function does; a checker confirms each claim against the export (callers, callees, constants, strings) before it becomes a finding. A claim the checker cannot tie to tool output stays `inferred`.

## Versions
Two builds of the same program: diff exports (`rz-diff`, or a text diff of the two exports) and record changed behaviour, not changed bytes.

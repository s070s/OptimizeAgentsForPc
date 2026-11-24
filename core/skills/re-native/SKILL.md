---
name: re-native
description: "RE: native PE/ELF/Mach-O code via headless Ghidra."
---

# Reverse engineering: native code

Scope, guardrails and evidence rules: skill `re-start`.

## MCP first, export otherwise
When GhidraMCP (`ghidra-mcp`) is connected, use its tools for listing, decompiling and cross-references; otherwise use the headless export below. Caveats: its plugin port 8080 has no login (loopback only), and its rename and comment tools change the open Ghidra project (work on a copy; keep the rename table in `FINDINGS.md` as well). The extension is built for Ghidra 12.1.4 exactly.
Headless mode needs one binary per launch, so it is a per-target command, not a global entry (set `GHIDRA_INSTALL_DIR`): `uvx --python 3.13 --from "ghidra-mcp[headless] @ git+https://github.com/LaurieWired/GhidraMCP@1e980252087b2479a21b9ca6d82d5829538651a7" ghidra-mcp --headless --binary <path>`.
The `rea` server (`rea-agents@6.10.1`) is optional too: its code-running tools (Rizin commands, Frida, gdb, adb, Docker) need the client's approval; first start downloads about 42 MB plus a Frida binary; never `--http`, never `rea setup` (it rewrites about 43 client configs and installs a skill into another client's skills folder). `REA_MCP_TOOL_FAMILIES` is not set in the shipped entries (family names unverified); `NO_UPDATE_NOTIFIER=1` is.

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

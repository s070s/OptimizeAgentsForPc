# Reverse-engineering tools

All free. "toolkit" = the optional inventory group `reverse-engineering` of skill `fresh-pc-setup` (installs only when chosen); "manual" = download by hand, outside the repo. Ask before installing anything. Winget ids verified 2026-11-16.

| Tool | Use | Runs as | Install |
|---|---|---|---|
| Python scripts of `re-triage`, `re-native` | triage, app metadata, endpoints, Ghidra export | CLI | in the skills; need `uv` (toolkit essential) |
| Detect It Easy (`diec`) | packer and compiler detection | CLI, GUI | toolkit: `horsicq.DIE-engine` |
| OpenJDK 21 | Java runtime for Ghidra, jadx, apktool | - | toolkit: `Microsoft.OpenJDK.21` |
| Ghidra | decompiler (headless export) | CLI, GUI | manual: release zip from github.com/NationalSecurityAgency/ghidra |
| Rizin (`rizin`, `rz-diff`) | quick disassembly, binary diff | CLI | toolkit: `Rizin.Rizin` |
| x64dbg | Windows debugger | GUI | toolkit: `x64dbg.x64dbg` |
| ILSpy, `ilspycmd` | .NET decompiler | GUI, CLI | toolkit: `icsharpcode.ILSpy`; CLI `dotnet tool install -g ilspycmd` |
| jadx | Java and Android decompiler | CLI, GUI | toolkit: `Skylot.jadx` |
| apktool | Android resources and manifest | CLI | manual: apktool.org |
| WABT (`wasm2wat`) | WebAssembly to text | CLI | manual: github.com/WebAssembly/wabt |
| ImHex | hex editor, format patterns | GUI | toolkit: `WerWolv.ImHex` |
| 7-Zip | archives and installers | CLI | toolkit: `7zip.7zip` |
| binwalk | firmware image scan and extraction | CLI | manual: release build from github.com/ReFirmLabs/binwalk (see its README) |
| Process Monitor | file, registry, process activity | GUI | toolkit: `Microsoft.Sysinternals.ProcessMonitor` |
| frida-tools | runtime function tracing | CLI | toolkit: `pipx:frida-tools` (mise) |
| mitmproxy | HTTP(S) traffic | CLI, web UI | toolkit: `mitmproxy.mitmproxy` |
| Wireshark, tshark | packet capture | CLI, GUI | toolkit: `WiresharkFoundation.Wireshark` (Npcap by hand) |
| Il2CppDumper | Unity IL2CPP names | CLI | toolkit: `Perfare.Il2CppDumper` |
| Cpp2IL | Unity IL2CPP, alternative | CLI | manual: github.com/SamboyCoding/Cpp2IL |
| AssetRipper | Unity assets | GUI, web UI | toolkit: `AssetRipper.AssetRipper` |
| GDRE Tools | Godot projects | CLI, GUI | toolkit: `GDRETools.gdsdecomp` |

MCP servers for Ghidra or other RE tools exist; this set does not install any. Prefer the headless scripts above; add an MCP server only when the owner asks, after reading its source.

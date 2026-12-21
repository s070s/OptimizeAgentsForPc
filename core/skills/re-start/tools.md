# Reverse-engineering tools

All free. "toolkit" = the optional inventory group `reverse-engineering` of skill `fresh-pc-setup`; install the whole group with `install.ps1 -Set Pick -Optional reverse-engineering` (or `setup.ps1 -Only reverse-engineering`, one tool: `-Only <id>`), it brings the runtimes the tools need (OpenJDK 21, .NET SDK, uv). "by hand" = not installable by the toolkit: download outside the repo. Ask before installing anything. Package ids verified 2026-11-24 (`winget show`, `mise ls-remote`).

| Tool | Use | Runs as | Install |
|---|---|---|---|
| Python scripts of `re-triage`, `re-native` | triage, app metadata, endpoints, Ghidra export | CLI | in the skills; need `uv` (toolkit essential) |
| Detect It Easy (`diec`) | packer and compiler detection | CLI, GUI | toolkit: `horsicq.DIE-engine` |
| OpenJDK (LTS, 21 or later) | Java runtime for Ghidra, jadx, apktool | - | toolkit item `openjdk21`: the newest Microsoft OpenJDK LTS |
| Ghidra | decompiler (headless export) | CLI, GUI | toolkit: pinned release zip, SHA-256 checked, unpacked to `%LOCALAPPDATA%\Programs\ghidra\ghidra_<version>_PUBLIC`; sets `GHIDRA_INSTALL_DIR` (`check_tools.py` reads it; open a new shell after the install) |
| Rizin (`rizin`, `rz-diff`) | quick disassembly, binary diff | CLI | toolkit: `Rizin.Rizin` |
| x64dbg | Windows debugger | GUI | toolkit: `x64dbg.x64dbg` |
| ILSpy | .NET decompiler | GUI | toolkit: `icsharpcode.ILSpy` |
| `ilspycmd` | .NET decompiler | CLI | toolkit: `dotnet:ilspycmd` (mise; needs the .NET SDK) |
| jadx | Java and Android decompiler | CLI, GUI | toolkit: `Skylot.jadx` |
| apktool | Android resources and manifest | CLI | by hand: the release is a bare `apktool.jar` (apktool.org), run `java -jar apktool.jar` |
| WABT (`wasm2wat`, `wasm-objdump`, `wasm-decompile`) | WebAssembly to text | CLI | toolkit: `github:WebAssembly/wabt` (mise) |
| ImHex | hex editor, format patterns | GUI | toolkit: `WerWolv.ImHex` |
| 7-Zip | archives and installers | CLI | toolkit: `7zip.7zip` |
| binwalk | firmware image scan and extraction | CLI | by hand: v3 (Rust) has no Windows build or package; use WSL (`cargo install binwalk`), or 7-Zip and ImHex on Windows |
| QEMU | run foreign-architecture binaries, boot firmware | CLI | toolkit: `SoftwareFreedomConservancy.QEMU` (add its folder to PATH by hand) |
| PCSX2 | PlayStation 2 emulator with debugger | GUI | toolkit: `PCSX2Team.PCSX2` |
| DOSBox-X | DOS and early Windows emulator with debugger | GUI | toolkit: `joncampbell123.DOSBox-X` |
| Process Monitor | file, registry, process activity | GUI | toolkit: `Microsoft.Sysinternals.ProcessMonitor` |
| frida-tools | runtime function tracing | CLI | toolkit: `pipx:frida-tools` (mise) |
| mitmproxy | HTTP(S) traffic | CLI, web UI | toolkit: `mitmproxy.mitmproxy` |
| Wireshark, tshark | packet capture | CLI, GUI | toolkit: `WiresharkFoundation.Wireshark` (Npcap by hand) |
| Il2CppDumper | Unity IL2CPP names | CLI | toolkit: `Perfare.Il2CppDumper` |
| Cpp2IL | Unity IL2CPP, alternative | CLI | by hand: the pre-release `Cpp2IL-2022.1.0-pre-release.21-Windows.exe` from github.com/SamboyCoding/Cpp2IL/releases (the mise package is too old) |
| AssetRipper | Unity assets | GUI, web UI | toolkit: `AssetRipper.AssetRipper` |
| GDRE Tools | Godot projects | CLI, GUI | toolkit: `GDRETools.gdsdecomp` |
| UndertaleModTool | GameMaker `data.win` | GUI, CLI | by hand: release zip from github.com/UnderminersTeam/UndertaleModTool/releases |
| unrpa, unrpyc | Ren'Py archives (`.rpa`) and compiled scripts (`.rpyc`) | CLI | by hand: `uv run --no-project --with unrpa python -I -m unrpa ...`, unrpyc from github.com/CensoredUsername/unrpyc |
| blutter | Flutter `libapp.so` Dart snapshot | CLI | by hand: github.com/worawit/blutter (needs a C++ build toolchain) |

Console emulators with debuggers (Mesen, mGBA, DuckStation, melonDS, ares, BlastEm and others named in `re-game/references/consoles.md`) are by hand: download each from its project page, outside the repo; ask first.

Python libraries (capstone, unicorn, pefile, lief, angr, z3, yara) are not installed: use them per run with `uv run --no-project --with capstone --with pefile python -I script.py` (any `--with <pip name>`; `check_tools.py` shows which are importable in its own environment).

Two optional MCP servers, disabled by default (toolkit group `reverse-engineering`; a project turns one on). Where the client config holds no disabled entry for one, add it with the client's own command from skill `fresh-pc-setup`.
- `ghidra-mcp` (GhidraMCP, pinned git commit): needs Ghidra 12.1.4 exactly, the extension zip installed by the owner and the plugin enabled; its plugin port 8080 has no login (loopback only); its rename and comment tools change the open project. Headless mode takes one binary per launch, so it is a per-target command, not a global entry (set `GHIDRA_INSTALL_DIR`): `uvx --python 3.13 --from "ghidra-mcp[headless] @ git+https://github.com/LaurieWired/GhidraMCP@1e980252087b2479a21b9ca6d82d5829538651a7" ghidra-mcp --headless --binary <path>`.
- `rea` (`rea-agents@6.10.1`): its code-running tools (Rizin commands, Frida, gdb, adb, Docker) need the client's approval; the first start downloads about 42 MB plus a Frida binary; never `--http`, never `rea setup` (it rewrites about 43 client configs and installs a skill into another client's skills folder). `REA_MCP_TOOL_FAMILIES` is not set in the shipped entries (family names unverified); `NO_UPDATE_NOTIFIER=1` is.

Prefer the headless scripts above when no server is connected.

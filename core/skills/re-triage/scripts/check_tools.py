#!/usr/bin/env python3
# Copyright 2026 reverse-engineering skill contributors
# (https://github.com/EncidXVII/claude-reverse-engineering-skill). Licensed under the Apache
# License, Version 2.0; the full text is in docs/THIRD-PARTY-NOTICES.md of OptimizeAgentsForPc.
# Modified for OptimizeAgentsForPc, 2026-11-16: install hints name the toolkit's
# reverse-engineering group (winget ids) on Windows, the malware task is left out (Detect It Easy
# moved to triage), runs isolated under uv, stdout is written as UTF-8 on Windows consoles.
"""Report which reverse-engineering tools are installed, grouped by task.

The point is to pick tools that actually exist on this machine before planning a
workflow, and to show the one install command for anything missing that the
current target needs. Stdlib only; runs anywhere Python 3.8+ does. It only looks
up programs on PATH and runs `java -version`; it never touches a target.

Run under `uv run --no-project python -I`, the Python libraries column reports
that throwaway environment, not packages installed with `pip install --user`.

Usage:
    uv run --no-project python -I check_tools.py                 # one line per task
    uv run --no-project python -I check_tools.py --task android  # one task, with install hints
    uv run --no-project python -I check_tools.py --json          # machine-readable
    uv run --no-project python -I check_tools.py --have          # just the names that are present
    uv run --no-project python -I check_tools.py --all           # also the macOS/Linux-only tools on Windows

Tasks: triage, native, debug, android, ios, dotnet, java, js, wasm, dynamic,
       network, firmware, emulation, diffing
"""
from __future__ import annotations

import argparse
import glob
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys

# Python libraries agents commonly script against: (import name, pip name, use).
PY_LIBS = [
    ("frida", "frida", "Frida bindings for scripted hooking"),
    ("capstone", "capstone", "disassemble byte ranges from Python"),
    ("lief", "lief", "parse/modify ELF, PE, Mach-O"),
    ("pefile", "pefile", "PE parsing"),
    ("elftools", "pyelftools", "ELF/DWARF parsing"),
    ("rzpipe", "rzpipe", "script rizin from Python"),
    ("r2pipe", "r2pipe", "script radare2 from Python"),
    ("angr", "angr", "symbolic execution"),
    ("unicorn", "unicorn", "CPU emulation of code snippets"),
    ("z3", "z3-solver", "constraint solving (CTF input checks)"),
    ("yara", "yara-python", "YARA rule matching"),
]


def java_version():
    """Return the JVM's major version (e.g. 21), or None when java isn't usable."""
    if not shutil.which("java"):
        return None
    try:
        p = subprocess.run(["java", "-version"], capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return None
    m = re.search(r'version "(\d+)(?:\.(\d+))?', p.stderr + p.stdout)
    if not m:
        return None
    major = int(m.group(1))
    return int(m.group(2)) if major == 1 and m.group(2) else major  # "1.8" -> 8


def python_libs():
    return {name: importlib.util.find_spec(name) is not None for name, _pip, _use in PY_LIBS}

# name -> (what it's for, install hint[, alternative executable names]). Hints are
# deliberately short; versions move, so when one looks wrong, check the tool's site
# rather than trusting this. The entry counts as present if any of the names is found.
TOOLS = {
    # triage / basics
    "file":      ("triage: identify file type", "apt install file / preinstalled on macOS/Linux"),
    "xxd":       ("triage: hex dump", "part of vim-common / busybox"),
    "strings":   ("triage: extract strings", "binutils (apt install binutils)"),
    # native disassembly / decompilation
    "ghidra":    ("native: decompiler+disassembler (GUI)", "toolkit group reverse-engineering (install.ps1 -Optional reverse-engineering, or setup.ps1 -Only ghidra; needs JDK 21)"),
    "analyzeHeadless": ("native: Ghidra headless (scripting/batch)", "ships in Ghidra support/ ; found via GHIDRA_INSTALL_DIR or --ghidra-dir"),
    "pyghidraRun": ("native: Ghidra with CPython 3 (PyGhidra)", "ships in Ghidra 12+ ; run once to install the Python module"),
    "rizin":     ("native: CLI disasm engine (scriptable)", "toolkit group reverse-engineering (winget Rizin.Rizin) / apt install rizin"),
    "r2":        ("native: radare2 CLI", "github.com/radareorg/radare2 (sys/install.sh)"),
    "cutter":    ("native: rizin GUI", "download from cutter.re"),
    "objdump":   ("native: disassemble (binutils)", "apt install binutils"),
    "readelf":   ("native: ELF headers/sections", "apt install binutils"),
    "nm":        ("native: symbol table", "apt install binutils"),
    "c++filt":   ("native: demangle C++ names", "apt install binutils"),
    "dumpbin":   ("native: PE headers/imports (MSVC)", "ships with Visual Studio / Build Tools"),
    "otool":     ("native/macho: headers, libs, disasm", "Xcode command line tools"),
    "lipo":      ("native/macho: split fat binaries", "Xcode command line tools"),
    # debuggers
    "gdb":       ("debug: Linux debugger (add GEF/pwndbg)", "apt install gdb ; then install GEF or pwndbg"),
    "lldb":      ("debug: LLVM debugger (macOS/Linux)", "Xcode CLT / apt install lldb"),
    "x64dbg":    ("debug: Windows user-mode debugger", "toolkit group reverse-engineering (winget x64dbg.x64dbg)"),
    "windbg":    ("debug: Windows kernel/crash dumps", "Windows SDK / Store"),
    # android
    "jadx":      ("android/java: DEX/JAR -> Java (CLI)", "toolkit group reverse-engineering (winget Skylot.jadx) / github.com/skylot/jadx"),
    "jadx-gui":  ("android/java: DEX/JAR -> Java (GUI)", "toolkit group reverse-engineering (winget Skylot.jadx)"),
    "apktool":   ("android: decode resources + smali", "apktool.org (bare jar: java -jar apktool.jar; not in the toolkit as a launcher) / brew install apktool"),
    "baksmali":  ("android: DEX -> smali", "github.com/google/smali"),
    "bundletool": ("android: AAB -> installable APKs", "github.com/google/bundletool"),
    "adb":       ("android: device bridge (dynamic)", "Android platform-tools"),
    # ios / apple
    "class-dump": ("ios: Obj-C class/method headers", "github.com/nygard/class-dump (or a maintained fork)"),
    "plutil":    ("ios: inspect Info.plist", "preinstalled on macOS"),
    "codesign":  ("ios: entitlements / signature", "preinstalled on macOS"),
    # .NET
    "ilspycmd":  (".net: decompile to C# (CLI)", "toolkit group reverse-engineering (mise use -g dotnet:ilspycmd; needs the .NET SDK)"),
    "dotnet":    (".net: SDK (ildasm/monodis helpers)", "dotnet.microsoft.com"),
    "monodis":   (".net: Mono IL disassembler", "apt install mono-devel"),
    # java
    "cfr":       ("java: decompiler", "download cfr.jar from benf.org/other/cfr"),
    "procyon":   ("java: decompiler", "github.com/mstrobel/procyon"),
    "javap":     ("java: official bytecode disassembler", "ships with the JDK"),
    # js / wasm
    "node":      ("js: run/inspect bundles, npx tools", "nodejs.org"),
    "npx":       ("js: run @electron/asar, prettier, etc.", "ships with Node.js"),
    "wasm2wat":  ("wasm: bytecode -> text (wabt)", "toolkit group reverse-engineering (mise use -g github:WebAssembly/wabt) / apt install wabt"),
    "wasm-objdump": ("wasm: sections/imports/exports", "toolkit group reverse-engineering (github:WebAssembly/wabt) / apt install wabt"),
    "wasm-decompile": ("wasm: higher-level pseudocode", "toolkit group reverse-engineering (github:WebAssembly/wabt) / apt install wabt"),
    # dynamic instrumentation
    "frida":     ("dynamic: hook native/Android/iOS (CLI)", "toolkit group reverse-engineering (mise use -g pipx:frida-tools)"),
    "frida-trace": ("dynamic: auto-hook matching functions", "toolkit group reverse-engineering (mise use -g pipx:frida-tools)"),
    "objection": ("dynamic: Frida recipes for mobile", "pip install objection"),
    "strace":    ("dynamic: trace syscalls (Linux)", "apt install strace"),
    "ltrace":    ("dynamic: trace library calls (Linux)", "apt install ltrace"),
    "dtruss":    ("dynamic: trace syscalls (macOS)", "preinstalled (needs SIP considerations)"),
    # network
    "mitmproxy": ("network: TLS intercepting proxy (scriptable)", "toolkit group reverse-engineering (winget mitmproxy.mitmproxy)"),
    "mitmweb":   ("network: mitmproxy web UI", "toolkit group reverse-engineering (winget mitmproxy.mitmproxy)"),
    "wireshark": ("network: packet capture/analysis", "toolkit group reverse-engineering (winget WiresharkFoundation.Wireshark)"),
    "tshark":    ("network: Wireshark CLI", "ships with Wireshark (winget WiresharkFoundation.Wireshark) / apt install tshark"),
    "grpcurl":   ("network: call/enumerate gRPC", "github.com/fullstorydev/grpcurl"),
    "curl":      ("network: replay requests", "preinstalled nearly everywhere"),
    # firmware
    "binwalk":   ("firmware: carve/extract (v3 = Rust)", "no Windows build (toolkit lists it by hand): WSL cargo install binwalk / apt install binwalk3"),
    "unblob":    ("firmware: robust extractor", "pip install unblob (needs extractors)"),
    "unsquashfs": ("firmware: extract SquashFS", "apt install squashfs-tools"),
    "7z":        ("firmware/archives: many formats", "toolkit group reverse-engineering (winget 7zip.7zip) / apt install p7zip-full"),
    # game / Flutter tools (by hand)
    "UndertaleModTool": ("game: GameMaker data.win", "by hand: github.com/UnderminersTeam/UndertaleModTool/releases (put it on PATH)", ("UndertaleModCli",)),
    "unrpa":     ("game: Ren'Py .rpa archives", "uv run --no-project --with unrpa python -I -m unrpa / pip install unrpa"),
    "unrpyc":    ("game: Ren'Py .rpyc scripts", "github.com/CensoredUsername/unrpyc (by hand)"),
    "blutter":   ("flutter: Dart snapshot of libapp.so", "github.com/worawit/blutter (by hand; needs a C++ toolchain)"),
    # emulation / symbolic
    "qemu-user": ("emulation: run foreign-arch binaries", "apt install qemu-user-static",
                  tuple("qemu-%s%s" % (a, sfx) for a in ("aarch64", "arm", "mips", "mipsel")
                        for sfx in ("-static", ""))),
    "qemu-system-arm": ("emulation: boot ARM firmware", "toolkit group reverse-engineering (winget SoftwareFreedomConservancy.QEMU; add its folder to PATH) / apt install qemu-system-arm"),
    "pcsx2":     ("emulation: PlayStation 2 emulator + debugger", "toolkit group reverse-engineering (winget PCSX2Team.PCSX2)", ("pcsx2-qt",)),
    "dosbox-x":  ("emulation: DOS / early Windows with debugger", "toolkit group reverse-engineering (winget joncampbell123.DOSBox-X)"),
    "Cpp2IL":    ("unity: IL2CPP binary -> .NET assemblies", "download the Windows pre-release exe from github.com/SamboyCoding/Cpp2IL/releases (the mise package is too old), put it on PATH as cpp2il", ("cpp2il",)),
    # packers / installers / runtimes that triage.py recommends
    "upx":       ("triage: unpack UPX-packed files (upx -d on a copy)", "github.com/upx/upx/releases (put upx.exe on PATH) / apt install upx-ucl"),
    "innoextract": ("triage: unpack Inno Setup installers without running them", "constexpr.org/innoextract (put innoextract.exe on PATH) / apt install innoextract"),
    "pwsh":      ("scripts: PowerShell 7", "toolkit essential (winget Microsoft.PowerShell)"),
    "uv":        ("scripts: run the bundled Python scripts", "toolkit essential (winget astral-sh.uv)"),
    # diffing
    "rz-diff":   ("diffing: binary diff (rizin)", "ships with rizin"),
    "radiff2":   ("diffing: binary diff (radare2)", "ships with radare2"),
    "bindiff":   ("diffing: function-level diff (with Ghidra/IDA)", "github.com/google/bindiff releases"),
    "diec":      ("triage: packer/compiler identification (Detect It Easy CLI)", "toolkit group reverse-engineering (winget horsicq.DIE-engine)"),
}

TASKS = {
    "triage":    ["file", "xxd", "strings", "diec", "upx", "innoextract", "pwsh", "uv"],
    "native":    ["ghidra", "analyzeHeadless", "pyghidraRun", "rizin", "r2",
                  "cutter", "objdump", "readelf", "nm", "c++filt", "dumpbin", "otool", "lipo"],
    "debug":     ["gdb", "lldb", "x64dbg", "windbg"],
    "android":   ["jadx", "jadx-gui", "apktool", "baksmali", "bundletool", "adb"],
    "ios":       ["class-dump", "plutil", "codesign", "otool", "lipo"],
    "dotnet":    ["ilspycmd", "dotnet", "monodis", "Cpp2IL"],
    "java":      ["jadx", "cfr", "procyon", "javap"],
    "js":        ["node", "npx"],
    "wasm":      ["wasm2wat", "wasm-objdump", "wasm-decompile"],
    "dynamic":   ["frida", "frida-trace", "objection", "strace", "ltrace", "dtruss"],
    "network":   ["mitmproxy", "mitmweb", "wireshark", "tshark", "grpcurl", "curl"],
    "firmware":  ["binwalk", "unblob", "unsquashfs", "7z"],
    "game":      ["UndertaleModTool", "unrpa", "unrpyc", "blutter", "Cpp2IL"],
    "emulation": ["qemu-user", "qemu-system-arm", "pcsx2", "dosbox-x"],
    "diffing":   ["rz-diff", "radiff2", "bindiff"],
}


# Tools that exist only on macOS or Linux: not listed on Windows unless --all is given.
UNIX_ONLY_TOOLS = {"otool", "lipo", "plutil", "codesign", "dtruss", "strace", "ltrace"}


def relevant_tools(show_all: bool) -> dict:
    """TOOLS, without the macOS/Linux-only ones on Windows."""
    if os.name != "nt" or show_all:
        return TOOLS
    return {name: entry for name, entry in TOOLS.items() if name not in UNIX_ONLY_TOOLS}


def install_hint(name: str) -> str:
    """The install hint; on Windows an apt/brew-only hint says so instead of offering a command that does not exist."""
    hint = TOOLS[name][1]
    if os.name != "nt":
        return hint
    hint = re.sub(r"\s*/\s*(?:apt|brew) install .*$", "", hint)
    if hint.startswith(("apt install", "brew install", "preinstalled")):
        return "no Windows package; in WSL: " + TOOLS[name][1]
    return hint


GHIDRA_GLOBS = ("C:/ghidra*", "C:/Program Files/ghidra*", "C:/tools/ghidra*", "~/ghidra*",
                "~/tools/ghidra*", "/opt/ghidra*", "/usr/share/ghidra*", "/Applications/ghidra*",
                # brew install --cask ghidra (Apple silicon, then Intel)
                "/opt/homebrew/Caskroom/ghidra/*/ghidra_*", "/usr/local/Caskroom/ghidra/*/ghidra_*",
                # the toolkit's release-zip install (setup.ps1 -Only ghidra); LOCALAPPDATA is expanded in ghidra_dir()
                "%LOCALAPPDATA%/Programs/ghidra/ghidra_*")


def _support_file(d, name):
    """Path of support/<name> or support/<name>.bat inside a Ghidra folder, else None."""
    for fn in (name, name + ".bat"):
        p = os.path.join(d, "support", fn)
        if os.path.isfile(p):
            return p
    return None


def _version_key(path):
    """(1, 11, 10) for ".../ghidra_11.10_PUBLIC", so 11.10 sorts above 11.9; () if unversioned."""
    m = re.search(r"(\d+(?:\.\d+)+)", os.path.basename(os.path.normpath(path)))
    return tuple(int(x) for x in m.group(1).split(".")) if m else ()


def ghidra_dir(explicit=None, patterns=GHIDRA_GLOBS):
    """Ghidra isn't put on PATH by its installer: use --ghidra-dir, then GHIDRA_INSTALL_DIR
    (set by the toolkit's setup.ps1), then the folder of a ghidraRun on PATH (symlinks
    resolved, e.g. Homebrew's), then common install folders, newest version first. A
    folder only counts if support/analyzeHeadless[.bat] exists.
    """
    candidates = [explicit] if explicit else []
    from_environment = os.environ.get("GHIDRA_INSTALL_DIR")
    if from_environment:
        candidates.append(from_environment)
    on_path = shutil.which("ghidraRun")
    if on_path:
        candidates.append(os.path.dirname(os.path.realpath(on_path)))
    found = []
    for pattern in patterns:
        found += glob.glob(os.path.expandvars(os.path.expanduser(pattern)))
    candidates += sorted(found, key=lambda p: (_version_key(p), p), reverse=True)
    for d in candidates:
        if d and _support_file(d, "analyzeHeadless"):
            return d
    return None


GHIDRA_FOUND = None   # set from main() so present() can use the --ghidra-dir result
JDK_OK = True         # set from main(); False when java -version gives no version


# Windows installers that add no PATH entry (winget installs PCSX2, DOSBox-X and QEMU into these folders).
# %VAR% parts are expanded; the DOSBox-X folders are the Inno Setup defaults for an all-users and a current-user install.
WINDOWS_INSTALL_GLOBS = {
    "pcsx2": ("%ProgramFiles%/PCSX2/pcsx2-qt.exe", "%ProgramFiles%/PCSX2*/pcsx2-qt.exe"),
    "dosbox-x": ("%ProgramFiles%/DOSBox-X/dosbox-x.exe", "%LOCALAPPDATA%/Programs/DOSBox-X/dosbox-x.exe"),
    "qemu-system-arm": ("%ProgramFiles%/qemu/qemu-system-*.exe",),
}


def in_known_install_folder(name):
    """True when a Windows installer's own folder holds the tool although PATH does not name it."""
    if os.name != "nt":
        return False
    for pattern in WINDOWS_INSTALL_GLOBS.get(name, ()):
        if glob.glob(os.path.expandvars(pattern)):
            return True
    return False


def present(name: str) -> bool:
    if name in ("ghidra", "analyzeHeadless") and GHIDRA_FOUND:
        return True
    if name == "pyghidraRun" and GHIDRA_FOUND and _support_file(GHIDRA_FOUND, "pyghidraRun"):
        return True
    # macOS ships /usr/bin/java and /usr/bin/javap stubs that only say "no Java runtime".
    if name in ("java", "javap") and sys.platform == "darwin" and not JDK_OK:
        return False
    names = (name,) + (tuple(TOOLS[name][2]) if name in TOOLS and len(TOOLS[name]) > 2 else ())
    if name == "ghidra":
        names += ("ghidraRun",)
    for n in names:
        if on_path(n):
            return True
    return in_known_install_folder(name)


_PATH_INDEX = None


def path_index() -> set:
    """Lower-cased file names of every PATH folder, read once (Windows: shutil.which per name and extension cost 13 s)."""
    global _PATH_INDEX
    if _PATH_INDEX is None:
        _PATH_INDEX = set()
        for folder in os.environ.get("PATH", "").split(os.pathsep):
            try:
                with os.scandir(folder or ".") as entries:
                    _PATH_INDEX.update(entry.name.lower() for entry in entries)
            except OSError:
                continue
    return _PATH_INDEX


def on_path(name: str) -> bool:
    if os.name != "nt":
        return shutil.which(name) is not None
    extensions = [ext.lower() for ext in os.environ.get("PATHEXT", ".COM;.EXE;.BAT;.CMD").split(";") if ext]
    index = path_index()
    lowered = name.lower()
    if lowered in index and lowered.endswith(tuple(extensions)):   # the name already carries its extension
        return True
    return any(lowered + ext in index for ext in extensions)


def use_utf8_output() -> None:
    """Windows pipes default to the ANSI code page; install paths may not fit it."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def main(argv=None) -> int:
    use_utf8_output()
    ap = argparse.ArgumentParser(description="Report installed reverse-engineering tools.")
    ap.add_argument("--task", choices=sorted(TASKS), help="only show one task group")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    ap.add_argument("--have", action="store_true", help="print only installed tool names")
    ap.add_argument("--verbose", action="store_true", help="every task in detail, with install hints")
    ap.add_argument("--all", action="store_true", help="on Windows also list the macOS/Linux-only tools")
    ap.add_argument("--ghidra-dir", help="Ghidra install folder, if not in a standard location")
    args = ap.parse_args(argv)

    global GHIDRA_FOUND, JDK_OK
    GHIDRA_FOUND = ghidra_dir(args.ghidra_dir)
    # java -version costs time: run it only where its result is shown, or where macOS needs it to judge the java stubs
    shows_jdk = args.json or args.verbose or not args.task or args.task in ("java", "android")
    jver = java_version() if (shows_jdk and not args.have) or sys.platform == "darwin" else None
    JDK_OK = jver is not None

    tools = relevant_tools(args.all)
    status = {name: present(name) for name in tools}

    if args.have:
        for name in sorted(n for n, ok in status.items() if ok):
            print(name)
        return 0

    tasks = {args.task: TASKS[args.task]} if args.task else TASKS

    libs = python_libs()
    jdk_note = "  (needs a JDK; none found)" if jver is None else ""

    if args.json:
        out = {
            "have": sorted(n for n, ok in status.items() if ok),
            "missing": sorted(n for n, ok in status.items() if not ok),
            "by_task": {t: {n: status.get(n, False) for n in names if n in tools} for t, names in tasks.items()},
            "java_major": jver,
            "ghidra_dir": GHIDRA_FOUND,
            "python_libs": libs,
        }
        print(json.dumps(out, indent=2))
        return 0

    have_count = sum(1 for ok in status.values() if ok)
    print("REVERSE-ENGINEERING TOOLBOX  ({} of {} known tools present)".format(have_count, len(tools)))

    # Default: one compact line per task. Install hints only when asked
    # (--task/--verbose), because this runs every session and its output stays in
    # the agent's context.
    if not args.task and not args.verbose:
        for task, names in tasks.items():
            have = [n for n in names if status.get(n)]
            miss = [n for n in names if n in tools and not status.get(n)]
            print("  {:<10} have: {:<34} missing: {}".format(
                task, ", ".join(have) or "-", ", ".join(miss) or "-")
                + (jdk_note if task in ("java", "android") else ""))
        libs_have = [n for n, ok in libs.items() if ok]
        print("  {:<10} {}".format("jdk", "JDK %d" % jver if jver else "not found")
              + ("  (Ghidra 12 needs 21+)" if jver and jver < 21 else ""))
        if GHIDRA_FOUND:
            print("  ghidra dir: " + GHIDRA_FOUND)
        print("  {:<10} have: {}".format("py-libs", ", ".join(libs_have) or "-"))
        print("Install commands for one target type: check_tools.py --task <name>  (all: --verbose)")
        return 0

    for task, names in tasks.items():
        shown = [n for n in names if n in tools]
        present_here = [n for n in shown if status.get(n)]
        print("\n[{}]  {}/{} present".format(task, len(present_here), len(shown))
              + (jdk_note if task in ("java", "android") else ""))
        if task == "native" and GHIDRA_FOUND:
            print("  ghidra dir: " + GHIDRA_FOUND)
        for n in shown:
            mark = "OK  " if status.get(n) else "--  "
            purpose, hint = TOOLS[n][0], install_hint(n)
            line = "  {}{:<16} {}".format(mark, n, purpose)
            if not status.get(n):
                line += "\n        install: {}".format(hint)
            print(line)
    if args.verbose:
        print("\n[jdk]  " + ("JDK %d" % jver if jver else "not found"))
        if jver and jver < 21:
            print("        note: Ghidra 12 needs JDK 21+; jadx/apktool run on older JDKs")
        print("\n[python libraries]  %d/%d importable" % (sum(libs.values()), len(libs)))
        for name, pip_name, use in PY_LIBS:
            mark = "OK  " if libs[name] else "--  "
            line = "  {}{:<16} {}".format(mark, name, use)
            if not libs[name]:
                line += "\n        install: pip install {}".format(pip_name)
            print(line)
    print("\n" + "-" * 70)
    print("Tip: install only what the current target needs, not everything.")
    if not any(status.values()):
        print("Nothing detected. A free baseline: Ghidra, rizin, Frida, jadx, "
              "ilspycmd, mitmproxy, binwalk, Python 3. See tools.md of skill re-start.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

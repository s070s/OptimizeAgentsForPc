#!/usr/bin/env python3
# Copyright 2026 reverse-engineering skill contributors
# (https://github.com/EncidXVII/claude-reverse-engineering-skill). Licensed under the Apache
# License, Version 2.0; the full text is in docs/THIRD-PARTY-NOTICES.md of OptimizeAgentsForPc.
# Modified for OptimizeAgentsForPc, 2026-11-16: next steps name this repo's re-* skills, the
# usage line runs under uv, stdout is written as UTF-8 on Windows consoles, secret-shaped strings
# are masked and left out of the longest-strings list unless --show-secrets is given; the
# firmware route points to extraction (binwalk or 7z) then re-native.
"""Triage an unknown artifact (file or directory) before choosing RE tools.

One pass that answers "what is this and where do I start?":
  - file type from magic bytes (not the extension, which lies)
  - header facts: PE (arch, DLL/EXE, subsystem, sections, real .NET check via the
    CLR header), ELF (class, endianness, arch, type), Mach-O (arch, fat slices),
    Java .class vs Mach-O fat disambiguation
  - disc images (ISO 9660, raw BIN sectors, CUE sheets, PlayStation SYSTEM.CNF), console ROM headers
    (NES, SNES, Game Boy, GBA, N64, DS, Mega Drive, PS-X EXE) and DOS/16-bit executables (MZ, NE, LE/LX),
    each routed to the Ghidra processor and the skill that fits
  - framework / packer / installer fingerprints (Electron, Go, Rust, PyInstaller,
    Node SEA, .NET single-file, UPX, NSIS, Inno Setup, Flutter, React Native,
    Unity, Xamarin/MAUI, Qt, ...)
  - hashes, overall + per-section entropy (packing/encryption hint)
  - printable strings (ASCII + UTF-16LE) with interesting ones surfaced
  - container contents for ZIP-based formats (APK/AAB/IPA/JAR/MSIX/extensions)
  - directory mode: summarize an install dir, an extracted archive, or a macOS
    .app bundle and point at the files worth analyzing first
  - a "Suggested next steps" line that routes to the right SKILL reference

Stdlib only (Python 3.8+). It only reads bytes and never executes the artifact.
Always run it isolated (-I), with the target path as an argument:

    uv run --no-project python -I triage.py <file>
    uv run --no-project python -I triage.py <folder>          # directory mode
    uv run --no-project python -I triage.py <file> --json     # machine-readable
"""
from __future__ import annotations

import argparse
import hashlib
import heapq
import importlib.util
import json
import math
import os
import re
import stat
import struct
import sys
import zipfile
from collections import Counter
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone


def _load_redact():
    """Load _redact.py from this script's folder by path: `python -I` removes the folder from sys.path."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_redact.py")
    spec = importlib.util.spec_from_file_location("_redact", path)
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True   # a script run must leave no __pycache__ behind
    spec.loader.exec_module(module)
    return module


_redact = _load_redact()

# ---------------------------------------------------------------------------
# Magic-byte signatures, checked at offset 0 in order (more specific first).
# (signature, label, route key)
# ---------------------------------------------------------------------------
SIGNATURES = [
    (b"\x7fELF", "ELF executable/shared object", "native-elf"),
    (b"MZ", "PE (Windows .exe/.dll/.sys)", "native-pe"),
    (b"\xfe\xed\xfa\xce", "Mach-O 32-bit (big-endian)", "macho"),
    (b"\xfe\xed\xfa\xcf", "Mach-O 64-bit (big-endian)", "macho"),
    (b"\xce\xfa\xed\xfe", "Mach-O 32-bit", "macho"),
    (b"\xcf\xfa\xed\xfe", "Mach-O 64-bit", "macho"),
    (b"\xca\xfe\xba\xbe", "Mach-O fat binary or Java class", "cafebabe"),
    (b"\xca\xfe\xba\xbf", "Mach-O fat binary (64-bit offsets)", "cafebabe"),
    (b"dex\n", "Android DEX bytecode", "android"),
    (b"Cr24", "Chrome extension (CRX)", "zip"),
    (b"PK\x03\x04", "ZIP container", "zip"),
    (b"PK\x05\x06", "ZIP (empty archive)", "zip"),
    (b"\x1f\x8b", "gzip compressed", "compressed"),
    (b"BZh", "bzip2 compressed", "compressed"),
    (b"\xfd7zXZ\x00", "xz compressed", "compressed"),
    (b"\x28\xb5\x2f\xfd", "zstandard compressed", "compressed"),
    (b"\x04\x22\x4d\x18", "lz4 frame compressed", "compressed"),
    (b"7z\xbc\xaf\x27\x1c", "7-Zip archive", "archive"),
    (b"Rar!\x1a\x07", "RAR archive", "archive"),
    (b"!<arch>\n", "ar archive (.deb package or static library)", "archive"),
    (b"\xed\xab\xee\xdb", "RPM package", "archive"),
    (b"\x00asm", "WebAssembly module (.wasm)", "wasm"),
    (b"\xc6\x1f\xbc\x03\xc1\x03\x19\x1f", "Hermes bytecode (React Native)", "frameworks"),
    (b"\x27\x05\x19\x56", "U-Boot legacy uImage (firmware)", "firmware"),
    (b"\xd0\x0d\xfe\xed", "Flattened device tree / FIT image (firmware)", "firmware"),
    (b"UBI#", "UBI firmware volume", "firmware"),
    (b"hsqs", "SquashFS filesystem (little-endian)", "firmware"),
    (b"sqsh", "SquashFS filesystem (big-endian)", "firmware"),
    (b"\x85\x19", "JFFS2 filesystem (little-endian)", "firmware"),
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "OLE2 compound file (MSI installer or legacy Office doc)", "ole"),
    (b"\x89PNG\r\n\x1a\n", "PNG image", "resource"),
    (b"\xff\xd8\xff", "JPEG image", "resource"),
    (b"GIF8", "GIF image", "resource"),
    (b"%PDF", "PDF document", "resource"),
    (b"SQLite format 3\x00", "SQLite database", "resource"),
    (b"bplist00", "binary property list (Apple)", "resource"),
    (b"NES\x1a", "NES ROM (iNES header)", "nes"),
    (b"\x80\x37\x12\x40", "Nintendo 64 ROM (big-endian, .z64)", "n64"),
    (b"\x37\x80\x40\x12", "Nintendo 64 ROM (byte-swapped, .v64)", "n64"),
    (b"\x40\x12\x37\x80", "Nintendo 64 ROM (little-endian, .n64)", "n64"),
    (b"PS-X EXE", "PlayStation executable (PS-X EXE)", "psx-exe"),
]

ROUTES = {
    "native-elf": "skill re-native — `rz-bin -I` / `rz-bin -i` (imports), then the headless Ghidra export (DecompileExport.java)",
    "native-pe": "skill re-native — `rz-bin -I` / `rz-bin -i` (imports), then the headless Ghidra export (DecompileExport.java)",
    "macho": "skill re-native (Mach-O) + re-managed (Apple apps) — `rz-bin -I`, then the headless Ghidra export",
    "macho-fat": "Fat Mach-O — the slices are listed above; thin one (Ghidra's Mach-O loader opens a slice, or llvm-lipo / ipsw), then skill re-native",
    "java-class": "skill re-managed (Java) — `javap -p -c`, or `jadx -d out/ <file>`",
    "dotnet": "skill re-managed (.NET) — `ilspycmd <file> -o out/` (or -p for a project), or ILSpy",
    "android": "skill re-managed (Android) — `jadx -d out/ <apk>` then extract_endpoints.py out/; `apktool d` for resources",
    "ios": "skill re-managed (iOS) — unzip, find Payload/*.app, check LC_ENCRYPTION_INFO, then the Mach-O with re-native",
    "java": "skill re-managed (Java) — `jadx -d out/ <jar>`, then rg / extract_endpoints.py",
    "asar": "skill re-managed (Electron) — `npx @electron/asar extract app.asar out/`, then read the JS",
    "wasm": "skill re-managed (WebAssembly) — `wasm2wat`, `wasm-objdump -x`, `wasm-decompile`",
    "compressed": "Decompress a copy into a fresh dir (7z x / gzip -d / xz -d / zstd -d), then re-triage the output",
    "archive": "Extract into a fresh empty dir (7z x / tar -xf / ar x), then triage the directory",
    "firmware": "firmware image — skill re-firmware (extract into a fresh dir: `wsl binwalk` or 7z), then skill re-native on the extracted binaries",
    "ole": "OLE2: an .msi installer (extract with `7z x` or lessmsi) or a legacy Office doc (`olevba` for macros)",
    "frameworks": "skill re-game (engines) or re-managed (app frameworks) — find the framework's code container (hint below) and use its decompiler",
    "installer": "Installer — extract a copy WITHOUT running it into a fresh dir (`7z x`, innoextract), then triage that dir",
    "browser-ext": "skill re-managed (JS) — a browser extension: read manifest.json, then the background/content scripts",
    "windows-pkg": "MSIX/APPX — unzip into a fresh dir, read AppxManifest.xml, triage the dir",
    "python": "Python package — extract the archive, then decompile .pyc with a version-matched tool",
    "office": "OOXML document — if it has vbaProject.bin, inspect macros with `olevba` (oletools); treat as untrusted",
    "zip": "ZIP container — `7z l`, then route by contents (APK -> android, IPA -> ios, JAR -> java, .asar -> electron)",
    "resource": "A data/resource file, not code. Inspect with a format-specific tool (ImHex); it may be embedded in a larger target",
    "directory": "See the per-file routing above; start with the largest executable or the app's code container",
    "unknown": "Unknown format — skill re-start, references/file-formats.md: entropy map, magic search (a short script or `wsl binwalk`), "
               "structure guessing with ImHex patterns, compare variants",
    "disc-iso": "ISO 9660 disc image — `7z l` to list, `7z x` a copy into a fresh dir (never mount or run it), triage the "
                "extracted dir; a console disc: skill re-game, references/consoles.md",
    "disc-psx": "PlayStation disc — `7z x` into a fresh dir, triage the boot file named in SYSTEM.CNF (BOOT= is PS1, "
                "BOOT2= is PS2), then skill re-native (PS1: Ghidra MIPS:LE:32:default + PS-X EXE loader; PS2: community "
                "Emotion Engine module); skill re-game, references/consoles.md",
    "disc-cue": "CUE sheet — a text file listing the track files; triage the BIN/WAV files it names (the first data "
                "track holds the file system, see disc-iso), skill re-game references/consoles.md",
    "nes": "NES ROM — skill re-game (references/consoles.md): Ghidra 6502 (+ community NES loader), program ROM "
           "follows the 16-byte header, the mapper decides banking; debugger: Mesen",
    "snes": "SNES ROM — skill re-game (references/consoles.md): Ghidra 65816 (community module + SNES loader), header "
            "at 0x7FC0 (LoROM) or 0xFFC0 (HiROM), +0x200 with a copier header; debugger: Mesen 2 or bsnes-plus",
    "gb": "Game Boy ROM — skill re-game (references/consoles.md): Ghidra SM83 (community GhidraBoy), bank 0 at "
          "0x0000, entry 0x0100; debugger: SameBoy, BGB or Emulicious",
    "gba": "Game Boy Advance ROM — skill re-game (references/consoles.md): Ghidra ARM:LE:32:v4t, raw binary at "
           "0x08000000, ARM and Thumb code mixed; debugger: mGBA",
    "n64": "Nintendo 64 ROM — skill re-game (references/consoles.md): convert to big-endian .z64 first, Ghidra "
           "MIPS:BE:64:default (+ community N64 loader), boot code loads to 0x80000400; debugger: ares or Project64",
    "nds": "Nintendo DS ROM — skill re-game (references/consoles.md): `ndstool -x` splits ARM9/ARM7 binaries and "
           "overlays; Ghidra ARM:LE:32:v5t (ARM9) and ARM:LE:32:v4t (ARM7); debugger: DeSmuME or melonDS",
    "megadrive": "Mega Drive / Genesis ROM — skill re-game (references/consoles.md): Ghidra 68000:BE:32:default "
                 "(+ Z80 for sound), load at 0x000000, vectors first, code from 0x200; debugger: BlastEm or Exodus",
    "psx-exe": "PlayStation executable — skill re-native: Ghidra MIPS:LE:32:default with the PS-X EXE loader "
               "(community), load address and entry are in the header; debugger: DuckStation or pcsx-redux",
    "dos-exe": "16-bit DOS executable (MZ without PE) — skill re-native: Ghidra x86:LE:16:Real Mode with the "
               "built-in 'MS-DOS Executable (MZ)' loader; run and debug it in DOSBox-X's debugger, never on the host",
    "ne-exe": "16-bit Windows/OS/2 executable (NE) — skill re-native: Ghidra built-in 'New Executable (NE)' loader, "
              "x86:LE:16:Protected Mode; resources open with a resource viewer; run it only in a VM or emulator",
    "le-exe": "32-bit DOS-extender program or VxD (LE/LX) — skill re-native: pick the Linear Executable loader if "
              "Ghidra's import list offers one, else import each object raw as x86:LE:32:default; run it in DOSBox-X",
}

# Binary fingerprints: (label, route-or-None, hint, any-of marker tuples).
# Each entry matches if ALL bytes in any one of its marker tuples are present.
FINGERPRINTS = [
    ("Electron app", "asar",
     "app code lives in resources/app.asar beside the executable — extract and read the JS",
     [(b"ELECTRON_RUN_AS_NODE",), (b"electron.asar", b"Electron")]),
    ("Node.js single-executable app (SEA)", "frameworks",
     "the app's JS is an embedded blob (NODE_SEA_BLOB resource/section) — carve it and read the JS",
     [(b"NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1",)]),
    ("Node.js packaged with pkg", "frameworks",
     "a virtual filesystem payload is appended to the launcher — carve it rather than disassembling node",
     [(b"PAYLOAD_POSITION", b"PAYLOAD_SIZE")]),
    ("PyInstaller bundle (Python)", "python",
     "extract with pyinstxtractor(-ng), then decompile the .pyc with a version-matched decompiler",
     [(b"MEI\x0c\x0b\x0a\x0b\x0e",), (b"_MEIPASS", b"pyi-")]),
    ("Nuitka-compiled Python", "frameworks",
     "Python compiled to C — analyze as native code; constants and module names still leak in strings",
     [(b"NUITKA_ONEFILE_PARENT",), (b"__nuitka_",)]),
    ("Go binary", None,
     "Ghidra 11+ recovers Go symbols/types; GoReSym also extracts function names and build info",
     [(b"Go build ID: \"",), (b"\xff Go buildinf:",)]),
    ("Rust binary", None,
     "demangle names (rustfilt), expect heavy inlining; panic strings leak source paths",
     [(b"/rustc/",)]),
    ("GraalVM native image (Java compiled ahead-of-time)", None,
     "Java compiled to native — no bytecode to decompile; analyze as native, class names survive in strings",
     [(b"com.oracle.svm",)]),
    ("Qt application", None,
     "QML/resources are compiled into the binary (.qrc); signal/slot names survive in strings",
     [(b"Qt6Core",), (b"Qt5Core",), (b"QtCore.framework",)]),
    ("Unity player", "frameworks",
     "game code is in *_Data/Managed (Mono) or GameAssembly + global-metadata.dat (IL2CPP)",
     [(b"UnityPlayer",)]),
    ("Delphi / C++Builder", None,
     "use IDR or Ghidra Delphi scripts to recover class/RTTI names",
     [(b"Borland\\Delphi",), (b"Embarcadero", b"TObject")]),
    ("AutoIt compiled script", "frameworks",
     "the AutoIt script is embedded as a resource — extract it rather than disassembling the interpreter",
     [(b"AU3!EA06",)]),
    ("NSIS installer", "installer",
     "extract with `7z x` (never run it to unpack)",
     [(b"Nullsoft Install System",), (b"NullsoftInst",)]),
    ("Inno Setup installer", "installer",
     "extract with `innoextract` (never run it to unpack)",
     [(b"Inno Setup Setup Data",)]),
    ("InstallShield installer", "installer",
     "try `7z x`; InstallShield cabinets may need unshield",
     [(b"InstallShield",)]),
    ("Godot engine game", "frameworks",
     "the game pack (.pck) holds scripts/assets; GDRE Tools can recover GDScript",
     [(b"GDPC", b"Godot Engine")]),
]

# Markers common enough in ordinary programs that alone they only make a "possible" fingerprint.
WEAK_SINGLE_MARKERS = {b"ELECTRON_RUN_AS_NODE", b"InstallShield", b"UnityPlayer"}

# .NET single-file bundle: apphosts carry an 8-byte header-offset placeholder
# followed by this 32-byte signature; the offset is non-zero only when bundled.
DOTNET_BUNDLE_SIG = bytes([
    0x8b, 0x12, 0x02, 0xb9, 0x6a, 0x61, 0x20, 0x38, 0x72, 0x7b, 0x93, 0x02, 0x14, 0xd7, 0xa0, 0x32,
    0x13, 0xf5, 0xb9, 0xe6, 0xef, 0xae, 0x33, 0x18, 0xee, 0x3b, 0x2d, 0xce, 0x24, 0xb3, 0x6a, 0xae,
])

PE_MACHINES = {0x14c: "x86", 0x8664: "x86-64", 0xaa64: "ARM64", 0xa641: "ARM64EC",
               0x1c0: "ARM", 0x1c4: "ARM Thumb-2", 0x200: "IA-64", 0x5064: "RISC-V 64"}
PE_SUBSYSTEMS = {1: "native (driver)", 2: "Windows GUI", 3: "Windows console", 9: "Windows CE",
                 10: "EFI application", 11: "EFI boot driver", 12: "EFI runtime driver", 14: "Xbox"}
ELF_MACHINES = {2: "SPARC", 3: "x86", 8: "MIPS", 20: "PowerPC", 21: "PowerPC64", 40: "ARM",
                43: "SPARC V9", 62: "x86-64", 83: "AVR", 94: "Xtensa", 105: "MSP430",
                183: "AArch64", 243: "RISC-V", 247: "eBPF", 258: "LoongArch"}
ELF_TYPES = {1: "relocatable object", 2: "executable", 3: "shared object / PIE executable", 4: "core dump"}
MACHO_CPUS = {7: "x86", 0x01000007: "x86-64", 12: "ARM", 0x0100000c: "ARM64",
              0x0200000c: "ARM64_32", 18: "PowerPC", 0x01000012: "PowerPC64"}
# lipo-style names for fat slices: cputype -> (base name, {cpusubtype & 0x00FFFFFF: name}).
# The high byte of cpusubtype carries capability bits (e.g. arm64e pointer-auth ABI version).
LIPO_ARCHS = {7: ("i386", {}), 0x01000007: ("x86_64", {3: "x86_64", 8: "x86_64h"}),
              12: ("arm", {5: "armv4t", 6: "armv6", 7: "armv5", 9: "armv7", 11: "armv7s", 12: "armv7k",
                           14: "armv6m", 15: "armv7m", 16: "armv7em"}),
              0x0100000c: ("arm64", {0: "arm64", 1: "arm64v8", 2: "arm64e"}),
              0x0200000c: ("arm64_32", {0: "arm64_32", 1: "arm64_32"}),
              18: ("ppc", {}), 0x01000012: ("ppc64", {})}
MACHO_FILETYPES = {1: "object", 2: "executable", 6: "dylib", 8: "bundle", 9: "dylib stub", 0xb: "kext bundle"}

# (regex, category, prefilter). The prefilter is a cheap literal a string must
# contain before the regex runs on it — patterns like the email one backtrack
# across long strings, so skipping strings that can't match is a large speedup.
INTERESTING_PATTERNS = [
    (re.compile(rb"https?://[^\s\"'<>)\]\\]{4,}"), "url", b"://"),
    (re.compile(rb"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])"), "ipv4", b"."),
    (re.compile(rb"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}"), "email", b"@"),
    (re.compile(rb"-----BEGIN [A-Z ]+-----"), "pem-key/cert", b"-----BEGIN"),
    (re.compile(rb"(?i)\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b|AKIA[0-9A-Z]{16}"), "secret-ish", None),
    (re.compile(rb"(?:/usr/|/bin/|/etc/|/data/data/|[A-Za-z]:\\[\w .-]+\\|\\Windows\\|\\Program Files)"), "path", None),
    (re.compile(rb"(?:GCC: \(|clang version|rustc |go1\.\d+|Microsoft \(R\)|\.NETFramework|\.NETCoreApp|(?<![A-Za-z])mono(?![A-Za-z]))"), "toolchain", None),
    (re.compile(rb"(?:CreateRemoteThread|VirtualAllocEx|WriteProcessMemory|URLDownloadToFile|WinHttpOpen|"
                rb"InternetOpen|RegSetValueEx|CryptEncrypt|BCryptEncrypt|IsDebuggerPresent|ptrace|dlopen|execve|"
                rb"LoadLibrary|GetProcAddress)"), "api-of-interest", None),
]

MAX_STRINGS_SHOWN = 15


@dataclass
class TriageResult:
    path: str
    kind: str = "file"
    size_bytes: int = 0
    file_label: str = "unknown"
    route_key: str = "unknown"
    format_details: dict = field(default_factory=dict)
    sections: list = field(default_factory=list)
    fingerprints: list = field(default_factory=list)
    dependencies: dict = field(default_factory=dict)
    crypto: list = field(default_factory=list)
    hashes: dict = field(default_factory=dict)
    entropy: float = 0.0
    entropy_note: str = ""
    container: dict = field(default_factory=dict)
    directory: dict = field(default_factory=dict)
    interesting: dict = field(default_factory=dict)
    sample_strings: list = field(default_factory=list)
    next_steps: list = field(default_factory=list)
    notes: list = field(default_factory=list)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def shannon_entropy(buf: bytes, cap: int = 8 * 1024 * 1024) -> float:
    """Shannon entropy in bits/byte. Large buffers are sampled evenly (C-speed Counter)."""
    n = len(buf)
    if n == 0:
        return 0.0
    if n > cap:
        slices, step = 128, n // 128
        width = cap // slices
        buf = b"".join(buf[i * step:i * step + width] for i in range(slices))
        n = len(buf)
    ent = 0.0
    for c in Counter(buf).values():
        p = c / n
        ent -= p * math.log2(p)
    return round(ent, 3)


def entropy_note(ent: float) -> str:
    if ent >= 7.5:
        return "very high — likely packed, encrypted, or compressed"
    if ent >= 6.8:
        return "high — compressed data or packed/encrypted regions"
    if ent >= 5.0:
        return "moderate — typical of native code with data"
    return "low — plaintext, structured data, or lots of padding"


def _hashers():
    out = {}
    for name in ("md5", "sha1", "sha256"):
        try:  # FIPS builds refuse md5/sha1 unless flagged as non-security use
            out[name] = hashlib.new(name, usedforsecurity=False)
        except TypeError:  # Python < 3.9
            out[name] = hashlib.new(name)
        except ValueError:
            continue
    return out


def u16(data, off, e="<"):
    return struct.unpack_from(e + "H", data, off)[0]


def u32(data, off, e="<"):
    return struct.unpack_from(e + "I", data, off)[0]


def detect_magic(head: bytes):
    if len(head) > 262 and head[257:262] == b"ustar":
        return "tar archive", "archive"
    for sig, label, key in SIGNATURES:
        if head.startswith(sig):
            return label, key
    if head[:2] == b"#!":
        line = head.split(b"\n", 1)[0].decode("latin-1", "replace")
        return "script with shebang: " + line[:60], "resource"
    return "unknown (no known magic bytes)", "unknown"


# ---------------------------------------------------------------------------
# signatures at fixed offsets: disc images, console ROMs, DOS-era executables
# ---------------------------------------------------------------------------
GB_LOGO = bytes.fromhex("ceed6666cc0d000b")             # Nintendo logo at 0x104
GBA_LOGO = bytes.fromhex("24ffae51699aa221")            # at 0x04 in a GBA ROM, at 0xC0 in a DS header
DS_LOGO_CRC = 0xCF56                                     # CRC16 of the logo, stored at 0x15C of a DS header
RAW_SECTOR_SYNC = b"\x00" + b"\xff" * 10 + b"\x00"
# (offset of "CD001", description, needs the raw-sector sync at offset 0)
ISO_LAYOUTS = [(0x8001, "cooked 2048-byte sectors", False),
               (16 * 2352 + 17, "raw 2352-byte sectors, mode 1", True),
               (16 * 2352 + 25, "raw 2352-byte sectors, mode 2", True)]
ISO_SCAN_BYTES = 1024 * 1024                             # the root directory sits in the first sectors
CUE_FILE_LINE = re.compile(rb"(?im)^\s*FILE\s+.+\s+(?:BINARY|WAVE|MP3|AIFF|MOTOROLA)\s*$")
CUE_TRACK_LINE = re.compile(rb"(?im)^\s*TRACK\s+\d+\s+(?:MODE\d/\d+|AUDIO)\s*$")
# No ^ anchor: the file's text starts right after the previous sector's padding.
PSX_BOOT_LINE = re.compile(rb"(?i)(?<![A-Za-z0-9_])BOOT\s*=\s*cdrom:\\?([^\s;]+)")
PS2_BOOT_LINE = re.compile(rb"(?i)(?<![A-Za-z0-9_])BOOT2\s*=\s*cdrom0?:\\?([^\s;]+)")
DOS_EXTENDERS = [(b"DOS/4G", "DOS/4G(W) extender"), (b"PMODE", "PMODE/W extender"),
                 (b"DOS32A", "DOS/32A extender"), (b"CWSDPMI", "CWSDPMI (DJGPP) extender")]
NE_TARGET_OS = {0: "unknown", 1: "OS/2", 2: "Windows", 3: "MS-DOS 4.x", 4: "Windows 386", 5: "Borland OS"}
LE_TARGET_OS = {1: "OS/2", 2: "Windows", 3: "DOS 4.x", 4: "Windows 386 (VxD driver)"}
LE_CPUS = {1: "80286", 2: "80386", 3: "80486"}
SNES_HEADER_BASES = (0x7FC0, 0xFFC0, 0x40FFC0)           # LoROM, HiROM, ExHiROM
SNES_COPIER_HEADER = 512
SNES_MAP_MODES = {0x20: "LoROM", 0x21: "HiROM", 0x22: "SA-1 / S-DD1", 0x23: "SA-1", 0x25: "ExHiROM", 0x30: "LoROM fast",
                  0x31: "HiROM fast", 0x32: "LoROM fast", 0x35: "ExHiROM fast"}


def _text(raw: bytes) -> str:
    """Header text field: cut at the first NUL, anything unprintable shown as '?'."""
    return "".join(chr(b) if 32 <= b < 127 else "?" for b in raw.split(b"\x00")[0]).strip()


def identify_disc(data: bytes, r: TriageResult) -> bool:
    for offset, layout, needs_sync in ISO_LAYOUTS:
        if needs_sync and data[:12] != RAW_SECTOR_SYNC:
            continue
        if data[offset:offset + 5] == b"CD001":
            break
    else:
        return False
    volume_start = offset - 1
    r.format_details.update({
        "layout": layout,
        "system_id": _text(data[volume_start + 8:volume_start + 40]),
        "volume_id": _text(data[volume_start + 40:volume_start + 72]),
    })
    window = data[:ISO_SCAN_BYTES]
    if b"SYSTEM.CNF" not in window:
        r.file_label, r.route_key = "ISO 9660 disc image (%s)" % layout, "disc-iso"
        return True
    ps2_boot, ps1_boot = PS2_BOOT_LINE.search(window), PSX_BOOT_LINE.search(window)
    boot = ps2_boot or ps1_boot
    platform = "PlayStation 2" if ps2_boot else "PlayStation" if ps1_boot else "PlayStation (1 or 2)"
    r.format_details["platform"] = platform
    if boot:
        r.format_details["boot_file"] = boot.group(1).decode("latin-1", "replace")
    r.file_label, r.route_key = "%s disc image (SYSTEM.CNF, %s)" % (platform, layout), "disc-psx"
    return True


def identify_cue(data: bytes, r: TriageResult) -> bool:
    head = data[:4096]
    if b"\x00" in head[:512] or not (CUE_FILE_LINE.search(head) and CUE_TRACK_LINE.search(head)):
        return False
    r.file_label, r.route_key = "CUE sheet (disc track list)", "disc-cue"
    r.format_details["files"] = [m.group(0).strip().decode("latin-1", "replace")[:120] for m in CUE_FILE_LINE.finditer(head)][:8]
    return True


def snes_header(data: bytes, file_size: int = 0):
    """Offset of a SNES internal header whose checksum and complement agree, or None.
    file_size is the real size of the file: `data` can be only its first part (a folder scan reads 64 KiB)."""
    copier = SNES_COPIER_HEADER if (file_size or len(data)) % 1024 == SNES_COPIER_HEADER else 0
    for base in SNES_HEADER_BASES:
        start = base + copier
        if len(data) < start + 0x20:
            continue
        complement, checksum = struct.unpack_from("<HH", data, start + 0x1C)
        if complement ^ checksum == 0xFFFF and (data[start + 0x15] & 0x0F) <= 5:
            return start, copier
    return None


def identify_rom(data: bytes, r: TriageResult) -> bool:
    d = r.format_details
    if data[0x104:0x10C] == GB_LOGO and len(data) >= 0x150:
        header_sum = 0
        for byte in data[0x134:0x14D]:
            header_sum = (header_sum - byte - 1) & 0xFF
        color = data[0x143] in (0x80, 0xC0)
        d.update(title=_text(data[0x134:0x143]), cartridge_type=hex(data[0x147]),
                 rom_size_kib=32 << min(data[0x148], 8), header_checksum_ok=header_sum == data[0x14D])
        r.file_label, r.route_key = "Game Boy%s ROM" % (" Color" if color else ""), "gb"
        return True
    if data[4:12] == GBA_LOGO and len(data) >= 0xC0:
        d.update(title=_text(data[0xA0:0xAC]), game_code=_text(data[0xAC:0xB0]), maker=_text(data[0xB0:0xB2]),
                 fixed_byte_ok=data[0xB2] == 0x96)
        r.file_label, r.route_key = "Game Boy Advance ROM", "gba"
        return True
    if data[0xC0:0xC8] == GBA_LOGO and len(data) >= 0x160 and u16(data, 0x15C) == DS_LOGO_CRC:
        arm9 = struct.unpack_from("<IIII", data, 0x20)
        arm7 = struct.unpack_from("<IIII", data, 0x30)
        d.update(title=_text(data[0:12]), game_code=_text(data[0x0C:0x10]), unit_code=data[0x12],
                 arm9="file offset 0x%x, entry 0x%x, load 0x%x, size 0x%x" % arm9,
                 arm7="file offset 0x%x, entry 0x%x, load 0x%x, size 0x%x" % arm7)
        r.file_label, r.route_key = "Nintendo DS ROM", "nds"
        return True
    if b"SEGA" in data[0x100:0x105]:                         # some carts write " SEGA" with a leading space
        d.update(system=_text(data[0x100:0x110]), title_domestic=_text(data[0x120:0x150]),
                 title_overseas=_text(data[0x150:0x180]), serial=_text(data[0x180:0x18E]))
        r.file_label, r.route_key = "Mega Drive / Genesis ROM (header 'SEGA' at 0x100)", "megadrive"
        return True
    found = snes_header(data, r.size_bytes)
    if found:
        start, copier = found
        d.update(title=_text(data[start:start + 21]), map_mode=SNES_MAP_MODES.get(data[start + 0x15], hex(data[start + 0x15])),
                 header_offset="0x%x" % start, copier_header=bool(copier))
        r.file_label, r.route_key = "SNES ROM (internal header checksum valid)", "snes"
        return True
    return False


def identify_mz(data: bytes, r: TriageResult) -> None:
    """MZ is also the start of DOS, NE and LE/LX programs; only a PE signature keeps the PE route."""
    if len(data) < 0x40:
        return
    new_header = u32(data, 0x3C)
    if data[new_header:new_header + 4] == b"PE\x00\x00":
        return
    has_new_header_field = u16(data, 0x18) >= 0x40          # relocation table at 0x40 or later: e_lfanew exists
    if has_new_header_field and new_header + 2 > len(data):
        return                                              # analysis window ends first; parse_pe reports it
    kind = data[new_header:new_header + 2] if has_new_header_field else b""
    d = r.format_details
    if kind == b"NE":
        flags, target = u16(data, new_header + 0x0C), data[new_header + 0x36]
        d.update(format="NE", image="DLL" if flags & 0x8000 else "EXE", target_os=NE_TARGET_OS.get(target, str(target)))
        r.file_label, r.route_key = "NE (16-bit Windows/OS/2 executable)", "ne-exe"
    elif kind in (b"LE", b"LX"):
        cpu, target = struct.unpack_from("<HH", data, new_header + 8)
        d.update(format=kind.decode(), cpu=LE_CPUS.get(cpu, str(cpu)), target_os=LE_TARGET_OS.get(target, str(target)))
        r.file_label, r.route_key = "%s (32-bit DOS-extender program or VxD)" % kind.decode(), "le-exe"
    else:
        last_page_bytes, pages, relocations, header_paragraphs = struct.unpack_from("<HHHH", data, 2)
        image_size = (pages - 1) * 512 + last_page_bytes if last_page_bytes and pages else pages * 512
        ip, cs = struct.unpack_from("<HH", data, 0x14)
        d.update(format="MZ (DOS)", header_bytes=header_paragraphs * 16, relocations=relocations,
                 entry="%04x:%04x" % (cs, ip), declared_image_bytes=image_size)
        r.file_label, r.route_key = "MZ (16-bit DOS executable, no PE header)", "dos-exe"
        if 0 < image_size < r.size_bytes:
            r.notes.append("%d bytes follow the declared DOS image (overlay: packed data, extender payload or resources)"
                           % (r.size_bytes - image_size))
    for marker, name in DOS_EXTENDERS:
        if marker in data[:256 * 1024]:
            r.fingerprints.append({"name": name, "hint": "a DOS extender stub; the real program is the LE/LX or "
                                   "appended payload, analyze that as 32-bit code (skill re-native)"})
            break


def identify_content(data: bytes, r: TriageResult) -> None:
    """Refine an 'MZ' or 'unknown' first guess from headers that sit at fixed offsets."""
    try:
        if r.route_key == "native-pe":
            identify_mz(data, r)
        elif r.route_key == "unknown":
            for check in (identify_disc, identify_rom, identify_cue):
                if check(data, r):
                    break
    except (struct.error, IndexError):
        r.notes.append("header too short for the detected format")


def parse_nes(data: bytes, r: TriageResult) -> None:
    if len(data) < 16:
        r.notes.append("NES header truncated")
        return
    mapper = (data[6] >> 4) | (data[7] & 0xF0)
    r.format_details.update({
        "prg_rom_kib": data[4] * 16, "chr_rom_kib": data[5] * 8, "mapper": mapper,
        "nes2_header": (data[7] & 0x0C) == 0x08, "trainer": bool(data[6] & 4), "battery": bool(data[6] & 2),
    })


def parse_n64(data: bytes, r: TriageResult) -> None:
    """Show the title in the canonical big-endian order, whatever order the file has."""
    head = bytearray(data[:0x40])
    if data[:1] == b"\x37":                                  # byte-swapped (.v64): swap every byte pair
        for i in range(0, len(head) - 1, 2):
            head[i], head[i + 1] = head[i + 1], head[i]
    elif data[:1] == b"\x40":                                # little-endian (.n64): reverse every 4 bytes
        for i in range(0, len(head) - 3, 4):
            head[i:i + 4] = head[i:i + 4][::-1]
    if len(head) < 0x40:
        r.notes.append("N64 header truncated")
        return
    r.format_details.update({"title": _text(bytes(head[0x20:0x34])), "game_code": _text(bytes(head[0x3B:0x3F])),
                             "entry_point": "0x%08x" % struct.unpack_from(">I", head, 8)[0]})
    if data[:1] != b"\x80":
        r.notes.append("not in big-endian (.z64) order: convert before loading in Ghidra")


def parse_psx_exe(data: bytes, r: TriageResult) -> None:
    if len(data) < 0x38:
        r.notes.append("PS-X EXE header truncated")
        return
    pc, gp, load, size = struct.unpack_from("<IIII", data, 0x10)
    r.format_details.update({"entry_pc": "0x%08x" % pc, "gp": "0x%08x" % gp, "load_address": "0x%08x" % load,
                             "text_size": size})


CONTENT_PARSERS = {"nes": parse_nes, "n64": parse_n64, "psx-exe": parse_psx_exe}


# ---------------------------------------------------------------------------
# format parsers (all bounds-checked; malformed input yields notes, not crashes)
# ---------------------------------------------------------------------------
UPX_HINT = "decompress a copy with `upx -d -o unpacked.bin <file>`, then triage that"
UPX_INFO = b"$Info: This file is packed with the UPX"
NATIVE_ROUTES = ("native-pe", "native-elf", "macho", "macho-fat", "dotnet")


def upx_marker_near_ends(path: str, data: bytes, size: int) -> bool:
    """UPX! only in the first or last 4 KiB (where UPX puts its headers), never anywhere in the file."""
    if b"UPX!" in data[:4096]:
        return True
    try:
        with open(path, "rb") as f:
            f.seek(max(0, size - 4096))
            return b"UPX!" in f.read(4096)
    except OSError:
        return False


def parse_pe(data: bytes, r: TriageResult) -> None:
    try:
        e_lfanew = u32(data, 0x3C)
        if data[e_lfanew:e_lfanew + 4] != b"PE\x00\x00":
            r.notes.append("MZ header but no PE signature (DOS stub or truncated file)")
            return
        machine, nsec, tstamp = struct.unpack_from("<HHI", data, e_lfanew + 4)
        opt_size, chars = struct.unpack_from("<HH", data, e_lfanew + 20)
        opt = e_lfanew + 24
        pe32plus = u16(data, opt) == 0x20B
        subsystem = u16(data, opt + 68)
        n_rva = u32(data, opt + (108 if pe32plus else 92))
        dd = opt + (112 if pe32plus else 96)
        clr_rva = clr_size = 0
        if n_rva > 14:
            clr_rva, clr_size = struct.unpack_from("<II", data, dd + 14 * 8)
        if n_rva > 4:   # certificate table (file offset, size): lets crypto scan skip the code signature
            r._cert_range = struct.unpack_from("<II", data, dd + 4 * 8)
        r._image_base = struct.unpack_from("<Q", data, opt + 24)[0] if pe32plus else u32(data, opt + 28)
        sec_off = opt + opt_size
        for i in range(min(nsec, 96)):
            o = sec_off + i * 40
            if o + 40 > len(data):
                break
            name = data[o:o + 8].rstrip(b"\x00").decode("latin-1", "replace")
            vsize, vaddr, rsize, rptr = struct.unpack_from("<IIII", data, o + 8)
            sec = {"name": name, "virtual_size": vsize, "raw_size": rsize, "vaddr": vaddr, "raw_ptr": rptr}
            if rsize and rptr + rsize <= len(data):
                sec["entropy"] = shannon_entropy(data[rptr:rptr + rsize])
            r.sections.append(sec)
    except struct.error:
        r.notes.append("PE headers truncated or malformed")
        return

    when = ""
    if 631152000 <= tstamp <= 2208988800:  # 1990..2040 => plausibly a real date
        when = datetime.fromtimestamp(tstamp, timezone.utc).strftime("%Y-%m-%d")
    r.format_details.update({
        "format": "PE32+" if pe32plus else "PE32",
        "arch": PE_MACHINES.get(machine, hex(machine)),
        "image": "DLL" if chars & 0x2000 else "EXE",
        "subsystem": PE_SUBSYSTEMS.get(subsystem, str(subsystem)),
        "timestamp": when or "0x%08x (not a date; often a reproducible-build hash)" % tstamp,
        "dotnet": bool(clr_rva and clr_size),
    })
    if clr_rva and clr_size:
        r.route_key = "dotnet"
        r.file_label += "  ->  .NET managed assembly (CLR header present)"
    names = {s["name"] for s in r.sections}
    if {"UPX0", "UPX1"} & names or b"UPX!" in data[:4096]:
        r.fingerprints.append({"name": "UPX-packed", "hint": UPX_HINT})
    packed = [s["name"] for s in r.sections if s.get("entropy", 0) >= 7.2 and s["raw_size"] > 4096]
    if packed:
        r.notes.append("high-entropy section(s) %s — packed/encrypted code or embedded compressed data" % ", ".join(packed))


def parse_elf(data: bytes, r: TriageResult) -> None:
    try:
        ei_class, ei_data = data[4], data[5]
        e = "<" if ei_data == 1 else ">"
        e_type, e_machine = struct.unpack_from(e + "HH", data, 16)
    except (IndexError, struct.error):
        r.notes.append("ELF header truncated")
        return
    r.format_details.update({
        "format": "ELF64" if ei_class == 2 else "ELF32",
        "endianness": "little" if ei_data == 1 else "big",
        "arch": ELF_MACHINES.get(e_machine, str(e_machine)),
        "type": ELF_TYPES.get(e_type, str(e_type)),
    })
    if r.format_details["arch"] not in ("x86", "x86-64", "AArch64"):
        r.notes.append("non-PC architecture — common in firmware; Ghidra supports it, run it under qemu-user if dynamic analysis is needed")


def parse_macho(data: bytes, r: TriageResult) -> None:
    e = "<" if data[:4] in (b"\xce\xfa\xed\xfe", b"\xcf\xfa\xed\xfe") else ">"
    try:
        cpu, _sub, ftype = struct.unpack_from(e + "iiI", data, 4)
    except struct.error:
        r.notes.append("Mach-O header truncated")
        return
    r.format_details.update({
        "arch": MACHO_CPUS.get(cpu & 0xFFFFFFFF, hex(cpu & 0xFFFFFFFF)),
        "type": MACHO_FILETYPES.get(ftype, str(ftype)),
    })
    if b"__swift5_" in data:
        r.fingerprints.append({"name": "Swift code", "hint": "demangle with `swift demangle`; class/protocol metadata recoverable"})
    if b"__objc_classname" in data or b"__objc_methname" in data:
        r.fingerprints.append({"name": "Objective-C metadata", "hint": "class-dump / `ipsw class-dump` recovers class and method names"})


def lipo_name(cpu: int, sub: int) -> str:
    base, subs = LIPO_ARCHS.get(cpu, (None, {}))
    if base is None:
        return MACHO_CPUS.get(cpu, hex(cpu))
    if not subs:
        return base
    name = subs.get(sub & 0x00FFFFFF)
    return name or "%s (subtype %d)" % (base, sub & 0x00FFFFFF)   # lipo has no name for it


def parse_cafebabe(data: bytes, r: TriageResult) -> None:
    """CA FE BA BE is both Java class magic and Mach-O fat magic. Disambiguate.
    CA FE BA BF is fat64 (64-bit offsets/sizes, 32-byte fat_arch_64 entries)."""
    if len(data) < 8:
        r.file_label, r.route_key = "unknown (truncated CAFEBABE header)", "unknown"
        r.notes.append("truncated header: CAFEBABE magic but fewer than 8 bytes, so neither a fat Mach-O nor a Java class")
        return
    fat64 = data[3] == 0xbf
    word = u32(data, 4, ">")
    if fat64 or word < 45:  # nfat_arch is tiny; a Java class has major version >= 45 here
        r.file_label, r.route_key = "Mach-O universal (fat%s) binary" % ("64" if fat64 else ""), "macho-fat"
        stride = 32 if fat64 else 20
        arches = []
        for i in range(min(word, 16)):
            try:
                cpu, sub = struct.unpack_from(">II", data, 8 + i * stride)
            except struct.error:
                break
            arches.append(lipo_name(cpu, sub))
        r.format_details["slices"] = arches
    else:
        major = u16(data, 6, ">")
        java = {45: "1.1", 46: "1.2", 47: "1.3", 48: "1.4", 49: "5", 50: "6", 51: "7", 52: "8"}
        r.file_label, r.route_key = "Java class file", "java-class"
        r.format_details["class_version"] = "%d (Java %s)" % (major, java.get(major, str(major - 44)))


GO_BUILDINF = b"\xff Go buildinf:"
GO_MODLINE = re.compile(rb"(?<![A-Za-z0-9_])(path|mod|dep)\t([^\t\n]+)(?:\t([^\t\n]*))?")
RUST_CRATE = re.compile(rb"[/\\](?:registry[/\\]src[/\\][^/\\]+|vendor)[/\\]([A-Za-z0-9_\-]+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.\-]+)?)[/\\]")


def _uvarint(buf: bytes, i: int):
    x = shift = 0
    while i < len(buf):
        b = buf[i]
        i += 1
        x |= (b & 0x7F) << shift
        if b < 0x80:
            return x, i
        shift += 7
    raise ValueError("truncated varint")


def _find_in_file(path: str, marker: bytes, chunk: int = 4 * 1024 * 1024) -> int:
    """Offset of the first occurrence of marker anywhere in the file, or -1."""
    with open(path, "rb") as f:
        pos, tail = 0, b""
        while True:
            block = f.read(chunk)
            if not block:
                return -1
            window = tail + block
            i = window.find(marker)
            if i != -1:
                return pos - len(tail) + i
            tail = window[-(len(marker) - 1):]
            pos += len(block)


def go_dependencies(path: str, data: bytes):
    """Go version, main module, and dependency list from the embedded build info."""
    i = data.find(GO_BUILDINF)
    if i != -1:
        block = data[i:i + 65536]
    else:
        off = _find_in_file(path, GO_BUILDINF)
        if off < 0:
            return None
        with open(path, "rb") as f:
            f.seek(off)
            block = f.read(65536)
    info = {"language": "Go"}
    if len(block) > 33 and block[15] & 0x2:          # Go 1.18+: strings stored inline after the header
        try:
            n, j = _uvarint(block, 32)
            info["toolchain"] = block[j:j + n].decode("utf-8", "replace")
        except ValueError:
            pass
    if "toolchain" not in info:
        m = re.search(rb"go1\.\d+(?:\.\d+)?", block) or re.search(rb"go1\.\d+(?:\.\d+)?", data)
        if m:
            info["toolchain"] = m.group(0).decode()
    lines = GO_MODLINE.findall(block) or GO_MODLINE.findall(data)   # older layouts keep modinfo elsewhere
    deps = []
    for kind, mod_path, ver in lines:
        entry = (mod_path + (b" " + ver if ver else b"")).decode("utf-8", "replace")
        if kind == b"path":
            info.setdefault("main_package", entry)
        elif kind == b"mod":
            info.setdefault("main_module", entry)
        elif entry not in deps:
            deps.append(entry)
    info["packages"] = deps
    return info


def rust_dependencies(data: bytes):
    """Crate names and versions leaked through panic/source paths."""
    crates = {}
    for m in RUST_CRATE.finditer(data):
        crates[m.group(1).decode()] = m.group(2).decode()
    if not crates:
        return None
    info = {"language": "Rust", "packages": sorted("%s %s" % kv for kv in crates.items())}
    m = re.search(rb"rustc version (\d+\.\d+\.\d+)", data)
    if m:
        info["toolchain"] = "rustc " + m.group(1).decode()
    return info


ALL_MARKERS = sorted({m for _n, _r, _h, alts in FINGERPRINTS for alt in alts for m in alt} | {DOTNET_BUNDLE_SIG, UPX_INFO})
_OVERLAP = max(len(m) for m in ALL_MARKERS) + 8


class MarkerScanner:
    """Streams the WHOLE file for fingerprint markers.

    Markers often sit far from the start (Electron strings near the end of a
    200+ MB binary, PyInstaller's cookie in the last bytes), so scanning only the
    analysis window would miss them. Chunks overlap so a marker spanning a chunk
    boundary is still found.
    """

    def __init__(self):
        self.found = {}    # marker -> the 8 bytes preceding it (needed for the .NET bundle check)
        self._tail = b""

    def feed(self, chunk: bytes) -> None:
        window = self._tail + chunk
        for m in ALL_MARKERS:
            if m not in self.found:
                i = window.find(m)
                if i != -1:
                    self.found[m] = window[max(0, i - 8):i]
        self._tail = window[-_OVERLAP:]


# Well-known constant tables (the findcrypt idea). Multi-word patterns only, so
# chance matches in 64 MB of data stay negligible. 32-bit tables are listed in
# little-endian (x86/ARM) byte order, with a big-endian variant where common.
CRYPTO_CONSTANTS = [
    ("AES S-box", bytes.fromhex("637c777bf26b6fc53001672bfed7ab76")),
    ("AES inverse S-box", bytes.fromhex("52096ad53036a538bf40a39e81f3d7fb")),
    ("AES T-table", bytes.fromhex("a56363c6847c7cf8")),
    ("AES T-table (big-endian)", bytes.fromhex("c66363a5f87c7c84")),
    ("SHA-256 round constants", bytes.fromhex("982f8a4291443771")),
    ("SHA-256 round constants (big-endian)", bytes.fromhex("428a2f9871374491")),
    ("SHA-256 initial hash", bytes.fromhex("67e6096a85ae67bb")),
    ("SHA-512 round constants", bytes.fromhex("22ae28d7982f8a42")),
    ("SHA-512 initial hash", bytes.fromhex("08c9bcf367e6096a")),
    ("MD5 round constants", bytes.fromhex("78a46ad756b7c7e8")),
    ("MD5 / SHA-1 initial hash", bytes.fromhex("0123456789abcdeffedcba9876543210")),
    ("CRC-32 table", bytes.fromhex("963007772c610eee")),
    ("Blowfish P-array (pi digits)", bytes.fromhex("886a3f24d308a385")),
    ("ChaCha20 / Salsa20 constant", b"expand 32-byte k"),
    ("DES permutation table", bytes([58, 50, 42, 34, 26, 18, 10, 2, 60, 52])),
    ("RSA key or certificate (rsaEncryption OID)", bytes.fromhex("06092a864886f70d010101")),
    ("NIST P-256 curve prime", bytes.fromhex("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff")),
    ("Base64 alphabet", b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"),
]


def find_crypto(data: bytes, r: TriageResult) -> None:
    """Locate known crypto/encoding tables; give PE virtual addresses for jumping in Ghidra."""
    cert = getattr(r, "_cert_range", (0, 0))
    base = getattr(r, "_image_base", None)
    for name, pat in CRYPTO_CONSTANTS:
        hits, start = [], 0
        while len(hits) < 3:
            i = data.find(pat, start)
            if i < 0:
                break
            start = i + 1
            if cert[1] and cert[0] <= i < cert[0] + cert[1]:
                continue                                  # inside the Authenticode signature, not the program
            hit = {"offset": "0x%x" % i}
            if base is not None:
                for s in r.sections:
                    if s.get("raw_ptr", 0) <= i < s.get("raw_ptr", 0) + s.get("raw_size", 0):
                        hit["va"] = "0x%x" % (base + s["vaddr"] + i - s["raw_ptr"])
                        hit["section"] = s["name"]
                        break
            hits.append(hit)
        if hits:
            r.crypto.append({"constant": name, "hits": hits})


def run_fingerprints(found: dict, r: TriageResult) -> None:
    seen = {f["name"] for f in r.fingerprints}
    for name, route, hint, alternatives in FINGERPRINTS:
        if name in seen:
            continue
        matched = [alt for alt in alternatives if all(m in found for m in alt)]
        if not matched:
            continue
        # One stray word (a help text, a launcher, a tool that mentions the marker) is a hint, not proof:
        # it keeps the original route, and a second marker or a stronger one changes it.
        possible = all(len(alt) == 1 and alt[0] in WEAK_SINGLE_MARKERS for alt in matched)
        r.fingerprints.append({"name": name + (" (possible)" if possible else ""), "hint": hint})
        if route and not possible and r.route_key in ("native-pe", "native-elf", "macho", "unknown"):
            r.route_key = route
    prefix = found.get(DOTNET_BUNDLE_SIG, b"")
    if len(prefix) == 8 and struct.unpack("<q", prefix)[0] > 0:
        r.fingerprints.append({"name": ".NET single-file bundle",
                               "hint": "assemblies are embedded in the apphost — open it in ILSpy (supports bundles) and decompile"})
        r.route_key = "dotnet"


# ---------------------------------------------------------------------------
# containers
# ---------------------------------------------------------------------------
def classify_zip(path: str, r: TriageResult) -> None:
    try:
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
            hermes = False
            if "assets/index.android.bundle" in names:
                with zf.open("assets/index.android.bundle") as fh:
                    hermes = fh.read(8) == b"\xc6\x1f\xbc\x03\xc1\x03\x19\x1f"
            ipa_bundle = next((n for n in names if n.startswith("Payload/") and n.endswith(".app/main.jsbundle")), None)
            if ipa_bundle:
                with zf.open(ipa_bundle) as fh:
                    hermes = hermes or fh.read(8) == b"\xc6\x1f\xbc\x03\xc1\x03\x19\x1f"
    except (zipfile.BadZipFile, OSError, RuntimeError, KeyError) as e:
        r.notes.append("ZIP open failed: %s" % e)
        return

    s = set(names)
    low = [n.lower() for n in names]
    kind, route = "generic ZIP", "zip"
    if "AndroidManifest.xml" in s and any(n.startswith("classes") and n.endswith(".dex") for n in names):
        kind, route = "Android APK", "android"
    elif "AndroidManifest.xml" in s and "classes.jar" in s:
        kind, route = "Android library (AAR)", "android"
    elif "base/manifest/AndroidManifest.xml" in s:
        kind, route = "Android App Bundle (AAB)", "android"
    elif any(n.endswith(".apk") for n in names) and ("manifest.json" in s or "info.json" in s):
        kind, route = "split-APK bundle (XAPK/APKM/APKS) — triage base.apk inside", "android"
    elif any(n.startswith("Payload/") and ".app/" in n for n in names):
        kind, route = "iOS app (IPA)", "ios"
    elif "AppxManifest.xml" in s or "AppxMetadata/AppxBundleManifest.xml" in s:
        kind, route = "Windows app package (MSIX/APPX)", "windows-pkg"
    elif "[Content_Types].xml" in s:
        kind, route = "Office Open XML document", "office"
        if any(n.endswith("vbaProject.bin") for n in names):
            r.fingerprints.append({"name": "VBA macros present", "hint": "inspect with `olevba` (oletools) before anything else"})
    elif "META-INF/MANIFEST.MF" in s or any(n.endswith(".class") for n in names):
        kind, route = ("Java WAR" if any(n.startswith("WEB-INF/") for n in names) else "Java JAR"), "java"
    elif any(n.endswith(".dist-info/WHEEL") for n in names):
        kind, route = "Python wheel", "python"
    elif "manifest.json" in s and any(n.endswith(".js") for n in names):
        kind, route = "browser extension (CRX/XPI/zip)", "browser-ext"
    elif any(n.endswith(".asar") for n in names):
        kind, route = "archive containing an Electron app (.asar)", "asar"

    # framework fingerprints from member names (mobile + desktop)
    def has(pred):
        return any(pred(n) for n in low)
    fw = []
    if has(lambda n: n.endswith("libflutter.so") or "flutter.framework/" in n or n.startswith("assets/flutter_assets/")):
        fw.append(("Flutter", "Dart AOT code is in libapp.so / App.framework — use blutter; Java/Kotlin layer is thin"))
    if "assets/index.android.bundle" in s or ipa_bundle:
        fw.append(("React Native" + (" (Hermes bytecode)" if hermes else " (plain JS bundle)"),
                   "the app logic is the JS bundle — " + ("decompile Hermes bytecode with hermes-dec" if hermes else "beautify and read it")))
    if has(lambda n: n.endswith("libil2cpp.so") or n.endswith("global-metadata.dat") or "unityframework.framework/" in n):
        fw.append(("Unity (IL2CPP)", "C# compiled to native — recover types/method names with Il2CppDumper or Cpp2IL, then Ghidra"))
    elif has(lambda n: n.endswith("managed/assembly-csharp.dll")):
        fw.append(("Unity (Mono)", "game code is Assembly-CSharp.dll — decompile with ILSpy"))
    if has(lambda n: n.endswith("libmonodroid.so") or n.startswith("assemblies/") or "libxamarin-app.so" in n or "libassemblies." in n):
        fw.append(("Xamarin / .NET MAUI", "managed .NET assemblies are packed in the APK — extract them (assembly store) then ILSpy"))
    if has(lambda n: n.endswith("cordova.js") or n.endswith("capacitor.config.json")):
        fw.append(("Cordova / Capacitor (web app)", "the app is HTML/JS under assets/www or assets/public — read it directly"))
    if has(lambda n: n.startswith("kotlin/") or n.endswith(".kotlin_module")):
        fw.append(("Kotlin", "Kotlin metadata survives R8 and can restore class names"))
    for name, hint in fw:
        r.fingerprints.append({"name": name, "hint": hint})
    if fw and route in ("android", "ios"):
        r.notes.append("cross-platform framework detected — app logic lives in its container; see skill re-managed or re-game")

    abis = sorted({n.split("/")[1] for n in names if n.startswith("lib/") and n.count("/") >= 2 and n.endswith(".so")})
    dex = sum(1 for n in names if n.startswith("classes") and n.endswith(".dex"))
    r.container = {"type": kind, "entry_count": len(names), "sample_entries": names[:40]}
    if abis:
        r.container["native_abis"] = abis
    if dex:
        r.container["dex_files"] = dex
    r.route_key = route
    r.file_label += "  ->  " + kind


# ---------------------------------------------------------------------------
# strings
# ---------------------------------------------------------------------------
def extract_strings(data: bytes, min_len: int):
    ascii_re = re.compile(rb"[\x20-\x7e]{%d,}" % min_len)
    utf16_re = re.compile(rb"(?:[\x20-\x7e]\x00){%d,}" % min_len)
    out = [m.group(0) for m in ascii_re.finditer(data)]
    out += [m.group(0)[::2] for m in utf16_re.finditer(data)]
    return out


def valid_ipv4(s: bytes) -> bool:
    parts = s.split(b".")
    return all(p.isdigit() and int(p) <= 255 for p in parts) and parts[0] not in (b"0",)


REDACTED = _redact.REDACTED
redact = _redact.redact   # one redaction for triage.py and extract_endpoints.py


def hide_private_key_bodies(strings: list) -> list:
    """Keep the BEGIN line of a PEM private key and drop its base64 body lines."""
    lines = [s.decode("latin-1") for s in strings]
    return [line.encode("latin-1") for line in _redact.drop_private_key_bodies(lines)]


# Fail-closed pass after redact(): the first word after a secret keyword goes even without "=" or ":"
# (api_key "value"); a value redact() already masked (*** or its separator) is left alone.
KEYWORD_FOLLOWER_RE = re.compile(r"""(?i)((?<![A-Za-z0-9])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)"""
                                 r"""\w{0,20}["'>]?\s{0,3}[=:]?\s{0,3}["'<]?)(?![*=:>])[^\s"'&;,<>]+""")


def looks_secret_ish(text: bytes, keyword_pattern) -> bool:
    """A keyword hit (password, api_key ...), a token shape, a Bearer header or a private-key header."""
    decoded = text.decode("latin-1")
    return (keyword_pattern.search(text) is not None or _redact.PEM_BEGIN_RE.search(decoded) is not None
            or _redact.SECRET_SHAPE_RE.search(decoded) is not None or _redact.BEARER_RE.search(decoded) is not None)


def secret_ish_lines(strings: list, keyword_pattern, show_secrets: bool) -> list:
    """The strings that hold a secret-looking word or token, each cut at 80 characters, values masked."""
    found = []
    for s in strings:
        if not looks_secret_ish(s, keyword_pattern):
            continue
        text = s.decode("latin-1", "replace")
        shown = text if show_secrets else KEYWORD_FOLLOWER_RE.sub(r"\1" + REDACTED, redact(text))
        shown = shown[:80]
        if shown not in found:
            found.append(shown)
        if len(found) >= 15:
            break
    return found


def surface_strings(data: bytes, r: TriageResult, min_len: int, top_n: int, show_secrets: bool = False) -> None:
    strings = extract_strings(data, min_len)
    if not show_secrets:
        strings = hide_private_key_bodies(strings)
    # The one masking step: every category but secret-ish searches the redacted strings (so an
    # email cut from "user:pass@host" cannot leak the password); secret-ish needs the originals.
    safe_strings = strings if show_secrets else [redact(s.decode("latin-1")).encode("latin-1", "replace") for s in strings]
    interesting = {}
    for pat, name, pre in INTERESTING_PATTERNS:
        if name == "secret-ish":
            interesting_found = secret_ish_lines(strings, pat, show_secrets)
            if interesting_found:
                interesting[name] = interesting_found
            continue
        source = strings if show_secrets else safe_strings
        joined = b"\n".join(source if pre is None else (s for s in source if pre in s))
        found, seen = [], set()
        for m in pat.finditer(joined):
            s = m.group(0)
            if name == "ipv4" and not valid_ipv4(s):
                continue
            if s not in seen:
                seen.add(s)
                found.append(s.decode("latin-1", "replace"))
            if len(found) >= 15:
                break
        if found:
            interesting[name] = found
    r.interesting = interesting
    sample_pool = strings
    if not show_secrets:
        # A secret inside one of the longest strings would print in full there.
        secret_pattern = next(pat for pat, name, _ in INTERESTING_PATTERNS if name == "secret-ish")
        sample_pool = [s for s in strings if not looks_secret_ish(s, secret_pattern)]
    samples = [s.decode("latin-1", "replace") for s in heapq.nlargest(top_n, sample_pool, key=len)]
    r.sample_strings = [(sample if show_secrets else redact(sample))[:160] for sample in samples]


# ---------------------------------------------------------------------------
# directory mode
# ---------------------------------------------------------------------------
DIR_APP_MARKERS = [
    # Electron ships either resources/app.asar or an unpacked resources/app/ (VS Code
    # does the latter, plus node_modules.asar), so match any of those.
    ("Electron app", lambda p: p.endswith(".asar") or p.endswith("/resources/app/package.json")
     or "electron framework.framework/" in p),
    ("Chromium Embedded Framework (CEF) app", lambda p: p.endswith("/libcef.dll") or p.endswith("/libcef.so")),
    ("NW.js app", lambda p: p.endswith("/nw.dll") or p.endswith("/package.nw")),
    ("Flutter app", lambda p: p.endswith("/flutter_windows.dll") or "/flutter_assets/" in p or "flutter.framework/" in p or p.endswith("/libflutter.so")),
    ("Unity (IL2CPP)", lambda p: p.endswith("/gameassembly.dll") or p.endswith("/global-metadata.dat") or p.endswith("/libil2cpp.so")),
    ("Unity (Mono)", lambda p: p.endswith("/managed/assembly-csharp.dll")),
    ("Godot game", lambda p: p.endswith(".pck")),
    ("Qt app", lambda p: re.search(r"/qt[56]core\.dll$|/libqt[56]core\.so|qtcore\.framework/", p) is not None),
    (".NET app", lambda p: p.endswith(".runtimeconfig.json") or p.endswith(".deps.json")),
    ("PyInstaller one-dir app", lambda p: p.endswith("/base_library.zip")),
    ("embedded Python runtime", lambda p: re.search(r"/python3\d*\.dll$|/libpython3[\d.]*\.(so|dylib)", p) is not None),
    ("Java app (bundled JRE/JARs)", lambda p: p.endswith(".jar") or "/lib/jvm" in p),
    ("Apple app bundle", lambda p: p.endswith("/contents/info.plist") or re.search(r"\.app/info\.plist$", p) is not None),
]
NOTABLE_ROUTES = {"native-pe", "native-elf", "macho", "macho-fat", "dotnet", "android", "zip", "wasm",
                  "java-class", "archive", "firmware", "compressed", "ole", "frameworks",
                  "disc-iso", "disc-psx", "disc-cue", "nes", "snes", "gb", "gba", "n64", "nds", "megadrive",
                  "psx-exe", "dos-exe", "ne-exe", "le-exe"}
# Disc and SNES headers sit past the first 4 KiB, so these extensions get a longer look in directory mode.
DEEP_HEAD_EXTENSIONS = (".iso", ".bin", ".img", ".sfc", ".smc")
# 64 KiB reaches the HiROM header at 0xFFC0; a 512-byte copier header pushes it further
DEEP_HEAD_BYTES = 0x10000 + SNES_COPIER_HEADER


def _is_regular(path: str, follow: bool = False) -> bool:
    """True only for a regular file. FIFOs, sockets and device nodes block or never end on read.
    lstat by default, so a symlink is never regular; follow=True stats the link target."""
    try:
        st = os.stat(path) if follow else os.lstat(path)
    except OSError:
        return False
    return stat.S_ISREG(st.st_mode)


def _inside(path: str, root_real: str) -> bool:
    real = os.path.realpath(path)
    return real == root_real or real.startswith(root_real.rstrip(os.sep) + os.sep)


def triage_directory(root: str, r: TriageResult, max_files: int) -> None:
    r.kind = "directory"
    counts, notable, apps, total, scanned = Counter(), [], {}, 0, 0
    truncated = False
    skipped_special = skipped_out_of_tree = 0
    root_real = os.path.realpath(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in (".git", "node_modules", "__pycache__")]
        for fn in filenames:
            if scanned >= max_files:
                truncated = True
                break
            path = os.path.join(dirpath, fn)
            if os.path.islink(path):
                # in-tree links duplicate files already walked; out-of-tree ones would pull in host files
                if not _inside(path, root_real):
                    skipped_out_of_tree += 1
                continue
            if not _is_regular(path):
                skipped_special += 1     # FIFO, socket or device node: open()/read() would block
                continue
            try:
                size = os.path.getsize(path)
                with open(path, "rb") as f:
                    head = f.read(DEEP_HEAD_BYTES if fn.lower().endswith(DEEP_HEAD_EXTENSIONS) else 4096)
            except OSError:
                continue
            scanned += 1
            total += size
            label, route = detect_magic(head)
            if route in ("native-pe", "unknown"):
                content = TriageResult(path=path)
                content.file_label, content.route_key, content.size_bytes = label, route, size
                identify_content(head, content)
                label, route = content.file_label, content.route_key
            if route == "native-pe" and b"PE\x00\x00" in head:
                tmp = TriageResult(path=path)
                parse_pe(head, tmp)
                if tmp.format_details.get("dotnet"):
                    label, route = ".NET assembly", "dotnet"
            if fn.endswith(".asar"):
                label, route = "Electron archive (.asar)", "asar"
            counts["text/other" if route == "unknown" else route] += 1
            rel = os.path.relpath(path, root).replace("\\", "/")
            relp = "/" + rel.lower()
            for name, pred in DIR_APP_MARKERS:
                if name not in apps and pred(relp):
                    apps[name] = rel
            if route in NOTABLE_ROUTES or route == "asar":
                notable.append((size, rel, label))
        if truncated:
            break
    r.size_bytes = total
    r.file_label = "directory (%d files scanned%s)" % (scanned, ", truncated" if truncated else "")
    r.route_key = "directory"
    r.directory = {
        "files_scanned": scanned,
        "by_route": dict(counts.most_common()),
        "app_markers": [{"name": k, "evidence": v} for k, v in apps.items()],
        "notable_files": [{"size": s, "path": p, "type": l} for s, p, l in heapq.nlargest(20, notable)],
        "skipped_special": skipped_special,
        "skipped_symlink_out_of_tree": skipped_out_of_tree,
    }
    steps = []
    for name in apps:
        if name.startswith("Electron"):
            steps.append(ROUTES["asar"] + " (if the app ships an unpacked resources/app/ folder, read it directly)")
        elif name in ("Flutter app", "Unity (IL2CPP)", "Unity (Mono)", "Godot game", "PyInstaller one-dir app", "embedded Python runtime"):
            steps.append(ROUTES["frameworks"])
        elif name == ".NET app":
            steps.append(ROUTES["dotnet"])
        elif name == "Apple app bundle":
            steps.append(ROUTES["macho"])
    steps.append("Triage the top notable files individually: uv run --no-project python -I triage.py <dir>/<file>")
    r.next_steps = list(dict.fromkeys(steps))


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
def triage_file(path: str, r: TriageResult, args) -> None:
    r.size_bytes = os.path.getsize(path)
    hashers = _hashers()
    scanner = MarkerScanner()
    buf = bytearray()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(4 * 1024 * 1024)
            if not chunk:
                break
            for h in hashers.values():
                h.update(chunk)
            scanner.feed(chunk)
            if len(buf) < args.max_read:
                buf.extend(chunk[: args.max_read - len(buf)])
    data = bytes(buf)
    r.hashes = {k: h.hexdigest() for k, h in hashers.items()}
    if r.size_bytes > len(data):
        r.notes.append("analyzed the first %d MiB only (raise --max-read for more)" % (len(data) // (1024 * 1024)))

    r.entropy = shannon_entropy(data)
    r.entropy_note = entropy_note(r.entropy)
    r.file_label, r.route_key = detect_magic(data[:4096])
    identify_content(data, r)
    if r.route_key in CONTENT_PARSERS:
        CONTENT_PARSERS[r.route_key](data, r)

    if r.route_key == "native-pe":
        parse_pe(data, r)
    elif r.route_key == "native-elf":
        parse_elf(data, r)
    elif r.route_key == "macho":
        parse_macho(data, r)
    elif r.route_key == "cafebabe":
        parse_cafebabe(data, r)
    elif r.route_key == "zip":
        classify_zip(path, r)

    native = r.route_key in NATIVE_ROUTES
    if r.route_key in ("native-pe", "native-elf", "macho", "macho-fat", "dotnet", "unknown"):
        run_fingerprints(scanner.found, r)
        names = {fp["name"] for fp in r.fingerprints}
        if native and "UPX-packed" not in names and (
                UPX_INFO in scanner.found or upx_marker_near_ends(path, data, r.size_bytes)):
            r.fingerprints.append({"name": "UPX-packed", "hint": UPX_HINT})
        deps = (go_dependencies(path, data) if "Go binary" in names else None) or \
               (rust_dependencies(data) if "Rust binary" in names else None)
        if deps:
            r.dependencies = deps
    if native and r.entropy >= 7.2 and not any("entropy" in s for s in r.sections):
        r.notes.append("whole-file entropy %.2f with no section data — likely packed or encrypted; "
                       "look for a packer stub before decompiling" % r.entropy)
    if r.route_key not in ("zip", "archive", "compressed", "resource", "asar"):
        find_crypto(data, r)

    if not args.no_strings:
        surface_strings(data, r, args.min_len, args.strings, args.show_secrets)

    r.next_steps = [ROUTES.get(r.route_key, ROUTES["unknown"])]
    if r.crypto:
        r.next_steps.append("Crypto constants found: jump to each address in Ghidra (or search memory for the "
                            "bytes) and follow xrefs to the routine that uses it")
    if r.dependencies.get("packages"):
        r.next_steps.append("Check the dependency versions for known vulnerabilities "
                            "(osv-scanner, govulncheck for Go, cargo-audit data for Rust)")


def use_utf8_output() -> None:
    """Windows pipes default to the ANSI code page; strings taken from a target may not fit it."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def main(argv=None) -> int:
    use_utf8_output()
    ap = argparse.ArgumentParser(description="Triage a file or directory for reverse engineering.")
    ap.add_argument("path", help="file or directory to triage")
    ap.add_argument("--strings", type=int, default=25, help="how many longest strings to keep (default 25)")
    ap.add_argument("--min-len", type=int, default=5, help="minimum string length (default 5)")
    ap.add_argument("--no-strings", action="store_true", help="skip string extraction")
    ap.add_argument("--max-read", type=int, default=64 * 1024 * 1024,
                    help="max bytes analyzed for strings/entropy/fingerprints (default 64 MiB; hashes always cover the whole file)")
    ap.add_argument("--max-files", type=int, default=20000, help="directory mode: max files to scan (default 20000)")
    ap.add_argument("--show-secrets", action="store_true", help="print secret-shaped strings in full (masked by default)")
    ap.add_argument("--json", action="store_true", help="emit JSON instead of a report")
    args = ap.parse_args(argv)

    if not os.path.exists(args.path):
        print("error: no such file or directory: %s" % args.path, file=sys.stderr)
        return 2

    if not os.path.isdir(args.path) and not _is_regular(args.path, follow=True):
        print("error: not a regular file or directory (FIFO, socket or device?): %s" % args.path, file=sys.stderr)
        return 2

    r = TriageResult(path=os.path.abspath(args.path))
    if os.path.isdir(args.path):
        triage_directory(args.path, r, args.max_files)
    else:
        try:
            triage_file(args.path, r, args)
        except OSError as error:   # locked by another process, or no read right
            print("error: cannot read %s: %s" % (args.path, error.strerror or error), file=sys.stderr)
            return 2

    if args.json:
        print(json.dumps(asdict(r), indent=2))
    else:
        print_report(r)
    return 0


def print_report(r: TriageResult) -> None:
    line = "=" * 72
    print(line)
    print("TRIAGE  " + r.path)
    print(line)
    print("type        : " + r.file_label)
    print("size        : {:,} bytes".format(r.size_bytes))
    for k, v in r.format_details.items():
        print("{:<12}: {}".format(k, v))
    if r.kind == "file":
        print("entropy     : %s/8.0  (%s)" % (r.entropy, r.entropy_note))
        for k, v in r.hashes.items():
            print("{:<12}: {}".format(k, v))
    if r.sections:
        print("-" * 72)
        print("SECTIONS")
        for s in r.sections[:24]:
            ent = "  entropy %.2f" % s["entropy"] if "entropy" in s else ""
            print("  {:<10} raw {:>10,}{}".format(s["name"], s["raw_size"], ent))
    if r.fingerprints:
        print("-" * 72)
        print("FINGERPRINTS")
        for fp in r.fingerprints:
            print("  * %s — %s" % (fp["name"], fp["hint"]))
    if r.crypto:
        print("-" * 72)
        print("CRYPTO / ENCODING CONSTANTS")
        for c in r.crypto:
            where = ", ".join(
                (h["va"] + " (" + h.get("section", "") + ")") if "va" in h else "file " + h["offset"]
                for h in c["hits"])
            print("  * %-44s %s" % (c["constant"], where))
    if r.dependencies:
        d = r.dependencies
        pk = d.get("packages", [])
        print("-" * 72)
        print("DEPENDENCIES  (%s, %d packages)" % (d["language"], len(pk)))
        for k in ("toolchain", "main_module", "main_package"):
            if d.get(k):
                print("  {:<13} {}".format(k + ":", d[k]))
        for p in pk[:20]:
            print("    " + p)
        if len(pk) > 20:
            print("    ... %d more (use --json)" % (len(pk) - 20))
    if r.container:
        c = r.container
        print("-" * 72)
        print("CONTAINER   : %s (%d entries)" % (c["type"], c["entry_count"]))
        if c.get("native_abis"):
            print("native ABIs : " + ", ".join(c["native_abis"]))
        if c.get("dex_files"):
            print("dex files   : %d" % c["dex_files"])
        for name in c["sample_entries"][:12]:
            print("              - " + name)
        if c["entry_count"] > 12:
            print("              ... and %d more" % (c["entry_count"] - 12))
    if r.directory:
        d = r.directory
        print("-" * 72)
        print("BY TYPE     : " + ", ".join("%s=%d" % kv for kv in d["by_route"].items()))
        if d.get("skipped_special") or d.get("skipped_symlink_out_of_tree"):
            print("SKIPPED     : %d special (FIFO/socket/device), %d symlinks leaving the tree"
                  % (d.get("skipped_special", 0), d.get("skipped_symlink_out_of_tree", 0)))
        if d["app_markers"]:
            print("APP MARKERS :")
            for m in d["app_markers"]:
                print("  * %s  (%s)" % (m["name"], m["evidence"]))
        if d["notable_files"]:
            print("NOTABLE FILES (largest code/containers):")
            for nf in d["notable_files"][:15]:
                print("  {:>12,}  {}  [{}]".format(nf["size"], nf["path"], nf["type"]))
    if r.interesting:
        print("-" * 72)
        print("INTERESTING STRINGS")
        for cat, items in r.interesting.items():
            print("  [%s]" % cat)
            for it in items[:10]:
                print("      " + it)
    if r.sample_strings:
        print("-" * 72)
        print("LONGEST STRINGS (sample)")
        for s in r.sample_strings[:MAX_STRINGS_SHOWN]:
            print("  " + s)
    if r.notes:
        print("-" * 72)
        for n in r.notes:
            print("note: " + n)
    print(line)
    print("SUGGESTED NEXT STEPS")
    for s in r.next_steps:
        print("  - " + s)
    print(line)


if __name__ == "__main__":
    raise SystemExit(main())

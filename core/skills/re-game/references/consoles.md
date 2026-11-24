# Console platforms: CPU, Ghidra, debugger, where the code sits

Only images dumped from media you own; never download images or BIOS files. Identify the image with `triage.py` (skill `re-triage`), analyse code with `re-native`. Ghidra ships many processor modules; entries marked community need an extension from its project page, so confirm what is installed before relying on it (`check_tools.py`; Ghidra's import dialog lists loaders). With no loader, import the code as a raw binary with the language and base address below. The emulator's debugger is ground truth for behaviour; record measurements as `measured`.

| Platform | CPU | Ghidra language / loader | Emulator with debugger | Where the executable sits |
|---|---|---|---|---|
| NES | 6502 (2A03) | `6502:LE:16:default`; community NES loader | Mesen, FCEUX | PRG-ROM after the 16-byte iNES header (+512 trainer); the mapper number sets the banking; CHR is graphics |
| SNES | 65816 | community 65816 module and SNES loader | Mesen 2, bsnes-plus | whole ROM; internal header at 0x7FC0 (LoROM) or 0xFFC0 (HiROM), +0x200 with a copier header; reset vector at header +0x3C |
| Game Boy / Color | SM83 | community GhidraBoy (SM83 module + loader) | SameBoy, BGB, Emulicious | whole ROM; entry 0x0100, header 0x0100-0x014F, bank 0 at 0x0000, switchable bank at 0x4000 |
| Game Boy Advance | ARM7TDMI (ARM + Thumb) | `ARM:LE:32:v4t`; raw binary at 0x08000000 (or a community GBA loader) | mGBA | whole ROM; first word is a branch to the entry; some code runs from RAM copies |
| Nintendo 64 | VR4300 (MIPS III, big-endian) | `MIPS:BE:64:default`; community N64 loader | ares, Project64 | ROM in big-endian (.z64) order: convert .v64 or .n64 first; boot code after the header, loaded to 0x80000400; entry at header +0x08 |
| Nintendo DS | ARM946E-S (ARM9) + ARM7TDMI | `ARM:LE:32:v5t` (ARM9), `ARM:LE:32:v4t` (ARM7); community NDS loader | DeSmuME, melonDS | ARM9 and ARM7 binaries at the offsets in the header (0x20 and 0x30) with their load addresses; overlays in the file system (`ndstool -x`) |
| Mega Drive / Genesis | 68000 + Z80 | `68000:BE:32:default`, `Z80:LE:16:default` | BlastEm, Exodus | ROM loaded at 0x000000; vector table 0x000-0x0FF, header 0x100-0x1FF, code from 0x200; the Z80 program is copied into sound RAM |
| PlayStation | R3000A (MIPS I, little-endian) | `MIPS:LE:32:default`; community PS-X EXE loader | DuckStation, pcsx-redux | disc file named by `BOOT=` in SYSTEM.CNF: a PS-X EXE (2 KiB header, load address at +0x18, entry at +0x10); overlays load from other disc files |
| PlayStation 2 | Emotion Engine (MIPS, 64-bit + vector units) | community Emotion Engine module | PCSX2 | ELF named by `BOOT2=` in SYSTEM.CNF; IOP modules (IRX) are separate MIPS ELFs |
| GameCube / Wii | PowerPC (Gekko / Broadway) | `PowerPC:BE:32:default`; community DOL loader | Dolphin | DOL file in the disc image (offsets in the disc header); REL modules load later |
| Dreamcast | SH-4 | `SuperH4:LE:32:default` | Flycast (debugger build) | 1ST_READ.BIN on the disc, loaded at 0x8C010000 |
| PSP | Allegrex (MIPS32, little-endian) | `MIPS:LE:32:default`; community PSP loader | PPSSPP | EBOOT.BIN (PRX/ELF) under PSP_GAME/SYSDIR on the disc image |

Disc images: ISO 9660 (`CD001` at 0x8001, or at 0x9311 in raw 2352-byte BIN sectors) opens with `7z x` into a fresh folder without mounting; a CUE sheet lists the tracks of a BIN set, and the first data track holds the file system. Many games pack their assets in their own archives after that: treat them as unknown formats (`re-start/references/file-formats.md`).

Static recompilation (note): translating a console binary into C or LLVM so it runs natively (examples: N64Recomp, XenonRecomp) is a way to build a port. It needs function boundaries, jump tables and indirect-call targets settled first, and cannot follow self-modifying code or code unpacked at run time; hardware registers (graphics, audio, input) are replaced by the new platform's code. Verify against an emulator trace (skill `re-spec`), and use it only for software you own.

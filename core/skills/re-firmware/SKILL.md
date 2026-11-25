---
name: re-firmware
description: "RE: firmware images: extract, file system, raw images."
---

# Reverse engineering: firmware

Scope, guardrails and evidence rules: skill `re-start`. Work on a copy in `<temp>/re/<target>/`; never write into the repo.

## 1. Identify
`triage.py <image>` (skill `re-triage`) reads the magic numbers: U-Boot uImage (`27 05 19 56`), FDT/device tree (`d0 0d fe ed`), UBI (`UBI#`), SquashFS (`hsqs`, `sqsh`), JFFS2 (`85 19`), plus gzip, LZMA, XZ, cpio, ZIP. Note each hit with its offset (`measured`). A container header (uImage, FIT) gives architecture, OS, compression, load address and entry point: read them with a tool (`rizin -q -c "iI" <file>`, ImHex), never by hand.

## 2. Extract
1. binwalk (v3): `binwalk -e -C "<temp>/re/<target>/extract" <image>`. It has no Windows build: run it under WSL (`wsl binwalk ...`, image at `/mnt/c/...`).
2. Windows without WSL: 7-Zip (`7z x -o"<out>" <image>`) opens SquashFS, cpio, gzip, XZ, ZIP and many vendor containers; for the rest cut a region at a measured offset in ImHex, then 7-Zip it.
3. unblob only under WSL (`unblob -e <out> <image>`); it handles UBI, JFFS2 and nested containers better than 7-Zip.
4. A vendor update file that fails everywhere: look for a header (length, checksum, XOR or AES layer) with `triage.py`; an encrypted payload needs the key from the device's own updater (read it from that binary with `re-native`), only for firmware of a device the owner owns, never guessed or brute-forced.

## 3. Walk the file system
Search the extracted root with `rg` and `fd`; read single files.
- Boot: `/etc/inittab`, `/etc/init.d/`, `rcS`, systemd units, `/etc/rc.local`: which programs start, in which order, with which arguments.
- Services and ports: init scripts, `inetd.conf`, `xinetd.d`, listening programs named in scripts.
- Web roots: `/www`, `/var/www`, `/usr/share/www`, CGI folders, lighttpd/nginx/uhttpd configs.
- Configs: `/etc`, `/usr/etc`, `/mnt`, `/config`. `extract_endpoints.py <root>` (skill `re-triage`) lists URLs, hostnames and secret-shaped strings with the values masked. Never write a secret value into notes; never use `--show-secrets`.
- Binaries and libraries: identify with `triage.py`, then `re-native` for the programs that matter (start with those the init scripts and the web server call).

## 4. Raw images (no header)
Find the architecture first: `rizin -q -c "e asm.arch=arm; e asm.bits=32; pd 40" <image>` for each candidate (arm, arm 64, mips little and big endian, ppc, x86, riscv); the right one shows function prologues, plausible branches and no runs of invalid instructions. Search strings and prologue bytes with rizin's `/` commands. Load address: find absolute pointers into the image (string tables, jump tables) and take the base that makes most of them land on strings or code; count them with a short script. Then import the image in Ghidra with that processor and base (`re-native`, language chosen by hand). A base is `measured` only with the pointer counts; otherwise `inferred`.

## 5. Read binaries
`re-native` for each ELF (headless Ghidra export, rename table in `FINDINGS.md`). Embedded Linux programs are usually ELF for ARM, AArch64, MIPS or PowerPC.

## 6. Run one program (optional)
QEMU user mode runs a foreign-architecture ELF without booting the device: `qemu-arm -L "<root>" "<root>/bin/prog" <args>` (also `qemu-aarch64`, `qemu-mips`, `qemu-mipsel`, ...). Only where installed (`check_tools.py`): the Windows QEMU package ships system emulators; the `qemu-<arch>` user-mode programs are usually under WSL (`apt install qemu-user`). Follow the sandbox rules of `re-dynamic`, no network. A program that wants a device node or NVRAM fails by design: record what it asked for (`observed`); do not fake the hardware without the owner's say. A full system boot (`qemu-system-*`) only after kernel and board are known.

## Windows notes
- Linux file systems hold symlinks, device nodes and permissions: extract under WSL when those matter; 7-Zip on Windows turns symlinks into small files or skips them.
- Names with `:` or reserved names (`nul`, `con`, `aux`) cannot exist on NTFS, and names differing only in case collide: extract into the WSL file system (`~/re/<target>`), read from there (`\\wsl$\...`), copy out only what you need.

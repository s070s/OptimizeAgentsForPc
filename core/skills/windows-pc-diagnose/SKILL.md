---
name: windows-pc-diagnose
description: Use when Windows crashes, freezes or boots slowly. Not for setup (fresh-pc-setup).
---

# Windows PC diagnosis

Read-only first: collect evidence, name the likely cause from it, and only then propose fixes. Nothing changes on the PC until the owner approves a named fix (see "Fixes").

Neighbours: installs and the toolkit go to skill fresh-pc-setup, shell, encoding and process-kill traps to skill windows-agent-traps, slow Node/npm/builds to skill windows-dev-env.

## 1. Collect (read-only, no elevation)
Run `pwsh -NoProfile -NonInteractive -File "{{agents:skills-dir}}/windows-pc-diagnose/scripts/collect.ps1" -Days 7` (more days for a rare problem). It reads the System log (Kernel-Power 41 = restart without a clean shutdown, EventLog 6008 = unexpected shutdown, BugCheck 1001 = blue screen), the Application log (Application Error 1000 = crash, Application Hang 1002 = freeze), the reliability records (`Win32_ReliabilityRecords`), the startup items (`Win32_StartupCommand` and the Run keys), `Get-PhysicalDisk` health and the OS build. It prints a short summary and the report path (JSON under `{{agents:temp-git-bash}}/windows-pc-diagnose`). A section that needs an elevated prompt or is unavailable says `skipped` with the reason: report it, do not work around it.

## 2. Read the report with filters
Never print the whole report. Query it with `jq`, for example `jq '.systemEvents.data | group_by(.id) | map({id: .[0].id, count: length, last: .[-1].time})' <report>`; `.applicationEvents.data | group_by(.message | capture("Faulting module name: (?<m>[^,]+)").m)` for the faulting module. Look for patterns: the same faulting module or driver, the same time of day, a crash right after a boot or update, a 41 with no 1001 (power or hardware), a disk whose health is not `Healthy`. Cite event IDs and timestamps as the evidence for each claim, and say what the report cannot show.
Privacy: copy only what the diagnosis needs into the summary: no user names, serial numbers or keys. BitLocker recovery keys are never read or printed.

## 3. Read-only health checks
Run before any repair; they change nothing but need an elevated prompt, so the owner runs them (section 5) unless the shell is already elevated: `DISM /Online /Cleanup-Image /CheckHealth`, then `DISM /Online /Cleanup-Image /ScanHealth`, then `sfc /verifynonly`. Also read-only: `Get-Volume` (free space), `chkdsk <drive>:` without `/f` (reports only), `Get-PhysicalDisk | Get-StorageReliabilityCounter` (wear, errors; may need elevation). `RestoreHealth` and `sfc /scannow` are repairs: they are fixes (section 4).

## 4. Fixes: ask first, rollback first
Present the likely cause, then each fix as one named step: what it changes, why the evidence points to it, its rollback. Run a fix only after the owner approves that step, and prepare its rollback before it runs:
| Fix | Rollback prepared first |
|---|---|
| Registry edit | `reg export "<exact key>" "<temp>\<name>.reg"` of that key (a restore point too for several keys); undo = `reg import`. Never edit without the export. |
| Driver update or rollback | Note the current version (`Get-CimInstance Win32_PnPSignedDriver` filtered to the device) and keep the old package; undo = Device Manager rollback or reinstall that version. |
| Network reset (`netsh winsock reset`, `netsh int ip reset`, `ipconfig /flushdns`) | Save `netsh interface ip dump > <temp>\net.txt` and the adapter settings first; undo = `netsh -f <temp>\net.txt`; needs a reboot. |
| Service start type | Record `Get-Service <name> | Select StartType`; undo = `Set-Service <name> -StartupType <old>`. |
| Startup item off | Record the item's name, command and location from the report; undo = turn it back on. |
| `DISM /Online /Cleanup-Image /RestoreHealth`, `sfc /scannow` | Restore point first (`Checkpoint-Computer`, elevated); both need an elevated prompt. |
Hard limits: never disable security software, Windows Update, Defender or BitLocker, and never edit the registry without an export first. Keep a fix to the one the evidence supports; re-run the collector afterwards to compare.

## 5. Steps only the owner can do
List these with exact clicks or commands, say why (elevation, reboot or GUI), and wait:
- An elevated prompt: Start, type `PowerShell`, right-click, Run as administrator; then the section 3 commands or an approved fix.
- Clean boot: Win+R, `msconfig`, Services tab, tick Hide all Microsoft services, Disable all; Startup tab, Open Task Manager, disable the items; restart. Undo: Normal startup in the General tab, re-enable, restart.
- Device Manager driver rollback: Win+X, Device Manager, the device, Properties, Driver tab, Roll Back Driver.
- BitLocker recovery prompt: the owner finds the recovery key in their Microsoft account or their records and types it; the agent never reads or prints it. Before BIOS or firmware changes the owner suspends BitLocker (`Suspend-BitLocker -MountPoint C: -RebootCount 1`, elevated).
- A restore point or any repair when the shell is not elevated.

## Gotchas
- Kernel-Power 41 only says the PC restarted without a clean shutdown; the cause is in the events before it (a 1001 means a blue screen, none means power or hardware).
- Event messages vary by Windows language: filter on IDs and providers, not on message text, except to pick out the faulting module.
- A "skipped" section is not a healthy section.
- SSD: do not defragment; for TRIM check `fsutil behavior query DisableDeleteNotify` (0 = on, read-only).

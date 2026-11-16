---
name: rules-powershell
description: "Use before writing, editing or running PowerShell: .ps1, .psm1, .psd1 files and pwsh commands. Script header, naming, output and analyzer rules."
---

- PowerShell: scripts are `.ps1`, never `.bat`/`.cmd`: `#Requires -Version 7`, `[CmdletBinding()] param(…)`, `Set-StrictMode -Version 3.0` (not Latest: a newer PowerShell can add checks to Latest and break a working script), `$ErrorActionPreference = 'Stop'`, `$PSNativeCommandUseErrorActionPreference = $true`, Verb-Noun names with a singular noun (the analyzer's `-Fix` renames a plural definition but not its calls, which breaks the script), `Write-Output` (never `Write-Host` for data); run `pwsh -NoProfile -NonInteractive -File <script>` / `-Command "<cmd>"` (from the shell tool: single-quote it; an inline `-Command` starts with `$ErrorActionPreference="Stop";` so a failing cmdlet exits non-zero) — fast, never blocks; data out as `ConvertTo-Json -Compress -Depth 5` → jq; `Invoke-ScriptAnalyzer -Path <file> -Fix` before done.

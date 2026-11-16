#Requires -Version 7.3
<#
.SYNOPSIS
Copies one client's live native config back into clients/<client>/files/, so git shows what changed.
.DESCRIPTION
Run it on the PC whose config is the source of truth, then review `git status` and commit. Only native config comes
back (Claude Code: settings.json and plugins.json; OpenCode: opencode.json and env.json, each with its .meta.json):
skills, hooks, scripts and rules are edited in the repo and installed with install.ps1 (`install.ps1 -DryRun` lists
live files that differ).
No secret reaches the repo: values whose name or value looks secret are left out (their names go to the client's
.meta.json file), per-PC keys are left out, and this PC's config-dir path is replaced by the tokens <CFG> and <CFGW>.
.EXAMPLE
pwsh -NoProfile -NonInteractive -File .\sync.ps1 -Client claude -DryRun
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('claude', 'opencode')]
    [string]$Client,
    # The live config dir; default: the client's own (from its manifest and environment).
    [string]$ConfigDir,
    # The repo the config is written into; default: this script's repo.
    [string]$RepoDir = $PSScriptRoot,
    [switch]$DryRun,
    # Overwrite repo files that are newer than the live copy (changes install.ps1 has not applied yet).
    [switch]$Force
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

# -RepoDir is only where the export goes; manifests, phrases and the client scripts come from this script's own repo
# ($RepoDir from here on, as installer/common.ps1 expects).
$ExportRepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
. (Join-Path $RepoDir 'installer\common.ps1')

# A value stays on this PC (only its name goes to the .meta.json file) when its name or its value looks secret.
# Short words count only as a whole _-separated part of the name (NODE_PATH, PYTHONPATH and AUTO_CONNECT are not secrets).
$SecretNamePattern = '(?i)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|HEADER|COOKIE|SESSION)|(^|_)(PAT|PWD|DSN|CONN|CONNSTR|CONNECTION)(_|$)'
# Matched case-sensitively; (?i) marks the patterns that ignore case.
$SecretValuePatterns = @(
    # an Authorization value, alone or inside a header list
    '(?i)\b(Bearer|Basic)\s+\S'
    # a URL with user:password@
    '(?i)[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@'
    # a known token prefix (sk- also covers sk-ant-)
    '(?<![A-Za-z0-9])(ghp_|gho_|ghs_|github_pat_|sk-|xox[abpsr]-|AKIA|AIza|glpat-|npm_)[A-Za-z0-9_-]{8,}'
    # a JWT
    'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.'
)
# One long random-looking word: letters and digits mixed, no dot (dotted model or host ids are not secrets). Used for
# values of a name -> value map (env values, mcp headers and environment), where such a word is a token.
$LongWordPattern = '^(?=[^0-9]*[0-9])(?=[^A-Za-z]*[A-Za-z])[A-Za-z0-9+/=_-]{32,}$'
# {env:NAME} and {file:path} only name where a value comes from; they hold no secret themselves.
$ReferencePattern = '\{(env|file):[^}]*\}'

$ClientManifest = Read-ClientManifest $Client
if (-not $ConfigDir) { $ConfigDir = Get-ClientConfigDir $ClientManifest }
$ConfigDirAsGiven = $ConfigDir.TrimEnd('\', '/')
$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$Target = Join-Path $ExportRepoDir "clients\$Client\files"
# The config dir only as a whole path: followed by a separator, the end, or a character that does not continue a
# folder name (space, quote, bracket, wildcard), so a sibling such as .claude-other or .claude.json keeps its path.
$WholePathEnd = '(?=$|[\\/\s"''`;,|()<>\[\]{}*?:])'
# GetFullPath expands an 8.3 short name (C:\Users\RUNNER~1), while the config may hold the form the caller gave: both count.
$ConfigDirForms = @(@($ConfigDir, $ConfigDirAsGiven) | Where-Object { [IO.Path]::IsPathRooted($_) } | Select-Object -Unique)

function Get-ConfigDirPattern([string]$Separator) {
    $alternatives = @($ConfigDirForms | ForEach-Object { [regex]::Escape($_.Replace('\', '/').Replace('/', $Separator)) })
    return '(?i)(?:' + ($alternatives -join '|') + ')' + $WholePathEnd
}
$ForwardConfigDirPattern = Get-ConfigDirPattern '/'
$BackslashConfigDirPattern = Get-ConfigDirPattern '\'

function Write-ExportFile([string]$Path, [string]$Text) {
    if ($DryRun) { Write-Output "dry-run: write $Path"; return }
    Write-Utf8LfFile $Path $Text
}

# Replaces this PC's config-dir path by tokens in every string of a parsed JSON tree, object keys included.
function ConvertTo-PortableNode($Node) {
    if ($Node -is [string]) {
        return [regex]::Replace([regex]::Replace($Node, $ForwardConfigDirPattern, $ForwardToken), $BackslashConfigDirPattern, $BackslashToken)
    }
    if ($Node -is [System.Collections.IDictionary]) {
        $copy = [ordered]@{}
        foreach ($key in @($Node.Keys)) { $copy[(ConvertTo-PortableNode $key)] = ConvertTo-PortableNode $Node[$key] }
        return $copy
    }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { $list.Add((ConvertTo-PortableNode $item)) }
        return , $list
    }
    return $Node
}

function Test-SecretValue([string]$Value, [bool]$IncludeLongWord) {
    $trimmed = ([regex]::Replace($Value, $ReferencePattern, '')).Trim()
    if (@($SecretValuePatterns | Where-Object { $trimmed -cmatch $_ }).Count -gt 0) { return $true }
    return $IncludeLongWord -and $trimmed -cmatch $LongWordPattern
}

# Names of the entries of a name -> string map that the repo copy leaves out, sorted. A value that is only a
# {env:}/{file:} reference (optionally after Bearer or Basic) stays.
function Get-SecretName([System.Collections.IDictionary]$Map) {
    $names = foreach ($name in @($Map.Keys)) {
        $value = "$($Map[$name])"
        $isReference = $value -match $ReferencePattern -and ([regex]::Replace($value, $ReferencePattern, '')).Trim() -in @('', 'Bearer', 'Basic')
        if ($isReference) { continue }
        if ($name -match $SecretNamePattern -or (Test-SecretValue $value $true)) { $name }
    }
    return @($names | Sort-Object)
}

# The repo copy of a file sync rebuilds (what the last sync wrote, or a pull); $null when there is none.
function Read-RepoJson([string]$Name) {
    return Read-JsonFile (Join-Path $Target $Name)
}

# The inventory: the live installed copy, else this repo's, rendered for the client.
function Read-SyncInventory {
    $livePath = Join-Path $ConfigDir 'skills\fresh-pc-setup\inventory.json'
    if (Test-Path -LiteralPath $livePath) { return Read-JsonFile $livePath }
    return Read-JsonFile (Join-Path $ToolkitDir 'inventory.json')
}

# An export is ahead in the repo when the repo copy differs from what sync would write and is newer than every live
# file it is rebuilt from (pulled or edited in the repo, and not installed on this PC yet).
function Test-RepoAheadExport($Export) {
    if (-not $Export.checkAhead -or $null -eq $Export.text) { return $false }
    $repoPath = Join-Path $Target $Export.name
    if (-not (Test-Path -LiteralPath $repoPath)) { return $false }
    $repoText = [IO.File]::ReadAllText($repoPath) -replace "`r`n", "`n"
    if ($repoText -eq $Export.text) { return $false }
    $repoTime = (Get-Item -LiteralPath $repoPath).LastWriteTimeUtc
    $newerLive = @($Export.livePaths | Where-Object { (Test-Path -LiteralPath $_) -and (Get-Item -LiteralPath $_).LastWriteTimeUtc -ge $repoTime })
    return $newerLive.Count -eq 0
}

# One file sync writes: its name under clients/<client>/files, the text ($null = absent on this PC, nothing written),
# the live files it is rebuilt from, whether a newer repo copy stops the sync, and the line printed after writing it.
function ConvertTo-ExportRecord([string]$Name, $Text, [string[]]$LivePaths, [bool]$CheckAhead, [string]$Summary) {
    return [ordered]@{ name = $Name; text = $Text; livePaths = @($LivePaths); checkAhead = $CheckAhead; summary = $Summary }
}

if (-not (Test-Path -LiteralPath $ConfigDir -PathType Container)) { throw "Config dir not found: $ConfigDir" }
Write-Output "sync $ConfigDir -> $Target$(if ($DryRun) { ' (dry run)' })"
$ToolkitStaging = Join-Path ([IO.Path]::GetTempPath()) "$SelectionFolderName\sync-$Client-$PID"
try {
    $ToolkitDir = Expand-ToolkitTree $Client $ToolkitStaging
    . (Join-Path $ToolkitDir 'scripts\shared.ps1')
    . (Join-Path $RepoDir "clients\$Client\sync.ps1")
    $exports = @(Get-ClientExport)
}
finally {
    if (Test-Path -LiteralPath $ToolkitStaging) { Remove-Item -LiteralPath $ToolkitStaging -Recurse -Force -ErrorAction SilentlyContinue }
    $stagingParent = Split-Path -Parent $ToolkitStaging
    if ((Test-Path -LiteralPath $stagingParent) -and -not (Get-ChildItem -LiteralPath $stagingParent -Force)) { Remove-Item -LiteralPath $stagingParent -Force -ErrorAction SilentlyContinue }
}
$repoAhead = @($exports | Where-Object { Test-RepoAheadExport $_ } | ForEach-Object { $_.name })
if ($repoAhead.Count -gt 0) {
    $message = "$($repoAhead.Count) repo file(s) are newer than the live copy; run install.ps1 -Clients $Client first, or -Force to overwrite: $($repoAhead -join ', ')"
    if (-not $Force -and -not $DryRun) { throw $message }
    Write-Warning $message
}
foreach ($export in $exports) {
    if ($null -eq $export.text) { Write-Output $export.summary; continue }
    Write-ExportFile (Join-Path $Target $export.name) $export.text
    if ($export.summary) { Write-Output $export.summary }
}
if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Output "--- git status (clients/$Client/files)"
    $PSNativeCommandUseErrorActionPreference = $false
    git -C $ExportRepoDir -c color.ui=never status --short -- "clients/$Client/files"
}

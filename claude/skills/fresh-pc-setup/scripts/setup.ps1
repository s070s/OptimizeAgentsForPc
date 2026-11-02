#Requires -Version 7
<#
.SYNOPSIS
    Installs or repairs the standard Windows toolkit. Idempotent: every step skips what is already present.
.DESCRIPTION
    The tools and their tiers come from ../inventory.json. Without -Only it installs the essentials plus the optional
    tools this PC chose (pc-profile.json in the Claude config dir, written by bootstrap.ps1), or every tool when no
    choice was recorded.
.EXAMPLE
    pwsh -NoProfile -NonInteractive -File .\setup.ps1 -DryRun -Only hyperfine
#>
[CmdletBinding()]
param([string[]]$Only, [switch]$DryRun)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$InventoryPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'inventory.json'
$ConfigDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$PcProfilePath = Join-Path $ConfigDir 'pc-profile.json'
# winget exit codes that mean "nothing to do": already installed, no applicable update
$WingetOkCodes = @(0, -1978335135, -1978335189)
$GitSettings = [ordered]@{
    'core.longpaths'      = 'true'
    'merge.conflictStyle' = 'zdiff3'
}
$DeltaGitSettings = [ordered]@{
    'core.pager'             = 'delta'
    'interactive.diffFilter' = 'delta --color-only'
    'delta.navigate'         = 'true'
}
$PwshProfileLines = @{
    mise   = 'mise activate pwsh | Out-String | Invoke-Expression'
    direnv = 'Invoke-Expression "$(direnv hook pwsh)"'
}
$BashProfileLines = @{
    mise   = 'eval "$(mise activate bash)"'
    direnv = 'eval "$(direnv hook bash)"'
}
$Failures = [System.Collections.Generic.List[string]]::new()
$IsDryRun = $DryRun.IsPresent

function Invoke-Step {
    param([string]$Description, [scriptblock]$Action)
    if ($IsDryRun) {
        Write-Output "DRY RUN: $Description"
        return
    }
    try {
        & $Action
        Write-Output "ok: $Description"
    }
    catch {
        $Failures.Add("$Description -> $($_.Exception.Message)")
        Write-Output "FAILED: $Description"
    }
}

# Ids to install: -Only, else essentials + the optional ids recorded for this PC, else everything.
function Get-SelectedTool {
    param([object[]]$Tools, [string[]]$OnlyIds)
    $knownIds = @($Tools | ForEach-Object { $_['id'] })
    if ($OnlyIds) {
        # pwsh -File passes "a,b" as one string
        $requested = @($OnlyIds | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
        $unknown = @($requested | Where-Object { $_ -notin $knownIds })
        if ($unknown.Count -gt 0) { throw "unknown tool id(s): $($unknown -join ', '); known: $($knownIds -join ', ')" }
        return @($Tools | Where-Object { $_['id'] -in $requested })
    }
    if (-not (Test-Path -LiteralPath $PcProfilePath)) { return $Tools }
    $pcProfile = Get-Content -LiteralPath $PcProfilePath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
    if (-not $pcProfile.Contains('selection')) { return $Tools }
    $chosenOptional = @($pcProfile['selection']['optional'])
    return @($Tools | Where-Object { $_['tier'] -eq 'essential' -or $_['id'] -in $chosenOptional })
}

function Install-WingetPackage {
    param([string]$Id)
    Invoke-Step "winget install -e --disable-interactivity --accept-package-agreements --accept-source-agreements $Id" {
        $PSNativeCommandUseErrorActionPreference = $false
        winget install -e --disable-interactivity --accept-package-agreements --accept-source-agreements $Id | Out-Null
        if ($LASTEXITCODE -notin $WingetOkCodes) { throw "winget exit code $LASTEXITCODE" }
    }
}

function Add-MiseShimPath {
    $shims = "$env:LOCALAPPDATA\mise\shims"
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $shims) {
        Invoke-Step 'mise shims on the user PATH' {
            [Environment]::SetEnvironmentVariable('Path', "$shims;" + $userPath, 'User')
        }
    }
    if (($env:Path -split ';') -notcontains $shims) {
        Invoke-Step 'mise shims on this session PATH' { $env:Path = "$shims;$env:Path" }
    }
}

function Install-MiseTool {
    param([string]$Tool)
    Invoke-Step "mise use -g $Tool" { mise use -g $Tool }
}

function Install-PowerShellModule {
    param([string]$Name)
    if (Get-Module -ListAvailable -Name $Name) { return }
    Invoke-Step "Install-Module $Name -Scope CurrentUser -Force" {
        Install-Module $Name -Scope CurrentUser -Force
    }
}

function Install-DotnetTool {
    param([string]$Name)
    if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
        Write-Output "skip: $Name needs dotnet; install the .NET SDK per global.json (else latest LTS) first"
        return
    }
    $installedTools = dotnet tool list -g | Out-String
    if ($installedTools -match [regex]::Escape($Name)) { return }
    Invoke-Step "dotnet tool install -g $Name" { dotnet tool install -g $Name }
}

function Add-ProfileLine {
    param([string]$ProfilePath, [string[]]$Lines)
    $existing = if (Test-Path -LiteralPath $ProfilePath) { Get-Content -LiteralPath $ProfilePath -Raw } else { '' }
    foreach ($line in $Lines) {
        if ($null -ne $existing -and $existing.Contains($line)) { continue }
        Invoke-Step "add to ${ProfilePath}: $line" {
            New-Item -ItemType Directory -Force (Split-Path -Parent $ProfilePath) | Out-Null
            Add-Content -LiteralPath $ProfilePath -Value $line -Encoding utf8NoBOM
        }
    }
}

function Initialize-GitSetting {
    param([System.Collections.IDictionary]$Settings)
    foreach ($key in $Settings.Keys) {
        $value = $Settings[$key]
        Invoke-Step "git config --global $key `"$value`"" { git config --global $key $value }
    }
}

$inventory = Get-Content -LiteralPath $InventoryPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
$selected = @(Get-SelectedTool -Tools @($inventory['tools']) -OnlyIds $Only)
$selectedIds = @($selected | ForEach-Object { $_['id'] })
Write-Output "tools: $($selectedIds -join ', ')"

foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'winget' })) { Install-WingetPackage $tool['package'] }

$miseTools = @($selected | Where-Object { $_['kind'] -eq 'mise' })
if ($miseTools.Count -gt 0) {
    Add-MiseShimPath
    foreach ($tool in $miseTools) { Install-MiseTool $tool['package'] }
    Invoke-Step 'mise reshim' { mise reshim }
}

foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'psmodule' })) { Install-PowerShellModule $tool['package'] }
foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'dotnet-tool' })) { Install-DotnetTool $tool['package'] }

$profileTools = @('mise', 'direnv' | Where-Object { $_ -in $selectedIds })
Add-ProfileLine $PROFILE @($profileTools | ForEach-Object { $PwshProfileLines[$_] })
Add-ProfileLine (Join-Path $HOME '.bashrc') @($profileTools | ForEach-Object { $BashProfileLines[$_] })
if ('git' -in $selectedIds) {
    Initialize-GitSetting $GitSettings
    if ('delta' -in $selectedIds) { Initialize-GitSetting $DeltaGitSettings }
}

Invoke-Step 'browser-profiles folder' {
    New-Item -ItemType Directory -Force "$env:TEMP\claude\browser-profiles" | Out-Null
}

# MCP servers are added per project (-s local) when first needed, never here.
if ($Failures.Count -gt 0) {
    Write-Output "FAILED STEPS ($($Failures.Count)):"
    $Failures | ForEach-Object { Write-Output "  $_" }
    exit 1
}
Write-Output 'setup complete'

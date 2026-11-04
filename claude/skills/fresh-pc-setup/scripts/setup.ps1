#Requires -Version 7
<#
.SYNOPSIS
    Installs or repairs the standard Windows toolkit. Idempotent: every step skips what is already present.
.DESCRIPTION
    The tools, their tiers and groups come from ../inventory.json. Always installs the essentials. -Only adds the named
    groups or tools; without it, the optional tools this PC chose (pc-profile.json in the Claude config dir, written by
    bootstrap.ps1). A chosen tool brings the runtime it needs. Reference items are listed, never installed.
.EXAMPLE
    pwsh -NoProfile -NonInteractive -File .\setup.ps1 -DryRun -Only python,hyperfine
#>
[CmdletBinding()]
param([string[]]$Only, [switch]$DryRun)

# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

. (Join-Path $PSScriptRoot 'inventory.ps1')
. (Join-Path $PSScriptRoot 'shared.ps1')
$InventoryPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'inventory.json'
$ConfigDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$PcProfilePath = Join-Path $ConfigDir 'pc-profile.json'
# winget exit codes that mean "nothing to do": already installed, no applicable update
$WingetOkCodes = @(0, -1978335135, -1978335189)
# 0x8A150109 INSTALL_REBOOT_REQUIRED_TO_FINISH: installed; Windows finishes it at the next restart
$WingetRebootCode = -1978334967
# --no-upgrade: a package already installed (Git, PowerShell) is left alone; upgrading it asks for admin and replaces
# files in use. Upgrades are the user's call (winget upgrade).
$WingetInstallArguments = @('install', '-e', '--no-upgrade', '--disable-interactivity', '--accept-package-agreements', '--accept-source-agreements')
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

# Names the optional choice comes from: -Only, else the ones recorded for this PC, else none (essentials only).
function Get-RequestedName {
    param($Inventory, [string[]]$OnlyNames)
    if ($OnlyNames) { return $OnlyNames }
    if (-not (Test-Path -LiteralPath $PcProfilePath)) { return @() }
    $pcProfile = Get-Content -LiteralPath $PcProfilePath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
    if (-not $pcProfile.Contains('selection')) { return @() }
    # Names dropped from the inventory since the choice was recorded are ignored.
    $knownNames = @(Get-InventoryItem $Inventory | ForEach-Object { Get-PluginName $_['id'] })
    return @($pcProfile['selection']['optional'] | Where-Object { $_ -in $knownNames })
}

function Get-SelectedTool {
    param($Inventory, [string[]]$OnlyNames)
    $requested = @(Get-RequestedName -Inventory $Inventory -OnlyNames $OnlyNames)
    $chosen = @(Resolve-InventoryName -Inventory $Inventory -Names $requested)
    return @($Inventory['tools'] | Where-Object { $_['tier'] -eq 'essential' -or $_['id'] -in $chosen })
}

# Tools another chosen tool needs install first (cargo-binstall before the cargo: tools).
function Get-NeededFirst {
    param([object[]]$Tools)
    $neededIds = @($Tools | ForEach-Object { Get-ItemDependency $_ })
    return @(@($Tools | Where-Object { $_['id'] -in $neededIds }) + @($Tools | Where-Object { $_['id'] -notin $neededIds }))
}

# winget installs change the registry PATH; runtimes they add (go, dotnet, ruby) must be visible to mise right away.
function Add-RegistryPathToSession {
    $registryPath = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $missing = @($registryPath -split ';' | Where-Object { $_ -and $_ -notin ($env:Path -split ';') })
    if ($missing.Count -gt 0) { $env:Path = $env:Path + ';' + ($missing -join ';') }
}

function Install-WingetPackage {
    param([string]$Id)
    Invoke-Step "winget $($WingetInstallArguments -join ' ') $Id" {
        $PSNativeCommandUseErrorActionPreference = $false
        winget @WingetInstallArguments $Id | Out-Null
        if ($LASTEXITCODE -eq $WingetRebootCode) { Write-Output "note: restart Windows to finish installing $Id"; return }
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
    param([string]$Name, [string]$MinimumVersion = '0.0')
    if (Get-Module -ListAvailable -Name $Name | Where-Object { $_.Version -ge [version]$MinimumVersion }) { return }
    Invoke-Step "Install-Module $Name -MinimumVersion $MinimumVersion -Scope CurrentUser -Force" {
        # Windows ships Pester 3.4 signed by another publisher; a newer major version needs -SkipPublisherCheck.
        Install-Module $Name -MinimumVersion $MinimumVersion -Scope CurrentUser -Force -SkipPublisherCheck
    }
}

# $NewLine: LF for profiles a POSIX shell reads (bash runs a CR as part of the command).
function Add-ProfileLine {
    param([string]$ProfilePath, [string[]]$Lines, [string]$NewLine)
    if (-not $NewLine) { throw 'Add-ProfileLine needs -NewLine' }
    foreach ($line in $Lines) {
        # read again per line: the line before may have just been added
        $existing = if (Test-Path -LiteralPath $ProfilePath) { Get-Content -LiteralPath $ProfilePath -Raw } else { '' }
        if ($null -ne $existing -and $existing.Contains($line)) { continue }
        Invoke-Step "add to ${ProfilePath}: $line" { Add-FileLine -Path $ProfilePath -Line $line -NewLine $NewLine }
    }
}

function Initialize-GitSetting {
    param([System.Collections.IDictionary]$Settings)
    foreach ($key in $Settings.Keys) {
        $value = $Settings[$key]
        Invoke-Step "git config --global $key `"$value`"" { git config --global $key $value }
    }
}

# git push over https needs the GitHub CLI login as git's credential helper; `gh auth login` alone does not set it.
function Initialize-GitHubCredential {
    $PSNativeCommandUseErrorActionPreference = $false
    gh auth status 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Output 'skip: git login for GitHub; after `gh auth login` run `gh auth setup-git`'
        return
    }
    $helpers = @(git config --global --get-all 'credential.https://github.com.helper')
    if ($helpers -match 'gh(\.exe)?"? auth git-credential') { return }
    Invoke-Step 'gh auth setup-git (git uses the GitHub CLI login)' {
        gh auth setup-git
        if ($LASTEXITCODE -ne 0) { throw "gh auth setup-git exit code $LASTEXITCODE" }
    }
}

$inventory = Get-Content -LiteralPath $InventoryPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
$selected = @(Get-SelectedTool -Inventory $inventory -OnlyNames $Only)
$selectedIds = @($selected | ForEach-Object { $_['id'] })
$notInstallable = @($selected | Where-Object { -not (Test-InstallableItem $_) })
Write-Output "tools: $(@($selected | Where-Object { Test-InstallableItem $_ } | ForEach-Object { $_['id'] }) -join ', ')"
foreach ($tool in @($notInstallable | Where-Object { $_['kind'] -eq 'reference' })) {
    Write-Output "by hand: $($tool['id']) - $($tool['reason'])"
}

foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'winget' })) { Install-WingetPackage $tool['package'] }
Add-RegistryPathToSession

$miseTools = @(Get-NeededFirst @($selected | Where-Object { $_['kind'] -eq 'mise' }))
if ($miseTools.Count -gt 0) {
    Add-MiseShimPath
    foreach ($tool in $miseTools) { Install-MiseTool $tool['package'] }
    Invoke-Step 'mise reshim' { mise reshim }
}

foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'psmodule' })) {
    $minimumVersion = if ($tool.Contains('minimumVersion')) { $tool['minimumVersion'] } else { '0.0' }
    Install-PowerShellModule -Name $tool['package'] -MinimumVersion $minimumVersion
}

$profileTools = @('mise', 'direnv' | Where-Object { $_ -in $selectedIds })
Add-ProfileLine $PROFILE @($profileTools | ForEach-Object { $PwshProfileLines[$_] }) ([Environment]::NewLine)
Add-ProfileLine (Join-Path $HOME '.bashrc') @($profileTools | ForEach-Object { $BashProfileLines[$_] }) "`n"
if ('git' -in $selectedIds) {
    Initialize-GitSetting $GitSettings
    if ('delta' -in $selectedIds) { Initialize-GitSetting $DeltaGitSettings }
    if ('gh' -in $selectedIds -and -not $IsDryRun) { Initialize-GitHubCredential }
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

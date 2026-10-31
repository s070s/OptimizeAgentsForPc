#Requires -Version 7
<#
.SYNOPSIS
    Installs or repairs the standard Windows toolkit. Idempotent: every step skips what is already present.
#>
[CmdletBinding()]
param([switch]$IncludeChrome, [switch]$CSharp, [switch]$DryRun)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$WingetIds = @(
    'BurntSushi.ripgrep.MSVC', 'sharkdp.fd', 'junegunn.fzf', 'sharkdp.bat', 'eza-community.eza', 'jqlang.jq',
    'MikeFarah.yq', 'ast-grep.ast-grep', 'dandavison.delta', 'XAMPPRocky.Tokei', 'sharkdp.hyperfine', 'Casey.Just',
    'direnv.direnv', 'jdx.mise', 'Git.Git', 'GitHub.cli', 'Microsoft.PowerShell', 'astral-sh.uv'
)
$ChromeId = 'Google.Chrome'
# winget exit codes that mean "nothing to do": already installed, no applicable update
$WingetOkCodes = @(0, -1978335135, -1978335189)
$GitSettings = [ordered]@{
    'core.longpaths'         = 'true'
    'core.pager'             = 'delta'
    'interactive.diffFilter' = 'delta --color-only'
    'delta.navigate'         = 'true'
    'merge.conflictStyle'    = 'zdiff3'
}
$PwshProfileLines = @(
    'mise activate pwsh | Out-String | Invoke-Expression',
    'Invoke-Expression "$(direnv hook pwsh)"'
)
$BashProfileLines = @(
    'eval "$(mise activate bash)"',
    'eval "$(direnv hook bash)"'
)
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

function Install-ScriptAnalyzer {
    if (Get-Module -ListAvailable -Name PSScriptAnalyzer) { return }
    Invoke-Step 'Install-Module PSScriptAnalyzer -Scope CurrentUser -Force' {
        Install-Module PSScriptAnalyzer -Scope CurrentUser -Force
    }
}

function Install-Roslynator {
    if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
        Write-Output 'skip: dotnet not found; install the .NET SDK per global.json (else latest LTS) first'
        return
    }
    $installedTools = dotnet tool list -g | Out-String
    if ($installedTools -match 'roslynator\.dotnet\.cli') { return }
    Invoke-Step 'dotnet tool install -g roslynator.dotnet.cli' { dotnet tool install -g roslynator.dotnet.cli }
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
    foreach ($key in $GitSettings.Keys) {
        $value = $GitSettings[$key]
        Invoke-Step "git config --global $key `"$value`"" { git config --global $key $value }
    }
}

foreach ($id in $WingetIds) { Install-WingetPackage $id }
if ($IncludeChrome) { Install-WingetPackage $ChromeId }

Add-MiseShimPath
Install-MiseTool 'node@lts'
Install-MiseTool 'npm:repomix'
Invoke-Step 'mise reshim' { mise reshim }

Install-ScriptAnalyzer
if ($CSharp) { Install-Roslynator }

Add-ProfileLine $PROFILE $PwshProfileLines
Add-ProfileLine (Join-Path $HOME '.bashrc') $BashProfileLines
Initialize-GitSetting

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

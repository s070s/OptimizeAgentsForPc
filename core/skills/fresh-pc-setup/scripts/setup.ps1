#Requires -Version 7.4
<#
.SYNOPSIS
    Installs or repairs the standard Windows toolkit. Idempotent: every step skips what is already present.
.DESCRIPTION
    The tools, their tiers and groups come from ../inventory.json. Always installs the essentials. -Only adds the named
    groups or tools; without it, the optional tools this PC chose (pc-profile.json in the {{agents:fresh-pc-setup-setup-ps1-1}} config dir, written by
    install.ps1). A chosen tool brings the runtime it needs. Reference items are listed, never installed.
    Runtimes with an LTS line (Node, the JDKs, the .NET SDK) install at the newest LTS the vendor's feed names, or with
    -RuntimeVersion Latest at the newest release; without it, the line this PC chose (pc-profile.json), else LTS.
.EXAMPLE
    pwsh -NoProfile -NonInteractive -File .\setup.ps1 -DryRun -Only python,hyperfine
#>
[CmdletBinding()]
param([string[]]$Only, [switch]$DryRun, [ValidateSet('Lts', 'Latest')][string]$RuntimeVersion)

# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

. (Join-Path $PSScriptRoot 'inventory.ps1')
. (Join-Path $PSScriptRoot 'shared.ps1')
# Inside a packaged desktop app's MSIX container (the Claude desktop app, for one), mise tools and the PATH write would land in the package's private copy.
if (Test-PackagedSetupProcess) {
    throw 'Run setup.ps1 from a normal terminal, not inside a packaged desktop app such as the Claude desktop app (its MSIX container redirects %LOCALAPPDATA%).'
}
$InventoryPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'inventory.json'
{{agents:fresh-pc-setup-setup-ps1-2}}
$PcProfilePath = Join-Path $ConfigDir 'pc-profile.json'
# winget exit codes that mean "nothing to do": already installed, no applicable update
$WingetOkCodes = @(0, -1978335135, -1978335189)
# 0x8A150109 INSTALL_REBOOT_REQUIRED_TO_FINISH: installed; Windows finishes it at the next restart
$WingetRebootCode = -1978334967
# --no-upgrade: a package already installed (Git, PowerShell) is left alone; upgrading it asks for admin and replaces
# files in use. Upgrades are the user's call (winget upgrade).
$WingetInstallArguments = @('install', '-e', '--no-upgrade', '--disable-interactivity', '--accept-package-agreements', '--accept-source-agreements')
# A download that waits this many seconds for the next bytes is stalled and stops (it is retried); a slow one that
# keeps moving goes on, however long it takes.
$DownloadStallSeconds = 60
$DownloadConnectSeconds = 30
$DownloadRetries = 2
# The release feeds that name each vendor's newest LTS and newest release; a feed that does not answer in time falls
# back to the item's pinned package.
$RuntimeFeedSeconds = 15
$RuntimeFeedUrl = @{
    adoptium = 'https://api.adoptium.net/v3/info/available_releases'
    dotnet   = 'https://dotnetcli.blob.core.windows.net/dotnet/release-metadata/releases-index.json'
}
# .NET channels past preview: active or maintenance (eol lines are left out)
$DotnetSupportedPhases = @('active', 'maintenance')
$GitSettings = [ordered]@{
    'core.longpaths'      = 'true'
    'merge.conflictStyle' = 'zdiff3'
}
$DeltaGitSettings = [ordered]@{
    'core.pager'             = 'delta'
    'interactive.diffFilter' = 'delta --color-only'
    'delta.navigate'         = 'true'
}
# Each tool's profile line runs only when its program is found, so a shell that cannot find it (a tool removed outside
# uninstall.ps1, a window started with an outdated PATH) starts without errors.
$PwshProfileLines = @{
    mise   = 'if (Get-Command mise -ErrorAction SilentlyContinue) { mise activate pwsh | Out-String | Invoke-Expression }'
    # direnv on Windows needs HOME (for its config folder) and a bash; pwsh sets neither
    direnv = 'if ((Get-Command direnv -ErrorAction SilentlyContinue) -and (Get-Command git -ErrorAction SilentlyContinue)) { $env:HOME ??= $env:USERPROFILE; $env:DIRENV_BASH ??= "$(Split-Path (Get-Command git).Source)\..\bin\bash.exe"; direnv hook pwsh | Out-String | Invoke-Expression }'
}
# Windows can start a window with a copy of PATH taken before a tool's folder was added. This line goes before the
# tool lines and adds the saved PATH entries the window lacks; $PathRepairMarker is its trailing comment.
$PathRepairMarker = 'adds the saved PATH entries this window lacks'
$PwshPathRepairLine = '$env:Path = (@($env:Path -split '';'') + @(([Environment]::GetEnvironmentVariable(''Path'', ''Machine'') + '';'' + [Environment]::GetEnvironmentVariable(''Path'', ''User'')) -split '';'') | Where-Object { $_ } | Select-Object -Unique) -join '';'' # ' + $PathRepairMarker
$BashProfileLines = @{
    mise   = 'if command -v mise >/dev/null; then eval "$(mise activate bash)"; fi'
    direnv = 'if command -v direnv >/dev/null; then eval "$(direnv hook bash)"; fi'
}
# Text that marks a tool's hook in a profile whatever form of the line it has.
$ProfileHookMarkers = @('mise activate pwsh', 'direnv hook pwsh', 'mise activate bash', 'direnv hook bash')
# The exact lines earlier versions wrote: each is replaced in place by the current line with the same marker. Any other
# line holding a marker is the user's own form of the hook and stays.
$OldProfileLines = @(
    'mise activate pwsh | Out-String | Invoke-Expression'
    'Invoke-Expression "$(direnv hook pwsh)"'
    '$env:HOME ??= $env:USERPROFILE; $env:DIRENV_BASH ??= "$env:ProgramFiles\Git\bin\bash.exe"; direnv hook pwsh | Out-String | Invoke-Expression'
    '$env:HOME ??= $env:USERPROFILE; $env:DIRENV_BASH ??= "$(Split-Path (Get-Command git).Source)\..\bin\bash.exe"; direnv hook pwsh | Out-String | Invoke-Expression'
    'eval "$(mise activate bash)"'
    'eval "$(direnv hook bash)"'
)
$Failures = [System.Collections.Generic.List[string]]::new()
$IsDryRun = $DryRun.IsPresent
# Set when a step installed a program or changed PATH or a shell profile: install.ps1 then asks for a restart.
$ToolkitChanged = $false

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

# Invoke-Step for a step that really changes the PC (a program, PATH, a profile), so the run ends by saying so.
function Invoke-ChangeStep {
    param([string]$Description, [scriptblock]$Action)
    Invoke-Step $Description $Action
    if (-not $IsDryRun) { $script:ToolkitChanged = $true }
}

# Names the optional choice comes from: -Only, else the ones recorded for this PC, else none (essentials only).
function Get-RequestedName {
    param($Inventory, [string[]]$OnlyNames)
    if ($OnlyNames) { return $OnlyNames }
    if (-not (Test-Path -LiteralPath $PcProfilePath)) { return @() }
    $pcProfile = Get-Content -LiteralPath $PcProfilePath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
    if (-not $pcProfile.Contains('selection')) { return @() }
    # Names dropped from the inventory since the choice was recorded are ignored, and said so.
    $recordedNames = @($pcProfile['selection']['optional'])
    $knownNames = @(Select-KnownName $Inventory $recordedNames)
    $ignoredNames = @($recordedNames | Where-Object { @(Select-KnownName $Inventory @($_)).Count -eq 0 })
    if ($ignoredNames.Count -gt 0) { Write-Information "ignored (not in this inventory): $($ignoredNames -join ', ')" -InformationAction Continue }
    return $knownNames
}

function Get-SelectedTool {
    param($Inventory, [string[]]$OnlyNames)
    $requested = @(Get-RequestedName -Inventory $Inventory -OnlyNames $OnlyNames)
    $chosen = @(Resolve-InventoryName -Inventory $Inventory -Names $requested)
    return @($Inventory['tools'] | Where-Object { $_['tier'] -eq 'essential' -or $_['id'] -in $chosen })
}

# The runtime line: -RuntimeVersion, else the one this PC chose (pc-profile.json, written by install.ps1), else LTS.
function Get-RuntimeLine {
    param([string]$Requested)
    if ($Requested) { return $Requested }
    if (-not (Test-Path -LiteralPath $PcProfilePath)) { return 'Lts' }
    $pcProfile = Get-Content -LiteralPath $PcProfilePath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
    $selection = if ($pcProfile -is [System.Collections.IDictionary]) { $pcProfile['selection'] }
    if ($selection -is [System.Collections.IDictionary] -and $selection['runtimeVersion'] -eq 'Latest') { return 'Latest' }
    return 'Lts'
}

# The newest LTS major ('Lts') or newest release major ('Latest') a vendor's release feed names.
function Get-FeedMajor {
    param([string]$Feed, [string]$Line)
    $document = Invoke-RestMethod -Uri $RuntimeFeedUrl[$Feed] -TimeoutSec $RuntimeFeedSeconds
    if ($Feed -eq 'adoptium') {
        if ($Line -eq 'Latest') { return [int]$document.most_recent_feature_release }
        return [int]$document.most_recent_lts
    }
    $channels = @($document.'releases-index' | Where-Object { $_.'support-phase' -in $DotnetSupportedPhases -and ($Line -eq 'Latest' -or $_.'release-type' -eq 'lts') })
    $majors = @($channels | ForEach-Object { [int]("$($_.'channel-version')" -split '\.')[0] })
    if ($majors.Count -eq 0) { throw "no supported channel for $Line" }
    return [int]($majors | Measure-Object -Maximum).Maximum
}

# A runtime with an LTS line: its package at the major the vendor's feed names; the pinned package when the feed
# cannot be read in time (said so). An item without a feed (node) takes the line itself: node@lts or node@latest.
function Resolve-RuntimePackage {
    param($Tool, [string]$Line)
    $versionLine = $Tool['versionLine']
    if (-not $versionLine.Contains('feed')) { return $versionLine['package'].Replace('{line}', $Line.ToLowerInvariant()) }
    # Microsoft builds OpenJDK for LTS majors only
    $feedLine = if ($versionLine.Contains('ltsOnly') -and $versionLine['ltsOnly']) { 'Lts' } else { $Line }
    try {
        $major = Get-FeedMajor $versionLine['feed'] $feedLine
        if ($major -le 0) { throw 'the answer names no version' }
    }
    catch {
        $reason = $_.Exception.Message -replace '\s+', ' '
        Write-Information "runtime $($Tool['id']): the $($versionLine['feed']) feed could not be read ($reason); using the pinned $($Tool['package'])" -InformationAction Continue
        return $Tool['package']
    }
    return $versionLine['package'].Replace('{major}', "$major")
}

# Sets each selected runtime's package to the chosen line; a dry run reads no feed and says what it would look up.
function Resolve-SelectedRuntime {
    param([object[]]$Tools, [string]$Line)
    foreach ($tool in @($Tools | Where-Object { $_.Contains('versionLine') })) {
        $versionLine = $tool['versionLine']
        if ($IsDryRun -and $versionLine.Contains('feed')) {
            $ltsOnly = $versionLine.Contains('ltsOnly') -and $versionLine['ltsOnly']
            $lineText = if ($Line -eq 'Latest' -and -not $ltsOnly) { 'newest release' } else { 'newest LTS' }
            Write-Output "DRY RUN: $($tool['id']) at the $lineText the $($versionLine['feed']) feed names (pinned fallback: $($tool['package']))"
            continue
        }
        $tool['package'] = Resolve-RuntimePackage $tool $Line
        if ($IsDryRun) { Write-Output "DRY RUN: $($tool['id']) at $($tool['package'])" }
    }
}

# Tools another chosen tool needs install first (cargo-binstall before the cargo: tools).
function Get-NeededFirst {
    param([object[]]$Tools)
    $neededIds = @($Tools | ForEach-Object { Get-ItemDependency $_ })
    return @(@($Tools | Where-Object { $_['id'] -in $neededIds }) + @($Tools | Where-Object { $_['id'] -notin $neededIds }))
}

# The winget package ids this PC has, from one `winget export` (an install call per package costs about 1.7 s each, even
# when the package is there); $null when winget gives no list, so every package is then tried.
function Get-InstalledWingetId {
    if ($IsDryRun -or -not (Get-Command winget -ErrorAction SilentlyContinue)) { return $null }
    $PSNativeCommandUseErrorActionPreference = $false
    $exportPath = Join-Path ([IO.Path]::GetTempPath()) "winget-export-$PID.json"
    try {
        winget export -o $exportPath --accept-source-agreements --disable-interactivity 2>&1 | Out-Null
        if (-not (Test-Path -LiteralPath $exportPath)) { return $null }
        $export = Get-Content -LiteralPath $exportPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
        $ids = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($source in @($export['Sources'])) {
            foreach ($package in @($source['Packages'])) { if ($package) { [void]$ids.Add("$($package['PackageIdentifier'])") } }
        }
        return , $ids
    }
    catch { return $null }
    finally { Remove-Item -LiteralPath $exportPath -Force -ErrorAction SilentlyContinue }
}

# The mise tools of the global config as name -> requested version, from one `mise ls -g --json`; empty when mise gives none.
function Get-InstalledMiseTool {
    $tools = @{}
    if (-not (Get-Command mise -ErrorAction SilentlyContinue)) { return $tools }
    $PSNativeCommandUseErrorActionPreference = $false
    try { $listing = (mise ls -g --json 2>$null) -join "`n" | ConvertFrom-Json -AsHashtable -Depth 10 } catch { return $tools }
    foreach ($name in @($listing.Keys)) {
        foreach ($entry in @($listing[$name])) {
            if ($entry -is [System.Collections.IDictionary] -and $entry['installed']) { $tools[$name] = "$($entry['requested_version'])" }
        }
    }
    return $tools
}

function Install-WingetPackage {
    param([string]$Id)
    Invoke-ChangeStep "winget $($WingetInstallArguments -join ' ') $Id" {
        $PSNativeCommandUseErrorActionPreference = $false
        $output = winget @WingetInstallArguments $Id
        if ($LASTEXITCODE -eq $WingetRebootCode) { Write-Output "note: restart Windows to finish installing $Id"; return }
        if ($LASTEXITCODE -notin $WingetOkCodes) {
            # winget's own text says why (no such package, no network); the last line that has any
            $lastLine = @($output | ForEach-Object { "$_".Trim() } | Where-Object { $_ -and $_ -notmatch '^[-\\|/ ]+$' }) | Select-Object -Last 1
            $detail = if ($lastLine) { ": $($lastLine.Substring(0, [Math]::Min(200, $lastLine.Length)))" } else { '' }
            throw "winget exit code $LASTEXITCODE$detail"
        }
    }
}

# The user Path as stored, with its %VAR% entries unexpanded (GetEnvironmentVariable would freeze them).
function Read-UserPathRaw {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try { return [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
    finally { $key.Dispose() }
}

# A test run (AGENTS_INSTALL_TEST=1) must never write the real user's registry environment: a test that reaches a real
# write without mocking it fails here instead of leaving entries in the real user PATH (PERM-13).
function Assert-NotTestUserEnvironmentWrite {
    param([string]$What)
    if ($env:AGENTS_INSTALL_TEST -eq '1') { throw "refused in a test run (AGENTS_INSTALL_TEST=1): $What would write the real user environment; mock it" }
}

# Written as REG_EXPAND_SZ so %VAR% entries keep working.
function Write-UserPathRaw {
    param([string]$Value)
    Assert-NotTestUserEnvironmentWrite 'Write-UserPathRaw'
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try { $key.SetValue('Path', $Value, [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    finally { $key.Dispose() }
    # setting (here: removing) a variable broadcasts the settings change that running programs listen for
    [Environment]::SetEnvironmentVariable('AGENTS_PATH_REFRESH', $null, 'User')
}

function Add-MiseShimPath {
    $shims = "$env:LOCALAPPDATA\mise\shims"
    $rawPath = Read-UserPathRaw
    $entries = @($rawPath -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') })
    if ($entries -notcontains $shims) {
        Invoke-ChangeStep 'mise shims on the user PATH' {
            Write-UserPathRaw ((@($shims, $rawPath) | Where-Object { $_ }) -join ';')
        }
    }
    if (($env:Path -split ';') -notcontains $shims) {
        Invoke-Step 'mise shims on this session PATH' { $env:Path = "$shims;$env:Path" }
    }
}

function Install-MiseTool {
    param([string]$Tool)
    Invoke-ChangeStep "mise use -g $Tool" { mise use -g $Tool }
}

# release-zip item: a pinned release zip, its SHA-256 checked, unpacked to %LOCALAPPDATA%\Programs\<id>\<folder> (outside
# any repo); the user variable named by the item points at that folder. A folder already there is kept (same version).
function Install-ReleaseZip {
    param([System.Collections.IDictionary]$Tool, [string]$VariableScope = 'User')
    $programsRoot = Join-Path $env:LOCALAPPDATA "Programs\$($Tool['id'])"
    $installDir = Join-Path $programsRoot $Tool['folder']
    if (-not (Test-Path -LiteralPath $installDir)) {
        Invoke-ChangeStep "download $($Tool['url']), check SHA-256 $($Tool['sha256']), unpack to $installDir" {
            $ProgressPreference = 'SilentlyContinue'
            $zipPath = Join-Path ([IO.Path]::GetTempPath()) "$($Tool['id'])-$($Tool['version']).zip"
            $stagingDir = Join-Path $programsRoot '.staging'
            try {
                Invoke-WebRequest -Uri $Tool['url'] -OutFile $zipPath -ConnectionTimeoutSeconds $DownloadConnectSeconds -OperationTimeoutSeconds $DownloadStallSeconds -MaximumRetryCount $DownloadRetries -RetryIntervalSec 5
                $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
                if ($actualHash -ne $Tool['sha256']) { throw "SHA-256 mismatch: expected $($Tool['sha256']), got $actualHash" }
                if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force }
                New-Item -ItemType Directory -Force $stagingDir | Out-Null
                Expand-Archive -LiteralPath $zipPath -DestinationPath $stagingDir
                Move-Item -LiteralPath (Join-Path $stagingDir $Tool['folder']) -Destination $installDir
            }
            finally {
                Remove-Item -LiteralPath $zipPath, $stagingDir -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
    # a failed download, hash check or unpack leaves no folder: the variable must not point at nothing
    if (-not $IsDryRun -and -not (Test-Path -LiteralPath $installDir)) { return }
    $variableName = $Tool['environmentVariable']
    if ([Environment]::GetEnvironmentVariable($variableName, $VariableScope) -ne $installDir) {
        Invoke-ChangeStep "set user environment variable $variableName=$installDir" {
            if ($VariableScope -ne 'Process') { Assert-NotTestUserEnvironmentWrite "setting $variableName" }
            [Environment]::SetEnvironmentVariable($variableName, $installDir, $VariableScope)
            Set-Item -LiteralPath "Env:$variableName" -Value $installDir
        }
    }
}

function Install-PowerShellModule {
    param([string]$Name, [string]$MinimumVersion = '0.0')
    if (Get-Module -ListAvailable -Name $Name | Where-Object { $_.Version -ge [version]$MinimumVersion }) { return }
    Invoke-Step "Install-Module $Name -MinimumVersion $MinimumVersion -Scope CurrentUser -Force -SkipPublisherCheck" {
        # Windows ships Pester 3.4 signed by another publisher; a newer major version needs -SkipPublisherCheck.
        Install-Module $Name -MinimumVersion $MinimumVersion -Scope CurrentUser -Force -SkipPublisherCheck
    }
}

# Adds each line to a shell profile once: an earlier version's line for the same hook is replaced in place, the PATH
# repair line goes before the first hook line, any other line at the end.
# $NewLine: LF for profiles a POSIX shell reads (bash runs a CR as part of the command).
function Add-ProfileLine {
    param([string]$ProfilePath, [string[]]$Lines, [string]$NewLine)
    if (-not $NewLine) { throw 'Add-ProfileLine needs -NewLine' }
    foreach ($line in $Lines) {
        # read again per line: the line before may have just been added
        $existing = if (Test-Path -LiteralPath $ProfilePath) { [IO.File]::ReadAllText($ProfilePath) } else { '' }
        if ($existing.Contains($line)) { continue }
        $marker = @($ProfileHookMarkers + $PathRepairMarker | Where-Object { $line.Contains($_) }) | Select-Object -First 1
        $oldLine = @($existing -split '\r?\n' | ForEach-Object { $_.Trim() } | Where-Object { $_ -in $OldProfileLines -and $marker -and $_.Contains($marker) }) | Select-Object -First 1
        if ($oldLine) {
            Invoke-ChangeStep "update in ${ProfilePath}: $line" { Edit-FileLine -Path $ProfilePath -OldLine $oldLine -Line $line }
            continue
        }
        # the user's own form of the same hook counts as present
        if ($marker -and $existing.Contains($marker)) { continue }
        if ($marker -eq $PathRepairMarker) {
            Invoke-ChangeStep "add to ${ProfilePath}: $line" { Add-FileLineBefore -Path $ProfilePath -Line $line -Markers $ProfileHookMarkers -NewLine $NewLine }
            continue
        }
        Invoke-ChangeStep "add to ${ProfilePath}: $line" { Add-FileLine -Path $ProfilePath -Line $line -NewLine $NewLine }
    }
}

function Test-ToolPresent {
    param([string]$Name)
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

# A value the user already set stays: only an unset key gets the default.
function Initialize-GitSetting {
    param([System.Collections.IDictionary]$Settings)
    foreach ($key in $Settings.Keys) {
        $value = $Settings[$key]
        Invoke-Step "git config --global $key `"$value`" (when not set)" {
            $PSNativeCommandUseErrorActionPreference = $false
            if (git config --global --get $key) { return }
            git config --global $key $value
            if ($LASTEXITCODE -ne 0) { throw "git config exit code $LASTEXITCODE" }
        }
    }
}

# git push over https needs the GitHub CLI login as git's credential helper; `gh auth login` alone does not set it.
# `gh auth setup-git` replaces a helper that is already there (Git Credential Manager), so one that exists is kept.
function Initialize-GitHubCredential {
    if (-not ((Test-ToolPresent 'gh') -and (Test-ToolPresent 'git'))) {
        Write-Output 'skip: git login for GitHub; gh or git is not installed'
        return
    }
    $PSNativeCommandUseErrorActionPreference = $false
    gh auth status 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Output 'skip: git login for GitHub; after `gh auth login` run `gh auth setup-git`'
        return
    }
    # any scope: Git for Windows sets `manager` in the system config
    $helpers = @(git config --get-all 'credential.helper') + @(git config --get-all 'credential.https://github.com.helper')
    if (@($helpers | Where-Object { $_ }).Count -gt 0) {
        Write-Output 'skip: git login for GitHub; a credential helper is already set'
        return
    }
    Invoke-Step 'gh auth setup-git (git uses the GitHub CLI login)' {
        gh auth setup-git
        if ($LASTEXITCODE -ne 0) { throw "gh auth setup-git exit code $LASTEXITCODE" }
    }
}

# One line for the by-hand items (their reasons are in inventory.json; -Verbose prints them): with every group chosen
# they were over a hundred lines.
function Write-ReferenceItem {
    param([object[]]$Items)
    $referenceTools = @($Items | Where-Object { $_['kind'] -eq 'reference' })
    if ($referenceTools.Count -eq 0) { return }
    Write-Output "by hand ($($referenceTools.Count)): $(($referenceTools | ForEach-Object { $_['id'] }) -join ', '); reasons in inventory.json (or run with -Verbose)"
    foreach ($tool in $referenceTools) { Write-Verbose "by hand: $($tool['id']) - $($tool['reason'])" }
}

# Installs the winget items that `winget export` does not list (the export is read once, only when there are items).
function Install-WingetTool {
    param([object[]]$Tools)
    if ($Tools.Count -eq 0) { return }
    $installedIds = Get-InstalledWingetId
    foreach ($tool in $Tools) {
        if ($installedIds -and $installedIds.Contains($tool['package'])) { continue }
        Install-WingetPackage $tool['package']
    }
}

# Installs the mise items that are not in mise's global config yet (at the pinned version when the item pins one), then
# reshims when something was installed.
function Install-MiseToolList {
    param([object[]]$Tools)
    $installedTools = if ($IsDryRun) { @{} } else { Get-InstalledMiseTool }
    $installedAny = $false
    foreach ($tool in $Tools) {
        $toolName = Get-MiseToolName $tool['package']
        $requestedVersion = if ($tool['package'].Length -gt $toolName.Length) { $tool['package'].Substring($toolName.Length + 1) } else { '' }
        if ($installedTools.ContainsKey($toolName) -and (-not $requestedVersion -or $installedTools[$toolName] -eq $requestedVersion)) { continue }
        Install-MiseTool $tool['package']
        $installedAny = $true
    }
    if ($IsDryRun -or $installedAny) { Invoke-Step 'mise reshim' { mise reshim } }
}

function Initialize-Git {
    param([string[]]$SelectedIds)
    if ('git' -notin $SelectedIds) { return }
    Initialize-GitSetting $GitSettings
    # the pager only when delta is there: git prints "cannot run delta" for every diff otherwise
    if ('delta' -in $SelectedIds -and ($IsDryRun -or (Test-ToolPresent 'delta'))) { Initialize-GitSetting $DeltaGitSettings }
    if ('gh' -in $SelectedIds) { Invoke-Step 'GitHub credential helper' { Initialize-GitHubCredential } }
}

# a profile line for a tool that did not install would only print an error at every shell start
function Get-ProfileTool {
    param([string[]]$SelectedIds)
    return @('mise', 'direnv' | Where-Object { $_ -in $SelectedIds } | Where-Object { $IsDryRun -or (Test-ToolPresent $_) })
}

$inventory = Get-Content -LiteralPath $InventoryPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
$selected = @(Get-SelectedTool -Inventory $inventory -OnlyNames $Only)
$selectedIds = @($selected | ForEach-Object { $_['id'] })
$notInstallable = @($selected | Where-Object { -not (Test-InstallableItem $_) })
Write-Output "tools: $(@($selected | Where-Object { Test-InstallableItem $_ } | ForEach-Object { $_['id'] }) -join ', ')"
Write-ReferenceItem $notInstallable
Resolve-SelectedRuntime $selected (Get-RuntimeLine $RuntimeVersion)

Install-WingetTool @($selected | Where-Object { $_['kind'] -eq 'winget' })
# runtimes winget added (go, dotnet, ruby) must be visible to mise right away
Add-RegistryPathToSession

$miseTools = @(Get-NeededFirst @($selected | Where-Object { $_['kind'] -eq 'mise' }))
if ($miseTools.Count -gt 0) {
    Add-MiseShimPath
    Install-MiseToolList $miseTools
}

foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'release-zip' })) { Install-ReleaseZip $tool }

foreach ($tool in @($selected | Where-Object { $_['kind'] -eq 'psmodule' })) {
    $minimumVersion = if ($tool.Contains('minimumVersion')) { $tool['minimumVersion'] } else { '0.0' }
    Install-PowerShellModule -Name $tool['package'] -MinimumVersion $minimumVersion
}

$profileTools = @(Get-ProfileTool $selectedIds)
$pwshLinesToAdd = @($profileTools | ForEach-Object { $PwshProfileLines[$_] })
if ($pwshLinesToAdd.Count -gt 0) { $pwshLinesToAdd = @($PwshPathRepairLine) + $pwshLinesToAdd }
Add-ProfileLine $PROFILE $pwshLinesToAdd ([Environment]::NewLine)
Add-ProfileLine (Join-Path $HOME '.bashrc') @($profileTools | ForEach-Object { $BashProfileLines[$_] }) "`n"
Initialize-Git $selectedIds

Invoke-Step 'browser-profiles folder' {
    New-Item -ItemType Directory -Force "{{agents:temp}}\browser-profiles" | Out-Null
}

{{agents:fresh-pc-setup-setup-ps1-3}}
if ($ToolkitChanged) { Write-Output 'toolkit changed: programs, PATH or shell profiles (restart the clients and open a new terminal)' }
if ($Failures.Count -gt 0) {
    Write-Output "FAILED STEPS ($($Failures.Count)):"
    $Failures | ForEach-Object { Write-Output "  $_" }
    exit 1
}
Write-Output 'setup complete'

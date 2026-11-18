#Requires -Version 7.4
<#
.SYNOPSIS
Installs this repo's agent set-up for one or more clients (Claude Code, OpenCode 2, GitHub Copilot CLI, OpenAI Codex CLI).
.DESCRIPTION
Order: toolkit selection (PC-level) -> toolkit (setup.ps1, once for the PC) -> for each client: render its tree from
core/ and clients/<client>/files (node tools/render.mjs), copy it into the client's own config dir, merge the
client's native config, write the per-PC files (pc-profile.json, rules/machine.md) into that dir, print the steps only
a person can do.
Safe to re-run: identical files are skipped, a file that would change is backed up next to itself as
<file>.bak-<timestamp> first, files that exist only on the PC are never deleted, and secrets are never written. A file
an earlier run installed that the repo has since removed is moved to such a backup, unless it changed here
(repo-files.json in each client's config dir records what was installed for that client only).
The toolkit selection (-Set/-Optional, or a menu in an interactive console; else this PC's last choice; else the
essentials only) is stored once in %LOCALAPPDATA%\OptimizeAgentsForPc\selection.json and copied into each client's
pc-profile.json. -DryRun lists what would be written or merged and which live files differ, and writes nothing.
.EXAMPLE
pwsh -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Clients claude,opencode -DryRun
.EXAMPLE
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\install.ps1 -Clients all -Set Pick -Optional python,hyperfine
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    # claude, opencode, copilot, codex or all; comma-separated works too. A menu asks when omitted in a console.
    [string[]]$Clients,
    [ValidateSet('All', 'Essentials', 'Pick')]
    [string]$Set,
    [string[]]$Optional,
    [switch]$SkipToolkit,
    [switch]$DryRun,
    # Claude Code: no `claude plugin` calls.
    [switch]$SkipPlugins,
    # OpenCode, Copilot and Codex: no check or install of OpenCode Desktop, the Copilot CLI or the Codex CLI
    # (-SkipCli and -SkipOpenCode are the old bootstrap names).
    [Alias('SkipOpenCode', 'SkipCli')]
    [switch]$SkipApp,
    # OpenCode: the model (provider/model-id, optionally #variant) and per-agent models (searcher=provider/model,...).
    [string]$Model,
    [string[]]$AgentModel,
    # Tests: install this already-rendered tree instead of rendering one (exactly one client).
    [string]$TreeDir
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
# Captured output (a pipe, a log) is read as UTF-8, not the console's code page.
$PreviousOutputEncoding = [Console]::OutputEncoding
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$RepoDir = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
. (Join-Path $RepoDir 'installer\common.ps1')
if (Test-PackagedProcess) {
    throw 'Run install.ps1 from a normal terminal, not from inside the Claude desktop app (its MSIX container redirects %LOCALAPPDATA%).'
}

$KnownClients = @('claude', 'opencode', 'copilot', 'codex')
$PlannedClients = @{}
# Milliseconds and the process id: two runs in the same second must not share a backup name.
$Timestamp = "$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')-$PID"
$Counts = [ordered]@{ created = 0; replaced = 0; unchanged = 0 }
$Issues = [System.Collections.Generic.List[string]]::new()
$PrintedIssueCount = 0
$ManualSteps = [System.Collections.Generic.List[string]]::new()
$SelectionPath = Join-Path $env:LOCALAPPDATA "$SelectionFolderName\selection.json"
$ClientsFilePath = Get-ClientsFilePath
# %TEMP% may be an 8.3 short path (C:\Users\LONGSE~1\...): the staging path is spelled in full.
$StagingDir = Join-Path (Get-LongPath $env:TEMP) "$SelectionFolderName\install-$Timestamp"
# What the client steps read besides the shared state.
$script:ClientOptions = [ordered]@{ SkipPlugins = [bool]$SkipPlugins; SkipApp = [bool]$SkipApp; Model = $Model; AgentModel = @($AgentModel) }

function Get-AvailableClient {
    return @($KnownClients | Where-Object { Read-ClientManifest $_ })
}

function Read-ClientChoice([string[]]$Available) {
    $prompt = "Clients: $($Available -join ', '); names or numbers (1-$($Available.Count)), comma-separated, or all"
    for (;;) {
        $answer = (Read-Host -Prompt $prompt).Trim()
        if ($answer) {
            $names = @($answer -split '[,\s]+' | Where-Object { $_ } | ForEach-Object {
                    if ($_ -match '^\d+$' -and [int]$_ -ge 1 -and [int]$_ -le $Available.Count) { $Available[[int]$_ - 1] } else { $_ }
                })
            try { return @(Resolve-ClientName $names) } catch { $prompt = "$($_.Exception.Message); names or numbers, comma-separated, or all" }
        }
    }
}

# The requested clients in a fixed order; a client without an installer yet is refused with its task.
function Resolve-ClientName([string[]]$Requested) {
    $available = Get-AvailableClient
    $names = @($Requested | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
    if ('all' -in $names) { return $available }
    $unknown = @($names | Where-Object { $_ -notin $KnownClients })
    if ($unknown.Count -gt 0) { throw "unknown client(s): $($unknown -join ', '); known: $($KnownClients -join ', '), all" }
    $missing = @($names | Where-Object { $_ -notin $available })
    if ($missing.Count -gt 0) {
        throw "no installer yet for: $(($missing | ForEach-Object { "$_ (planned in $($PlannedClients[$_]))" }) -join ', '); available: $($available -join ', ')"
    }
    return @($KnownClients | Where-Object { $_ -in $names })
}

function Get-RequestedClient([string[]]$Requested) {
    if ($Requested) { return @(Resolve-ClientName $Requested) }
    if (-not (Test-InteractiveConsole)) { throw "-Clients is required in a non-interactive run: $((Get-AvailableClient) -join ', ') or all" }
    return @(Read-ClientChoice (Get-AvailableClient))
}

# Sets the script-scope state the common functions and client steps read for one client.
function Select-Client([string]$Client) {
    $script:ClientId = $Client
    $script:ClientManifest = Read-ClientManifest $Client
    $script:ConfigDir = Get-ClientConfigDir $ClientManifest
    $script:ClientFiles = if ($TreeDir) { Get-FullPath $TreeDir } else { Join-Path $RepoDir "clients\$Client\files" }
    $script:ClientTree = $null
}

# The client's full tree: the given -TreeDir, else a render into the staging folder; $null when it cannot be built.
function Get-ClientTree([string]$Client) {
    if ($TreeDir) { return Get-FullPath $TreeDir }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $Issues.Add("$Client`: node is not on PATH, so the tree could not be rendered; run the toolkit step (or install Node) and run install.ps1 again")
        return $null
    }
    $outputDir = Join-Path $StagingDir "tree-$Client"
    $PSNativeCommandUseErrorActionPreference = $false
    # A config dir set by its variable is named in the rendered text instead of the default one.
    $configDirOverride = Get-ConfigDirOverride $ClientManifest
    $renderArgs = @($Client, $outputDir) + $(if ($configDirOverride) { @('--config-dir', $configDirOverride) } else { @() })
    $output = & node (Join-Path $RepoDir 'tools\render.mjs') @renderArgs 2>&1
    if ($LASTEXITCODE -ne 0) {
        $Issues.Add("$Client`: render failed: $(($output | ForEach-Object { "$_" }) -join ' ')")
        return $null
    }
    return $outputDir
}

# Names of tools, plugins and MCP servers this selection installs (essentials plus the chosen ones).
function Get-SelectedId($Items, [string[]]$ChosenOptional) {
    return @(@($Items) | Where-Object { $_ -and ($_['tier'] -eq 'essential' -or (Get-PluginName $_['id']) -in $ChosenOptional) } | ForEach-Object { $_['id'] })
}

# Writes selection.json; names this run's inventory does not know (another client's plugins or groups) are kept, and
# the clients of this run join "migrated" (their pc-profile.json selection is taken in and never read again).
function Save-Selection($PreviousSelection, [string[]]$Clients) {
    $knownNames = Get-KnownInventoryName $Inventory
    $keptNames = @(if ($PreviousSelection) { @($PreviousSelection['chosen']) | Where-Object { $_ -notin $knownNames } })
    $previousMigrated = @(if ($PreviousSelection) { $PreviousSelection['migrated'] })
    $migrated = @($previousMigrated + $Clients | Where-Object { $_ } | Select-Object -Unique)
    $document = [ordered]@{ chosen = @(@($Selection.chosen) + $keptNames | Select-Object -Unique); optional = @($Selection.optional); migrated = $migrated }
    Write-Output '--- selection.json'
    Install-GeneratedFile -Path $SelectionPath -Text (($document | ConvertTo-Json -Depth 5) + "`n") -Label $SelectionPath
}

# Writes clients.json: each installed client's folders (config dir, install roots, temp folder, owned paths), so every
# client's guards know the others wherever they live; clients of earlier runs are kept, a broken file is started anew.
function Save-ClientFolder([string[]]$Clients) {
    $known = [ordered]@{}
    try {
        $previous = Read-JsonFile $ClientsFilePath
        if ($previous -and $previous['clients'] -is [System.Collections.IDictionary]) { $known = $previous['clients'] }
    }
    catch { Write-Output "note: $ClientsFilePath could not be read ($($_.Exception.Message)); it is written anew" }
    foreach ($client in $Clients) { Select-Client $client; $known[$client] = Get-ClientFolder $client $ClientManifest $ConfigDir }
    $sorted = [ordered]@{}
    foreach ($name in @($known.Keys | Sort-Object)) { $sorted[$name] = $known[$name] }
    Write-Output '--- clients.json'
    Install-GeneratedFile -Path $ClientsFilePath -Text (([ordered]@{ clients = $sorted } | ConvertTo-Json -Depth 5) + "`n") -Label $ClientsFilePath
}

# Prints each issue collected since the last call once, as an "issue:" line.
function Write-NewIssue {
    for ($index = $script:PrintedIssueCount; $index -lt $Issues.Count; $index++) { Write-Output "issue: $($Issues[$index])" }
    $script:PrintedIssueCount = $Issues.Count
}

function Install-Client([string]$Client) {
    Write-Output "=== $Client -> $ConfigDir$(if ($DryRun) { ' (dry run)' })"
    foreach ($key in @($Counts.Keys)) { $Counts[$key] = 0 }
    $ManualSteps.Clear()
    $script:ClientTree = Get-ClientTree $Client
    if ($ClientTree) {
        Invoke-ClientStep $Client 'Install-ClientApp'
        Install-ClientTree
        Invoke-ClientStep $Client 'Merge-ClientConfig'
        Install-PcFile
        $profilesDir = Join-Path (Get-ClientTempDir $ClientManifest) 'browser-profiles'
        if (-not $DryRun) { New-Item -ItemType Directory -Force $profilesDir | Out-Null }
        Invoke-ClientStep $Client 'Complete-ClientInstall'
        Write-Output "--- summary ($Client): $($Counts.created) created, $($Counts.replaced) replaced (backed up as *.bak-$Timestamp), $($Counts.unchanged) unchanged"
    }
    Write-NewIssue
    Write-Output "--- steps only you can do ($Client)"
    foreach ($step in $ManualSteps) { Write-Output "- $step" }
}

$requestedClients = @(Get-RequestedClient $Clients)
if ($TreeDir -and $requestedClients.Count -ne 1) { throw '-TreeDir goes with exactly one client' }
$writeRoots = @($SelectionPath, $ClientsFilePath)
$tempDirs = @()
foreach ($client in $requestedClients) {
    Select-Client $client
    $writeRoots += @(Get-ClientRoot $ClientManifest $ConfigDir | ForEach-Object { $_.dir })
    $tempDirs += Get-ClientTempDir $ClientManifest
}
Assert-ScratchHome -WriteRoots $writeRoots -TempDirs $tempDirs
# Every client checks its own parameters before anything is written.
foreach ($client in $requestedClients) { Select-Client $client; Invoke-ClientStep $client 'Test-ClientOption' }
Write-Output "install $($requestedClients -join ', ')$(if ($DryRun) { ' (dry run)' })"

try {
    # The toolkit files are rendered in PowerShell: Node may not be installed before the toolkit step.
    $toolkitDirs = [ordered]@{}
    foreach ($client in $requestedClients) {
        $toolkitDirs[$client] = Expand-ToolkitTree $client (Join-Path $StagingDir "toolkit-$client") (Get-ConfigDirOverride (Read-ClientManifest $client))
    }
    $firstToolkit = $toolkitDirs[$requestedClients[0]]
    . (Join-Path $firstToolkit 'scripts\inventory.ps1')
    # Each client's shared.ps1: Claude's adds Invoke-ClaudeJson, the rest is the same.
    foreach ($toolkitDir in $toolkitDirs.Values) { . (Join-Path $toolkitDir 'scripts\shared.ps1') }
    $Inventory = Merge-Inventory @($toolkitDirs.Values | ForEach-Object { Read-JsonFile (Join-Path $_ 'inventory.json') })
    foreach ($client in $requestedClients) { Select-Client $client; Invoke-ClientStep $client 'Add-ClientInventoryItem' }

    $profilePaths = [ordered]@{}
    foreach ($client in $requestedClients) { Select-Client $client; $profilePaths[$client] = Join-Path $ConfigDir 'pc-profile.json' }
    $previousSelection = Read-PreviousSelection -SelectionPath $SelectionPath -ProfilePaths $profilePaths
    $menuEntries = Get-MenuEntry $Inventory
    $chosenNames = @(Resolve-Selection -Inventory $Inventory -MenuEntries $menuEntries -PreviousSelection $previousSelection -SetChoice $Set -OptionalChoice $Optional)
    $chosenOptional = @(Resolve-InventoryName -Inventory $Inventory -Names $chosenNames)
    $Selection = [ordered]@{
        chosen    = $chosenNames
        optional  = $chosenOptional
        toolIds   = Get-SelectedId $Inventory['tools'] $chosenOptional
        pluginIds = Get-SelectedId $(if ($Inventory.Contains('plugins')) { $Inventory['plugins'] }) $chosenOptional
        mcpIds    = Get-SelectedId $(if ($Inventory.Contains('mcp')) { $Inventory['mcp'] }) $chosenOptional
    }
    $optionalToolCount = @($Inventory['tools'] | Where-Object { $_['tier'] -eq 'optional' -and $_['id'] -in $chosenOptional -and (Test-InstallableItem $_) }).Count
    Write-Output "--- selection: essentials + $optionalToolCount optional tools; chosen: $(Get-ListText $chosenNames)"
    Save-Selection -PreviousSelection $previousSelection -Clients $requestedClients
    Save-ClientFolder -Clients $requestedClients

    if (-not $SkipToolkit) { Install-Toolkit -SetupScript (Join-Path $firstToolkit 'scripts\setup.ps1') -ToolIds $Selection.toolIds }
    Write-NewIssue
    # After the toolkit, so a Git installed just now is found.
    $script:PcProfile = Get-PcProfile
    foreach ($client in $requestedClients) {
        Select-Client $client
        # One client's write error must not skip the clients after it.
        try { Install-Client $client }
        catch {
            $Issues.Add("$client`: install stopped: $($_.Exception.Message)")
            Write-NewIssue
        }
    }
}
finally {
    if (Test-Path -LiteralPath $StagingDir) { Remove-Item -LiteralPath $StagingDir -Recurse -Force -ErrorAction SilentlyContinue }
    # The parent goes too when no other run is using it.
    $stagingParent = Split-Path -Parent $StagingDir
    if ((Test-Path -LiteralPath $stagingParent) -and -not (Get-ChildItem -LiteralPath $stagingParent -Force)) { Remove-Item -LiteralPath $stagingParent -Force -ErrorAction SilentlyContinue }
    [Console]::OutputEncoding = $PreviousOutputEncoding
}

Write-Output '--- steps only you can do (this PC)'
Write-Output '- `gh auth login` then `gh auth setup-git` (so git push uses that login)'
foreach ($tempDir in @($tempDirs | Select-Object -Unique)) {
    Write-Output "- optional antivirus exclusion for $tempDir (holds browser-profiles) and the toolchain folders"
}
Write-NewIssue
if ($Issues.Count -gt 0) { exit 1 }

#Requires -Version 7.4
<#
.SYNOPSIS
Installs this repo's agent set-up for one or more clients (Claude Code, OpenCode 2, GitHub Copilot CLI, OpenAI Codex CLI).
.DESCRIPTION
Order: toolkit selection (PC-level) -> toolkit (setup.ps1, once for the PC) -> for each client: render its tree from
core/ and clients/<client>/files (node tools/render.mjs), its programs (the desktop app, then the CLI, from winget,
unless present), copy the tree into the client's own config dir, merge the
client's native config, write the per-PC files (pc-profile.json, rules/machine.md) into that dir, print the steps only
a person can do.
Safe to re-run: identical files are skipped, a file that would change is backed up next to itself as
<file>.bak-<timestamp> first (only the newest backup of a file is kept), files that exist only on the PC are never deleted,
and secrets are never written. A file
an earlier run installed that the repo has since removed is moved to such a backup, unless it changed here
(repo-files.json in each client's config dir records what was installed for that client only).
The toolkit selection (-Set/-Optional, or a menu in an interactive console; else this PC's last choice; else the
essentials only; a group can leave members out: -Optional terminal-for-you:-bat) is stored once in %LOCALAPPDATA%\TailorAgents\selection.json and copied into each client's
pc-profile.json. A client installed without issues has its repo config files recorded next to it in sync-state.json,
so sync.ps1 can tell a later pull from this PC's own changes. -DryRun lists what would be written or merged and which
live files differ, and writes nothing.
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
    # Node, Java and .NET: Lts = the newest LTS the vendor's feed names at install time, Latest = the newest release.
    # Left out: a question in a console, else this PC's last choice, else Lts.
    [ValidateSet('Lts', 'Latest')]
    [string]$RuntimeVersion,
    [switch]$SkipToolkit,
    [switch]$DryRun,
    # Claude Code: no `claude plugin` calls.
    [switch]$SkipPlugins,
    # No check or install of the client programs: the desktop apps (Claude, Codex app, GitHub Copilot app, OpenCode
    # Desktop) and the CLIs (-SkipOpenCode is the old bootstrap name).
    [Alias('SkipOpenCode')]
    [switch]$SkipApp,
    # The desktop apps only, no CLI (Claude Code, Codex CLI, Copilot CLI, OpenCode CLI).
    [switch]$SkipCli,
    # OpenCode: the model (provider/model-id, optionally #variant) and per-agent models (searcher=provider/model,...).
    [string]$Model,
    [string[]]$AgentModel,
    # Codex: per-role models (-CodexAgentModel searcher=gpt-5.5,reviewer=gpt-5.5; roles searcher, implementer, reviewer).
    [string[]]$CodexAgentModel,
    # Tests: install this already-rendered tree instead of rendering one (exactly one client).
    [string]$TreeDir
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$RepoDir = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
. (Join-Path $RepoDir 'installer\common.ps1')
. (Join-Path $RepoDir 'installer\apps.ps1')
if (Test-PackagedProcess) {
    throw 'Run install.ps1 from a normal terminal, not from inside a packaged desktop app such as the Claude desktop app (its MSIX container redirects %LOCALAPPDATA%).'
}

$script:KnownClients = @('claude', 'opencode', 'copilot', 'codex')
$script:PlannedClients = @{}
# Milliseconds and the process id: two runs in the same second must not share a backup name.
$Timestamp = "$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')-$PID"
$Counts = [ordered]@{ created = 0; replaced = 0; merged = 0; unchanged = 0 }
$Issues = [System.Collections.Generic.List[string]]::new()
$PrintedIssueCount = 0
$ManualSteps = [System.Collections.Generic.List[string]]::new()
$SelectionPath = Join-Path $env:LOCALAPPDATA "$SelectionFolderName\selection.json"
$ClientsFilePath = Get-ClientsFilePath
# %TEMP% may be an 8.3 short path (C:\Users\LONGSE~1\...): the staging path is spelled in full.
$StagingDir = Join-Path (Get-LongPath $env:TEMP) "$SelectionFolderName\install-$Timestamp"
# What the client steps read besides the shared state.
$script:ClientOptions = [ordered]@{ SkipPlugins = [bool]$SkipPlugins; SkipApp = [bool]$SkipApp; SkipCli = [bool]$SkipCli; Model = $Model; AgentModel = @($AgentModel); CodexAgentModel = @($CodexAgentModel) }

# Names of tools, plugins and MCP servers this selection installs (essentials plus the chosen ones).
function Get-SelectedId($Items, [string[]]$ChosenOptional) {
    return @(@($Items) | Where-Object { $_ -and ($_['tier'] -eq 'essential' -or (Get-PluginName $_['id']) -in $ChosenOptional) } | ForEach-Object { $_['id'] })
}

# Writes selection.json; names this run's inventory does not know (another client's plugins or groups) are kept, and
# the clients of this run join "migrated" (their pc-profile.json selection is taken in and never read again).
function Save-Selection($PreviousSelection, [string[]]$Clients) {
    $knownNames = Get-KnownInventoryName $Inventory
    # a group with members left out (group:-item) counts as its group
    $keptNames = @(if ($PreviousSelection) { @($PreviousSelection['chosen']) | Where-Object { ($_ -split ':-')[0] -notin $knownNames } })
    $previousMigrated = @(if ($PreviousSelection) { $PreviousSelection['migrated'] })
    $migrated = @($previousMigrated + $Clients | Where-Object { $_ } | Select-Object -Unique)
    $document = [ordered]@{ chosen = @(@($Selection.chosen) + $keptNames | Select-Object -Unique); optional = @($Selection.optional); migrated = $migrated; runtimeVersion = $Selection.runtimeVersion }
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

# Records the repo's client files (the top level of clients/<client>/files, which holds the files sync.ps1 rebuilds) as
# this PC now has them installed, so a later sync.ps1 tells a pull from this PC's own changes (sync-state.json).
# plugins.json is left out of a run that skipped the plugin step: this PC has not applied it.
function Save-InstalledRepoState([string]$Client) {
    $texts = [ordered]@{}
    foreach ($file in @(Get-ChildItem -LiteralPath (Join-Path $RepoDir "clients\$Client\files") -File)) {
        if ($ClientOptions.SkipPlugins -and $file.Name -eq 'plugins.json') { continue }
        $texts[$file.FullName] = [IO.File]::ReadAllText($file.FullName)
    }
    Save-SyncState $texts
}

# An install with an issue did not apply everything: the client's old records go, so sync.ps1 falls back to file times
# instead of refusing against a hash of an earlier install.
function Clear-InstalledRepoState([string]$Client) {
    Clear-SyncState @(Get-ChildItem -LiteralPath (Join-Path $RepoDir "clients\$Client\files") -File | ForEach-Object FullName)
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
    $issueCountBefore = $Issues.Count
    # The steps print even when a later step throws: an earlier one may have added a step the person still needs.
    try {
        $script:ClientTree = Get-ClientTree $Client 'install.ps1'
        if ($ClientTree) {
            Invoke-ClientStep $Client 'Install-ClientApp'
            # dot-sourced here (not only inside a step), so the client's Get-ClientTreeFileText is seen by the tree copy
            $clientScript = Join-Path $RepoDir "clients\$Client\install.ps1"
            if (Test-Path -LiteralPath $clientScript) { . $clientScript }
            Install-ClientTree
            Invoke-ClientStep $Client 'Merge-ClientConfig'
            Install-PcFile
            $profilesDir = Join-Path (Get-ClientTempDir $ClientManifest) 'browser-profiles'
            if (-not $DryRun) { New-Item -ItemType Directory -Force $profilesDir | Out-Null }
            Invoke-ClientStep $Client 'Complete-ClientInstall'
            # only a real run from this repo that applied everything (a test tree is no repo copy)
            if (-not $DryRun -and -not $TreeDir) {
                if ($Issues.Count -eq $issueCountBefore) { Save-InstalledRepoState $Client }
                else { Clear-InstalledRepoState $Client }
            }
            Write-Output "--- summary ($Client): $($Counts.created) created, $($Counts.replaced) replaced (backed up as *.bak-$Timestamp), $($Counts.merged) merged, $($Counts.unchanged) unchanged"
        }
    }
    finally {
        Write-NewIssue
        Write-Output "--- steps only you can do ($Client)"
        foreach ($step in $ManualSteps) { Write-Output "- $step" }
    }
}

$tempDirs = @()
# The console's output encoding changes from here, so the finally restores it on every way out, a refusal included.
$PreviousOutputEncoding = [Console]::OutputEncoding
try {
    # Captured output (a pipe, a log) is read as UTF-8, not the console's code page.
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $requestedClients = @(Get-RequestedClient $Clients)
    if ($TreeDir -and $requestedClients.Count -ne 1) { throw '-TreeDir goes with exactly one client' }
    $writeRoots = @($SelectionPath, $ClientsFilePath, (Get-SyncStatePath))
    foreach ($client in $requestedClients) {
        Select-Client $client
        $writeRoots += @(Get-ClientRoot $ClientManifest $ConfigDir | ForEach-Object { $_.dir })
        $tempDirs += Get-ClientTempDir $ClientManifest
    }
    Assert-ScratchHome -WriteRoots $writeRoots -TempDirs $tempDirs
    # The data folder of an install from before the rename moves to the current name first (a dry run reads it there).
    Move-FormerSelectionFolder -DryRun:$DryRun
    $SelectionPath = Join-Path $env:LOCALAPPDATA "$SelectionFolderName\selection.json"
    $ClientsFilePath = Get-ClientsFilePath
    # Every client checks its own parameters before anything is written.
    foreach ($client in $requestedClients) { Select-Client $client; Invoke-ClientStep $client 'Test-ClientOption' }
    Write-Output "install $($requestedClients -join ', ')$(if ($DryRun) { ' (dry run)' })"

    # The toolkit files are rendered in PowerShell: Node may not be installed before the toolkit step.
    $toolkitDirs = [ordered]@{}
    foreach ($client in $requestedClients) {
        $toolkitDirs[$client] = Expand-ToolkitTree $client (Join-Path $StagingDir "toolkit-$client") (Get-ConfigDirOverride (Read-ClientManifest $client))
    }
    $firstToolkit = $toolkitDirs[$requestedClients[0]]
    . (Join-Path $firstToolkit 'scripts\inventory.ps1')
    # Each client's shared.ps1: Claude's adds Invoke-ClaudeJson, the rest is the same.
    foreach ($toolkitDir in $toolkitDirs.Values) { . (Join-Path $toolkitDir 'scripts\shared.ps1') }
    # Each client keeps its own inventory for its steps (Copilot must not treat OpenCode's 'github' server as its own);
    # the merged one serves the menu, the selection, the toolkit and the machine rules.
    $clientInventory = @{}
    foreach ($client in $requestedClients) {
        Select-Client $client
        $Inventory = Read-JsonFile (Join-Path $toolkitDirs[$client] 'inventory.json')
        Invoke-ClientStep $client 'Add-ClientInventoryItem'
        $clientInventory[$client] = $Inventory
    }
    $MergedInventory = Merge-Inventory @($requestedClients | ForEach-Object { $clientInventory[$_] })
    $Inventory = $MergedInventory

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
        # the question only when the toolkit step runs
        runtimeVersion = Resolve-RuntimeVersion -Choice $RuntimeVersion -PreviousSelection $previousSelection -Interactive ((Test-InteractiveConsole) -and -not $SkipToolkit)
    }
    Write-Output "--- runtime versions: $(if ($Selection.runtimeVersion -eq 'Latest') { 'newest release' } else { 'newest LTS, found at install time' })"
    $optionalToolCount = @($Inventory['tools'] | Where-Object { $_['tier'] -eq 'optional' -and $_['id'] -in $chosenOptional -and (Test-InstallableItem $_) }).Count
    Write-Output "--- selection: essentials + $optionalToolCount optional tools; chosen: $(Get-ListText $chosenNames)"
    Save-Selection -PreviousSelection $previousSelection -Clients $requestedClients
    Save-ClientFolder -Clients $requestedClients

    if (-not $SkipToolkit) { Install-Toolkit -SetupScript (Join-Path $firstToolkit 'scripts\setup.ps1') -ToolIds $Selection.toolIds -RuntimeVersion $Selection.runtimeVersion }
    Write-NewIssue
    # After the toolkit, so a Git installed just now is found.
    $script:PcProfile = Get-PcProfile
    foreach ($client in $requestedClients) {
        Select-Client $client
        $Inventory = $clientInventory[$client]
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
if (-not (Test-GitHubLoginDone)) { Write-Output '- `gh auth login` then `gh auth setup-git` (so git push uses that login)' }
Write-Output "- optional antivirus exclusion for $(@($tempDirs | Select-Object -Unique) -join ', ') (they hold browser-profiles) and the toolchain folders"
Write-NewIssue
if ($Issues.Count -gt 0) { exit 1 }

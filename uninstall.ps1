#Requires -Version 7.4
<#
.SYNOPSIS
Removes what install.ps1 set up, for one or more clients (Claude Code, OpenCode 2, GitHub Copilot CLI, OpenAI Codex CLI),
part by part, without breaking a client or anything else.
.DESCRIPTION
Parts, asked one by one in an interactive console (-Parts answers them; non-interactive runs need it):
  setup    the client's installed tree (only the files its repo-files.json lists, as installed), the repo's part of
           its native config (the PC's own keys, hooks, servers and text stay), pc-profile.json and the machine rules
  backups  the *.bak-<timestamp> files earlier installs left in the client's folders
  temp     the client's temp folder (%TEMP%\<client>: logs, caches, browser profiles)
  desktop  the client's desktop app;  cli  its command-line program (the program only: sign-in, sessions, history and
           the client's own settings always stay)
  toolkit  toolkit tools and Claude Code plugins you pick (-Tools), once for the PC
-KeepApps keeps every client program, toolkit tool and Claude Code plugin and removes only the set-up parts; -Keep
names the programs (claude-desktop, codex-cli, ...) and toolkit items to keep while the rest of the chosen parts go.
In a console without -Parts, a question offers to keep them all, else one list marks each program and tool keep and
you pick the ones to uninstall. -KeepMcpServers leaves the repo's MCP server entries in the OpenCode, Copilot and
Codex configs when their set-up goes (they become the PC's own).
A file or config value the PC changed since the install stays and is listed; a prompt (or -RemoveChanged) takes it too.
Before a changed file, a config holding changed values or a *.bak-* file goes, it is copied into
%USERPROFILE%\TailorAgents-backup\<timestamp>\<client>\, and the run prints that folder at the end.
Everything removed goes to the Recycle Bin, a rewritten config file's old version too. A client that is running is left
alone (close it first). A tool something still needs (Git, Node, mise, PowerShell 7, a tool another tool needs) is
refused, naming who needs it. At the end every client is checked: its config still reads, names no removed file, and
its command still starts. -DryRun lists what would go and writes nothing.
.EXAMPLE
pwsh -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients codex -Parts setup,backups,temp -DryRun
.EXAMPLE
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\uninstall.ps1 -Clients all -Parts toolkit -Tools hyperfine,python
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    # claude, opencode, copilot, codex or all; comma-separated works too. A menu asks when omitted in a console.
    [string[]]$Clients,
    # setup, backups, temp, desktop, cli, toolkit, app (desktop and cli) or all; a question per part when omitted.
    [string[]]$Parts,
    # With the toolkit part: tool or plugin names, or all; a menu asks when omitted in a console.
    [string[]]$Tools,
    # Every client program, toolkit tool and Claude Code plugin stays: only the set-up, backups and temp parts go.
    [switch]$KeepApps,
    # Client programs (<client>-desktop, <client>-cli) and toolkit items that stay while the rest of the chosen parts go.
    [string[]]$Keep,
    # The repo's MCP server entries stay in the client configs (OpenCode, Copilot, Codex) when the set-up goes.
    [switch]$KeepMcpServers,
    # Files and config values changed on this PC since the install go too.
    [switch]$RemoveChanged,
    [switch]$DryRun
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$PreviousOutputEncoding = [Console]::OutputEncoding
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$RepoDir = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
. (Join-Path $RepoDir 'installer\common.ps1')
. (Join-Path $RepoDir 'installer\apps.ps1')
. (Join-Path $RepoDir 'installer\remove.ps1')
if (Test-PackagedProcess) {
    throw 'Run uninstall.ps1 from a normal terminal, not from inside the Claude desktop app (its MSIX container redirects %LOCALAPPDATA%).'
}

$KnownClients = @('claude', 'opencode', 'copilot', 'codex')
$script:PlannedClients = @{}
$script:TreeDir = ''
$ClientParts = @('setup', 'backups', 'temp', 'desktop', 'cli')
# The parts that are not programs or tools: all that -KeepApps removes, and the per-part questions of a console run.
$SetupParts = @('setup', 'backups', 'temp')
$AllParts = $ClientParts + @('toolkit')
$Timestamp = "$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')-$PID"
$script:Counts = [ordered]@{ created = 0; replaced = 0; unchanged = 0 }
$Issues = [System.Collections.Generic.List[string]]::new()
$PrintedIssueCount = 0
$ManualSteps = [System.Collections.Generic.List[string]]::new()
$ChangedItems = [System.Collections.Generic.List[string]]::new()
# true only in the second pass of a set-up, after its changed files and configs were backed up (Uninstall-ClientSetup)
$RemoveChangedValues = $false
# -RemoveChanged: the changed files and values of every set-up go too, without a question
$RemoveChangedRequested = [bool]$RemoveChanged
$script:RemovedFiles = [System.Collections.Generic.List[string]]::new()
$script:RemovedFolders = [ordered]@{}
$script:TouchedConfigFiles = [System.Collections.Generic.List[string]]::new()
$SelectionPath = Join-Path $env:LOCALAPPDATA "$SelectionFolderName\selection.json"
$ClientsFilePath = Get-ClientsFilePath
$SharedFolder = Split-Path -Parent $ClientsFilePath
$StagingDir = Join-Path (Get-LongPath $env:TEMP) "$SelectionFolderName\uninstall-$Timestamp"
# Files edited by hand, a config about to lose values changed by hand, and earlier installs' *.bak-* files are copied
# here before they go: one folder per run, in the home folder beside the clients' config folders.
$BackupRoot = Join-Path $HOME "$SelectionFolderName-backup\$Timestamp"
$script:BackedUpCount = 0
$BackupFailures = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$script:ClientOptions = [ordered]@{ SkipPlugins = $true; SkipApp = $true; SkipCli = $true; Model = ''; AgentModel = @(); CodexAgentModel = @() }
$script:Selection = [ordered]@{ chosen = @(); optional = @(); toolIds = @(); pluginIds = @(); mcpIds = @() }
$PcProfile = $null
$script:RemovalSucceeded = $false
# The tools every part of this PC's set-up runs on, and why (Get-ToolNeed adds the cases that depend on what stays).
$UninstallerTool = 'pwsh'
# The runtime each mise backend installs and runs its tools with (an npm: tool needs node, ...).
$BackendNeeds = [ordered]@{ 'npm:' = 'node'; 'pipx:' = 'uv'; 'dotnet:' = 'dotnet-sdk'; 'go:' = 'go-sdk'; 'cargo:' = 'rustup' }
$ProfileMarkers = [ordered]@{ mise = @('mise activate pwsh', 'mise activate bash'); direnv = @('direnv hook pwsh', 'direnv hook bash') }
# The trailing comment of setup.ps1's PATH repair line in the PowerShell profile (its $PathRepairMarker).
$PathRepairMarker = 'adds the saved PATH entries this window lacks'

function Write-NewIssue {
    for ($index = $script:PrintedIssueCount; $index -lt $Issues.Count; $index++) { Write-Output "issue: $($Issues[$index])" }
    $script:PrintedIssueCount = $Issues.Count
}

# y or n (empty = n), asked again until it is one of them.
function Read-YesNo([string]$Question) {
    for (;;) {
        $answer = (Read-Host -Prompt "$Question [y/N]").Trim().ToLowerInvariant()
        if ($answer -in @('', 'n', 'no')) { return $false }
        if ($answer -in @('y', 'yes')) { return $true }
    }
}

# -Parts as part names (app = desktop and cli, all = every part); $null when not given.
function Resolve-PartName([string[]]$Requested) {
    if (-not $Requested) { return $null }
    $names = @($Requested | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
    if ('all' -in $names) { return $AllParts }
    $expanded = @($names | ForEach-Object { if ($_ -eq 'app') { 'desktop'; 'cli' } else { $_ } })
    $unknown = @($expanded | Where-Object { $_ -notin $AllParts })
    if ($unknown.Count -gt 0) { throw "unknown part(s): $($unknown -join ', '); known: $($AllParts -join ', '), app, all" }
    return @($AllParts | Where-Object { $_ -in $expanded })
}

# --- what each client has on this PC

# A client's parts that are present here: set-up, backups, temp folder, and each of its programs. The backups (a
# recursive look through its folders) are searched only for a client whose parts are asked about (-WithBackups).
function Get-ClientInventory([string]$Client, [switch]$WithBackups) {
    Select-Client $Client
    $roots = Get-ClientRoot $ClientManifest $ConfigDir
    $backups = @(if ($WithBackups) { foreach ($root in $roots) { Find-BackupFile $root.dir } })
    $apps = @(Invoke-ClientStep $Client 'Get-ClientApp')
    $present = [ordered]@{}
    if (Test-ClientSetup $ClientManifest) { $present['setup'] = "its set-up in $(@($roots | ForEach-Object { $_.dir }) -join ', ')" }
    if ($backups.Count -gt 0) { $present['backups'] = "$($backups.Count) backup file(s) (*.bak-*) of earlier installs" }
    $tempDir = Get-ClientTempDir $ClientManifest
    if (Test-Path -LiteralPath $tempDir) { $present['temp'] = "its temp folder $tempDir (logs, caches, browser profiles)" }
    foreach ($app in $apps) {
        $source = Get-AppSource $app
        if (-not $source) { continue }
        # a packaged desktop app's own data may go with it (Windows removes it), unless the facts say it stays
        $dataNote = if ($app['kind'] -eq 'desktop' -and -not ($app.Contains('dataStays') -and $app['dataStays'])) { '; Windows may remove its own data with it, so you may have to sign in again after a reinstall' } else { '' }
        $present[$app['kind']] = "$($app['name']) (installed by $source$dataNote)"
    }
    return [ordered]@{ client = $Client; present = $present; backups = $backups; apps = $apps; chosen = [System.Collections.Generic.List[string]]::new() }
}

# The parts to remove per client: -Parts where given, else a question per present set-up part (the programs are
# picked in one list with the toolkit items, Read-ItemPick).
function Select-ClientPart($Plans, $RequestedParts) {
    foreach ($plan in $Plans) {
        if ($plan.present.Count -eq 0) { Write-Output "$($plan.client): nothing of it on this PC"; continue }
        foreach ($part in $ClientParts) {
            if (-not $plan.present.Contains($part)) { continue }
            $wanted = if ($null -ne $RequestedParts) { $part -in $RequestedParts } elseif ($part -in $SetupParts) { Read-YesNo "$($plan.client): remove $($plan.present[$part])?" } else { $false }
            if ($wanted) { $plan.chosen.Add($part) }
        }
    }
}

# --- programs and tools to keep

# The name a client program is kept or picked by: <client>-desktop or <client>-cli.
function Get-AppPickName([string]$Client, $App) { return "$Client-$($App['kind'])" }

# The client programs of these plans that are on this PC, as pick items (name, label, client, kind).
function Get-AppPickItem($Plans) {
    return @(foreach ($plan in $Plans) {
            foreach ($app in $plan.apps) {
                if ($plan.present.Contains($app['kind'])) { [ordered]@{ name = Get-AppPickName $plan.client $app; label = $app['name']; client = $plan.client; kind = $app['kind'] } }
            }
        })
}

# -Keep checked against the programs and toolkit items on this PC; throws on a name that is neither.
function Assert-KeepName([string[]]$Names, $AppItems, $Candidates) {
    $known = @(@($AppItems | ForEach-Object { $_.name }) + @($Candidates | ForEach-Object { $_['name'] }))
    $unknown = @($Names | Where-Object { $_ -notin $known })
    if ($unknown.Count -gt 0) {
        throw "not a client program or toolkit item on this PC: $($unknown -join ', '); on this PC: $(Get-ListText $known) (toolkit items only with -Parts toolkit)"
    }
}

# One list of the client programs and toolkit items on this PC, each marked keep; the answer names the ones to
# uninstall (numbers or names, comma-separated, or all; empty = keep everything).
function Read-ItemPick($AppItems, $Candidates) {
    $entries = @(@($AppItems | ForEach-Object { [ordered]@{ name = $_.name; text = "$($_.label), $($_.kind)" } }) +
        @($Candidates | ForEach-Object { [ordered]@{ name = $_['name']; text = "$($_['kind'])$(if ($_['item'].Contains('why')) { ": $($_['item']['why'])" })" } }))
    if ($entries.Count -eq 0) { return @() }
    $lines = for ($index = 0; $index -lt $entries.Count; $index++) { '{0,3}. [keep] {1} ({2})' -f ($index + 1), $entries[$index].name, $entries[$index].text }
    $known = @($entries | ForEach-Object { $_.name })
    $prompt = "Client programs and toolkit items on this PC, all kept:`n$($lines -join "`n")`nNumbers or names to uninstall, comma-separated, or all (empty = keep everything)"
    for (;;) {
        $tokens = @((Read-Host -Prompt $prompt).Trim() -split '[,\s]+' | Where-Object { $_ })
        if ($tokens.Count -eq 0) { return @() }
        if ('all' -in $tokens) { return $known }
        $names = @($tokens | ForEach-Object { if ($_ -match '^\d+$' -and [int]$_ -ge 1 -and [int]$_ -le $entries.Count) { $known[[int]$_ - 1] } else { $_ } })
        if (@($names | Where-Object { $_ -notin $known }).Count -eq 0) { return @($names | Select-Object -Unique) }
        $prompt = "Numbers go from 1 to $($entries.Count), names as listed; numbers or names, comma-separated, or all (empty = keep everything)"
    }
}

# The picked programs join their plans' chosen parts; the other names are returned (the toolkit items picked).
function Add-PickedApp($Plans, [string[]]$Names) {
    foreach ($item in @(Get-AppPickItem $Plans | Where-Object { $_.name -in $Names })) {
        $plan = @($Plans | Where-Object { $_.client -eq $item.client })[0]
        if ($item.kind -notin $plan.chosen) { $plan.chosen.Add($item.kind) }
    }
    $appNames = @(Get-AppPickItem $Plans | ForEach-Object { $_.name })
    return @($Names | Where-Object { $_ -notin $appNames })
}

# --- toolkit

# Where setup.ps1 unpacks a release-zip item.
function Get-ReleaseZipFolder($Tool) { return Join-Path $env:LOCALAPPDATA "Programs\$($Tool['id'])\$($Tool['folder'])" }

# A release-zip item: its folder goes to the Recycle Bin, and the user variable setup.ps1 set for it is cleared when
# it still points at that folder (tests leave the real variable alone).
function Uninstall-ReleaseZip($Tool) {
    $folder = Get-ReleaseZipFolder $Tool
    Move-PathToBin @($folder) $null "toolkit $($Tool['id'])"
    $script:RemovalSucceeded = -not (Test-Path -LiteralPath $folder) -or $DryRun
    $variableName = $Tool['environmentVariable']
    if (-not $variableName) { return }
    if ($env:AGENTS_INSTALL_TEST -eq '1') { Write-Output "test: the user variable $variableName is left alone"; return }
    if ([Environment]::GetEnvironmentVariable($variableName, 'User') -ne $folder) { return }
    if (-not $DryRun) { [Environment]::SetEnvironmentVariable($variableName, $null, 'User') }
    Write-Change 'removed' "the user variable $variableName"
}

# A winget item's installed package id: the pinned one, or for a runtime with an LTS line (installed at the major its
# vendor's feed named then) the newest installed id of that line; the pinned id when none is installed.
function Get-InstalledWingetPackage($Tool, $Installed) {
    if (-not $Tool.Contains('versionLine') -or $Installed.Contains($Tool['package'])) { return $Tool['package'] }
    $pattern = '^' + [regex]::Escape($Tool['versionLine']['package']).Replace('\{major}', '(\d+)') + '$'
    $matching = @($Installed | Where-Object { $_ -match $pattern } | Sort-Object { [int]([regex]::Match($_, $pattern).Groups[1].Value) } -Descending)
    if ($matching.Count -eq 0) { return $Tool['package'] }
    return $matching[0]
}

# The toolkit items of the inventory that are on this PC: tools (winget, mise, PowerShell module) and Claude plugins.
function Get-ToolkitCandidate {
    $installed = Get-InstalledPackage -Toolkit
    $candidates = [System.Collections.Generic.List[object]]::new()
    foreach ($tool in @($Inventory['tools'] | Where-Object { $_ -and (Test-InstallableItem $_) })) {
        if ($tool['kind'] -eq 'release-zip') {
            if (Test-Path -LiteralPath (Get-ReleaseZipFolder $tool)) { $candidates.Add([ordered]@{ name = $tool['id']; kind = 'release-zip'; package = $tool['id']; item = $tool }) }
            continue
        }
        $key = switch ($tool['kind']) {
            'winget' { Get-InstalledWingetPackage $tool $installed }
            'mise' { "mise:$(Get-MiseToolName $tool['package'])" }
            'psmodule' { "psmodule:$($tool['package'])" }
            default { '' }
        }
        if (-not $key -or -not $installed.Contains($key)) { continue }
        $package = if ($tool['kind'] -eq 'winget') { $key } else { $tool['package'] }
        $candidates.Add([ordered]@{ name = $tool['id']; kind = $tool['kind']; package = $package; item = $tool })
    }
    foreach ($plugin in @($(if ($Inventory.Contains('plugins')) { $Inventory['plugins'] }) | Where-Object { $_ })) {
        if ($installed.Contains("plugin:$($plugin['id'])")) { $candidates.Add([ordered]@{ name = Get-PluginName $plugin['id']; kind = 'plugin'; package = $plugin['id']; item = $plugin }) }
    }
    return , $candidates
}

# The clients whose set-up stays after this run, and the client programs that stay.
function Get-RemainingClient($Plans) {
    $setups = @($Plans | Where-Object { $_.present.Contains('setup') -and 'setup' -notin $_.chosen } | ForEach-Object { $_.client })
    $apps = @(foreach ($plan in $Plans) {
            foreach ($app in $plan.apps) {
                if ($plan.present.Contains($app['kind']) -and $app['kind'] -notin $plan.chosen) { [ordered]@{ client = $plan.client; app = $app; source = Get-AppSource $app } }
            }
        })
    # every client program's npm package, the ones this run removes too (a removed program needs no Node)
    $appNpmPackages = @(foreach ($plan in $Plans) { foreach ($app in $plan.apps) { if ($app.Contains('npm') -and $app['npm']) { $app['npm'] } } })
    return [ordered]@{ setups = $setups; apps = $apps; appNpmPackages = $appNpmPackages }
}

# The guard hooks send these commands to the tool (inventory ids), so a set-up that stays loses a command when it goes.
# Only ripgrep: pre-bash.js gives an install hint and a fallback when fd, eza or tokei are missing.
$GuardRedirects = [ordered]@{ ripgrep = 'grep, find and wc to rg' }

# What PC-own tools (not inventory items) depend on a runtime: mise tools of its backends, and for Node the npm globals.
function Get-OwnToolDependent([string]$Runtime, $Remaining, $StayingTools, $GoingTools) {
    $installed = Get-InstalledPackage
    $goingMiseTools = @($GoingTools | Where-Object { $_['kind'] -eq 'mise' } | ForEach-Object { "mise:$(Get-MiseToolName $_['package'])" })
    # the inventory tools that stay are named by Get-ToolNeed already
    $stayingMiseTools = @($StayingTools | Where-Object { $_['kind'] -eq 'mise' } | ForEach-Object { "mise:$(Get-MiseToolName $_['package'])" })
    $dependents = [System.Collections.Generic.List[string]]::new()
    foreach ($prefix in @($BackendNeeds.Keys | Where-Object { $BackendNeeds[$_] -eq $Runtime })) {
        foreach ($entry in @($installed | Where-Object { $_.StartsWith("mise:$prefix") -and $_ -notin $goingMiseTools -and $_ -notin $stayingMiseTools })) { $dependents.Add($entry.Substring(5)) }
    }
    if ($Runtime -eq 'node') {
        # npm itself and corepack come with Node; a client program's package is covered by its own rule
        $ignored = @('npm', 'corepack') + @($Remaining.appNpmPackages)
        foreach ($entry in @($installed | Where-Object { $_.StartsWith('npm:') })) {
            if ($entry.Substring(4) -notin $ignored) { $dependents.Add("$($entry.Substring(4)) (npm global)") }
        }
    }
    return @($dependents)
}

# Why a picked tool must stay ('' when it may go): what the set-up, the programs and the other tools that stay need.
function Get-ToolNeed($Candidate, $Remaining, $StayingTools, $GoingTools) {
    $name = $Candidate['name']
    $setupText = if ($Remaining.setups.Count -gt 0) { "the set-up of $($Remaining.setups -join ', ')" } else { '' }
    if ($name -eq $UninstallerTool) { return 'uninstall.ps1 runs on it (remove it afterwards: winget uninstall Microsoft.PowerShell)' }
    if ($name -eq 'git') {
        if ($setupText) { return "$setupText (Git Bash runs the guard hooks and the shell rules)" }
        $claudeApps = @($Remaining.apps | Where-Object { $_.client -eq 'claude' })
        if ($claudeApps.Count -gt 0) { return 'Claude Code (it needs Git for Windows on Windows)' }
    }
    if ($name -eq 'node') {
        if ($setupText) { return "$setupText (every guard hook runs on Node)" }
        $npmApps = @($Remaining.apps | Where-Object { $_.source -eq 'npm' } | ForEach-Object { $_.app['name'] })
        if ($npmApps.Count -gt 0) { return "$($npmApps -join ', ') (installed with npm)" }
    }
    if ($name -eq 'uv' -and $setupText) { return "$setupText (uv runs the skills' Python scripts)" }
    if ($GuardRedirects.Contains($name) -and $setupText) { return "$setupText (the guard hooks send $($GuardRedirects[$name]))" }
    if ($Candidate['kind'] -eq 'plugin' -and -not (Get-Command claude -ErrorAction SilentlyContinue)) { return 'claude is not on PATH, so the plugin cannot be uninstalled' }
    $dependents = @($StayingTools | Where-Object { $name -in @(Get-ToolDependency $_) } | ForEach-Object { $_['name'] })
    $dependents += @(Get-OwnToolDependent $name $Remaining $StayingTools $GoingTools)
    if ($name -eq 'mise') {
        # every mise tool that stays, the PC's own ones too, runs through mise
        $goingMiseTools = @($GoingTools | Where-Object { $_['kind'] -eq 'mise' } | ForEach-Object { "mise:$(Get-MiseToolName $_['package'])" })
        $installed = Get-InstalledPackage
        $dependents += @($installed | Where-Object { $_.StartsWith('mise:') -and $_ -notin $goingMiseTools } | ForEach-Object { $_.Substring(5) })
    }
    $dependents = @($dependents | Select-Object -Unique)
    if ($dependents.Count -gt 0) { return "$($dependents -join ', ') (they need it)" }
    return ''
}

# What a toolkit item needs: its inventory needs, the runtime its mise backend runs on, and Git for direnv's hook.
function Get-ToolDependency($Candidate) {
    $needs = @(Get-ItemDependency $Candidate['item'])
    foreach ($prefix in @($BackendNeeds.Keys)) {
        if ($Candidate['kind'] -eq 'mise' -and "$($Candidate['package'])".StartsWith($prefix)) { $needs += $BackendNeeds[$prefix] }
    }
    if ($Candidate['name'] -eq 'direnv') { $needs += 'git' }
    return @($needs | Select-Object -Unique)
}

# The picked tools split into those that may go and those that stay (with why), repeated until nothing changes: a
# refused tool stays, so what it needs stays too.
function Split-PickedTool($Candidates, [string[]]$PickedNames, $Remaining) {
    $refused = [ordered]@{}
    for (;;) {
        $going = @($Candidates | Where-Object { $_['name'] -in $PickedNames -and -not $refused.Contains($_['name']) })
        $staying = @($Candidates | Where-Object { $_['name'] -notin @($going | ForEach-Object { $_['name'] }) })
        $newlyRefused = 0
        foreach ($candidate in $going) {
            $need = Get-ToolNeed $candidate $Remaining $staying $going
            if ($need) { $refused[$candidate['name']] = $need; $newlyRefused++ }
        }
        if ($newlyRefused -eq 0) { return [ordered]@{ going = $going; refused = $refused } }
    }
}

# Tool names or numbers (all = every candidate); throws on an unknown one.
function Resolve-ToolName($Candidates, [string[]]$Requested) {
    $tokens = @($Requested | ForEach-Object { $_ -split '[,\s]+' } | Where-Object { $_ })
    $known = @($Candidates | ForEach-Object { $_['name'] })
    if ('all' -in $tokens) { return $known }
    $names = @($tokens | ForEach-Object {
            if ($_ -match '^\d+$' -and [int]$_ -ge 1 -and [int]$_ -le $Candidates.Count) { $known[[int]$_ - 1] } else { $_ }
        })
    $unknown = @($names | Where-Object { $_ -notin $known })
    if ($unknown.Count -gt 0) {
        throw "not a toolkit item on this PC: $($unknown -join ', '); on this PC: $(Get-ListText $known)"
    }
    return @($names | Select-Object -Unique)
}

# --- removal steps

# Runs one removal command; $RemovalSucceeded says whether it worked (a dry run counts as worked). Functions that
# print lines return nothing: a returned value would carry the printed lines with it.
function Invoke-RemovalCommand([string]$Program, [string[]]$Arguments, [string]$Label) {
    $script:RemovalSucceeded = $false
    if ($DryRun) { Write-Output "dry-run: $Program $($Arguments -join ' ')"; $script:RemovalSucceeded = $true; return }
    Assert-NotTestInstall $Label
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & $Program @Arguments 2>&1
    if ($LASTEXITCODE -eq 0) { Write-Output "done: $Label"; $script:RemovalSucceeded = $true; return }
    $text = ($output -join ' ')
    $Issues.Add("$Label failed (exit $LASTEXITCODE): $($text.Substring(0, [Math]::Min(200, $text.Length)))")
}

# Whether the changed files and values of the set-up just reduced go too: -RemoveChanged, else a question in a
# console; otherwise they stay and a step says how to remove them.
function Test-ChangedRemoval([string]$Client, [int]$Count) {
    if ($Count -eq 0) { return $false }
    if ($RemoveChangedRequested) { return $true }
    if ($DryRun -or -not (Test-InteractiveConsole)) {
        $ManualSteps.Add("$Client`: $Count file(s) and config value(s) changed on this PC stayed (listed above as kept); run uninstall.ps1 again with -RemoveChanged to remove them too")
        return $false
    }
    return Read-YesNo "$Client`: remove these $Count changed file(s) and value(s) too?"
}

# The step for files that stay because the PC's own config names them.
function Add-OwnNamedStep([string]$Client, [int]$Count) {
    $ManualSteps.Add("$Client`: $Count file(s) stayed because your own config names them (-RemoveChanged cannot take them); remove that reference from the config, then run uninstall.ps1 again")
}

# The set-up of the selected client: config first (so nothing names a file that is gone), then the files; the client
# joins $RemovedSetups when its set-up went.
function Uninstall-ClientSetup([string]$Client, $RemovedSetups) {
    Write-Output '--- set-up'
    $script:ClientTree = Get-ClientTree $Client 'uninstall.ps1'
    if (-not $ClientTree) {
        $Issues.Add("$Client`: its set-up stayed: without the repo's rendered copy its config cannot be told apart from yours; once the cause above is fixed, run uninstall.ps1 -Clients $Client -Parts setup again")
        return
    }
    $ChangedItems.Clear()
    $issuesBefore = $Issues.Count
    Invoke-ClientStep $Client 'Clear-ClientConfig'
    if ($Issues.Count -gt $issuesBefore) {
        # a config that still names the hooks and files must keep them, or the client breaks
        $Issues.Add("$Client`: its set-up files stayed, because its config could not be cleaned (see above); fix that file, then run uninstall.ps1 again")
        return
    }
    $roots = Get-ClientRoot $ClientManifest $ConfigDir
    $states = foreach ($root in $roots) { [ordered]@{ root = $root; files = Get-InstalledRepoFile $root.dir } }
    $configFiles = @(Invoke-ClientStep $Client 'Get-ClientConfigFile')
    $repoFiles = @(foreach ($state in $states) { $state.files.same; $state.files.changed })
    # a file a kept config value names stays with it (a dry run rewrote no config, so it cannot tell)
    $named = @(if (-not $DryRun) { Get-StillNamedFile $ConfigDir $configFiles $repoFiles })
    foreach ($state in $states) { Move-PathToBin @($state.files.same | Where-Object { $_ -notin $named }) $state.root.dir 'set-up' }
    $changedFiles = @(foreach ($state in $states) { foreach ($path in $state.files.changed) { "$($state.root.prefix)$([IO.Path]::GetRelativePath($state.root.dir, $path))" } })
    # with -RemoveChanged they go after the backup below, so they are not called kept
    $changedState = if ($RemoveChangedRequested) { 'changed on this PC (backed up before it goes)' } else { 'kept (changed on this PC)' }
    foreach ($item in @($changedFiles) + @($ChangedItems)) { Write-Output "$changedState`: $item" }
    $namedOnly = @($named | Where-Object { $_ -notin @($states | ForEach-Object { $_.files.changed }) })
    if (-not $RemoveChangedRequested) { foreach ($path in $namedOnly) { Write-Output "kept (a kept config value names it): $path" } }
    $keptCount = $changedFiles.Count + $ChangedItems.Count + $namedOnly.Count
    # -RemoveChanged takes only the changed files and values; a file only the PC's own config names stays whatever is passed
    $removableCount = $changedFiles.Count + $ChangedItems.Count
    if (Test-ChangedRemoval $Client $removableCount) {
        $script:RemoveChangedValues = $true
        # what was edited by hand goes into the backup folder first; what could not be copied stays
        if ($ChangedItems.Count -gt 0) {
            # each item starts with the config file that holds it ("settings.json: model"); only those files are copied
            $configPaths = @($ChangedItems | ForEach-Object { ($_ -split ': ', 2)[0] } | Select-Object -Unique | ForEach-Object { Join-Path $ConfigDir $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
            Save-BackupCopy $configPaths $ConfigDir $Client
            if (@($configPaths | Where-Object { $BackupFailures.Contains($_) }).Count -eq 0) {
                # a dry run wrote no config, so a second pass would only repeat the first one's lines
                if ($DryRun) { foreach ($item in $ChangedItems) { Write-Output "would remove (changed on this PC): $item" } }
                $ChangedItems.Clear()
                if (-not $DryRun) { Invoke-ClientStep $Client 'Clear-ClientConfig' }
            }
        }
        foreach ($state in $states) { Save-BackupCopy @($state.files.changed) $state.root.dir (Join-Path $Client $state.root.prefix) }
        $unsaved = @(foreach ($state in $states) { $state.files.changed | Where-Object { $BackupFailures.Contains($_) } })
        $named = @(if (-not $DryRun) { Get-StillNamedFile $ConfigDir $configFiles $repoFiles })
        foreach ($state in $states) { Move-PathToBin @(@($state.files.same) + @($state.files.changed) | Where-Object { $_ -notin $named -and $_ -notin $unsaved }) $state.root.dir 'set-up' }
        $script:RemoveChangedValues = $false
        foreach ($path in $named) { Write-Output "kept (a kept config value names it): $path" }
        $keptCount = $ChangedItems.Count + $named.Count + @($unsaved | Where-Object { $_ -notin $named }).Count
        # -RemoveChanged took the repo values the PC changed; what stays is named by the PC's own config
        if ($named.Count -gt 0) { Add-OwnNamedStep $Client $named.Count }
    }
    elseif ($removableCount -eq 0 -and $namedOnly.Count -gt 0) { Add-OwnNamedStep $Client $namedOnly.Count }
    $machineRule = $ClientManifest['install']['machineRule']
    if ($machineRule) { Clear-GeneratedFile $machineRule }
    Clear-GeneratedFile 'pc-profile.json'
    foreach ($state in $states) {
        # with changed items kept, repo-files.json stays too: a later -RemoveChanged run finds them through it
        if ($keptCount -eq 0) { Move-PathToBin @(Join-Path $state.root.dir $OwnManifestName) $state.root.dir 'set-up' }
        Clear-EmptyFolder (@($state.files.same) + @($state.files.changed)) $state.root.dir
    }
    if ($keptCount -eq 0) { $RemovedSetups.Add($Client) }
}

# One client program: winget, npm or its own files; a program found only on PATH is a step for you.
function Uninstall-ClientApp([string]$Client, $App) {
    Write-Output "--- $($App['name'])"
    $source = Get-AppSource $App
    $removedBefore = $RemovedFiles.Count
    $script:RemovalSucceeded = $false
    if ($App['kind'] -eq 'cli') { Invoke-ClientStep $Client 'Clear-ClientAppLink' }
    switch ($source) {
        'winget' { Invoke-RemovalCommand 'winget' @('uninstall', '-e', '--id', $App['package'], '--disable-interactivity', '--accept-source-agreements') "winget uninstall $($App['package'])" }
        'npm' { Invoke-RemovalCommand 'npm' @('uninstall', '-g', $App['npm']) "npm uninstall -g $($App['npm'])" }
        'native' { Move-PathToBin @(Get-AppNativePath $App) $HOME $App['name'] }
        'command' {
            $path = (Get-Command $App['command'] -CommandType Application | Select-Object -First 1).Source
            $ManualSteps.Add("remove $($App['name']) yourself: it is at $path, installed neither by winget, npm nor its own installer")
        }
        default { Write-Output "absent: $($App['name'])" }
    }
    $linkGone = $RemovedFiles.Count -gt $removedBefore
    if ($linkGone -and $source -in @('winget', 'npm') -and -not $RemovalSucceeded) {
        $Issues.Add("$($App['name'])`: its command link went but the program stayed; run install.ps1 -Clients $Client again to bring the command back")
    }
}

# A picked toolkit item; it joins $RemovedTools when it went, and its PC settings go with it.
function Uninstall-ToolkitItem($Candidate, $RemovedTools) {
    $package = $Candidate['package']
    $script:RemovalSucceeded = $false
    switch ($Candidate['kind']) {
        'plugin' { Invoke-RemovalCommand 'claude' @('plugin', 'uninstall', $package, '--scope', 'user') "claude plugin uninstall $package" }
        'mise' { Invoke-RemovalCommand 'mise' @('unuse', '-g', $package) "mise unuse -g $package" }
        'winget' { Invoke-RemovalCommand 'winget' @('uninstall', '-e', '--id', $package, '--disable-interactivity', '--accept-source-agreements') "winget uninstall $package" }
        'release-zip' { Uninstall-ReleaseZip $Candidate['item'] }
        'psmodule' {
            if ($DryRun) { Write-Output "dry-run: Uninstall-Module $package -AllVersions"; $script:RemovalSucceeded = $true }
            else {
                Assert-NotTestInstall "Uninstall-Module $package"
                try { Uninstall-Module -Name $package -AllVersions -Force -ErrorAction Stop; Write-Output "done: Uninstall-Module $package"; $script:RemovalSucceeded = $true }
                catch { $Issues.Add("Uninstall-Module $package failed: $($_.Exception.Message)") }
            }
        }
        default { $Issues.Add("$($Candidate['name'])`: no way to uninstall a $($Candidate['kind']) item") }
    }
    if (-not $RemovalSucceeded) { return }
    $RemovedTools.Add($Candidate['name'])
    Clear-ToolSetting $Candidate['name']
}

# One picked toolkit item; a failure (a refused test step, a command that throws) is an issue, and the next item runs.
function Invoke-ToolkitRemoval($Candidate, $RemovedTools) {
    try { Uninstall-ToolkitItem $Candidate $RemovedTools }
    catch { $Issues.Add("toolkit: $($Candidate['name']) stayed: $($_.Exception.Message)") }
}

# What of these client programs runs now: their processes, and for an npm-installed one the node process running it.
function Get-RunningApp($Apps) {
    $names = @($Apps | ForEach-Object { @($_['processes']) } | Where-Object { $_ } | Select-Object -Unique)
    $npmPackages = @($Apps | Where-Object { $_.Contains('npm') -and (Get-AppSource $_) -eq 'npm' } | ForEach-Object { $_['npm'] })
    return @(@(Get-RunningClientProcess $names) + @(Get-RunningNpmProgram $npmPackages))
}

# Whether Claude Code plugins may be removed now. `claude plugin uninstall` is built to run beside live sessions, and an
# agent running this script is one (CLAUDECODE=1 in its shell): then they go and a step says to restart. From a plain
# terminal, a running Claude Code leaves its plugins alone, as it leaves the rest of its set-up.
function Test-PluginRemovalAllowed($Plans) {
    $claudePlan = @($Plans | Where-Object { $_.client -eq 'claude' }) | Select-Object -First 1
    if (-not $claudePlan) { return $true }
    $running = @(Get-RunningApp $claudePlan.apps)
    if ($running.Count -eq 0) { return $true }
    if ($env:CLAUDECODE -eq '1') {
        if (-not $DryRun) { $ManualSteps.Add("claude: its plugins were removed while it runs ($($running -join ', ')); restart it so it stops loading them") }
        return $true
    }
    $Issues.Add("claude: it is running ($($running -join ', ')), so its plugins stayed: close every window and terminal of it, then run uninstall.ps1 again")
    return $false
}

# setup.ps1's PC settings for a removed tool: its shell profile lines, and for mise its shims folder on the PATH.
function Clear-ToolSetting([string]$Name) {
    if (-not $ProfileMarkers.Contains($Name)) { return }
    Clear-ProfileLine $PROFILE $ProfileMarkers[$Name][0]
    Clear-PathRepairLine $PROFILE $PathRepairMarker @($ProfileMarkers.Values | ForEach-Object { $_[0] }) $ProfileMarkers[$Name][0]
    Clear-ProfileLine (Join-Path $HOME '.bashrc') $ProfileMarkers[$Name][1]
    if ($Name -eq 'mise') { Clear-UserPathEntry (Join-Path $env:LOCALAPPDATA 'mise\shims') }
}

# selection.json without the removed items, so the next install does not bring back an optional one it chose (an
# essential tool, or one of a chosen group, comes back unless that install runs with -SkipToolkit).
function Save-SelectionWithout([string[]]$Names) {
    $document = Read-JsonFile $SelectionPath
    if ($document -isnot [System.Collections.IDictionary]) { return }
    foreach ($key in @('chosen', 'optional')) {
        if ($document.Contains($key)) { $document[$key] = @(@($document[$key]) | Where-Object { $_ -notin $Names }) }
    }
    Save-RewrittenFile $SelectionPath (($document | ConvertTo-Json -Depth 5) + "`n")
}

# clients.json without the clients whose set-up went; with no set-up left, it, selection.json and sync-state.json go too.
function Save-SharedState([string[]]$RemovedSetups, [bool]$AnySetupLeft, [bool]$RemoveBackups) {
    Write-Output '--- this PC'
    if (-not $AnySetupLeft) {
        Move-PathToBin @($ClientsFilePath, $SelectionPath, (Get-SyncStatePath)) $SharedFolder 'shared'
    }
    elseif ($RemovedSetups.Count -gt 0 -and (Test-Path -LiteralPath $ClientsFilePath)) {
        $document = Read-JsonFile $ClientsFilePath
        if ($document -is [System.Collections.IDictionary] -and $document['clients'] -is [System.Collections.IDictionary]) {
            foreach ($client in $RemovedSetups) { $document['clients'].Remove($client) }
            Save-RewrittenFile $ClientsFilePath (($document | ConvertTo-Json -Depth 5) + "`n")
        }
    }
    if ($RemoveBackups) { Move-PathToBin @(Find-BackupFile $SharedFolder) $SharedFolder 'backups' }
    if (-not $DryRun -and (Test-Path -LiteralPath $SharedFolder) -and @(Get-ChildItem -LiteralPath $SharedFolder -Force).Count -eq 0) { Remove-Item -LiteralPath $SharedFolder -Force }
}

# Every client after the run: its config reads and names no removed file; with its set-up left, Node (and for Claude
# Code Git Bash) is there; each of its programs that stays still starts.
function Test-PcHealth($Plans) {
    Write-Output '--- check'
    # a dry run rewrote no config, so the configs still name the files it only listed
    if ($DryRun) { Write-Output 'skipped in a dry run: nothing changed'; return }
    $before = $Issues.Count
    $removedIndex = Get-RemovedPathIndex
    foreach ($plan in $Plans) {
        Select-Client $plan.client
        $configFiles = @(Invoke-ClientStep $plan.client 'Get-ClientConfigFile')
        Test-ClientConfigHealth $plan.client $ClientManifest $configFiles $removedIndex
        if (Test-ClientSetup $ClientManifest) {
            if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $Issues.Add("$($plan.client)`: its set-up stays but node is not on PATH, so its guard hooks cannot run") }
            if ($plan.client -eq 'claude' -and -not (Get-GitBashPath)) { $Issues.Add('claude: its set-up stays but Git Bash was not found') }
        }
        foreach ($app in $plan.apps) {
            if ($app['kind'] -ne 'cli' -or -not $app['command'] -or $app['kind'] -in $plan.chosen) { continue }
            $started = Test-CommandStart $app['command']
            if ($started -eq $false) { $Issues.Add("$($plan.client)`: ``$($app['command']) --version`` failed after the uninstall") }
        }
    }
    if ($Issues.Count -eq $before) { Write-Output "ok: every client's config reads and names no removed file, and the programs that stay start" }
}

# --- run

$requestedClients = @(Get-RequestedClient $Clients)
$requestedParts = Resolve-PartName $Parts
$AllPartsAsked = 'all' -in @($Parts | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLowerInvariant() })
if ($null -eq $requestedParts -and -not (Test-InteractiveConsole)) { throw "-Parts is required in a non-interactive run: $($AllParts -join ', '), app or all" }
$keepAll = [bool]$KeepApps
$keepNames = @($Keep | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($keepAll -and ($Tools -or $keepNames.Count -gt 0)) { throw '-KeepApps keeps every client program and toolkit item: leave out -Tools and -Keep' }
if ($keepAll -and $null -ne $requestedParts) { $requestedParts = @($requestedParts | Where-Object { $_ -in $SetupParts }) }
$writeRoots = @($SelectionPath, $ClientsFilePath, $BackupRoot)
$tempDirs = @()
foreach ($client in $KnownClients) {
    if (-not (Read-ClientManifest $client)) { continue }
    Select-Client $client
    $writeRoots += @(Get-ClientRoot $ClientManifest $ConfigDir | ForEach-Object { $_.dir })
    $tempDirs += Get-ClientTempDir $ClientManifest
}
Assert-ScratchHome -WriteRoots $writeRoots -TempDirs $tempDirs
Write-Output "uninstall $($requestedClients -join ', ')$(if ($DryRun) { ' (dry run)' })"
# The data folder of an install from before the rename moves to the current name first (a dry run reads it there).
Move-FormerSelectionFolder -DryRun:$DryRun
$SelectionPath = Join-Path $env:LOCALAPPDATA "$SelectionFolderName\selection.json"
$ClientsFilePath = Get-ClientsFilePath
$SharedFolder = Split-Path -Parent $ClientsFilePath

try {
    # Every client is looked at: what stays decides which tools must stay, and the check covers them all.
    $plans = @(foreach ($client in @(Get-AvailableClient)) { Get-ClientInventory $client -WithBackups:($client -in $requestedClients) })
    $chosenPlans = @($plans | Where-Object { $_.client -in $requestedClients })
    # a console run without -Parts first offers to keep every program and tool
    if ($null -eq $requestedParts -and -not $keepAll) { $keepAll = Read-YesNo 'Keep every client program, toolkit tool and Claude Code plugin (remove only set-up, backups or temp folders)?' }
    Select-ClientPart $chosenPlans $requestedParts
    $appItems = @(Get-AppPickItem $chosenPlans)
    # the programs -Keep names stay out of the chosen parts
    foreach ($item in @($appItems | Where-Object { $_.name -in $keepNames })) {
        [void]@($chosenPlans | Where-Object { $_.client -eq $item.client })[0].chosen.Remove($item.kind)
    }

    $toolkitWanted = if ($keepAll) { $false } elseif ($null -ne $requestedParts) { 'toolkit' -in $requestedParts } else { $true }
    $toolPlan = [ordered]@{ going = @(); refused = [ordered]@{} }
    $candidates = @()
    if ($toolkitWanted) {
        $toolkitDirs = @(foreach ($client in @(Get-AvailableClient)) { Expand-ToolkitTree $client (Join-Path $StagingDir "toolkit-$client") (Get-ConfigDirOverride (Read-ClientManifest $client)) })
        . (Join-Path $toolkitDirs[0] 'scripts\inventory.ps1')
        $Inventory = Merge-Inventory @($toolkitDirs | ForEach-Object { Read-JsonFile (Join-Path $_ 'inventory.json') })
        foreach ($client in @(Get-AvailableClient)) { Select-Client $client; Invoke-ClientStep $client 'Add-ClientInventoryItem' }
        $candidates = Get-ToolkitCandidate
    }
    if ($keepNames.Count -gt 0) { Assert-KeepName $keepNames $appItems $candidates }
    if ($toolkitWanted) {
        $picked = @()
        if ($null -eq $requestedParts) { $picked = @(Add-PickedApp $chosenPlans @(Read-ItemPick $appItems $candidates)) }
        elseif ($Tools) { $picked = @(Resolve-ToolName $candidates $Tools | Where-Object { $_ -notin $keepNames }) }
        elseif ($keepNames.Count -gt 0) { $picked = @($candidates | ForEach-Object { $_['name'] } | Where-Object { $_ -notin $keepNames }) }
        elseif ($AllPartsAsked) { Write-Output 'toolkit: left out (-Parts all without -Tools in a run that is not interactive: name the tools with -Tools, or the ones to keep with -Keep)' }
        else { throw '-Parts toolkit needs -Tools <names>, -Tools all or -Keep <names> in a non-interactive run' }
        $toolPlan = Split-PickedTool $candidates $picked (Get-RemainingClient $plans)
    }

    Write-Output '--- plan'
    foreach ($plan in $chosenPlans) {
        foreach ($part in $plan.chosen) { Write-Output "$($plan.client): $($plan.present[$part])" }
    }
    foreach ($tool in $toolPlan.going) { Write-Output "toolkit: $($tool['name']) ($($tool['kind']))" }
    if ($keepAll) { Write-Output 'keeps: every client program, toolkit tool and Claude Code plugin (-KeepApps)' }
    if ($KeepMcpServers) { Write-Output "keeps: the repo's MCP servers in the client configs (-KeepMcpServers)" }
    if ($keepAll -or $keepNames.Count -gt 0 -or $null -eq $requestedParts) {
        foreach ($item in $appItems) {
            if ($item.kind -notin @($chosenPlans | Where-Object { $_.client -eq $item.client })[0].chosen) { Write-Output "keeps: $($item.name) ($($item.label))" }
        }
        $goingNames = @($toolPlan.going | ForEach-Object { $_['name'] })
        foreach ($candidate in $candidates) {
            if ($candidate['name'] -notin $goingNames -and -not $toolPlan.refused.Contains($candidate['name'])) { Write-Output "keeps: $($candidate['name'])" }
        }
    }
    foreach ($name in @($toolPlan.refused.Keys)) {
        $needText = $toolPlan.refused[$name]
        # a tool a set-up needs goes after that set-up does
        $removeFirst = if ($needText -match '^the set-up of ([a-z, ]+) \(') { "; remove that set-up first: uninstall.ps1 -Clients $($Matches[1] -replace ', ', ',') -Parts setup" } else { '' }
        Write-Output "stays: $name, needed by $needText$removeFirst"
    }
    $anything = @($chosenPlans | Where-Object { $_.chosen.Count -gt 0 }).Count -gt 0 -or $toolPlan.going.Count -gt 0
    if (-not $anything) { Write-Output 'nothing to remove' }
    elseif (-not $DryRun -and $null -eq $requestedParts -and -not (Read-YesNo 'Go ahead (everything removed goes to the Recycle Bin)?')) { Write-Output 'stopped: nothing was removed'; $anything = $false }

    if ($anything) {
        if (@($chosenPlans | Where-Object { 'setup' -in $_.chosen }).Count -gt 0) { $script:PcProfile = Get-PcProfile }
        $removedSetups = [System.Collections.Generic.List[string]]::new()
        foreach ($plan in $chosenPlans) {
            if ($plan.chosen.Count -eq 0) { continue }
            Select-Client $plan.client
            Write-Output "=== $($plan.client)$(if ($DryRun) { ' (dry run)' })"
            $running = @(Get-RunningApp $plan.apps)
            if ($running.Count -gt 0) {
                $Issues.Add("$($plan.client)`: it is running ($($running -join ', ')), so nothing of it was removed: close every window and terminal of it, then run uninstall.ps1 again")
                $plan.chosen.Clear()
                Write-NewIssue
                continue
            }
            try {
                if ('setup' -in $plan.chosen) {
                    Uninstall-ClientSetup $plan.client $removedSetups
                    if ($plan.client -notin $removedSetups) { [void]$plan.chosen.Remove('setup') }
                }
                if ('backups' -in $plan.chosen) {
                    Write-Output '--- backups'
                    foreach ($root in (Get-ClientRoot $ClientManifest $ConfigDir)) {
                        $backupFiles = @(Find-BackupFile $root.dir)
                        Save-BackupCopy $backupFiles $root.dir (Join-Path $plan.client $root.prefix)
                        Move-PathToBin @($backupFiles | Where-Object { -not $BackupFailures.Contains($_) }) $root.dir 'backups'
                    }
                }
                if ('temp' -in $plan.chosen) {
                    Write-Output '--- temp folder'
                    Move-PathToBin @(Get-ClientTempDir $ClientManifest) $env:TEMP 'temp folder'
                }
            }
            catch { $Issues.Add("$($plan.client)`: uninstall stopped: $($_.Exception.Message)") }
            Write-NewIssue
        }
        # Plugins go while claude is still there; tools after the programs that may need them.
        $removedTools = [System.Collections.Generic.List[string]]::new()
        $plugins = @($toolPlan.going | Where-Object { $_['kind'] -eq 'plugin' })
        if ($plugins.Count -gt 0 -and (Test-PluginRemovalAllowed $plans)) {
            foreach ($tool in $plugins) { Invoke-ToolkitRemoval $tool $removedTools }
        }
        foreach ($plan in $chosenPlans) {
            foreach ($app in @($plan.apps | Where-Object { $_['kind'] -in $plan.chosen })) {
                $running = @(Get-RunningApp @($app))
                if ($running.Count -gt 0) { $Issues.Add("$($app['name'])`: it started during the uninstall ($($running -join ', ')), so it stayed: close it, then run uninstall.ps1 again"); continue }
                try { Uninstall-ClientApp $plan.client $app } catch { $Issues.Add("$($app['name'])`: uninstall stopped: $($_.Exception.Message)") }
            }
        }
        $remainingTools = @($toolPlan.going | Where-Object { $_['kind'] -ne 'plugin' })
        if ($remainingTools.Count -gt 0 -and -not $DryRun) {
            # what really stays now (a running client, a failed uninstall) decides again which tools may go
            $script:InstalledPackageCache = $null
            $actual = @(foreach ($client in @(Get-AvailableClient)) { Get-ClientInventory $client })
            $recheck = Split-PickedTool (Get-ToolkitCandidate) @($remainingTools | ForEach-Object { $_['name'] }) (Get-RemainingClient $actual)
            foreach ($name in @($recheck.refused.Keys)) { $Issues.Add("toolkit: $name stayed, needed by $($recheck.refused[$name])") }
            $remainingTools = @($recheck.going)
        }
        # dependents first: mise tools, modules and release zips, then winget packages (mise itself among them)
        $orderedTools = @($remainingTools | Where-Object { $_['kind'] -eq 'mise' }) + @($remainingTools | Where-Object { $_['kind'] -eq 'psmodule' }) + @($remainingTools | Where-Object { $_['kind'] -eq 'release-zip' }) + @($remainingTools | Where-Object { $_['kind'] -eq 'winget' })
        foreach ($tool in $orderedTools) { Invoke-ToolkitRemoval $tool $removedTools }
        Write-NewIssue
        $anySetupLeft = @($plans | Where-Object { $_.present.Contains('setup') -and $_.client -notin $removedSetups }).Count -gt 0
        $backupsChosen = @($chosenPlans | Where-Object { 'backups' -in $_.chosen }).Count -gt 0
        if ($removedSetups.Count -gt 0 -or $backupsChosen) { Save-SharedState @($removedSetups) $anySetupLeft $backupsChosen }
        if ($anySetupLeft -and $removedTools.Count -gt 0) { Save-SelectionWithout @($removedTools) }
        Test-PcHealth $plans
    }
}
finally {
    if (Test-Path -LiteralPath $StagingDir) { Remove-Item -LiteralPath $StagingDir -Recurse -Force -ErrorAction SilentlyContinue }
    $stagingParent = Split-Path -Parent $StagingDir
    if ((Test-Path -LiteralPath $stagingParent) -and -not (Get-ChildItem -LiteralPath $stagingParent -Force)) { Remove-Item -LiteralPath $stagingParent -Force -ErrorAction SilentlyContinue }
    [Console]::OutputEncoding = $PreviousOutputEncoding
}

Write-NewIssue
if ($script:BackedUpCount -gt 0) {
    Write-Output "$(if ($DryRun) { 'would back up' } else { 'backed up' }) $($script:BackedUpCount) file(s) before the uninstall changed or removed them, to: $BackupRoot"
}
Write-Output '--- steps only you can do'
# a step a second config pass added again is printed once
foreach ($step in @($ManualSteps | Select-Object -Unique)) { Write-Output "- $step" }
Write-Output '- restart each client whose set-up or tools changed, so it loads what is left; anything removed is in the Recycle Bin'
if ($Issues.Count -gt 0) { exit 1 }

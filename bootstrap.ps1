#Requires -Version 7.3
<#
.SYNOPSIS
Applies this repo's opencode/ folder to a PC: toolkit, OpenCode CLI, config tree, opencode.json merge.
.DESCRIPTION
Safe to re-run: identical files are skipped, a file that would change is backed up next to itself as
<file>.bak-<timestamp> first, files that exist only on the PC are never deleted, and secrets are never written.
A file an earlier run installed that the repo has since removed is moved to such a backup, unless it changed here
(repo-files.json in the config dir records what was installed).
Reads this PC's hardware and writes the limits that depend on it (rules/machine.md, pc-profile.json).
Installs the essentials from skills/fresh-pc-setup/inventory.json plus the optional groups or items chosen with
-Set/-Optional, or in a menu when run in an interactive console; without either, a non-interactive run reuses this
PC's last choice, else installs the essentials only. A chosen group or tool brings the runtime it needs.
Installs the OpenCode CLI with npm (opencode-ai, pinned to a 1.x release: this repo's config uses the 1.x schema).
The model and provider are per PC: -Model and -AgentModel write them, otherwise set them in opencode.json yourself.
Steps that need a person (sign-ins, antivirus exclusions, restarts) are printed at the end.
.EXAMPLE
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
.EXAMPLE
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\bootstrap.ps1 -Set Pick -Optional python,hyperfine,unity -Model anthropic/claude-sonnet-5-5 -AgentModel searcher=anthropic/claude-haiku-4-5,reviewer=anthropic/claude-opus-5-5
#>
[CmdletBinding()]
param(
    [string]$ConfigDir = (& { if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'opencode' } else { Join-Path $HOME '.config\opencode' } }),
    [string]$RepoDir = $PSScriptRoot,
    [ValidateSet('All', 'Essentials', 'Pick')]
    [string]$Set,
    [string[]]$Optional,
    [string]$Model,
    [string[]]$AgentModel,
    [string]$OpenCodeVersion = '1.19.5',
    [switch]$SkipToolkit,
    [switch]$SkipCli,
    [switch]$DryRun
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
# Repo files that are merged or left out when the tree is copied (top level only).
$MetaFiles = @('opencode.json', 'opencode.meta.json')
$ModelPattern = '^[^/\s]+/\S+$'
# Load limits derived from this PC: one CPU-heavy job per 3 hardware threads (6 threads -> 2) and a free-RAM floor of
# one eighth of the RAM (32 GB -> 4 GB), never below 2 GB.
$ThreadsPerHeavySlot = 3
$RamPerFreeRamFloor = 8
$MinimumFreeRamFloorGb = 2
$AntivirusStateEnabled = 1
$DefenderName = 'Windows Defender'
$UnknownValue = 'unknown'
# The parameters under the names the functions below use.
$RequestedModel = $Model
# -AgentModel searcher=provider/model,reviewer=provider/model (pwsh -File passes "a,b" as one string)
$RequestedAgentModel = [ordered]@{}
foreach ($pair in @($AgentModel | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
    $name, $value = $pair -split '=', 2
    $RequestedAgentModel[$name.Trim()] = "$value".Trim()
}
$CliVersion = $OpenCodeVersion

$ConfigDir =[IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$Source = Join-Path $RepoDir 'opencode'
$InventoryPath = Join-Path $Source 'skills\fresh-pc-setup\inventory.json'
. (Join-Path $Source 'skills\fresh-pc-setup\scripts\inventory.ps1')
. (Join-Path $Source 'skills\fresh-pc-setup\scripts\shared.ps1')
$PcProfilePath = Join-Path $ConfigDir 'pc-profile.json'
$MachineRulePath = Join-Path $ConfigDir 'rules\machine.md'
$ManifestPath = Join-Path $ConfigDir 'repo-files.json'
$Timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Counts = [ordered]@{ created = 0; replaced = 0; unchanged = 0 }
$Issues = [System.Collections.Generic.List[string]]::new()
$ManualSteps = [System.Collections.Generic.List[string]]::new()

function Write-Utf8LfFile([string]$Path, [string]$Text) {
    New-Item -ItemType Directory -Force (Split-Path -Parent $Path) | Out-Null
    [IO.File]::WriteAllText($Path, ($Text -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
}

function Test-SameByte([string]$PathA, [string]$PathB) {
    if (-not (Test-Path -LiteralPath $PathA) -or -not (Test-Path -LiteralPath $PathB)) { return $false }
    return (Get-FileHash -LiteralPath $PathA -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $PathB -Algorithm SHA256).Hash
}

function Backup-File([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if (-not $DryRun) { Copy-Item -LiteralPath $Path -Destination "$Path.bak-$Timestamp" -Force }
}

function Read-JsonFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json -AsHashtable -Depth 20
}

function Test-InteractiveConsole {
    if ([Console]::IsInputRedirected) { return $false }
    return -not ([Environment]::GetCommandLineArgs() | Where-Object { $_ -match '^-noni' })
}

# Numbers pick menu entries; any other word is a group or item name, checked against the inventory.
function Read-OptionalPick($Inventory, $MenuEntries) {
    $lines = for ($index = 0; $index -lt $MenuEntries.Count; $index++) {
        '{0,3}. {1}: {2}' -f ($index + 1), $MenuEntries[$index]['name'], $MenuEntries[$index]['text']
    }
    $prompt = "Optional groups:`n$($lines -join "`n")`nNumbers or group/tool names, comma-separated (empty = none)"
    for (;;) {
        $answer = (Read-Host -Prompt $prompt).Trim()
        if ($answer -eq '') { return @() }
        $tokens = @($answer -split '[,\s]+' | Where-Object { $_ })
        $outOfRange = @($tokens | Where-Object { $_ -match '^\d+$' -and ([int]$_ -lt 1 -or [int]$_ -gt $MenuEntries.Count) })
        if ($outOfRange.Count -gt 0) {
            $prompt = "Numbers go from 1 to $($MenuEntries.Count); numbers or group/tool names, comma-separated (empty = none)"
            continue
        }
        $names = @($tokens | ForEach-Object { if ($_ -match '^\d+$') { $MenuEntries[[int]$_ - 1]['name'] } else { $_ } })
        try {
            Resolve-InventoryName -Inventory $Inventory -Names $names | Out-Null
            return @($names | Select-Object -Unique)
        }
        catch {
            $prompt = "$($_.Exception.Message)`nNumbers or group/tool names, comma-separated (empty = none)"
        }
    }
}

function Read-SetChoice($Inventory, $MenuEntries) {
    $allNames = @(Get-AllOptionalName $Inventory)
    $installableCount = @(Get-InventoryItem $Inventory | Where-Object { $_['tier'] -eq 'optional' -and (Test-InstallableItem $_) }).Count
    $prompt = "Install 1 = everything ($installableCount optional items, many GB; Docker Desktop, PostgreSQL, MySQL and others ask for admin), " +
    '2 = essentials only, 3 = essentials + groups you pick [2]'
    for (;;) {
        switch ((Read-Host -Prompt $prompt).Trim()) {
            '1' { return $allNames }
            { $_ -in @('', '2') } { return @() }
            '3' { return @(Read-OptionalPick $Inventory $MenuEntries) }
        }
        $prompt = 'Answer 1, 2 or 3'
    }
}

# Everything optional, named as the menu names it: every group, then the items without a group.
function Get-AllOptionalName($Inventory) {
    $entries = Get-MenuEntry $Inventory
    return @($entries | ForEach-Object { $_['name'] })
}

# Names chosen: -Optional, else -Set, else the menu (interactive), else this PC's last choice, else none.
function Resolve-Selection($Inventory, $MenuEntries, $PreviousProfile, [string]$SetChoice, [string[]]$OptionalChoice) {
    if ($OptionalChoice) {
        if ($SetChoice -and $SetChoice -ne 'Pick') { throw "-Optional goes with -Set Pick or alone, not with -Set $SetChoice" }
        # pwsh -File passes "a,b" as one string
        $requested = @($OptionalChoice | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        Resolve-InventoryName -Inventory $Inventory -Names $requested | Out-Null
        return @($requested | Select-Object -Unique)
    }
    if ($SetChoice -eq 'All') { return @(Get-AllOptionalName $Inventory) }
    if ($SetChoice -eq 'Essentials') { return @() }
    $interactive = Test-InteractiveConsole
    if ($SetChoice -eq 'Pick') {
        if (-not $interactive) { throw '-Set Pick needs -Optional <groups or names> or an interactive console' }
        return @(Read-OptionalPick $Inventory $MenuEntries)
    }
    if ($interactive) { return @(Read-SetChoice $Inventory $MenuEntries) }
    if ($PreviousProfile -and $PreviousProfile.Contains('selection')) {
        # Names dropped from the inventory since the choice was recorded are ignored.
        $knownNames = @(Get-InventoryItem $Inventory | ForEach-Object { $_['id'] }) + @($Inventory['groups'] | ForEach-Object { $_['id'] })
        $previous = $PreviousProfile['selection']
        # Older profiles kept only the expanded item names.
        $previousNames = if ($previous.Contains('chosen')) { $previous['chosen'] } else { $previous['optional'] }
        return @($previousNames | Where-Object { $_ -in $knownNames })
    }
    return @()
}

function Invoke-Probe([string]$Name, [scriptblock]$Probe, $Fallback) {
    try { return & $Probe }
    catch {
        Write-Warning "probe: $Name $UnknownValue ($($_.Exception.Message))"
        return $Fallback
    }
}

function Get-DriveKind($Disk) {
    if ("$($Disk.MediaType)" -eq 'HDD') { return 'HDD (slow)' }
    if ("$($Disk.BusType)" -eq 'NVMe') { return 'NVMe SSD' }
    if ("$($Disk.MediaType)" -eq 'SSD') { return "$($Disk.BusType) SSD" }
    return "$($Disk.BusType) drive"
}

function Get-DriveSummary {
    $entries = foreach ($disk in @(Get-PhysicalDisk)) {
        $kind = Get-DriveKind $disk
        foreach ($partition in @(Get-Partition -DiskNumber $disk.DeviceId -ErrorAction SilentlyContinue | Where-Object DriveLetter)) {
            "$($partition.DriveLetter): $kind"
        }
    }
    return (@($entries) | Sort-Object) -join ', '
}

# Security Center productState: bits 12-15 equal to 1 mean the product is on. A third-party product wins over Defender.
function Get-AntivirusName {
    $products = @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct)
    $enabled = @($products | Where-Object { (($_.productState -shr 12) -band 0xF) -eq $AntivirusStateEnabled } | ForEach-Object { $_.displayName })
    $thirdParty = @($enabled | Where-Object { $_ -ne $DefenderName })
    if ($thirdParty.Count -gt 0) { return $thirdParty -join ', ' }
    if ($enabled.Count -gt 0) { return $enabled -join ', ' }
    return 'none detected'
}

# git.exe sits in <Git>\cmd, <Git>\bin or <Git>\mingw64\bin; bash.exe in <Git>\bin.
function Get-GitBashPath {
    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git) { return $null }
    $folder = Split-Path -Parent $git.Source
    for ($level = 0; $level -lt 3; $level++) {
        $folder = Split-Path -Parent $folder
        $candidate = Join-Path $folder 'bin\bash.exe'
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    return $null
}

function Get-PcProfile {
    $processors = @(Invoke-Probe -Name 'cpu' -Probe { @(Get-CimInstance Win32_Processor) } -Fallback @())
    $threads = if ($processors.Count -gt 0) { [int]($processors | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum } else { [Environment]::ProcessorCount }
    $cores = if ($processors.Count -gt 0) { [int]($processors | Measure-Object -Property NumberOfCores -Sum).Sum } else { $threads }
    $ramGb = Invoke-Probe -Name 'ram' -Probe { [int][Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB) } -Fallback 0
    $heavySlots = [int][Math]::Max(1, [Math]::Floor($threads / $ThreadsPerHeavySlot))
    return [ordered]@{
        os             = Invoke-Probe -Name 'os' -Probe { $os = Get-CimInstance Win32_OperatingSystem; "$($os.Caption) build $($os.BuildNumber)" } -Fallback $UnknownValue
        cpu            = if ($processors.Count -gt 0) { "$($processors[0].Name)".Trim() } else { $UnknownValue }
        cores          = $cores
        threads        = $threads
        ramGb          = $ramGb
        drives         = Invoke-Probe -Name 'drives' -Probe { Get-DriveSummary } -Fallback $UnknownValue
        homeDrive      = Split-Path -Qualifier $HOME
        pwsh           = $PSVersionTable.PSVersion.ToString()
        antivirus      = Invoke-Probe -Name 'antivirus' -Probe { Get-AntivirusName } -Fallback $UnknownValue
        gitBash        = Get-GitBashPath
        heavySlots     = $heavySlots
        freeRamFloorGb = [int][Math]::Max($MinimumFreeRamFloorGb, [Math]::Floor($ramGb / $RamPerFreeRamFloor))
    }
}

function Get-ListText([string[]]$Names) {
    if ($Names.Count -eq 0) { return 'none' }
    return $Names -join ', '
}

function Get-MachineRuleText($PcProfile) {
    $groupIds = @($inventory['groups'] | ForEach-Object { $_['id'] })
    $chosenGroups = @($ChosenNames | Where-Object { $_ -in $groupIds })
    $chosenItems = @($ChosenNames | Where-Object { $_ -notin $groupIds })
    $ramText = if ($PcProfile.ramGb -gt 0) { "$($PcProfile.ramGb) GB RAM" } else { "RAM $UnknownValue" }
    return @(
        '# This PC'
        ''
        'Generated by bootstrap.ps1 from this PC''s hardware; run it again after a hardware change instead of editing this file.'
        ''
        "- $($PcProfile.os), $($PcProfile.cpu) $($PcProfile.cores)C/$($PcProfile.threads)T, $ramText; drives: $($PcProfile.drives); home on $($PcProfile.homeDrive). pwsh $($PcProfile.pwsh) default."
        "- Heavy slots: $($PcProfile.heavySlots) (CPU-heavy jobs, and agents that build or test, at once PC-wide). Free-RAM floor: $($PcProfile.freeRamFloorGb) GB."
        "- Antivirus: $($PcProfile.antivirus)."
        "- Optional toolkit chosen here (skill fresh-pc-setup's inventory.json, with the runtimes they need): groups $(Get-ListText $chosenGroups); single items $(Get-ListText $chosenItems). Any other optional item is not installed: ask me before installing one."
        ''
    ) -join "`n"
}

# Writes a per-PC generated file (never synced back to the repo); unchanged text is left alone.
function Install-GeneratedFile([string]$Path, [string]$Text, [string]$Label) {
    # ConvertTo-Json writes CRLF on Windows; the file is stored with LF.
    $Text = $Text -replace "`r`n", "`n"
    if ((Test-Path -LiteralPath $Path) -and ((Get-Content -LiteralPath $Path -Raw) -eq $Text)) { $Counts.unchanged++; return }
    $state = if (Test-Path -LiteralPath $Path) { 'replaced' } else { 'created' }
    Backup-File $Path
    if (-not $DryRun) { Write-Utf8LfFile $Path $Text }
    $Counts[$state]++
    Write-Output "$state`: $Label"
}

function Install-PcFile {
    Write-Output '--- this PC'
    Write-Output "$($PcProfile.os) | $($PcProfile.cpu) $($PcProfile.cores)C/$($PcProfile.threads)T | $($PcProfile.ramGb) GB | $($PcProfile.drives) | antivirus $($PcProfile.antivirus) | heavy slots $($PcProfile.heavySlots), free-RAM floor $($PcProfile.freeRamFloorGb) GB"
    Install-GeneratedFile -Path $MachineRulePath -Text (Get-MachineRuleText $PcProfile) -Label 'rules/machine.md'
    $document = [ordered]@{}
    foreach ($key in @($PcProfile.Keys)) { $document[$key] = $PcProfile[$key] }
    # chosen = the names picked; optional = those names expanded to items and the runtimes they need.
    $document['selection'] = [ordered]@{ chosen = @($ChosenNames); optional = @($ChosenOptional) }
    Install-GeneratedFile -Path $PcProfilePath -Text (($document | ConvertTo-Json -Depth 10) + "`n") -Label 'pc-profile.json'
}

function Install-Toolkit {
    $setupScript = Join-Path $Source 'skills\fresh-pc-setup\scripts\setup.ps1'
    if (-not (Test-Path -LiteralPath $setupScript)) { $Issues.Add('toolkit: setup.ps1 not in the repo'); return }
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $setupScript, '-Only', ($SelectedToolIds -join ','))
    if ($DryRun) { $arguments += '-DryRun' }
    Write-Output '--- toolkit (setup.ps1)'
    $PSNativeCommandUseErrorActionPreference = $false
    & pwsh @arguments
    if ($LASTEXITCODE -ne 0) { $Issues.Add("toolkit: setup.ps1 exited with $LASTEXITCODE (see its output above)") }
    # New installs changed the registry PATH; this process keeps its old PATH unless refreshed (keeping its own entries).
    Add-RegistryPathToSession
}

# The OpenCode CLI, from npm: winget's Anomaly.OpenCode is a 2.x release, whose config schema rejects this repo's
# opencode.json. A present 1.x opencode is left alone (upgrades are the user's call).
function Install-OpenCodeCli {
    Write-Output '--- OpenCode CLI'
    $present = Get-Command opencode -ErrorAction SilentlyContinue
    if ($present) {
        $PSNativeCommandUseErrorActionPreference = $false
        $installedVersion = "$(& opencode --version 2>$null | Select-Object -First 1)".Trim()
        Write-Output "present: opencode $installedVersion ($($present.Source))"
        if ($installedVersion -and $installedVersion -notmatch '^1\.') {
            $ManualSteps.Add("opencode $installedVersion is not a 1.x release; this repo's config uses the 1.x schema (OpenCode 2 rejects it): npm install -g opencode-ai@$CliVersion")
        }
        return
    }
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add("install the OpenCode CLI once Node.js is on PATH (the toolkit installs it with mise): npm install -g opencode-ai@$CliVersion")
        return
    }
    if ($DryRun) { Write-Output "dry-run: npm install -g opencode-ai@$CliVersion"; return }
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & npm install -g "opencode-ai@$CliVersion" --no-fund --no-audit 2>&1
    if ($LASTEXITCODE -ne 0) {
        $text = ($output -join ' ')
        $Issues.Add("opencode-ai install failed: $($text.Substring(0, [Math]::Min(200, $text.Length)))")
        return
    }
    # mise keeps shims for npm's global programs; a new one needs a reshim to be found
    if (Get-Command mise -ErrorAction SilentlyContinue) { & mise reshim 2>&1 | Out-Null }
    Write-Output "done: npm install -g opencode-ai@$CliVersion"
}

function Install-ConfigFile {
    Write-Output '--- config files'
    $files = Get-ChildItem -LiteralPath $Source -Recurse -File | Where-Object { $_.Name -notin $MetaFiles -or $_.DirectoryName -ne $Source }
    foreach ($file in $files) {
        $relativePath = $file.FullName.Substring($Source.Length + 1)
        $targetPath = Join-Path $ConfigDir $relativePath
        if (Test-SameByte $file.FullName $targetPath) { $Counts.unchanged++; continue }
        $state = if (Test-Path -LiteralPath $targetPath) { 'replaced' } else { 'created' }
        Backup-File $targetPath
        if (-not $DryRun) {
            New-Item -ItemType Directory -Force (Split-Path -Parent $targetPath) | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $targetPath -Force
        }
        $Counts[$state]++
        Write-Output "$state`: $relativePath"
    }
    Move-RetiredRepoFile @($files | ForEach-Object { $_.FullName.Substring($Source.Length + 1) })
}

# The manifest records each repo file installed here with its hash. A file the repo has since removed goes too (as a
# backup copy), unless it was changed on this PC; files that never came from the repo are never touched.
function Move-RetiredRepoFile([string[]]$RepoPaths) {
    $previous = Read-JsonFile $ManifestPath
    $manifest = [ordered]@{}
    foreach ($relativePath in $RepoPaths) {
        $targetPath = Join-Path $ConfigDir $relativePath
        $manifest[$relativePath] = if (Test-Path -LiteralPath $targetPath) { (Get-FileHash -LiteralPath $targetPath -Algorithm SHA256).Hash } else { '' }
    }
    if ($previous) {
        foreach ($relativePath in @($previous.Keys | Where-Object { $_ -notin $RepoPaths })) {
            $targetPath = Join-Path $ConfigDir $relativePath
            if (-not (Test-Path -LiteralPath $targetPath)) { continue }
            if ((Get-FileHash -LiteralPath $targetPath -Algorithm SHA256).Hash -ne $previous[$relativePath]) {
                $ManualSteps.Add("$relativePath was removed from the repo but changed on this PC, so it stayed; delete it if unneeded")
                continue
            }
            if (-not $DryRun) { Move-Item -LiteralPath $targetPath -Destination "$targetPath.bak-$Timestamp" -Force }
            Write-Output "removed (backed up): $relativePath"
        }
    }
    if (-not $DryRun) { Write-Utf8LfFile $ManifestPath (($manifest | ConvertTo-Json -Depth 5) + "`n") }
}

# Puts this PC's config-dir path back where sync.ps1 wrote tokens.
function ConvertFrom-PortableNode($Node) {
    if ($Node -is [string]) { return $Node.Replace($ForwardToken, $ConfigDir.Replace('\', '/')).Replace($BackslashToken, $ConfigDir.Replace('/', '\')) }
    if ($Node -is [System.Collections.IDictionary]) {
        $copy = [ordered]@{}
        foreach ($key in @($Node.Keys)) { $copy[(ConvertFrom-PortableNode $key)] = ConvertFrom-PortableNode $Node[$key] }
        return $copy
    }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { $list.Add((ConvertFrom-PortableNode $item)) }
        return , $list
    }
    return $Node
}

function Merge-Dictionary($Existing, $Incoming) {
    $merged = [ordered]@{}
    if ($Existing -is [System.Collections.IDictionary]) { foreach ($key in @($Existing.Keys)) { $merged[$key] = $Existing[$key] } }
    foreach ($key in @($Incoming.Keys)) { $merged[$key] = $Incoming[$key] }
    return $merged
}

function Merge-UniqueList($Existing, $Incoming) {
    $list = [System.Collections.Generic.List[object]]::new()
    foreach ($item in @($Existing) + @($Incoming)) { if ($null -ne $item -and -not $list.Contains($item)) { $list.Add($item) } }
    return , $list
}

# OpenCode evaluates a pattern rule top to bottom and the last match wins: the repo's patterns come first (its "*"
# default first of all), the PC's own patterns after them, so a rule of this PC's own still beats the repo's.
function Merge-PatternRule($Existing, $Incoming) {
    $merged = [ordered]@{}
    foreach ($pattern in @($Incoming.Keys)) { $merged[$pattern] = $Incoming[$pattern] }
    foreach ($pattern in @($Existing.Keys | Where-Object { -not $merged.Contains($_) })) { $merged[$pattern] = $Existing[$pattern] }
    return $merged
}

# Per tool: both sides pattern maps -> Merge-PatternRule; else the repo's value. Tools only the PC has stay.
function Merge-Permission($Existing, $Incoming) {
    $merged = [ordered]@{}
    foreach ($tool in @($Incoming.Keys)) {
        $existingRule = if ($Existing -is [System.Collections.IDictionary] -and $Existing.Contains($tool)) { $Existing[$tool] } else { $null }
        $bothMaps = $Incoming[$tool] -is [System.Collections.IDictionary] -and $existingRule -is [System.Collections.IDictionary]
        $merged[$tool] = if ($bothMaps) { Merge-PatternRule $existingRule $Incoming[$tool] } else { $Incoming[$tool] }
    }
    if ($Existing -is [System.Collections.IDictionary]) {
        foreach ($tool in @($Existing.Keys | Where-Object { -not $merged.Contains($_) })) { $merged[$tool] = $Existing[$tool] }
    }
    Clear-RetiredPermission $merged $Incoming
    return $merged
}

# Rules an earlier version of this repo wrote that it no longer defines. A top-level "edit": "allow" comes after the plan
# agent's own "edit deny" (the last match wins) and lets the plan agent edit; "*": "ask" in external_directory comes
# after OpenCode's own allow rules for its folders and turns them into dialogs. Only these exact values are removed.
function Clear-RetiredPermission($Merged, $Incoming) {
    if ($Merged.Contains('edit') -and "$($Merged['edit'])" -eq 'allow' -and -not $Incoming.Contains('edit')) { $Merged.Remove('edit') }
    $external = if ($Merged.Contains('external_directory')) { $Merged['external_directory'] } else { $null }
    $incomingExternal = if ($Incoming.Contains('external_directory')) { $Incoming['external_directory'] } else { $null }
    if ($external -is [System.Collections.IDictionary] -and $incomingExternal -is [System.Collections.IDictionary]) {
        if ($external.Contains('*') -and "$($external['*'])" -eq 'ask' -and -not $incomingExternal.Contains('*')) { $external.Remove('*') }
    }
}

# The repo's server definitions replace this PC's; its own servers stay, and so does its enabled/disabled choice for
# a server it already has. An inventory server left out of this PC's choice goes, even if an earlier run added it.
function Merge-McpServer($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($name in @($Incoming.Keys)) {
        $entry = Merge-Dictionary $Incoming[$name] ([ordered]@{})
        $existingEntry = if ($merged.Contains($name)) { $merged[$name] } else { $null }
        if ($existingEntry -is [System.Collections.IDictionary] -and $existingEntry.Contains('enabled')) { $entry['enabled'] = $existingEntry['enabled'] }
        $merged[$name] = $entry
    }
    $inventoryServerIds = @($inventory['mcp'] | ForEach-Object { $_['id'] })
    foreach ($name in @($merged.Keys)) {
        if ($name -in $inventoryServerIds -and $name -notin $SelectedMcpIds) { $merged.Remove($name) }
    }
    return $merged
}

# Existing keys stay; the repo wins per key it defines; permission, mcp and instructions merge as the functions say.
function Merge-OpenCodeConfig($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $existingValue = if ($merged.Contains($key)) { $merged[$key] } else { $null }
        switch ($key) {
            'permission' { $merged[$key] = Merge-Permission $existingValue $Incoming[$key] }
            'mcp' { $merged[$key] = Merge-McpServer $existingValue $Incoming[$key] }
            'instructions' { $merged[$key] = Merge-UniqueList $existingValue $Incoming[$key] }
            default { $merged[$key] = $Incoming[$key] }
        }
    }
    if (-not $Incoming.Contains('mcp') -and $merged.Contains('mcp')) { $merged['mcp'] = Merge-McpServer $merged['mcp'] ([ordered]@{}) }
    return $merged
}

# -Model and -AgentModel are explicit requests, so they replace what the PC has.
function Add-ModelSetting($Config) {
    if ($RequestedModel) { $Config['model'] = $RequestedModel }
    if ($RequestedAgentModel.Count -eq 0) { return }
    if (-not $Config.Contains('agent') -or $Config['agent'] -isnot [System.Collections.IDictionary]) { $Config['agent'] = [ordered]@{} }
    foreach ($agentName in @($RequestedAgentModel.Keys)) {
        $agent = if ($Config['agent'].Contains($agentName)) { Merge-Dictionary $Config['agent'][$agentName] ([ordered]@{}) } else { [ordered]@{} }
        $agent['model'] = $RequestedAgentModel[$agentName]
        $Config['agent'][$agentName] = $agent
    }
}

function Test-ModelSetting {
    $given = @(if ($RequestedModel) { $RequestedModel }) + @($RequestedAgentModel.Values)
    foreach ($value in $given) {
        if ("$value" -notmatch $ModelPattern) { throw "model '$value' must look like provider/model-id (for example anthropic/claude-sonnet-5-5)" }
    }
}

function Install-OpenCodeConfig {
    Write-Output '--- opencode.json'
    $incomingPath = Join-Path $Source 'opencode.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: opencode.json'; return }
    $incoming = ConvertFrom-PortableNode (Get-Content -LiteralPath $incomingPath -Raw | ConvertFrom-Json -AsHashtable -Depth 50)
    $targetPath = Join-Path $ConfigDir 'opencode.json'
    $existing = [ordered]@{}
    $existingText = ''
    if (Test-Path -LiteralPath $targetPath) {
        $existingText = Get-Content -LiteralPath $targetPath -Raw
        if ($existingText.Trim()) {
            # PowerShell 7 reads comments without complaint and would drop them on the rewrite: parse strictly first
            try { [System.Text.Json.JsonDocument]::Parse($existingText).Dispose() }
            catch {
                $Issues.Add('opencode.json on this PC is not plain JSON (comments or a trailing comma?), so it was left alone: merge the keys of the repo copy by hand')
                return
            }
            $existing = $existingText | ConvertFrom-Json -AsHashtable -Depth 50
        }
    }
    if (Test-Path -LiteralPath (Join-Path $ConfigDir 'opencode.jsonc')) {
        $ManualSteps.Add('opencode.jsonc exists next to opencode.json: OpenCode merges both files; check the two do not contradict each other')
    }
    $merged = Merge-OpenCodeConfig $existing $incoming
    Add-ModelSetting $merged
    if (-not $merged.Contains('model')) {
        $ManualSteps.Add('set the model in opencode.json ("model": "provider/model-id") or with /models in OpenCode; the repo leaves it to you because providers differ per PC; set agent.searcher.model, agent.implementer.model and agent.reviewer.model the same way (see README)')
    }
    $mergedText = ($merged | ConvertTo-Json -Depth 50) + "`n"
    $unchanged = $existingText.Trim() -and (($existing | ConvertTo-Json -Depth 50) -eq ($merged | ConvertTo-Json -Depth 50))
    if ($unchanged) { Write-Output 'unchanged: opencode.json'; return }
    Backup-File $targetPath
    if (-not $DryRun) { Write-Utf8LfFile $targetPath $mergedText }
    Write-Output "$(if ($existingText) { 'merged' } else { 'created' }): opencode.json"
}

function Test-EnvValueSet([string]$Name) {
    foreach ($scope in @('Process', 'User', 'Machine')) {
        if ([Environment]::GetEnvironmentVariable($Name, $scope)) { return $true }
    }
    return $false
}

# A step for each secret env value sync.ps1 left out of the repo (names in opencode.meta.json) that this PC has not set
# yet, as a user or machine environment variable. Only names are printed, never values.
function Add-MissingSecretStep {
    $metaPath = Join-Path $Source 'opencode.meta.json'
    if (-not (Test-Path -LiteralPath $metaPath)) { return }
    $meta = Get-Content -LiteralPath $metaPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
    foreach ($name in @($meta['secretEnvKeys'] | Where-Object { $_ })) {
        if (Test-EnvValueSet $name) { continue }
        $ManualSteps.Add("set the user environment variable `"$name`"; sync.ps1 keeps secret values out of the repo")
    }
    $configPath = Join-Path $ConfigDir 'opencode.json'
    $config = if (Test-Path -LiteralPath $configPath) { Read-JsonFile $configPath } else { $null }
    foreach ($dottedPath in @($meta['secretConfigKeys'] | Where-Object { $_ })) {
        if (Test-ConfigPathSet $config $dottedPath) { continue }
        $ManualSteps.Add("set `"$dottedPath`" in opencode.json (best as a {env:NAME} reference to a user environment variable); sync.ps1 keeps secret values out of the repo")
    }
}

# True when the dotted path (mcp.github.headers.Authorization) names a value in a parsed config.
function Test-ConfigPathSet($Config, [string]$DottedPath) {
    $node = $Config
    foreach ($part in $DottedPath -split '\.') {
        if ($node -isnot [System.Collections.IDictionary] -or -not $node.Contains($part)) { return $false }
        $node = $node[$part]
    }
    return $true
}

# The github MCP server reads its token from this variable; only a PC that chose that server needs it.
function Add-McpTokenStep {
    if ('github' -notin $SelectedMcpIds) { return }
    if (-not (Test-EnvValueSet 'GITHUB_MCP_TOKEN')) {
        $ManualSteps.Add('to use the github MCP server set the user environment variable GITHUB_MCP_TOKEN (a GitHub token of yours) and set "enabled": true for it in a project''s opencode.json; gh covers GitHub without it')
    }
}

if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw "No opencode/ folder in $RepoDir; run sync.ps1 on the source PC first" }
Test-ModelSetting
Write-Output "bootstrap $Source -> $ConfigDir$(if ($DryRun) { ' (dry run)' })"
$inventory = Read-JsonFile $InventoryPath
if (-not $inventory) { throw "No inventory at $InventoryPath" }
$menuEntries = Get-MenuEntry $inventory
$ChosenNames = @(Resolve-Selection -Inventory $inventory -MenuEntries $menuEntries -PreviousProfile (Read-JsonFile $PcProfilePath) -SetChoice $Set -OptionalChoice $Optional)
$ChosenOptional = @(Resolve-InventoryName -Inventory $inventory -Names $ChosenNames)
$SelectedToolIds = @($inventory['tools'] | Where-Object { $_['tier'] -eq 'essential' -or $_['id'] -in $ChosenOptional } | ForEach-Object { $_['id'] })
$SelectedMcpIds = @($inventory['mcp'] | Where-Object { $_['tier'] -eq 'essential' -or $_['id'] -in $ChosenOptional } | ForEach-Object { $_['id'] })
Write-Output "--- selection: essentials + $(@($inventory['tools'] | Where-Object { $_['tier'] -eq 'optional' -and $_['id'] -in $ChosenOptional -and (Test-InstallableItem $_) }).Count) optional tools; chosen: $(Get-ListText $ChosenNames)"
if (-not $SkipToolkit) { Install-Toolkit }
# After the toolkit, so a Git and a Node installed just now are found.
$PcProfile = Get-PcProfile
if (-not $SkipCli) { Install-OpenCodeCli }
Install-ConfigFile
Install-PcFile
Install-OpenCodeConfig
Add-MissingSecretStep
Add-McpTokenStep
$profilesDir = Join-Path $env:TEMP 'claude\browser-profiles'
if (-not $DryRun) { New-Item -ItemType Directory -Force $profilesDir | Out-Null }

Write-Output "--- summary: $($Counts.created) created, $($Counts.replaced) replaced (backed up as *.bak-$Timestamp), $($Counts.unchanged) unchanged"
foreach ($issue in $Issues) { Write-Output "issue: $issue" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $ManualSteps.Add('install Node.js (mise use -g node@lts): the guard plugin starts its scripts with node, and without it no guard runs')
}
$ManualSteps.Add('quit OpenCode completely (every terminal and the desktop app) and start it again, so the new config, plugin and skills load; OpenCode reads its config only at start')
$ManualSteps.Add('sign in to a model provider: `opencode auth login` (also `opencode providers login`), then choose the model with /models or in opencode.json; the sign-in is stored in OpenCode''s own data folder, never in this repo')
$ManualSteps.Add('`gh auth login` then `gh auth setup-git` (so git push uses that login)')
if (Test-Path -LiteralPath (Join-Path $HOME '.claude')) {
    $ManualSteps.Add('OpenCode also reads ~/.claude/CLAUDE.md and ~/.claude/skills, so rules and skills would load twice next to Claude Code''s: set the user environment variable OPENCODE_DISABLE_CLAUDE_CODE=1 to turn that off')
}
$ManualSteps.Add("optional antivirus exclusion for $env:TEMP\claude (holds browser-profiles) and the toolchain folders")
Write-Output '--- steps only you can do'
foreach ($step in $ManualSteps) { Write-Output "- $step" }
if ($Issues.Count -gt 0) { exit 1 }

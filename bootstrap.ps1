#Requires -Version 7
<#
.SYNOPSIS
Applies this repo's claude/ folder to a PC: toolkit, config tree, settings.json merge, plugins.
.DESCRIPTION
Safe to re-run: identical files are skipped, a file that would change is backed up next to itself as
<file>.bak-<timestamp> first, files that exist only on the PC are never deleted, and secrets are never written.
A file an earlier run installed that the repo has since removed is moved to such a backup, unless it changed here
(repo-files.json in the config dir records what was installed).
Reads this PC's hardware and writes the limits that depend on it (rules/machine.md, pc-profile.json, two env keys).
Installs the essentials from skills/fresh-pc-setup/inventory.json plus the optional groups or items chosen with
-Set/-Optional, or in a menu when run in an interactive console; without either, a non-interactive run reuses this
PC's last choice, else installs the essentials only. A chosen group or tool brings the runtime it needs.
Steps that need a person (sign-ins, antivirus exclusions, restarts) are printed at the end.
.EXAMPLE
pwsh -NoProfile -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
.EXAMPLE
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\bootstrap.ps1 -Set Pick -Optional python,hyperfine,unity
#>
[CmdletBinding()]
param(
    [string]$ConfigDir = (& { if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' } }),
    [string]$RepoDir = $PSScriptRoot,
    [ValidateSet('All', 'Essentials', 'Pick')]
    [string]$Set,
    [string[]]$Optional,
    [switch]$SkipToolkit,
    [switch]$SkipPlugins,
    [switch]$DryRun
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$OwnHookPattern = '/hooks/cc/'
$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
$PluginIdsNotPortable = '@synced$|@inline$|@skills-dir$'
$MetaFiles = @('settings.json', 'settings.meta.json', 'plugins.json')
# Former "ask" rules: Claude Code shows them as dialogs even in Bypass permissions mode, so hooks/cc/pre-bash.js
# asks for these commands instead, outside Bypass only. A PC that still has them gets them removed.
$RetiredAskCommands = @('gh pr merge *', 'git branch --delete *', 'git branch -D *', 'git branch -d *', 'git push *',
    'mise use *', 'npm ci *', 'npm install *', 'rm *', 'Remove-Item *')
$RetiredAskRules = foreach ($command in $RetiredAskCommands) { "Bash($command)"; "PowerShell($command)" }
# Former deny rules that also blocked the safe forms (unstaging, reset --soft/--mixed); hooks/cc/pre-bash.js now
# blocks only the forms that discard changes, and a narrower "git reset --hard*" deny rule stays as a backstop.
$RetiredDenyRules = @('Bash(git reset *)', 'Bash(git reset:*)', 'Bash(git restore *)', 'Bash(git restore:*)',
    'PowerShell(git reset *)', 'PowerShell(git restore *)')
# Former git stash deny rules: they also caught `git stash list` and `git stash show` in some forms; pre-bash.js now
# blocks every git stash except list and show.
$RetiredStashForms = @('git stash', 'git stash *', 'git stash -*', 'git stash:*', 'git stash apply *', 'git stash branch *',
    'git stash clear *', 'git stash drop *', 'git stash pop *', 'git stash push *', 'git stash save *')
$RetiredDenyRules += foreach ($form in $RetiredStashForms) { "Bash($form)"; "PowerShell($form)" }
# Former env values: a 10-minute default command timeout and 50,000 chars of command output per call cost time and
# context; Claude Code's defaults (2 minutes, 30,000 chars) apply instead. Removed only while they hold these values.
$RetiredEnvValues = @{ BASH_DEFAULT_TIMEOUT_MS = '600000'; BASH_MAX_OUTPUT_LENGTH = '50000' }
# Load limits derived from this PC: one CPU-heavy job per 3 hardware threads (6 threads -> 2), two subagents per
# heavy slot, and a free-RAM floor of one eighth of the RAM (32 GB -> 4 GB), never below 2 GB.
$ThreadsPerHeavySlot = 3
$SubagentsPerHeavySlot = 2
$RamPerFreeRamFloor = 8
$MinimumFreeRamFloorGb = 2
$AntivirusStateEnabled = 1
$DefenderName = 'Windows Defender'
$UnknownValue = 'unknown'

$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$Source = Join-Path $RepoDir 'claude'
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

# A plugin in plugins.json that the inventory lacks (sync can add one) is an optional item without a group.
function Add-UnlistedPlugin($Inventory, $PluginList) {
    $knownPluginIds = @($Inventory['plugins'] | ForEach-Object { $_['id'] })
    foreach ($plugin in @($PluginList | Where-Object { $_['id'] -notin $knownPluginIds })) {
        $Inventory['plugins'] += , [ordered]@{ id = $plugin['id']; tier = 'optional'; why = 'not in inventory.json yet' }
    }
}

function Get-GroupMember($Inventory, [string]$GroupId) {
    return @(Get-InventoryItem $Inventory | Where-Object {
            $_['tier'] -eq 'optional' -and $_.Contains('groups') -and $GroupId -in $_['groups'] -and (Test-InstallableItem $_)
        })
}

# Menu entries: groups with something to install, then optional items without a group.
function Get-MenuEntry($Inventory) {
    $entries = [System.Collections.Generic.List[object]]::new()
    foreach ($group in @($Inventory['groups'])) {
        $memberCount = @(Get-GroupMember $Inventory $group['id']).Count
        if ($memberCount -eq 0) { continue }
        $entries.Add([ordered]@{ name = $group['id']; text = "$($group['title']) ($memberCount to install)" })
    }
    $ungrouped = @(Get-InventoryItem $Inventory | Where-Object { $_['tier'] -eq 'optional' -and -not $_.Contains('groups') })
    foreach ($item in $ungrouped) {
        $entries.Add([ordered]@{ name = Get-PluginName $item['id']; text = $item['why'] })
    }
    return , $entries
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
        $knownNames = @(Get-InventoryItem $Inventory | ForEach-Object { Get-PluginName $_['id'] }) + @($Inventory['groups'] | ForEach-Object { $_['id'] })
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
        maxSubagents   = $heavySlots * $SubagentsPerHeavySlot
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
    Write-Output "$($PcProfile.os) | $($PcProfile.cpu) $($PcProfile.cores)C/$($PcProfile.threads)T | $($PcProfile.ramGb) GB | $($PcProfile.drives) | antivirus $($PcProfile.antivirus) | heavy slots $($PcProfile.heavySlots), subagents $($PcProfile.maxSubagents), free-RAM floor $($PcProfile.freeRamFloorGb) GB"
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
    # New installs changed the registry PATH; this process keeps its old PATH unless refreshed.
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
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
        foreach ($key in @($Node.Keys)) { $copy[$key] = ConvertFrom-PortableNode $Node[$key] }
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

function Test-OwnHookHandler($Handler) {
    return $Handler -is [System.Collections.IDictionary] -and $Handler.Contains('command') -and "$($Handler['command'])".Contains($OwnHookPattern)
}

function Test-OwnHookEntry($Entry) {
    if ($Entry -isnot [System.Collections.IDictionary] -or -not $Entry.Contains('hooks')) { return $false }
    return @(@($Entry['hooks']) | Where-Object { Test-OwnHookHandler $_ }).Count -gt 0
}

# The hook entries without the repo's own handlers: an entry that also holds the PC's own handlers keeps those, and
# an entry left with no handler goes.
function Select-ForeignHookEntry($Entries) {
    $kept = [System.Collections.Generic.List[object]]::new()
    foreach ($entry in @($Entries)) {
        if ($null -eq $entry) { continue }
        if (-not (Test-OwnHookEntry $entry)) { $kept.Add($entry); continue }
        $handlers = @(@($entry['hooks']) | Where-Object { -not (Test-OwnHookHandler $_) })
        if ($handlers.Count -eq 0) { continue }
        $copy = Merge-Dictionary $entry ([ordered]@{})
        $copy['hooks'] = $handlers
        $kept.Add($copy)
    }
    return , $kept
}

function Select-KeptAskRule($Rules) {
    $kept = [System.Collections.Generic.List[object]]::new()
    foreach ($rule in @($Rules)) { if ($rule -notin $RetiredAskRules) { $kept.Add($rule) } }
    foreach ($rule in $kept) { $ManualSteps.Add("settings.json permissions.ask still has `"$rule`" (not from this repo): ask rules show a dialog even in Bypass permissions mode; remove it if that is unwanted") }
    return , $kept
}

function Select-CurrentEnvValue($Environment) {
    foreach ($name in @($RetiredEnvValues.Keys)) {
        if ($Environment.Contains($name) -and "$($Environment[$name])" -eq $RetiredEnvValues[$name]) { $Environment.Remove($name) }
    }
    return $Environment
}

# The PC's own plugins stay; an inventory plugin left out of this PC's choice goes, even if an earlier run added it.
function Select-ChosenPlugin($EnabledPlugins) {
    $inventoryPluginIds = @($inventory['plugins'] | ForEach-Object { $_['id'] })
    foreach ($pluginId in @($EnabledPlugins.Keys)) {
        if ($pluginId -in $inventoryPluginIds -and $pluginId -notin $SelectedPluginIds) { $EnabledPlugins.Remove($pluginId) }
    }
    return $EnabledPlugins
}

# The repo's own hook handlers replace earlier copies of themselves, also in events the repo no longer defines (they
# would run a retired or moved hook file); every other handler stays, also one that shares an entry with a repo one.
function Merge-HookSetting($Existing, $Incoming) {
    $hooks = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($eventName in @($hooks.Keys | Where-Object { -not $Incoming.Contains($_) })) {
        $entries = @($hooks[$eventName])
        if (@($entries | Where-Object { Test-OwnHookEntry $_ }).Count -eq 0) { continue }
        $kept = Select-ForeignHookEntry $entries
        if ($kept.Count -eq 0) { $hooks.Remove($eventName) } else { $hooks[$eventName] = $kept }
    }
    foreach ($eventName in @($Incoming.Keys)) {
        $kept = Select-ForeignHookEntry $(if ($hooks.Contains($eventName)) { $hooks[$eventName] })
        $hooks[$eventName] = Merge-UniqueList $kept $Incoming[$eventName]
    }
    return $hooks
}

# Existing keys stay; the repo wins per key it defines; permission lists are unioned; hooks as Merge-HookSetting says.
function Merge-Setting($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $existingValue = if ($merged.Contains($key)) { $merged[$key] } else { $null }
        switch ($key) {
            'env' { $merged[$key] = Select-CurrentEnvValue (Merge-Dictionary $existingValue $Incoming[$key]) }
            'enabledPlugins' { $merged[$key] = Select-ChosenPlugin (Merge-Dictionary $existingValue $Incoming[$key]) }
            'permissions' {
                $permissions = Merge-Dictionary $existingValue $Incoming[$key]
                foreach ($listName in @('allow', 'ask', 'deny')) {
                    if ($Incoming[$key].Contains($listName)) { $permissions[$listName] = Merge-UniqueList $(if ($existingValue) { $existingValue[$listName] }) $Incoming[$key][$listName] }
                }
                if ($permissions.Contains('deny')) {
                    $permissions['deny'] = @(@($permissions['deny']) | Where-Object { $_ -notin $RetiredDenyRules })
                }
                if ($permissions.Contains('ask')) {
                    $keptAskRules = Select-KeptAskRule $permissions['ask']
                    if ($keptAskRules.Count -eq 0) { $permissions.Remove('ask') } else { $permissions['ask'] = $keptAskRules }
                }
                $merged[$key] = $permissions
            }
            'hooks' { $merged[$key] = Merge-HookSetting $existingValue $Incoming[$key] }
            default { $merged[$key] = $Incoming[$key] }
        }
    }
    return $merged
}

# This PC's values (sync.ps1 strips them again) and only the chosen plugins: an enabledPlugins entry for a plugin that
# is not installed makes Claude Code offer to install it.
function Add-PcSetting($Settings) {
    if (-not $Settings.Contains('env')) { $Settings['env'] = [ordered]@{} }
    $Settings['env']['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'] = "$($PcProfile.maxSubagents)"
    if ($PcProfile.gitBash) { $Settings['env']['CLAUDE_CODE_GIT_BASH_PATH'] = $PcProfile.gitBash }
    if (-not $Settings.Contains('enabledPlugins')) { return }
    foreach ($pluginId in @($Settings['enabledPlugins'].Keys)) {
        if ($pluginId -notin $SelectedPluginIds) { $Settings['enabledPlugins'].Remove($pluginId) }
    }
}

function Install-Setting {
    Write-Output '--- settings.json'
    $incomingPath = Join-Path $Source 'settings.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: settings.json'; return }
    $incoming = ConvertFrom-PortableNode (Get-Content -LiteralPath $incomingPath -Raw | ConvertFrom-Json -AsHashtable -Depth 50)
    Add-PcSetting $incoming
    $targetPath = Join-Path $ConfigDir 'settings.json'
    $existing = [ordered]@{}
    $existingText = ''
    if (Test-Path -LiteralPath $targetPath) {
        $existingText = Get-Content -LiteralPath $targetPath -Raw
        if ($existingText.Trim()) { $existing = $existingText | ConvertFrom-Json -AsHashtable -Depth 50 }
    }
    $merged = Merge-Setting $existing $incoming
    $mergedText = ($merged | ConvertTo-Json -Depth 50) + "`n"
    $unchanged = $existingText.Trim() -and (($existing | ConvertTo-Json -Depth 50) -eq ($merged | ConvertTo-Json -Depth 50))
    if ($unchanged) { Write-Output 'unchanged: settings.json'; return }
    Backup-File $targetPath
    if (-not $DryRun) { Write-Utf8LfFile $targetPath $mergedText }
    Write-Output "$(if ($existingText) { 'merged' } else { 'created' }): settings.json"
    $metaPath = Join-Path $Source 'settings.meta.json'
    if (Test-Path -LiteralPath $metaPath) {
        $meta = Get-Content -LiteralPath $metaPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
        foreach ($name in @($meta['secretEnvKeys'])) { $ManualSteps.Add("set the env value `"$name`" again (settings.json env, or a user environment variable); it was never exported") }
    }
}

function Install-Plugin {
    Write-Output '--- plugins'
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { $ManualSteps.Add('install Claude Code, sign in (`claude`, then `/login`), then run bootstrap.ps1 again for the plugins'); return }
    $wanted = if ($pluginsDocument) { $pluginsDocument } else { [ordered]@{ marketplaces = @(); plugins = @() } }
    $presentMarketplaces = @(@(Invoke-ClaudeJson @('plugin', 'marketplace', 'list', '--json')) | ForEach-Object { $_['name'] })
    foreach ($marketplace in @($wanted['marketplaces'])) {
        if ($marketplace['name'] -in $presentMarketplaces) { continue }
        $location = switch ($marketplace['source']) { 'github' { $marketplace['repo'] } 'git' { $marketplace['url'] } 'url' { $marketplace['url'] } default { $null } }
        if (-not $location) { $ManualSteps.Add("add marketplace $($marketplace['name']) by hand (source $($marketplace['source']) is not portable)"); continue }
        if ($marketplace.Contains('ref') -and $marketplace['ref']) { $location = "$location#$($marketplace['ref'])" }
        Invoke-PluginCommand @('plugin', 'marketplace', 'add', $location) "marketplace add $($marketplace['name'])"
    }
    $present = @{}
    foreach ($plugin in @(Invoke-ClaudeJson @('plugin', 'list', '--json'))) { if ($plugin['scope'] -eq 'user') { $present[$plugin['id']] = [bool]$plugin['enabled'] } }
    # plugins.json is what the source PC had installed; the inventory decides what is wanted and which stay disabled.
    $listed = @{}
    foreach ($plugin in @($wanted['plugins'])) { $listed[$plugin['id']] = $plugin }
    $inventoryPlugins = @{}
    foreach ($plugin in @($inventory['plugins'])) { $inventoryPlugins[$plugin['id']] = $plugin }
    foreach ($id in $SelectedPluginIds) {
        if ($id -match $PluginIdsNotPortable) { continue }
        if ($listed.ContainsKey($id) -and $listed[$id]['scope'] -ne 'user') { continue }
        $entry = if ($inventoryPlugins.ContainsKey($id)) { $inventoryPlugins[$id] } else { $listed[$id] }
        $keepEnabled = -not ($entry.Contains('enabled') -and -not $entry['enabled'])
        if (-not $present.ContainsKey($id)) { Invoke-PluginCommand @('plugin', 'install', $id, '--scope', 'user', '--json') "install $id"; $present[$id] = $true }
        if (-not $keepEnabled -and $present[$id]) { Invoke-PluginCommand @('plugin', 'disable', $id, '--scope', 'user', '--json') "disable $id at user scope" }
    }
}

function Invoke-PluginCommand([string[]]$Arguments, [string]$Label) {
    if ($DryRun) { Write-Output "dry-run: claude $($Arguments -join ' ')"; return }
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & claude @Arguments 2>&1
    if ($LASTEXITCODE -eq 0) { Write-Output "done: $Label"; return }
    $text = ($output -join ' ')
    if ($text -match 'already_in_goal_state|already installed|already enabled|already disabled') { Write-Output "done: $Label (already)"; return }
    $Issues.Add("$Label failed: $($text.Substring(0, [Math]::Min(200, $text.Length)))")
}

if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw "No claude/ folder in $RepoDir; run sync.ps1 on the source PC first" }
Write-Output "bootstrap $Source -> $ConfigDir$(if ($DryRun) { ' (dry run)' })"
$inventory = Read-JsonFile $InventoryPath
if (-not $inventory) { throw "No inventory at $InventoryPath" }
$pluginsDocument = Read-JsonFile (Join-Path $Source 'plugins.json')
$pluginList = if ($pluginsDocument) { @($pluginsDocument['plugins']) } else { @() }
Add-UnlistedPlugin $inventory $pluginList
$menuEntries = Get-MenuEntry $inventory
$ChosenNames = @(Resolve-Selection -Inventory $inventory -MenuEntries $menuEntries -PreviousProfile (Read-JsonFile $PcProfilePath) -SetChoice $Set -OptionalChoice $Optional)
$ChosenOptional = @(Resolve-InventoryName -Inventory $inventory -Names $ChosenNames)
$SelectedToolIds = @($inventory['tools'] | Where-Object { $_['tier'] -eq 'essential' -or $_['id'] -in $ChosenOptional } | ForEach-Object { $_['id'] })
$SelectedPluginIds = @($inventory['plugins'] | Where-Object { $_['tier'] -eq 'essential' -or (Get-PluginName $_['id']) -in $ChosenOptional } | ForEach-Object { $_['id'] })
Write-Output "--- selection: essentials + $(@($inventory['tools'] | Where-Object { $_['tier'] -eq 'optional' -and $_['id'] -in $ChosenOptional -and (Test-InstallableItem $_) }).Count) optional tools; chosen: $(Get-ListText $ChosenNames)"
if (-not $SkipToolkit) { Install-Toolkit }
# After the toolkit, so a Git installed just now is found.
$PcProfile = Get-PcProfile
Install-ConfigFile
Install-PcFile
Install-Setting
$profilesDir = Join-Path $env:TEMP 'claude\browser-profiles'
if (-not $DryRun) { New-Item -ItemType Directory -Force $profilesDir | Out-Null }
if (-not $SkipPlugins) { Install-Plugin }

Write-Output "--- summary: $($Counts.created) created, $($Counts.replaced) replaced (backed up as *.bak-$Timestamp), $($Counts.unchanged) unchanged"
foreach ($issue in $Issues) { Write-Output "issue: $issue" }
$ManualSteps.Add('quit Claude Desktop completely (tray icon -> Quit) and close every Claude Code terminal, then relaunch, so PATH, env and hooks reload')
$ManualSteps.Add('sign in: `claude` then `/login`; `gh auth login` then `gh auth setup-git` (so git push uses that login)')
$ManualSteps.Add("optional antivirus exclusion for $env:TEMP\claude (holds browser-profiles) and the toolchain folders")
Write-Output '--- steps only you can do'
foreach ($step in $ManualSteps) { Write-Output "- $step" }
if ($Issues.Count -gt 0) { exit 1 }

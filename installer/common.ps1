# Shared installer functions, dot-sourced by install.ps1 and sync.ps1 (the caller's strict mode and error preference
# apply). Functions read the caller's script-scope state: $RepoDir, $DryRun, $Timestamp, $Counts, $Issues,
# $ManualSteps, and per client $ClientId, $ConfigDir, $ClientTree, $ClientManifest.
#
# Client interface (how install.ps1 drives a client; Copilot and Codex plug in the same way):
# - clients/<client>/manifest.json "install" block:
#     configDir   { env, envChild?, default }: $env:<env> (joined with envChild) when set, else default (~ = $HOME)
#     tempName    the client's own folder under %TEMP% (browser-profiles is created there)
#     mergedFiles top-level files of the rendered tree that are merged or stay in the repo, never copied
#     machineRule installed path of the generated machine file ("" = the client writes it itself)
#     roots       optional [{ prefix, configDir }]: installed paths under prefix go into another folder, prefix
#                 removed, with that folder's own repo-files.json (Codex: skills/ -> ~/.agents/skills)
# - clients/<client>/install.ps1 is dot-sourced inside Invoke-ClientStep for each step and may define any of:
#     Test-ClientOption       check this client's parameters before anything is written (throw to stop)
#     Add-ClientInventoryItem  add client-only inventory items before the selection (Claude: plugins.json extras)
#     Install-ClientApp       install or check the client program, after the toolkit
#     Merge-ClientConfig      merge the native config (settings.json, opencode.json) after the tree is copied
#     Complete-ClientInstall  after the PC files: secrets and tokens still missing, manual steps
#   A step reads the script-scope state above plus $Inventory (this client's own; $MergedInventory is every chosen
#   client's), $Selection, $PcProfile and $ClientOptions.

$OwnManifestName = 'repo-files.json'
$RenderedMarkerName = '.rendered'
$ToolkitFolder = 'skills\fresh-pc-setup'
$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
# This PC's home dir (sync.ps1 writes them for clients that opt in, where the config holds paths under the home dir).
$HomeForwardToken = '<HOME>'
$HomeBackslashToken = '<HOMEW>'
$PhraseMarkerStart = '{{agents:'
$PhraseMarkerPattern = '\{\{agents:([a-z0-9]+(?:-[a-z0-9]+)*)\}\}'
# render.mjs allows the same nesting depth for slot values that hold markers of their own.
$MaximumPhraseNesting = 4
# Load limits derived from this PC: one CPU-heavy job per 3 hardware threads and at most one per 4 GB of RAM
# (6 threads, 32 GB -> 2), two subagents per heavy slot, and a free-RAM floor of one eighth of the RAM (32 GB -> 4 GB), never below 2 GB.
$ThreadsPerHeavySlot = 3
$RamPerHeavySlot = 4
$SubagentsPerHeavySlot = 2
$RamPerFreeRamFloor = 8
$MinimumFreeRamFloorGb = 2
$AntivirusStateEnabled = 1
$DefenderName = 'Windows Defender'
$UnknownValue = 'unknown'
# The real user config dirs: with AGENTS_INSTALL_TEST=1 no write may land in them.
$RealConfigDirNames = @('.claude', '.config\opencode', '.copilot', '.codex', '.agents')
$SelectionFolderName = 'TailorAgents'
# The data folder's name before the repo was renamed from OptimizeAgentsForPc (2026-12-20); Move-FormerSelectionFolder.
$FormerSelectionFolderName = 'OptimizeAgentsForPc'
# Next to selection.json: every installed client's folders, which the guards of the others read (core/hooks/cc/foreign.js).
$ClientsFileName = 'clients.json'
# Next to selection.json: the SHA-256 of each repo client file as this PC last installed or synced it (sync.ps1).
$SyncStateFileName = 'sync-state.json'

if (-not ('TailorAgents.NativeMethod' -as [type])) {
    Add-Type -Namespace TailorAgents -Name NativeMethod -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern uint GetLongPathNameW(string shortPath, System.Text.StringBuilder longPath, uint bufferLength);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
public static extern int GetCurrentPackageFullName(ref uint length, System.Text.StringBuilder name);
'@
}

# kernel32 answer of GetCurrentPackageFullName for a process that has no package identity.
$AppModelErrorNoPackage = 15700
# Tests: with AGENTS_INSTALL_TEST=1 this variable set to 1 makes Test-PackagedProcess answer $true.
$PackagedTestVariable = 'AGENTS_INSTALL_TEST_PACKAGED'

# kernel32 answer when the name buffer is too small; the length then holds the size needed.
$AppModelErrorInsufficientBuffer = 122
# The Microsoft Store PowerShell (and its preview) has package identity, but its manifest turns off file system and
# registry write virtualization (desktop6:FileSystemWriteVirtualization disabled), so its writes reach the real folders.
$UnvirtualizedPackagePattern = '^Microsoft\.PowerShell(Preview)?_[^_]+_[^_]+_[^_]*_8wekyb3d8bbwe$'

# This process's package full name; empty without package identity, '<error N>' when Windows gives no name.
function Get-CurrentPackageName {
    $length = [uint32]0
    $result = [TailorAgents.NativeMethod]::GetCurrentPackageFullName([ref]$length, $null)
    if ($result -eq $AppModelErrorNoPackage) { return '' }
    if ($result -ne $AppModelErrorInsufficientBuffer) { return "<error $result>" }
    $name = [Text.StringBuilder]::new([int]$length)
    $result = [TailorAgents.NativeMethod]::GetCurrentPackageFullName([ref]$length, $name)
    if ($result -ne 0) { return "<error $result>" }
    return $name.ToString()
}

# True for a package whose writes Windows redirects into the package's private copy: every package except the
# Microsoft Store PowerShell.
function Test-VirtualizedPackageName([string]$PackageName) {
    if (-not $PackageName) { return $false }
    return $PackageName -notmatch $UnvirtualizedPackagePattern
}

# True inside an MSIX/packaged app (the Claude desktop app): Windows redirects its %LOCALAPPDATA% writes into the
# package's private copy, so an install from there would not reach the real folders.
function Test-PackagedProcess {
    if ($env:AGENTS_INSTALL_TEST -eq '1' -and [Environment]::GetEnvironmentVariable($PackagedTestVariable) -eq '1') { return $true }
    return Test-VirtualizedPackageName (Get-CurrentPackageName)
}

# The path with 8.3 short names (C:\Users\LONGSE~1) spelled out; the path itself when it does not exist.
function Get-LongPath([string]$Path) {
    $buffer = [Text.StringBuilder]::new(32768)
    $length = [TailorAgents.NativeMethod]::GetLongPathNameW($Path, $buffer, [uint32]$buffer.Capacity)
    if ($length -eq 0 -or $length -gt $buffer.Capacity) { return $Path }
    return $buffer.ToString()
}

# Written to a temp file next to the target and moved over it, so an interrupted write never leaves half a file. A
# symlinked config is written at the file the link names (the temp file next to that file), and a hard-linked one in
# place, so the link to the person's own copy (dotfiles) stays.
function Write-Utf8LfFile([string]$Path, [string]$Text) {
    New-Item -ItemType Directory -Force (Split-Path -Parent $Path) | Out-Null
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Text -replace "`r`n", "`n"))
    $existing = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($existing -and $existing.LinkType -eq 'HardLink') {
        [IO.File]::WriteAllBytes($Path, $bytes)
        return
    }
    $realPath = $Path
    if ($existing -and $existing.LinkType -eq 'SymbolicLink' -and $existing.ResolvedTarget) { $realPath = $existing.ResolvedTarget }
    $temporaryPath = "$realPath.tmp-$PID"
    try {
        [IO.File]::WriteAllBytes($temporaryPath, $bytes)
        [IO.File]::Move($temporaryPath, $realPath, $true)
    }
    finally {
        Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue
    }
}

function Test-SameByte([string]$PathA, [string]$PathB) {
    if (-not (Test-Path -LiteralPath $PathA) -or -not (Test-Path -LiteralPath $PathB)) { return $false }
    if ((Get-Item -LiteralPath $PathA).Length -ne (Get-Item -LiteralPath $PathB).Length) { return $false }
    return (Get-FileHash -LiteralPath $PathA -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $PathB -Algorithm SHA256).Hash
}

# Backs a file up next to itself as <file>.bak-<timestamp>. Older backups of it that an earlier run made are removed so
# repeated installs do not pile up copies: all of them, or with -OwnHash only those that hold a text this installer
# wrote (a backup that differs holds this PC's own edit and stays).
function Backup-File([string]$Path, [string[]]$OwnHash = @(), [switch]$KeepOwnEdit) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if ($DryRun) { return }
    Copy-Item -LiteralPath $Path -Destination "$Path.bak-$Timestamp" -Force
    Clear-OlderBackup $Path -OwnHash $OwnHash -KeepOwnEdit:$KeepOwnEdit
}

function Clear-OlderBackup([string]$Path, [string[]]$OwnHash = @(), [switch]$KeepOwnEdit) {
    $newestName = "$(Split-Path -Leaf $Path).bak-$Timestamp"
    $backupPattern = '^' + [regex]::Escape((Split-Path -Leaf $Path)) + '\.bak-\d{8}-\d{6}-\d{3}-\d+$'
    foreach ($backup in @(Get-ChildItem -LiteralPath (Split-Path -Parent $Path) -File -Force | Where-Object { $_.Name -match $backupPattern -and $_.Name -ne $newestName })) {
        if ($KeepOwnEdit -and (Get-FileHash -LiteralPath $backup.FullName -Algorithm SHA256).Hash -notin $OwnHash) { continue }
        Remove-Item -LiteralPath $backup.FullName -Force -ErrorAction SilentlyContinue
    }
}

function Read-JsonFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    return ConvertFrom-JsonText (Get-Content -LiteralPath $Path -Raw)
}

# Read-JsonFile for a file this installer wrote: one that does not parse (an interrupted write) is reported with its
# path, set aside as <file>.broken-<timestamp> (not in a dry run) and read as absent, so the run goes on.
function Read-OwnJsonFile([string]$Path) {
    try { return Read-JsonFile $Path }
    catch {
        $brokenPath = "$Path.broken-$Timestamp"
        $Issues.Add("$Path is not valid JSON ($($_.Exception.Message)); it $(if ($DryRun) { 'would be' } else { 'was' }) set aside as $brokenPath and written anew")
        if (-not $DryRun) { Move-Item -LiteralPath $Path -Destination $brokenPath -Force }
        return $null
    }
}

# JSON text as ConvertFrom-Json -AsHashtable reads it (case-sensitive ordered hashtables, object[] lists, Int64, Double,
# BigInteger), except that a date-like string stays the same string: ConvertFrom-Json turns it into a DateTime, which a
# rewrite gives back in this PC's time zone (its -DateKind String needs PowerShell 7.5; this repo supports 7.4).
# Comments and trailing commas are read as ConvertFrom-Json reads them; -Strict refuses them (a file that will be
# rewritten would lose its comments). Text only ConvertFrom-Json reads (single quotes) falls back to it. Empty text
# gives $null.
function ConvertFrom-JsonText([string]$Text, [switch]$Strict) {
    if (-not "$Text".Trim()) { return $null }
    $options = [System.Text.Json.JsonDocumentOptions]::new()
    if (-not $Strict) {
        $options.CommentHandling = [System.Text.Json.JsonCommentHandling]::Skip
        $options.AllowTrailingCommas = $true
    }
    try { $document = [System.Text.Json.JsonDocument]::Parse($Text, $options) }
    catch {
        if ($Strict) { throw }
        return $Text | ConvertFrom-Json -AsHashtable -Depth 50
    }
    try { return ConvertFrom-JsonElement $document.RootElement }
    finally { $document.Dispose() }
}

function ConvertFrom-JsonElement([System.Text.Json.JsonElement]$Element) {
    switch ($Element.ValueKind) {
        'Object' {
            $map = [System.Management.Automation.OrderedHashtable]::new()
            foreach ($property in $Element.EnumerateObject()) { $map[$property.Name] = ConvertFrom-JsonElement $property.Value }
            return $map
        }
        # the comma keeps a list a list (also one of one item or none)
        'Array' { return , [object[]]@(foreach ($item in $Element.EnumerateArray()) { , (ConvertFrom-JsonElement $item) }) }
        'String' { return $Element.GetString() }
        'Number' { return ConvertFrom-JsonNumber $Element.GetRawText() }
        'True' { return $true }
        'False' { return $false }
        default { return $null }
    }
}

function ConvertFrom-JsonNumber([string]$RawText) {
    $integer = [long]0
    if ($RawText -notmatch '[.eE]' -and [long]::TryParse($RawText, [System.Globalization.NumberStyles]::AllowLeadingSign, [cultureinfo]::InvariantCulture, [ref]$integer)) { return $integer }
    if ($RawText -notmatch '[.eE]') { return [System.Numerics.BigInteger]::Parse($RawText, [cultureinfo]::InvariantCulture) }
    return [double]::Parse($RawText, [cultureinfo]::InvariantCulture)
}

# One line per change: "created: x" in a real run, "would create: x" in a dry run (which writes nothing).
function Write-Change([string]$State, [string]$Label) {
    if (-not $DryRun) { Write-Output "$State`: $Label"; return }
    $dryRunText = switch ($State) {
        'created' { 'would create' }
        'replaced' { 'would replace (live file differs)' }
        'merged' { 'would merge (live file differs)' }
        'removed' { 'would remove' }
        'reduced' { 'would take the repo''s part out of' }
        default { "would be $State" }
    }
    Write-Output "$dryRunText`: $Label"
}

function Test-InteractiveConsole {
    if ([Console]::IsInputRedirected) { return $false }
    return -not ([Environment]::GetCommandLineArgs() | Where-Object { $_ -match '^-noni' })
}

function Get-FullPath([string]$Path) {
    return [IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
}

function Test-PathInside([string]$Path, [string]$Root) {
    $fullPath = Get-FullPath $Path
    $fullRoot = Get-FullPath $Root
    return $fullPath -ieq $fullRoot -or $fullPath.StartsWith("$fullRoot\", [StringComparison]::OrdinalIgnoreCase)
}

# --- clients

function Read-ClientManifest([string]$Client) {
    $manifestPath = Join-Path $RepoDir "clients\$Client\manifest.json"
    $manifest = Read-JsonFile $manifestPath
    if (-not $manifest -or -not $manifest.Contains('install')) { return $null }
    return $manifest
}

# A config dir spec of a manifest: $env:<env> (plus envChild) when set, else the default with ~ as $HOME.
function Resolve-ConfigDirSpec($Spec) {
    $envName = if ($Spec.Contains('env')) { $Spec['env'] } else { '' }
    $envValue = if ($envName) { [Environment]::GetEnvironmentVariable($envName) } else { '' }
    if ($envValue) {
        $directory = if ($Spec.Contains('envChild')) { Join-Path $envValue $Spec['envChild'] } else { $envValue }
        return Get-FullPath $directory
    }
    # A literal replacement: -replace would read a '$' in $HOME as a group reference.
    $defaultDir = $Spec['default']
    if ($defaultDir.StartsWith('~')) { $defaultDir = $HOME + $defaultDir.Substring(1) }
    return Get-FullPath $defaultDir
}

function Get-ClientConfigDir($Manifest) {
    return Resolve-ConfigDirSpec $Manifest['install']['configDir']
}

# The config dir when its environment variable sets it (the render's --config-dir), else ''.
function Get-ConfigDirOverride($Manifest) {
    $spec = $Manifest['install']['configDir']
    $envName = if ($spec.Contains('env')) { $spec['env'] } else { '' }
    if (-not $envName -or -not [Environment]::GetEnvironmentVariable($envName)) { return '' }
    return Get-ClientConfigDir $Manifest
}

# The folders a client's tree is installed into: the config dir, plus any extra roots its manifest names.
function Get-ClientRoot($Manifest, [string]$MainConfigDir) {
    $roots = [System.Collections.Generic.List[object]]::new()
    $install = $Manifest['install']
    foreach ($root in @($(if ($install.Contains('roots')) { $install['roots'] }))) {
        $roots.Add([ordered]@{ prefix = $root['prefix'].Replace('/', '\'); dir = Resolve-ConfigDirSpec $root['configDir'] })
    }
    $roots.Add([ordered]@{ prefix = ''; dir = $MainConfigDir })
    return , $roots
}

# %TEMP%\<tempName>, as the rendered trees name it (GetTempPath() would prefer TMP).
function Get-ClientTempDir($Manifest) {
    return Join-Path $env:TEMP $Manifest['install']['tempName']
}

# Moves %LOCALAPPDATA%\OptimizeAgentsForPc (selection.json, clients.json, sync-state.json) to %LOCALAPPDATA%\TailorAgents
# once, before install.ps1, uninstall.ps1 or sync.ps1 read them. A dry run moves nothing and reads the former folder.
# With both present the current one is used and the former stays, with a line saying so.
function Move-FormerSelectionFolder([switch]$DryRun) {
    $former = Join-Path $env:LOCALAPPDATA $FormerSelectionFolderName
    if (-not (Test-Path -LiteralPath $former -PathType Container)) { return }
    $current = Join-Path $env:LOCALAPPDATA $SelectionFolderName
    if (Test-Path -LiteralPath $current) {
        Write-Output "kept: $former (its files are from before the rename; $current is used, so delete the former folder)"
        return
    }
    if ($DryRun) {
        Write-Output "would move: $former -> $current"
        $script:SelectionFolderName = $FormerSelectionFolderName
        return
    }
    Move-Item -LiteralPath $former -Destination $current
    Write-Output "moved: $former -> $current"
}

# %LOCALAPPDATA%\TailorAgents\clients.json, which only the installer writes.
function Get-ClientsFilePath {
    return Join-Path $env:LOCALAPPDATA "$SelectionFolderName\$ClientsFileName"
}

# %LOCALAPPDATA%\TailorAgents\sync-state.json, which install.ps1 and sync.ps1 write: for each repo file under
# clients/<client>/files, the SHA-256 of its text as this PC last installed or synced it, so sync.ps1 can tell a repo
# file changed since (a pull install.ps1 has not applied) from one this PC's own sync wrote. Kept on the PC, never in
# the repo: a record committed with the files would always match them after a pull.
function Get-SyncStatePath {
    return Join-Path $env:LOCALAPPDATA "$SelectionFolderName\$SyncStateFileName"
}

# The record's key of a repo file: its full path in lower case (Windows paths ignore case).
function Get-SyncStateKey([string]$Path) {
    return [IO.Path]::GetFullPath($Path).ToLowerInvariant()
}

# The SHA-256 of a text with LF line endings (a checkout may have turned them into CRLF).
function Get-TextHash([string]$Text) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Text -replace "`r`n", "`n"))
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
}

# The recorded hashes by key; empty when there is no record or it cannot be read (sync then falls back to file times).
function Read-SyncState {
    $document = try { Read-JsonFile (Get-SyncStatePath) } catch { $null }
    if ($document -isnot [System.Collections.IDictionary]) { return [ordered]@{} }
    return $document
}

# Records repo files as this PC now has them ($Texts: path -> text); other files' records stay.
function Save-SyncState([System.Collections.IDictionary]$Texts) {
    $state = Read-SyncState
    foreach ($path in @($Texts.Keys)) { $state[(Get-SyncStateKey $path)] = Get-TextHash $Texts[$path] }
    Write-Utf8LfFile (Get-SyncStatePath) (($state | ConvertTo-Json -Depth 3) + "`n")
}

# Drops repo files' records; a missing record file is left missing.
function Clear-SyncState([string[]]$Paths) {
    if (-not (Test-Path -LiteralPath (Get-SyncStatePath))) { return }
    $state = Read-SyncState
    $removed = 0
    foreach ($path in $Paths) {
        $key = Get-SyncStateKey $path
        if ($state.Contains($key)) { $state.Remove($key); $removed++ }
    }
    if ($removed -gt 0) { Write-Utf8LfFile (Get-SyncStatePath) (($state | ConvertTo-Json -Depth 3) + "`n") }
}

# A client.json ownedPaths entry (~/<path>, <temp>/<path>, $NAME[/<path>]) as an absolute path; '' for an unset variable.
function Resolve-OwnedPath([string]$Entry) {
    if ($Entry -match '^~/(.+)$') { return Get-FullPath (Join-Path $HOME $Matches[1]) }
    if ($Entry -match '^<temp>/(.+)$') { return Get-FullPath (Join-Path $env:TEMP $Matches[1]) }
    if ($Entry -match '^\$([A-Za-z_][A-Za-z0-9_]*)(?:/(.+))?$') {
        $value = [Environment]::GetEnvironmentVariable($Matches[1])
        if (-not $value) { return '' }
        $folder = if ($Matches[2]) { Join-Path $value $Matches[2] } else { $value }
        return Get-FullPath $folder
    }
    return ''
}

# One client's entry of clients.json: its config dir, the other roots its tree goes to, its temp folder and its
# client.json ownedPaths, all as absolute paths.
function Get-ClientFolder([string]$Client, $Manifest, [string]$MainConfigDir) {
    $clientFile = Read-JsonFile (Join-Path $RepoDir "clients\$Client\files\hooks\cc\client.json")
    $ownedEntries = @(if ($clientFile -and $clientFile.Contains('ownedPaths')) { $clientFile['ownedPaths'] })
    $roots = [System.Collections.Generic.List[string]]::new()
    foreach ($root in (Get-ClientRoot $Manifest $MainConfigDir)) { if ($root['prefix']) { $roots.Add($root['dir']) } }
    return [ordered]@{
        configDir  = $MainConfigDir
        roots      = @($roots)
        tempDir    = Get-ClientTempDir $Manifest
        ownedPaths = @($ownedEntries | ForEach-Object { Resolve-OwnedPath $_ } | Where-Object { $_ })
    }
}

# With AGENTS_INSTALL_TEST=1 (set by every test), a run whose home, app-data or temp folder, or any folder it writes,
# is the real user's is refused before anything is written. The real profile comes from Windows, not from the
# environment the test overrides.
function Assert-ScratchHome([string[]]$WriteRoots, [string[]]$TempDirs) {
    if ($env:AGENTS_INSTALL_TEST -ne '1') { return }
    $realProfile = [Environment]::GetFolderPath('UserProfile')
    $realLocalAppData = Join-Path $realProfile 'AppData\Local'
    $realTemp = Join-Path $realLocalAppData 'Temp'
    $problems = [System.Collections.Generic.List[string]]::new()
    foreach ($pair in @(@('HOME', $HOME), @('USERPROFILE', $env:USERPROFILE), @('LOCALAPPDATA', $env:LOCALAPPDATA),
            @('TEMP', $env:TEMP), @('TMP', $env:TMP))) {
        if (-not $pair[1]) { $problems.Add("$($pair[0]) is not set"); continue }
        foreach ($real in @($realProfile, $realLocalAppData, $realTemp)) {
            if ((Get-FullPath $pair[1]) -ieq (Get-FullPath $real)) { $problems.Add("$($pair[0]) is the real $real") }
        }
    }
    $forbidden = @($RealConfigDirNames | ForEach-Object { Join-Path $realProfile $_ }) + @($SelectionFolderName, $FormerSelectionFolderName | ForEach-Object { Join-Path $realLocalAppData $_ })
    foreach ($root in $WriteRoots) {
        foreach ($real in $forbidden) { if (Test-PathInside $root $real) { $problems.Add("$root is inside the real $real") } }
    }
    foreach ($tempDir in $TempDirs) {
        $realClientTemp = Join-Path $realTemp (Split-Path -Leaf $tempDir)
        if ((Get-FullPath $tempDir) -ieq (Get-FullPath $realClientTemp)) { $problems.Add("$tempDir is the real $realClientTemp") }
    }
    if ($problems.Count -gt 0) { throw "AGENTS_INSTALL_TEST=1 and this run would touch the real user's folders: $($problems -join '; ')" }
}

# With AGENTS_INSTALL_TEST=1 a step that installs programs PC-wide (winget, mise, claude plugin) runs only as a dry run.
function Assert-NotTestInstall([string]$What) {
    if ($env:AGENTS_INSTALL_TEST -eq '1' -and -not $DryRun) { throw "AGENTS_INSTALL_TEST=1: $What installs programs on this PC; use -DryRun or skip it" }
}

# Runs one step of a client's install.ps1. Dot-sourcing inside this function keeps each client's functions apart:
# they vanish when the step returns, so two clients may use the same step names.
function Invoke-ClientStep([string]$Client, [string]$Step) {
    $clientScript = Join-Path $RepoDir "clients\$Client\install.ps1"
    if (-not (Test-Path -LiteralPath $clientScript)) { return }
    . $clientScript
    if (Get-Command -Name $Step -CommandType Function -ErrorAction SilentlyContinue) { & $Step }
}

# --- client choice (install.ps1, uninstall.ps1: they set $KnownClients, $PlannedClients, $TreeDir, $StagingDir)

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
# $RunnerScript (install.ps1 or uninstall.ps1) is the script a message tells the user to run again.
function Get-ClientTree([string]$Client, [string]$RunnerScript) {
    if ($TreeDir) { return Get-FullPath $TreeDir }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $Issues.Add("$Client`: node is not on PATH, so the tree could not be rendered; install Node, then run $RunnerScript again")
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

# --- toolkit render (PowerShell, no Node needed: the toolkit step installs Node)

# The text with every {{agents:<slot>}} marker filled from the phrases, as tools/render.mjs fills it.
function Expand-PhraseSlot([string]$Text, $Phrases, [string]$Where, [int]$Depth = 0) {
    if ($Depth -gt $MaximumPhraseNesting) { throw "${Where}: slots nested deeper than $MaximumPhraseNesting (a cycle?)" }
    $markerCount = ($Text.Length - $Text.Replace($PhraseMarkerStart, '').Length) / $PhraseMarkerStart.Length
    $markerMatches = [regex]::Matches($Text, $PhraseMarkerPattern)
    if ($markerCount -ne $markerMatches.Count) { throw "${Where}: malformed $PhraseMarkerStart...}} marker" }
    $builder = [Text.StringBuilder]::new()
    $position = 0
    foreach ($match in $markerMatches) {
        $name = $match.Groups[1].Value
        if (-not $Phrases.Contains($name)) { throw "${Where}: unknown slot $name" }
        $value = $Phrases[$name]
        $valueText = if ($value -is [string]) { $value } else { @($value) -join "`n" }
        [void]$builder.Append($Text.Substring($position, $match.Index - $position))
        [void]$builder.Append((Expand-PhraseSlot -Text $valueText -Phrases $Phrases -Where "$Where (slot $name)" -Depth ($Depth + 1)))
        $position = $match.Index + $match.Length
    }
    [void]$builder.Append($Text.Substring($position))
    return $builder.ToString()
}

# The phrases with the config-dir slots naming <ConfigDir>, as tools/render.mjs --config-dir sets them: ~/<path> and
# $HOME/<path> below the home folder, else the absolute path with forward slashes; skills-dir too when it lies inside
# the config dir.
function Get-ConfigDirPhrase($Phrases, [string]$ConfigDir) {
    $result = [ordered]@{}
    foreach ($key in $Phrases.Keys) { $result[$key] = $Phrases[$key] }
    $absolute = Get-FullPath $ConfigDir
    $homeDir = Get-FullPath $HOME
    if ($absolute.StartsWith("$homeDir\", [StringComparison]::OrdinalIgnoreCase)) {
        $below = $absolute.Substring($homeDir.Length + 1).Replace('\', '/')
        $tildeText = "~/$below"
        $homeText = "`$HOME/$below"
    }
    else {
        $tildeText = $absolute.Replace('\', '/')
        $homeText = $tildeText
    }
    $oldHome = [string]$Phrases['config-dir-home']
    $skillsDir = if ($Phrases.Contains('skills-dir')) { [string]$Phrases['skills-dir'] } else { '' }
    if ($skillsDir.StartsWith("$oldHome/", [StringComparison]::Ordinal)) { $result['skills-dir'] = $homeText + $skillsDir.Substring($oldHome.Length) }
    $result['config-dir'] = $tildeText
    $result['config-dir-home'] = $homeText
    return $result
}

# Renders a client's skills/fresh-pc-setup folder (core, then the client's own files) into <Destination>, byte for
# byte as tools/render.mjs does (with --config-dir <ConfigDir> when one is given); returns the rendered toolkit folder.
function Expand-ToolkitTree([string]$Client, [string]$Destination, [string]$ConfigDir = '') {
    $phrases = Read-JsonFile (Join-Path $RepoDir "clients\$Client\phrases.json")
    if ($ConfigDir) { $phrases = Get-ConfigDirPhrase -Phrases $phrases -ConfigDir $ConfigDir }
    $utf8 = [Text.UTF8Encoding]::new($false)
    foreach ($layer in @('core', "clients\$Client\files")) {
        $layerToolkit = Join-Path $RepoDir "$layer\$ToolkitFolder"
        if (-not (Test-Path -LiteralPath $layerToolkit)) { continue }
        foreach ($file in @(Get-ChildItem -LiteralPath $layerToolkit -Recurse -File)) {
            $relativePath = $file.FullName.Substring($layerToolkit.Length + 1)
            $targetPath = Join-Path $Destination "$ToolkitFolder\$relativePath"
            New-Item -ItemType Directory -Force (Split-Path -Parent $targetPath) | Out-Null
            $bytes = [IO.File]::ReadAllBytes($file.FullName)
            # GetString keeps a BOM as U+FEFF, so a BOM survives the round trip like render.mjs's toString('utf8').
            $text = $utf8.GetString($bytes)
            if (-not $text.Contains($PhraseMarkerStart)) { [IO.File]::WriteAllBytes($targetPath, $bytes); continue }
            $installedPath = "$ToolkitFolder\$relativePath".Replace('\', '/')
            [IO.File]::WriteAllBytes($targetPath, $utf8.GetBytes((Expand-PhraseSlot -Text $text -Phrases $phrases -Where $installedPath)))
        }
    }
    return Join-Path $Destination $ToolkitFolder
}

# One inventory for every chosen client: the first client's, plus groups and items only another client has.
function Merge-Inventory($Inventories) {
    $merged = [ordered]@{}
    foreach ($inventory in $Inventories) {
        foreach ($key in @($inventory.Keys)) {
            if (-not $merged.Contains($key)) { $merged[$key] = @($inventory[$key]); continue }
            if ($inventory[$key] -isnot [System.Collections.IList]) { continue }
            $knownIds = @($merged[$key] | ForEach-Object { if ($_ -is [System.Collections.IDictionary]) { $_['id'] } })
            $merged[$key] = @($merged[$key]) + @($inventory[$key] | Where-Object { $_ -is [System.Collections.IDictionary] -and $_['id'] -notin $knownIds })
        }
    }
    return $merged
}

# --- selection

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
        $names = @($tokens | ForEach-Object { if ($_ -match '^\d+$') { $MenuEntries[[int]$_ - 1]['name'] } else { $_ } } | Select-Object -Unique)
        try { Resolve-InventoryName -Inventory $Inventory -Names $names | Out-Null }
        catch {
            $prompt = "$($_.Exception.Message)`nNumbers or group/tool names, comma-separated (empty = none)"
            continue
        }
        $groupIds = @($Inventory['groups'] | ForEach-Object { $_['id'] })
        return @($names | ForEach-Object { if ($_ -in $groupIds) { Read-GroupMemberPick $Inventory $_ } else { $_ } })
    }
}

# A chosen group's optional members, all chosen; the answer names the ones to leave out. Returns the group name, with
# :-<member> for each left out (terminal-for-you:-bat). Essentials are never listed: they always install.
function Read-GroupMemberPick($Inventory, [string]$GroupId) {
    $members = @(Get-GroupMember $Inventory $GroupId)
    if ($members.Count -lt 2) { return $GroupId }
    $names = @($members | ForEach-Object { Get-PluginName $_['id'] })
    $lines = for ($index = 0; $index -lt $members.Count; $index++) { '{0,3}. {1}: {2}' -f ($index + 1), $names[$index], $members[$index]['why'] }
    $prompt = "$GroupId members, all chosen:`n$($lines -join "`n")`nNumbers or names to leave out, comma-separated (empty = keep all)"
    for (;;) {
        $tokens = @((Read-Host -Prompt $prompt).Trim() -split '[,\s]+' | Where-Object { $_ })
        $leftOut = @($tokens | ForEach-Object { if ($_ -match '^\d+$' -and [int]$_ -ge 1 -and [int]$_ -le $names.Count) { $names[[int]$_ - 1] } else { $_ } } | Select-Object -Unique)
        if (@($leftOut | Where-Object { $_ -notin $names }).Count -eq 0) { return (@($GroupId) + $leftOut) -join ':-' }
        $prompt = "Numbers go from 1 to $($names.Count), names as listed; numbers or names to leave out, comma-separated (empty = keep all)"
    }
}

# $KeptNames: this PC's last choice; when there is one, Enter (or 4) keeps it and 2 is "essentials only".
function Read-SetChoice($Inventory, $MenuEntries, [string[]]$KeptNames = @()) {
    $allNames = @(Get-AllOptionalName $Inventory)
    $installableCount = @(Get-InventoryItem $Inventory | Where-Object { $_['tier'] -eq 'optional' -and (Test-InstallableItem $_) }).Count
    $keepText = if ($KeptNames.Count -gt 0) { ", 4 = keep this PC's last choice ($($KeptNames -join ', ')) [4]" } else { ' [2]' }
    $prompt = "Install 1 = everything ($installableCount optional items, many GB; Docker Desktop, PostgreSQL, MySQL and others ask for admin), " +
    "2 = essentials only, 3 = essentials + groups you pick$keepText"
    for (;;) {
        $answer = (Read-Host -Prompt $prompt).Trim()
        if ($answer -eq '') { $answer = if ($KeptNames.Count -gt 0) { '4' } else { '2' } }
        switch ($answer) {
            '1' { return $allNames }
            '2' { return @() }
            '3' { return @(Read-OptionalPick $Inventory $MenuEntries) }
            '4' { if ($KeptNames.Count -gt 0) { return $KeptNames } }
        }
        $prompt = "Answer 1, 2, 3$(if ($KeptNames.Count -gt 0) { ' or 4' })"
    }
}

# Everything optional, named as the menu names it: every group, then the items without a group.
function Get-AllOptionalName($Inventory) {
    $entries = Get-MenuEntry $Inventory
    return @($entries | ForEach-Object { $_['name'] })
}

# Names chosen: -Optional, else -Set, else the menu (interactive), else this PC's last choice, else none.
function Resolve-Selection($Inventory, $MenuEntries, $PreviousSelection, [string]$SetChoice, [string[]]$OptionalChoice) {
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
    $previousNames = @(if ($PreviousSelection) { Get-SelectionName $PreviousSelection })
    # Names not in this run's inventory (dropped since, or another client's plugins) are ignored here; selection.json keeps them.
    $keptNames = @(Select-KnownName $Inventory $previousNames)
    if ($interactive) { return @(Read-SetChoice -Inventory $Inventory -MenuEntries $MenuEntries -KeptNames $keptNames) }
    $ignoredNames = @($previousNames | Where-Object { @(Select-KnownName $Inventory @($_)).Count -eq 0 })
    if ($ignoredNames.Count -gt 0) { Write-Information "ignored (not in this run's inventory; kept in selection.json for other clients): $($ignoredNames -join ', ')" -InformationAction Continue }
    return $keptNames
}

# The runtime line (Lts or Latest): -RuntimeVersion, else a question in a console (Enter keeps the last choice), else
# this PC's last choice, else LTS.
function Resolve-RuntimeVersion([string]$Choice, $PreviousSelection, [bool]$Interactive) {
    if ($Choice) { return $Choice }
    $previous = if ($PreviousSelection -is [System.Collections.IDictionary] -and $PreviousSelection['runtimeVersion'] -eq 'Latest') { 'Latest' } else { 'Lts' }
    if ($Interactive) { return Read-RuntimeVersion $previous }
    return $previous
}

function Read-RuntimeVersion([string]$Default) {
    $defaultAnswer = if ($Default -eq 'Latest') { '2' } else { '1' }
    $prompt = "Runtime versions (Node, Java, .NET): 1 = newest LTS, found at install time, 2 = newest release [$defaultAnswer]"
    for (;;) {
        $answer = (Read-Host -Prompt $prompt).Trim()
        if ($answer -eq '') { $answer = $defaultAnswer }
        if ($answer -eq '1') { return 'Lts' }
        if ($answer -eq '2') { return 'Latest' }
        $prompt = 'Answer 1 (newest LTS) or 2 (newest release)'
    }
}

# The names a recorded selection chose (older profiles kept only the expanded item names).
function Get-SelectionName($Selection) {
    if ($Selection -isnot [System.Collections.IDictionary]) { return @() }
    if ($Selection.Contains('chosen')) { return @($Selection['chosen']) }
    if ($Selection.Contains('optional')) { return @($Selection['optional']) }
    return @()
}

# This PC's last choice ([ordered]@{ chosen; migrated }, $null when nothing is recorded): selection.json's names plus
# those of each requested client's pc-profile.json that selection.json has not taken in yet (an older bootstrap.ps1
# kept the choice only there, one per client); "migrated" lists the clients whose profile it took in. $ProfilePaths
# maps each requested client to its pc-profile.json.
function Read-PreviousSelection([string]$SelectionPath, [System.Collections.IDictionary]$ProfilePaths) {
    $document = Read-OwnJsonFile $SelectionPath
    $found = $document -is [System.Collections.IDictionary]
    $names = [System.Collections.Generic.List[string]]::new()
    $migrated = [System.Collections.Generic.List[string]]::new()
    $runtimeVersion = $null
    if ($found) {
        foreach ($name in @(Get-SelectionName $document)) { if (-not $names.Contains("$name")) { $names.Add("$name") } }
        foreach ($client in @($(if ($document.Contains('migrated')) { $document['migrated'] }))) { $migrated.Add("$client") }
        if ($document.Contains('runtimeVersion')) { $runtimeVersion = "$($document['runtimeVersion'])" }
    }
    foreach ($client in @($ProfilePaths.Keys)) {
        if ($migrated.Contains($client)) { continue }
        $pcProfile = Read-OwnJsonFile $ProfilePaths[$client]
        if ($pcProfile -isnot [System.Collections.IDictionary] -or $pcProfile['selection'] -isnot [System.Collections.IDictionary]) { continue }
        $found = $true
        foreach ($name in @(Get-SelectionName $pcProfile['selection'])) { if (-not $names.Contains("$name")) { $names.Add("$name") } }
    }
    if (-not $found) { return $null }
    return [ordered]@{ chosen = @($names); migrated = @($migrated); runtimeVersion = $runtimeVersion }
}

# --- this PC

function Invoke-Probe([string]$Name, [scriptblock]$Probe, $Fallback) {
    try { return & $Probe }
    catch {
        Write-Warning "probe: $Name $UnknownValue ($($_.Exception.Message))"
        return $Fallback
    }
}

# Names of the Storage CIM enum numbers, as Get-PhysicalDisk prints them (MSFT_PhysicalDisk.BusType, MediaType).
$StorageBusTypeName = @{ 1 = 'SCSI'; 2 = 'ATAPI'; 3 = 'ATA'; 4 = '1394'; 5 = 'SSA'; 6 = 'Fibre Channel'; 7 = 'USB'; 8 = 'RAID'; 9 = 'iSCSI'; 10 = 'SAS'; 11 = 'SATA'; 12 = 'SD'; 13 = 'MMC'; 14 = 'MAX'; 15 = 'File Backed Virtual'; 16 = 'Storage Spaces'; 17 = 'NVMe'; 18 = 'SCM'; 19 = 'UFS' }
$StorageMediaTypeName = @{ 3 = 'HDD'; 4 = 'SSD'; 5 = 'SCM' }

# The name of a CIM enum value: the number looked up, or the name itself once the Storage module is loaded (CIM then
# gives the enum's own name).
function Get-StorageEnumName($Names, $Value) {
    if ("$Value" -match '^\d+$') { return $Names[[int]$Value] }
    return "$Value"
}

function Get-DriveKind($Disk) {
    if ("$($Disk.MediaType)" -eq 'HDD') { return 'HDD (slow)' }
    if ("$($Disk.BusType)" -eq 'NVMe') { return 'NVMe SSD' }
    if ("$($Disk.MediaType)" -eq 'SSD') { return "$($Disk.BusType) SSD" }
    return "$($Disk.BusType) drive"
}

# One CIM query each for the disks and the partitions: Get-PhysicalDisk and Get-Partition load the Storage module,
# which takes over a second, the same CIM classes answer in about 0.1 s.
function Get-DriveSummary {
    $storageNamespace = 'root/Microsoft/Windows/Storage'
    $partitions = @(Get-CimInstance -Namespace $storageNamespace -ClassName MSFT_Partition | Where-Object { $_.DriveLetter -and [int]$_.DriveLetter -ne 0 })
    $entries = foreach ($disk in @(Get-CimInstance -Namespace $storageNamespace -ClassName MSFT_PhysicalDisk)) {
        $kind = Get-DriveKind ([pscustomobject]@{ MediaType = Get-StorageEnumName $StorageMediaTypeName $disk.MediaType; BusType = Get-StorageEnumName $StorageBusTypeName $disk.BusType })
        foreach ($partition in @($partitions | Where-Object { "$($_.DiskNumber)" -eq "$($disk.DeviceId)" })) {
            "$([char][int]$partition.DriveLetter): $kind"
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

# Git's own bash, found like the hooks' findGitBash does: next to the git on PATH (git --exec-path is
# <Git>\<mingw64|ucrt64>\libexec\git-core, so a Scoop shim or another first git on PATH still leads to the real one),
# then Git's default install folder, then bin\bash.exe one to three folders above git.exe (<Git>\cmd, <Git>\bin).
function Get-GitBashPath {
    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git) { return $null }
    $PSNativeCommandUseErrorActionPreference = $false
    $execPath = "$(& git --exec-path 2>$null)".Trim()
    $candidates = [System.Collections.Generic.List[string]]::new()
    if ($execPath) { $candidates.Add([IO.Path]::GetFullPath((Join-Path $execPath '..\..\..\bin\bash.exe'))) }
    $programFiles = if ($env:ProgramFiles) { $env:ProgramFiles } else { 'C:\Program Files' }
    $candidates.Add((Join-Path $programFiles 'Git\bin\bash.exe'))
    $folder = Split-Path -Parent $git.Source
    for ($level = 0; $level -lt 3; $level++) {
        $folder = Split-Path -Parent $folder
        if (-not $folder) { break }
        $candidates.Add((Join-Path $folder 'bin\bash.exe'))
    }
    return $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}

# One slot per 3 threads, at most one per 4 GB of RAM, at least 1; RAM 0 (probe failed) leaves the threads to decide.
function Get-HeavySlotCount {
    param([int]$Threads, [int]$RamGb)
    $threadSlots = [Math]::Max(1, [Math]::Floor($Threads / $ThreadsPerHeavySlot))
    if ($RamGb -le 0) { return [int]$threadSlots }
    return [int][Math]::Max(1, [Math]::Min($threadSlots, [Math]::Floor($RamGb / $RamPerHeavySlot)))
}

function Get-PcProfile {
    $processors = @(Invoke-Probe -Name 'cpu' -Probe { @(Get-CimInstance Win32_Processor) } -Fallback @())
    $threads = if ($processors.Count -gt 0) { [int]($processors | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum } else { [Environment]::ProcessorCount }
    $cores = if ($processors.Count -gt 0) { [int]($processors | Measure-Object -Property NumberOfCores -Sum).Sum } else { $threads }
    $ramGb = Invoke-Probe -Name 'ram' -Probe { [int][Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB) } -Fallback 0
    $heavySlots = Get-HeavySlotCount -Threads $threads -RamGb $ramGb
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

# The optional tools that install on their own (winget, mise) and answer on PATH although this PC did not choose them
# (installed by hand or by an earlier set-up): the machine rules name them, so an agent uses them instead of asking
# before an install. The command is the tool's id unless the table below says otherwise; a tool whose command differs
# from its id is not seen (a missing mention only costs a question).
$OptionalToolCommand = @{ 'dotnet-sdk' = 'dotnet'; 'llvm' = 'clang' }
$script:PathCommandNames = $null

# The command names found on PATH, read once per run: one Get-Command per tool took about 23 s each for 241 tools, one
# folder scan takes well under a second. $env:AGENTS_OPTIONAL_TOOL_PATH (a ';' list of folders) replaces PATH, so a test
# decides exactly which tools are present.
function Get-PathCommandName {
    if ($script:PathCommandNames) { return $script:PathCommandNames }
    $names = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $pathText = if ($env:AGENTS_OPTIONAL_TOOL_PATH) { $env:AGENTS_OPTIONAL_TOOL_PATH } else { $env:PATH }
    $extensions = @("$env:PATHEXT" -split ';' | Where-Object { $_ })
    $folders = @($pathText -split ';' | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique)
    foreach ($folder in $folders) {
        try {
            foreach ($file in [IO.Directory]::EnumerateFiles($folder)) {
                if ([IO.Path]::GetExtension($file) -in $extensions) { [void]$names.Add([IO.Path]::GetFileNameWithoutExtension($file)) }
            }
        }
        catch { continue }
    }
    $script:PathCommandNames = $names
    return $names
}

# The ids the installer treats as chosen: the chosen names with groups expanded and what the tools need.
function Get-ChosenToolId($Inventory, [string[]]$ChosenNames) {
    if (Get-Command Resolve-InventoryName -ErrorAction SilentlyContinue) {
        return @(Resolve-InventoryName -Inventory $Inventory -Names $ChosenNames) + $ChosenNames
    }
    $members = @($Inventory['tools'] | Where-Object { $_['id'] -in $ChosenNames -or @($_['groups'] | Where-Object { $_ -in $ChosenNames }).Count -gt 0 })
    return @($members | ForEach-Object { $_['id']; $_['needs'] }) + $ChosenNames
}

function Get-PresentOptionalTool($Inventory, [string[]]$ChosenNames) {
    $chosenIds = @(Get-ChosenToolId $Inventory $ChosenNames)
    $commandNames = Get-PathCommandName
    $present = foreach ($tool in @($Inventory['tools'] | Where-Object { $_['tier'] -eq 'optional' -and $_['kind'] -in @('winget', 'mise') -and $_['id'] -notin $chosenIds })) {
        $command = if ($OptionalToolCommand.ContainsKey($tool['id'])) { $OptionalToolCommand[$tool['id']] } else { $tool['id'] }
        if ($commandNames.Contains($command)) { $tool['id'] }
    }
    return @($present)
}

function Get-MachineRuleText($PcProfile, $Inventory, [string[]]$ChosenNames) {
    $groupIds = @($Inventory['groups'] | ForEach-Object { $_['id'] })
    # a group with members left out (group:-a:-b) reads "group (without a, b)"
    $chosenGroups = @($ChosenNames | Where-Object { ($_ -split ':-')[0] -in $groupIds } | ForEach-Object {
            $parts = @($_ -split ':-')
            if ($parts.Count -gt 1) { "$($parts[0]) (without $(@($parts | Select-Object -Skip 1) -join ', '))" } else { $_ }
        })
    $chosenItems = @($ChosenNames | Where-Object { ($_ -split ':-')[0] -notin $groupIds })
    $presentItems = @(Get-PresentOptionalTool $Inventory $ChosenNames)
    $ramText = if ($PcProfile.ramGb -gt 0) { "$($PcProfile.ramGb) GB RAM" } else { "RAM $UnknownValue" }
    return @(
        '# This PC'
        ''
        'Generated by install.ps1 from this PC''s hardware; run it again after a hardware change instead of editing this file.'
        ''
        "- $($PcProfile.os), $($PcProfile.cpu) $($PcProfile.cores)C/$($PcProfile.threads)T, $ramText; drives: $($PcProfile.drives); home on $($PcProfile.homeDrive). pwsh $($PcProfile.pwsh) default."
        "- Heavy slots: $($PcProfile.heavySlots) (CPU-heavy jobs, and agents that build or test, at once PC-wide). Free-RAM floor: $($PcProfile.freeRamFloorGb) GB."
        "- Antivirus: $($PcProfile.antivirus)."
        "- Optional toolkit chosen here (skill fresh-pc-setup's inventory.json, with the runtimes they need): groups $(Get-ListText $chosenGroups); single items $(Get-ListText $chosenItems). Optional items not chosen but already on this PC (use them, no question): $(Get-ListText $presentItems). Any other optional item is not chosen and may be missing: ask me before installing one."
        ''
    ) -join "`n"
}

# Writes a per-PC generated file (never synced back to the repo); unchanged text is left alone.
function Install-GeneratedFile([string]$Path, [string]$Text, [string]$Label) {
    # ConvertTo-Json writes CRLF on Windows; the file is stored with LF.
    $Text = $Text -replace "`r`n", "`n"
    if ((Test-Path -LiteralPath $Path) -and ((Get-Content -LiteralPath $Path -Raw) -ceq $Text)) { $Counts.unchanged++; return }
    $state = if (Test-Path -LiteralPath $Path) { 'replaced' } else { 'created' }
    Backup-File $Path
    if (-not $DryRun) { Write-Utf8LfFile $Path $Text }
    $Counts[$state]++
    Write-Change $state $Label
}

# The client's machine rules file and pc-profile.json (hardware, limits and the PC-level toolkit selection).
function Install-PcFile {
    Write-Output '--- this PC'
    Write-Output "$($PcProfile.os) | $($PcProfile.cpu) $($PcProfile.cores)C/$($PcProfile.threads)T | $($PcProfile.ramGb) GB | $($PcProfile.drives) | antivirus $($PcProfile.antivirus) | heavy slots $($PcProfile.heavySlots), subagents $($PcProfile.maxSubagents), free-RAM floor $($PcProfile.freeRamFloorGb) GB"
    $machineRule = $ClientManifest['install']['machineRule']
    if ($machineRule) {
        $machineRulePath = Join-Path $ConfigDir $machineRule.Replace('/', '\')
        Install-GeneratedFile -Path $machineRulePath -Text (Get-MachineRuleText -PcProfile $PcProfile -Inventory $MergedInventory -ChosenNames $Selection.chosen) -Label $machineRule
    }
    $document = [ordered]@{}
    foreach ($key in @($PcProfile.Keys)) { $document[$key] = $PcProfile[$key] }
    # chosen = the names picked; optional = those names expanded to items and the runtimes they need.
    $document['selection'] = [ordered]@{ chosen = @($Selection.chosen); optional = @($Selection.optional); runtimeVersion = $Selection.runtimeVersion }
    Install-GeneratedFile -Path (Join-Path $ConfigDir 'pc-profile.json') -Text (($document | ConvertTo-Json -Depth 10) + "`n") -Label 'pc-profile.json'
}

# --- tree copy

# Copies the rendered tree (without the merged files) into the client's folders. Identical files are skipped, a file
# that changes is backed up first, files that exist only on the PC are never touched.
function Install-ClientTree {
    Write-Output '--- config files'
    $mergedFiles = @($ClientManifest['install']['mergedFiles']) + @($RenderedMarkerName)
    # Files are listed from the canonical root and made relative to it, so a root spelled differently from the file
    # paths (8.3 short names, '..', forward slashes, a trailing separator) cannot shift the relative paths.
    $treeRoot = (Get-LongPath (Get-FullPath $ClientTree))
    $files = @(Get-ChildItem -LiteralPath $treeRoot -Recurse -File | Where-Object { $_.Name -notin $mergedFiles -or $_.DirectoryName -ne $treeRoot })
    $roots = Get-ClientRoot $ClientManifest $ConfigDir
    # per root: relative path -> SHA-256 of the file as installed (the record repo-files.json keeps)
    $hashesByRoot = @{}
    $previousByRoot = @{}
    foreach ($root in $roots) {
        $hashesByRoot[$root.dir] = [ordered]@{}
        $previousByRoot[$root.dir] = Read-OwnJsonFile (Join-Path $root.dir $OwnManifestName)
    }
    foreach ($file in $files) {
        $installedPath = [IO.Path]::GetRelativePath($treeRoot, $file.FullName)
        # The first root whose prefix matches; the config dir (prefix '') comes last and takes the rest.
        $root = @($roots | Where-Object { $installedPath.StartsWith($_.prefix, [StringComparison]::OrdinalIgnoreCase) })[0]
        $relativePath = $installedPath.Substring($root.prefix.Length)
        Copy-TreeFile -SourcePath $file.FullName -TargetPath (Join-Path $root.dir $relativePath) -Label $installedPath -Record $hashesByRoot[$root.dir] -RecordKey $relativePath -PreviousHash $(if ($previousByRoot[$root.dir] -and $previousByRoot[$root.dir].Contains($relativePath)) { $previousByRoot[$root.dir][$relativePath] } else { '' })
    }
    foreach ($root in $roots) {
        # A merged file (written by the client's own merge step) is never retired, even if an older record lists it.
        $keptPaths = if ($root.prefix -eq '') { $mergedFiles } else { @() }
        Move-RetiredRepoFile -TargetDir $root.dir -RepoHashes $hashesByRoot[$root.dir] -KeepPaths $keptPaths
    }
}

# Puts the SHA-256 of the file as installed into $Record[$RecordKey] (the source is hashed once). A client may define
# Get-ClientTreeFileText <source> <target>: for a file it installs with a per-PC change it returns @{ Text; Note }
# (the text to install and a line to print when it is written), else $null; the copy then compares and writes that text.
# $PreviousHash: what the earlier run recorded for the file; a backup of the file is pruned only when it holds that
# text or the repo's (anything else in it is this PC's own edit); a target that still holds that text gets no backup.
function Copy-TreeFile([string]$SourcePath, [string]$TargetPath, [string]$Label, [System.Collections.IDictionary]$Record, [string]$RecordKey, [string]$PreviousHash = '') {
    $override = if (Get-Command Get-ClientTreeFileText -CommandType Function -ErrorAction SilentlyContinue) { Get-ClientTreeFileText $SourcePath $TargetPath } else { $null }
    $sourceHash = if ($override) { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.UTF8Encoding]::new($false).GetBytes($override.Text))) } else { (Get-FileHash -LiteralPath $SourcePath -Algorithm SHA256).Hash }
    $Record[$RecordKey] = $sourceHash
    $targetExists = Test-Path -LiteralPath $TargetPath
    # a different length means different content: the target is hashed only when the lengths match
    $sourceLength = if ($override) { [Text.UTF8Encoding]::new($false).GetByteCount($override.Text) } else { (Get-Item -LiteralPath $SourcePath).Length }
    if ($targetExists -and $sourceLength -eq (Get-Item -LiteralPath $TargetPath).Length -and (Get-FileHash -LiteralPath $TargetPath -Algorithm SHA256).Hash -eq $sourceHash) {
        $Counts.unchanged++
        return
    }
    $state = if ($targetExists) { 'replaced' } else { 'created' }
    # A target that still holds the installer's own earlier text (in git history) needs no backup: nothing of the PC is in it.
    $holdsOwnText = $targetExists -and $PreviousHash -and (Get-FileHash -LiteralPath $TargetPath -Algorithm SHA256).Hash -eq $PreviousHash
    if (-not $holdsOwnText) { Backup-File $TargetPath -OwnHash @($PreviousHash, $sourceHash) -KeepOwnEdit }
    if (-not $DryRun) {
        New-Item -ItemType Directory -Force (Split-Path -Parent $TargetPath) | Out-Null
        if ($override) { [IO.File]::WriteAllText($TargetPath, $override.Text, [Text.UTF8Encoding]::new($false)) }
        else { Copy-Item -LiteralPath $SourcePath -Destination $TargetPath -Force }
    }
    $Counts[$state]++
    Write-Change $state $Label
    if ($override -and $override.Note -and -not $DryRun) { Write-Output $override.Note }
}

# Each target folder's repo-files.json records each repo file installed there with its hash, so a later run touches
# only its own files. A file the repo has since removed goes too (as a backup copy), unless it was changed on this
# PC; files that never came from the repo are never touched.
# $RepoHashes: each repo file installed in the folder (relative path) with its SHA-256 (what Copy-TreeFile recorded).
function Move-RetiredRepoFile([string]$TargetDir, [System.Collections.IDictionary]$RepoHashes, [string[]]$KeepPaths = @()) {
    $manifestPath = Join-Path $TargetDir $OwnManifestName
    $previous = Read-OwnJsonFile $manifestPath
    $manifest = [ordered]@{}
    foreach ($relativePath in $RepoHashes.Keys) { $manifest[$relativePath] = $RepoHashes[$relativePath] }
    if ($previous) {
        foreach ($relativePath in @($previous.Keys | Where-Object { $_ -notin $RepoHashes.Keys -and $_ -notin $KeepPaths })) {
            $targetPath = Join-Path $TargetDir $relativePath
            if (-not (Test-Path -LiteralPath $targetPath)) { continue }
            if ((Get-FileHash -LiteralPath $targetPath -Algorithm SHA256).Hash -ne $previous[$relativePath]) {
                $ManualSteps.Add("$relativePath was removed from the repo but changed on this PC, so it stayed; delete it if unneeded")
                # still recorded, so the notice comes back each run and uninstall -RemoveChanged finds the file
                $manifest[$relativePath] = $previous[$relativePath]
                continue
            }
            if (-not $DryRun) {
                Move-Item -LiteralPath $targetPath -Destination "$targetPath.bak-$Timestamp" -Force
                Clear-OlderBackup $targetPath -OwnHash @($previous[$relativePath]) -KeepOwnEdit
            }
            Write-Change 'removed (backed up)' $relativePath
        }
    }
    # Rewritten only when the content changed.
    $manifestText = (($manifest | ConvertTo-Json -Depth 5) -replace "`r`n", "`n") + "`n"
    $manifestUnchanged = (Test-Path -LiteralPath $manifestPath) -and ((Get-Content -LiteralPath $manifestPath -Raw) -ceq $manifestText)
    if (-not $DryRun -and -not $manifestUnchanged) { Write-Utf8LfFile $manifestPath $manifestText }
}

# --- JSON merge helpers

# The text as bash reads it inside a double-quoted string: a double quote, a dollar sign or a backtick would otherwise
# end the string or start an expansion (a config dir with a dollar sign in it would make every hook fail), and a
# backslash before one of those or before another backslash would be taken for an escape; any other backslash stays.
function ConvertTo-BashDoubleQuoted([string]$Text) {
    return $Text -replace '(\\(?=[\\"$`])|["$`])', '\$1'
}

# Puts this PC's config-dir path back where sync.ps1 wrote tokens (in values and in object keys). -BashCommand: the
# values of keys named command run in Git Bash inside double quotes (Claude Code's hooks and status line), so the
# paths put there are escaped for that.
function ConvertFrom-PortableNode($Node, [switch]$BashCommand) {
    if ($Node -is [string]) { return Expand-PortableToken $Node -BashQuoted:$BashCommand }
    if ($Node -is [System.Collections.IDictionary]) {
        $copy = [ordered]@{}
        foreach ($key in @($Node.Keys)) {
            $isCommand = $BashCommand -and $key -eq 'command' -and $Node[$key] -is [string]
            $copy[(ConvertFrom-PortableNode $key)] = if ($isCommand) { Expand-PortableToken $Node[$key] -BashQuoted } else { ConvertFrom-PortableNode $Node[$key] -BashCommand:$BashCommand }
        }
        return $copy
    }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { $list.Add((ConvertFrom-PortableNode $item -BashCommand:$BashCommand)) }
        return , $list
    }
    return $Node
}

function Expand-PortableToken([string]$Text, [switch]$BashQuoted) {
    $configForward = $ConfigDir.Replace('\', '/')
    $configBackward = $ConfigDir.Replace('/', '\')
    $homeForward = $HOME.Replace('\', '/')
    $homeBackward = $HOME.Replace('/', '\')
    if ($BashQuoted) {
        $configForward = ConvertTo-BashDoubleQuoted $configForward
        $configBackward = ConvertTo-BashDoubleQuoted $configBackward
        $homeForward = ConvertTo-BashDoubleQuoted $homeForward
        $homeBackward = ConvertTo-BashDoubleQuoted $homeBackward
    }
    return $Text.Replace($ForwardToken, $configForward).Replace($BackslashToken, $configBackward).Replace($HomeForwardToken, $homeForward).Replace($HomeBackslashToken, $homeBackward)
}

function Merge-Dictionary($Existing, $Incoming) {
    $merged = [ordered]@{}
    if ($Existing -is [System.Collections.IDictionary]) { foreach ($key in @($Existing.Keys)) { $merged[$key] = $Existing[$key] } }
    foreach ($key in @($Incoming.Keys)) { $merged[$key] = $Incoming[$key] }
    return $merged
}

# What a meta file (copilot.meta.json, opencode.meta.json) records as secret under a list path (ListPath
# mcpServers.ctx.args, meta paths mcpServers.ctx.args.2): flags = the flag names it records in the secretListFlags map
# (--api-key, API_KEY), found in the PC's list by name; index = the positions of the paths without a flag name (an old
# meta, or a bare token item), taken as they are.
function Get-SecretListSpec([string]$MetaPath, [string]$MetaKey, [string]$ListPath) {
    $spec = [ordered]@{ index = @(); flags = @() }
    $meta = Read-JsonFile $MetaPath
    if (-not $meta -or -not $meta.Contains($MetaKey)) { return $spec }
    $pattern = '^' + [regex]::Escape($ListPath) + '\.(\d+)$'
    $flagMap = if ($meta['secretListFlags'] -is [System.Collections.IDictionary]) { $meta['secretListFlags'] } else { @{} }
    $index = [System.Collections.Generic.List[int]]::new()
    $flags = [System.Collections.Generic.List[string]]::new()
    foreach ($path in @($meta[$MetaKey] | Where-Object { $_ -match $pattern })) {
        $flag = if ($flagMap.Contains($path)) { "$($flagMap[$path])" } else { '' }
        if ($flag) { if ($flag -notin $flags) { $flags.Add($flag) } }
        else { $index.Add([int][regex]::Match($path, $pattern).Groups[1].Value) }
    }
    $spec.index = $index.ToArray()
    $spec.flags = $flags.ToArray()
    return $spec
}

# {env:NAME} and {file:path} only name where a value comes from; they hold no secret themselves.
$ReferencePattern = '\{(env|file):[^}]*\}'

# True when the value of a secret-named flag or name=value item is more than a reference: {env:NAME}/{file:path}
# hold no secret, nor do a header name before them (Authorization:) or a Bearer/Basic word.
function Test-SecretArgumentValue([string]$Value) {
    $rest = ([regex]::Replace($Value, $ReferencePattern, '')).Trim()
    $rest = ($rest -replace '^[A-Za-z0-9-]+:\s*', '').Trim()
    $rest = ($rest -replace '(?i)^(Bearer|Basic)\b', '').Trim()
    return $rest.Length -gt 0
}

# The positions in a list of the items a secret flag stands for: the flag and the item after it, or a --flag=value item;
# only those whose value is more than a reference (the ones sync took out), as sync.ps1 counts them. -AnyValue also
# takes a reference value ({env:NAME}): the way a PC holds its key as a reference. A word without dashes (the NAME of a
# NAME=value item) is no flag in a pair (sync never reads it as one): the bare NAME item alone is the passthrough form.
function Find-SecretFlagPosition($List, [string]$Flag, [switch]$AnyValue) {
    $positions = [System.Collections.Generic.List[int]]::new()
    for ($position = 0; $position -lt $List.Count; $position++) {
        if ($List[$position] -isnot [string]) { continue }
        if (-not $Flag.StartsWith('-') -and $List[$position] -ceq $Flag) { $positions.Add($position) }
        elseif ($List[$position] -ceq $Flag) {
            $next = if ($position + 1 -lt $List.Count) { $List[$position + 1] } else { $null }
            if ($next -is [string] -and -not $next.StartsWith('-') -and ($AnyValue -or (Test-SecretArgumentValue $next))) { $positions.Add($position); $positions.Add($position + 1); $position++ }
        }
        elseif ($List[$position].StartsWith("$Flag=", [StringComparison]::Ordinal) -and ($AnyValue -and $List[$position].Length -gt $Flag.Length + 1 -or (Test-SecretArgumentValue $List[$position].Substring($Flag.Length + 1)))) { $positions.Add($position) }
    }
    return $positions.ToArray()
}

# The list a merge writes: the PC's own when sync took secret items out of it (their positions: the spec's indexes and
# the places of its flags) and, without them, it is the repo's list, so install keeps the PC's key; else the repo's list.
function Resolve-SecretList($PcList, $RepoList, $Spec) {
    if (($Spec.index.Count + $Spec.flags.Count) -eq 0 -or $PcList -isnot [System.Collections.IList]) { return $RepoList }
    $secretPositions = @($Spec.index) + @($Spec.flags | ForEach-Object { Find-SecretFlagPosition $PcList $_ })
    $rest = @(for ($position = 0; $position -lt $PcList.Count; $position++) { if ($position -notin $secretPositions) { $PcList[$position] } })
    $sameAsRepo = (ConvertTo-Json -InputObject $rest -Compress -Depth 50) -ceq (ConvertTo-Json -InputObject @($RepoList) -Compress -Depth 50)
    if ($sameAsRepo) { return $PcList }
    # the PC may hold its key as a reference ({env:NAME}): leave out every occurrence of the flags on both sides
    $restWithoutFlags = Get-ListWithoutFlag $rest $Spec.flags
    $repoWithoutFlags = Get-ListWithoutFlag @($RepoList) $Spec.flags
    if ((ConvertTo-Json -InputObject $restWithoutFlags -Compress -Depth 50) -ceq (ConvertTo-Json -InputObject $repoWithoutFlags -Compress -Depth 50)) { return $PcList }
    return $RepoList
}

# A list without the pairs and --flag=value items of the given flags, whatever their value.
function Get-ListWithoutFlag($List, $Flags) {
    $positions = @($Flags | ForEach-Object { Find-SecretFlagPosition $List $_ -AnyValue })
    return @(for ($position = 0; $position -lt $List.Count; $position++) { if ($position -notin $positions) { $List[$position] } })
}

# The flag a meta file's secretListFlags map records for a dotted path ('' for none, or an old meta).
function Get-SecretListFlag($Meta, [string]$DottedPath) {
    if ($Meta['secretListFlags'] -isnot [System.Collections.IDictionary] -or -not $Meta['secretListFlags'].Contains($DottedPath)) { return '' }
    return "$($Meta['secretListFlags'][$DottedPath])"
}

# True when the dotted path (mcpServers.x.headers.Authorization, mcpServers.x.args.2) names a value in a parsed config;
# a list item path with a recorded flag counts as set when the list holds that flag with its value, wherever it stands.
# A flag also counts as set when the list holds more occurrences of it (any non-flag value, a reference too) than the
# repo copy of the config ($RepoConfig) does: the PC's own setting, not the repo's.
function Test-ConfigPathSet($Config, [string]$DottedPath, [string]$Flag = '', $RepoConfig = $null) {
    $parts = @($DottedPath -split '\.')
    $lastIsIndex = $parts.Count -gt 1 -and $parts[-1] -match '^\d+$'
    $walk = if ($Flag -and $lastIsIndex) { $parts | Select-Object -SkipLast 1 } else { $parts }
    $found = Get-ConfigNode $Config $walk
    if (-not $found.found) { return $false }
    if (-not ($Flag -and $lastIsIndex)) { return $true }
    $node = $found.node
    if ($node -isnot [System.Collections.IList]) { return $false }
    if (@(Find-SecretFlagPosition $node $Flag).Count -gt 0) { return $true }
    $repoFound = Get-ConfigNode $RepoConfig $walk
    $repoList = if ($repoFound.found -and $repoFound.node -is [System.Collections.IList]) { $repoFound.node } else { @() }
    return @(Find-SecretFlagPosition $node $Flag -AnyValue).Count -gt @(Find-SecretFlagPosition $repoList $Flag -AnyValue).Count
}

# The node a list of path parts reaches in a parsed config: @{ found; node }.
function Get-ConfigNode($Config, $Parts) {
    $node = $Config
    foreach ($part in @($Parts)) {
        $index = 0
        if ($node -is [System.Collections.IDictionary] -and $node.Contains($part)) { $node = $node[$part] }
        elseif ($node -is [System.Collections.IList] -and [int]::TryParse($part, [ref]$index) -and $index -lt $node.Count) { $node = $node[$index] }
        else { return @{ found = $false; node = $null } }
    }
    return @{ found = $true; node = $node }
}

function Merge-UniqueList($Existing, $Incoming) {
    $list = [System.Collections.Generic.List[object]]::new()
    foreach ($item in @($Existing) + @($Incoming)) { if ($null -ne $item -and -not $list.Contains($item)) { $list.Add($item) } }
    return , $list
}

# True when a value is set in the given env map (a config's env block), in this process, or for the user or machine.
function Test-EnvValueSet([string]$Name, $Environment = $null) {
    if ($Environment -is [System.Collections.IDictionary] -and $Environment.Contains($Name) -and "$($Environment[$Name])") { return $true }
    foreach ($scope in @('Process', 'User', 'Machine')) {
        if ([Environment]::GetEnvironmentVariable($Name, $scope)) { return $true }
    }
    return $false
}

# A live native config file: its text, the parsed document ($null when missing or empty) and that document as JSON
# before any merge changes it. A file that is not plain JSON (comments, a trailing comma) is reported and $null is
# returned: PowerShell would read it and drop the comments on the rewrite.
function Read-LiveJson([string]$Path, [string]$Label) {
    $live = [ordered]@{ text = ''; document = [ordered]@{}; json = '' }
    if (-not (Test-Path -LiteralPath $Path)) { return $live }
    $live.text = Get-Content -LiteralPath $Path -Raw
    if (-not "$($live.text)".Trim()) { $live.text = ''; return $live }
    try { $live.document = ConvertFrom-JsonText $live.text -Strict }
    catch {
        $Issues.Add("$Label on this PC is not plain JSON (comments or a trailing comma?), so it was left alone: remove the comments or the trailing comma from $Path (a rewrite would lose them) and run install.ps1 -Clients $ClientId again")
        return $null
    }
    $live.json = $live.document | ConvertTo-Json -Depth 50
    return $live
}

# Writes a merged native config (after a backup) unless it equals what the PC has.
function Save-MergedJson([string]$Path, $Live, $Merged, [string]$Label) {
    $mergedJson = $Merged | ConvertTo-Json -Depth 50
    if ($Live.text -and $Live.json -ceq $mergedJson) { Write-Output "unchanged: $Label"; return }
    Backup-File $Path
    if (-not $DryRun) { Write-Utf8LfFile $Path ($mergedJson + "`n") }
    $state = if ($Live.text) { 'merged' } else { 'created' }
    $Counts[$state]++
    Write-Change $state $Label
}

# True when this client's part of the run changed something: a file written or merged, or a program installed.
function Test-ClientChanged {
    return ($Counts.created + $Counts.replaced + $Counts.merged) -gt 0 -or $script:ProgramChanged
}

# --- toolkit

function Install-Toolkit([string]$SetupScript, [string[]]$ToolIds, [string]$RuntimeVersion) {
    Write-Output '--- toolkit (setup.ps1)'
    Assert-NotTestInstall 'the toolkit step'
    if (-not (Test-Path -LiteralPath $SetupScript)) { $Issues.Add('toolkit: setup.ps1 not in the repo'); return }
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $SetupScript, '-Only', ($ToolIds -join ','), '-RuntimeVersion', $RuntimeVersion)
    if ($DryRun) { $arguments += '-DryRun' }
    $PSNativeCommandUseErrorActionPreference = $false
    # setup.ps1 ends with a "toolkit changed" line when it installed programs or changed PATH or a shell profile.
    & pwsh @arguments | ForEach-Object {
        if ($_ -match '^toolkit changed:') { $script:ProgramChanged = $true }
        $_
    }
    if ($LASTEXITCODE -ne 0) { $Issues.Add("toolkit: setup.ps1 exited with $LASTEXITCODE (see its output above)") }
    # New installs changed the registry PATH; this process keeps its old PATH unless refreshed (keeping its own entries).
    Add-RegistryPathToSession
}

# True when gh is signed in and git has a credential helper (what `gh auth login` then `gh auth setup-git` leave), so
# the closing "steps only you can do" does not ask for it again. Tests never ask the real gh.
function Test-GitHubLoginDone {
    if ($env:AGENTS_INSTALL_TEST -eq '1') { return $false }
    if (-not ((Get-Command gh -ErrorAction SilentlyContinue) -and (Get-Command git -ErrorAction SilentlyContinue))) { return $false }
    $PSNativeCommandUseErrorActionPreference = $false
    gh auth status 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { return $false }
    $helpers = @(git config --get-all 'credential.helper') + @(git config --get-all 'credential.https://github.com.helper')
    return @($helpers | Where-Object { $_ }).Count -gt 0
}

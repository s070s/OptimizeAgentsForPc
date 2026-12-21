# Uninstaller functions, dot-sourced by uninstall.ps1 after installer/common.ps1 (the caller's strict mode and error
# preference apply). Besides the state common.ps1 describes they read the caller's $ChangedItems (what the PC changed
# and so stayed, per client), $RemoveChangedValues (true: those go too), $KeepMcpServers (true: the repo's MCP server
# entries stay in the configs, -KeepMcpServers), $RemovedFiles (every file this run removed)
# $RemovedFolders (every folder this run removed: its path -> the files that were in it), $TouchedConfigFiles
# (every config file this run rewrote), $BackupRoot (this run's backup folder), $BackedUpCount (files copied there) and $BackupFailures (files
# whose copy failed, which therefore stay).
#
# Client interface (more steps of clients/<client>/install.ps1, run through Invoke-ClientStep):
#   Get-ClientApp         the client's programs: [ordered]@{ kind = desktop|cli; name; package (winget id); command;
#                         npm (global npm package, optional); nativeFiles (~/ paths, optional); processes (names) }
#   Get-ClientConfigFile  the native config files in the config dir (relative paths) that the health check reads
#   Clear-ClientConfig    take the repo's part out of the native config ($ClientTree holds the rendered repo copy)
#   Clear-ClientAppLink   files the installer added beside a program, removed before the program (optional)

# SHFileOperation: FO_DELETE with FOF_SILENT, FOF_NOCONFIRMATION, FOF_ALLOWUNDO (the Recycle Bin), FOF_NOCONFIRMMKDIR
# and FOF_NOERRORUI, so no dialog opens; FOF_WANTNUKEWARNING asks first when an item cannot go to the Recycle Bin (too
# big for it, a drive without one) and would be deleted for good: a No keeps it, reported as an issue.
$RecycleDeleteFunction = 3
$RecycleFlags = 0x0004 -bor 0x0010 -bor 0x0040 -bor 0x0200 -bor 0x0400 -bor 0x4000
# The Recycle Bin takes no path longer than MAX_PATH.
$RecyclePathLimit = 259
# Tests: with AGENTS_INSTALL_TEST=1 removed paths move into this folder instead of the Recycle Bin.
$TestTrashVariable = 'AGENTS_UNINSTALL_TRASH_DIR'
# Tests: the Recycle Bin size limit in MB that stands in for the registry's (not set: unknown, the shell decides).
$TestRecycleCapacityVariable = 'AGENTS_TEST_RECYCLE_CAPACITY_MB'
# Why a path did not go to the Recycle Bin, by path (Move-ToRecycleBin fills it, Move-PathToBin reads it).
$script:RecycleRefusal = @{}
# The backup names install.ps1 writes (<file>.bak-<yyyyMMdd-HHmmss-fff>-<pid>; older runs left out the last part).
$BackupNamePattern = '\.bak-\d{8}-\d{6}(-\d{3}-\d+)?$'
# How long a client's `<command> --version` may take in the health check.
$CommandStartTimeoutMs = 60000

# Add-Type cannot redefine a type: a pwsh session that loaded an older remove.ps1 (without GetVolumeName) gets the new
# type under another name.
$RecycleBinTypeName = 'RecycleBin'
if (('TailorAgents.RecycleBin' -as [type]) -and -not [TailorAgents.RecycleBin].GetMethod('GetVolumeName')) { $RecycleBinTypeName = 'RecycleBin2' }
if (-not (('TailorAgents.' + $RecycleBinTypeName) -as [type])) {
    Add-Type -Namespace TailorAgents -Name $RecycleBinTypeName -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct FileOperation {
    public IntPtr Window;
    public uint Function;
    public string From;
    public string To;
    public ushort Flags;
    [MarshalAs(UnmanagedType.Bool)] public bool AnyOperationsAborted;
    public IntPtr NameMappings;
    public string ProgressTitle;
}
[DllImport("shell32.dll", CharSet = CharSet.Unicode)]
public static extern int SHFileOperation(ref FileOperation operation);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
private static extern bool GetVolumePathName(string fileName, System.Text.StringBuilder volumePathName, uint bufferLength);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
private static extern bool GetVolumeNameForVolumeMountPoint(string mountPoint, System.Text.StringBuilder volumeName, uint bufferLength);
// The \\?\Volume{guid}\ name of the volume a path lies on; null when Windows does not say.
public static string GetVolumeName(string path) {
    var mountPoint = new System.Text.StringBuilder(1024);
    if (!GetVolumePathName(path, mountPoint, 1024)) return null;
    var volumeName = new System.Text.StringBuilder(1024);
    if (!GetVolumeNameForVolumeMountPoint(mountPoint.ToString(), volumeName, 1024)) return null;
    return volumeName.ToString();
}
'@
}
$RecycleBinType = ('TailorAgents.' + $RecycleBinTypeName) -as [type]

# --- Recycle Bin

# The Recycle Bin size limit in MB of the volume a path lies on; 0 when that drive has no bin (a network or removable
# drive, or a bin turned off for it: the shell would delete for good); $null when it is not known (the shell decides then).
function Get-RecycleCapacityMb([string]$Path) {
    if ($env:AGENTS_INSTALL_TEST -eq '1') {
        $standIn = [Environment]::GetEnvironmentVariable($TestRecycleCapacityVariable)
        if ($standIn) { return [long]$standIn }
        return $null
    }
    $root = [IO.Path]::GetPathRoot($Path)
    if ($root.StartsWith('\')) { return 0 }
    if ([IO.DriveInfo]::new($root).DriveType -in @([IO.DriveType]::Network, [IO.DriveType]::Removable)) { return 0 }
    $volumeName = $RecycleBinType::GetVolumeName($Path)
    if (-not $volumeName -or $volumeName -notmatch 'Volume(\{[0-9a-fA-F-]+\})') { return $null }
    $keyPath = "HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$($Matches[1])"
    if ([Microsoft.Win32.Registry]::GetValue($keyPath, 'NukeOnDelete', 0) -eq 1) { return 0 }
    $limit = [Microsoft.Win32.Registry]::GetValue($keyPath, 'MaxCapacity', $null)
    if ($null -eq $limit) { return $null }
    return [long]$limit
}

# The size of a file, or of every file below a folder, in bytes.
function Get-PathSize([string]$Path) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) { return [IO.FileInfo]::new($Path).Length }
    $options = [IO.EnumerationOptions]::new()
    $options.RecurseSubdirectories = $true
    $options.IgnoreInaccessible = $true
    $options.AttributesToSkip = [IO.FileAttributes]0
    $total = [long]0
    foreach ($file in [IO.DirectoryInfo]::new($Path).EnumerateFiles('*', $options)) { $total += $file.Length }
    return $total
}

# True when the path is larger than the Recycle Bin limit of its volume (the shell would delete it for good, not move
# it); the reason goes into $RecycleRefusal.
function Test-ExceedsRecycleBin([string]$Path) {
    $capacityMb = Get-RecycleCapacityMb $Path
    if ($null -eq $capacityMb) { return $false }
    if ($capacityMb -eq 0) {
        $script:RecycleRefusal[$Path] = "$Path cannot go to the Recycle Bin (it is turned off for that drive, or the drive has none): delete it by hand"
        return $true
    }
    $sizeMb = [Math]::Ceiling((Get-PathSize $Path) / 1MB)
    if ($sizeMb -le $capacityMb) { return $false }
    $script:RecycleRefusal[$Path] = "$Path is larger than the Recycle Bin ($sizeMb MB > $capacityMb MB): raise the Recycle Bin size of that drive, or delete it by hand, then run uninstall.ps1 again"
    return $true
}

# Moves files and folders to the Recycle Bin (tests: into the trash folder); returns the paths that are still there.
# Only full paths are taken: the shell would read a relative one against the current folder. A path the bin cannot
# take is not handed to the shell in a non-interactive run (its question would wait on a screen nobody watches);
# $RecycleRefusal says why a path stayed. In a console the shell's own question (delete for good?) is the last safety net.
function Move-ToRecycleBin([string[]]$Paths) {
    $existing = @($Paths | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique)
    if ($existing.Count -eq 0 -or $DryRun) { return @() }
    foreach ($path in $existing) { if (-not [IO.Path]::IsPathFullyQualified($path)) { throw "not a full path: $path" } }
    # the test trash folder takes any length
    $limit = if ($env:AGENTS_INSTALL_TEST -eq '1') { [int]::MaxValue } else { $RecyclePathLimit }
    $tooLong = @($existing | Where-Object { $_.Length -gt $limit })
    foreach ($path in $tooLong) { $script:RecycleRefusal[$path] = "$path is too long for the Recycle Bin (over $RecyclePathLimit characters): move or delete it by hand" }
    $fitting = @($existing | Where-Object { $_.Length -le $limit })
    $tooBig = @()
    if (-not (Test-InteractiveConsole)) {
        $tooBig = @($fitting | Where-Object { Test-ExceedsRecycleBin $_ })
        $fitting = @($fitting | Where-Object { $_ -notin $tooBig })
    }
    if ($env:AGENTS_INSTALL_TEST -eq '1') { return @(@(Move-ToTestTrash $fitting) + $tooBig + $tooLong) }
    if ($fitting.Count -gt 0) {
        $operation = [Activator]::CreateInstance($RecycleBinType.GetNestedType('FileOperation'))
        $operation.Function = $RecycleDeleteFunction
        # a list of paths, each ending in a NUL, and one more NUL at the end (the marshaller adds that one)
        $operation.From = ($fitting -join "`0") + "`0"
        $operation.Flags = $RecycleFlags
        $code = $RecycleBinType::SHFileOperation([ref]$operation)
        foreach ($path in @($fitting | Where-Object { Test-Path -LiteralPath $_ })) {
            $script:RecycleRefusal[$path] = if ($operation.AnyOperationsAborted) { "$path stayed: the delete was declined (a No to Windows' question about deleting for good) or stopped; run uninstall.ps1 again and answer Yes, or delete it by hand" }
            elseif ($code -ne 0) { "$path could not go to the Recycle Bin (Windows error code 0x$($code.ToString('X')): in use, or locked); close the program using it and run uninstall.ps1 again" }
            else { "$path could not go to the Recycle Bin (in use?); close the program using it and run uninstall.ps1 again" }
        }
    }
    return @(@($fitting | Where-Object { Test-Path -LiteralPath $_ }) + $tooBig + $tooLong)
}

function Move-ToTestTrash([string[]]$Paths) {
    $trash = [Environment]::GetEnvironmentVariable($TestTrashVariable)
    if (-not $trash) { throw "AGENTS_INSTALL_TEST=1 needs $TestTrashVariable, so nothing goes to the real Recycle Bin" }
    New-Item -ItemType Directory -Force $trash | Out-Null
    $left = [System.Collections.Generic.List[string]]::new()
    foreach ($path in $Paths) {
        $target = Join-Path $trash "$([guid]::NewGuid().ToString('N'))-$(Split-Path -Leaf $path)"
        try { Move-Item -LiteralPath $path -Destination $target -Force -ErrorAction Stop }
        catch { $left.Add($path) }
    }
    return @($left)
}

# Removes paths to the Recycle Bin and says so per path; the ones that stayed are an issue. $RemovedFiles collects
# every file that went (a folder counts with each file below it), $RemovedFolders each removed folder with its files.
function Move-PathToBin([string[]]$Paths, [string]$Root, [string]$What) {
    $existing = @($Paths | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
    if ($existing.Count -eq 0) { return }
    $filesOf = @{}
    $folders = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($path in $existing) {
        if (Test-Path -LiteralPath $path -PathType Leaf) { $filesOf[$path] = @(Get-FullPath $path); continue }
        [void]$folders.Add($path)
        $filesOf[$path] = @(Get-ChildItem -LiteralPath $path -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
    }
    $script:RecycleRefusal = @{}
    $left = @(Move-ToRecycleBin $existing)
    foreach ($path in $existing) {
        $label = if ($Root -and (Test-PathInside $path $Root)) { [IO.Path]::GetRelativePath($Root, $path) } else { $path }
        if ($path -in $left) {
            $reason = if ($script:RecycleRefusal.ContainsKey($path)) { $script:RecycleRefusal[$path] } else { "$path could not go to the Recycle Bin (in use?); close the program using it and run uninstall.ps1 again" }
            $Issues.Add("$What`: $reason")
        }
        else { Write-Change 'removed' $label }
        # a path that is gone (a dry run counts as gone) took every file with it; one that stayed is checked file by file
        $gone = $DryRun -or -not (Test-Path -LiteralPath $path)
        $removedHere = @($filesOf[$path] | Where-Object { $gone -or -not (Test-Path -LiteralPath $_) })
        foreach ($file in $removedHere) { $RemovedFiles.Add($file) }
        if ($gone -and $folders.Contains($path)) { $RemovedFolders[(Get-FullPath $path)] = $removedHere }
    }
}

# The folders the removed files were in, when nothing is left in them, up to (not including) the root.
function Clear-EmptyFolder([string[]]$FilePaths, [string]$Root) {
    if ($DryRun) { return }
    $folders = @($FilePaths | ForEach-Object { Split-Path -Parent $_ } | Select-Object -Unique | Sort-Object Length -Descending)
    foreach ($folder in $folders) {
        $current = $folder
        while ($current -and (Test-PathInside $current $Root) -and -not ((Get-FullPath $current) -ieq (Get-FullPath $Root))) {
            if (-not (Test-Path -LiteralPath $current)) { $current = Split-Path -Parent $current; continue }
            if (@(Get-ChildItem -LiteralPath $current -Force).Count -gt 0) { break }
            Remove-Item -LiteralPath $current -Force
            $current = Split-Path -Parent $current
        }
    }
}

# A copy of a config file about to be rewritten goes to the Recycle Bin first, so the old version can be restored.
function Save-OldCopy([string]$Path) {
    if ($DryRun -or -not (Test-Path -LiteralPath $Path)) { return }
    $copy = "$Path.before-uninstall-$Timestamp"
    Copy-Item -LiteralPath $Path -Destination $copy -Force
    $left = @(Move-ToRecycleBin @($copy))
    if ($left.Count -gt 0) { $Issues.Add("the old copy of $Path could not go to the Recycle Bin; it stays as $copy") }
}

# Copies files into this run's backup folder ($BackupRoot\<Label>\<path below $Root>) before they go, so what was
# edited by hand outlives the Recycle Bin (a dry run copies nothing). A file whose copy failed is an issue and joins
# $BackupFailures, and the caller keeps it. Prints one line per file, so it returns nothing.
function Save-BackupCopy([string[]]$Paths, [string]$Root, [string]$Label) {
    foreach ($path in @($Paths | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) })) {
        $relativePath = if (Test-PathInside $path $Root) { [IO.Path]::GetRelativePath($Root, $path) } else { Split-Path -Leaf $path }
        $backupLabel = Join-Path $Label $relativePath
        $target = Join-Path $BackupRoot $backupLabel
        if (-not $DryRun) {
            try {
                [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target))
                Copy-Item -LiteralPath $path -Destination $target -Force
            }
            catch {
                $Issues.Add("$path could not be backed up to $target, so it stayed: $($_.Exception.Message)")
                [void]$BackupFailures.Add($path)
                continue
            }
        }
        Write-Change 'backed up' $backupLabel
        $script:BackedUpCount++
    }
}

# --- repo files

# The repo files a folder's repo-files.json lists that are still there: same (as installed) and changed (on this PC).
function Get-InstalledRepoFile([string]$TargetDir) {
    $result = [ordered]@{ same = [System.Collections.Generic.List[string]]::new(); changed = [System.Collections.Generic.List[string]]::new() }
    $record = Read-JsonFile (Join-Path $TargetDir $OwnManifestName)
    if ($record -isnot [System.Collections.IDictionary]) { return $result }
    foreach ($relativePath in @($record.Keys)) {
        $fullPath = Join-Path $TargetDir $relativePath
        # a record that names a path outside its folder is not followed
        if (-not (Test-PathInside $fullPath $TargetDir) -or -not (Test-Path -LiteralPath $fullPath -PathType Leaf)) { continue }
        $hash = (Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash
        if ($hash -eq $record[$relativePath]) { $result.same.Add($fullPath) } else { $result.changed.Add($fullPath) }
    }
    return $result
}

# True when the client's set-up is on this PC: a repo-files.json in its config dir.
function Test-ClientSetup($Manifest) {
    return Test-Path -LiteralPath (Join-Path (Get-ClientConfigDir $Manifest) $OwnManifestName)
}

# install.ps1's backups (*.bak-<timestamp>) below a folder.
function Find-BackupFile([string]$Root) {
    if (-not (Test-Path -LiteralPath $Root)) { return @() }
    return @(Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $BackupNamePattern } | ForEach-Object { $_.FullName })
}

# --- config: the repo's part out

# One step of Select-NonRepoValue: the value left (when not removed whole) and the paths the PC changed.
function Get-Reduction($Value, [bool]$Removed, $Changed) {
    return [ordered]@{ value = $Value; removed = $Removed; changed = @($Changed | Where-Object { $_ }) }
}

function ConvertTo-CompactJson($Value) {
    return ConvertTo-Json -InputObject $Value -Depth 50 -Compress
}

# What the repo copy ($Incoming) put into the live value goes: a value equal to the repo's, the repo's items of a list
# and, in objects, key by key. A value the PC changed stays (its path is reported) unless $RemoveChangedValues. An
# object that is not a map of independent entries ($MapPaths, and the top level) stays whole when the PC changed any
# part of it: statusLine with the PC's own command keeps its type too.
function Select-NonRepoValue($Live, $Incoming, [string]$Path, [string[]]$MapPaths) {
    if ($Incoming -is [System.Collections.IDictionary] -and $Live -is [System.Collections.IDictionary]) {
        return Select-NonRepoDictionary $Live $Incoming $Path $MapPaths
    }
    if ($Incoming -is [System.Collections.IList] -and $Live -is [System.Collections.IList]) {
        $repoItems = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($item in $Incoming) { [void]$repoItems.Add((ConvertTo-CompactJson $item)) }
        $kept = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Live) { if (-not $repoItems.Contains((ConvertTo-CompactJson $item))) { $kept.Add($item) } }
        if ($kept.Count -eq 0) { return Get-Reduction $null $true @() }
        return Get-Reduction $kept.ToArray() $false @()
    }
    if ((ConvertTo-CompactJson $Live) -ceq (ConvertTo-CompactJson $Incoming) -or $RemoveChangedValues) { return Get-Reduction $null $true @() }
    return Get-Reduction $Live $false @($Path)
}

function Select-NonRepoDictionary($Live, $Incoming, [string]$Path, [string[]]$MapPaths) {
    $isMap = $Path -eq '' -or $Path -in $MapPaths
    $reductions = [ordered]@{}
    $changed = [System.Collections.Generic.List[string]]::new()
    foreach ($key in @($Incoming.Keys)) {
        if (-not $Live.Contains($key)) { continue }
        $childPath = if ($Path) { "$Path.$key" } else { "$key" }
        $reduction = Select-NonRepoValue $Live[$key] $Incoming[$key] $childPath $MapPaths
        $reductions[$key] = $reduction
        foreach ($item in $reduction.changed) { $changed.Add($item) }
    }
    if (-not $isMap -and $changed.Count -gt 0) { return Get-Reduction $Live $false $changed }
    $result = Merge-Dictionary $Live ([ordered]@{})
    foreach ($key in @($reductions.Keys)) {
        if ($reductions[$key].removed) { $result.Remove($key) } else { $result[$key] = $reductions[$key].value }
    }
    if ($result.Count -eq 0) { return Get-Reduction $null $true $changed }
    return Get-Reduction $result $false $changed
}

# Named entries the repo defines whole (MCP servers, agents): an entry goes whole, the PC's own keys of it ($PcKeys:
# tokens, its model, its disabled choice) with it, unless the PC changed one of the repo's keys (then it stays and is
# reported, or goes with $RemoveChangedValues). Returns the names that went; $Live is changed in place.
function Clear-RepoEntry($Live, $Incoming, [string]$Path, [string[]]$PcKeys = @()) {
    $removed = [System.Collections.Generic.List[string]]::new()
    if ($Live -isnot [System.Collections.IDictionary] -or $Incoming -isnot [System.Collections.IDictionary]) { return , $removed }
    foreach ($name in @($Incoming.Keys)) {
        if (-not $Live.Contains($name)) { continue }
        $liveEntry = $Live[$name]
        $repoEntry = $Incoming[$name]
        $changedKeys = @(if ($liveEntry -is [System.Collections.IDictionary] -and $repoEntry -is [System.Collections.IDictionary]) {
                foreach ($key in @($repoEntry.Keys | Where-Object { $_ -notin $PcKeys })) {
                    # indexed, not taken from an if-expression, which would unroll a one-item list
                    $liveValue = $null
                    if ($liveEntry.Contains($key)) { $liveValue = $liveEntry[$key] }
                    if ((ConvertTo-CompactJson $liveValue) -cne (ConvertTo-CompactJson $repoEntry[$key])) { $key }
                }
            }
            elseif ((ConvertTo-CompactJson $liveEntry) -cne (ConvertTo-CompactJson $repoEntry)) { '' })
        if ($changedKeys.Count -gt 0 -and -not $RemoveChangedValues) {
            foreach ($key in $changedKeys) { $ChangedItems.Add("$Path.$name$(if ($key) { ".$key" })") }
            continue
        }
        $Live.Remove($name)
        $removed.Add($name)
    }
    return , $removed
}

# A native JSON config as it is on this PC ($null when it is not plain JSON: reported, left alone).
function Read-ConfigJson([string]$Path, [string]$Label) {
    $live = [ordered]@{ text = ''; document = [ordered]@{}; json = '' }
    if (-not (Test-Path -LiteralPath $Path)) { return $live }
    $live.text = Get-Content -LiteralPath $Path -Raw
    if (-not "$($live.text)".Trim()) { $live.text = ''; return $live }
    try { $live.document = ConvertFrom-JsonText $live.text -Strict }
    catch {
        $Issues.Add("$Label on this PC is not plain JSON (comments or a trailing comma?), so it was left alone: take the repo's keys out by hand")
        return $null
    }
    if ($live.document -isnot [System.Collections.IDictionary]) {
        $Issues.Add("$Label on this PC is not a JSON object, so it was left alone")
        return $null
    }
    $live.json = $live.document | ConvertTo-Json -Depth 50
    return $live
}

# Writes the reduced config (its old copy to the Recycle Bin first); a config left empty goes whole.
function Save-ReducedJson([string]$Path, $Live, $Document, [string]$Label) {
    if (-not $Live.text) { return }
    if ($null -eq $Document -or $Document.Count -eq 0) {
        Move-PathToBin @($Path) (Split-Path -Parent $Path) $Label
        return
    }
    $json = $Document | ConvertTo-Json -Depth 50
    if ($Live.json -ceq $json) { Write-Output "unchanged: $Label (none of the repo's keys left)"; return }
    Save-OldCopy $Path
    if (-not $DryRun) { Write-Utf8LfFile $Path ($json + "`n") }
    $TouchedConfigFiles.Add($Path)
    Write-Change 'reduced' $Label
}

# A file of this PC's shared state rewritten without the removed entries: its old copy to the Recycle Bin, no backup.
function Save-RewrittenFile([string]$Path, [string]$Text) {
    # Write-Utf8LfFile writes LF ends, so a file with CRLF ends counts as unchanged when only the ends differ
    $lfText = $Text -replace "`r`n", "`n"
    if ((Test-Path -LiteralPath $Path) -and ([IO.File]::ReadAllText($Path) -replace "`r`n", "`n") -ceq $lfText) { return }
    Save-OldCopy $Path
    if (-not $DryRun) { Write-Utf8LfFile $Path $Text }
    Write-Change 'reduced' $Path
}

# The usual case of Clear-ClientConfig: one JSON file; $Prepare may take out what needs its own rule first (it
# gets and returns the document); $MapPaths as Select-NonRepoValue reads them.
function Clear-RepoJson([string]$Path, [string]$Label, $Incoming, [string[]]$MapPaths = @(), [scriptblock]$Prepare = $null) {
    $live = Read-ConfigJson $Path $Label
    if (-not $live -or -not $live.text) { return }
    $document = Merge-Dictionary $live.document ([ordered]@{})
    if ($Prepare) { $document = & $Prepare $document }
    $repoCopy = if ($Incoming -is [System.Collections.IDictionary]) { $Incoming } else { [ordered]@{} }
    $reduction = Select-NonRepoValue $document $repoCopy '' $MapPaths
    foreach ($changedPath in $reduction.changed) { $ChangedItems.Add("$Label`: $changedPath") }
    $result = if ($reduction.removed) { [ordered]@{} } else { $reduction.value }
    Save-ReducedJson -Path $Path -Live $live -Document $result -Label $Label
}

# A file install.ps1 generated for this PC (pc-profile.json, rules/machine.md, a hook file): it goes. -Backup copies it
# into the backup folder first (a hook file the user may have added hooks to); one whose copy failed stays.
function Clear-GeneratedFile([string]$RelativePath, [switch]$Backup) {
    $path = Join-Path $ConfigDir $RelativePath.Replace('/', '\')
    if ($Backup) {
        Save-BackupCopy @($path) $ConfigDir $ClientId
        if ($BackupFailures.Contains($path)) { return }
    }
    Move-PathToBin @($path) $ConfigDir $RelativePath
    Clear-EmptyFolder @($path) $ConfigDir
}

# --- health check

# Runs `<command> --version` (at most a minute); $true when it ends with exit code 0, $null when not on PATH (tests:
# also when it is not inside the scratch home, so no real program of this PC runs).
function Test-CommandStart([string]$Command) {
    $application = Get-Command $Command -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $application) { return $null }
    if ($env:AGENTS_INSTALL_TEST -eq '1' -and -not (Test-PathInside $application.Source $HOME)) { return $null }
    $startInfo = [Diagnostics.ProcessStartInfo]::new($application.Source, '--version')
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.CreateNoWindow = $true
    try {
        $process = [Diagnostics.Process]::Start($startInfo)
        $null = $process.StandardOutput.ReadToEndAsync()
        $null = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($CommandStartTimeoutMs)) {
            $process.Kill($true)
            return $false
        }
        return $process.ExitCode -eq 0
    }
    catch { return $false }
}

# The forms a file path takes inside config text: forward and back slashes, and JSON-escaped back slashes.
function Get-PathForm([string]$Path) {
    $forward = $Path.Replace('\', '/')
    return @($forward, $Path.Replace('/', '\'), $Path.Replace('/', '\').Replace('\', '\\'))
}

# The files among $Candidates that a native config file of the client still names (a full path in any slash form, or a
# path relative to the config dir that has a folder in it, as Codex's config_file = "agents/x.toml"): a value the PC
# changed keeps an agent or a hook, and the files it names must stay with it.
function Get-StillNamedFile([string]$ConfigRoot, [string[]]$ConfigFiles, [string[]]$Candidates) {
    $texts = @(foreach ($relativePath in $ConfigFiles) {
            $path = Join-Path $ConfigRoot $relativePath
            if (Test-Path -LiteralPath $path -PathType Leaf) { [IO.File]::ReadAllText($path) }
        })
    if ($texts.Count -eq 0) { return @() }
    return @(foreach ($candidate in @($Candidates | Where-Object { $_ })) {
            $forms = @(Get-PathForm $candidate)
            $relative = [IO.Path]::GetRelativePath($ConfigRoot, $candidate)
            if ((Test-PathInside $candidate $ConfigRoot) -and $relative.Contains('\')) { $forms += @(Get-PathForm $relative) }
            foreach ($text in $texts) {
                $named = @($forms | Where-Object { $text.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
                if ($named.Count -gt 0) { $candidate; break }
            }
        })
}

# What this run removed, ready for the config check (built once per run, not per client): the files that went one by
# one with the forms of their paths, and each removed folder with its files. A config that names a file below a folder
# names the folder too, so a folder's files are looked at only when a config text names the folder.
function Get-RemovedPathIndex {
    $seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $inFolder = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $folders = [System.Collections.Generic.List[object]]::new()
    foreach ($folder in @($RemovedFolders.Keys)) {
        foreach ($file in $RemovedFolders[$folder]) { [void]$inFolder.Add($file) }
        $folders.Add([ordered]@{ forms = @(Get-PathForm $folder); files = @($RemovedFolders[$folder]) })
    }
    $loose = [System.Collections.Generic.List[object]]::new()
    foreach ($file in $RemovedFiles) {
        if ($inFolder.Contains($file) -or -not $seen.Add($file)) { continue }
        $loose.Add(@(Get-PathForm $file))
    }
    return [ordered]@{ loose = $loose; folders = $folders }
}

# The path forms of the first removed file a config text still names ($null when it names none).
function Find-NamedRemovedFile([string]$Text, $Index) {
    foreach ($forms in $Index.loose) {
        foreach ($form in $forms) { if ($Text.IndexOf($form, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $forms } }
    }
    foreach ($folder in $Index.folders) {
        $folderNamed = @($folder.forms | Where-Object { $Text.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count -gt 0
        if (-not $folderNamed) { continue }
        foreach ($file in $folder.files) {
            $forms = @(Get-PathForm $file)
            foreach ($form in $forms) { if ($Text.IndexOf($form, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $forms } }
        }
    }
    return $null
}

# Issues for a client whose config this run touched or whose files it removed: each native config file still reads,
# and none names a file this run removed ($RemovedIndex comes from Get-RemovedPathIndex).
function Test-ClientConfigHealth([string]$Client, $Manifest, [string[]]$ConfigFiles, $RemovedIndex) {
    $clientConfigDir = Get-ClientConfigDir $Manifest
    foreach ($relativePath in $ConfigFiles) {
        $path = Join-Path $clientConfigDir $relativePath
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        $text = [IO.File]::ReadAllText($path)
        if ($path -in $TouchedConfigFiles -and $path.EndsWith('.json')) {
            try { ConvertFrom-JsonText $text -Strict | Out-Null }
            catch { $Issues.Add("$Client`: $relativePath no longer reads as JSON after the uninstall; restore it from the Recycle Bin") }
        }
        if ($path -in $TouchedConfigFiles -and $path.EndsWith('.toml') -and (Get-Command node -ErrorAction SilentlyContinue)) {
            $PSNativeCommandUseErrorActionPreference = $false
            $check = (& node (Join-Path $RepoDir 'tools\toml-merge.mjs') check $path 2>&1) -join "`n"
            if ($check -notmatch '"valid":true') { $Issues.Add("$Client`: $relativePath no longer reads as TOML after the uninstall; restore it from the Recycle Bin") }
        }
        # Codex's own [hooks.state."<path>"] trust tables may name a removed hooks file; they are harmless records
        $searchText = $text
        if ($path.EndsWith('.toml')) { $searchText = (@($text -split '\r?\n') | Where-Object { -not $_.TrimStart().StartsWith('[hooks.state.') }) -join "`n" }
        $namedForms = Find-NamedRemovedFile $searchText $RemovedIndex
        if ($namedForms) { $Issues.Add("$Client`: $relativePath still names $($namedForms[0]), which this run removed") }
    }
}

# --- PC settings of the toolkit (setup.ps1)

# Takes the lines holding $Marker out of a shell profile (its old copy to the Recycle Bin first).
function Clear-ProfileLine([string]$Path, [string]$Marker) {
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
    # tests: $PROFILE lies in the real Documents folder whatever HOME says
    if ($env:AGENTS_INSTALL_TEST -eq '1' -and -not (Test-PathInside $Path $HOME)) { Write-Output "test: $Path left alone (outside the scratch home)"; return }
    $text = [IO.File]::ReadAllText($Path)
    $lines = @($text -split '(?<=\n)')
    $kept = @($lines | Where-Object { -not $_.Contains($Marker) })
    if ($kept.Count -eq $lines.Count) { return }
    Save-OldCopy $Path
    if (-not $DryRun) { [IO.File]::WriteAllText($Path, ($kept -join ''), [Text.UTF8Encoding]::new($false)) }
    Write-Change 'reduced' "$Path (the $Marker line)"
}

# setup.ps1's PATH repair line serves the hook lines after it, so it goes with the last of them: when no line holding
# one of $HookMarkers is left besides the ones of $RemovedMarker (being removed now; a dry run has not removed them).
function Clear-PathRepairLine([string]$Path, [string]$Marker, [string[]]$HookMarkers, [string]$RemovedMarker) {
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
    $keptLines = @([IO.File]::ReadAllText($Path) -split '\n' | Where-Object { -not $_.Contains($RemovedMarker) })
    $hookLines = @($keptLines | Where-Object { $line = $_; @($HookMarkers | Where-Object { $line.Contains($_) }).Count -gt 0 })
    if ($hookLines.Count -gt 0) { return }
    Clear-ProfileLine $Path $Marker
}

# Takes one folder out of the user PATH, stored as written (REG_EXPAND_SZ, %VAR% entries unexpanded).
function Clear-UserPathEntry([string]$Folder) {
    if ($env:AGENTS_INSTALL_TEST -eq '1') { Write-Output "test: the user PATH is left alone ($Folder)"; return }
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
        $rawPath = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $entries = @($rawPath -split ';' | Where-Object { $_ })
        $kept = @($entries | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ine $Folder.TrimEnd('\') })
        if ($kept.Count -eq $entries.Count) { return }
        if (-not $DryRun) { $key.SetValue('Path', ($kept -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString) }
    }
    finally { $key.Dispose() }
    # setting (here: removing) a variable broadcasts the settings change that running programs listen for
    if (-not $DryRun) { [Environment]::SetEnvironmentVariable('AGENTS_PATH_REFRESH', $null, 'User') }
    Write-Change 'removed' "$Folder from the user PATH"
}

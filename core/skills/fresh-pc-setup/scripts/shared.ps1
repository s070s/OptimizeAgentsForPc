# Dot-sourced by setup.ps1, install.ps1 and sync.ps1 (the caller's strict mode and error preference apply).
{{agents:fresh-pc-setup-shared-ps1-1}}
# The session's PATH entries followed by the registry entries it lacks (each entry once, case and a trailing
# backslash ignored): new installs become visible, and entries only this session has keep their place.
function Join-PathList {
    param([string]$SessionPath, [string]$RegistryPath)
    $entries = [System.Collections.Generic.List[string]]::new()
    $seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in @($SessionPath -split ';') + @($RegistryPath -split ';')) {
        $trimmed = $entry.Trim()
        if (-not $trimmed) { continue }
        if ($seen.Add($trimmed.TrimEnd('\'))) { $entries.Add($trimmed) }
    }
    return $entries -join ';'
}

# Installs change the registry PATH; this process sees the new entries only after this refresh.
function Add-RegistryPathToSession {
    $registryPath = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = Join-PathList -SessionPath $env:Path -RegistryPath $registryPath
}

# True inside an MSIX/packaged app (the Claude desktop app): Windows redirects its %LOCALAPPDATA% writes into the
# package's private copy. Same check as Test-PackagedProcess in installer/common.ps1 (install.ps1 needs it before this
# file is rendered, so the two stay separate); same test switch (AGENTS_INSTALL_TEST=1 plus AGENTS_INSTALL_TEST_PACKAGED=1).
# The Microsoft Store PowerShell has package identity but no write virtualization (its manifest turns it off), so it passes.
function Test-PackagedSetupProcess {
    if ($env:AGENTS_INSTALL_TEST -eq '1' -and [Environment]::GetEnvironmentVariable('AGENTS_INSTALL_TEST_PACKAGED') -eq '1') { return $true }
    if (-not ('OptimizeAgents.PackageProbe' -as [type])) {
        Add-Type -Namespace OptimizeAgents -Name PackageProbe -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
public static extern int GetCurrentPackageFullName(ref uint length, System.Text.StringBuilder name);
'@
    }
    $appModelErrorNoPackage = 15700
    $appModelErrorInsufficientBuffer = 122
    $length = [uint32]0
    $result = [OptimizeAgents.PackageProbe]::GetCurrentPackageFullName([ref]$length, $null)
    if ($result -eq $appModelErrorNoPackage) { return $false }
    if ($result -ne $appModelErrorInsufficientBuffer) { return $true }
    $name = [Text.StringBuilder]::new([int]$length)
    if ([OptimizeAgents.PackageProbe]::GetCurrentPackageFullName([ref]$length, $name) -ne 0) { return $true }
    return $name.ToString() -notmatch '^Microsoft\.PowerShell(Preview)?_[^_]+_[^_]+_[^_]*_8wekyb3d8bbwe$'
}

# Appends one line to a text file. A file whose last line has no line break gets one first, so the new line is not
# glued onto it; $NewLine ends the line (LF for files POSIX shells read, such as ~/.bashrc).
function Add-FileLine {
    param([string]$Path, [string]$Line, [string]$NewLine = "`n")
    $existing = if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path) } else { '' }
    $separator = if ($existing -and -not $existing.EndsWith("`n")) { $NewLine } else { '' }
    New-Item -ItemType Directory -Force (Split-Path -Parent $Path) | Out-Null
    [IO.File]::AppendAllText($Path, "$separator$Line$NewLine", [Text.UTF8Encoding]::new($false))
}

# Replaces the first line that is $OldLine (leading and trailing blanks aside) with $Line, keeping its indent and ending.
function Edit-FileLine {
    param([string]$Path, [string]$OldLine, [string]$Line)
    $fileLines = @([IO.File]::ReadAllText($Path) -split '(?<=\n)')
    for ($index = 0; $index -lt $fileLines.Count; $index++) {
        $current = $fileLines[$index]
        if ($current.Trim() -ne $OldLine) { continue }
        $indent = [regex]::Match($current, '^[ \t]*').Value
        $ending = $current.Substring($current.TrimEnd("`r", "`n").Length)
        $fileLines[$index] = "$indent$Line$ending"
        [IO.File]::WriteAllText($Path, ($fileLines -join ''), [Text.UTF8Encoding]::new($false))
        return
    }
}

# Puts $Line before the first line holding one of $Markers; a file without one gets it appended (Add-FileLine).
function Add-FileLineBefore {
    param([string]$Path, [string]$Line, [string[]]$Markers, [string]$NewLine = "`n")
    $text = if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path) } else { '' }
    $fileLines = @($text -split '(?<=\n)')
    for ($index = 0; $index -lt $fileLines.Count; $index++) {
        $current = $fileLines[$index]
        if (@($Markers | Where-Object { $current.Contains($_) }).Count -eq 0) { continue }
        $fileLines[$index] = "$Line$NewLine$current"
        [IO.File]::WriteAllText($Path, ($fileLines -join ''), [Text.UTF8Encoding]::new($false))
        return
    }
    Add-FileLine -Path $Path -Line $Line -NewLine $NewLine
}

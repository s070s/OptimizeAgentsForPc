# Dot-sourced by setup.ps1, bootstrap.ps1 and sync.ps1 (the caller's strict mode and error preference apply).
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

# Appends one line to a text file. A file whose last line has no line break gets one first, so the new line is not
# glued onto it; $NewLine ends the line (LF for files POSIX shells read, such as ~/.bashrc).
function Add-FileLine {
    param([string]$Path, [string]$Line, [string]$NewLine = "`n")
    $existing = if (Test-Path -LiteralPath $Path) { [IO.File]::ReadAllText($Path) } else { '' }
    $separator = if ($existing -and -not $existing.EndsWith("`n")) { $NewLine } else { '' }
    New-Item -ItemType Directory -Force (Split-Path -Parent $Path) | Out-Null
    [IO.File]::AppendAllText($Path, "$separator$Line$NewLine", [Text.UTF8Encoding]::new($false))
}

# Dot-sourced by setup.ps1, bootstrap.ps1 and sync.ps1 (the caller's strict mode and error preference apply).

# Runs `claude <Arguments>` and parses the JSON it prints. Lines printed before the JSON (an update notice, a warning)
# are skipped: parsing starts at each line that opens a JSON object or array until one parses. Without JSON the
# result is $null, or an error with -Required (an empty result must not pass for "nothing installed").
function Invoke-ClaudeJson {
    param([string[]]$Arguments, [switch]$Required)
    $PSNativeCommandUseErrorActionPreference = $false
    $lines = @(& claude @Arguments 2>$null | ForEach-Object { "$_" })
    $exitCode = $LASTEXITCODE
    for ($start = 0; $start -lt $lines.Count; $start++) {
        $line = $lines[$start].TrimStart()
        if (-not ($line.StartsWith('{') -or $line.StartsWith('['))) { continue }
        $text = $lines[$start..($lines.Count - 1)] -join "`n"
        try { return $text | ConvertFrom-Json -AsHashtable -Depth 10 }
        catch { continue }
    }
    if ($Required) { throw "claude $($Arguments -join ' ') printed no JSON (exit code $exitCode)" }
    return $null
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

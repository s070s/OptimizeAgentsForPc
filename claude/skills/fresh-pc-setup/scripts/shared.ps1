# Dot-sourced by bootstrap.ps1 and sync.ps1 (the caller's strict mode and error preference apply).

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

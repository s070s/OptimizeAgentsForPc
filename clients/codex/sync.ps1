# OpenAI Codex CLI part of sync.ps1 (dot-sourced by it): config.toml and codex.meta.json rebuilt from the live config.
# Only the managed block of config.toml comes back (the tables install.ps1 owns, through tools/toml-merge.mjs export):
# the PC's own keys outside it, auth.json (the sign-in), sessions, hooks.json (a repo template) and the trust entries
# Codex writes are never read into the repo. Secret-looking keys and values are left out (their dotted paths go to
# codex.meta.json), this PC's config dir, temp folder and home dir become <CFG>, <TEMP> and <HOME>. Uses sync.ps1's
# state: $ConfigDir, $ConfigDirForms, $HomeForms, $Target, $ToolkitStaging, $SecretNamePattern, $SecretValuePatterns,
# $LongWordPattern, ConvertTo-ExportRecord.

$LiveCodexConfigPath = Join-Path $ConfigDir 'config.toml'
$CodexTempToken = '<TEMP>'
$CaseInsensitivePrefix = '(?i)'

# A .NET pattern as toml-merge.mjs takes it: a leading (?i) becomes the JavaScript flag i.
function ConvertTo-ScriptPattern([string]$Pattern) {
    if ($Pattern.StartsWith($CaseInsensitivePrefix)) { return [ordered]@{ source = $Pattern.Substring($CaseInsensitivePrefix.Length); flags = 'i' } }
    return $Pattern
}

# The [pc path, token] pairs export replaces, in this order: the config dir (each spelling sync.ps1 knows), this
# client's temp folder, then the home dir that usually holds both (a drive root as home is never replaced).
# toml-merge.mjs matches each as a whole path in any letter case and slash form (/, \ and a TOML string's \\) and writes
# the token, which install.ps1 fills with the / form.
function Get-CodexPathToken {
    $pairs = [System.Collections.Generic.List[object]]::new()
    foreach ($form in $ConfigDirForms) { $pairs.Add(@($form, $ForwardToken)) }
    $pairs.Add(@((Get-ClientTempDir $ClientManifest), $CodexTempToken))
    foreach ($form in $HomeForms) { $pairs.Add(@($form, $HomeForwardToken)) }
    return , $pairs
}

# The config.toml text sync writes and the dotted paths it left out; $null without a live file or managed block.
function Get-PortableCodexConfig {
    if (-not (Test-Path -LiteralPath $LiveCodexConfigPath)) { return $null }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'sync.ps1 -Client codex needs node on PATH (config.toml is read by tools/toml-merge.mjs)' }
    $secrets = [ordered]@{
        namePattern     = ConvertTo-ScriptPattern $SecretNamePattern
        valuePatterns   = @($SecretValuePatterns | ForEach-Object { ConvertTo-ScriptPattern $_ })
        longWordPattern = ConvertTo-ScriptPattern $LongWordPattern
    }
    $spec = [ordered]@{ paths = Get-CodexPathToken; secrets = $secrets }
    $specPath = Join-Path $ToolkitStaging 'codex-export-spec.json'
    Write-Utf8LfFile $specPath ($spec | ConvertTo-Json -Depth 10)
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & node (Join-Path $RepoDir 'tools\toml-merge.mjs') 'export' $LiveCodexConfigPath (Join-Path $Target 'config.toml') $specPath 2>&1
    $outputText = ($output | ForEach-Object { "$_" }) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        # a file it cannot read gives one { error } line; anything else is shown as it came
        $failure = try { ($outputText | ConvertFrom-Json -AsHashtable)['error'] } catch { $null }
        if (-not $failure) { $failure = "toml-merge.mjs export failed: $($outputText -replace "`n", ' ')" }
        throw "sync.ps1 -Client codex: $failure"
    }
    $result = $outputText | ConvertFrom-Json -AsHashtable
    return [ordered]@{ text = $result['text']; secretPaths = @(@($result['secretPaths']) | Where-Object { $_ } | Sort-Object -Unique) }
}

function Get-ClientExport {
    # every output line of this function is an export record (sync.ps1 collects them), so the export's only note
    # (no managed block) is the summary of the absent record instead of a printed line
    $config = Get-PortableCodexConfig
    if ($config -and $null -eq $config.text) { $config = $null }
    # without an export the repo's codex.meta.json stays as it is: its secret names are still the repo copy's
    if (-not $config) {
        ConvertTo-ExportRecord 'config.toml' $null @() $false 'absent: config.toml or its optimize-agents block'
        return
    }
    ConvertTo-ExportRecord 'config.toml' $config.text @($LiveCodexConfigPath) $true "config.toml exported ($($config.secretPaths.Count) secret value(s) left out)"
    $meta = [ordered]@{
        secretConfigKeys = @($config.secretPaths)
        tokens           = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $CodexTempToken = 'the client temp folder with forward slashes'; $HomeForwardToken = 'home dir with forward slashes' }
    }
    ConvertTo-ExportRecord 'codex.meta.json' (($meta | ConvertTo-Json -Depth 10) + "`n") @() $false ''
}

# OpenAI Codex CLI part of sync.ps1 (dot-sourced by it): config.toml and codex.meta.json rebuilt from the live config.
# Only the managed block of config.toml comes back (the tables install.ps1 owns, through tools/toml-merge.mjs export):
# the PC's own keys outside it, auth.json (the sign-in), sessions, hooks.json (a repo template) and the trust entries
# Codex writes are never read into the repo. Secret-looking keys and values are left out (their dotted paths go to
# codex.meta.json), this PC's config dir and temp folder become <CFG>, <CFGW> and <TEMP>. Uses sync.ps1's state:
# $ConfigDir, $ConfigDirForms, $Target, $ToolkitStaging, $SecretNamePattern, $SecretValuePatterns,
# ConvertTo-ExportRecord.

$LiveCodexConfigPath = Join-Path $ConfigDir 'config.toml'
$CodexTempToken = '<TEMP>'
$CaseInsensitivePrefix = '(?i)'

# A .NET pattern as toml-merge.mjs takes it: a leading (?i) becomes the JavaScript flag i.
function ConvertTo-ScriptPattern([string]$Pattern) {
    if ($Pattern.StartsWith($CaseInsensitivePrefix)) { return [ordered]@{ source = $Pattern.Substring($CaseInsensitivePrefix.Length); flags = 'i' } }
    return $Pattern
}

# The [pc text, token] pairs export replaces: the config dir in both slash forms (each spelling sync.ps1 knows), then
# this client's temp folder.
function Get-CodexReplacement {
    $pairs = [System.Collections.Generic.List[object]]::new()
    foreach ($form in $ConfigDirForms) {
        $pairs.Add(@($form.Replace('\', '/'), $ForwardToken))
        $pairs.Add(@($form.Replace('/', '\'), $BackslashToken))
    }
    $pairs.Add(@((Get-ClientTempDir $ClientManifest).Replace('\', '/'), $CodexTempToken))
    return , $pairs
}

# The config.toml text sync writes and the dotted paths it left out; $null without a live file or managed block.
function Get-PortableCodexConfig {
    if (-not (Test-Path -LiteralPath $LiveCodexConfigPath)) { return $null }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'sync.ps1 -Client codex needs node on PATH (config.toml is read by tools/toml-merge.mjs)' }
    $spec = [ordered]@{
        replacements = Get-CodexReplacement
        secrets      = [ordered]@{ namePattern = ConvertTo-ScriptPattern $SecretNamePattern; valuePatterns = @($SecretValuePatterns | ForEach-Object { ConvertTo-ScriptPattern $_ }) }
    }
    $specPath = Join-Path $ToolkitStaging 'codex-export-spec.json'
    Write-Utf8LfFile $specPath ($spec | ConvertTo-Json -Depth 10)
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & node (Join-Path $RepoDir 'tools\toml-merge.mjs') 'export' $LiveCodexConfigPath (Join-Path $Target 'config.toml') $specPath 2>&1
    if ($LASTEXITCODE -ne 0) { throw "config.toml: toml-merge.mjs export failed: $(($output | ForEach-Object { "$_" }) -join ' ')" }
    $result = ($output -join "`n") | ConvertFrom-Json -AsHashtable
    foreach ($note in @($result['notes'])) { if ($note) { Write-Output "note: $note" } }
    if ($null -eq $result['text']) { return $null }
    return [ordered]@{ text = $result['text']; secretPaths = @(@($result['secretPaths']) | Where-Object { $_ } | Sort-Object -Unique) }
}

function Get-ClientExport {
    $config = Get-PortableCodexConfig
    if ($config) { ConvertTo-ExportRecord 'config.toml' $config.text @($LiveCodexConfigPath) $true "config.toml exported ($($config.secretPaths.Count) secret value(s) left out)" }
    else { ConvertTo-ExportRecord 'config.toml' $null @() $false 'absent: config.toml or its optimize-agents block' }
    $meta = [ordered]@{
        secretConfigKeys = @(if ($config) { $config.secretPaths })
        tokens           = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes'; $CodexTempToken = 'the client temp folder' }
    }
    ConvertTo-ExportRecord 'codex.meta.json' (($meta | ConvertTo-Json -Depth 10) + "`n") @() $false ''
}

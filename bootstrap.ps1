#Requires -Version 7
<#
.SYNOPSIS
Applies this repo's claude/ folder to a PC: toolkit, config tree, settings.json merge, plugins.
.DESCRIPTION
Safe to re-run: identical files are skipped, a file that would change is backed up next to itself as
<file>.bak-<timestamp> first, files that exist only on the PC are never deleted, and secrets are never written.
Steps that need a person (sign-ins, antivirus exclusions, restarts) are printed at the end.
.EXAMPLE
pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$ConfigDir = (& { if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' } }),
    [string]$RepoDir = $PSScriptRoot,
    [switch]$SkipToolkit,
    [switch]$SkipPlugins,
    [switch]$IncludeChrome,
    [switch]$DryRun
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$OwnHookPattern = '/hooks/cc/'
$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
$PluginIdsNotPortable = '@synced$|@inline$|@skills-dir$'
$MetaFiles = @('settings.json', 'settings.meta.json', 'plugins.json')

$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$Source = Join-Path $RepoDir 'claude'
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

function Install-Toolkit([switch]$WithChrome) {
    $setupScript = Join-Path $Source 'skills\fresh-pc-setup\scripts\setup.ps1'
    if (-not (Test-Path -LiteralPath $setupScript)) { $Issues.Add('toolkit: setup.ps1 not in the repo'); return }
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $setupScript)
    if ($DryRun) { $arguments += '-DryRun' }
    if ($WithChrome) { $arguments += '-IncludeChrome' }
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

function Test-OwnHookEntry($Entry) {
    if ($Entry -isnot [System.Collections.IDictionary] -or -not $Entry.Contains('hooks')) { return $false }
    foreach ($handler in @($Entry['hooks'])) {
        if ($handler -is [System.Collections.IDictionary] -and $handler.Contains('command') -and "$($handler['command'])".Contains($OwnHookPattern)) { return $true }
    }
    return $false
}

# Existing keys stay; the repo wins per key it defines; permission lists are unioned; the repo's own hook entries
# replace earlier copies of themselves and leave every other hook entry alone.
function Merge-Setting($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $existingValue = if ($merged.Contains($key)) { $merged[$key] } else { $null }
        switch ($key) {
            'env' { $merged[$key] = Merge-Dictionary $existingValue $Incoming[$key] }
            'enabledPlugins' { $merged[$key] = Merge-Dictionary $existingValue $Incoming[$key] }
            'permissions' {
                $permissions = Merge-Dictionary $existingValue $Incoming[$key]
                foreach ($listName in @('allow', 'ask', 'deny')) {
                    if ($Incoming[$key].Contains($listName)) { $permissions[$listName] = Merge-UniqueList $(if ($existingValue) { $existingValue[$listName] }) $Incoming[$key][$listName] }
                }
                $merged[$key] = $permissions
            }
            'hooks' {
                $hooks = Merge-Dictionary $existingValue ([ordered]@{})
                foreach ($eventName in @($Incoming[$key].Keys)) {
                    $kept = @(@($(if ($hooks.Contains($eventName)) { $hooks[$eventName] })) | Where-Object { -not (Test-OwnHookEntry $_) })
                    $hooks[$eventName] = Merge-UniqueList $kept $Incoming[$key][$eventName]
                }
                $merged[$key] = $hooks
            }
            default { $merged[$key] = $Incoming[$key] }
        }
    }
    return $merged
}

function Install-Setting {
    Write-Output '--- settings.json'
    $incomingPath = Join-Path $Source 'settings.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: settings.json'; return }
    $incoming = ConvertFrom-PortableNode (Get-Content -LiteralPath $incomingPath -Raw | ConvertFrom-Json -AsHashtable -Depth 50)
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

function Invoke-ClaudeJson([string[]]$Arguments) {
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & claude @Arguments 2>&1 | Where-Object { "$_".TrimStart().StartsWith('{') -or "$_".TrimStart().StartsWith('[') }
    if (-not $output) { return $null }
    return ($output -join "`n") | ConvertFrom-Json -AsHashtable -Depth 10
}

function Install-Plugin {
    Write-Output '--- plugins'
    $pluginsPath = Join-Path $Source 'plugins.json'
    if (-not (Test-Path -LiteralPath $pluginsPath)) { Write-Output 'absent in repo: plugins.json'; return }
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { $ManualSteps.Add('install Claude Code, sign in (`claude`, then `/login`), then run bootstrap.ps1 again for the plugins'); return }
    $wanted = Get-Content -LiteralPath $pluginsPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10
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
    foreach ($plugin in @($wanted['plugins'])) {
        $id = $plugin['id']
        if ($plugin['scope'] -ne 'user' -or $id -match $PluginIdsNotPortable) { continue }
        if (-not $present.ContainsKey($id)) { Invoke-PluginCommand @('plugin', 'install', $id, '--scope', 'user', '--json') "install $id"; $present[$id] = $true }
        if (-not $plugin['enabled'] -and $present[$id]) { Invoke-PluginCommand @('plugin', 'disable', $id, '--scope', 'user', '--json') "disable $id at user scope" }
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
if (-not $SkipToolkit) { Install-Toolkit -WithChrome:$IncludeChrome }
Install-ConfigFile
Install-Setting
$profilesDir = Join-Path $env:TEMP 'claude\browser-profiles'
if (-not $DryRun) { New-Item -ItemType Directory -Force $profilesDir | Out-Null }
if (-not $SkipPlugins) { Install-Plugin }

Write-Output "--- summary: $($Counts.created) created, $($Counts.replaced) replaced (backed up as *.bak-$Timestamp), $($Counts.unchanged) unchanged"
foreach ($issue in $Issues) { Write-Output "issue: $issue" }
$ManualSteps.Add('quit Claude Desktop completely (tray icon -> Quit) and close every Claude Code terminal, then relaunch, so PATH, env and hooks reload')
$ManualSteps.Add('sign in: `claude` then `/login`; `gh auth login`; `/mcp` for the github plugin')
$ManualSteps.Add("optional antivirus exclusion for $env:TEMP\claude (holds browser-profiles) and the toolchain folders")
Write-Output '--- steps only you can do'
foreach ($step in $ManualSteps) { Write-Output "- $step" }
if ($Issues.Count -gt 0) { exit 1 }

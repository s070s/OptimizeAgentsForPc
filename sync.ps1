#Requires -Version 7
<#
.SYNOPSIS
Copies the live Claude Code config (~/.claude) into this repo's claude/ folder, so git shows what changed.
.DESCRIPTION
Run it on the PC whose config is the source of truth, then review `git status` and commit.
No secret reaches the repo: settings.json env keys whose names look secret are left out (their names go to
claude/settings.meta.json), and this PC's config-dir path is replaced by the tokens <CFG> and <CFGW>.
Never copied: .claude.json, credentials, projects/, history, todos, shell snapshots, plugin caches, *.bak-* files.
.EXAMPLE
pwsh -NoProfile -NonInteractive -File .\sync.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$ConfigDir = (& { if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' } }),
    [string]$RepoDir = $PSScriptRoot,
    [switch]$DryRun
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$TreeFolders = @('skills', 'agents', 'commands', 'rules', 'hooks')
$ExcludedFolderNames = @('synced', '.trash', 'node_modules', '__pycache__')
# machine.md: bootstrap.ps1 writes it per PC from that PC's hardware.
$ExcludedFilePatterns = @('*.bak-*', '*.log', '*.tmp', 'machine.md')
$SecretKeyPattern = '(?i)(key|token|secret|passw|pwd|auth|bearer|cookie|session)'
$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
$PluginIdsNotPortable = '@synced$|@inline$|@skills-dir$'
# Keys the app regenerates per PC (autoMode holds a profile naming local repos); they never leave the PC.
$NonPortableTopLevelKeys = @('autoMode')
# env keys bootstrap.ps1 derives from each PC's hardware and Git install.
$PcDerivedEnvKeys = @('CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS', 'CLAUDE_CODE_GIT_BASH_PATH')

$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$Target = Join-Path $RepoDir 'claude'
$ForwardConfigDir = $ConfigDir.Replace('\', '/')
$BackslashConfigDir = $ConfigDir.Replace('/', '\')

function Write-Utf8LfFile([string]$Path, [string]$Text) {
    if ($DryRun) { Write-Output "dry-run: write $Path"; return }
    New-Item -ItemType Directory -Force (Split-Path -Parent $Path) | Out-Null
    [IO.File]::WriteAllText($Path, ($Text -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
}

function Test-SameByte([string]$PathA, [string]$PathB) {
    if (-not (Test-Path -LiteralPath $PathA) -or -not (Test-Path -LiteralPath $PathB)) { return $false }
    return (Get-FileHash -LiteralPath $PathA -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $PathB -Algorithm SHA256).Hash
}

# Mirrors one folder with robocopy (exit codes 0-7 are success; 8 and above are failures).
function Sync-Folder([string]$Source, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) { Write-Output "absent: $Source"; return }
    $arguments = @($Source, $Destination, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1', '/XD') + $ExcludedFolderNames + @('/XF') + $ExcludedFilePatterns
    if ($DryRun) { $arguments += '/L' }
    $PSNativeCommandUseErrorActionPreference = $false
    & robocopy @arguments | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE for $Source" }
    $state = if ($LASTEXITCODE -eq 0) { 'unchanged' } else { 'changed' }
    Write-Output "$state`: $(Split-Path -Leaf $Source)"
}

# Replaces this PC's config-dir path by tokens in every string of a parsed JSON tree.
function ConvertTo-PortableNode($Node) {
    if ($Node -is [string]) {
        return $Node.Replace($ForwardConfigDir, $ForwardToken, [StringComparison]::OrdinalIgnoreCase).Replace($BackslashConfigDir, $BackslashToken, [StringComparison]::OrdinalIgnoreCase)
    }
    if ($Node -is [System.Collections.IDictionary]) {
        $copy = [ordered]@{}
        foreach ($key in @($Node.Keys)) { $copy[$key] = ConvertTo-PortableNode $Node[$key] }
        return $copy
    }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { $list.Add((ConvertTo-PortableNode $item)) }
        return , $list
    }
    return $Node
}

function Export-Setting {
    $sourcePath = Join-Path $ConfigDir 'settings.json'
    if (-not (Test-Path -LiteralPath $sourcePath)) { Write-Output 'absent: settings.json'; return }
    $settings = Get-Content -LiteralPath $sourcePath -Raw | ConvertFrom-Json -AsHashtable -Depth 50
    $secretNames = @()
    if ($settings.Contains('env') -and $settings['env'] -is [System.Collections.IDictionary]) {
        $secretNames = @($settings['env'].Keys | Where-Object { $_ -match $SecretKeyPattern } | Sort-Object)
        foreach ($name in $secretNames + $PcDerivedEnvKeys) { $settings['env'].Remove($name) }
    }
    foreach ($key in $NonPortableTopLevelKeys) { $settings.Remove($key) }
    $portable = ConvertTo-PortableNode $settings
    Write-Utf8LfFile (Join-Path $Target 'settings.json') (($portable | ConvertTo-Json -Depth 50) + "`n")
    $meta = [ordered]@{ secretEnvKeys = $secretNames; tokens = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes' } }
    Write-Utf8LfFile (Join-Path $Target 'settings.meta.json') (($meta | ConvertTo-Json -Depth 10) + "`n")
    Write-Output "settings.json exported ($($secretNames.Count) secret env key(s) left out)"
}

function Export-Plugin {
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Write-Output 'skip: plugins.json (claude not on PATH)'; return }
    $marketplaces = @(claude plugin marketplace list --json | ConvertFrom-Json -AsHashtable -Depth 10)
    $plugins = @(claude plugin list --json | ConvertFrom-Json -AsHashtable -Depth 10)
    $portableMarketplaces = foreach ($marketplace in $marketplaces) {
        $entry = [ordered]@{}
        foreach ($key in @('name', 'source', 'repo', 'url', 'path', 'ref')) { if ($marketplace.Contains($key)) { $entry[$key] = $marketplace[$key] } }
        $entry
    }
    $portablePlugins = foreach ($plugin in $plugins) {
        if ($plugin['id'] -match $PluginIdsNotPortable) { continue }
        [ordered]@{ id = $plugin['id']; scope = $plugin['scope']; enabled = [bool]$plugin['enabled'] }
    }
    $document = [ordered]@{ marketplaces = @($portableMarketplaces); plugins = @($portablePlugins) }
    Write-Utf8LfFile (Join-Path $Target 'plugins.json') (($document | ConvertTo-Json -Depth 10) + "`n")
    Write-Output "plugins.json exported ($($document.marketplaces.Count) marketplace(s), $($document.plugins.Count) plugin(s))"
}

function Export-TopFile([string]$Name) {
    $sourcePath = Join-Path $ConfigDir $Name
    $targetPath = Join-Path $Target $Name
    if (-not (Test-Path -LiteralPath $sourcePath)) { Write-Output "absent: $Name"; return }
    if (Test-SameByte $sourcePath $targetPath) { Write-Output "unchanged: $Name"; return }
    if (-not $DryRun) { New-Item -ItemType Directory -Force $Target | Out-Null; Copy-Item -LiteralPath $sourcePath -Destination $targetPath -Force }
    Write-Output "changed: $Name"
}

if (-not (Test-Path -LiteralPath $ConfigDir -PathType Container)) { throw "Config dir not found: $ConfigDir" }
Write-Output "sync $ConfigDir -> $Target$(if ($DryRun) { ' (dry run)' })"
Export-TopFile 'CLAUDE.md'
foreach ($folder in $TreeFolders) { Sync-Folder (Join-Path $ConfigDir $folder) (Join-Path $Target $folder) }
Export-Setting
Export-Plugin
if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Output '--- git status (claude/)'
    $PSNativeCommandUseErrorActionPreference = $false
    git -C $RepoDir -c color.ui=never status --short -- claude
}

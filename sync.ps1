#Requires -Version 7
<#
.SYNOPSIS
Copies the live Claude Code config (~/.claude) into this repo's claude/ folder, so git shows what changed.
.DESCRIPTION
Run it on the PC whose config is the source of truth, then review `git status` and commit.
No secret reaches the repo: settings.json env values whose name or value looks secret are left out (their names go
to claude/settings.meta.json), and this PC's config-dir path is replaced by the tokens <CFG> and <CFGW>.
Never copied: .claude.json, credentials, projects/, history, todos, shell snapshots, plugin caches, *.bak-* files.
.EXAMPLE
pwsh -NoProfile -NonInteractive -File .\sync.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$ConfigDir = (& { if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' } }),
    [string]$RepoDir = $PSScriptRoot,
    [switch]$DryRun,
    # Overwrite repo files that are newer than the live copy (changes bootstrap.ps1 has not applied yet).
    [switch]$Force
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$TreeFolders = @('skills', 'agents', 'commands', 'rules', 'hooks', 'scripts')
$ExcludedFolderNames = @('synced', '.trash', 'node_modules', '__pycache__')
# machine.md: bootstrap.ps1 writes it per PC from that PC's hardware.
$ExcludedFilePatterns = @('*.bak-*', '*.log', '*.tmp', 'machine.md')
# An env value stays on this PC (only its name goes to settings.meta.json) when its name or its value looks secret.
$SecretNamePattern = '(?i)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|PAT|CRED|AUTH|HEADER|COOKIE|SESSION|DSN|CONN)'
# Matched case-sensitively; (?i) marks the patterns that ignore case.
$SecretValuePatterns = @(
    # an Authorization value, alone or inside a header list
    '(?i)\b(Bearer|Basic)\s+\S'
    # a URL with user:password@
    '(?i)[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@'
    # a known token prefix (sk- also covers sk-ant-)
    '(?<![A-Za-z0-9])(ghp_|gho_|ghs_|github_pat_|sk-|xox[abpsr]-|AKIA|AIza|glpat-|npm_)[A-Za-z0-9_-]{8,}'
    # a JWT
    'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.'
    # one long random-looking word
    '^[A-Za-z0-9+/=_.-]{32,}$'
)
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
# The script's own copy, not -RepoDir's: a scratch -RepoDir need not hold the scripts.
. (Join-Path $PSScriptRoot 'claude\skills\fresh-pc-setup\scripts\shared.ps1')

function Write-Utf8LfFile([string]$Path, [string]$Text) {
    if ($DryRun) { Write-Output "dry-run: write $Path"; return }
    New-Item -ItemType Directory -Force (Split-Path -Parent $Path) | Out-Null
    [IO.File]::WriteAllText($Path, ($Text -replace "`r`n", "`n"), [Text.UTF8Encoding]::new($false))
}

function Test-SameByte([string]$PathA, [string]$PathB) {
    if (-not (Test-Path -LiteralPath $PathA) -or -not (Test-Path -LiteralPath $PathB)) { return $false }
    return (Get-FileHash -LiteralPath $PathA -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $PathB -Algorithm SHA256).Hash
}

# robocopy /L prints full paths; files only in the repo ("*EXTRA") would be deleted from it.
function Write-RobocopyPlan([string[]]$Lines, [string]$Source) {
    $folderName = Split-Path -Leaf $Source
    foreach ($line in @($Lines | Where-Object { $_.Trim() })) {
        $path = $line.Trim()
        $action = if ($line -match '\*EXTRA') { 'would delete from repo' } else { 'would copy' }
        Write-Output "dry-run: $action $folderName\$(Split-Path -Leaf $path)  ($path)"
    }
}

# Files under a folder or with a name the sync never copies.
function Test-ExcludedPath([string]$RelativePath) {
    $parts = @($RelativePath -split '[\\/]')
    if (@($parts | Where-Object { $_ -in $ExcludedFolderNames }).Count -gt 0) { return $true }
    return @($ExcludedFilePatterns | Where-Object { $parts[-1] -like $_ }).Count -gt 0
}

# Repo files a sync would overwrite or delete although they are newer than the live copy or missing from it: changes
# pulled or made in the repo that bootstrap.ps1 has not applied to this PC yet.
function Get-RepoAheadFile {
    $ahead = [System.Collections.Generic.List[string]]::new()
    $repoFiles = @(Get-Item -LiteralPath (Join-Path $Target 'CLAUDE.md') -ErrorAction SilentlyContinue)
    foreach ($folder in $TreeFolders) {
        $repoFolder = Join-Path $Target $folder
        if (Test-Path -LiteralPath $repoFolder) { $repoFiles += @(Get-ChildItem -LiteralPath $repoFolder -Recurse -File) }
    }
    foreach ($file in $repoFiles) {
        $relativePath = $file.FullName.Substring($Target.Length + 1)
        if (Test-ExcludedPath $relativePath) { continue }
        $livePath = Join-Path $ConfigDir $relativePath
        if (Test-SameByte $file.FullName $livePath) { continue }
        $liveMissing = -not (Test-Path -LiteralPath $livePath)
        if ($liveMissing -or (Get-Item -LiteralPath $livePath).LastWriteTimeUtc -lt $file.LastWriteTimeUtc) { $ahead.Add($relativePath) }
    }
    return , $ahead
}

# Mirrors one folder with robocopy (exit codes 0-7 are success; 8 and above are failures).
function Sync-Folder([string]$Source, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) { Write-Output "absent: $Source"; return }
    $arguments = @($Source, $Destination, '/MIR', '/NJH', '/NJS', '/NP', '/NDL', '/R:1', '/W:1', '/XD') + $ExcludedFolderNames + @('/XF') + $ExcludedFilePatterns
    # A dry run lists each file robocopy would copy or delete; a real run stays quiet.
    $arguments += if ($DryRun) { @('/L', '/NS', '/NC') } else { @('/NFL') }
    $PSNativeCommandUseErrorActionPreference = $false
    $lines = @(& robocopy @arguments)
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE for $Source" }
    if ($DryRun) { Write-RobocopyPlan $lines $Source }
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

function Test-SecretValue([string]$Value) {
    $trimmed = $Value.Trim()
    return @($SecretValuePatterns | Where-Object { $trimmed -cmatch $_ }).Count -gt 0
}

# Names of the env entries the repo copy leaves out, sorted.
function Get-SecretEnvName([System.Collections.IDictionary]$Environment) {
    $names = foreach ($name in @($Environment.Keys)) {
        if ($name -match $SecretNamePattern -or (Test-SecretValue "$($Environment[$name])")) { $name }
    }
    return @($names | Sort-Object)
}

function Export-Setting {
    $sourcePath = Join-Path $ConfigDir 'settings.json'
    if (-not (Test-Path -LiteralPath $sourcePath)) { Write-Output 'absent: settings.json'; return }
    $settings = Get-Content -LiteralPath $sourcePath -Raw | ConvertFrom-Json -AsHashtable -Depth 50
    $secretNames = @()
    if ($settings.Contains('env') -and $settings['env'] -is [System.Collections.IDictionary]) {
        $secretNames = @(Get-SecretEnvName $settings['env'])
        foreach ($name in $secretNames + $PcDerivedEnvKeys) { $settings['env'].Remove($name) }
    }
    foreach ($key in $NonPortableTopLevelKeys) { $settings.Remove($key) }
    $portable = ConvertTo-PortableNode $settings
    Write-Utf8LfFile (Join-Path $Target 'settings.json') (($portable | ConvertTo-Json -Depth 50) + "`n")
    $meta = [ordered]@{ secretEnvKeys = $secretNames; tokens = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes' } }
    Write-Utf8LfFile (Join-Path $Target 'settings.meta.json') (($meta | ConvertTo-Json -Depth 10) + "`n")
    Write-Output "settings.json exported ($($secretNames.Count) secret env key(s) left out)"
}

# Inventory plugins this PC did not install stay in plugins.json, so a sync from a lean PC does not drop them.
function Get-UninstalledInventoryPlugin([string[]]$InstalledIds) {
    $previousPath = Join-Path $Target 'plugins.json'
    $inventoryPath = Join-Path $Target 'skills\fresh-pc-setup\inventory.json'
    if (-not (Test-Path -LiteralPath $previousPath) -or -not (Test-Path -LiteralPath $inventoryPath)) { return @() }
    $previousPlugins = @((Get-Content -LiteralPath $previousPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10)['plugins'])
    $inventoryIds = @((Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10)['plugins'] | ForEach-Object { $_['id'] })
    return @($previousPlugins | Where-Object { $_['id'] -in $inventoryIds -and $_['id'] -notin $InstalledIds })
}

function Export-Plugin {
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Write-Output 'skip: plugins.json (claude not on PATH)'; return }
    $marketplaces = @(Invoke-ClaudeJson -Arguments @('plugin', 'marketplace', 'list', '--json') -Required)
    $plugins = @(Invoke-ClaudeJson -Arguments @('plugin', 'list', '--json') -Required)
    $portableMarketplaces = foreach ($marketplace in $marketplaces) {
        $entry = [ordered]@{}
        foreach ($key in @('name', 'source', 'repo', 'url', 'path', 'ref')) { if ($marketplace.Contains($key)) { $entry[$key] = $marketplace[$key] } }
        $entry
    }
    $portablePlugins = foreach ($plugin in $plugins) {
        if ($plugin['id'] -match $PluginIdsNotPortable) { continue }
        [ordered]@{ id = $plugin['id']; scope = $plugin['scope']; enabled = [bool]$plugin['enabled'] }
    }
    $portablePlugins = @($portablePlugins) + @(Get-UninstalledInventoryPlugin @($portablePlugins | ForEach-Object { $_['id'] }))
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
$repoAhead = Get-RepoAheadFile
if ($repoAhead.Count -gt 0) {
    $message = "$($repoAhead.Count) repo file(s) are newer than the live copy or missing from it; run bootstrap.ps1 first, or -Force to overwrite: $($repoAhead -join ', ')"
    if (-not $Force -and -not $DryRun) { throw $message }
    Write-Warning $message
}
Export-TopFile 'CLAUDE.md'
foreach ($folder in $TreeFolders) { Sync-Folder (Join-Path $ConfigDir $folder) (Join-Path $Target $folder) }
Export-Setting
Export-Plugin
if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Output '--- git status (claude/)'
    $PSNativeCommandUseErrorActionPreference = $false
    git -C $RepoDir -c color.ui=never status --short -- claude
}

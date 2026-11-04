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
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$TreeFolders = @('skills', 'agents', 'commands', 'rules', 'hooks', 'scripts')
$ExcludedFolderNames = @('synced', '.trash', 'node_modules', '__pycache__', '.venv')
# machine.md: bootstrap.ps1 writes it per PC from that PC's hardware. The rest are the secret files the repo's
# .gitignore also ignores (robocopy has no "except", so a .env.example under a synced folder stays out too).
$ExcludedFilePatterns = @('*.bak-*', '*.log', '*.tmp', 'machine.md', '.env', '.env.*', '.envrc', 'mise.local.toml',
    '*.pem', '*.key', 'id_rsa*', 'credentials.json', 'settings.local.json')
# An env value stays on this PC (only its name goes to settings.meta.json) when its name or its value looks secret.
# Short words count only as a whole _-separated part of the name (NODE_PATH, PYTHONPATH and AUTO_CONNECT are not secrets).
$SecretNamePattern = '(?i)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|HEADER|COOKIE|SESSION)|(^|_)(PAT|PWD|DSN|CONN|CONNSTR|CONNECTION)(_|$)'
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
    # one long random-looking word: letters and digits mixed, no dot (dotted model or host ids are not secrets)
    '^(?=[^0-9]*[0-9])(?=[^A-Za-z]*[A-Za-z])[A-Za-z0-9+/=_-]{32,}$'
)
$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
$PluginIdsNotPortable = '@synced$|@inline$|@skills-dir$'
# Keys the app regenerates per PC (autoMode holds a profile naming local repos); they never leave the PC.
$NonPortableTopLevelKeys = @('autoMode')
# env keys bootstrap.ps1 derives from each PC's hardware and Git install.
$PcDerivedEnvKeys = @('CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS', 'CLAUDE_CODE_GIT_BASH_PATH')

$ConfigDirAsGiven = $ConfigDir.TrimEnd('\', '/')
$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$Target = Join-Path $RepoDir 'claude'
# The config dir only as a whole path: followed by a separator, the end, or a character that does not continue a
# folder name (space, quote, bracket, wildcard), so a sibling such as .claude-other or .claude.json keeps its path.
$WholePathEnd = '(?=$|[\\/\s"''`;,|()<>\[\]{}*?:])'
# GetFullPath expands an 8.3 short name (C:\Users\RUNNER~1), while settings may hold the form the caller gave: both count.
$ConfigDirForms = @(@($ConfigDir, $ConfigDirAsGiven) | Where-Object { [IO.Path]::IsPathRooted($_) } | Select-Object -Unique)
function Get-ConfigDirPattern([string]$Separator) {
    $alternatives = @($ConfigDirForms | ForEach-Object { [regex]::Escape($_.Replace('\', '/').Replace('/', $Separator)) })
    return '(?i)(?:' + ($alternatives -join '|') + ')' + $WholePathEnd
}
$ForwardConfigDirPattern = Get-ConfigDirPattern '/'
$BackslashConfigDirPattern = Get-ConfigDirPattern '\'
$LiveSettingsPath = Join-Path $ConfigDir 'settings.json'
# Where Claude Code keeps what plugins.json is rebuilt from: enabledPlugins, installed plugins, marketplaces.
$LivePluginStatePaths = @($LiveSettingsPath, (Join-Path $ConfigDir 'plugins\installed_plugins.json'), (Join-Path $ConfigDir 'plugins\known_marketplaces.json'))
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
        return [regex]::Replace([regex]::Replace($Node, $ForwardConfigDirPattern, $ForwardToken), $BackslashConfigDirPattern, $BackslashToken)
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

# The settings.json text sync writes (secret-looking env values and per-PC keys left out, paths as tokens) and the
# env names it left out; $null without a live settings.json.
function Get-PortableSetting {
    if (-not (Test-Path -LiteralPath $LiveSettingsPath)) { return $null }
    $settings = Get-Content -LiteralPath $LiveSettingsPath -Raw | ConvertFrom-Json -AsHashtable -Depth 50
    $secretNames = @()
    if ($settings.Contains('env') -and $settings['env'] -is [System.Collections.IDictionary]) {
        $secretNames = @(Get-SecretEnvName $settings['env'])
        foreach ($name in $secretNames + $PcDerivedEnvKeys) { $settings['env'].Remove($name) }
    }
    foreach ($key in $NonPortableTopLevelKeys) { $settings.Remove($key) }
    $portable = ConvertTo-PortableNode $settings
    Merge-RepoSetting $portable
    $text =(($portable | ConvertTo-Json -Depth 50) + "`n") -replace "`r`n", "`n"
    return [ordered]@{ text = $text; secretNames = $secretNames }
}

function Export-Setting($Export) {
    if (-not $Export) { Write-Output 'absent: settings.json'; return }
    Write-Utf8LfFile (Join-Path $Target 'settings.json') $Export['text']
    $meta = [ordered]@{ secretEnvKeys = $Export['secretNames']; tokens = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes' } }
    Write-Utf8LfFile (Join-Path $Target 'settings.meta.json') (($meta | ConvertTo-Json -Depth 10) + "`n")
    Write-Output "settings.json exported ($($Export['secretNames'].Count) secret env key(s) left out)"
}

# The repo copy of a file sync rebuilds (what the last sync wrote, or a pull); $null when there is none.
function Read-RepoJson([string]$Name) {
    $path = Join-Path $Target $Name
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    return Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable -Depth 50
}

function Get-InventoryPluginId {
    # the live inventory: the folder mirror copies it into the repo only after the exports are built
    $inventoryPath = Join-Path $ConfigDir 'skills\fresh-pc-setup\inventory.json'
    if (-not (Test-Path -LiteralPath $inventoryPath)) { $inventoryPath = Join-Path $Target 'skills\fresh-pc-setup\inventory.json' }
    if (-not (Test-Path -LiteralPath $inventoryPath)) { return @() }
    return @((Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10)['plugins'] | ForEach-Object { $_['id'] })
}

# Inventory plugins this PC did not install stay in plugins.json, so a sync from a lean PC does not drop them.
function Get-UninstalledInventoryPlugin([string[]]$InstalledIds) {
    $previous = Read-RepoJson 'plugins.json'
    if ($previous -isnot [System.Collections.IDictionary]) { return @() }
    $inventoryIds = Get-InventoryPluginId
    return @(@($previous['plugins']) | Where-Object { $_ -and $_['id'] -in $inventoryIds -and $_['id'] -notin $InstalledIds })
}

# enabledPlugins in the repo's order: the live values, the repo's entries for inventory plugins this PC did not
# install (bootstrap leaves unchosen ones out here, but other PCs that chose them need the entry), then live entries
# the repo lacks.
function Merge-RepoEnabledPlugin($Live, $Repo) {
    $inventoryIds = Get-InventoryPluginId
    $merged = [ordered]@{}
    foreach ($pluginId in @($Repo.Keys)) {
        if ($Live.Contains($pluginId)) { $merged[$pluginId] = $Live[$pluginId] }
        elseif ($pluginId -in $inventoryIds) { $merged[$pluginId] = $Repo[$pluginId] }
    }
    foreach ($pluginId in @($Live.Keys)) { if (-not $merged.Contains($pluginId)) { $merged[$pluginId] = $Live[$pluginId] } }
    return $merged
}

# A live list in the repo's order, entries the repo lacks at the end: bootstrap's union puts this PC's own rules
# first, which would reorder the repo copy on every sync. Rules are compared case-sensitively.
function Select-RepoOrder($Live, $Repo) {
    $liveItems = @($Live)
    $ordered = [System.Collections.Generic.List[object]]::new()
    foreach ($item in @($Repo)) { if ($item -cin $liveItems -and $item -cnotin $ordered) { $ordered.Add($item) } }
    foreach ($item in $liveItems) { if ($item -cnotin $ordered) { $ordered.Add($item) } }
    return , $ordered.ToArray()
}

# The parts of the portable settings whose order or lean-PC gaps would otherwise churn the repo copy.
function Merge-RepoSetting($Portable) {
    $repo = Read-RepoJson 'settings.json'
    if ($repo -isnot [System.Collections.IDictionary]) { return }
    if ($repo['enabledPlugins'] -is [System.Collections.IDictionary]) {
        $live = if ($Portable['enabledPlugins'] -is [System.Collections.IDictionary]) { $Portable['enabledPlugins'] } else { [ordered]@{} }
        $merged = Merge-RepoEnabledPlugin $live $repo['enabledPlugins']
        if ($merged.Count -gt 0) { $Portable['enabledPlugins'] = $merged }
    }
    $livePermissions = $Portable['permissions']
    $repoPermissions = $repo['permissions']
    if ($livePermissions -isnot [System.Collections.IDictionary] -or $repoPermissions -isnot [System.Collections.IDictionary]) { return }
    foreach ($key in @($livePermissions.Keys)) {
        if ($livePermissions[$key] -is [System.Collections.IList] -and $repoPermissions[$key] -is [System.Collections.IList]) {
            $livePermissions[$key] = Select-RepoOrder $livePermissions[$key] $repoPermissions[$key]
        }
    }
}

# The plugins.json text sync writes; $null when claude is not on PATH.
function Get-PortablePlugin {
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { return $null }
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
    # by id (ordinal), so installed plugins and the ones kept from the repo copy do not trade places between PCs
    $pluginIds = [string[]]@($portablePlugins | ForEach-Object { $_['id'] })
    [Array]::Sort($pluginIds, $portablePlugins, [StringComparer]::Ordinal)
    $document = [ordered]@{ marketplaces = @($portableMarketplaces); plugins = @($portablePlugins) }
    $text = (($document | ConvertTo-Json -Depth 10) + "`n") -replace "`r`n", "`n"
    return [ordered]@{ text = $text; summary = "$($document.marketplaces.Count) marketplace(s), $($document.plugins.Count) plugin(s)" }
}

function Export-Plugin($Export) {
    if (-not $Export) { Write-Output 'skip: plugins.json (claude not on PATH)'; return }
    Write-Utf8LfFile (Join-Path $Target 'plugins.json') $Export['text']
    Write-Output "plugins.json exported ($($Export['summary']))"
}

# settings.json and plugins.json are rebuilt from the live config, not copied: the repo copy is ahead when it differs
# from what sync would write and is newer than every live file it is rebuilt from.
function Test-RepoAheadExport([string]$Name, $Export, [string[]]$LivePaths) {
    $repoPath = Join-Path $Target $Name
    if (-not $Export -or -not (Test-Path -LiteralPath $repoPath)) { return $false }
    $repoText = [IO.File]::ReadAllText($repoPath) -replace "`r`n", "`n"
    if ($repoText -eq $Export['text']) { return $false }
    $repoTime = (Get-Item -LiteralPath $repoPath).LastWriteTimeUtc
    $newerLive = @($LivePaths | Where-Object { (Test-Path -LiteralPath $_) -and (Get-Item -LiteralPath $_).LastWriteTimeUtc -ge $repoTime })
    return $newerLive.Count -eq 0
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
$settingExport = Get-PortableSetting
$pluginExport = Get-PortablePlugin
$repoAhead = Get-RepoAheadFile
if (Test-RepoAheadExport 'settings.json' $settingExport @($LiveSettingsPath)) { $repoAhead.Add('settings.json') }
if (Test-RepoAheadExport 'plugins.json' $pluginExport $LivePluginStatePaths) { $repoAhead.Add('plugins.json') }
if ($repoAhead.Count -gt 0) {
    $message = "$($repoAhead.Count) repo file(s) are newer than the live copy or missing from it; run bootstrap.ps1 first, or -Force to overwrite: $($repoAhead -join ', ')"
    if (-not $Force -and -not $DryRun) { throw $message }
    Write-Warning $message
}
Export-TopFile 'CLAUDE.md'
foreach ($folder in $TreeFolders) { Sync-Folder (Join-Path $ConfigDir $folder) (Join-Path $Target $folder) }
Export-Setting $settingExport
Export-Plugin $pluginExport
if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Output '--- git status (claude/)'
    $PSNativeCommandUseErrorActionPreference = $false
    git -C $RepoDir -c color.ui=never status --short -- claude
}

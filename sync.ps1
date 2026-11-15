#Requires -Version 7.3
<#
.SYNOPSIS
Copies the live OpenCode config (~/.config/opencode) into this repo's opencode/ folder, so git shows what changed.
.DESCRIPTION
Run it on the PC whose config is the source of truth, then review `git status` and commit.
No secret reaches the repo: values of opencode.json mcp headers/environment and of env.json whose name or value looks
secret are left out (their names go to opencode/opencode.meta.json), the per-PC keys (model, small_model, provider,
providers, enabled_providers, disabled_providers, username, shell and each agent's model and variant) are left out, and this
PC's config-dir path is replaced by the tokens <CFG> and <CFGW>.
Never copied: auth.json and every other file of OpenCode's data folder (it is not in the config dir), node_modules,
package.json and bun.lock (OpenCode's own plugin installs), rules/machine.md, pc-profile.json, repo-files.json, *.bak-* files.
.EXAMPLE
pwsh -NoProfile -NonInteractive -File .\sync.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$ConfigDir = (& { if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'opencode' } else { Join-Path $HOME '.config\opencode' } }),
    [string]$RepoDir = $PSScriptRoot,
    [switch]$DryRun,
    # Overwrite repo files that are newer than the live copy (changes bootstrap.ps1 has not applied yet).
    [switch]$Force
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$TreeFolders = @('skills', 'agents', 'commands', 'plugins', 'hooks', 'scripts')
$TopFiles = @('AGENTS.md')
$ExcludedFolderNames = @('.trash', 'node_modules', '__pycache__', '.venv')
# The rest are the secret files the repo's .gitignore also ignores (robocopy has no "except", so a .env.example under a
# synced folder stays out too). package.json and bun.lock appear in the config dir when OpenCode installs plugins.
$ExcludedFilePatterns = @('*.bak-*', '*.log', '*.tmp', 'package.json', 'bun.lock', 'package-lock.json', '.env', '.env.*',
    '.envrc', 'mise.local.toml', '*.pem', '*.key', 'id_rsa*', 'credentials.json', 'auth.json', 'mcp-auth.json', 'settings.local.json')
# A value stays on this PC (only its name goes to opencode.meta.json) when its name or its value looks secret.
# Short words count only as a whole _-separated part of the name (NODE_PATH, PYTHONPATH and AUTO_CONNECT are not secrets).
$SecretNamePattern = '(?i)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|HEADER|COOKIE|SESSION)|(^|_)(PAT|PWD|DSN|CONN|CONNSTR|CONNECTION)(_|$)'
# Matched case-sensitively; (?i) marks the patterns that ignore case. The last one is only for names under an
# mcp server's headers/environment, where one long random-looking word is a token.
$SecretValuePatterns = @(
    # an Authorization value, alone or inside a header list
    '(?i)\b(Bearer|Basic)\s+\S'
    # a URL with user:password@
    '(?i)[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@'
    # a known token prefix (sk- also covers sk-ant-)
    '(?<![A-Za-z0-9])(ghp_|gho_|ghs_|github_pat_|sk-|xox[abpsr]-|AKIA|AIza|glpat-|npm_)[A-Za-z0-9_-]{8,}'
    # a JWT
    'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.'
)
$LongWordPattern = '^(?=[^0-9]*[0-9])(?=[^A-Za-z]*[A-Za-z])[A-Za-z0-9+/=_-]{32,}$'
# {env:NAME} and {file:path} only name where a value comes from; they hold no secret themselves.
$ReferencePattern = '\{(env|file):[^}]*\}'
$ForwardToken = '<CFG>'
$BackslashToken = '<CFGW>'
# Per-PC keys of opencode.json: providers and models differ on every PC (credentials are in OpenCode's data folder),
# username is the person, and shell is this PC's Git Bash path (bootstrap.ps1 writes it). OpenCode 2 names agents
# `agents` (OpenCode 1: `agent`); a model there carries its variant as provider/model#variant.
$NonPortableTopLevelKeys = @('model', 'small_model', 'provider', 'providers', 'enabled_providers', 'disabled_providers', 'username', 'shell')
$NonPortableAgentKeys = @('model', 'variant')
$AgentMapKeys = @('agents', 'agent')

$ConfigDirAsGiven = $ConfigDir.TrimEnd('\', '/')
$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$Target = Join-Path $RepoDir 'opencode'
# The config dir only as a whole path: followed by a separator, the end, or a character that does not continue a
# folder name (space, quote, bracket, wildcard), so a sibling such as opencode-other keeps its path.
$WholePathEnd = '(?=$|[\\/\s"''`;,|()<>\[\]{}*?:])'
# GetFullPath expands an 8.3 short name (C:\Users\RUNNER~1), while the config may hold the form the caller gave: both count.
$ConfigDirForms = @(@($ConfigDir, $ConfigDirAsGiven) | Where-Object { [IO.Path]::IsPathRooted($_) } | Select-Object -Unique)
function Get-ConfigDirPattern([string]$Separator) {
    $alternatives = @($ConfigDirForms | ForEach-Object { [regex]::Escape($_.Replace('\', '/').Replace('/', $Separator)) })
    return '(?i)(?:' + ($alternatives -join '|') + ')' + $WholePathEnd
}
$ForwardConfigDirPattern = Get-ConfigDirPattern '/'
$BackslashConfigDirPattern = Get-ConfigDirPattern '\'
$LiveConfigPath = Join-Path $ConfigDir 'opencode.json'
$LiveEnvPath = Join-Path $ConfigDir 'env.json'
# The script's own copy, not -RepoDir's: a scratch -RepoDir need not hold the scripts.
. (Join-Path $PSScriptRoot 'opencode\skills\fresh-pc-setup\scripts\shared.ps1')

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
    $repoFiles = @($TopFiles | ForEach-Object { Get-Item -LiteralPath (Join-Path $Target $_) -ErrorAction SilentlyContinue })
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
        foreach ($key in @($Node.Keys)) { $copy[(ConvertTo-PortableNode $key)] = ConvertTo-PortableNode $Node[$key] }
        return $copy
    }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { $list.Add((ConvertTo-PortableNode $item)) }
        return , $list
    }
    return $Node
}

function Test-SecretValue([string]$Value, [bool]$IncludeLongWord) {
    $trimmed = ([regex]::Replace($Value, $ReferencePattern, '')).Trim()
    if (@($SecretValuePatterns | Where-Object { $trimmed -cmatch $_ }).Count -gt 0) { return $true }
    return $IncludeLongWord -and $trimmed -cmatch $LongWordPattern
}

# Names of the entries of a name -> string map that the repo copy leaves out, sorted.
function Get-SecretName([System.Collections.IDictionary]$Map) {
    $names = foreach ($name in @($Map.Keys)) {
        $value = "$($Map[$name])"
        $isReference = $value -match $ReferencePattern -and ([regex]::Replace($value, $ReferencePattern, '')).Trim() -in @('', 'Bearer', 'Basic')
        if ($isReference) { continue }
        if ($name -match $SecretNamePattern -or (Test-SecretValue $value $true)) { $name }
    }
    return @($names | Sort-Object)
}

# Walks a parsed config and removes string values that carry a token, whatever their key; returns the dotted paths.
function Clear-TokenValue($Node, [string]$Path, [System.Collections.Generic.List[string]]$Removed) {
    if ($Node -is [System.Collections.IDictionary]) {
        foreach ($key in @($Node.Keys)) {
            if ($Node[$key] -is [string]) {
                if (Test-SecretValue $Node[$key] $false) { $Node.Remove($key); $Removed.Add("$Path.$key".TrimStart('.')) }
            }
            else { Clear-TokenValue $Node[$key] "$Path.$key" $Removed }
        }
    }
    elseif ($Node -is [System.Collections.IList]) {
        for ($index = 0; $index -lt $Node.Count; $index++) { Clear-TokenValue $Node[$index] "$Path.$index" $Removed }
    }
}

# The server map of an opencode.json: mcp.servers in OpenCode 2, the mcp map itself in OpenCode 1; $null without one.
function Get-McpServerMap($Config) {
    if ($Config -isnot [System.Collections.IDictionary] -or $Config['mcp'] -isnot [System.Collections.IDictionary]) { return $null }
    if ($Config['mcp'].Contains('servers')) {
        if ($Config['mcp']['servers'] -is [System.Collections.IDictionary]) { return $Config['mcp']['servers'] }
        return $null
    }
    return $Config['mcp']
}

# The opencode.json text sync writes (per-PC keys and secret-looking values left out, paths as tokens) and the dotted
# paths of the values it left out; $null without a live opencode.json.
function Get-PortableConfig {
    if (-not (Test-Path -LiteralPath $LiveConfigPath)) { return $null }
    $config = Get-Content -LiteralPath $LiveConfigPath -Raw | ConvertFrom-Json -AsHashtable -Depth 50
    foreach ($key in $NonPortableTopLevelKeys) { $config.Remove($key) }
    foreach ($mapKey in $AgentMapKeys) {
        if (-not $config.Contains($mapKey) -or $config[$mapKey] -isnot [System.Collections.IDictionary]) { continue }
        foreach ($agentName in @($config[$mapKey].Keys)) {
            $agent = $config[$mapKey][$agentName]
            if ($agent -is [System.Collections.IDictionary]) { foreach ($key in $NonPortableAgentKeys) { $agent.Remove($key) } }
            if ($agent -is [System.Collections.IDictionary] -and $agent.Count -eq 0) { $config[$mapKey].Remove($agentName) }
        }
        if ($config[$mapKey].Count -eq 0) { $config.Remove($mapKey) }
    }
    $secretPaths = [System.Collections.Generic.List[string]]::new()
    $servers = Get-McpServerMap $config
    if ($servers) {
        $prefix = if ($config['mcp'].Contains('servers')) { 'mcp.servers' } else { 'mcp' }
        foreach ($serverName in @($servers.Keys)) {
            $server = $servers[$serverName]
            if ($server -isnot [System.Collections.IDictionary]) { continue }
            foreach ($mapName in @('headers', 'environment')) {
                if (-not $server.Contains($mapName) -or $server[$mapName] -isnot [System.Collections.IDictionary]) { continue }
                foreach ($name in @(Get-SecretName $server[$mapName])) {
                    $server[$mapName].Remove($name)
                    $secretPaths.Add("$prefix.$serverName.$mapName.$name")
                }
                if ($server[$mapName].Count -eq 0) { $server.Remove($mapName) }
            }
        }
    }
    Clear-TokenValue $config '' $secretPaths
    $portable = ConvertTo-PortableNode $config
    Merge-RepoConfig $portable
    $text = (($portable | ConvertTo-Json -Depth 50) + "`n") -replace "`r`n", "`n"
    return [ordered]@{ text = $text; secretPaths = @($secretPaths | Sort-Object -Unique) }
}

# The env.json text sync writes and the names it left out; $null without a live env.json.
function Get-PortableEnv {
    if (-not (Test-Path -LiteralPath $LiveEnvPath)) { return $null }
    $environment = Get-Content -LiteralPath $LiveEnvPath -Raw | ConvertFrom-Json -AsHashtable -Depth 5
    $secretNames = @(Get-SecretName $environment)
    foreach ($name in $secretNames) { $environment.Remove($name) }
    $text = (($environment | ConvertTo-Json -Depth 5) + "`n") -replace "`r`n", "`n"
    return [ordered]@{ text = $text; secretNames = $secretNames }
}

# The repo copy of a file sync rebuilds (what the last sync wrote, or a pull); $null when there is none.
function Read-RepoJson([string]$Name) {
    $path = Join-Path $Target $Name
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    return Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable -Depth 50
}

function Get-InventoryMcpId {
    # the live inventory: the folder mirror copies it into the repo only after the exports are built
    $inventoryPath = Join-Path $ConfigDir 'skills\fresh-pc-setup\inventory.json'
    if (-not (Test-Path -LiteralPath $inventoryPath)) { $inventoryPath = Join-Path $Target 'skills\fresh-pc-setup\inventory.json' }
    if (-not (Test-Path -LiteralPath $inventoryPath)) { return @() }
    return @((Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json -AsHashtable -Depth 10)['mcp'] | ForEach-Object { $_['id'] })
}

# Inventory MCP servers this PC did not choose stay in the repo copy, so a sync from a lean PC does not drop them;
# the repo's order is kept, servers the repo lacks come last.
function Merge-RepoMcp($Live, $Repo) {
    $inventoryIds = Get-InventoryMcpId
    $merged = [ordered]@{}
    foreach ($name in @($Repo.Keys)) {
        if ($Live.Contains($name)) { $merged[$name] = $Live[$name] }
        elseif ($name -in $inventoryIds) { $merged[$name] = $Repo[$name] }
    }
    foreach ($name in @($Live.Keys)) { if (-not $merged.Contains($name)) { $merged[$name] = $Live[$name] } }
    return $merged
}

# The parts of the portable config whose lean-PC gaps would otherwise churn the repo copy.
function Merge-RepoConfig($Portable) {
    $repo = Read-RepoJson 'opencode.json'
    if ($repo -isnot [System.Collections.IDictionary]) { return }
    $repoServers = Get-McpServerMap $repo
    if (-not $repoServers) { return }
    $liveServers = Get-McpServerMap $Portable
    if (-not $liveServers) { $liveServers = [ordered]@{} }
    $merged = Merge-RepoMcp $liveServers $repoServers
    if ($merged.Count -eq 0) { return }
    # A live OpenCode 1 map (servers directly under mcp) is written in the OpenCode 2 shape, like the repo copy.
    if ($Portable['mcp'] -isnot [System.Collections.IDictionary] -or -not $Portable['mcp'].Contains('servers')) { $Portable['mcp'] = [ordered]@{} }
    $Portable['mcp']['servers'] = $merged
}

function Export-Config($Export) {
    if (-not $Export) { Write-Output 'absent: opencode.json'; return }
    Write-Utf8LfFile (Join-Path $Target 'opencode.json') $Export['text']
    Write-Output "opencode.json exported ($($Export['secretPaths'].Count) secret value(s) left out)"
}

function Export-Env($Export) {
    if (-not $Export) { Write-Output 'absent: env.json'; return }
    Write-Utf8LfFile (Join-Path $Target 'env.json') $Export['text']
    Write-Output "env.json exported ($($Export['secretNames'].Count) secret env key(s) left out)"
}

function Export-Meta($ConfigExport, $EnvExport) {
    $secretPaths = if ($ConfigExport) { @($ConfigExport['secretPaths']) } else { @() }
    $secretNames = if ($EnvExport) { @($EnvExport['secretNames']) } else { @() }
    $meta = [ordered]@{
        secretEnvKeys    = $secretNames
        secretConfigKeys = $secretPaths
        tokens           = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes' }
    }
    Write-Utf8LfFile (Join-Path $Target 'opencode.meta.json') (($meta | ConvertTo-Json -Depth 10) + "`n")
}

# opencode.json and env.json are rebuilt from the live files, not copied: the repo copy is ahead when it differs from
# what sync would write and is newer than the live file it is rebuilt from.
function Test-RepoAheadExport([string]$Name, $Export, [string]$LivePath) {
    $repoPath = Join-Path $Target $Name
    if (-not $Export -or -not (Test-Path -LiteralPath $repoPath)) { return $false }
    $repoText = [IO.File]::ReadAllText($repoPath) -replace "`r`n", "`n"
    if ($repoText -eq $Export['text']) { return $false }
    $repoTime = (Get-Item -LiteralPath $repoPath).LastWriteTimeUtc
    return -not ((Test-Path -LiteralPath $LivePath) -and (Get-Item -LiteralPath $LivePath).LastWriteTimeUtc -ge $repoTime)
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
$configExport = Get-PortableConfig
$envExport = Get-PortableEnv
$repoAhead = Get-RepoAheadFile
if (Test-RepoAheadExport 'opencode.json' $configExport $LiveConfigPath) { $repoAhead.Add('opencode.json') }
if (Test-RepoAheadExport 'env.json' $envExport $LiveEnvPath) { $repoAhead.Add('env.json') }
if ($repoAhead.Count -gt 0) {
    $message = "$($repoAhead.Count) repo file(s) are newer than the live copy or missing from it; run bootstrap.ps1 first, or -Force to overwrite: $($repoAhead -join ', ')"
    if (-not $Force -and -not $DryRun) { throw $message }
    Write-Warning $message
}
foreach ($topFile in $TopFiles) { Export-TopFile $topFile }
foreach ($folder in $TreeFolders) { Sync-Folder (Join-Path $ConfigDir $folder) (Join-Path $Target $folder) }
Export-Config $configExport
Export-Env $envExport
Export-Meta $configExport $envExport
if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Output '--- git status (opencode/)'
    $PSNativeCommandUseErrorActionPreference = $false
    git -C $RepoDir -c color.ui=never status --short -- opencode
}

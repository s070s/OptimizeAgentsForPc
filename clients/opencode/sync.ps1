# OpenCode part of sync.ps1 (dot-sourced by it): opencode.json, env.json and opencode.meta.json rebuilt from the live
# config. Left out: the per-PC keys (model, small_model, provider, providers, enabled_providers, disabled_providers,
# username, shell and each agent's model and variant) and secret-looking values. Uses sync.ps1's helpers and state:
# $ConfigDir, ConvertTo-PortableNode, Test-SecretValue, Get-SecretName, Read-RepoJson, Read-SyncInventory,
# ConvertTo-ExportRecord.

# Per-PC keys of opencode.json: providers and models differ on every PC (credentials are in OpenCode's data folder),
# username is the person, and shell is this PC's Git Bash path (install.ps1 writes it). OpenCode 2 names agents
# `agents` (OpenCode 1: `agent`); a model there carries its variant as provider/model#variant.
$NonPortableTopLevelKeys = @('model', 'small_model', 'provider', 'providers', 'enabled_providers', 'disabled_providers', 'username', 'shell')
$NonPortableAgentKeys = @('model', 'variant')
$AgentMapKeys = @('agents', 'agent')
$LiveConfigPath = Join-Path $ConfigDir 'opencode.json'
$LiveEnvPath = Join-Path $ConfigDir 'env.json'

# Walks a parsed config and removes string values that carry a token, whatever their key; returns the dotted paths.
function Clear-TokenValue($Node, [string]$Path, [System.Collections.Generic.List[string]]$Removed) {
    if ($Node -is [System.Collections.IDictionary]) {
        foreach ($key in @($Node.Keys)) {
            if ($Node[$key] -is [string]) {
                if (Test-SecretValue $Node[$key] $false) { $Node.Remove($key); $Removed.Add("$Path.$key".TrimStart('.')) }
            }
            else { Clear-TokenValue -Node $Node[$key] -Path "$Path.$key" -Removed $Removed }
        }
    }
    elseif ($Node -is [System.Collections.IList]) {
        for ($index = 0; $index -lt $Node.Count; $index++) { Clear-TokenValue -Node $Node[$index] -Path "$Path.$index" -Removed $Removed }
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

function Get-InventoryMcpId {
    $inventory = Read-SyncInventory
    if (-not $inventory -or -not $inventory.Contains('mcp')) { return @() }
    return @($inventory['mcp'] | ForEach-Object { $_['id'] })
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

# The opencode.json text sync writes and the dotted paths of the values it left out; $null without a live opencode.json.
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
    Clear-TokenValue -Node $config -Path '' -Removed $secretPaths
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

function Get-ClientExport {
    $config = Get-PortableConfig
    if ($config) { ConvertTo-ExportRecord 'opencode.json' $config.text @($LiveConfigPath) $true "opencode.json exported ($($config.secretPaths.Count) secret value(s) left out)" }
    else { ConvertTo-ExportRecord 'opencode.json' $null @() $false 'absent: opencode.json' }
    $environment = Get-PortableEnv
    if ($environment) { ConvertTo-ExportRecord 'env.json' $environment.text @($LiveEnvPath) $true "env.json exported ($($environment.secretNames.Count) secret env key(s) left out)" }
    else { ConvertTo-ExportRecord 'env.json' $null @() $false 'absent: env.json' }
    $meta = [ordered]@{
        secretEnvKeys    = @(if ($environment) { $environment.secretNames })
        secretConfigKeys = @(if ($config) { $config.secretPaths })
        tokens           = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes' }
    }
    ConvertTo-ExportRecord 'opencode.meta.json' (($meta | ConvertTo-Json -Depth 10) + "`n") @() $false ''
}

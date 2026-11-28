# GitHub Copilot CLI part of sync.ps1 (dot-sourced by it): settings.json, mcp-config.json and copilot.meta.json
# rebuilt from the live config. Never read: config.json (the CLI's own state: sign-in, trusted folders) and
# permissions-config.json (this PC's saved approvals). Left out: the per-PC keys (model, effortLevel, the enabled and
# disabled MCP server lists, each subagent's model, inline hooks) and secret-looking values. Uses sync.ps1's helpers and state:
# $ConfigDir, ConvertTo-PortableNode, Clear-TokenValue, Clear-IncompleteListItem, Get-SecretName, Read-RepoLayout,
# Format-LayoutJson, Read-RepoJson, Get-PreviousMetaList, Read-SyncInventory, ConvertTo-ExportRecord. Both files keep the repo copy's layout, so a sync that changes nothing
# leaves them byte for byte as they were.

# Per-PC keys of settings.json: the model and effort follow this PC's subscription; which MCP servers run is this PC's
# choice (install.ps1 writes disabledMcpServers for the inventory servers it adds). Inline hooks are this PC's own:
# the repo's hooks are edited in clients/copilot/files/ and installed as hooks/optimize-agents.json.
$NonPortableSettingKeys = @('model', 'effortLevel', 'disabledMcpServers', 'enabledMcpServers', 'trustedFolders', 'hooks', 'disableAllHooks', 'disabledHooks')
$NonPortableSubagentKeys = @('model')
# The home dir becomes <HOME> and <HOMEW> (sync.ps1; installer/common.ps1 expands them), and in the ignored skill
# locations of settings.json it becomes ~, which Copilot expands itself (docs/CLIENT-FACTS.md).
$HomeRelativeSettingKeys = @('ignoredSkillsLocations')
# The name -> value maps of an MCP server entry that may hold a token.
$ServerSecretMaps = @('headers', 'env')
$LiveSettingPath = Join-Path $ConfigDir 'settings.json'
$LiveMcpPath = Join-Path $ConfigDir 'mcp-config.json'

function Get-InventoryMcpId {
    $inventory = Read-SyncInventory
    if (-not $inventory -or -not $inventory.Contains('mcp')) { return @() }
    return @($inventory['mcp'] | ForEach-Object { $_['id'] })
}

# A list of paths after ConvertTo-PortableNode: a path under the home dir (<HOME>/x or <HOMEW>\x) as ~/x.
function ConvertTo-HomeRelativeList($Paths) {
    $converted = [System.Collections.Generic.List[object]]::new()
    foreach ($path in $Paths) {
        if ($path -is [string] -and $path -match '^<HOMEW?>') { $path = ($path -replace '^<HOMEW?>', '~').Replace('\', '/') }
        if (-not $converted.Contains($path)) { $converted.Add($path) }
    }
    return , $converted
}

# The settings.json text sync writes and the dotted paths of the values it left out; $null without a live file.
function Get-PortableSetting {
    if (-not (Test-Path -LiteralPath $LiveSettingPath)) { return $null }
    $settings = ConvertFrom-JsonText (Get-Content -LiteralPath $LiveSettingPath -Raw)
    foreach ($key in $NonPortableSettingKeys) { $settings.Remove($key) }
    $agents = if ($settings['subagents'] -is [System.Collections.IDictionary]) { $settings['subagents']['agents'] } else { $null }
    if ($agents -is [System.Collections.IDictionary]) {
        foreach ($agentName in @($agents.Keys)) {
            $agent = $agents[$agentName]
            if ($agent -is [System.Collections.IDictionary]) { foreach ($key in $NonPortableSubagentKeys) { $agent.Remove($key) } }
            if ($agent -is [System.Collections.IDictionary] -and $agent.Count -eq 0) { $agents.Remove($agentName) }
        }
    }
    $secretPaths = [System.Collections.Generic.List[string]]::new()
    Clear-TokenValue -Node $settings -Path '' -Removed $secretPaths
    Clear-IncompleteListItem $settings @($secretPaths)
    $portable = ConvertTo-PortableNode $settings
    foreach ($key in $HomeRelativeSettingKeys) {
        if ($portable.Contains($key) -and $portable[$key] -is [System.Collections.IList]) { $portable[$key] = ConvertTo-HomeRelativeList $portable[$key] }
    }
    return [ordered]@{ text = Format-LayoutJson -Document $portable -Template (Read-RepoLayout 'settings.json'); secretPaths = @($secretPaths | Sort-Object -Unique) }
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

# The mcp-config.json text sync writes and the dotted paths of the values it left out; $null without a live file.
function Get-PortableMcpConfig {
    if (-not (Test-Path -LiteralPath $LiveMcpPath)) { return $null }
    $config = ConvertFrom-JsonText (Get-Content -LiteralPath $LiveMcpPath -Raw)
    $secretPaths = [System.Collections.Generic.List[string]]::new()
    $SecretListFlagByPath.Clear()
    $servers = if ($config['mcpServers'] -is [System.Collections.IDictionary]) { $config['mcpServers'] } else { [ordered]@{} }
    foreach ($serverName in @($servers.Keys)) {
        $server = $servers[$serverName]
        if ($server -isnot [System.Collections.IDictionary]) { continue }
        foreach ($mapName in $ServerSecretMaps) {
            if (-not $server.Contains($mapName) -or $server[$mapName] -isnot [System.Collections.IDictionary]) { continue }
            foreach ($name in @(Get-SecretName $server[$mapName])) {
                $server[$mapName].Remove($name)
                $secretPaths.Add("mcpServers.$serverName.$mapName.$name")
            }
            if ($server[$mapName].Count -eq 0) { $server.Remove($mapName) }
        }
    }
    Clear-TokenValue -Node $config -Path '' -Removed $secretPaths
    Clear-IncompleteListItem $config @($secretPaths)
    $portable = ConvertTo-PortableNode $config
    $repoLayout = Read-RepoLayout 'mcp-config.json'
    $repoServers = if ($repoLayout -and $repoLayout.document['mcpServers'] -is [System.Collections.IDictionary]) { $repoLayout.document['mcpServers'] } else { $null }
    $liveServers = if ($portable['mcpServers'] -is [System.Collections.IDictionary]) { $portable['mcpServers'] } else { [ordered]@{} }
    if ($repoServers) { $portable['mcpServers'] = Merge-RepoMcp $liveServers $repoServers }
    return [ordered]@{ text = Format-LayoutJson -Document $portable -Template $repoLayout; secretPaths = @($secretPaths | Sort-Object -Unique); listFlags = Get-SecretListFlagMap $secretPaths }
}

function Get-ClientExport {
    $settings = Get-PortableSetting
    if ($settings) { ConvertTo-ExportRecord 'settings.json' $settings.text @($LiveSettingPath) $true "settings.json exported ($($settings.secretPaths.Count) secret value(s) left out)" }
    else { ConvertTo-ExportRecord 'settings.json' $null @() $false 'absent: settings.json' }
    $mcpConfig = Get-PortableMcpConfig
    if ($mcpConfig) { ConvertTo-ExportRecord 'mcp-config.json' $mcpConfig.text @($LiveMcpPath) $true "mcp-config.json exported ($($mcpConfig.secretPaths.Count) secret value(s) left out)" }
    else { ConvertTo-ExportRecord 'mcp-config.json' $null @() $false 'absent: mcp-config.json' }
    # the meta file only with an export; the names of a file not exported this time stay as the repo copy has them
    if (-not $settings -and -not $mcpConfig) { return }
    $previous = Read-RepoJson 'copilot.meta.json'
    $meta = [ordered]@{
        secretSettingKeys = @(if ($settings) { $settings.secretPaths } else { Get-PreviousMetaList $previous 'secretSettingKeys' })
        secretConfigKeys  = @(if ($mcpConfig) { $mcpConfig.secretPaths } else { Get-PreviousMetaList $previous 'secretConfigKeys' })
        tokens            = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes'; $HomeForwardToken = 'home dir with forward slashes'; $HomeBackslashToken = 'home dir with backslashes' }
    }
    # the flag map only when a secret list item has one (a meta without it stays as it was)
    $listFlags = if ($mcpConfig) { $mcpConfig.listFlags } else { Get-PreviousMetaMap $previous 'secretListFlags' }
    if ($listFlags.Count -gt 0) { $meta.Insert(2, 'secretListFlags', $listFlags) }
    ConvertTo-ExportRecord 'copilot.meta.json' (($meta | ConvertTo-Json -Depth 10) + "`n") @() $false ''
}

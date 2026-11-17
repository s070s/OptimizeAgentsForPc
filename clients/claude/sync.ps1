# Claude Code part of sync.ps1 (dot-sourced by it): settings.json, settings.meta.json and plugins.json rebuilt from
# the live config. Uses sync.ps1's helpers and state: $ConfigDir, $Target, ConvertTo-PortableNode, Get-SecretName,
# Read-RepoJson, Read-SyncInventory, ConvertTo-ExportRecord, and Invoke-ClaudeJson from the rendered shared.ps1.

$PluginIdsNotPortable = '@synced$|@inline$|@skills-dir$'
# Keys the app regenerates per PC (autoMode holds a profile naming local repos); they never leave the PC.
$NonPortableTopLevelKeys = @('autoMode')
# env keys install.ps1 derives from each PC's hardware and Git install.
$PcDerivedEnvKeys = @('CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS', 'CLAUDE_CODE_GIT_BASH_PATH')
$LiveSettingsPath = Join-Path $ConfigDir 'settings.json'
# Where Claude Code keeps what plugins.json is rebuilt from: enabledPlugins, installed plugins, marketplaces.
$LivePluginStatePaths = @($LiveSettingsPath, (Join-Path $ConfigDir 'plugins\installed_plugins.json'), (Join-Path $ConfigDir 'plugins\known_marketplaces.json'))

function Get-InventoryPluginId {
    $inventory = Read-SyncInventory
    if (-not $inventory -or -not $inventory.Contains('plugins')) { return @() }
    return @($inventory['plugins'] | ForEach-Object { $_['id'] })
}

# Inventory plugins this PC did not install stay in plugins.json, so a sync from a lean PC does not drop them.
function Get-UninstalledInventoryPlugin([string[]]$InstalledIds) {
    $previous = Read-RepoJson 'plugins.json'
    if ($previous -isnot [System.Collections.IDictionary]) { return @() }
    $inventoryIds = Get-InventoryPluginId
    return @(@($previous['plugins']) | Where-Object { $_ -and $_['id'] -in $inventoryIds -and $_['id'] -notin $InstalledIds })
}

# enabledPlugins in the repo's order: the live values, the repo's entries for inventory plugins this PC did not
# install (install.ps1 leaves unchosen ones out here, but other PCs that chose them need the entry), then live entries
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

# A live list in the repo's order, entries the repo lacks at the end: the install's union puts this PC's own rules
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

# The settings.json text sync writes (secret-looking env values and per-PC keys left out, paths as tokens) and the
# env names it left out; $null without a live settings.json.
function Get-PortableSetting {
    if (-not (Test-Path -LiteralPath $LiveSettingsPath)) { return $null }
    $settings = Get-Content -LiteralPath $LiveSettingsPath -Raw | ConvertFrom-Json -AsHashtable -Depth 50
    $secretNames = @()
    if ($settings.Contains('env') -and $settings['env'] -is [System.Collections.IDictionary]) {
        $secretNames = @(Get-SecretName $settings['env'])
        foreach ($name in $secretNames + $PcDerivedEnvKeys) { $settings['env'].Remove($name) }
    }
    foreach ($key in $NonPortableTopLevelKeys) { $settings.Remove($key) }
    $portable = ConvertTo-PortableNode $settings
    Merge-RepoSetting $portable
    $text = (($portable | ConvertTo-Json -Depth 50) + "`n") -replace "`r`n", "`n"
    return [ordered]@{ text = $text; secretNames = $secretNames }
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

function Get-ClientExport {
    $setting = Get-PortableSetting
    if ($setting) {
        ConvertTo-ExportRecord 'settings.json' $setting.text @($LiveSettingsPath) $true "settings.json exported ($($setting.secretNames.Count) secret env key(s) left out)"
        $meta = [ordered]@{ secretEnvKeys = @($setting.secretNames); tokens = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes'; $HomeForwardToken = 'home dir with forward slashes'; $HomeBackslashToken = 'home dir with backslashes' } }
        ConvertTo-ExportRecord 'settings.meta.json' (($meta | ConvertTo-Json -Depth 10) + "`n") @() $false ''
    }
    else { ConvertTo-ExportRecord 'settings.json' $null @() $false 'absent: settings.json' }
    $plugin = Get-PortablePlugin
    if ($plugin) { ConvertTo-ExportRecord 'plugins.json' $plugin.text $LivePluginStatePaths $true "plugins.json exported ($($plugin.summary))" }
    else { ConvertTo-ExportRecord 'plugins.json' $null @() $false 'skip: plugins.json (claude not on PATH)' }
}

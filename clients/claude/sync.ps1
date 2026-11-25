# Claude Code part of sync.ps1 (dot-sourced by it): settings.json, settings.meta.json and plugins.json rebuilt from
# the live config. Uses sync.ps1's helpers and state: $ConfigDir, $Target, ConvertTo-PortableNode, Get-SecretName,
# Clear-TokenValue, Clear-IncompleteListItem, Read-RepoJson, Read-SyncInventory, Read-ChosenName,
# ConvertTo-ExportRecord, and Invoke-ClaudeJson from the rendered shared.ps1.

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

# True when a repo plugin this PC does not have stays in the repo copy: an inventory plugin always (a lean PC did not
# choose it), and any other plugin unless this PC's saved selection (selection.json) chose it, which means it was
# uninstalled here (a plugin another PC added and this PC never chose is not this PC's to drop).
function Test-KeptRepoPlugin([string]$PluginId, [string[]]$InventoryIds, [string[]]$ChosenNames) {
    if ($PluginId -in $InventoryIds) { return $true }
    # selection.json names a plugin by the part before @, as install.ps1's menu does
    return $PluginId.Split('@')[0] -notin $ChosenNames
}

# Repo plugins this PC did not install that stay in plugins.json (Test-KeptRepoPlugin), so a sync from a lean PC does
# not drop them.
function Get-UninstalledRepoPlugin([string[]]$InstalledIds) {
    $previous = Read-RepoJson 'plugins.json'
    if ($previous -isnot [System.Collections.IDictionary]) { return @() }
    $inventoryIds = Get-InventoryPluginId
    $chosenNames = Read-ChosenName
    return @(@($previous['plugins']) | Where-Object { $_ -and $_['id'] -notin $InstalledIds -and (Test-KeptRepoPlugin $_['id'] $inventoryIds $chosenNames) })
}

# enabledPlugins in the repo's order: the live values, the repo's entries for plugins this PC did not install that
# stay (Test-KeptRepoPlugin: install.ps1 leaves unchosen ones out here, but other PCs that chose them need the entry),
# then live entries the repo lacks.
function Merge-RepoEnabledPlugin($Live, $Repo) {
    $inventoryIds = Get-InventoryPluginId
    $chosenNames = Read-ChosenName
    $merged = [ordered]@{}
    foreach ($pluginId in @($Repo.Keys)) {
        if ($Live.Contains($pluginId)) { $merged[$pluginId] = $Live[$pluginId] }
        elseif (Test-KeptRepoPlugin $pluginId $inventoryIds $chosenNames) { $merged[$pluginId] = $Repo[$pluginId] }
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

# The settings.json text sync writes (secret-looking env values, other token values anywhere, per-PC keys left out,
# paths as tokens), the env names and the dotted paths of the other values it left out; $null without a live
# settings.json.
function Get-PortableSetting {
    if (-not (Test-Path -LiteralPath $LiveSettingsPath)) { return $null }
    $settings = Read-JsonFile $LiveSettingsPath
    if ($settings -isnot [System.Collections.IDictionary]) { $settings = [ordered]@{} }
    $secretNames = @()
    if ($settings.Contains('env') -and $settings['env'] -is [System.Collections.IDictionary]) {
        $secretNames = @(Get-SecretName $settings['env'])
        foreach ($name in $secretNames + $PcDerivedEnvKeys) { $settings['env'].Remove($name) }
    }
    foreach ($key in $NonPortableTopLevelKeys) { $settings.Remove($key) }
    $secretPaths = [System.Collections.Generic.List[string]]::new()
    Clear-TokenValue -Node $settings -Path '' -Removed $secretPaths
    Clear-IncompleteListItem $settings @($secretPaths)
    $portable = ConvertTo-PortableNode $settings
    Merge-RepoSetting $portable
    $text = (($portable | ConvertTo-Json -Depth 50) + "`n") -replace "`r`n", "`n"
    return [ordered]@{ text = $text; secretNames = $secretNames; secretPaths = @($secretPaths | Sort-Object -Unique) }
}

# The plugins.json text sync writes and the dotted paths of the values it left out (a marketplace whose address holds
# a token goes whole, as a list item without its value does); $null when claude is not on PATH.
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
    $portablePlugins = @($portablePlugins) + @(Get-UninstalledRepoPlugin @($portablePlugins | ForEach-Object { $_['id'] }))
    # by id (ordinal), so installed plugins and the ones kept from the repo copy do not trade places between PCs
    $pluginIds = [string[]]@($portablePlugins | ForEach-Object { $_['id'] })
    [Array]::Sort($pluginIds, $portablePlugins, [StringComparer]::Ordinal)
    $document = [ordered]@{ marketplaces = @($portableMarketplaces); plugins = @($portablePlugins) }
    $marketplaceNames = @($portableMarketplaces | ForEach-Object { $_['name'] })
    $secretPaths = [System.Collections.Generic.List[string]]::new()
    Clear-TokenValue -Node $document -Path '' -Removed $secretPaths
    Clear-IncompleteListItem $document @($secretPaths)
    # a marketplace is named, not numbered, so another PC's install can say which one to add by hand
    $namedSecretPaths = foreach ($path in $secretPaths) {
        if ($path -match '^marketplaces\.(\d+)\.(.+)$') { "marketplaces.$($marketplaceNames[[int]$Matches[1]]).$($Matches[2])" } else { $path }
    }
    $text = (($document | ConvertTo-Json -Depth 10) + "`n") -replace "`r`n", "`n"
    $summary = "$(@($document.marketplaces).Count) marketplace(s), $(@($document.plugins).Count) plugin(s), $($secretPaths.Count) secret value(s) left out"
    return [ordered]@{ text = $text; summary = $summary; secretPaths = @($namedSecretPaths | Sort-Object -Unique) }
}

function Get-ClientExport {
    $setting = Get-PortableSetting
    if ($setting) { ConvertTo-ExportRecord 'settings.json' $setting.text @($LiveSettingsPath) $true "settings.json exported ($($setting.secretNames.Count) secret env key(s) left out, $($setting.secretPaths.Count) other secret value(s) left out)" }
    else { ConvertTo-ExportRecord 'settings.json' $null @() $false 'absent: settings.json' }
    $plugin = Get-PortablePlugin
    if ($plugin) { ConvertTo-ExportRecord 'plugins.json' $plugin.text $LivePluginStatePaths $true "plugins.json exported ($($plugin.summary))" }
    else { ConvertTo-ExportRecord 'plugins.json' $null @() $false 'skip: plugins.json (claude not on PATH)' }
    # the meta file only with an export; the names of a part not exported this time stay as the repo copy has them
    if (-not $setting -and -not $plugin) { return }
    $previous = Read-RepoJson 'settings.meta.json'
    $meta = [ordered]@{
        secretEnvKeys     = @(if ($setting) { $setting.secretNames } else { Get-PreviousMetaList $previous 'secretEnvKeys' })
        secretSettingKeys = @(if ($setting) { $setting.secretPaths } else { Get-PreviousMetaList $previous 'secretSettingKeys' })
        secretPluginKeys  = @(if ($plugin) { $plugin.secretPaths } else { Get-PreviousMetaList $previous 'secretPluginKeys' })
        tokens            = [ordered]@{ $ForwardToken = 'config dir with forward slashes'; $BackslashToken = 'config dir with backslashes'; $HomeForwardToken = 'home dir with forward slashes'; $HomeBackslashToken = 'home dir with backslashes' }
    }
    ConvertTo-ExportRecord 'settings.meta.json' (($meta | ConvertTo-Json -Depth 10) + "`n") @() $false ''
}

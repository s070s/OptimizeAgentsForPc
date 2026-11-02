# Dot-sourced by setup.ps1 and bootstrap.ps1: reads ../inventory.json items and turns group or item names into
# item names.

# Items are named by id; plugins by their short name (superpowers for superpowers@claude-plugins-official).
function Get-PluginName([string]$PluginId) {
    return $PluginId.Split('@')[0]
}

function Get-InventoryItem($Inventory) {
    return @(@($Inventory['tools']) + @($Inventory['plugins']))
}

# What an item pulls in: the runtimes it needs and the item it comes with.
function Get-ItemDependency($Item) {
    $dependencies = @()
    if ($Item.Contains('needs')) { $dependencies += @($Item['needs']) }
    if ($Item.Contains('with')) { $dependencies += $Item['with'] }
    return $dependencies
}

function Test-InstallableItem($Item) {
    return -not ($Item.Contains('kind') -and $Item['kind'] -in @('reference', 'included'))
}

# Item names for group or item names (comma-separated allowed), plus everything they need, in inventory order.
function Resolve-InventoryName($Inventory, [string[]]$Names) {
    $items = Get-InventoryItem $Inventory
    $groupIds = @($Inventory['groups'] | ForEach-Object { $_['id'] })
    $itemsByName = @{}
    foreach ($item in $items) { $itemsByName[(Get-PluginName $item['id'])] = $item }
    # pwsh -File passes "a,b" as one string
    $requested = @($Names | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $unknown = @($requested | Where-Object { $_ -notin $groupIds -and -not $itemsByName.ContainsKey($_) })
    if ($unknown.Count -gt 0) { throw "unknown group or item name(s): $($unknown -join ', '); groups: $($groupIds -join ', ')" }

    $pending = [System.Collections.Generic.Queue[string]]::new()
    foreach ($name in $requested) {
        if ($itemsByName.ContainsKey($name)) { $pending.Enqueue($name); continue }
        $members = @($items | Where-Object { $_.Contains('groups') -and $name -in $_['groups'] })
        foreach ($member in $members) { $pending.Enqueue((Get-PluginName $member['id'])) }
    }
    $chosen = [System.Collections.Generic.HashSet[string]]::new()
    while ($pending.Count -gt 0) {
        $name = $pending.Dequeue()
        if (-not $chosen.Add($name)) { continue }
        foreach ($dependency in Get-ItemDependency $itemsByName[$name]) { $pending.Enqueue($dependency) }
    }
    return @($items | ForEach-Object { Get-PluginName $_['id'] } | Where-Object { $chosen.Contains($_) })
}

# GitHub Copilot CLI steps of install.ps1 (dot-sourced per step by Invoke-ClientStep in installer/common.ps1): the
# Copilot CLI check, the settings.json and mcp-config.json merges, the hook config (hooks/tailor-agents.json) and
# the sign-in and secret reminders. config.json is the CLI's own state (sign-in, trusted folders) and is never touched;
# so are the PC's own hook files, instructions and copilot-instructions.md. Reads the shared state that common.ps1
# describes: $ConfigDir, $ClientTree, $Inventory, $Selection, $ClientOptions.

$CopilotPackageId = 'GitHub.Copilot'
# Where the winget package puts copilot.exe (it is not always on PATH).
$CopilotExeRelativePath = 'GitHubCopilotCLI\copilot.exe'
# The hook template of the rendered tree and where it goes: Copilot reads every *.json file in hooks/.
$HookTemplateName = 'tailor-agents.hooks.json'
$HookFileRelativePath = 'hooks\tailor-agents.json'
# The hook file's name before the repo was renamed from OptimizeAgentsForPc (2026-12-20). Copilot runs every
# hooks/*.json, so it goes (backed up) wherever the current one is written or removed, or each guard would run twice.
$FormerHookFileRelativePath = 'hooks\optimize-agents.json'
# settings.json lists that the repo and the PC both add to: their union is kept.
$UnionSettingKeys = @('ignoredSkillsLocations', 'disabledMcpServers')
$DisabledServersKey = 'disabledMcpServers'
# Inventory servers this run adds to mcp-config.json that start disabled; the settings.json merge adds them to
# disabledMcpServers (a later run leaves the PC's own enable or disable choice alone).
$NewlyDisabledServers = [System.Collections.Generic.List[string]]::new()

# The MCP servers uninstall.ps1 took out of mcp-config.json (they leave disabledMcpServers too).
$RemovedServers = [System.Collections.Generic.List[string]]::new()

# The GitHub Copilot app (built on the CLI, docs/CLIENT-FACTS.md) first, then the CLI (-SkipApp: neither; -SkipCli: no
# CLI).
function Install-ClientApp {
    if ($ClientOptions.SkipApp) { return }
    $desktop = @(Get-ClientApp | Where-Object { $_['kind'] -eq 'desktop' })[0]
    Write-Output "--- $($desktop['name'])"
    Install-AppPackage $desktop
    if (-not $ClientOptions.SkipCli) { Install-CopilotApp }
}

function Get-ClientApp {
    return @(
        [ordered]@{ kind = 'desktop'; name = 'GitHub Copilot app'; package = 'GitHub.CopilotApp'; command = ''; processes = @('GitHub Copilot', 'GitHubCopilot') }
        [ordered]@{ kind = 'cli'; name = 'GitHub Copilot CLI'; package = $CopilotPackageId; command = 'copilot'; npm = '@github/copilot'; processes = @('copilot') }
    )
}

# The native config files, and every hook file Copilot reads (hooks/*.json).
function Get-ClientConfigFile {
    $hookFolder = Join-Path $ConfigDir 'hooks'
    $hookFiles = if (Test-Path -LiteralPath $hookFolder) { @(Get-ChildItem -LiteralPath $hookFolder -Filter '*.json' -File | ForEach-Object { "hooks\$($_.Name)" }) } else { @() }
    return @(@('settings.json', 'mcp-config.json') + $hookFiles)
}

# uninstall.ps1: mcp-config.json and settings.json without the repo's part, and the repo's hook file.
function Clear-ClientConfig {
    $RemovedServers.Clear()
    Clear-CopilotMcpConfig
    Clear-CopilotSetting
    Clear-GeneratedFile $HookFileRelativePath -Backup
    if (Test-Path -LiteralPath (Join-Path $ConfigDir $FormerHookFileRelativePath)) { Clear-GeneratedFile $FormerHookFileRelativePath -Backup }
}

# The repo's servers go whole (with the PC's tokens for them) unless the PC changed their repo keys.
function Clear-CopilotMcpConfig {
    Write-Output '--- mcp-config.json'
    $incoming = Read-TreeJson 'mcp-config.json'
    if ($null -eq $incoming) { Write-Output 'absent in repo: mcp-config.json'; return }
    $incoming = Merge-Dictionary $incoming ([ordered]@{})
    $repoServers = if ($incoming['mcpServers'] -is [System.Collections.IDictionary]) { $incoming['mcpServers'] } else { [ordered]@{} }
    $incoming.Remove('mcpServers')
    $withoutRepoServers = {
        param($Document)
        # -KeepMcpServers: the repo's servers stay as the PC's own
        if ($KeepMcpServers -or $Document['mcpServers'] -isnot [System.Collections.IDictionary]) { return $Document }
        $servers = Merge-Dictionary $Document['mcpServers'] ([ordered]@{})
        foreach ($name in (Clear-RepoEntry $servers $repoServers 'mcp-config.json: mcpServers' @('headers', 'env'))) { $RemovedServers.Add($name) }
        if ($servers.Count -eq 0) { $Document.Remove('mcpServers') } else { $Document['mcpServers'] = $servers }
        return $Document
    }
    Clear-RepoJson -Path (Join-Path $ConfigDir 'mcp-config.json') -Label 'mcp-config.json' -Incoming $incoming -Prepare $withoutRepoServers
}

# The repo's agents go whole (with the PC's model for them: the agent files go too); a removed server leaves
# disabledMcpServers; the rest as Select-NonRepoValue says (the union lists lose the repo's items).
function Clear-CopilotSetting {
    Write-Output '--- settings.json'
    $incoming = Read-TreeJson 'settings.json'
    if ($null -eq $incoming) { Write-Output 'absent in repo: settings.json'; return }
    $incoming = Merge-Dictionary $incoming ([ordered]@{})
    $repoAgents = [ordered]@{}
    if ($incoming['subagents'] -is [System.Collections.IDictionary]) {
        $incoming['subagents'] = Merge-Dictionary $incoming['subagents'] ([ordered]@{})
        if ($incoming['subagents']['agents'] -is [System.Collections.IDictionary]) { $repoAgents = $incoming['subagents']['agents'] }
        $incoming['subagents'].Remove('agents')
    }
    $withoutRepoEntries = {
        param($Document)
        if ($Document['subagents'] -is [System.Collections.IDictionary] -and $Document['subagents']['agents'] -is [System.Collections.IDictionary]) {
            $subagents = Merge-Dictionary $Document['subagents'] ([ordered]@{})
            $agents = Merge-Dictionary $subagents['agents'] ([ordered]@{})
            [void](Clear-RepoEntry $agents $repoAgents 'settings.json: subagents.agents' @('model'))
            if ($agents.Count -eq 0) { $subagents.Remove('agents') } else { $subagents['agents'] = $agents }
            if ($subagents.Count -eq 0) { $Document.Remove('subagents') } else { $Document['subagents'] = $subagents }
        }
        if ($Document[$DisabledServersKey] -is [System.Collections.IList]) {
            $kept = @($Document[$DisabledServersKey] | Where-Object { $_ -notin $RemovedServers })
            if ($kept.Count -eq 0) { $Document.Remove($DisabledServersKey) } else { $Document[$DisabledServersKey] = $kept }
        }
        return $Document
    }
    Clear-RepoJson -Path (Join-Path $ConfigDir 'settings.json') -Label 'settings.json' -Incoming $incoming -MapPaths @('subagents') -Prepare $withoutRepoEntries
}

function Merge-ClientConfig {
    Install-CopilotMcpConfig
    Install-CopilotSetting
    Install-CopilotHook
}

# The models of the three subagents are per PC (the repo sets only their effort); without them every subagent runs on
# the session's model, so the tiers the instructions promise do not exist.
function Add-MissingModelStep {
    $settings = Read-JsonFile (Join-Path $ConfigDir 'settings.json')
    $missing = @('searcher', 'implementer', 'reviewer') | Where-Object { -not (Test-ConfigPathSet $settings "subagents.agents.$_.model") }
    if ($missing.Count -eq 0) { return }
    $ManualSteps.Add("set a model for the subagents $($missing -join ', ') (settings.json subagents.agents.<name>.model, or /subagents in copilot): a cheap one for searcher, a mid one for implementer, the strongest for reviewer; without it they run on the session's model")
}

function Complete-ClientInstall {
    Add-MissingSecretStep
    Add-MissingModelStep
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add('install Node.js (mise use -g node@lts): Copilot starts the guard hooks with node, and without it no guard runs')
    }
    if (Test-ClientChanged) { $ManualSteps.Add('quit every running copilot session and start it again, so the new hooks, instructions, skills and agents load') }
    $ManualSteps.Add('sign in: `copilot`, then `/login` (the sign-in stays in Copilot''s own store, never in this repo)')
}

# The GitHub Copilot CLI from winget; a copy on PATH or in the winget folder counts as present.
function Install-CopilotApp {
    Write-Output '--- GitHub Copilot CLI'
    $wingetExe = Join-Path $env:LOCALAPPDATA $CopilotExeRelativePath
    $onPath = Get-Command copilot -ErrorAction SilentlyContinue
    if ($onPath) { Write-Output "present: copilot ($($onPath.Source))"; return }
    if (Test-Path -LiteralPath $wingetExe) { Write-Output "present: copilot ($wingetExe)"; return }
    if ($DryRun) { Write-Output "dry-run: winget install -e --id $CopilotPackageId"; return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add("install the GitHub Copilot CLI (winget install -e --id $CopilotPackageId once winget is available)")
        return
    }
    Assert-NotTestInstall 'the Copilot CLI step'
    Invoke-WingetInstall -PackageId $CopilotPackageId -Name 'GitHub Copilot CLI' | Out-Null
}

# A rendered tree's JSON file with the config-dir tokens filled in; $null when the tree lacks it (the caller says so:
# a line written here would join the returned value).
function Read-TreeJson([string]$Name) {
    $path = Join-Path $ClientTree $Name
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    return ConvertFrom-PortableNode (ConvertFrom-JsonText (Get-Content -LiteralPath $path -Raw))
}

# The inventory's MCP entries by id.
function Get-InventoryServer {
    $servers = @{}
    foreach ($server in @($(if ($Inventory.Contains('mcp')) { $Inventory['mcp'] }) | Where-Object { $_ })) { $servers[$server['id']] = $server }
    return $servers
}

# One server: the repo wins per key it sets (command, args, type); the PC's other keys stay, and so do its headers and
# env entries (they hold its tokens, which sync.ps1 keeps out of the repo), and so does its args list holding such a token.
function Merge-CopilotServer([string]$Name, $Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing $Incoming
    # an args list that sync took a key out of stays the PC's own, key included
    if ($Existing -is [System.Collections.IDictionary] -and $Existing.Contains('args') -and $Incoming.Contains('args')) {
        $secretList = Get-SecretListSpec (Join-Path $ClientTree 'copilot.meta.json') 'secretConfigKeys' "mcpServers.$Name.args"
        $merged['args'] = Resolve-SecretList $Existing['args'] $Incoming['args'] $secretList
    }
    foreach ($mapName in @('headers', 'env')) {
        $existingMap = if ($Existing -is [System.Collections.IDictionary] -and $Existing.Contains($mapName)) { $Existing[$mapName] } else { $null }
        if ($existingMap -isnot [System.Collections.IDictionary] -or -not $Incoming.Contains($mapName)) { continue }
        $merged[$mapName] = Merge-Dictionary $existingMap $Incoming[$mapName]
    }
    return $merged
}

# The repo's server definitions replace this PC's per key (Merge-CopilotServer); its own servers stay. An inventory server left out of this PC's
# choice goes, even if an earlier run added it. Returns the merged document and the inventory servers that are new on
# this PC and start disabled (the inventory's "disabled").
function Merge-CopilotMcpConfig($Existing, $Incoming) {
    $inventoryServers = Get-InventoryServer
    $existingServers = if ($Existing.Contains('mcpServers') -and $Existing['mcpServers'] -is [System.Collections.IDictionary]) { $Existing['mcpServers'] } else { [ordered]@{} }
    $incomingServers = if ($Incoming.Contains('mcpServers')) { $Incoming['mcpServers'] } else { [ordered]@{} }
    $servers = Merge-Dictionary $existingServers ([ordered]@{})
    $newlyDisabled = [System.Collections.Generic.List[string]]::new()
    foreach ($name in @($incomingServers.Keys)) {
        $chosen = -not $inventoryServers.ContainsKey($name) -or $name -in $Selection.mcpIds
        if (-not $chosen) { continue }
        $startsDisabled = $inventoryServers.ContainsKey($name) -and $inventoryServers[$name].Contains('disabled') -and $inventoryServers[$name]['disabled']
        if (-not $servers.Contains($name) -and $startsDisabled) { $newlyDisabled.Add($name) }
        $existingServer = if ($servers.Contains($name)) { $servers[$name] } else { $null }
        $servers[$name] = Merge-CopilotServer $name $existingServer $incomingServers[$name]
    }
    foreach ($name in @($servers.Keys)) {
        if ($inventoryServers.ContainsKey($name) -and $name -notin $Selection.mcpIds) { $servers.Remove($name) }
    }
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys | Where-Object { $_ -ne 'mcpServers' })) { $merged[$key] = $Incoming[$key] }
    $merged['mcpServers'] = $servers
    return [ordered]@{ document = $merged; newlyDisabled = $newlyDisabled }
}

function Install-CopilotMcpConfig {
    Write-Output '--- mcp-config.json'
    $incoming = Read-TreeJson 'mcp-config.json'
    if ($null -eq $incoming) { Write-Output 'absent in repo: mcp-config.json'; return }
    $targetPath = Join-Path $ConfigDir 'mcp-config.json'
    $live = Read-LiveJson $targetPath 'mcp-config.json'
    if (-not $live) { return }
    $result = Merge-CopilotMcpConfig $live.document $incoming
    foreach ($name in $result.newlyDisabled) { $NewlyDisabledServers.Add($name) }
    Save-MergedJson -Path $targetPath -Live $live -Merged $result.document -Label 'mcp-config.json'
}

# Per agent: the PC's keys stay (its model), the repo wins per key it defines (effortLevel).
function Merge-SubagentSetting($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing $Incoming
    if (-not $Incoming.Contains('agents')) { return $merged }
    $existingAgents = if ($Existing -is [System.Collections.IDictionary] -and $Existing.Contains('agents')) { $Existing['agents'] } else { $null }
    $agents = Merge-Dictionary $existingAgents ([ordered]@{})
    foreach ($name in @($Incoming['agents'].Keys)) {
        $existingAgent = if ($agents.Contains($name)) { $agents[$name] } else { $null }
        $agents[$name] = Merge-Dictionary $existingAgent $Incoming['agents'][$name]
    }
    $merged['agents'] = $agents
    return $merged
}

# Existing keys stay; the repo wins per key it defines; the lists in $UnionSettingKeys are unioned; subagents merge
# per agent. An inventory server removed from mcp-config.json also leaves disabledMcpServers.
function Merge-CopilotSetting($Existing, $Incoming, [string[]]$NewlyDisabledServers) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $existingValue = if ($merged.Contains($key)) { $merged[$key] } else { $null }
        if ($key -in $UnionSettingKeys) { $merged[$key] = Merge-UniqueList $existingValue $Incoming[$key] }
        elseif ($key -eq 'subagents') { $merged[$key] = Merge-SubagentSetting $existingValue $Incoming[$key] }
        else { $merged[$key] = $Incoming[$key] }
    }
    $inventoryServerIds = @((Get-InventoryServer).Keys)
    $existingDisabled = if ($merged.Contains($DisabledServersKey)) { $merged[$DisabledServersKey] } else { @() }
    $disabled = @(@($existingDisabled) | Where-Object { $_ -notin $inventoryServerIds -or $_ -in $Selection.mcpIds })
    $disabled = Merge-UniqueList $disabled $NewlyDisabledServers
    if ($disabled.Count -gt 0) { $merged[$DisabledServersKey] = $disabled }
    elseif ($merged.Contains($DisabledServersKey)) { $merged.Remove($DisabledServersKey) }
    return $merged
}

function Install-CopilotSetting {
    Write-Output '--- settings.json'
    $incoming = Read-TreeJson 'settings.json'
    if ($null -eq $incoming) { Write-Output 'absent in repo: settings.json'; return }
    $targetPath = Join-Path $ConfigDir 'settings.json'
    $live = Read-LiveJson $targetPath 'settings.json'
    if (-not $live) { return }
    $merged = Merge-CopilotSetting -Existing $live.document -Incoming $incoming -NewlyDisabledServers @($NewlyDisabledServers)
    Save-MergedJson -Path $targetPath -Live $live -Merged $merged -Label 'settings.json'
    Add-DisabledHookIssue $merged
}

# The PC's own settings that keep Copilot from running this repo's hooks (and with them every guard): those are
# this PC's choice, so they are reported, not changed. disabledHooks holds content-hash keys, which do not say which
# hook file they disable.
function Add-DisabledHookIssue($Settings) {
    if ($Settings.Contains('disableAllHooks') -and $Settings['disableAllHooks'] -eq $true) {
        $Issues.Add('settings.json has "disableAllHooks": true, so Copilot runs no hook and none of the guards in hooks/tailor-agents.json: set it to false')
    }
    $disabledHooks = @()
    if ($Settings.Contains('disabledHooks')) { $disabledHooks = @($Settings['disabledHooks'] | Where-Object { $_ }) }
    # A note, not an issue: the keys may name the PC's own hooks, and an issue would fail every install on this PC.
    if ($disabledHooks.Count -gt 0) {
        Write-Output "note: settings.json lists $($disabledHooks.Count) hook(s) in ""disabledHooks"": if one of them is hooks/tailor-agents.json, its guards do not run (/env in copilot lists the hooks that load); remove that entry"
    }
}

# The full path of the node executable that `node` on PATH runs (a version manager's shim resolves to the real one);
# $null when there is none.
function Get-NodeExecutablePath {
    $command = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { return $null }
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & $command.Source -p 'process.execPath' 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    $nodePath = "$output".Trim()
    if (-not $nodePath -or -not (Test-Path -LiteralPath $nodePath -PathType Leaf)) { return $null }
    return (Resolve-NodeVersionAlias $nodePath).Replace('\', '/')
}

# mise keeps node in installs/node/<x.y.z>/ and a routine upgrade plus prune deletes that folder, while its alias folder
# installs/node/<major>/ stays. The alias path when it holds the same node.exe, else the versioned path as it is.
function Resolve-NodeVersionAlias([string]$NodePath) {
    $forwardPath = $NodePath.Replace('\', '/')
    if ($forwardPath -notmatch '^(?<root>.+/installs/node)/(?<major>\d+)\.\d+\.\d+/(?<file>[^/]+)$') { return $NodePath }
    $aliasPath = "$($Matches['root'])/$($Matches['major'])/$($Matches['file'])"
    if (-not (Test-Path -LiteralPath $aliasPath -PathType Leaf)) { return $NodePath }
    $sameFile = (Get-FileHash -LiteralPath $aliasPath -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $NodePath -Algorithm SHA256).Hash
    if ($sameFile) { return $aliasPath }
    return $NodePath
}

# Each hook entry that starts `node` gets the node executable's full path, so Copilot does not depend on the PATH it
# inherits (another or no node there would run a different or no guard). Without a node the template's `node` stays,
# and Complete-ClientInstall lists the Node.js install step.
function Resolve-HookNodePath($Hooks) {
    $nodePath = Get-NodeExecutablePath
    if (-not $nodePath) { return }
    foreach ($entries in @($Hooks['hooks'].Values)) {
        foreach ($entry in @($entries)) {
            if ($entry -is [System.Collections.IDictionary] -and $entry.Contains('exec') -and $entry['exec'] -eq 'node') { $entry['exec'] = $nodePath }
        }
    }
}

# hooks/tailor-agents.json: the tree's hook template with this PC's config dir and node path. Only this file is the
# repo's; every other hook file in hooks/ is the PC's own and stays.
function Install-CopilotHook {
    Write-Output '--- hooks'
    $hooks = Read-TreeJson $HookTemplateName
    if ($null -eq $hooks) { Write-Output "absent in repo: $HookTemplateName"; return }
    Resolve-HookNodePath $hooks
    $text = ($hooks | ConvertTo-Json -Depth 50) + "`n"
    Install-GeneratedFile -Path (Join-Path $ConfigDir $HookFileRelativePath) -Text $text -Label ($HookFileRelativePath.Replace('\', '/'))
    Move-FormerCopilotHook
}

# The hook file of an install from before the rename goes, as a backup beside it (hooks/*.json.bak-* is not a hook file).
function Move-FormerCopilotHook {
    $formerPath = Join-Path $ConfigDir $FormerHookFileRelativePath
    if (-not (Test-Path -LiteralPath $formerPath)) { return }
    if (-not $DryRun) { Move-Item -LiteralPath $formerPath -Destination "$formerPath.bak-$Timestamp" -Force }
    Write-Change 'removed (backed up)' ($FormerHookFileRelativePath.Replace('\', '/'))
}

# A step for each secret value sync.ps1 left out of settings.json or mcp-config.json (dotted paths in
# copilot.meta.json: secretSettingKeys, secretConfigKeys) that this PC has not set yet. Only names are printed.
function Add-MissingSecretStep {
    $meta = Read-JsonFile (Join-Path $ClientTree 'copilot.meta.json')
    if (-not $meta) { return }
    foreach ($pair in @(@('secretSettingKeys', 'settings.json'), @('secretConfigKeys', 'mcp-config.json'))) {
        $metaKey, $fileName = $pair
        if (-not $meta.Contains($metaKey)) { continue }
        $configPath = Join-Path $ConfigDir $fileName
        # A dry run wrote nothing: the file as the merge would leave it is not on disk, so the PC's present one is read.
        $config = if (Test-Path -LiteralPath $configPath) { Read-JsonFile $configPath } else { $null }
        $repoConfig = Read-JsonFile (Join-Path $ClientTree $fileName)
        foreach ($dottedPath in @($meta[$metaKey] | Where-Object { $_ })) {
            if (Test-ConfigPathSet $config $dottedPath (Get-SecretListFlag $meta $dottedPath) $repoConfig) { continue }
            $ManualSteps.Add("set `"$dottedPath`" in $fileName on this PC; sync.ps1 keeps secret values out of the repo")
        }
    }
}

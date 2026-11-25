# OpenCode 2 steps of install.ps1 (dot-sourced per step by Invoke-ClientStep in installer/common.ps1): the OpenCode
# Desktop check, the opencode.json merge (an OpenCode 1 config moved to the 2.x keys, permissions, MCP servers, models,
# shell) and the secret and token reminders. Reads the shared state that common.ps1 describes: $ConfigDir,
# $ClientTree, $ClientManifest, $Inventory, $Selection, $PcProfile, $ClientOptions.

# provider/model, optionally #variant (the reasoning effort, such as low, medium, high)
$ModelPattern = '^[^/\s#]+/[^\s#]+(#[^\s#]+)?$'
$DesktopPackageId = 'Anomaly.OpenCode.Desktop'
# OpenCode 1 tool permission keys and the OpenCode 2 actions that replaced them.
$V1PermissionActions = @{ bash = 'shell'; task = 'subagent'; write = 'edit'; patch = 'edit'; multiedit = 'edit'; apply_patch = 'edit' }
# OpenCode 1 autoupdate values and their OpenCode 2 update values.
$V1UpdateValues = @{ 'true' = 'auto'; 'false' = 'disable'; 'notify' = 'notify' }
# Rules an install from before the rule record wrote that the repo no longer defines: an "edit" allow-all comes after
# the plan agent's own edit deny (the last match wins) and lets the plan agent edit; an "external_directory" ask-all
# comes after the repo's allows for OpenCode's own temp and config folders and turns every use of them into a dialog.
# They are removed only while the PC has no rule record; with one, the record says which rules the repo wrote.
$RetiredRuleKeys = @('edit|*|allow', 'external_directory|*|ask')
# The permission rules the last install took from the repo, kept beside opencode.json, so the next install can tell
# them from the PC's own rules.
$RuleRecordName = 'opencode-repo-rules.json'
# deny is stricter than ask, ask than allow
$EffectStrictness = @{ allow = 0; ask = 1; deny = 2 }
# The temp folder OpenCode shared with Claude Code before it got its own; durations.jsonl moves once from there.
$SharedTempName = 'claude'
$DurationsFileName = 'durations.jsonl'

function Test-ClientOption {
    $requestedAgentModel = Get-RequestedAgentModel
    $given = @(if ($ClientOptions.Model) { $ClientOptions.Model }) + @($requestedAgentModel.Values)
    foreach ($value in $given) {
        if ("$value" -notmatch $ModelPattern) { throw "model '$value' must look like provider/model-id or provider/model-id#variant (for example anthropic/claude-sonnet-5-5#high)" }
    }
    if ($requestedAgentModel.Count -eq 0) { return }
    # a misspelt name would add an agent of its own with only a model
    $knownAgents = Get-KnownAgentName
    foreach ($agentName in @($requestedAgentModel.Keys)) {
        if ($agentName -notin $knownAgents) { throw "-AgentModel names agent '$agentName', which is neither one of this repo's or OpenCode's agents nor one of this PC's: $($knownAgents -join ', ')" }
    }
}

# OpenCode's built-in agents (docs/OPENCODE-FACTS.md section 4).
$BuiltInAgentNames = @('build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary')

# The agents -AgentModel may name: OpenCode's own, this repo's (core/agents, or the agents/ folder of -TreeDir) and
# this PC's (agents/*.md in the config dir and the agents of its opencode.json).
function Get-KnownAgentName {
    $names = [System.Collections.Generic.List[string]]::new()
    foreach ($name in $BuiltInAgentNames) { $names.Add($name) }
    $agentFolders = @((Join-Path $RepoDir 'core\agents'), (Join-Path $ClientFiles 'agents'), (Join-Path $ConfigDir 'agents'))
    foreach ($folder in $agentFolders) {
        if (-not (Test-Path -LiteralPath $folder)) { continue }
        foreach ($file in @(Get-ChildItem -LiteralPath $folder -Filter '*.md' -File)) { $names.Add($file.BaseName) }
    }
    $configPath = Join-Path $ConfigDir 'opencode.json'
    try { $config = Read-JsonFile $configPath } catch { $config = $null }
    foreach ($key in @('agents', 'agent')) {
        if ($config -is [System.Collections.IDictionary] -and $config[$key] -is [System.Collections.IDictionary]) {
            foreach ($name in @($config[$key].Keys)) { $names.Add("$name") }
        }
    }
    return @($names | Select-Object -Unique)
}

function Install-ClientApp {
    if (-not $ClientOptions.SkipApp) { Install-OpenCodeApp }
}

$CliPackageId = 'Anomaly.OpenCode'

# OpenCode Desktop and the OpenCode 2 CLI; both read this config dir (docs/CLIENT-FACTS.md). opencode-ai on npm is the
# OpenCode 1 CLI.
function Get-ClientApp {
    return @(
        [ordered]@{ kind = 'desktop'; name = 'OpenCode Desktop'; package = $DesktopPackageId; command = ''; processes = @('OpenCode', 'opencode-cli') }
        [ordered]@{ kind = 'cli'; name = 'OpenCode CLI'; package = $CliPackageId; command = 'opencode'; npm = 'opencode-ai'; processes = @('opencode') }
    )
}

function Get-ClientConfigFile {
    return @('opencode.json', 'env.json')
}

# uninstall.ps1: opencode.json and env.json without the repo's part, and the rule record.
function Clear-ClientConfig {
    Clear-OpenCodeConfig
    $envPath = Join-Path $ClientTree 'env.json'
    if (Test-Path -LiteralPath $envPath) {
        Write-Output '--- env.json'
        Clear-RepoJson -Path (Join-Path $ConfigDir 'env.json') -Label 'env.json' -Incoming (ConvertFrom-PortableNode (Read-JsonFile $envPath))
    }
    Clear-GeneratedFile $RuleRecordName
}

# The repo's permission rules (the record of the last install and the repo's current ones) go; a PC rule with a
# stricter effect for the same thing is the PC's and stays. The repo's MCP servers and agents go whole (with the PC's
# tokens and model for them: the agent files go too), unless the PC changed their repo keys. The Git Bash shell the
# install set goes while it still names this PC's Git Bash. The rest as Select-NonRepoValue says.
function Clear-OpenCodeConfig {
    Write-Output '--- opencode.json'
    $incomingPath = Join-Path $ClientTree 'opencode.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: opencode.json'; return }
    $incoming = Merge-Dictionary (ConvertFrom-PortableNode (Read-JsonFile $incomingPath)) ([ordered]@{})
    $repoRules = @(@($(if ($incoming.Contains('permissions')) { $incoming['permissions'] })) + @(Read-RuleRecord) | Where-Object { $null -ne $_ })
    $repoRuleKeys = @($repoRules | ForEach-Object { Get-RuleKey $_ })
    $repoServers = if ($incoming['mcp'] -is [System.Collections.IDictionary] -and $incoming['mcp']['servers'] -is [System.Collections.IDictionary]) { $incoming['mcp']['servers'] } else { [ordered]@{} }
    $repoAgents = if ($incoming['agents'] -is [System.Collections.IDictionary]) { $incoming['agents'] } else { [ordered]@{} }
    $gitBash = Get-GitBashPath
    $incoming.Remove('permissions')
    $incoming.Remove('agents')
    if ($incoming['mcp'] -is [System.Collections.IDictionary]) {
        $incoming['mcp'] = Merge-Dictionary $incoming['mcp'] ([ordered]@{})
        $incoming['mcp'].Remove('servers')
    }
    $withoutRepoEntries = {
        param($Document)
        if ($Document['permissions'] -is [System.Collections.IList]) {
            $kept = @($Document['permissions'] | Where-Object { (Get-RuleKey $_) -notin $repoRuleKeys })
            if ($kept.Count -eq 0) { $Document.Remove('permissions') } else { $Document['permissions'] = $kept }
        }
        if ($Document['mcp'] -is [System.Collections.IDictionary] -and $Document['mcp']['servers'] -is [System.Collections.IDictionary]) {
            $mcp = Merge-Dictionary $Document['mcp'] ([ordered]@{})
            $servers = Merge-Dictionary $mcp['servers'] ([ordered]@{})
            [void](Clear-RepoEntry $servers $repoServers 'opencode.json: mcp.servers' @('environment', 'headers', 'disabled'))
            if ($servers.Count -eq 0) { $mcp.Remove('servers') } else { $mcp['servers'] = $servers }
            if ($mcp.Count -eq 0) { $Document.Remove('mcp') } else { $Document['mcp'] = $mcp }
        }
        if ($Document['agents'] -is [System.Collections.IDictionary]) {
            $agents = Merge-Dictionary $Document['agents'] ([ordered]@{})
            [void](Clear-RepoEntry $agents $repoAgents 'opencode.json: agents' @('model'))
            if ($agents.Count -eq 0) { $Document.Remove('agents') } else { $Document['agents'] = $agents }
        }
        if ($gitBash -and $Document.Contains('shell') -and "$($Document['shell'])" -eq $gitBash) { $Document.Remove('shell') }
        return $Document
    }
    Clear-RepoJson -Path (Join-Path $ConfigDir 'opencode.json') -Label 'opencode.json' -Incoming $incoming -Prepare $withoutRepoEntries
}

function Merge-ClientConfig {
    Install-OpenCodeConfig
    Install-EnvConfig
}

# env.json is not copied with the tree (manifest mergedFiles): sync.ps1 may have put <CFG>, <HOME> tokens in its
# values, so this is its only writer, with this PC's paths. It is merged: the PC's own keys and the secret values
# sync.ps1 keeps out of the repo stay, the repo wins per key it sets; unchanged content is left alone (no backup).
function Install-EnvConfig {
    $incomingPath = Join-Path $ClientTree 'env.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { return }
    $expanded = ConvertFrom-PortableNode (Read-JsonFile $incomingPath)
    $targetPath = Join-Path $ConfigDir 'env.json'
    $live = Read-LiveJson $targetPath 'env.json'
    if (-not $live) { return }
    Save-MergedJson -Path $targetPath -Live $live -Merged (Merge-Dictionary $live.document $expanded) -Label 'env.json'
}

function Complete-ClientInstall {
    Add-MissingSecretStep
    Add-McpTokenStep
    Copy-SharedDuration
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add('install Node.js (mise use -g node@lts): the guard plugin starts its scripts with node, and without it no guard runs')
    }
    if (Test-ClientChanged) { $ManualSteps.Add('quit OpenCode completely (the desktop app from its tray icon, and every terminal running opencode) and start it again, so the new config, plugin and skills load; OpenCode reads its config only at start') }
    $ManualSteps.Add('sign in to a model provider in OpenCode Desktop (or `opencode auth login` with the 2.x CLI), then choose the model; the sign-in is stored in OpenCode''s own data folder, never in this repo')
}

# -AgentModel searcher=provider/model,reviewer=provider/model (pwsh -File passes "a,b" as one string)
function Get-RequestedAgentModel {
    $requested = [ordered]@{}
    foreach ($pair in @($ClientOptions.AgentModel | ForEach-Object { "$_" -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
        $name, $value = $pair -split '=', 2
        $requested[$name.Trim()] = "$value".Trim()
    }
    return $requested
}

# Folder names of OpenCode Desktop's per-user install under %LOCALAPPDATA%\Programs: 2.3 and later use the first,
# 2.0 used the second.
$DesktopFolderNames = @('@opencode-aidesktop', '@opencodedesktop')

# The CLI OpenCode Desktop ships next to itself: the first install folder that holds it, else the current folder name.
function Get-DesktopCliPath {
    foreach ($folderName in $DesktopFolderNames) {
        $candidate = Join-Path $env:LOCALAPPDATA "Programs\$folderName\resources\opencode-cli.exe"
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    return Join-Path $env:LOCALAPPDATA "Programs\$($DesktopFolderNames[0])\resources\opencode-cli.exe"
}

# "opencode v2.0.29" or "1.19.5" -> the version number; '' when the program prints none.
function Get-OpenCodeVersion([string]$Program) {
    $PSNativeCommandUseErrorActionPreference = $false
    $text = "$(& $Program --version 2>$null | Select-Object -First 1)".Trim()
    return ($text -replace '^opencode\s+', '' -replace '^v', '')
}

# OpenCode Desktop (OpenCode 2, with its own CLI) and the 2.x CLI, from winget: this repo's config uses the 2.x schema.
# An OpenCode 1 CLI from npm (opencode-ai) rejects it; it is reported, never removed here (uninstall.ps1 can).
function Install-OpenCodeApp {
    Write-Output '--- OpenCode'
    $desktopCli = Get-DesktopCliPath
    if (Test-Path -LiteralPath $desktopCli) {
        Write-Output "present: OpenCode Desktop (CLI $(Get-OpenCodeVersion $desktopCli))"
    }
    elseif ($DryRun) {
        Write-Output "dry-run: winget install -e --id $DesktopPackageId"
    }
    elseif (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add("install OpenCode Desktop (https://opencode.ai/download, or winget install -e --id $DesktopPackageId once winget is available)")
    }
    else {
        Assert-NotTestInstall 'the OpenCode Desktop step'
        Invoke-WingetInstall -PackageId $DesktopPackageId -Name 'OpenCode Desktop' | Out-Null
    }
    # the 2.x CLI for terminals (`opencode`), unless one is on PATH already (an OpenCode 1 one is reported below)
    if (-not $ClientOptions.SkipCli) { Install-AppPackage @(Get-ClientApp | Where-Object { $_['kind'] -eq 'cli' })[0] }
    $onPath = Get-Command opencode -ErrorAction SilentlyContinue
    if (-not $onPath) { return }
    $version = Get-OpenCodeVersion $onPath.Source
    Write-Output "present: opencode $version ($($onPath.Source))"
    if ($version -match '^1\.') {
        $ManualSteps.Add("the opencode on PATH ($($onPath.Source)) is OpenCode $version, which rejects this repo's OpenCode 2 config: remove it (npm uninstall -g opencode-ai) and use OpenCode Desktop, or for a terminal install the 2.x CLI (winget install -e --id Anomaly.OpenCode)")
    }
}

function ConvertTo-PermissionRule([string]$Action, [string]$Resource, [string]$Effect) {
    return [ordered]@{ action = $Action; resource = $Resource; effect = $Effect }
}

# What a rule is about (its action and resource), and the whole rule (with its effect).
function Get-RuleTarget($Rule) {
    if ($Rule -isnot [System.Collections.IDictionary]) { return "$Rule" }
    return "$($Rule['action'])|$($Rule['resource'])"
}

function Get-RuleKey($Rule) {
    if ($Rule -isnot [System.Collections.IDictionary]) { return "$Rule" }
    return "$(Get-RuleTarget $Rule)|$($Rule['effect'])"
}

# An OpenCode 1 "permission" object as OpenCode 2 rules, in its own order: a tool's single value becomes a "*" rule, a
# pattern map one rule per pattern; bash, task, write and patch become shell, subagent and edit.
function ConvertFrom-V1Permission($Permission) {
    $rules = [System.Collections.Generic.List[object]]::new()
    if ($Permission -is [string]) { $rules.Add((ConvertTo-PermissionRule -Action '*' -Resource '*' -Effect $Permission)); return , $rules }
    if ($Permission -isnot [System.Collections.IDictionary]) { return , $rules }
    foreach ($tool in @($Permission.Keys)) {
        $action = if ($V1PermissionActions.ContainsKey($tool)) { $V1PermissionActions[$tool] } else { $tool }
        $value = $Permission[$tool]
        if ($value -is [System.Collections.IDictionary]) {
            foreach ($pattern in @($value.Keys)) { $rules.Add((ConvertTo-PermissionRule -Action $action -Resource $pattern -Effect "$($value[$pattern])")) }
        }
        else { $rules.Add((ConvertTo-PermissionRule -Action $action -Resource '*' -Effect "$value")) }
    }
    return , $rules
}

# How strict a rule's effect is (-1 for an unknown one, which never counts as stricter).
function Get-EffectStrictness($Rule) {
    if ($Rule -isnot [System.Collections.IDictionary]) { return -1 }
    $effect = "$($Rule['effect'])".ToLowerInvariant()
    if ($EffectStrictness.ContainsKey($effect)) { return $EffectStrictness[$effect] }
    return -1
}

# The PC's own rules by target, in the PC's order: the position of a target's first rule and the effect of its last
# (OpenCode applies the last match). Without the rules the last install took from the repo ($Installed, the rule
# record; $null when the PC has none), and without the retired rules while it has none.
function Get-OwnRule($Existing, $Installed) {
    $installedKeys = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($rule in @($Installed | Where-Object { $null -ne $_ })) { [void]$installedKeys.Add((Get-RuleKey $rule)) }
    $own = [ordered]@{}
    foreach ($rule in @($Existing | Where-Object { $null -ne $_ })) {
        $key = Get-RuleKey $rule
        if ($installedKeys.Contains($key)) { continue }
        if ($null -eq $Installed -and $key -in $RetiredRuleKeys) { continue }
        # an ordered dictionary keeps a key's first position when its value is replaced
        $own[(Get-RuleTarget $rule)] = $rule
    }
    return $own
}

# OpenCode combines rules in order and the last match wins: the repo's rules come first (its "*" defaults first of all),
# then the PC's own rules for actions and resources the repo has no rule for, so such a rule still beats the repo's.
# For an action and resource both have a rule for, the stricter effect is kept in the repo's place (a PC that asks for
# every shell command keeps asking, before the repo's denies). A rule the last install took from the repo is the
# repo's, not the PC's: the repo's current rules replace it, and one the repo no longer defines goes.
function Merge-PermissionRule($Existing, $Incoming, $Installed) {
    $own = Get-OwnRule $Existing $Installed
    $merged = [System.Collections.Generic.List[object]]::new()
    $seen = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($rule in @($Incoming)) {
        $target = Get-RuleTarget $rule
        if (-not $seen.Add($target)) { continue }
        $pcRule = if ($own.Contains($target)) { $own[$target] } else { $null }
        if ($null -ne $pcRule -and (Get-EffectStrictness $pcRule) -gt (Get-EffectStrictness $rule)) { $merged.Add($pcRule) }
        else { $merged.Add($rule) }
    }
    foreach ($target in @($own.Keys)) { if ($seen.Add($target)) { $merged.Add($own[$target]) } }
    return , $merged
}

# The rule record (the rules the last install took from the repo), or $null when this PC has none or it is unreadable.
function Read-RuleRecord {
    $path = Join-Path $ConfigDir $RuleRecordName
    try { $record = Read-JsonFile $path }
    catch { $Issues.Add("$RuleRecordName is not valid JSON, so every rule of opencode.json counted as this PC's own: delete it and run install.ps1 again"); return $null }
    if ($record -isnot [System.Collections.IDictionary] -or $record['permissions'] -isnot [System.Collections.IList]) { return $null }
    return , @($record['permissions'])
}

# Records the repo's rules this install merged, for the next install.
function Save-RuleRecord($Incoming) {
    $rules = @(if ($Incoming -is [System.Collections.IDictionary] -and $Incoming.Contains('permissions')) { $Incoming['permissions'] })
    $document = [ordered]@{ permissions = $rules }
    Install-GeneratedFile -Path (Join-Path $ConfigDir $RuleRecordName) -Text (($document | ConvertTo-Json -Depth 5) + "`n") -Label $RuleRecordName
}

# An OpenCode 1 mcp server entry as OpenCode 2 writes it: "enabled" becomes its inverse "disabled", a number "timeout"
# applies to both the tool catalog and each call.
function ConvertFrom-V1McpServer($Server) {
    if ($Server -isnot [System.Collections.IDictionary]) { return $Server }
    $entry = [ordered]@{}
    foreach ($key in @($Server.Keys)) {
        switch ($key) {
            'enabled' { $entry['disabled'] = -not [bool]$Server[$key] }
            'timeout' {
                $entry['timeout'] = if ($Server[$key] -is [System.Collections.IDictionary]) { $Server[$key] } else { [ordered]@{ catalog = $Server[$key]; execution = $Server[$key] } }
            }
            default { $entry[$key] = $Server[$key] }
        }
    }
    return $entry
}

# OpenCode 2 keeps servers under mcp.servers; OpenCode 1 kept them directly under mcp.
function Get-McpServerMap($Mcp) {
    if ($Mcp -isnot [System.Collections.IDictionary]) { return [ordered]@{} }
    if ($Mcp.Contains('servers') -and $Mcp['servers'] -is [System.Collections.IDictionary]) { return $Mcp['servers'] }
    $servers = [ordered]@{}
    foreach ($name in @($Mcp.Keys | Where-Object { $_ -notin @('servers', 'timeout') })) { $servers[$name] = ConvertFrom-V1McpServer $Mcp[$name] }
    return $servers
}

# One server: the repo wins per key it sets (type, command, url); the PC's other keys stay, and so do its environment
# and headers entries and a command list holding such a token (they hold its tokens, which sync.ps1 keeps out of the
# repo) and its disabled choice.
function Merge-McpServer([string]$Name, $Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing $Incoming
    if ($Existing -isnot [System.Collections.IDictionary]) { return $merged }
    # a command list that sync took a key out of stays the PC's own, key included
    if ($Existing['command'] -is [System.Collections.IList] -and $Incoming['command'] -is [System.Collections.IList]) {
        $secretIndex = Get-SecretListIndex (Join-Path $ClientTree 'opencode.meta.json') 'secretConfigKeys' "mcp.servers.$Name.command"
        $merged['command'] = Resolve-SecretList $Existing['command'] $Incoming['command'] $secretIndex
    }
    foreach ($mapName in @('environment', 'headers')) {
        if ($Existing[$mapName] -isnot [System.Collections.IDictionary] -or $Incoming[$mapName] -isnot [System.Collections.IDictionary]) { continue }
        $merged[$mapName] = Merge-Dictionary $Existing[$mapName] $Incoming[$mapName]
    }
    if ($Existing.Contains('disabled')) { $merged['disabled'] = $Existing['disabled'] }
    return $merged
}

# The repo's server definitions are merged into this PC's (Merge-McpServer); its own servers stay. An inventory server
# left out of this PC's choice goes, even if an earlier run added it.
function Merge-McpConfig($Existing, $Incoming) {
    $existingServers = Get-McpServerMap $Existing
    $incomingServers = if ($Incoming -is [System.Collections.IDictionary] -and $Incoming.Contains('servers')) { $Incoming['servers'] } else { [ordered]@{} }
    $servers = Merge-Dictionary $existingServers ([ordered]@{})
    foreach ($name in @($incomingServers.Keys)) {
        $servers[$name] = Merge-McpServer $name $(if ($servers.Contains($name)) { $servers[$name] }) $incomingServers[$name]
    }
    $inventoryServerIds = @($(if ($Inventory.Contains('mcp')) { $Inventory['mcp'] }) | ForEach-Object { $_['id'] })
    foreach ($name in @($servers.Keys)) {
        if ($name -in $inventoryServerIds -and $name -notin $Selection.mcpIds) { $servers.Remove($name) }
    }
    $merged = [ordered]@{}
    if ($Existing -is [System.Collections.IDictionary] -and $Existing.Contains('timeout') -and $Existing['timeout'] -is [System.Collections.IDictionary]) { $merged['timeout'] = $Existing['timeout'] }
    if ($Incoming -is [System.Collections.IDictionary]) { foreach ($key in @($Incoming.Keys | Where-Object { $_ -ne 'servers' })) { $merged[$key] = $Incoming[$key] } }
    $merged['servers'] = $servers
    return $merged
}

# Per agent: the PC's keys stay (its model), the repo wins per key it defines.
function Merge-AgentSetting($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($name in @($Incoming.Keys)) {
        $existingAgent = if ($merged.Contains($name)) { $merged[$name] } else { $null }
        $merged[$name] = Merge-Dictionary $existingAgent $Incoming[$name]
    }
    return $merged
}

# The keys an OpenCode 1 set-up wrote, moved to their OpenCode 2 names: autoupdate -> update, permission -> permissions
# (after the PC's 2.x rules), each agent's model and variant -> agents.<name>.model as provider/model#variant, a flat
# mcp map -> mcp.servers. Other OpenCode 1 keys stay: OpenCode 2 still reads them.
function ConvertFrom-V1Config($Config) {
    if ($Config.Contains('autoupdate')) {
        $value = "$($Config['autoupdate'])".ToLowerInvariant()
        if (-not $Config.Contains('update') -and $V1UpdateValues.ContainsKey($value)) { $Config['update'] = $V1UpdateValues[$value] }
        $Config.Remove('autoupdate')
    }
    if ($Config.Contains('permission')) {
        $rules = [System.Collections.Generic.List[object]]::new()
        foreach ($rule in @($(if ($Config.Contains('permissions')) { $Config['permissions'] }) | Where-Object { $null -ne $_ })) { $rules.Add($rule) }
        foreach ($rule in (ConvertFrom-V1Permission $Config['permission'])) { $rules.Add($rule) }
        $Config['permissions'] = $rules
        $Config.Remove('permission')
    }
    if ($Config.Contains('agent') -and $Config['agent'] -is [System.Collections.IDictionary]) {
        if (-not $Config.Contains('agents') -or $Config['agents'] -isnot [System.Collections.IDictionary]) { $Config['agents'] = [ordered]@{} }
        $agents = Merge-Dictionary $Config['agent'] ([ordered]@{})
        foreach ($name in @($agents.Keys)) {
            $agent = $agents[$name]
            if ($agent -isnot [System.Collections.IDictionary] -or -not $agent.Contains('model')) { continue }
            $model = "$($agent['model'])"
            if ($agent.Contains('variant') -and "$($agent['variant'])" -and $model -notmatch '#') { $model = "$model#$($agent['variant'])" }
            $target = if ($Config['agents'].Contains($name)) { Merge-Dictionary $Config['agents'][$name] ([ordered]@{}) } else { [ordered]@{} }
            if (-not $target.Contains('model')) { $target['model'] = $model }
            $Config['agents'][$name] = $target
            $rest = Merge-Dictionary $agent ([ordered]@{})
            $rest.Remove('model')
            $rest.Remove('variant')
            if ($rest.Count -eq 0) { $agents.Remove($name) } else { $agents[$name] = $rest }
        }
        if ($agents.Count -eq 0) { $Config.Remove('agent') } else { $Config['agent'] = $agents }
        if ($Config['agents'].Count -eq 0) { $Config.Remove('agents') }
    }
    if ($Config.Contains('mcp') -and $Config['mcp'] -is [System.Collections.IDictionary] -and -not $Config['mcp'].Contains('servers')) {
        $Config['mcp'] = Merge-McpConfig $Config['mcp'] ([ordered]@{ servers = [ordered]@{} })
    }
    return $Config
}

# Objects merge key by key, at every depth (the PC's own experimental flags stay); the repo wins every other value it
# defines, lists included. The comma keeps a list a list.
function Merge-NestedValue($Existing, $Incoming) {
    if ($Incoming -isnot [System.Collections.IDictionary]) { return , $Incoming }
    # an Existing that is no object counts as empty
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $merged[$key] = Merge-NestedValue $(if ($merged.Contains($key)) { $merged[$key] }) $Incoming[$key]
    }
    return $merged
}

# Existing keys stay; the repo wins per key it defines, inside objects too (Merge-NestedValue); permissions, mcp, agents
# and instructions merge as the functions say ($InstalledRules: the rule record, $null without one).
function Merge-OpenCodeConfig($Existing, $Incoming, $InstalledRules) {
    $merged = ConvertFrom-V1Config (Merge-Dictionary $Existing ([ordered]@{}))
    foreach ($key in @($Incoming.Keys)) {
        $existingValue = if ($merged.Contains($key)) { $merged[$key] } else { $null }
        switch ($key) {
            'permissions' { $merged[$key] = Merge-PermissionRule -Existing $existingValue -Incoming $Incoming[$key] -Installed $InstalledRules }
            'mcp' { $merged[$key] = Merge-McpConfig $existingValue $Incoming[$key] }
            'agents' { $merged[$key] = Merge-AgentSetting $existingValue $Incoming[$key] }
            'instructions' { $merged[$key] = Merge-UniqueList $existingValue $Incoming[$key] }
            default { $merged[$key] = Merge-NestedValue $existingValue $Incoming[$key] }
        }
    }
    if ($merged.Contains('permissions') -and -not $Incoming.Contains('permissions')) { $merged['permissions'] = Merge-PermissionRule -Existing $merged['permissions'] -Incoming @() -Installed $InstalledRules }
    if (-not $Incoming.Contains('mcp') -and $merged.Contains('mcp')) { $merged['mcp'] = Merge-McpConfig $merged['mcp'] ([ordered]@{}) }
    return $merged
}

# The shell tool runs Git Bash, which the rules, skills and the pre-bash guard assume (OpenCode 2's own default on
# Windows is Windows PowerShell 5.1). A shell this PC chose itself stays.
function Add-ShellSetting($Config) {
    if ($Config.Contains('shell') -and "$($Config['shell'])") { return }
    if ($PcProfile.gitBash) { $Config['shell'] = $PcProfile.gitBash; return }
    $ManualSteps.Add('Git Bash was not found, so OpenCode''s shell tool stays on Windows PowerShell 5.1: install Git for Windows and run install.ps1 -Clients opencode again (the rules and the pre-bash guard expect Git Bash)')
}

# -Model and -AgentModel are explicit requests, so they replace what the PC has.
function Add-ModelSetting($Config) {
    if ($ClientOptions.Model) { $Config['model'] = $ClientOptions.Model }
    $requestedAgentModel = Get-RequestedAgentModel
    if ($requestedAgentModel.Count -eq 0) { return }
    if (-not $Config.Contains('agents') -or $Config['agents'] -isnot [System.Collections.IDictionary]) { $Config['agents'] = [ordered]@{} }
    foreach ($agentName in @($requestedAgentModel.Keys)) {
        $agent = if ($Config['agents'].Contains($agentName)) { Merge-Dictionary $Config['agents'][$agentName] ([ordered]@{}) } else { [ordered]@{} }
        $agent['model'] = $requestedAgentModel[$agentName]
        $Config['agents'][$agentName] = $agent
    }
}

function Install-OpenCodeConfig {
    Write-Output '--- opencode.json'
    $incomingPath = Join-Path $ClientTree 'opencode.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: opencode.json'; return }
    $incoming = ConvertFrom-PortableNode (Read-JsonFile $incomingPath)
    $targetPath = Join-Path $ConfigDir 'opencode.json'
    $live = Read-LiveJson $targetPath 'opencode.json'
    if (-not $live) { return }
    if (Test-Path -LiteralPath (Join-Path $ConfigDir 'opencode.jsonc')) {
        $ManualSteps.Add('opencode.jsonc exists next to opencode.json: OpenCode reads both formats, and its docs do not say which file wins on a key both set; this install writes only opencode.json, so move the keys of opencode.jsonc into it and delete opencode.jsonc')
    }
    $merged = Merge-OpenCodeConfig -Existing $live.document -Incoming $incoming -InstalledRules (Read-RuleRecord)
    Add-ShellSetting $merged
    Add-ModelSetting $merged
    if (-not $merged.Contains('model')) {
        $ManualSteps.Add('choose the model in OpenCode Desktop or set it in opencode.json ("model": "provider/model-id"); the repo leaves it to you because providers differ per PC; set agents.searcher.model, agents.implementer.model and agents.reviewer.model the same way, as "provider/model#variant" (see README)')
    }
    Save-MergedJson -Path $targetPath -Live $live -Merged $merged -Label 'opencode.json'
    Save-RuleRecord $incoming
}

# A step for each secret env value sync.ps1 left out of the repo (names in opencode.meta.json) that this PC has not set
# yet, as an environment variable, and for each secret config value it left out. Only names are printed, never values.
function Add-MissingSecretStep {
    $meta = Read-JsonFile (Join-Path $ClientTree 'opencode.meta.json')
    if (-not $meta) { return }
    foreach ($name in @($meta['secretEnvKeys'] | Where-Object { $_ })) {
        if (Test-EnvValueSet $name) { continue }
        $ManualSteps.Add("set the user environment variable `"$name`"; sync.ps1 keeps secret values out of the repo")
    }
    $configPath = Join-Path $ConfigDir 'opencode.json'
    # A dry run wrote nothing: the config as the merge would leave it is not on disk, so the PC's present one is read.
    $config = if (Test-Path -LiteralPath $configPath) { Read-JsonFile $configPath } else { $null }
    foreach ($dottedPath in @($meta['secretConfigKeys'] | Where-Object { $_ })) {
        if (Test-ConfigPathSet $config $dottedPath) { continue }
        $ManualSteps.Add("set `"$dottedPath`" in opencode.json (best as a {env:NAME} reference to a user environment variable); sync.ps1 keeps secret values out of the repo")
    }
}

# True when the dotted path (mcp.servers.github.headers.Authorization, mcp.servers.x.command.3) names a value in a parsed config.
function Test-ConfigPathSet($Config, [string]$DottedPath) {
    $node = $Config
    foreach ($part in $DottedPath -split '\.') {
        $index = 0
        if ($node -is [System.Collections.IDictionary] -and $node.Contains($part)) { $node = $node[$part] }
        elseif ($node -is [System.Collections.IList] -and [int]::TryParse($part, [ref]$index) -and $index -lt $node.Count) { $node = $node[$index] }
        else { return $false }
    }
    return $true
}

# The github MCP server reads its token from this variable; only a PC that chose that server needs it.
function Add-McpTokenStep {
    if ('github' -notin $Selection.mcpIds) { return }
    if (-not (Test-EnvValueSet 'GITHUB_MCP_TOKEN')) {
        $ManualSteps.Add('to use the github MCP server set the user environment variable GITHUB_MCP_TOKEN (a GitHub token of yours) and set "disabled": false for mcp.servers.github in a project''s opencode.json; gh covers GitHub without it')
    }
}

# OpenCode has a temp folder of its own since task T7, and the measured step durations move with it: durations.jsonl
# is copied once from the folder it shared with Claude Code. Should the manifest name the shared folder again, this
# does nothing.
function Copy-SharedDuration {
    $ownTemp = Get-ClientTempDir $ClientManifest
    if ($ClientManifest['install']['tempName'] -eq $SharedTempName) { return }
    $source = Join-Path $env:TEMP "$SharedTempName\$DurationsFileName"
    $target = Join-Path $ownTemp $DurationsFileName
    if ((Test-Path -LiteralPath $target) -or -not (Test-Path -LiteralPath $source)) { return }
    if (-not $DryRun) {
        New-Item -ItemType Directory -Force $ownTemp | Out-Null
        Copy-Item -LiteralPath $source -Destination $target
    }
    Write-Change 'created' "$target (copied once from $source)"
}

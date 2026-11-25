# Claude Code steps of install.ps1 (dot-sourced per step by Invoke-ClientStep in installer/common.ps1): the
# settings.json merge (hooks, permissions, env, plugins) and the plugin installs. Reads the shared state that
# common.ps1 describes: $ConfigDir, $ClientTree, $ClientFiles, $Inventory, $Selection, $PcProfile, $ClientOptions.

# The repo's own hook handlers are recognised by their installed path: "<config dir>/hooks/cc/ (settings.json writes
# node "<CFG>/hooks/cc/<hook>.js"), so a hooks/cc/ folder of the PC's own elsewhere is not taken for the repo's.
$OwnHookFolder = 'hooks/cc/'
$PluginIdsNotPortable = '@synced$|@inline$|@skills-dir$'
# Former "ask" rules: Claude Code shows them as dialogs even in Bypass permissions mode, so hooks/cc/pre-bash.js
# asks for these commands instead, outside Bypass only. A PC that still has them gets them removed.
$RetiredAskCommands = @('gh pr merge *', 'git branch --delete *', 'git branch -D *', 'git branch -d *', 'git push *',
    'mise use *', 'npm ci *', 'npm install *', 'rm *', 'Remove-Item *')
$RetiredAskRules = foreach ($command in $RetiredAskCommands) { "Bash($command)"; "PowerShell($command)" }
# Former deny rules that also blocked the safe forms (unstaging, reset --soft/--mixed); hooks/cc/pre-bash.js now
# blocks only the forms that discard changes, and a narrower "git reset --hard*" deny rule stays as a backstop.
$RetiredDenyRules = @('Bash(git reset *)', 'Bash(git reset:*)', 'Bash(git restore *)', 'Bash(git restore:*)',
    'PowerShell(git reset *)', 'PowerShell(git restore *)',
    'Bash(git clean *)', 'Bash(git clean:*)', 'PowerShell(git clean *)', 'Bash(git checkout --:*)')
# Former allow rules in the old ':*' spelling (one spelling of permission rules now: the ' *' one).
$RetiredAllowRules = @('Bash(fd:*)', 'Bash(gh pr checks:*)', 'Bash(gh pr view:*)', 'Bash(gh run list:*)', 'Bash(gh run view:*)',
    'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git status:*)', 'Bash(jq:*)', 'Bash(rg:*)', 'Bash(yq:*)')
# Former git stash deny rules: they also caught `git stash list` and `git stash show` in some forms; pre-bash.js now
# blocks every git stash except list and show.
$RetiredStashForms = @('git stash', 'git stash *', 'git stash -*', 'git stash:*', 'git stash apply *', 'git stash branch *',
    'git stash clear *', 'git stash drop *', 'git stash pop *', 'git stash push *', 'git stash save *')
$RetiredDenyRules += foreach ($form in $RetiredStashForms) { "Bash($form)"; "PowerShell($form)" }
# Former env values: a 10-minute default command timeout and 50,000 chars of command output per call cost time and
# context; Claude Code's defaults (2 minutes, 30,000 chars) apply instead. Removed only while they hold these values.
$RetiredEnvValues = @{ BASH_DEFAULT_TIMEOUT_MS = '600000'; BASH_MAX_OUTPUT_LENGTH = '50000' }
# Former settings values: includeCoAuthoredBy is deprecated (attribution replaces it, docs/CLIENT-FACTS.md). Removed only
# while they hold these values.
$RetiredSettingValues = @{ includeCoAuthoredBy = $false }

# A plugin in plugins.json that the inventory lacks (sync can add one) is an optional item without a group.
function Add-ClientInventoryItem {
    $pluginsDocument = Read-JsonFile (Join-Path $ClientFiles 'plugins.json')
    if (-not $Inventory.Contains('plugins')) { $Inventory['plugins'] = @() }
    $knownPluginIds = @($Inventory['plugins'] | ForEach-Object { $_['id'] })
    foreach ($plugin in @($(if ($pluginsDocument) { $pluginsDocument['plugins'] }) | Where-Object { $_ -and $_['id'] -notin $knownPluginIds })) {
        $Inventory['plugins'] += , [ordered]@{ id = $plugin['id']; tier = 'optional'; why = 'not in inventory.json yet' }
    }
}

function Merge-ClientConfig {
    Install-Setting
}

# The Claude desktop app and the Claude Code CLI; both read this config dir (docs/CLIENT-FACTS.md). nativeFiles: what
# Claude Code's own installer puts down (its uninstall removes them; ~/.claude and ~/.claude.json stay).
function Get-ClientApp {
    return @(
        [ordered]@{ kind = 'desktop'; name = 'Claude desktop app'; package = 'Anthropic.Claude'; command = ''; processes = @('claude'); dataStays = $true }
        [ordered]@{ kind = 'cli'; name = 'Claude Code CLI'; package = 'Anthropic.ClaudeCode'; command = 'claude'; npm = '@anthropic-ai/claude-code'
            nativeFiles = @('~/.local/bin/claude.exe', '~/.local/share/claude'); processes = @('claude')
        }
    )
}

# The desktop app, then the CLI (-SkipApp: neither; -SkipCli: no CLI).
function Install-ClientApp {
    if ($ClientOptions.SkipApp) { return }
    Write-Output '--- Claude programs'
    foreach ($app in @(Get-ClientApp)) {
        if ($app['kind'] -eq 'cli' -and $ClientOptions.SkipCli) { continue }
        Install-AppPackage $app
    }
}

function Get-ClientConfigFile {
    return @('settings.json')
}

# uninstall.ps1: settings.json without the repo's part: its hook handlers (known by their path), and the env values,
# permission rules and settings it wrote while they still hold the repo's values. The PC's own keys and hooks stay;
# enabledPlugins and the marketplaces belong to the plugins (the toolkit part uninstalls those with `claude plugin`).
function Clear-ClientConfig {
    Write-Output '--- settings.json'
    $incomingPath = Join-Path $ClientTree 'settings.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: settings.json'; return }
    $incoming = ConvertFrom-PortableNode (Read-JsonFile $incomingPath)
    foreach ($key in @('enabledPlugins', 'extraKnownMarketplaces', 'hooks')) { $incoming.Remove($key) }
    Add-PcSetting $incoming
    $withoutOwnHooks = {
        param($Document)
        if ($Document['hooks'] -isnot [System.Collections.IDictionary]) { return $Document }
        $hooks = Merge-Dictionary $Document['hooks'] ([ordered]@{})
        foreach ($eventName in @($hooks.Keys)) {
            $kept = Select-ForeignHookEntry $hooks[$eventName]
            if ($kept.Count -eq 0) { $hooks.Remove($eventName) } else { $hooks[$eventName] = $kept.ToArray() }
        }
        if ($hooks.Count -eq 0) { $Document.Remove('hooks') } else { $Document['hooks'] = $hooks }
        return $Document
    }
    Clear-RepoJson -Path (Join-Path $ConfigDir 'settings.json') -Label 'settings.json' -Incoming $incoming -MapPaths @('env', 'permissions', 'modelSettings') -Prepare $withoutOwnHooks
}

function Complete-ClientInstall {
    if (-not $ClientOptions.SkipPlugins) { Install-Plugin }
    if (Test-ClientChanged) { $ManualSteps.Add('quit Claude Desktop completely (tray icon -> Quit) and close every Claude Code terminal, then relaunch, so PATH, env and hooks reload') }
    $ManualSteps.Add('sign in: `claude` then `/login`')
}

function Test-OwnHookHandler($Handler) {
    if ($Handler -isnot [System.Collections.IDictionary] -or -not $Handler.Contains('command')) { return $false }
    $ownPrefix = '"' + $ConfigDir.Replace('\', '/').TrimEnd('/') + '/' + $OwnHookFolder
    return "$($Handler['command'])".Replace('\', '/').IndexOf($ownPrefix, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}

function Test-OwnHookEntry($Entry) {
    if ($Entry -isnot [System.Collections.IDictionary] -or -not $Entry.Contains('hooks')) { return $false }
    return @(@($Entry['hooks']) | Where-Object { Test-OwnHookHandler $_ }).Count -gt 0
}

# The hook entries without the repo's own handlers: an entry that also holds the PC's own handlers keeps those, and
# an entry left with no handler goes.
function Select-ForeignHookEntry($Entries) {
    $kept = [System.Collections.Generic.List[object]]::new()
    foreach ($entry in @($Entries)) {
        if ($null -eq $entry) { continue }
        if (-not (Test-OwnHookEntry $entry)) { $kept.Add($entry); continue }
        $handlers = @(@($entry['hooks']) | Where-Object { -not (Test-OwnHookHandler $_) })
        if ($handlers.Count -eq 0) { continue }
        $copy = Merge-Dictionary $entry ([ordered]@{})
        $copy['hooks'] = $handlers
        $kept.Add($copy)
    }
    return , $kept
}

function Select-KeptAskRule($Rules) {
    $kept = [System.Collections.Generic.List[object]]::new()
    foreach ($rule in @($Rules)) { if ($rule -notin $RetiredAskRules) { $kept.Add($rule) } }
    # a note, not a manual step: the PC may keep the rule on purpose, and a step would repeat after every install
    foreach ($rule in $kept) { Write-Information "note: settings.json permissions.ask still has `"$rule`" (not from this repo): ask rules show a dialog even in Bypass permissions mode; remove it if that is unwanted" -InformationAction Continue }
    return , $kept
}

function Select-CurrentEnvValue($Environment) {
    foreach ($name in @($RetiredEnvValues.Keys)) {
        if ($Environment.Contains($name) -and "$($Environment[$name])" -eq $RetiredEnvValues[$name]) { $Environment.Remove($name) }
    }
    return $Environment
}

# The PC's own plugins stay; an inventory plugin left out of this PC's choice goes, even if an earlier run added it.
function Select-ChosenPlugin($EnabledPlugins) {
    $inventoryPluginIds = @($Inventory['plugins'] | ForEach-Object { $_['id'] })
    foreach ($pluginId in @($EnabledPlugins.Keys)) {
        if ($pluginId -in $inventoryPluginIds -and $pluginId -notin $Selection.pluginIds) { $EnabledPlugins.Remove($pluginId) }
    }
    return $EnabledPlugins
}

# The repo's own hook handlers replace earlier copies of themselves, also in events the repo no longer defines (they
# would run a retired or moved hook file); every other handler stays, also one that shares an entry with a repo one.
function Merge-HookSetting($Existing, $Incoming) {
    $hooks = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($eventName in @($hooks.Keys | Where-Object { -not $Incoming.Contains($_) })) {
        $entries = @($hooks[$eventName])
        if (@($entries | Where-Object { Test-OwnHookEntry $_ }).Count -eq 0) { continue }
        $kept = Select-ForeignHookEntry $entries
        if ($kept.Count -eq 0) { $hooks.Remove($eventName) } else { $hooks[$eventName] = $kept }
    }
    foreach ($eventName in @($Incoming.Keys)) {
        $kept = Select-ForeignHookEntry $(if ($hooks.Contains($eventName)) { $hooks[$eventName] })
        $hooks[$eventName] = Add-NewHookHandler $kept $Incoming[$eventName]
    }
    return $hooks
}

# An entry's matcher and other keys, its handlers left out, as JSON.
function Get-HookEntryKey($Entry) {
    if ($Entry -isnot [System.Collections.IDictionary]) { return $Entry | ConvertTo-Json -Depth 50 -Compress }
    $rest = Merge-Dictionary $Entry ([ordered]@{})
    $rest.Remove('hooks')
    return $rest | ConvertTo-Json -Depth 50 -Compress
}

# The kept entries, then each repo entry with only the handlers that a kept entry of the same matcher lacks (compared
# as JSON): the repo copy can hold this PC's own entry, or the part of it without a token (sync.ps1), and a re-install
# on this PC must not double it.
function Add-NewHookHandler($Kept, $Incoming) {
    $merged = [System.Collections.Generic.List[object]]::new()
    foreach ($entry in @($Kept)) { $merged.Add($entry) }
    foreach ($entry in @($Incoming | Where-Object { $null -ne $_ })) {
        $entryKey = Get-HookEntryKey $entry
        $present = @(foreach ($keptEntry in @($Kept)) {
                if ((Get-HookEntryKey $keptEntry) -cne $entryKey) { continue }
                if ($keptEntry -isnot [System.Collections.IDictionary]) { $entryKey; continue }
                foreach ($handler in @($keptEntry['hooks'])) { $handler | ConvertTo-Json -Depth 50 -Compress }
            })
        if ($entry -isnot [System.Collections.IDictionary]) {
            if ($entryKey -cnotin $present) { $merged.Add($entry) }
            continue
        }
        $handlers = @(@($entry['hooks']) | Where-Object { ($_ | ConvertTo-Json -Depth 50 -Compress) -cnotin $present })
        if ($handlers.Count -eq 0) { continue }
        $copy = Merge-Dictionary $entry ([ordered]@{})
        $copy['hooks'] = $handlers
        $merged.Add($copy)
    }
    return , $merged
}

# Existing keys stay; the repo wins per key it defines, inside objects too (Merge-NestedSetting); permission lists are
# unioned; hooks as Merge-HookSetting says; retired values go.
function Merge-Setting($Existing, $Incoming) {
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $existingValue = if ($merged.Contains($key)) { $merged[$key] } else { $null }
        switch ($key) {
            'env' { $merged[$key] = Select-CurrentEnvValue (Merge-Dictionary $existingValue $Incoming[$key]) }
            'enabledPlugins' { $merged[$key] = Select-ChosenPlugin (Merge-Dictionary $existingValue $Incoming[$key]) }
            'permissions' {
                $permissions = Merge-Dictionary $existingValue $Incoming[$key]
                foreach ($listName in @('allow', 'ask', 'deny')) {
                    if ($Incoming[$key].Contains($listName)) { $permissions[$listName] = Merge-UniqueList $(if ($existingValue) { $existingValue[$listName] }) $Incoming[$key][$listName] }
                }
                if ($permissions.Contains('allow')) {
                    $permissions['allow'] = @(@($permissions['allow']) | Where-Object { $_ -notin $RetiredAllowRules })
                }
                if ($permissions.Contains('deny')) {
                    $permissions['deny'] = @(@($permissions['deny']) | Where-Object { $_ -notin $RetiredDenyRules })
                }
                if ($permissions.Contains('ask')) {
                    $keptAskRules = Select-KeptAskRule $permissions['ask']
                    if ($keptAskRules.Count -eq 0) { $permissions.Remove('ask') } else { $permissions['ask'] = $keptAskRules }
                }
                $merged[$key] = $permissions
            }
            'hooks' { $merged[$key] = Merge-HookSetting $existingValue $Incoming[$key] }
            default { $merged[$key] = Merge-NestedSetting $existingValue $Incoming[$key] }
        }
    }
    # after the loop: the plugins the merge keeps decide, so a marketplace of a plugin it just dropped goes in this run
    if ($Incoming.Contains('extraKnownMarketplaces')) {
        $merged['extraKnownMarketplaces'] = Select-UsedMarketplace -Marketplaces $merged['extraKnownMarketplaces'] -Incoming $Incoming['extraKnownMarketplaces'] -ExistingSettings $merged
    }
    foreach ($name in @($RetiredSettingValues.Keys)) {
        if ($merged.Contains($name) -and $merged[$name] -is [bool] -and $merged[$name] -eq $RetiredSettingValues[$name]) { $merged.Remove($name) }
    }
    return $merged
}

# Objects merge key by key, at every depth (the PC's own marketplaces, model settings and attribution keys stay); the
# repo wins every other value it defines. The comma keeps a list a list.
function Merge-NestedSetting($Existing, $Incoming) {
    if ($Incoming -isnot [System.Collections.IDictionary]) { return , $Incoming }
    # an Existing that is no object counts as empty
    $merged = Merge-Dictionary $Existing ([ordered]@{})
    foreach ($key in @($Incoming.Keys)) {
        $merged[$key] = Merge-NestedSetting $(if ($merged.Contains($key)) { $merged[$key] }) $Incoming[$key]
    }
    return $merged
}

# The marketplace of a plugin id <name>@<marketplace>.
function Get-PluginMarketplace([string]$PluginId) {
    $at = $PluginId.LastIndexOf('@')
    if ($at -lt 0) { return '' }
    return $PluginId.Substring($at + 1)
}

# The marketplaces this PC uses: those of the chosen plugins and of the plugins its settings.json already names.
function Get-UsedMarketplace($ExistingSettings) {
    $pluginIds = @($Selection.pluginIds)
    if ($ExistingSettings -is [System.Collections.IDictionary] -and $ExistingSettings['enabledPlugins'] -is [System.Collections.IDictionary]) {
        $pluginIds += @($ExistingSettings['enabledPlugins'].Keys)
    }
    return @($pluginIds | ForEach-Object { Get-PluginMarketplace "$_" } | Where-Object { $_ } | Select-Object -Unique)
}

# A marketplace the repo defines stays only while a plugin of this PC comes from it (plugins.json can name one that
# only a plugin nobody chose needs); the PC's own marketplaces stay.
function Select-UsedMarketplace($Marketplaces, $Incoming, $ExistingSettings) {
    $used = Get-UsedMarketplace $ExistingSettings
    foreach ($name in @($Incoming.Keys)) {
        if ($name -notin $used) { $Marketplaces.Remove($name) }
    }
    return $Marketplaces
}

# This PC's values (sync.ps1 strips them again) and only the chosen plugins: an enabledPlugins entry for a plugin that
# is not installed makes Claude Code offer to install it.
function Add-PcSetting($Settings) {
    if (-not $Settings.Contains('env')) { $Settings['env'] = [ordered]@{} }
    $Settings['env']['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'] = "$($PcProfile.maxSubagents)"
    if ($PcProfile.gitBash) { $Settings['env']['CLAUDE_CODE_GIT_BASH_PATH'] = $PcProfile.gitBash }
    if (-not $Settings.Contains('enabledPlugins')) { return }
    foreach ($pluginId in @($Settings['enabledPlugins'].Keys)) {
        if ($pluginId -notin $Selection.pluginIds) { $Settings['enabledPlugins'].Remove($pluginId) }
    }
}

function Install-Setting {
    Write-Output '--- settings.json'
    $incomingPath = Join-Path $ClientTree 'settings.json'
    if (-not (Test-Path -LiteralPath $incomingPath)) { Write-Output 'absent in repo: settings.json'; return }
    $incoming = ConvertFrom-PortableNode (Read-JsonFile $incomingPath) -BashCommand
    Add-PcSetting $incoming
    $targetPath = Join-Path $ConfigDir 'settings.json'
    $live = Read-LiveJson $targetPath 'settings.json'
    if (-not $live) { return }
    Add-MissingSecretStep -Incoming $incoming -Live $live.document
    $merged = Merge-Setting $live.document $incoming
    Save-MergedJson -Path $targetPath -Live $live -Merged $merged -Label 'settings.json'
}

# True when a dotted path (statusLine.command, hooks.Stop.0.hooks.0.command) names a value in parsed settings.
function Test-SettingPathSet($Settings, [string]$DottedPath) {
    $node = $Settings
    foreach ($part in $DottedPath -split '\.') {
        $index = 0
        if ($node -is [System.Collections.IDictionary] -and $node.Contains($part)) { $node = $node[$part] }
        elseif ($node -is [System.Collections.IList] -and [int]::TryParse($part, [ref]$index) -and $index -lt $node.Count) { $node = $node[$index] }
        else { return $false }
    }
    return $null -ne $node -and "$node" -ne ''
}

# A step for each secret value sync.ps1 left out of the repo that this PC has not set yet: env values (settings.json
# env, or an environment variable) and other values (dotted paths in settings.meta.json secretSettingKeys). The PC's
# own values stay, as the merge keeps keys the repo copy lacks; an object the repo copy holds without the value this
# PC lacks (statusLine without its command) is not installed. Only names are printed, never values.
function Add-MissingSecretStep($Incoming, $Live) {
    $meta = Read-JsonFile (Join-Path $ClientTree 'settings.meta.json')
    if (-not $meta) { return }
    $environment = if ($Live -is [System.Collections.IDictionary] -and $Live.Contains('env')) { $Live['env'] } else { $null }
    foreach ($name in @($meta['secretEnvKeys'] | Where-Object { $_ })) {
        if (Test-EnvValueSet $name $environment) { continue }
        $ManualSteps.Add("set the env value `"$name`" (settings.json env, or a user environment variable); sync.ps1 keeps secret values out of the repo")
    }
    foreach ($dottedPath in @($(if ($meta.Contains('secretSettingKeys')) { $meta['secretSettingKeys'] }) | Where-Object { $_ })) {
        if (Test-SettingPathSet $Live $dottedPath) { continue }
        Clear-IncompleteSetting $Incoming $dottedPath
        $ManualSteps.Add("set `"$dottedPath`" in settings.json on this PC; sync.ps1 keeps secret values out of the repo")
    }
}

# The object the repo copy holds without a secret value: a top-level one (statusLine without its command), or the named
# entry below a top-level key (extraKnownMarketplaces.<name> without its source url). A token inside a list item took
# the whole item out of the repo copy already (sync.ps1).
function Clear-IncompleteSetting($Incoming, [string]$DottedPath) {
    $parts = @($DottedPath -split '\.')
    if ($parts.Count -lt 2 -or @($parts -match '^\d+$').Count -gt 0) { return }
    if ($parts.Count -eq 2) { $Incoming.Remove($parts[0]); return }
    if ($Incoming[$parts[0]] -is [System.Collections.IDictionary]) { $Incoming[$parts[0]].Remove($parts[1]) }
}

# The marketplaces sync.ps1 left out of plugins.json because their address holds a token (settings.meta.json
# secretPluginKeys: marketplaces.<name>.url).
function Get-PrivateMarketplaceName {
    $meta = Read-JsonFile (Join-Path $ClientTree 'settings.meta.json')
    if (-not $meta -or -not $meta.Contains('secretPluginKeys')) { return @() }
    $pattern = '^marketplaces\.(.+)\.[^.]+$'
    $names = foreach ($path in @($meta['secretPluginKeys'])) { if ($path -match $pattern) { $Matches[1] } }
    return @($names | Select-Object -Unique)
}

function Install-Plugin {
    Write-Output '--- plugins'
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { $ManualSteps.Add('install Claude Code, sign in (`claude`, then `/login`), then run install.ps1 -Clients claude again for the plugins'); return }
    $pluginsDocument = Read-JsonFile (Join-Path $ClientTree 'plugins.json')
    $wanted = if ($pluginsDocument) { $pluginsDocument } else { [ordered]@{ marketplaces = @(); plugins = @() } }
    $presentMarketplaces = @(@(Invoke-ClaudeJson @('plugin', 'marketplace', 'list', '--json')) | ForEach-Object { $_['name'] })
    # only the marketplaces a chosen plugin comes from
    $chosenMarketplaces = Get-UsedMarketplace $null
    # a marketplace whose address holds a token is added by hand, and its plugins wait for that
    $privateMarketplaces = @(Get-PrivateMarketplaceName | Where-Object { $_ -in $chosenMarketplaces -and $_ -notin $presentMarketplaces })
    foreach ($name in $privateMarketplaces) { $ManualSteps.Add("add marketplace $name by hand (its address holds a token, which sync.ps1 keeps out of the repo), then run install.ps1 -Clients claude again for its plugins") }
    foreach ($marketplace in @($wanted['marketplaces'])) {
        if ($marketplace['name'] -in $presentMarketplaces -or $marketplace['name'] -notin $chosenMarketplaces) { continue }
        $location = switch ($marketplace['source']) { 'github' { $marketplace['repo'] } 'git' { $marketplace['url'] } 'url' { $marketplace['url'] } default { $null } }
        if (-not $location) { $ManualSteps.Add("add marketplace $($marketplace['name']) by hand (source $($marketplace['source']) is not portable)"); continue }
        if ($marketplace.Contains('ref') -and $marketplace['ref']) { $location = "$location#$($marketplace['ref'])" }
        Invoke-PluginCommand @('plugin', 'marketplace', 'add', $location) "marketplace add $($marketplace['name'])"
    }
    $present = @{}
    # the inventory step already listed them (installer/apps.ps1); ask claude only when it did not
    $installedPlugins = if ($null -ne $script:InstalledPluginList) { $script:InstalledPluginList } else { Invoke-ClaudeJson @('plugin', 'list', '--json') }
    foreach ($plugin in @($installedPlugins)) { if ($plugin['scope'] -eq 'user') { $present[$plugin['id']] = [bool]$plugin['enabled'] } }
    # plugins.json is what the source PC had installed; the inventory decides what is wanted and which stay disabled.
    $listed = @{}
    foreach ($plugin in @($wanted['plugins'])) { $listed[$plugin['id']] = $plugin }
    $inventoryPlugins = @{}
    foreach ($plugin in @($Inventory['plugins'])) { $inventoryPlugins[$plugin['id']] = $plugin }
    foreach ($id in $Selection.pluginIds) {
        if ($id -match $PluginIdsNotPortable -or (Get-PluginMarketplace $id) -in $privateMarketplaces) { continue }
        if ($listed.ContainsKey($id) -and $listed[$id]['scope'] -ne 'user') { continue }
        $entry = if ($inventoryPlugins.ContainsKey($id)) { $inventoryPlugins[$id] } else { $listed[$id] }
        $keepEnabled = -not ($entry.Contains('enabled') -and -not $entry['enabled'])
        if (-not $present.ContainsKey($id)) { Invoke-PluginCommand @('plugin', 'install', $id, '--scope', 'user', '--json') "install $id"; $present[$id] = $true }
        if (-not $keepEnabled -and $present[$id]) { Invoke-PluginCommand @('plugin', 'disable', $id, '--scope', 'user', '--json') "disable $id at user scope" }
    }
}

function Invoke-PluginCommand([string[]]$Arguments, [string]$Label) {
    if ($DryRun) { Write-Output "dry-run: claude $($Arguments -join ' ')"; return }
    Assert-NotTestInstall 'the plugin step'
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & claude @Arguments 2>&1
    if ($LASTEXITCODE -eq 0) { Write-Output "done: $Label"; return }
    $text = ($output -join ' ')
    if ($text -match 'already_in_goal_state|already installed|already enabled|already disabled') { Write-Output "done: $Label (already)"; return }
    $Issues.Add("$Label failed: $($text.Substring(0, [Math]::Min(200, $text.Length)))")
}

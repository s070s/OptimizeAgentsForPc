# Client program functions, dot-sourced by install.ps1 and uninstall.ps1 after installer/common.ps1: which client
# programs and toolkit packages this PC has (winget, npm, mise, PowerShell modules, Claude Code plugins), whether a
# client is running, and the winget install of a client program.

# Tests: with AGENTS_INSTALL_TEST=1 these stand in for what winget, npm, mise, PowerShell and claude report
# (comma-separated: winget ids, npm:<package>, mise:<tool>, psmodule:<name>, plugin:<id>) and for running processes.
$TestPackagesVariable = 'AGENTS_TEST_INSTALLED_PACKAGES'
$TestProcessesVariable = 'AGENTS_TEST_RUNNING_PROCESSES'
# winget exit codes that mean "nothing to do": already installed, no applicable update
$WingetNothingToDoExitCodes = @(-1978335135, -1978335189)
# True when this run installed a client program (or the toolkit changed programs or PATH): the clients then ask for a restart.
$ProgramChanged = $false
# What Get-InstalledPackageSet found: one set of keys (winget ids, npm:, mise:, psmodule:, plugin:), each source read
# once per run, on first use (an install adds its id; an uninstall empties the cache).
$InstalledPackageCache = $null
$LoadedPackageSources = @{}
# `claude plugin list --json` as read by the 'plugin' source ($null: not read, or nothing came back).
$InstalledPluginList = $null
# True when `winget export` produced nothing, so a program is looked for with `winget list` one by one.
$WingetExportFailed = $false

# Reads one source into the cache: winget (one `winget export`), npm (global packages), mise, psmodule (the modules
# PowerShellGet installed, the only ones Uninstall-Module can remove) or plugin (Claude Code, user scope). Tests read
# AGENTS_TEST_INSTALLED_PACKAGES instead (and nothing else).
function Add-InstalledPackageSource([string]$SourceName) {
    $set = $script:InstalledPackageCache
    if ($env:AGENTS_INSTALL_TEST -eq '1') {
        foreach ($name in @("$([Environment]::GetEnvironmentVariable($TestPackagesVariable))" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) { [void]$set.Add($name) }
        return
    }
    $PSNativeCommandUseErrorActionPreference = $false
    switch ($SourceName) {
        'winget' {
            if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return }
            $exportPath = Join-Path $StagingDir 'winget-export.json'
            New-Item -ItemType Directory -Force $StagingDir | Out-Null
            Remove-Item -LiteralPath $exportPath -Force -ErrorAction SilentlyContinue
            $exportOutput = & winget export -o $exportPath --accept-source-agreements --disable-interactivity 2>&1
            $exportCode = $LASTEXITCODE
            $export = $null
            if (Test-Path -LiteralPath $exportPath) { try { $export = Read-JsonFile $exportPath } catch { $export = $null } }
            if (-not $export) {
                $script:WingetExportFailed = $true
                $exportText = ($exportOutput -join ' ')
                $Issues.Add("winget could not list the installed packages (exit ${exportCode}: $($exportText.Substring(0, [Math]::Min(200, $exportText.Length)))); programs are looked for one by one, and an installed one may show as absent")
            }
            foreach ($wingetSource in @($(if ($export) { $export['Sources'] }))) {
                foreach ($package in @($wingetSource['Packages'])) { if ($package) { [void]$set.Add("$($package['PackageIdentifier'])") } }
            }
        }
        'npm' {
            if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { return }
            $npmText = (& npm ls -g --depth=0 --json 2>$null) -join "`n"
            try { $npm = ConvertFrom-JsonText $npmText } catch { $npm = $null }
            if ($npm -is [System.Collections.IDictionary] -and $npm['dependencies'] -is [System.Collections.IDictionary]) {
                foreach ($name in @($npm['dependencies'].Keys)) { [void]$set.Add("npm:$name") }
            }
        }
        'mise' {
            if (-not (Get-Command mise -ErrorAction SilentlyContinue)) { return }
            $miseText = (& mise ls -g --json 2>$null) -join "`n"
            try { $mise = ConvertFrom-JsonText $miseText } catch { $mise = $null }
            if ($mise -is [System.Collections.IDictionary]) { foreach ($name in @($mise.Keys)) { [void]$set.Add("mise:$name") } }
        }
        'psmodule' {
            # PowerShellGet's records, not Get-Module: a module that ships with Windows (Pester 3.4) cannot be uninstalled
            try { foreach ($module in @(Get-InstalledModule -ErrorAction Stop)) { [void]$set.Add("psmodule:$($module.Name)") } }
            catch { Write-Verbose "no PowerShellGet module records: $($_.Exception.Message)" }
        }
        'plugin' {
            if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { return }
            $plugins = @(Invoke-ClaudeJsonSafe @('plugin', 'list', '--json'))
            # kept for Install-Plugin (id, scope, enabled), so the claude CLI lists the plugins once per run; an empty or
            # failed list is not kept (it cannot be told apart), the reader then asks claude itself
            if ($plugins.Count -gt 0) { $script:InstalledPluginList = $plugins }
            foreach ($plugin in $plugins) {
                if ($plugin -is [System.Collections.IDictionary] -and $plugin['scope'] -eq 'user') { [void]$set.Add("plugin:$($plugin['id'])") }
            }
        }
    }
}

# The cache with the given sources read (each only once); the other sources stay unread.
function Get-InstalledPackageSet([string[]]$Sources) {
    if ($null -eq $script:InstalledPackageCache) {
        $script:InstalledPackageCache = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $script:LoadedPackageSources = @{}
    }
    foreach ($source in $Sources) {
        if ($script:LoadedPackageSources.ContainsKey($source)) { continue }
        $script:LoadedPackageSources[$source] = $true
        Add-InstalledPackageSource $source
    }
    return , $script:InstalledPackageCache
}

# The set of this PC's winget package ids, npm global packages and mise tools; with -Toolkit also the PowerShell modules
# and Claude Code plugins (the slow part, read only on request). The install steps read only the sources they need,
# through Get-InstalledPackageSet.
function Get-InstalledPackage([switch]$Toolkit) {
    $sources = @('winget', 'npm', 'mise')
    if ($Toolkit) { $sources += @('psmodule', 'plugin') }
    return , (Get-InstalledPackageSet $sources)
}

# True when winget lists the package (used when `winget export` failed).
function Test-WingetListed([string]$PackageId) {
    if ($env:AGENTS_INSTALL_TEST -eq '1') { return $false }
    $PSNativeCommandUseErrorActionPreference = $false
    & winget list --id $PackageId -e --accept-source-agreements --disable-interactivity 2>&1 | Out-Null
    return $LASTEXITCODE -eq 0
}

# `claude <args>` as parsed JSON; @() when it fails.
function Invoke-ClaudeJsonSafe([string[]]$Arguments) {
    $PSNativeCommandUseErrorActionPreference = $false
    $text = (& claude @Arguments 2>$null) -join "`n"
    if ($LASTEXITCODE -ne 0) { return @() }
    # ConvertFrom-JsonText hands a JSON list back as one list: @() makes it the plugin items themselves
    try { $parsed = ConvertFrom-JsonText $text; return @($parsed) } catch { return @() }
}

# How a client program is installed here: winget, npm, native (its files), command (on PATH by another way) or ''.
# Tests count only what AGENTS_TEST_INSTALLED_PACKAGES names and the scratch home's files.
# Only the sources the app can come from are read (winget for its package, npm for its npm name).
function Get-AppSource($App) {
    if ($App['package']) {
        $installed = Get-InstalledPackageSet @('winget')
        if ($installed.Contains($App['package'])) { return 'winget' }
        if ($WingetExportFailed -and (Test-WingetListed $App['package'])) { return 'winget' }
    }
    if ($App.Contains('npm') -and $App['npm'] -and (Get-InstalledPackageSet @('npm')).Contains("npm:$($App['npm'])")) { return 'npm' }
    if ($App.Contains('nativeFiles') -and @(Get-AppNativePath $App | Where-Object { Test-Path -LiteralPath $_ }).Count -gt 0) { return 'native' }
    if ($env:AGENTS_INSTALL_TEST -ne '1' -and $App['command'] -and (Get-Command $App['command'] -CommandType Application -ErrorAction SilentlyContinue)) { return 'command' }
    return ''
}

# A program's own files (~/ = the home folder) as full paths.
function Get-AppNativePath($App) {
    return @(@($App['nativeFiles']) | Where-Object { $_ } | ForEach-Object { if ($_.StartsWith('~/')) { Get-FullPath (Join-Path $HOME $_.Substring(2)) } else { $_ } })
}

# The client processes running now (tests: AGENTS_TEST_RUNNING_PROCESSES), by the app's process names.
function Get-RunningClientProcess([string[]]$Names) {
    if ($env:AGENTS_INSTALL_TEST -eq '1') {
        $running = @("$([Environment]::GetEnvironmentVariable($TestProcessesVariable))" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        return @($Names | Where-Object { $_ -in $running })
    }
    return @(Get-Process -Name $Names -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName) (PID $($_.Id))" } | Select-Object -Unique)
}

# The node processes running an npm-installed program now (tests: npm:<package> in AGENTS_TEST_RUNNING_PROCESSES): an
# npm CLI runs as node.exe with its package folder on the command line.
function Get-RunningNpmProgram([string[]]$Packages) {
    $Packages = @($Packages | Where-Object { $_ })
    if ($Packages.Count -eq 0) { return @() }
    if ($env:AGENTS_INSTALL_TEST -eq '1') {
        $running = @("$([Environment]::GetEnvironmentVariable($TestProcessesVariable))" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        return @($Packages | Where-Object { "npm:$_" -in $running } | ForEach-Object { "node ($_)" })
    }
    $nodes = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)
    return @(foreach ($package in $Packages) {
            # the folder name ends at a "/": node_modules/@openai/codex-sdk is not node_modules/@openai/codex
            $folder = "node_modules/$package/".ToLowerInvariant()
            foreach ($node in $nodes) {
                if ("$($node.CommandLine)".Replace('\', '/').ToLowerInvariant().Contains($folder)) { "node $package (PID $($node.ProcessId))" }
            }
        })
}

# Installs a client program with winget unless it is present (its command on PATH, or its winget package).
function Install-AppPackage($App) {
    $present = Get-AppSource $App
    if ($present) { Write-Output "present: $($App['name'])$(if ($present -eq 'winget') { " ($($App['package']))" })"; return }
    if ($DryRun) { Write-Output "dry-run: winget install -e --id $($App['package'])"; return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add("install $($App['name']) (winget install -e --id $($App['package']) once winget is available)")
        return
    }
    Assert-NotTestInstall "the $($App['name']) step"
    Invoke-WingetInstall -PackageId $App['package'] -Name $App['name'] | Out-Null
}

# The one winget install of a client program (the desktop apps and every CLI use it): a package already there is left
# alone (--no-upgrade, like setup.ps1), "nothing to do" exit codes count as done and the session PATH is refreshed.
# Prints "done: ..." or adds an issue with the exit code and the last 200 characters of winget's text; returns whether it worked (the
# line goes to the information stream, not the output, which carries the result). $ProgramChanged is set only by a real
# install.
function Invoke-WingetInstall([string]$PackageId, [string]$Name) {
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & winget install -e --no-upgrade --id $PackageId --disable-interactivity --accept-package-agreements --accept-source-agreements 2>&1
    $exitCode = $LASTEXITCODE
    if ($exitCode -eq 0 -or $exitCode -in $WingetNothingToDoExitCodes) {
        Write-Information "done: winget install $PackageId" -InformationAction Continue
        if ($exitCode -eq 0) { $script:ProgramChanged = $true }
        # the next Get-AppSource of this run sees it without another `winget export`
        if ($null -ne $script:InstalledPackageCache) { [void]$script:InstalledPackageCache.Add($PackageId) }
        # its command is on the registry PATH now; the later steps of this run look for it here
        if (Get-Command Add-RegistryPathToSession -ErrorAction SilentlyContinue) { Add-RegistryPathToSession }
        return $true
    }
    # winget's reason comes last, after its license notice and progress lines: keep the end of the text
    $text = ($output -join ' ').Trim()
    $Issues.Add("$Name install failed (exit $exitCode): $($text.Substring([Math]::Max(0, $text.Length - 200)))")
    return $false
}

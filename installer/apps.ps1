# Client program functions, dot-sourced by install.ps1 and uninstall.ps1 after installer/common.ps1: which client
# programs and toolkit packages this PC has (winget, npm, mise, PowerShell modules, Claude Code plugins), whether a
# client is running, and the winget install of a client program.

# Tests: with AGENTS_INSTALL_TEST=1 these stand in for what winget, npm, mise, PowerShell and claude report
# (comma-separated: winget ids, npm:<package>, mise:<tool>, psmodule:<name>, plugin:<id>) and for running processes.
$TestPackagesVariable = 'AGENTS_TEST_INSTALLED_PACKAGES'
$TestProcessesVariable = 'AGENTS_TEST_RUNNING_PROCESSES'
# winget exit codes that mean "nothing to do": already installed, no applicable update
$WingetNothingToDoExitCodes = @(-1978335135, -1978335189)
# What Get-InstalledPackage found, read once per run (an install empties it).
$InstalledPackageCache = $null
# Whether the cache holds the PowerShell modules and Claude Code plugins too (the slow part, read only on request).
$InstalledToolkitRead = $false

# The set of this PC's winget package ids (one `winget export`), npm global packages and mise tools; with -Toolkit also
# the PowerShell modules PowerShellGet installed (the only ones Uninstall-Module can remove) and Claude Code plugins.
# Tests read AGENTS_TEST_INSTALLED_PACKAGES instead (and nothing else).
function Get-InstalledPackage([switch]$Toolkit) {
    if ($script:InstalledPackageCache) {
        if ($Toolkit -and -not $script:InstalledToolkitRead) { Add-ToolkitPackage $script:InstalledPackageCache }
        return , $script:InstalledPackageCache
    }
    $set = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    if ($env:AGENTS_INSTALL_TEST -eq '1') {
        foreach ($name in @("$([Environment]::GetEnvironmentVariable($TestPackagesVariable))" -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) { [void]$set.Add($name) }
        $script:InstalledPackageCache = $set
        $script:InstalledToolkitRead = $true
        return , $set
    }
    $PSNativeCommandUseErrorActionPreference = $false
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        $exportPath = Join-Path $StagingDir 'winget-export.json'
        New-Item -ItemType Directory -Force $StagingDir | Out-Null
        & winget export -o $exportPath --accept-source-agreements --disable-interactivity 2>&1 | Out-Null
        $export = if (Test-Path -LiteralPath $exportPath) { Read-JsonFile $exportPath } else { $null }
        foreach ($source in @($(if ($export) { $export['Sources'] }))) {
            foreach ($package in @($source['Packages'])) { if ($package) { [void]$set.Add("$($package['PackageIdentifier'])") } }
        }
    }
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        $npmText = (& npm ls -g --depth=0 --json 2>$null) -join "`n"
        try { $npm = ConvertFrom-JsonText $npmText } catch { $npm = $null }
        if ($npm -is [System.Collections.IDictionary] -and $npm['dependencies'] -is [System.Collections.IDictionary]) {
            foreach ($name in @($npm['dependencies'].Keys)) { [void]$set.Add("npm:$name") }
        }
    }
    if (Get-Command mise -ErrorAction SilentlyContinue) {
        $miseText = (& mise ls -g --json 2>$null) -join "`n"
        try { $mise = ConvertFrom-JsonText $miseText } catch { $mise = $null }
        if ($mise -is [System.Collections.IDictionary]) { foreach ($name in @($mise.Keys)) { [void]$set.Add("mise:$name") } }
    }
    $script:InstalledPackageCache = $set
    $script:InstalledToolkitRead = $false
    if ($Toolkit) { Add-ToolkitPackage $set }
    return , $set
}

# The PowerShell modules and Claude Code plugins, added to the set of Get-InstalledPackage. Modules come from
# PowerShellGet's records, not Get-Module: a module that ships with Windows (Pester 3.4) cannot be uninstalled.
function Add-ToolkitPackage($Set) {
    $PSNativeCommandUseErrorActionPreference = $false
    try { foreach ($module in @(Get-InstalledModule -ErrorAction Stop)) { [void]$Set.Add("psmodule:$($module.Name)") } }
    catch { Write-Verbose "no PowerShellGet module records: $($_.Exception.Message)" }
    if (Get-Command claude -ErrorAction SilentlyContinue) {
        foreach ($plugin in @(Invoke-ClaudeJsonSafe @('plugin', 'list', '--json'))) {
            if ($plugin -is [System.Collections.IDictionary] -and $plugin['scope'] -eq 'user') { [void]$Set.Add("plugin:$($plugin['id'])") }
        }
    }
    $script:InstalledToolkitRead = $true
}

# `claude <args>` as parsed JSON; @() when it fails.
function Invoke-ClaudeJsonSafe([string[]]$Arguments) {
    $PSNativeCommandUseErrorActionPreference = $false
    $text = (& claude @Arguments 2>$null) -join "`n"
    if ($LASTEXITCODE -ne 0) { return @() }
    try { return @(ConvertFrom-JsonText $text) } catch { return @() }
}

# The mise tool name of an inventory package (node@lts -> node, npm:repomix -> npm:repomix, npm:@scope/name@1 ->
# npm:@scope/name): only an @ after the backend prefix and after the last / starts a version.
function Get-MiseToolName([string]$Package) {
    $at = $Package.LastIndexOf('@')
    $nameStart = [Math]::Max($Package.IndexOf(':') + 1, $Package.LastIndexOf('/') + 1)
    if ($at -gt $nameStart) { return $Package.Substring(0, $at) }
    return $Package
}

# How a client program is installed here: winget, npm, native (its files), command (on PATH by another way) or ''.
# Tests count only what AGENTS_TEST_INSTALLED_PACKAGES names and the scratch home's files.
function Get-AppSource($App) {
    $installed = Get-InstalledPackage
    if ($App['package'] -and $installed.Contains($App['package'])) { return 'winget' }
    if ($App.Contains('npm') -and $App['npm'] -and $installed.Contains("npm:$($App['npm'])")) { return 'npm' }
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
            $folder = "node_modules/$package".ToLowerInvariant()
            foreach ($node in $nodes) {
                if ("$($node.CommandLine)".Replace('\', '/').ToLowerInvariant().Contains($folder)) { "node $package (PID $($node.ProcessId))" }
            }
        })
}

# Installs a client program with winget unless it is present (its command on PATH, or its winget package).
function Install-AppPackage($App) {
    $present = Get-AppSource $App
    if (-not $present -and $App['command'] -and (Get-Command $App['command'] -ErrorAction SilentlyContinue)) { $present = 'command' }
    if ($present) { Write-Output "present: $($App['name'])$(if ($present -eq 'winget') { " ($($App['package']))" })"; return }
    if ($DryRun) { Write-Output "dry-run: winget install -e --id $($App['package'])"; return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        $ManualSteps.Add("install $($App['name']) (winget install -e --id $($App['package']) once winget is available)")
        return
    }
    Assert-NotTestInstall "the $($App['name']) step"
    $PSNativeCommandUseErrorActionPreference = $false
    $output = & winget install -e --id $App['package'] --disable-interactivity --accept-package-agreements --accept-source-agreements 2>&1
    if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -in $WingetNothingToDoExitCodes) {
        Write-Output "done: winget install $($App['package'])"
        $script:InstalledPackageCache = $null
        # its command is on the registry PATH now; the later steps of this run (plugins) look for it here
        if (Get-Command Add-RegistryPathToSession -ErrorAction SilentlyContinue) { Add-RegistryPathToSession }
        return
    }
    $text = ($output -join ' ')
    $Issues.Add("$($App['name']) install failed: $($text.Substring(0, [Math]::Min(200, $text.Length)))")
}

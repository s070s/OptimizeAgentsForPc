#Requires -Version 7
<#
.SYNOPSIS
Collects read-only evidence for a Windows PC problem (crash, freeze, slow boot) into one JSON report.
.DESCRIPTION
Changes nothing and needs no elevation: it only reads the event logs, the reliability records, the startup items, the
disk health and the OS build. A section that needs elevation or is unavailable says so ("status": "skipped" with the
reason) instead of failing the run. The full report goes to -OutDir; the console gets a short summary and the path.
Event IDs: System log Kernel-Power 41 (restart without a clean shutdown), EventLog 6008 (unexpected shutdown),
BugCheck 1001 (blue screen); Application log Application Error 1000 (crash), Application Hang 1002 (freeze).
Exit codes: 0 report written, 2 bad arguments.
.EXAMPLE
pwsh -NoProfile -NonInteractive -File collect.ps1 -Days 14
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 365)] [int] $Days = 7,
    [string] $OutDir = (Join-Path $env:TEMP '{{agents:temp-name}}\windows-pc-diagnose')
)
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$MAX_EVENTS_PER_LOG = 200
$MAX_RELIABILITY_RECORDS = 200
$MAX_MESSAGE_LENGTH = 300
$JSON_DEPTH = 5

# One report section: the result of $Body, or the reason it was skipped. The run never stops on one section.
function Get-Section([scriptblock] $Body) {
    try {
        return [ordered]@{ status = 'ok'; data = @(& $Body) }
    }
    catch [System.UnauthorizedAccessException] {
        return [ordered]@{ status = 'skipped'; reason = "needs an elevated prompt: $($_.Exception.Message)" }
    }
    catch {
        return [ordered]@{ status = 'skipped'; reason = $_.Exception.Message }
    }
}

function Test-Elevated {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-CrashEvent([string] $LogName, [hashtable[]] $Wanted, [datetime] $Since) {
    $found = foreach ($want in $Wanted) {
        $filter = @{ LogName = $LogName; ProviderName = $want.Provider; Id = $want.Id; StartTime = $Since }
        Get-WinEvent -FilterHashtable $filter -MaxEvents $MAX_EVENTS_PER_LOG -ErrorAction SilentlyContinue
    }
    foreach ($record in @($found | Sort-Object TimeCreated -Descending)) {
        $message = [string] $record.Message
        if ($message.Length -gt $MAX_MESSAGE_LENGTH) { $message = $message.Substring(0, $MAX_MESSAGE_LENGTH) }
        [ordered]@{
            time     = $record.TimeCreated.ToString('o')
            log      = $LogName
            id       = $record.Id
            provider = $record.ProviderName
            message  = $message
        }
    }
}

function Get-RunKeyItem {
    $keys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
    foreach ($key in $keys) {
        if (-not (Test-Path -LiteralPath $key)) { continue }
        $item = Get-ItemProperty -LiteralPath $key
        foreach ($property in $item.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' }) {
            [ordered]@{ key = $key; name = $property.Name; command = [string] $property.Value }
        }
    }
}

if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }
$since = (Get-Date).AddDays(-$Days)
$elevated = Test-Elevated

$systemWanted = @(
    @{ Provider = 'Microsoft-Windows-Kernel-Power'; Id = 41 },
    @{ Provider = 'EventLog'; Id = 6008 },
    @{ Provider = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001 }
)
$applicationWanted = @(
    @{ Provider = 'Application Error'; Id = 1000 },
    @{ Provider = 'Application Hang'; Id = 1002 }
)

$report = [ordered]@{
    collectedAt = (Get-Date).ToString('o')
    days        = $Days
    elevated    = $elevated
    os          = Get-Section {
        $os = Get-CimInstance Win32_OperatingSystem
        [ordered]@{ caption = $os.Caption; version = $os.Version; build = $os.BuildNumber; lastBoot = $os.LastBootUpTime.ToString('o') }
    }
    systemEvents      = Get-Section { Get-CrashEvent -LogName 'System' -Wanted $systemWanted -Since $since }
    applicationEvents = Get-Section { Get-CrashEvent -LogName 'Application' -Wanted $applicationWanted -Since $since }
    reliability       = Get-Section {
        Get-CimInstance Win32_ReliabilityRecords |
            Where-Object { $_.TimeGenerated -ge $since } |
            Sort-Object TimeGenerated -Descending |
            Select-Object -First $MAX_RELIABILITY_RECORDS |
            ForEach-Object {
                $message = [string] $_.Message
                if ($message.Length -gt $MAX_MESSAGE_LENGTH) { $message = $message.Substring(0, $MAX_MESSAGE_LENGTH) }
                [ordered]@{ time = $_.TimeGenerated.ToString('o'); source = $_.SourceName; eventId = $_.EventIdentifier; product = $_.ProductName; message = $message }
            }
    }
    startupCommands = Get-Section {
        Get-CimInstance Win32_StartupCommand | ForEach-Object {
            [ordered]@{ name = $_.Name; command = $_.Command; location = $_.Location }
        }
    }
    runKeys = Get-Section { Get-RunKeyItem }
    disks   = Get-Section {
        Get-PhysicalDisk | ForEach-Object {
            [ordered]@{ name = $_.FriendlyName; mediaType = [string] $_.MediaType; health = [string] $_.HealthStatus; operational = [string] $_.OperationalStatus; sizeGB = [math]::Round($_.Size / 1GB, 1) }
        }
    }
}

$reportPath = Join-Path $OutDir ('report-{0}.json' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$report | ConvertTo-Json -Compress -Depth $JSON_DEPTH | Set-Content -LiteralPath $reportPath -Encoding utf8

$summary = foreach ($name in 'os', 'systemEvents', 'applicationEvents', 'reliability', 'startupCommands', 'runKeys', 'disks') {
    $section = $report[$name]
    if ($section.status -eq 'ok') { '{0}: {1} item(s)' -f $name, @($section.data).Count }
    else { '{0}: skipped ({1})' -f $name, $section.reason }
}
Write-Output ("elevated: $elevated; days: $Days")
Write-Output $summary
Write-Output "report: $reportPath"

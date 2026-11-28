#Requires -Version 7.4
<#
.SYNOPSIS
Copies one client's live native config back into clients/<client>/files/, so git shows what changed.
.DESCRIPTION
Run it on the PC whose config is the source of truth, then review `git status` and commit. Only native config comes
back (Claude Code: settings.json and plugins.json; OpenCode: opencode.json and env.json; Copilot: settings.json and
mcp-config.json; each with its .meta.json; Codex: the managed block of config.toml, with codex.meta.json):
skills, hooks, scripts and rules are edited in the repo and installed with install.ps1 (`install.ps1 -DryRun` lists
live files that differ).
No secret reaches the repo: values whose name or value looks secret are left out (their names go to the client's
.meta.json file), per-PC keys are left out, and this PC's config-dir path is replaced by the tokens <CFG> and <CFGW>,
and its home dir by <HOME> and <HOMEW> (Codex: <CFG>, <TEMP> and <HOME>).
A repo file that changed since this PC last installed or synced it (a pull install.ps1 has not applied yet) stops the
sync unless -Force; what this PC last installed or synced is recorded in %LOCALAPPDATA%\OptimizeAgentsForPc\sync-state.json.
.EXAMPLE
pwsh -NoProfile -NonInteractive -File .\sync.ps1 -Client claude -DryRun
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('claude', 'opencode', 'copilot', 'codex')]
    [string]$Client,
    # The live config dir; default: the client's own (from its manifest and environment).
    [string]$ConfigDir,
    # The repo the config is written into; default: this script's repo.
    [string]$RepoDir = $PSScriptRoot,
    [switch]$DryRun,
    # Overwrite repo files that changed in the repo since this PC last installed or synced them (changes install.ps1 has not applied yet).
    [switch]$Force
)
# 3.0, not Latest: Latest can add checks in a newer PowerShell and break a working script; on 7.x both mean 3.0.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

# -RepoDir is only where the export goes; manifests, phrases and the client scripts come from this script's own repo
# ($RepoDir from here on, as installer/common.ps1 expects).
$ExportRepoDir = [IO.Path]::GetFullPath($RepoDir).TrimEnd('\', '/')
$RepoDir = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
. (Join-Path $RepoDir 'installer\common.ps1')

# A value stays on this PC (only its name goes to the .meta.json file) when its name or its value looks secret.
# Short words count only as a whole _-separated part of the name (NODE_PATH, PYTHONPATH and AUTO_CONNECT are not secrets).
# Counts and people are no secrets: TOKENS and TOKEN_LIMIT (MAX_THINKING_TOKENS, model_auto_compact_token_limit),
# AUTHOR (GIT_AUTHOR_NAME; AUTHORIZATION still counts) and KEYBOARD.
$SecretNamePattern = '(?i)(KEY(?!BOARD|WORDS?)|TOKEN(?!S|_LIMIT|I[SZ])|SECRET|PASSWORD|PASSWD|CRED|AUTH(?!OR(?!I[SZ]))|HEADER|COOKIE|SESSION)|(^|_)(PAT|PWD|DSN|CONN|CONNSTR|CONNECTION)(_|$)'
# In a list (command arguments): a flag (--api-key, -token) whose next item is its value, and a name=value item
# (--token=..., API_KEY=...); with a secret name the value is a secret whatever it looks like.
$FlagItemPattern = '^-{1,2}([A-Za-z0-9_.-]+)$'
$NameValueItemPattern = '^-*([A-Za-z0-9_.-]+)='
# A name=value pair inside a longer text: after ? & ; # , or a space (https://x/mcp?token=..., "--api-key=... --other");
# the value stops at & ? # , a space or a quote.
$EmbeddedAssignmentPattern = '(?:^|[?&;#,\s])-*([A-Za-z0-9_.-]+)=([^&?#,\s"'']+)'
# Matched case-sensitively; (?i) marks the patterns that ignore case.
$SecretValuePatterns = @(
    # an Authorization value, alone or inside a header list
    '(?i)\b(Bearer|Basic)\s+\S'
    # a URL with user:password@
    '(?i)[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@'
    # a known token prefix (sk- also covers sk-ant-)
    '(?<![A-Za-z0-9])(ghp_|gho_|ghs_|github_pat_|sk-|xox[abpsr]-|AKIA|AIza|glpat-|npm_)[A-Za-z0-9_-]{8,}'
    # a JWT
    'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.'
)
# One long random-looking word: letters and digits mixed, no dot (dotted model or host ids are not secrets). Used for
# values of a name -> value map (env values, mcp headers and environment), where such a word is a token.
$LongWordPattern = '^(?=[^0-9]*[0-9])(?=[^A-Za-z]*[A-Za-z])[A-Za-z0-9+/=_-]{32,}$'
# {env:NAME} and {file:path} only name where a value comes from; they hold no secret themselves.
$ReferencePattern = '\{(env|file):[^}]*\}'

$ClientManifest = Read-ClientManifest $Client
if (-not $ConfigDir) { $ConfigDir = Get-ClientConfigDir $ClientManifest }
$ConfigDirAsGiven = $ConfigDir.TrimEnd('\', '/')
$ConfigDir = [IO.Path]::GetFullPath($ConfigDir).TrimEnd('\', '/')
$Target = Join-Path $ExportRepoDir "clients\$Client\files"
# The config dir only as a whole path: followed by a separator, the end, or a character that does not continue a
# folder name (space, quote, bracket, wildcard), so a sibling such as .claude-other or .claude.json keeps its path.
$WholePathEnd = '(?=$|[\\/\s"''`;,|()<>\[\]{}*?:])'
# GetFullPath expands an 8.3 short name (C:\Users\RUNNER~1), while the config may hold the form the caller gave: both count.
$ConfigDirForms = @(@($ConfigDir, $ConfigDirAsGiven) | Where-Object { [IO.Path]::IsPathRooted($_) } | Select-Object -Unique)

function Get-PathPattern([string[]]$Forms, [string]$Separator) {
    $alternatives = @($Forms | ForEach-Object { [regex]::Escape($_.Replace('\', '/').Replace('/', $Separator)) })
    return '(?i)(?:' + ($alternatives -join '|') + ')' + $WholePathEnd
}
$ForwardConfigDirPattern = Get-PathPattern $ConfigDirForms '/'
$BackslashConfigDirPattern = Get-PathPattern $ConfigDirForms '\'
# The home dir is tokenized here for the JSON clients (Codex passes $HomeForms to tools/toml-merge.mjs), after
# the config dir (which usually lies inside it). A drive root as home is never replaced.
$TokenizeHome = $Client -in @('claude', 'copilot', 'opencode')
$HomeForms = @(@($HOME, [IO.Path]::GetFullPath($HOME)) | ForEach-Object { $_.TrimEnd('\', '/') } | Where-Object { $_.Length -gt 3 } | Select-Object -Unique)
$ForwardHomePattern = if ($HomeForms) { Get-PathPattern $HomeForms '/' }
$BackslashHomePattern = if ($HomeForms) { Get-PathPattern $HomeForms '\' }

function Write-ExportFile([string]$Path, [string]$Text) {
    if ($DryRun) { Write-Output "dry-run: write $Path"; return }
    Write-Utf8LfFile $Path $Text
}

# Replaces this PC's config-dir path (and, for the clients in $TokenizeHome, its home dir) by tokens in every string of a parsed JSON tree, object keys included.
function ConvertTo-PortableNode($Node) {
    if ($Node -is [string]) {
        $text = [regex]::Replace([regex]::Replace($Node, $ForwardConfigDirPattern, $ForwardToken), $BackslashConfigDirPattern, $BackslashToken)
        if (-not $TokenizeHome -or -not $HomeForms) { return $text }
        return [regex]::Replace([regex]::Replace($text, $ForwardHomePattern, $HomeForwardToken), $BackslashHomePattern, $HomeBackslashToken)
    }
    if ($Node -is [System.Collections.IDictionary]) {
        $copy = [ordered]@{}
        foreach ($key in @($Node.Keys)) { $copy[(ConvertTo-PortableNode $key)] = ConvertTo-PortableNode $Node[$key] }
        return $copy
    }
    if ($Node -is [System.Collections.IList]) {
        $list = [System.Collections.Generic.List[object]]::new()
        foreach ($item in $Node) { $list.Add((ConvertTo-PortableNode $item)) }
        return , $list
    }
    return $Node
}

# True when a text holds a name=value pair with a secret name inside it (a URL's ?api_key=..., a header or argument
# string "--token=...") and a value that is no reference.
function Test-EmbeddedSecret([string]$Text) {
    foreach ($pair in [regex]::Matches($Text, $EmbeddedAssignmentPattern)) {
        $name = $pair.Groups[1].Value
        if ($name -match $SecretNamePattern -and $name -notmatch $SwitchFlagPattern -and (Test-SecretArgumentValue $pair.Groups[2].Value)) { return $true }
    }
    return $false
}

function Test-SecretValue([string]$Value, [bool]$IncludeLongWord) {
    $trimmed = ([regex]::Replace($Value, $ReferencePattern, '')).Trim()
    if (@($SecretValuePatterns | Where-Object { $trimmed -cmatch $_ }).Count -gt 0) { return $true }
    if (Test-EmbeddedSecret $trimmed) { return $true }
    return $IncludeLongWord -and $trimmed -cmatch $LongWordPattern
}

# Names of the entries of a name -> string map that the repo copy leaves out, sorted. A value that is only a
# {env:}/{file:} reference (optionally after Bearer or Basic) stays.
function Get-SecretName([System.Collections.IDictionary]$Map) {
    $names = foreach ($name in @($Map.Keys)) {
        $value = "$($Map[$name])"
        $isReference = $value -match $ReferencePattern -and ([regex]::Replace($value, $ReferencePattern, '')).Trim() -in @('', 'Bearer', 'Basic')
        if ($isReference) { continue }
        if ($name -match $SecretNamePattern -or (Test-SecretValue $value $true)) { $name }
    }
    return @($names | Sort-Object)
}

# Walks a parsed config and removes string values that carry a token, whatever their key; returns the dotted paths.
function Clear-TokenValue($Node, [string]$Path, [System.Collections.Generic.List[string]]$Removed) {
    if ($Node -is [System.Collections.IDictionary]) {
        foreach ($key in @($Node.Keys)) {
            if ($Node[$key] -is [string]) {
                if (Test-SecretValue $Node[$key] $false) { $Node.Remove($key); $Removed.Add("$Path.$key".TrimStart('.')) }
            }
            elseif ($Node[$key] -is [System.Collections.IList]) { $Node[$key] = Get-TokenFreeList -List $Node[$key] -Path "$Path.$key" -Removed $Removed }
            else { Clear-TokenValue -Node $Node[$key] -Path "$Path.$key" -Removed $Removed }
        }
    }
    elseif ($Node -is [System.Collections.IList]) {
        for ($index = 0; $index -lt $Node.Count; $index++) { Clear-TokenValue -Node $Node[$index] -Path "$Path.$index" -Removed $Removed }
    }
}

# On/off flags (--no-auth, --use-keyring): the item after one is an ordinary argument, not its value.
$SwitchFlagPattern = '(?i)^(no|use|enable|disable|with|without|skip)-'

# True when the value of a secret-named flag or name=value item is more than a reference: {env:NAME}/{file:path}
# hold no secret, nor do a header name before them (Authorization:) or a Bearer/Basic word.
function Test-SecretArgumentValue([string]$Value) {
    $rest = ([regex]::Replace($Value, $ReferencePattern, '')).Trim()
    $rest = ($rest -replace '^[A-Za-z0-9-]+:\s*', '').Trim()
    $rest = ($rest -replace '(?i)^(Bearer|Basic)\b', '').Trim()
    return $rest.Length -gt 0
}

# True when the list item at $Index is a flag with a secret name (--api-key) followed by its value (a string that is no
# flag itself and holds more than a reference).
function Test-SecretFlag($List, [int]$Index) {
    $flag = [regex]::Match($List[$Index], $FlagItemPattern)
    if (-not $flag.Success -or $flag.Groups[1].Value -notmatch $SecretNamePattern -or $flag.Groups[1].Value -match $SwitchFlagPattern) { return $false }
    $next = if ($Index + 1 -lt $List.Count) { $List[$Index + 1] } else { $null }
    return $next -is [string] -and -not $next.StartsWith('-') -and (Test-SecretArgumentValue $next)
}

# True when a list item is name=value with a secret name (--token=..., API_KEY=...) and a value that is no reference.
function Test-SecretNameValue([string]$Item) {
    $nameValue = [regex]::Match($Item, $NameValueItemPattern)
    if (-not $nameValue.Success -or $nameValue.Groups[1].Value -notmatch $SecretNamePattern -or $nameValue.Groups[1].Value -match $SwitchFlagPattern) { return $false }
    return Test-SecretArgumentValue $Item.Substring($nameValue.Length)
}

# Stands in a list for an item that carried a token, so every later item keeps its index (the paths in $Removed and in
# the meta files name the live positions); Clear-IncompleteListItem takes it out.
$RemovedListItem = [object]::new()

# The flag name (--api-key, API_KEY) of each list item path Get-TokenFreeList took a secret out of, for the meta files:
# install finds the PC's own key by it when the repo list's order changed since (the index alone would point elsewhere).
# A bare token item has no flag and no entry.
$SecretListFlagByPath = @{}

# The flag-name map (path -> flag, sorted by path) of the given secret paths; the entries of other paths are not kept.
function Get-SecretListFlagMap([string[]]$SecretPaths) {
    $map = [ordered]@{}
    foreach ($path in @($SecretPaths | Sort-Object -Unique)) {
        if ($SecretListFlagByPath.ContainsKey($path)) { $map[$path] = $SecretListFlagByPath[$path] }
    }
    return $map
}

# A meta file's flag map as the repo copy has it (kept when a client's config was not exported this time).
function Get-PreviousMetaMap($Previous, [string]$Key) {
    $map = [ordered]@{}
    if ($Previous -isnot [System.Collections.IDictionary] -or $Previous[$Key] -isnot [System.Collections.IDictionary]) { return $map }
    foreach ($path in @($Previous[$Key].Keys)) { $map[$path] = $Previous[$Key][$path] }
    return $map
}

# A list with a placeholder ($RemovedListItem) for each string item that carries a token (a permissions.allow rule with
# a Bearer token, a --token=... argument, or a secret flag and the value after it); their dotted paths go to $Removed,
# and the other items are walked as Clear-TokenValue does. Clear-IncompleteListItem takes the placeholders out.
function Get-TokenFreeList($List, [string]$Path, [System.Collections.Generic.List[string]]$Removed) {
    $kept = [System.Collections.Generic.List[object]]::new()
    for ($index = 0; $index -lt $List.Count; $index++) {
        $item = $List[$index]
        $itemPath = "$Path.$index"
        if ($item -is [string]) {
            if ((Test-SecretValue $item $false) -or (Test-SecretNameValue $item)) {
                $Removed.Add($itemPath.TrimStart('.'))
                $nameValue = [regex]::Match($item, $NameValueItemPattern)
                if ($nameValue.Success -and $nameValue.Groups[1].Value -match $SecretNamePattern) { $SecretListFlagByPath[$itemPath.TrimStart('.')] = $item.Substring(0, $nameValue.Length - 1) }
                $kept.Add($RemovedListItem)
                continue
            }
            if (Test-SecretFlag $List $index) {
                # the flag goes with its value: alone it would take the next argument as its value on other PCs
                $Removed.Add($itemPath.TrimStart('.'))
                $Removed.Add("$Path.$($index + 1)".TrimStart('.'))
                $SecretListFlagByPath[$itemPath.TrimStart('.')] = $item
                $SecretListFlagByPath["$Path.$($index + 1)".TrimStart('.')] = $item
                $kept.Add($RemovedListItem)
                $kept.Add($RemovedListItem)
                $index++
                continue
            }
        }
        elseif ($item -is [System.Collections.IList]) { $item = Get-TokenFreeList -List $item -Path $itemPath -Removed $Removed }
        else { Clear-TokenValue -Node $item -Path $itemPath -Removed $Removed }
        $kept.Add($item)
    }
    return , $kept
}

# The list items on a dotted path (hooks.Stop.0.hooks.1.command: the hook entry, then its handler), outermost first,
# each with the list that holds it.
function Get-PathListItem($Document, [string]$DottedPath) {
    $found = [System.Collections.Generic.List[object]]::new()
    $node = $Document
    foreach ($part in @($DottedPath -split '\.' | Select-Object -SkipLast 1)) {
        if ($node -is [System.Collections.IList]) {
            $list = $node
            $node = $list[[int]$part]
            $found.Add([ordered]@{ list = $list; item = $node })
        }
        elseif ($node -is [System.Collections.IDictionary]) { $node = $node[$part] }
        else { break }
    }
    return , $found
}

# A list without the given items, at every depth (reference equality: two equal hook entries are not one).
function Get-ListWithout($List, [System.Collections.Generic.HashSet[object]]$Items) {
    $kept = [System.Collections.Generic.List[object]]::new()
    foreach ($item in $List) {
        if ($Items.Contains($item)) { continue }
        if ($item -is [System.Collections.IList]) { $item = Get-ListWithout $item $Items }
        else { Clear-ListItem $item $Items }
        $kept.Add($item)
    }
    return , [object[]]$kept.ToArray()
}

# Every list under a document without the given items.
function Clear-ListItem($Node, [System.Collections.Generic.HashSet[object]]$Items) {
    if ($Node -isnot [System.Collections.IDictionary]) { return }
    foreach ($key in @($Node.Keys)) {
        $value = $Node[$key]
        if ($value -is [System.Collections.IList]) { $Node[$key] = Get-ListWithout $value $Items }
        else { Clear-ListItem $value $Items }
    }
}

# A token removed inside a list item leaves that item incomplete (a hook handler without its command, an OpenCode
# permission rule without its resource), so the item goes too, and so does an item whose list that empties (a hook
# entry without handlers). The PC keeps its own copy: install.ps1 keeps the PC's own values. Also takes out the
# placeholders Get-TokenFreeList left, so it runs after every Clear-TokenValue.
function Clear-IncompleteListItem($Document, [string[]]$SecretPaths) {
    $incomplete = [System.Collections.Generic.HashSet[object]]::new()
    [void]$incomplete.Add($RemovedListItem)
    foreach ($dottedPath in $SecretPaths) {
        $listItems = Get-PathListItem $Document $dottedPath
        for ($index = $listItems.Count - 1; $index -ge 0; $index--) {
            [void]$incomplete.Add($listItems[$index].item)
            if (@($listItems[$index].list | Where-Object { -not $incomplete.Contains($_) }).Count -gt 0) { break }
        }
    }
    if ($SecretPaths.Count -gt 0) { Clear-ListItem $Document $incomplete }
}

# The repo copy of a file sync rebuilds (what the last sync wrote, or a pull); $null when there is none.
function Read-RepoJson([string]$Name) {
    return Read-JsonFile (Join-Path $Target $Name)
}

# --- layout-keeping JSON: a repo copy that is a template keeps its line breaks and its {{agents:<slot>}} lines

# A marker line standing as an array item ({{agents:<slot>}}, render.mjs fills it with rules) reads as this string.
$SlotSentinelPrefix = "`0slot:"
$JsonIndent = '  '
# A new object or array of plain values goes on one line when that line stays this short.
$InlineLineLimit = 120
# One token of a JSON text with marker lines: a marker, a punctuation mark, a string, or a bare value.
$LayoutTokenPattern = [regex]('\G\s*(?:(?<marker>' + $PhraseMarkerPattern + ')|(?<punct>[{}\[\]:,])|(?<string>"(?:[^"\\]|\\.)*")|(?<scalar>[^\s{}\[\]:,"]+))')

function Read-LayoutToken($Scan) {
    $match = $LayoutTokenPattern.Match($Scan.text, $Scan.at)
    if (-not $match.Success) { throw "$($Scan.label): not JSON at offset $($Scan.at)" }
    $Scan.at = $match.Index + $match.Length
    $kind = @('marker', 'punct', 'string', 'scalar') | Where-Object { $match.Groups[$_].Success } | Select-Object -First 1
    return [ordered]@{ kind = $kind; text = $match.Groups[$kind].Value; start = $match.Groups[$kind].Index }
}

function Join-LayoutPath([string]$Path, [string]$Segment) {
    return "$Path/$($Segment.Replace('~', '~0').Replace('/', '~1'))"
}

function Assert-LayoutToken($Scan, $Token, [string]$Expected) {
    if ($Token.text -ne $Expected) { throw "$($Scan.label): expected $Expected at offset $($Token.start)" }
}

# Records the text span (start, end) of the value starting with $First and of every value inside it, by path.
function Read-LayoutSpan($Scan, [string]$Path, $First) {
    $isContainer = $First.kind -eq 'punct' -and $First.text -in @('{', '[')
    if ($isContainer) {
        $closing = if ($First.text -eq '{') { '}' } else { ']' }
        $token = Read-LayoutToken $Scan
        $index = 0
        while ($token.text -ne $closing) {
            if ($First.text -eq '{') {
                if ($token.kind -ne 'string') { throw "$($Scan.label): expected a key at offset $($token.start)" }
                $key = [System.Text.Json.JsonDocument]::Parse($token.text).RootElement.GetString()
                Assert-LayoutToken -Scan $Scan -Token (Read-LayoutToken $Scan) -Expected ':'
                Read-LayoutSpan -Scan $Scan -Path (Join-LayoutPath $Path $key) -First (Read-LayoutToken $Scan)
            }
            else { Read-LayoutSpan -Scan $Scan -Path (Join-LayoutPath $Path "$index") -First $token }
            $index++
            $token = Read-LayoutToken $Scan
            if ($token.text -eq ',') { $token = Read-LayoutToken $Scan }
            elseif ($token.text -ne $closing) { throw "$($Scan.label): expected , or $closing at offset $($token.start)" }
        }
    }
    $Scan.spans[$Path] = @($First.start, $Scan.at)
}

# A JSON text whose arrays may hold marker lines: the parsed document (a marker as a sentinel string), the text and
# the span of every value, so Format-LayoutJson can write unchanged parts back as they were.
function Read-LayoutJson([string]$Text, [string]$Label) {
    $Text = $Text -replace "`r`n", "`n"
    $markerLine = "(?m)^[ \t]*$PhraseMarkerPattern(?=[ \t]*,?[ \t]*$)"
    $plainJson = $Text -replace $markerLine, { ConvertTo-Json -InputObject "$SlotSentinelPrefix$($_.Groups[1].Value)" -Compress }
    $document = $plainJson | ConvertFrom-Json -AsHashtable -Depth 50
    # Paths are compared case-sensitively, like JSON keys.
    $scan = [ordered]@{ text = $Text; at = 0; spans = [System.Collections.Generic.Dictionary[string, object]]::new(); label = $Label }
    Read-LayoutSpan -Scan $scan -Path '' -First (Read-LayoutToken $scan)
    return [ordered]@{ document = $document; text = $Text; spans = $scan.spans }
}

# The layout of a repo copy sync rebuilds; $null when there is none.
function Read-RepoLayout([string]$Name) {
    $repoPath = Join-Path $Target $Name
    if (-not (Test-Path -LiteralPath $repoPath)) { return $null }
    return Read-LayoutJson -Text ([IO.File]::ReadAllText($repoPath)) -Label "clients\$Client\files\$Name"
}

function Test-SameJson($First, $Second) {
    return (ConvertTo-Json -InputObject $First -Depth 50 -Compress) -ceq (ConvertTo-Json -InputObject $Second -Depth 50 -Compress)
}

function Test-ContainerNode($Node) {
    return $Node -is [System.Collections.IDictionary] -or $Node -is [System.Collections.IList]
}

function Test-SlotSentinel($Node) {
    return $Node -is [string] -and $Node.StartsWith($SlotSentinelPrefix)
}

# A child of a template node: its key in an object, its position in a list; found = $false when the template lacks it.
function Get-LayoutChild($TemplateNode, $Key) {
    if ($TemplateNode -is [System.Collections.IDictionary] -and $Key -is [string] -and $TemplateNode.Contains($Key)) { return @{ found = $true; node = $TemplateNode[$Key] } }
    if ($TemplateNode -is [System.Collections.IList] -and $Key -is [int] -and $Key -lt $TemplateNode.Count) { return @{ found = $true; node = $TemplateNode[$Key] } }
    return @{ found = $false; node = $null }
}

# A value as JSON text: a value equal to the template's at the same path is the template's own text; a changed object
# or list keeps the template's choice of one line or one item per line; a new one goes on one line when it holds only
# plain values and fits $InlineLineLimit. A marker sentinel in a list is written as its marker line, at column 0.
function Format-LayoutNode($Node, $Template, [string]$Path, [bool]$HasTemplate, $TemplateNode, [int]$Depth) {
    if ($HasTemplate -and $Template.spans.ContainsKey($Path) -and (Test-SameJson $TemplateNode $Node)) {
        $span = $Template.spans[$Path]
        return $Template.text.Substring($span[0], $span[1] - $span[0])
    }
    if (-not (Test-ContainerNode $Node)) { return ConvertTo-Json -InputObject $Node -Compress -Depth 50 }
    $isObject = $Node -is [System.Collections.IDictionary]
    $keys = if ($isObject) { @($Node.Keys) } elseif ($Node.Count -gt 0) { @(0..($Node.Count - 1)) } else { @() }
    $children = [System.Collections.Generic.List[string]]::new()
    $plainOnly = $true
    foreach ($key in $keys) {
        $child = $Node[$key]
        if ((Test-ContainerNode $child) -or (Test-SlotSentinel $child)) { $plainOnly = $false }
        if (Test-SlotSentinel $child) { $children.Add("{{agents:$($child.Substring($SlotSentinelPrefix.Length))}}"); continue }
        $templateChild = Get-LayoutChild $TemplateNode $key
        $childPath = Join-LayoutPath $Path "$key"
        $text = Format-LayoutNode -Node $child -Template $Template -Path $childPath -HasTemplate ($HasTemplate -and $templateChild.found) -TemplateNode $templateChild.node -Depth ($Depth + 1)
        $children.Add($(if ($isObject) { "$(ConvertTo-Json -InputObject $key -Compress): $text" } else { $text }))
    }
    $open, $close = if ($isObject) { '{', '}' } else { '[', ']' }
    if ($children.Count -eq 0) { return "$open$close" }
    $oneLine = if ($isObject) { "{ $($children -join ', ') }" } else { "[$($children -join ', ')]" }
    $sameKindInTemplate = $HasTemplate -and $Template.spans.ContainsKey($Path) -and ($TemplateNode -is [System.Collections.IDictionary]) -eq $isObject -and (Test-ContainerNode $TemplateNode)
    $inline = if ($sameKindInTemplate) {
        $span = $Template.spans[$Path]
        -not $Template.text.Substring($span[0], $span[1] - $span[0]).Contains("`n")
    }
    else { ($JsonIndent * $Depth).Length + $oneLine.Length -le $InlineLineLimit }
    if ($plainOnly -and $inline) { return $oneLine }
    $childIndent = $JsonIndent * ($Depth + 1)
    $lines = foreach ($text in $children) { if ($text.StartsWith($PhraseMarkerStart)) { $text } else { "$childIndent$text" } }
    return "$open`n$($lines -join ",`n")`n$($JsonIndent * $Depth)$close"
}

# The text sync writes for a document, laid out like the repo copy ($Template from Read-RepoLayout, or $null).
function Format-LayoutJson($Document, $Template) {
    $hasTemplate = $null -ne $Template
    $templateDocument = if ($hasTemplate) { $Template.document } else { $null }
    return (Format-LayoutNode -Node $Document -Template $Template -Path '' -HasTemplate $hasTemplate -TemplateNode $templateDocument -Depth 0) + "`n"
}

# The inventory: the live installed copy, else this repo's, rendered for the client.
function Read-SyncInventory {
    $livePath = Join-Path $ConfigDir 'skills\fresh-pc-setup\inventory.json'
    if (Test-Path -LiteralPath $livePath) { return Read-JsonFile $livePath }
    return Read-JsonFile (Join-Path $ToolkitDir 'inventory.json')
}

# The names of this PC's saved install selection (selection.json, which install.ps1 writes); none without one.
function Read-ChosenName {
    $selectionPath = Join-Path $env:LOCALAPPDATA "$SelectionFolderName\selection.json"
    $selection = try { Read-JsonFile $selectionPath } catch { Write-Warning "$selectionPath could not be read: $($_.Exception.Message)"; $null }
    return @(Get-SelectionName $selection)
}

# A list of the repo's copy of a .meta.json file (parsed, or $null); none when it lacks the key.
function Get-PreviousMetaList($Previous, [string]$Key) {
    if ($Previous -isnot [System.Collections.IDictionary] -or -not $Previous.Contains($Key)) { return @() }
    return @($Previous[$Key] | Where-Object { $_ })
}

# An export is ahead in the repo when the repo copy differs from what sync would write and changed since this PC last
# installed or synced it (pulled or edited in the repo, and not installed here yet): its text differs from the one
# sync-state.json records, whatever the live files' times (Claude rewrites its marketplace list on a refresh, Codex its
# config.toml for trust entries). Without a record (a PC that has not installed or synced since records were kept)
# the file times decide: the repo copy is newer than every live file it is rebuilt from.
function Test-RepoAheadExport($Export, $SyncState) {
    if (-not $Export.checkAhead -or $null -eq $Export.text) { return $false }
    $repoPath = Join-Path $Target $Export.name
    if (-not (Test-Path -LiteralPath $repoPath)) { return $false }
    $repoText = [IO.File]::ReadAllText($repoPath) -replace "`r`n", "`n"
    if ($repoText -eq $Export.text) { return $false }
    $stateKey = Get-SyncStateKey $repoPath
    if ($SyncState.Contains($stateKey)) { return (Get-TextHash $repoText) -ne $SyncState[$stateKey] }
    $repoTime = (Get-Item -LiteralPath $repoPath).LastWriteTimeUtc
    $newerLive = @($Export.livePaths | Where-Object { (Test-Path -LiteralPath $_) -and (Get-Item -LiteralPath $_).LastWriteTimeUtc -ge $repoTime })
    return $newerLive.Count -eq 0
}

# One file sync writes: its name under clients/<client>/files, the text ($null = absent on this PC, nothing written),
# the live files it is rebuilt from, whether a newer repo copy stops the sync, and the line printed after writing it.
function ConvertTo-ExportRecord([string]$Name, $Text, [string[]]$LivePaths, [bool]$CheckAhead, [string]$Summary) {
    return [ordered]@{ name = $Name; text = $Text; livePaths = @($LivePaths); checkAhead = $CheckAhead; summary = $Summary }
}

# With AGENTS_INSTALL_TEST=1 (set by every test) the real config dir is never read and this repo is written only in
# a dry run: a test that left out -ConfigDir or -RepoDir stops here.
Assert-ScratchHome -WriteRoots @($ConfigDir, (Get-SyncStatePath)) -TempDirs @()
if ($env:AGENTS_INSTALL_TEST -eq '1' -and -not $DryRun -and (Test-PathInside $ExportRepoDir $RepoDir)) {
    throw "AGENTS_INSTALL_TEST=1 and this run would write into this repo ($RepoDir): give -RepoDir a scratch repo, or use -DryRun"
}
if (-not (Test-Path -LiteralPath $ConfigDir -PathType Container)) { throw "Config dir not found: $ConfigDir" }
Write-Output "sync $ConfigDir -> $Target$(if ($DryRun) { ' (dry run)' })"
$ToolkitStaging = Join-Path $env:TEMP "$SelectionFolderName\sync-$Client-$PID"
try {
    $ToolkitDir = Expand-ToolkitTree $Client $ToolkitStaging
    . (Join-Path $ToolkitDir 'scripts\shared.ps1')
    . (Join-Path $RepoDir "clients\$Client\sync.ps1")
    $exports = @(Get-ClientExport)
}
finally {
    if (Test-Path -LiteralPath $ToolkitStaging) { Remove-Item -LiteralPath $ToolkitStaging -Recurse -Force -ErrorAction SilentlyContinue }
    $stagingParent = Split-Path -Parent $ToolkitStaging
    if ((Test-Path -LiteralPath $stagingParent) -and -not (Get-ChildItem -LiteralPath $stagingParent -Force)) { Remove-Item -LiteralPath $stagingParent -Force -ErrorAction SilentlyContinue }
}
$syncState = Read-SyncState
$repoAhead = @($exports | Where-Object { Test-RepoAheadExport $_ $syncState } | ForEach-Object { $_.name })
if ($repoAhead.Count -gt 0) {
    $message = "$($repoAhead.Count) repo file(s) changed in the repo since this PC last installed or synced them; run install.ps1 -Clients $Client first, or -Force to overwrite: $($repoAhead -join ', ')"
    if (-not $Force -and -not $DryRun) { throw $message }
    Write-Warning $message
}
$writtenTexts = [ordered]@{}
foreach ($export in $exports) {
    if ($null -eq $export.text) { Write-Output $export.summary; continue }
    $exportPath = Join-Path $Target $export.name
    Write-ExportFile $exportPath $export.text
    $writtenTexts[$exportPath] = $export.text
    if ($export.summary) { Write-Output $export.summary }
}
if (-not $DryRun -and $writtenTexts.Count -gt 0) { Save-SyncState $writtenTexts }
if (Get-Command git -ErrorAction SilentlyContinue) {
    Write-Output "--- git status (clients/$Client/files)"
    $PSNativeCommandUseErrorActionPreference = $false
    git -C $ExportRepoDir -c color.ui=never status --short -- "clients/$Client/files"
}

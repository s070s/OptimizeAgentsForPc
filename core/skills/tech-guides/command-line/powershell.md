# PowerShell

Applies to: PowerShell 7.6 (Microsoft Learn `view=powershell-7.6`), with Windows PowerShell 5.1 differences marked. Related: [reliability and observability](../cross-cutting/reliability-observability.md), [security](../cross-cutting/security.md), [testing](../cross-cutting/testing.md), [concurrency](../cross-cutting/concurrency.md), [Bash](bash.md)

## Correctness
- `$ErrorActionPreference` defaults to `Continue`: non-terminating errors print and the script goes on. Set `Stop` (script top) when a failure must end the run. [about_Preference_Variables][about-preference-variables]
- `$ErrorActionPreference` applies to both non-terminating and statement-terminating errors; the `-ErrorAction` parameter only affects non-terminating ones. [about_Preference_Variables][about-preference-variables]
- `try`/`catch`/`finally` catches terminating errors only; a cmdlet's non-terminating error skips `catch` unless made terminating with `-ErrorAction Stop`. [about_Try_Catch_Finally][about-try-catch-finally]
- `$ErrorActionPreference = 'SilentlyContinue'` or `'Ignore'` can suppress even `throw`, so execution continues at the next statement. [about_Try_Catch_Finally][about-try-catch-finally]
- Inside `catch`, the error is `$_` (`$PSItem`), an `ErrorRecord`; `$_.ScriptStackTrace` and `$_.Exception` carry the details. [about_Try_Catch_Finally][about-try-catch-finally]
- Put release of resources in `finally`; it runs after an error, after `exit` in `catch`, and on Ctrl+C. [about_Try_Catch_Finally][about-try-catch-finally]
- Order `catch` blocks from derived to general exception types; a type matches by inheritance. [about_Try_Catch_Finally][about-try-catch-finally]
- A native program's failure is not an error by default: check `$LASTEXITCODE` (exit code of the last native program or script) after the call. [about_Automatic_Variables][about-automatic-variables]
- `$?` is `$true` for a native command when `$LASTEXITCODE` is 0, otherwise `$false`; it reflects only the last command. [about_Automatic_Variables][about-automatic-variables]
- (7.4+) With `$PSNativeCommandUseErrorActionPreference = $true`, a non-zero native exit code raises an error according to `$ErrorActionPreference`. [about_Preference_Variables][about-preference-variables]
- Disable that setting around programs whose non-zero codes are informational (for example `robocopy`) and test `$LASTEXITCODE` against the documented success range. [about_Preference_Variables][about-preference-variables]
- PowerShell 7.3 changed native argument passing: embedded quotes and empty-string arguments are now preserved. Scripts that worked around the old behavior can break. [about_Parsing][about-parsing]
- `$PSNativeCommandArgumentPassing` is `Windows` on Windows (legacy style for `cmd.exe`, `cscript.exe`, `find.exe`, `sqlcmd.exe`, `wscript.exe`, `.bat`, `.cmd`, `.js`, `.vbs`, `.wsf`) and `Standard` elsewhere. [about_Parsing][about-parsing]
- `--%` (stop-parsing) passes the rest of the line literally to a native command, expands only `%VAR%`, ends at the newline or pipe, and allows no redirection. [about_Parsing][about-parsing]
- `--` (end of parameters) is for PowerShell commands only; for a native command it is passed on as an argument. [about_Parsing][about-parsing]
- String comparison operators are case-insensitive; use `-ceq`, `-clike`, `-cmatch` for case-sensitive, and comparisons use the invariant culture. [about_Comparison_Operators][about-comparison-operators]
- With a collection on the left, `-eq`, `-ne`, `-gt`, `-match`, `-like` filter and return elements instead of a Boolean. [about_Comparison_Operators][about-comparison-operators]
- Put `$null` on the left (`$null -eq $x`); on the right, an array `$x` is filtered and the result is not a Boolean. [about_Comparison_Operators][about-comparison-operators]
- The right operand of `-eq` is converted to the left operand's type: `1 -eq '1.0'` is `True`, `'1.0' -eq 1` is `False`. [about_Comparison_Operators][about-comparison-operators]
- `-match`/`-notmatch` fill `$Matches` only on a scalar match; a failed match or collection input leaves the previous `$Matches` in place. Check the result before reading it. [about_Comparison_Operators][about-comparison-operators]
- `-like` takes wildcards, `-match` a regex; in `-replace`, put the pattern and substitution in single quotes so `$1` is not expanded as a PowerShell variable. [about_Comparison_Operators][about-comparison-operators]
- A command that returns zero or one object does not return an array. Wrap in `@( )` before indexing or counting; a single string indexes characters. [about_Arrays][about-arrays]
- A one-item array literal needs the comma (`,7`) or `@(7)`. [about_Arrays][about-arrays]
- On a single string result `.Length` is the string length and `.Count` is 1; declare `[string[]]` to get array semantics. [about_Arrays][about-arrays]
- `$a[0..-2]` is not "all but the last"; it selects the first, last and second-to-last elements. [about_Arrays][about-arrays]
- `Set-StrictMode -Version Latest` errors on uninitialized variables, non-existent properties, method-style function calls and out-of-bounds indexes; without it, missing variables, properties and indexes yield `$null` and `f(1,2)` passes one array. [Set-StrictMode][set-strictmode]
- `Latest` is not deterministic across releases (newer PowerShell can add rules); pin a number such as `3.0` in shared scripts. [Set-StrictMode][set-strictmode]
- `Set-StrictMode` affects the current scope and its child scopes only. [Set-StrictMode][set-strictmode]
- `ForEach-Object -Parallel` runs each scriptblock in a separate runspace; reach caller variables with `$Using:name`, not by name. [ForEach-Object][foreach-object]
- Objects passed by `$Using:` are shared by reference across threads; mutate only thread-safe types (`System.Collections.Concurrent`). [ForEach-Object][foreach-object]
- `-Parallel` does not support `PipelineVariable`; results arrive in non-deterministic order. [ForEach-Object][foreach-object]
- The Boolean returned by `MoveNext()` (and any other unassigned value) goes to the output stream; discard it with `[void]` or `| Out-Null`. [about_Automatic_Variables][about-automatic-variables]

## Performance
- `+=` on an array creates a new array each time, which hurts when repeated or when the array is large; collect results by assigning the output of the loop instead. [about_Arrays][about-arrays]
- `ForEach-Object -Parallel` starts runspaces and costs far more than sequential processing; use it only when each item does substantial work or waits. [ForEach-Object][foreach-object]
- `-ThrottleLimit` defaults to 5; since 7.1 runspaces are reused from a pool, `-UseNewRunspace` forces one per iteration. [ForEach-Object][foreach-object]
- Set `-TimeoutSeconds` for parallel loops that can hang; the default 0 is no timeout. [ForEach-Object][foreach-object]
- Command-name resolution that falls back to `Get-` prefix is slow and ambiguous; write the full command name. [about_Parsing][about-parsing]
- Measurement method: see [performance](../cross-cutting/performance.md).

## Security
- The execution policy is defense in depth, not a security boundary; it is easily bypassed by typing the script text, and it only stops accidental runs. [about_Execution_Policies][about-execution-policies]
- Default: `Restricted` on Windows clients, `RemoteSigned` on Windows Server (a GPO or `powershell.config.json` value overrides it; check `Get-ExecutionPolicy -List`); `RemoteSigned` requires a signature on downloaded scripts unless they are unblocked with `Unblock-File`; `Bypass` blocks nothing and prompts for nothing. [about_Execution_Policies][about-execution-policies]
- Scope precedence: GPO policies, then `Process`, `CurrentUser`, `LocalMachine`; a `Process`-scoped change (`pwsh -ExecutionPolicy`) is not saved. [about_Execution_Policies][about-execution-policies]
- Files downloaded with `curl.exe`, `Invoke-RestMethod` or `Invoke-WebRequest` may carry no internet-zone mark, so `RemoteSigned` may not check them. [about_Execution_Policies][about-execution-policies]
- Batch files receive raw command-line strings through `cmd.exe`; do not pass untrusted input to `.bat`/`.cmd`. [about_Parsing][about-parsing]
- Untrusted input in a regex needs a timeout: create `[regex]::new($pattern, 'None', [timespan]::FromSeconds(2))` to bound ReDoS. [Regex best practices](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-regex)
- Never use `$PSSenderInfo` data for trust decisions; the client supplies it. [about_Automatic_Variables][about-automatic-variables]
- PSScriptAnalyzer flags `Invoke-Expression`, plain-text passwords and non-`PSCredential` credential parameters, and assigned-but-unused variables. [PSScriptAnalyzer rules](https://learn.microsoft.com/en-us/powershell/utility-modules/psscriptanalyzer/rules-recommendations)
- Secrets, input handling and dependencies: see [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Script continues after a failed cmdlet | High | Non-terminating error with default `Continue` | `$ErrorActionPreference = 'Stop'` or `-ErrorAction Stop` ([Preference variables][about-preference-variables]) |
| `catch` never runs | High | Error was non-terminating | `-ErrorAction Stop` on the call ([Try/Catch][about-try-catch-finally]) |
| Native tool failed but script reports success | High | Exit code not checked | Test `$LASTEXITCODE`, or `$PSNativeCommandUseErrorActionPreference = $true` ([Automatic variables][about-automatic-variables]) |
| Quotes or empty arguments reach a native program differently after upgrading to 7.3+ | Medium | Native argument passing changed | Re-test; use `--%` or `Start-Process` where needed ([about_Parsing][about-parsing]) |
| `if ($x -eq $null)` filters instead of tests | Medium | Array on the left of `-eq` | `$null -eq $x` ([Comparison operators][about-comparison-operators]) |
| `$r[0]` is a character or `.Count` is unexpected on a single result | Medium | One string/object is not an array | `@(...)` ([about_Arrays][about-arrays]) |
| `The variable '$a' cannot be retrieved because it has not been set.` | Medium | Strict mode caught a typo or missing init | Initialize or fix the name ([Set-StrictMode][set-strictmode]) |
| `The function or command was called as if it were a method. Parameters should be separated by spaces.` | Medium | `f(1,2)` method-style call | `f 1 2` (note `f 1, 2` passes one array) ([Set-StrictMode][set-strictmode]) |
| `AuthorizationManager check failed` / script will not run | Medium | Execution policy or no Windows shell for zone check | Sign, unblock, or set a suitable policy; see the doc for Server Core ([Execution policies][about-execution-policies]) |
| Non-ASCII text garbled in a file | High | Windows PowerShell 5.1 read a BOM-less UTF-8 script or wrote ANSI/UTF-16 | Save UTF-8 with BOM for 5.1; set `-Encoding` explicitly ([Character encoding][character-encoding]) |
| Parallel loop cannot see a variable | Medium | Variable not passed into the runspace | `$Using:name` ([ForEach-Object][foreach-object]) |
| `$Matches` shows an old match | Medium | `-match` failed and did not reset it | Use it only inside `if ($s -match ...)` ([Comparison operators][about-comparison-operators]) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `$x -eq $null` | `$null -eq $x` | Array on the left filters ([Comparison operators][about-comparison-operators]) |
| Trusting `$?` after native calls in a pipeline | `$LASTEXITCODE` right after the call | `$?` reflects only the last command ([Automatic variables][about-automatic-variables]) |
| `"$1 Universe"` as a `-replace` substitution | Single quotes `'$1 Universe'` | Double quotes expand `$1` first ([Comparison operators][about-comparison-operators]) |
| Backtick line continuation | Break after `\|`, `,`, an operator or an opening bracket; or splat | A trailing space after the backtick breaks it ([about_Parsing][about-parsing]) |
| `Set-StrictMode -Version Latest` in a shared script | A numbered version | `Latest` changes meaning with releases ([Set-StrictMode][set-strictmode]) |
| `$a += $item` in a long loop | `$a = foreach (...) { ... }` (assign the loop output) | New array each time ([about_Arrays][about-arrays]) |
| Short or verb-less command names | Full `Verb-Noun` names | Slower and may run an external program ([about_Parsing][about-parsing]) |
| Writing `>` redirection and assuming UTF-8 on 5.1 | `Out-File -Encoding utf8` or run on PowerShell 7 | 5.1 redirection writes UTF-16LE ([Character encoding][character-encoding]) |
| Turning off the execution policy permanently as "security" | Sign scripts, or `Process` scope for one run | Not a boundary, and weakens accidental-run protection ([Execution policies][about-execution-policies]) |

## Edge cases
- Functional: `Write-Error` sets `$?` to `$false` right after it runs but not for a calling function (use `$PSCmdlet.WriteError()`). [about_Automatic_Variables][about-automatic-variables]
- Functional: until PowerShell 7, `(...)`, `$(...)` and `@(...)` reset `$?` to `$true`; in 7 it reflects the real status. [about_Automatic_Variables][about-automatic-variables]
- Functional: `$LASTEXITCODE` is unchanged by a script called with `&` unless that script runs a native command or `exit`; with `pwsh -File` it is 1 on an exception. [about_Automatic_Variables][about-automatic-variables]
- Functional: `-in`/`-contains` return a Boolean and stop at the first match; they compare a collection operand as its string form. [about_Comparison_Operators][about-comparison-operators]
- Functional: in `-replace`, a non-string left operand is converted with the invariant culture since 7.2. [about_Comparison_Operators][about-comparison-operators]
- Functional: with `ForEach-Object -Parallel`, a terminating error ends only that iteration; the others continue. [ForEach-Object][foreach-object]
- Functional: in `ForEach-Object -Parallel`, a nested `$Using:` of a variable created in the outer parallel block works only from PowerShell 7.2. [ForEach-Object][foreach-object]
- Encoding (7.x): default output encoding is UTF-8 without BOM for all cmdlets; `utf8BOM` and `ansi` (7.4) are explicit options. [about_Character_Encoding][character-encoding]
- Encoding (5.1): `Out-File`, `>` and `>>` write UTF-16LE; `Set-Content`/`Add-Content` write the ANSI code page; any Unicode encoding except UTF-7 writes a BOM. [about_Character_Encoding][character-encoding]
- Encoding (5.1): without a BOM, scripts and `Get-Content` input are read as the ANSI code page; save scripts with non-ASCII text as UTF-8 with BOM. [about_Character_Encoding][character-encoding]
- Encoding: `Out-File -Append` and `>>` do not match the existing file's encoding; use the file's original encoding. [about_Character_Encoding][character-encoding]
- Encoding: `$OutputEncoding` governs data sent to external programs, not what files get written. [about_Character_Encoding][character-encoding]
- Encoding: UTF-8 files with a BOM can trouble Unix tools; use BOM-less UTF-8 for files shared with them. [about_Character_Encoding][character-encoding]
- Non-functional (portability): on non-Windows platforms the execution policy is `Unrestricted` and cannot be changed. [about_Execution_Policies][about-execution-policies]
- Non-functional (reliability): in PowerShell 7.6 `~` expands to the home directory for native commands too (mainstream feature, `PSNativeWindowsTildeExpansion`); earlier versions pass it literally. [What's New in PowerShell 7.6](https://learn.microsoft.com/en-us/powershell/scripting/whats-new/what-s-new-in-powershell-76)
- Architecture: `$input` is an enumerator consumed on first use; assign it to a variable to reuse it. [about_Automatic_Variables][about-automatic-variables]

## Verify
- `Invoke-ScriptAnalyzer -Path <script> -Recurse` (PSScriptAnalyzer: PowerShell 7.2.11+ or Windows PowerShell 5.1); it can also fix formatting. [PSScriptAnalyzer](https://learn.microsoft.com/en-us/powershell/utility-modules/psscriptanalyzer/overview)
- Run scripts with `Set-StrictMode -Version 3.0` and `$ErrorActionPreference = 'Stop'` in tests to expose missing variables, properties and indexes. [Set-StrictMode][set-strictmode]
- `Trace-Command -Name ParameterBinding` shows how arguments reach a native command. [about_Parsing][about-parsing]
- `Get-ExecutionPolicy -List` shows every scope and the effective policy. [about_Execution_Policies][about-execution-policies]
- Test with paths containing spaces, quotes and non-ASCII characters, and with zero, one and many results; see [testing](../cross-cutting/testing.md).

[about-preference-variables]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_preference_variables
[about-try-catch-finally]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_try_catch_finally
[about-automatic-variables]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_automatic_variables
[about-parsing]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_parsing
[about-comparison-operators]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_comparison_operators
[about-arrays]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_arrays
[set-strictmode]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/set-strictmode
[foreach-object]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/foreach-object
[about-execution-policies]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies
[character-encoding]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_character_encoding

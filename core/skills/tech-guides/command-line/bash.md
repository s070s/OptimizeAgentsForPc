# Bash

Applies to: Bash 5.x (GNU Bash reference manual), ShellCheck wiki, Git Bash / MSYS2 on Windows. Related: [reliability and observability](../cross-cutting/reliability-observability.md), [security](../cross-cutting/security.md), [testing](../cross-cutting/testing.md), [PowerShell](powershell.md), [Git](../software/git.md)

## Correctness
- Quote every expansion (`"$var"`, `"$@"`): unquoted expansions are split on `IFS` and glob-expanded, so spaces or `*` in the value break the command. [ShellCheck SC2086][shellcheck-sc2086]
- Use an array for a list of arguments and expand it as `"${arr[@]}"` (one word per element); `"${arr[*]}"` joins all elements into one word. [Bash arrays][bash-arrays]
- Arrays are zero-based; append with `arr+=(value)`. [Bash arrays][bash-arrays]
- In `[[ ]]` words are not word-split or glob-expanded; `==`/`!=` treat the right side as a pattern (quote it for a literal match), `=~` takes a POSIX extended regex. [Conditional constructs][conditional-constructs]
- With `=~`, quoting the right side makes it literal; keep the regex in a variable, and anchor with `^`/`$` because any part may match. [Conditional constructs][conditional-constructs]
- `set -e` does not exit for a failing command in an `if`/`while`/`until` condition, in an `&&`/`||` list except the last command, in a pipeline except the last command, or after `!`. [The Set builtin][the-set-builtin]
- `set -u` makes an unset variable an error (except `@` and `*`) and a non-interactive shell exits. [The Set builtin][the-set-builtin]
- `set -o pipefail` makes a pipeline return the status of the rightmost failing command; it is off by default, so `a | b` hides a failure of `a`. [The Set builtin][the-set-builtin]
- Command substitution does not inherit `errexit` unless `shopt -s inherit_errexit`. [The Shopt builtin][the-shopt-builtin]
- `export foo="$(cmd)"`, `local foo="$(cmd)"` and `readonly` hide `cmd`'s exit status behind the declaration's; assign first, declare after. [ShellCheck SC2155][shellcheck-sc2155]
- `cd dir || exit` (or `|| return` in a function): a failed `cd` leaves later commands running in the wrong directory. [ShellCheck SC2164][shellcheck-sc2164]
- `A && B || C` is not if/then/else: when `B` fails, `C` runs too. Use `if ...; then ...; else ...; fi`. [ShellCheck SC2015][shellcheck-sc2015]
- `rm -rf "$dir/"*` with an empty `dir` expands to `rm -rf /*`; write `"${dir:?}/"*`. [ShellCheck SC2115][shellcheck-sc2115]
- Use `read -r` so backslashes are not treated as escapes; `IFS= read -r line` also keeps leading and trailing whitespace. [Bash builtins][bash-builtins], [ShellCheck SC2162][shellcheck-sc2162]
- A pipeline into `while read` runs the loop in a subshell, so variables it sets are lost; use `done < <(cmd)` or `shopt -s lastpipe` (Bash 4.2+, job control off). [ShellCheck SC2031][shellcheck-sc2031]
- `mapfile -t arr < <(cmd)` reads lines into an array without the trailing newline. [Bash builtins][bash-builtins]
- `local` is valid only inside a function; the variable is visible to that function and its children. [Bash builtins][bash-builtins]
- Do not parse `ls`; use a glob into an array, or `find`, because `ls` output is for humans and varies with locale and filenames. [ShellCheck SC2012][shellcheck-sc2012]
- Pass filenames between `find` and `xargs` as `find ... -print0 | xargs -0 cmd`, or use `find ... -exec cmd {} +`. [ShellCheck SC2038][shellcheck-sc2038]
- A glob with no match expands to itself unless `shopt -s nullglob` (expands to nothing) or `failglob` (error); test or set one before looping over `*.ext`. [The Shopt builtin][the-shopt-builtin]
- Exit status is 0-255; 0 is success, 127 command not found, 126 found but not executable, 128+N killed by signal N. [Exit status][exit-status]
- Use single quotes in `trap '...' EXIT`; double quotes expand variables when the trap is set, not when it fires. [ShellCheck SC2064][shellcheck-sc2064]
- Inside a function, write `cd dir || return` (not `exit`) when the caller should decide what to do with the failure. [ShellCheck SC2164][shellcheck-sc2164]
- Count files with a glob stored in an array (`files=(*.gz); n=${#files[@]}`), not by parsing `ls`. [ShellCheck SC2012][shellcheck-sc2012]
- For file size or attributes use `stat`, `find -printf`, or `wc -c` (most portable) instead of `ls -l` fields. [ShellCheck SC2012][shellcheck-sc2012]
- Quoting variables prevents word splitting and glob expansion; when you need splitting to build a command line, use an array or a function. [ShellCheck SC2086][shellcheck-sc2086]
- `read` without `-r` and without `IFS=` alters input twice: backslashes are consumed and surrounding whitespace is trimmed. [ShellCheck SC2162][shellcheck-sc2162]
- A command found but not executable returns 126; use the status to tell "missing" (127) from "cannot run" (126) in wrappers. [Exit status][exit-status]
- Variables set inside `( ... )`, command substitutions or pipeline stages do not survive in the parent shell. [ShellCheck SC2031][shellcheck-sc2031]

## Performance
- Use `find ... -exec cmd {} +` or `xargs -0` to batch many files into few invocations. [ShellCheck SC2038][shellcheck-sc2038]
- Measure with `hyperfine`; method in [performance](../cross-cutting/performance.md).

## Security
- Unquoted variables are an injection vector: values with spaces, globs or leading `-` change the command. Quote them. [ShellCheck SC2086][shellcheck-sc2086]
- Guard destructive commands against empty variables with `${var:?}`. [ShellCheck SC2115][shellcheck-sc2115]
- Windows batch files receive raw command-line strings; do not pass untrusted input to them from a shell. [about_Parsing][about-parsing]
- Secrets, input handling and dependencies: see [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Odd errors or `^M` in messages | Medium | Script has CRLF line endings | Convert to LF (`dos2unix`) ([SC1017][sc1017]) |
| Files created or deleted in the wrong directory | Critical | `cd` failure ignored | `cd dir \|\| exit` ([SC2164][shellcheck-sc2164]) |
| Script deletes the wrong tree | Critical | Empty variable in `rm -rf "$x/"*` | `"${x:?}/"*` ([SC2115][shellcheck-sc2115]) |
| `unbound variable` | Medium | `set -u` and a variable never set | Set a default `${var:-}` where empty is valid, else fix the source ([Set builtin][the-set-builtin]) |
| Script continues after a failed pipeline stage | High | No `pipefail`; non-final stage status ignored | `set -o pipefail` ([Set builtin][the-set-builtin]) |
| `set -e` did not stop the script | High | Failure was in a condition, `&&`/`\|\|` list, or non-final pipeline stage | Test status explicitly with `if` or `\|\| exit` ([Set builtin][the-set-builtin]) |
| Counter or variable is 0/empty after a `while read` loop | Medium | Loop ran in a pipeline subshell | `done < <(cmd)` ([SC2031][shellcheck-sc2031]) |
| Filenames with spaces split into several arguments | High | Unquoted expansion or `find \| xargs` without NUL | Quote; `-print0`/`-0` ([SC2086][shellcheck-sc2086], [SC2038][shellcheck-sc2038]) |
| Loop runs once with the literal `*.log` | Medium | Glob matched nothing | `shopt -s nullglob` ([Shopt builtin][the-shopt-builtin]) |
| Failure of a command substitution is missed | Medium | Status masked by `export`/`local x=$(...)` | Declare and assign separately ([SC2155][shellcheck-sc2155]) |
| Trap prints the time it was set | Low | Double-quoted trap string | Single quotes ([SC2064][shellcheck-sc2064]) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `for f in $(ls)` / `ls \| grep` | `for f in ./*`, `find ... -print0` | Names with spaces, locale ([SC2012][shellcheck-sc2012]) |
| `read line` | `IFS= read -r line` | Backslash and whitespace mangling ([SC2162][shellcheck-sc2162]) |
| `cmd1 && cmd2 \|\| cmd3` as if/else | `if/then/else` | `cmd3` runs when `cmd2` fails ([SC2015][shellcheck-sc2015]) |
| `local x=$(cmd)` | `local x; x=$(cmd)` | Hidden exit status ([SC2155][shellcheck-sc2155]) |
| `cd dir; do_work` | `cd dir \|\| exit` | Wrong directory on failure ([SC2164][shellcheck-sc2164]) |
| Parsing output into a pipeline-fed `while read` and using results after | Process substitution or `lastpipe` | Subshell scope ([SC2031][shellcheck-sc2031]) |
| `[ $x = a ]` | `[[ $x == a ]]` or `[ "$x" = a ]` | Unquoted word splitting ([Conditional constructs][conditional-constructs]) |
| Disabling a ShellCheck rule to pass | Fix the code | Rule flags a real failure mode ([ShellCheck wiki][shellcheck-sc2086]) |

## Edge cases
- Functional: `"$@"` expands to one word per argument and is the right way to forward arguments; unquoted `$@`/`$*` are split and globbed. [ShellCheck SC2086][shellcheck-sc2086]
- Functional: `[[ ... == $pattern ]]` with an unquoted right side is a glob match, not equality. [Conditional constructs][conditional-constructs]
- Functional: a failed `=~` or an invalid regex returns status 1 or 2 respectively; do not treat both as "no match". [Conditional constructs][conditional-constructs]
- Functional: `set -u` does not apply to `$@` and `$*`. [The Set builtin][the-set-builtin]
- Functional: `=~` matches populate `BASH_REMATCH`; an unquoted pattern in `[[ ]]` after `==` is an extended glob. [Conditional constructs][conditional-constructs]
- Functional: `nocasematch` makes `==`, `!=` and `=~` in `[[ ]]` case-insensitive. [Conditional constructs][conditional-constructs]
- Functional: inside `[[ ]]` tilde, parameter, arithmetic, command and process substitution still happen, then quote removal; only splitting and globbing are skipped. [Conditional constructs][conditional-constructs]
- Functional: `-o pipefail` returns the rightmost non-zero status, so `$?` names the last failing stage, not the first. [The Set builtin][the-set-builtin]
- Functional: `failglob` turns a non-matching pattern into an error, which suits scripts that require at least one file. [The Shopt builtin][the-shopt-builtin]
- Non-functional (reliability): `lastpipe` only works when job control is inactive (scripts), not in an interactive shell. [The Shopt builtin][the-shopt-builtin]
- Non-functional (reliability): `set -e` is not a replacement for checking critical commands; its exceptions make behavior depend on context. [The Set builtin][the-set-builtin]
- Non-functional (reliability): Git Bash: a force-killed shell (taskkill /F, a crashed session) leaves the programs it started running, and `taskkill /T` does not reach them, because Windows already lists their parent as exited; find them in Git Bash's own process table (`/proc/<pid>/winpid`, `ppid`) and stop them by Windows PID (the {{agents:sweep-hook}} does this for the browsers a session started). [taskkill](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/taskkill)
- Non-functional (portability): `find -printf` is GNU-specific; `find -exec ... {} +` is the portable batch form. [ShellCheck SC2012][shellcheck-sc2012], [SC2038][shellcheck-sc2038]
- Git Bash (MSYS2): when an MSYS program calls a native Windows program, arguments that look like Unix paths are converted to Windows paths; this can corrupt arguments that only look like paths. [MSYS2 filesystem paths][msys2-filesystem-paths]
- Git Bash: `MSYS2_ARG_CONV_EXCL` (`*` for all, or `;`-separated argument prefixes) excludes arguments from conversion. [MSYS2 filesystem paths][msys2-filesystem-paths]
- Git Bash: the exclusion list is matched against the whole argument string, so list the prefix that the argument actually starts with. [MSYS2 filesystem paths][msys2-filesystem-paths]
- Git Bash: `MSYS_NO_PATHCONV=1 <cmd>` turns conversion off for one command (Git for Windows only; MSYS2 uses `MSYS2_ARG_CONV_EXCL='*'`); with it on, `$HOME`/`~` arguments reach a native program as `/c/Users/...`, so write the home path as `C:/Users/<user>/...` (more traps: skill windows-agent-traps); a doubled leading slash (`cmd //c`) reaches the program as a single-slash switch. [Git for Windows release notes](https://github.com/git-for-windows/build-extra/blob/main/ReleaseNotes.md)
- Git Bash: a colon-separated list such as `--dir=/foo:/bla` is converted to a semicolon-separated Windows list, so path-like option values change shape. [MSYS2 filesystem paths][msys2-filesystem-paths]
- Git Bash: conversion applies only when an MSYS program starts a native Windows program; MSYS-to-MSYS calls pass arguments unchanged. [MSYS2 filesystem paths][msys2-filesystem-paths]
- Git Bash: Windows paths are not converted the other way; Cygwin/MSYS tools pass them to the Windows API as is, and `cygpath -u` converts when a tool parses paths itself. [MSYS2 filesystem paths][msys2-filesystem-paths]
- Git Bash: in a human mintty terminal, interactive or full-screen native programs fail and non-ASCII output can be corrupted, because mintty is not a console to them; run them through `winpty` (an agent shell has no tty, so this does not apply to it). [Git for Windows FAQ](https://gitforwindows.org/faq.html)
- Git Bash: a script saved with CRLF carries a hidden carriage return on every line; save with LF endings. [ShellCheck SC1017][sc1017]
- Git Bash: starting a Windows `.bat`/`.cmd` passes the command line as a raw string to `cmd.exe`; quoting rules differ from Bash. [about_Parsing][about-parsing]

## Verify
- `shellcheck script.sh` on every script; it reports the SC codes cited above. [ShellCheck wiki][shellcheck-sc2086]
- Test with filenames containing spaces, a leading `-`, a newline and `*`; and with an empty and an unset variable. See [testing](../cross-cutting/testing.md).
- The `find`, `wc` and `ls` shown above are fine inside scripts; the {{agents:tech-guides-command-line-bash-1}}{{agents:pre-bash-hook}} blocks them as direct agent commands (use `fd`, `rg -c`).

[shellcheck-sc2086]: https://www.shellcheck.net/wiki/SC2086
[bash-arrays]: https://www.gnu.org/software/bash/manual/html_node/Arrays.html
[conditional-constructs]: https://www.gnu.org/software/bash/manual/html_node/Conditional-Constructs.html
[the-set-builtin]: https://www.gnu.org/software/bash/manual/html_node/The-Set-Builtin.html
[the-shopt-builtin]: https://www.gnu.org/software/bash/manual/html_node/The-Shopt-Builtin.html
[shellcheck-sc2155]: https://www.shellcheck.net/wiki/SC2155
[shellcheck-sc2164]: https://www.shellcheck.net/wiki/SC2164
[shellcheck-sc2015]: https://www.shellcheck.net/wiki/SC2015
[shellcheck-sc2115]: https://www.shellcheck.net/wiki/SC2115
[bash-builtins]: https://www.gnu.org/software/bash/manual/html_node/Bash-Builtins.html
[shellcheck-sc2162]: https://www.shellcheck.net/wiki/SC2162
[shellcheck-sc2031]: https://www.shellcheck.net/wiki/SC2031
[shellcheck-sc2012]: https://www.shellcheck.net/wiki/SC2012
[shellcheck-sc2038]: https://www.shellcheck.net/wiki/SC2038
[exit-status]: https://www.gnu.org/software/bash/manual/html_node/Exit-Status.html
[shellcheck-sc2064]: https://www.shellcheck.net/wiki/SC2064
[about-parsing]: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_parsing
[sc1017]: https://www.shellcheck.net/wiki/SC1017
[msys2-filesystem-paths]: https://www.msys2.org/docs/filesystem-paths/

'use strict';
// PreToolUse for Bash and PowerShell: blocks slow, interactive or risky commands and names the replacement.
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = 'pre-bash';
const lib = require('./boot').loadLib(HOOK, 'refuse');
const spellings = require('./spellings');
const waitloop = require('./waitloop');
const foreign = lib.foreign;
// The commands that need your confirmation, one list for every client (render.mjs also turns it into the permission
// rules of clients that have them): core/policy/shell-policy.json, installed next to this file. Read once before the
// command is checked; a missing, unreadable or malformed file is logged and every command then needs confirmation,
// while the blocks below still run.
const SHELL_POLICY_FILE = path.join(__dirname, 'shell-policy.json');
const POLICY_UNREADABLE_REASON = 'every command (shell-policy.json is unreadable)';
// command name -> its ask entries in file order (a Map, so a command named like an Object property finds nothing);
// undefined until read, null when the file could not be used
let askEntriesCache;
// client.json: the client's names for its edit and read tools, and where it starts dev servers instead of a shell
const TOOL_NAMES = lib.client.toolNames;
const DEV_SERVER_HINT = lib.client.devServerHint;
const MAX_NESTING = 5;
// A command longer than this is blocked rather than risk the 10 s hook timeout analysing it.
const MAX_COMMAND_BYTES = 64 * 1024;
// Claude Code's tool that streams a command's output lines as events (docs/CLIENT-FACTS.md)
const MONITOR_TOOL = 'Monitor';
// The lexer's cost grows with the square of the bracket depth; real commands stay far below this.
const MAX_BRACKET_DEPTH = 100;

const isStringList = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const isOptional = (value, check) => value === undefined || check(value);
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// True when the entry has every field confirmationReason and matchesPolicyEntry read, each of the type they expect.
function isValidAskEntry(entry) {
  if (!isPlainObject(entry) || !isStringList(entry.commands) || typeof entry.reason !== 'string') return false;
  if (!isOptional(entry.words, words => Array.isArray(words) && words.every(isStringList))) return false;
  if (!isOptional(entry.noArgs, noArgs => typeof noArgs === 'boolean')) return false;
  const isModule = module => isPlainObject(module) && isStringList(module.names) && typeof module.then === 'string';
  if (!isOptional(entry.module, isModule)) return false;
  if (!isOptional(entry.argPattern, isPattern) || !isOptional(entry.unless, isStringList)) return false;
  if (!isOptional(entry.argNotLast, flag => typeof flag === 'boolean') || !isOptional(entry.skipBefore, isStringList)) return false;
  return isOptional(entry.options, options => isPlainObject(options)
    && isOptional(options.exact, isStringList) && isOptional(options.withValue, isStringList)
    && isOptional(options.prefixOf, isStringList)
    && isOptional(options.shortLetters, letters => typeof letters === 'string')
    && isOptional(options.shortValueLetters, letters => typeof letters === 'string'));
}

// An argPattern: a regular expression's text that compiles (an empty one would match every argument).
function isPattern(value) {
  if (typeof value !== 'string' || value === '') return false;
  try {
    new RegExp(value, 'i');
    return true;
  } catch {
    return false;
  }
}

function readAskEntries() {
  const policy = JSON.parse(fs.readFileSync(SHELL_POLICY_FILE, 'utf8').replace(/^﻿/, ''));
  if (!isPlainObject(policy) || !Array.isArray(policy.ask)) throw new Error('no "ask" list');
  const invalidIndex = policy.ask.findIndex(entry => !isValidAskEntry(entry));
  if (invalidIndex >= 0) throw new Error(`ask entry ${invalidIndex} is malformed`);
  const byCommand = new Map();
  for (const entry of policy.ask) {
    // compiled once: an argument matching it is the entry's condition (case does not matter: robocopy /mir is /MIR)
    if (entry.argPattern !== undefined) entry.argRegExp = new RegExp(entry.argPattern, 'i');
    for (const command of entry.commands) {
      if (!byCommand.has(command)) byCommand.set(command, []);
      byCommand.get(command).push(entry);
    }
  }
  return byCommand;
}

// The ask entries by command, read once; null (logged) when the file is missing, unreadable or malformed.
function askEntriesByCommand() {
  if (askEntriesCache !== undefined) return askEntriesCache;
  try {
    askEntriesCache = readAskEntries();
  } catch (error) {
    lib.log(HOOK, `${SHELL_POLICY_FILE}: ${error.message}`);
    askEntriesCache = null;
  }
  return askEntriesCache;
}

// The deepest run of open ( { [ in the raw text (quotes ignored: only an extreme depth matters).
function bracketDepth(text) {
  let depth = 0;
  let deepest = 0;
  for (const char of text) {
    if (char === '(' || char === '{' || char === '[') deepest = Math.max(deepest, ++depth);
    else if ((char === ')' || char === '}' || char === ']') && depth > 0) depth--;
  }
  return deepest;
}
const SEPARATOR_OPS = new Set([';', '&&', '||', '|', '|&', '&', '\n', '$(', '(', '@(', ')', '{', '}']);
// A PowerShell hashtable key and its = right before a glued {: @{e={...}}, or e={...} after a ; inside @{ }.
const HASHTABLE_KEY_START = /^(?:@\{)?[A-Za-z_]\w*=$/;
// cmd //c is the Git Bash spelling of cmd /c (a single / would be turned into a path)
const NESTED_COMMAND_FLAGS = new Set(['-c', '-command', '/c', '/k', '//c', '//k']);
const SHELL_PROGRAMS = new Set(['cmd', 'pwsh', 'powershell', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'wsl']);
const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
// bash -lc, sh -ec: a single-dash flag group holding c runs the next word as a command.
const GROUPED_COMMAND_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;
// bash -s, sh -xs: a single-dash flag group holding s reads the script from standard input.
const GROUPED_STDIN_FLAG = /^-[A-Za-z]*s[A-Za-z]*$/;
// bash -o pipefail, -euo pipefail, +O extglob, --rcfile f: a POSIX shell option that takes the next word as its value
const POSIX_SHELL_VALUE_OPTION = /^(?:[-+][A-Za-z]*[oO]|--rcfile|--init-file)$/;
// cmd /c, /k, /cTEXT and the Git Bash spellings //c, //k: cmd runs that text instead of reading standard input
const CMD_TEXT_FLAG = /^\/\/?[ck]/i;
// -EncodedCommand's value: base64 text, whole groups of four characters
const BASE64_TEXT = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_GROUP_LENGTH = 4;
// The operators that open and close a ( ), $( ) or { } group in splitCommands' operator lists, and the pipes.
const GROUP_OPEN_OPERATORS = new Set(['(', '@(', '$(', '{']);
const GROUP_CLOSE_OPERATORS = new Set([')', '}']);
const PIPE_OPERATORS = new Set(['|', '|&']);
// cmd /cTEXT, //cTEXT (Git Bash) and /kTEXT: the command text glued to the flag (group 1)
const CMD_GLUED_COMMAND_FLAG = /^\/\/?[ck](.+)$/i;
// Words that may come before the command name of a statement: { cd, if cd, ! find, builtin cd, ...
const STATEMENT_KEYWORDS = new Set(['{', '!', 'if', 'then', 'do', 'while', 'until', 'elif', 'else', 'builtin']);
// CDPATH can send a relative cd anywhere.
const CDPATH_MENTION = /\bCDPATH\b/;
const CDPATH_ASSIGNMENT = /\bCDPATH=(?:"([^"$`]*)"|'([^']*)'|([^\s;&|()"'$`]*)(?![^\s;&|()]))/g;
// A shell function (cd() {, function go) may run any cd: no cd of the command line is followed.
const FUNCTION_DEFINITION = /(^|[\s;&|(){}])(function\s+[^\s(){};&|]+|[^\s(){};&|'"]+\s*\(\s*\)\s*[{(])/;
const VARIABLE_WORD = /^\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/;
// source /dev/stdin and . /dev/stdin run their input as a script.
const STDIN_SCRIPT_PATHS = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);
const SCRIPT_RUNNERS = new Set(['eval', 'source', '.']);
const INVOKE_EXPRESSION_COMMANDS = new Set(['invoke-expression', 'iex']);
// Producers whose literal output we can read when it is piped into a shell: echo 'git stash' | bash.
const SHELL_TEXT_PRODUCERS = new Set(['echo', 'printf', 'write-output', 'write-host']);
// A printf directive: %%, or % with any flags, width or precision and its conversion letter (%s, %-10s, %d).
const PRINTF_DIRECTIVE = /%(?:%|[^%a-zA-Z]*[a-zA-Z])/g;
// The directives whose printed text the hook reads: the argument as it is (%s), with escapes read (%b), shell-quoted (%q).
const PRINTF_TEXT_DIRECTIVES = new Set(['%s', '%b', '%q']);
// Shell syntax of the text being read: bash and friends, PowerShell, or cmd.
const ESCAPE_CHARS = { posix: '\\', powershell: '`', cmd: '^' };
// The characters a backslash escapes inside bash "..." (before any other it stays a backslash)
const POSIX_QUOTED_ESCAPES = '"\\$`\n';
const MAX_CODE_POINT = 0x10ffff;
// PowerShell accepts curly quotes as real quotes: ‘ ’ ‚ ‛ pair like ' and “ ” „ like ", straight and curly mixing freely.
const POWERSHELL_SINGLE_QUOTES = "'‘’‚‛";
const POWERSHELL_DOUBLE_QUOTES = '"“”„';
// PowerShell reads every Unicode space (no-break, en, em, ideographic, ...) as a blank between words, and the
// en dash, em dash and horizontal bar as a hyphen.
const POWERSHELL_UNICODE_SPACE = /[\u00a0\u0085\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\f\v]/g;
const POWERSHELL_DASH = /[\u2013\u2014\u2015]/g;
// powershell.exe 5.1 runs bare words after its switches as a command (pwsh 7 takes the first as a -File script):
// the parameters that take the next word as their value, and -File, whose script the guard cannot read.
const WINDOWS_POWERSHELL_VALUE_PARAMS = ['-psconsolefile', '-version', '-inputformat', '-outputformat', '-windowstyle',
  '-executionpolicy', '-ep', '-configurationname'];
const WINDOWS_POWERSHELL_FILE_PARAM = '-file';
// pwsh 7's parameters that take a value, beyond those of powershell.exe
const PWSH_VALUE_PARAMS = [...WINDOWS_POWERSHELL_VALUE_PARAMS, '-workingdirectory', '-wd', '-settingsfile', '-configurationfile', '-custompipename'];
const POWERSHELL_QUOTE_CHARS = POWERSHELL_SINGLE_QUOTES + POWERSHELL_DOUBLE_QUOTES;
// A PowerShell word an @' or @" here-string may be glued to: one ending in an operator ($s=@', 'x',@', (@', 'a'+@')
const HERE_STRING_AFTER_WORD = /[=,(+]$/;
const ANSI_ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' };
// A `cd` is followed only when it starts a statement (or follows &&) and only && comes after it.
const CD_FOLLOWABLE_BEFORE = new Set(['start', '&&', ';', '\n']);
// Commands that change the directory in ways this hook does not follow: the directory becomes unknown.
const UNKNOWN_DIRECTORY_COMMANDS = new Set(['pushd', 'popd', 'push-location', 'pop-location', 'set-location', 'sl',
  'chdir', 'eval', 'source', '.']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// PowerShell `$out = <command>`, `$null = ...`, `$script:x += ...`: the target is a variable and a second word
// is the assignment operator; the command after it must still be checked.
// A member or an item of the variable is a target too: $p.x = git stash, $p[0] = git stash.
const POWERSHELL_ASSIGNMENT_TARGET = /^\$[\w:{}]+(?:\.\w+|\[[^\]]*\])*$/;
const POWERSHELL_ASSIGNMENT_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);
// the target and operator glued to the command of its value: $p=Start-Process, $p.x=git
const POWERSHELL_GLUED_ASSIGNMENT_PREFIX = /^\$(?:[\w:]+|\{[^}]*\})(?:\.\w+|\[[^\]]*\])*[+\-*/%]?=(?=.)/;
// a target and operator with nothing glued after them ($f= before a group: $f=(git stash)): the command comes next
const POWERSHELL_GLUED_ASSIGNMENT_WORD = /^\$(?:[\w:]+|\{[^}]*\})(?:\.\w+|\[[^\]]*\])*[+\-*/%]?=$/;
// The words that tell whether a statement starts a process: Start-Process, $p=saps, $p = Start-Process, $p = . saps.
const STATEMENT_START_WORDS = 4;
// The source of a word that is only literals in a PowerShell list: 'text', "text" ($x inside, no $( )), numbers, plain
// variables and commas ('reset', or ,'--hard' or 1,2 or $a). Smart quotes are made plain first, and a here-string
// (@'...'@, or @"..."@ with no $( ) in it) is read as '' (see LITERAL_HERE_STRING).
// (a number or variable takes all its characters, so a long word that fails is not retried at every split)
const LITERAL_LIST_WORD = /^(?:'(?:[^']|'')*'(?!')|"(?:[^"`$]|""|`[\s\S]|\$(?!\())*"(?!")|,|[+-]?\d+(?:\.\d+)?(?![\d.])|\$[A-Za-z_][\w:]*(?![\w:]))+$/;
const LITERAL_HERE_STRING = /@'[ \t]*\r?\n(?:[^\n]*\n)*?'@|@"[ \t]*\r?\n(?:(?:(?!\$\()[^\n])*\n)*?"@/g;
const SMART_SINGLE_QUOTES = /[‘’‚‛]/g;
const SMART_DOUBLE_QUOTES = /[“”„]/g;
// A PowerShell word a ( glued to it calls as a method ($s.Replace(, 'a'.Split(, [IO.File]::WriteAllText(,
// (Get-Date).AddDays(): its member name ends the word, and its source starts with $, a quote, [ or the . after a ).
const POWERSHELL_METHOD_WORD = /(?:\.|::)[A-Za-z_]\w*$/;
const POWERSHELL_METHOD_SOURCE_START = /^[$'"‘’‚‛“”„[.]/;
// After a PowerShell ( ) of literals, a character that ends it as a value of its own (('x','stash')[1] indexes it)
const LITERAL_GROUP_FOLLOWERS = /[\s,;|)}&]/;
// The word a Start-Process argument ( ) that holds more than literals stands for (see the lexer's closeList), named as
// the asks name a group after a command
const COMPUTED_LIST_WORD = '$(...)';
// splitCommands' name for the ) of a PowerShell method call ($s.Replace('a', 'b')): a ) link like any other, but no
// group closes there (the raw operators keep it apart)
const WORD_PAREN = ')word';
// The statements a PowerShell ( ) after its first word does not hand to that word as an argument: if ('x') { }
const POWERSHELL_GROUP_KEYWORDS = new Set(['if', 'elseif', 'while', 'until', 'switch', 'foreach', 'for', 'function', 'filter',
  'param', 'catch', 'trap', 'workflow', 'configuration']);
// PowerShell cast of a parenthesised command, e.g. [void](git stash): the [type] glued before a ( opens a group.
const POWERSHELL_CAST_WORD = /^\[[\w.]+\]$/;
// Wrappers that run the command after them (see commandStart); the lists name the flags that take a value.
const HEAVY_SCRIPT = 'heavy.mjs';
const MISE_EXEC_WORDS = new Set(['x', 'exec']);
// wsl [flags] <command>: wsl runs the rest as a command; these flags take a value before it.
const WSL_VALUE_FLAGS = ['-d', '--distribution', '-u', '--user', '--cd', '--shell-type'];
// Start-Process git -ArgumentList 'stash' runs git stash; saps and start are its PowerShell aliases.
const START_PROCESS_COMMANDS = new Set(['start-process', 'saps', 'start']);
// cmd's start /switches that take the next word as their value (start /d C:\x git push)
const CMD_START_VALUE_SWITCHES = new Set(['d', 'node', 'affinity']);
// ssh-agent [flags] <command> runs the command; these flags take a value before it.
const SSH_AGENT_VALUE_FLAGS = ['-a', '-E', '-t', '-P'];
// Start-Process parameters that take a value, so the value is not mistaken for the file or an argument.
const START_PROCESS_VALUE_PARAMS = ['-filepath', '-argumentlist', '-args', '-workingdirectory', '-verb',
  '-windowstyle', '-credential', '-redirectstandardoutput', '-redirectstandarderror', '-redirectstandardinput'];
const SUDO_VALUE_FLAGS = ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T', '--user', '--group', '--chdir',
  '--host', '--prompt', '--role', '--type', '--other-user', '--command-timeout'];
// env: the short flags that take a value (-u NAME, -C DIR, -S TEXT) and the long ones that take the next word
const ENV_VALUE_LETTERS = 'uCS';
const ENV_LONG_VALUE_FLAGS = new Set(['--unset', '--chdir']);
const XARGS_VALUE_FLAGS =['-a', '-I', '-d', '-E', '-n', '-L', '-P', '-s', '--arg-file', '--delimiter', '--max-args',
  '--max-lines', '--max-procs', '--max-chars', '--process-slot-var'];
const RESERVED_NAME = /^(nul|con|prn|aux|com[1-9]|lpt[1-9])(\..*)?$/i;
const BAD_SEARCH_ROOT = /^(\/|\/[a-z]\/?|[a-z]:[\\/]?|~[\\/]?|\$home[\\/]?|\$\{home\}[\\/]?|\$env:userprofile[\\/]?|\$userprofile[\\/]?|%userprofile%[\\/]?)$/i;
// A search root with one of these is a glob the shell expands; checkSearchRoots checks what it matches.
const SEARCH_GLOB_CHARACTER = /[*?[]/;
// The entries under Git Bash's / that can hold another client's folder: /tmp and the drive letters.
const GIT_BASH_ROOT_NAMES = ['tmp', ...'abcdefghijklmnopqrstuvwxyz'];
// More matched entries than this in one search root glob is refused instead of checked one by one.
const MAX_GLOB_MATCHES = 500;
const NULL_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '$null', '&1', '&2']);
// PowerShell has no /dev: there /dev/null means C:\dev\null, so only these are null targets.
const POWERSHELL_NULL_TARGETS = new Set(['$null', '&1', '&2']);
// The client's temp folder name (client.json tempName), lower case as the prefixes are compared.
const TEMP_NAME = lib.client.tempName.toLowerCase();
// /tmp and the $temp/$tmp variables are Git Bash's: in PowerShell /tmp is C:\tmp and $temp is unset.
const POSIX_TEMP_PREFIXES = [`/tmp/${TEMP_NAME}/`, `$temp/${TEMP_NAME}/`, `\${temp}/${TEMP_NAME}/`, `$tmp/${TEMP_NAME}/`,
  `\${tmp}/${TEMP_NAME}/`];
const TEMP_PREFIXES = [`$env:temp/${TEMP_NAME}`, `$env:tmp/${TEMP_NAME}`];
// The real temp folder as an absolute Windows path (C:/Users/x/AppData/Local/Temp/<temp name>/), lowercase.
const TEMP_DIR_PREFIX = `${lib.normalizeSlashes(lib.TEMP_DIR).toLowerCase()}/`;
const WRITE_COMMANDS = new Set(['tee', 'tee-object', 'set-content', 'out-file', 'add-content', 'export-csv', 'epcsv',
  'export-clixml', 'start-transcript']);
const POWERSHELL_WRITE_ALIASES = new Map([['sc', 'set-content'], ['ac', 'add-content'], ['ni', 'new-item']]);
const PATH_ARG_COMMANDS = new Set(['touch', 'mkdir', 'cp', 'mv', 'ln', 'new-item', 'out-file', 'set-content', 'add-content']);
// A folder tar -C/--directory and unzip -d make or enter: a reserved device name there is as bad as in a file name.
const DIRECTORY_OPTIONS = new Map([['tar', /^(?:-C|--directory)=?(.*)$/], ['unzip', /^-d(.*)$/]]);
// [IO.File]::WriteAllText('path', ...): the call and its first argument are one word (dotNetWriteTarget joins the
// words of a call written with a space after its parenthesis); casts such as [void] may come before it.
const DOTNET_WRITE_WORD = /^(?:\[[\w.]+\])*\[(?:system\.)?io\.file\]::(?:write|append)all(?:text|lines|bytes)\((['"]?)([^'",)]*)\1/i;
// Parameters of the PowerShell write commands that name the file (with their aliases), and the ones that take any
// other value, so that value is not taken for the file. Each may be shortened or given as -Name:value.
const PATH_PARAMETERS = ['-filepath', '-path', '-literalpath', '-pspath', '-lp'];
const WRITE_VALUE_PARAMETERS = ['-encoding', '-value', '-variable', '-width', '-inputobject', '-filter', '-include',
  '-exclude', '-credential', '-stream', '-itemtype', '-name'];
// cmd's own null device (cmd /c "dir 2>nul"); elsewhere a file named nul is created that Windows cannot delete
const CMD_NULL_DEVICE = 'nul';
const GIT_SAFE_FLAGS = new Set(['-b', '-B', '--orphan', '--track', '--detach']);
// git stash subcommands that only read; every other form (bare git stash included) moves changes away.
const GIT_STASH_READ_ONLY = new Set(['list', 'show']);
const GIT_HOOKS_PATH = /^core\.hookspath(=|$)/i;
const GIT_ALIAS = /^alias\./i;
// git's own commands (git --list-cmds=main, git 2.56): git never runs an alias of one of these names, so only another
// subcommand is looked up as an alias
const GIT_COMMANDS = new Set(('add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr '
  + 'check-ignore check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit '
  + 'commit-graph commit-tree config count-objects credential credential-cache credential-store credential-wincred daemon '
  + 'describe diagnose diff diff-files diff-index diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack '
  + 'filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects gc get-tar-commit-id grep gui '
  + 'hash-object help history hook http-backend http-fetch http-push imap-send index-pack init init-db interpret-trailers '
  + 'last-modified log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index '
  + 'merge-octopus merge-one-file merge-ours merge-recursive merge-resolve merge-subtree merge-tree mergetool mktag mktree '
  + 'multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push '
  + 'quiltimport range-diff read-tree rebase receive-pack reflog refs remote repack replace replay repo request-pull rerere '
  + 'reset restore rev-list rev-parse revert rm send-email send-pack shortlog show show-branch show-index show-ref '
  + 'sparse-checkout stage stash status stripspace submodule subtree survey switch symbolic-ref tag unpack-file '
  + 'unpack-objects update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack '
  + 'verify-tag version whatchanged worktree write-tree').split(' '));
// git config --get-regexp ^alias\. for a git subcommand that may be an alias
const GIT_ALIAS_TIMEOUT_MS = 3000;
// git -c include.path=<file> / includeIf.<cond>.path=<file> pulls in a config file that can set hooks or aliases.
const GIT_INCLUDE_PATH = /^include(if\.[^=]*)?\.path(=|$)/i;
// GIT_CONFIG, GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM point git at a whole config file (not GIT_CONFIG_COUNT/KEY/VALUE).
const GIT_CONFIG_FILE_ENV = /^(GIT_CONFIG(_GLOBAL|_SYSTEM)?=|\$env:GIT_CONFIG(_GLOBAL|_SYSTEM)?(=|$))/i;
const CONFIG_ENV_PREFIX = '--config-env=';
// clean.requireForce set to anything but true (a --config-env variable name included): git clean then deletes
const CLEAN_FORCE_KEY = /^clean\.requireforce$/i;
const CLEAN_FORCE_OFF = /^clean\.requireforce=(?!(true|yes|on|1)$)/i;
const GIT_TRUE_VALUE = /^(true|yes|on|1)$/i;
// One-off config from the environment (GIT_CONFIG_KEY_<n>, GIT_CONFIG_PARAMETERS) naming a key that -c may not set.
const GIT_CONFIG_ENVIRONMENT = /\bGIT_CONFIG_(KEY_\d+|PARAMETERS)\b[^\n;&|]*?(core\.hookspath|alias\.|clean\.requireforce)/i;
// git config words that read or remove a key: the word after the key is then no value being set.
const GIT_CONFIG_READ_FLAGS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--unset', '--unset-all',
  '-l', '--list']);
const GIT_CONFIG_READ_SUBCOMMANDS = new Set(['get', 'list', 'unset']);
// git commit -n is --no-verify; these short flags take a value, so letters after them are that value
const GIT_COMMIT_VALUE_LETTERS = 'mFCctSu';
// a short group of commit flags whose last letter takes the next word as its value (-qm "text"); an earlier value letter
// takes the rest of the group (-mt: the message is "t"), and -S and -u take a glued value only
const GIT_COMMIT_VALUE_GROUP = new RegExp(`^-[^-${GIT_COMMIT_VALUE_LETTERS}]*[mFCct]$`);
const GIT_GLOBAL_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source', '--shallow-file']);
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
// Package manager flags that take the next word as their value (pnpm --filter web add react).
const PACKAGE_VALUE_FLAGS = new Map([
  ['npm', new Set(['--prefix', '-C', '-w', '--workspace'])],
  ['pnpm', new Set(['--filter', '-F', '--filter-prod', '-C', '--dir'])],
  ['yarn', new Set(['--cwd'])],
  ['bun', new Set(['--cwd', '--filter', '-F'])],
]);
// Short flags of other ask commands that take the next word as their value (gh -R o/r pr merge, mise -C dir use).
const COMMAND_VALUE_FLAGS = new Map([
  ['gh', ['-R', '-X', '-H', '-f', '-F']],
  ['mise', ['-C', '-E', '-j']],
  ['uv', ['-p']],
]);
// git show $x, git log $x (git-output: --output writes a file) give no computed-option ask: a commit or range in a
// variable is the usual use, kept without an ask on purpose (tests/core/pre-bash.cases.json).
const COMPUTED_OPTION_EXEMPT_ENTRIES = new Set(['git-output']);
// An argPattern that names one file, (^|[\\/])land\.mjs$, as its source; group 1: the name with its dots escaped.
const FILE_NAME_PATTERN = /^\(\^\|\[\\\\\/\]\)((?:[\w-]|\\\.)+)\$$/;
// Flags of commands with an option ask entry (rg --pre, fd --exec, git rm -f) whose next word is their value, never
// an option: rg -e "$pattern" asks nothing (computedOptionReason)
const OPTION_VALUE_FLAGS = new Map([
  ['rg', ['-e', '--regexp', '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-f', '--file', '-r', '--replace',
    '-m', '--max-count', '-A', '-B', '-C', '--after-context', '--before-context', '--context', '-E', '--encoding', '-j',
    '--threads', '-M', '--max-columns', '--max-depth', '-d']],
  ['fd', ['-e', '--extension', '-t', '--type', '-E', '--exclude', '-d', '--max-depth', '--min-depth', '--exact-depth', '-j',
    '--threads', '-S', '--size', '-c', '--color', '--changed-within', '--changed-before', '--base-directory',
    '--search-path', '-o', '--owner']],
  ['git', ['-n', '--max-count', '--skip', '--author', '--committer', '--grep', '-S', '-G', '-L', '-u']],
]);
// git takes any unambiguous start of a long flag (--del for --delete); --x is the shortest one checked
const MIN_LONG_FLAG_PREFIX = 3;
// Flags that only print (yarn --version): a command with these and no words does not install.
const INFO_FLAGS = new Set(['--version', '-v', '-V', '--help', '-h']);
// Package runner subcommands that run another command (npm exec -- git push, pnpm dlx x, bun x y) and the flags whose
// value they take; -c / --call of npm exec holds a command line of its own.
const PACKAGE_EXEC_SUBCOMMANDS = new Map([
  ['npm', new Set(['exec', 'x'])],
  ['pnpm', new Set(['dlx', 'exec'])],
  ['yarn', new Set(['dlx', 'exec'])],
  ['bun', new Set(['x'])],
]);
const PACKAGE_EXEC_VALUE_FLAGS = ['-p', '--package', '-w', '--workspace'];
const NPM_EXEC_CALL_FLAGS = new Set(['-c', '--call']);
// uvx, uv tool run and uv run run the command after their flags; the flags that take a value.
const UV_RUN_VALUE_FLAGS = ['--from', '--with', '--with-editable', '--with-requirements', '-p', '--python', '--project',
  '--directory', '--package', '--extra', '--group', '--env-file', '--index', '--default-index', '-w'];
// uv's global flags that take a value (uv --directory x run git push)
const UV_GLOBAL_VALUE_FLAGS = ['--directory', '--project', '--cache-dir', '--config-file', '--color', '-p', '--python',
  '--python-preference', '--allow-insecure-host', '--index', '--default-index'];
// corepack <package manager> runs that package manager
const COREPACK_TOOLS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'pnpx', 'yarnpkg']);
const DEV_SCRIPTS = new Set(['dev', 'start', 'serve', 'preview']);
const ALWAYS_SERVERS = new Set(['webpack-dev-server', 'nodemon', 'live-server', 'http-server', 'uvicorn', 'serve']);
// A package script that watches (watch, test:watch, build:watch) never ends
const WATCH_SCRIPT = /(^|:)watch$/i;
// Programs whose -w (or -w alone in a group) is watch mode
const WATCH_SHORT_FLAG_COMMANDS = new Set(['webpack', 'rollup', 'esbuild', 'tsc']);
// A first positional of watch (or dev) starts watch mode: vitest watch, cargo watch -x test
const WATCH_SUBCOMMANDS = new Map([['vitest', new Set(['watch', 'dev'])], ['cargo', new Set(['watch'])]]);
// What decides that a dotnet project runs to its end or serves, opens a window or keeps running
// Every SDK a project file names (Project Sdk=, Import Sdk=, <Sdk Name=>); only the plain console SDK runs to its end
const DOTNET_SDK_NAMES = /(?:\bSdk|<Sdk\s+Name)\s*=\s*["']([^"']*)["']/gi;
const DOTNET_PLAIN_SDK = 'Microsoft.NET.Sdk';
// Properties that make a project a window, a dashboard or a host that keeps running
const DOTNET_RUNNING_PROPERTY = /<(?:UseMaui|UseWPF|UseWindowsForms|IsAspireHost)>\s*true\s*<\/(?:UseMaui|UseWPF|UseWindowsForms|IsAspireHost)>/i;
const DOTNET_OUTPUT_TYPE = /<OutputType>\s*([^<\s]*)\s*<\/OutputType>/gi;
const DOTNET_PROJECT_FILE = /\.(?:cs|fs|vb)proj$/i;
const DOTNET_PROJECT_MAX_BYTES = 262144;
// These make a test runner print or list only: no browser starts
const INFORMATION_FLAGS = new Set(['--list', '--help', '-h', '--version']);
// flask run -h is --host
const FLASK_INFORMATION_FLAGS = new Set(['--list', '--help', '--version']);
const RG_VALUE_FLAGS = new Set(['-e', '-f', '-g', '-t', '-T', '-m', '-M', '-C', '-A', '-B', '-j', '-d', '-r', '-E',
  '--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--max-columns', '--context',
  '--after-context', '--before-context', '--threads', '--max-depth', '--replace', '--sort', '--sortr', '--color',
  '--colors', '--encoding', '--pre', '--max-filesize', '--engine', '--type-add', '--path-separator']);
const FD_VALUE_FLAGS = new Set(['-e', '-E', '-t', '-d', '-j', '-c', '-S', '--extension', '--exclude', '--type',
  '--max-depth', '--min-depth', '--exact-depth', '--changed-within', '--changed-before', '--max-results', '--threads',
  '--color', '--size', '--owner', '--format', '--ignore-file']);
const FD_ROOT_FLAGS = new Set(['--search-path', '--base-directory']);
// a drive root as foreign.directoryOf gives it (c: or c:/), or Git Bash's / (the drives lie below it)
const DRIVE_ROOT_FOLDER = /^(?:[a-z]:\/?|\/)$/i;
const FD_ROOT_FLAG_VALUE = /^--(search-path|base-directory)=(.*)$/;
const FD_ABSOLUTE_ROOT = /^([a-z]:|[\\/]|~|\$|%)/i;
const FD_STOP_FLAGS = new Set(['-x', '-X', '--exec', '--exec-batch']);
const AST_GREP_VALUE_FLAGS = new Set(['-p', '-l', '-r', '-c', '-j', '--pattern', '--lang', '--rewrite', '--config',
  '--selector', '--strictness', '--threads', '--globs', '--rule', '--inline-rules']);
const AST_GREP_SUBCOMMANDS = new Set(['run', 'scan', 'test', 'new', 'lsp', 'completions']);
// Shell commands that read, encode, dump or copy a file; secret files are never read from the shell.
// Any other command that names a secret file reads it (cat, tar, iconv, yq, Import-Csv; cp, mv and ln make a copy
// that reads it later). These only test, list, delete or write it, or print the name: git has its own list.
const SECRET_SAFE_COMMANDS = new Set(['ls', 'dir', 'eza', 'stat', 'file', 'du', 'test', '[', '[[', 'test-path', 'rm',
  'unlink', 'remove-item', 'del', 'erase', 'ri', 'touch', 'chmod', 'chown', 'mkdir', 'echo', 'printf', 'write-output',
  'write-host', 'tee', 'tee-object', 'set-content', 'add-content', 'out-file', 'get-item', 'gi', 'get-childitem', 'gci', 'fd',
  'basename', 'dirname', 'realpath', 'readlink', 'cygpath', 'cd', 'pushd', 'set-location', 'sl', 'git']);
const PROVIDER_PATH_WORD = /\$\{[a-z]:([^}]+)\}/gi;
const DOTNET_FILE_READ = /\[\s*(?:system\.)?io\.(?:file|fileinfo|streamreader|filestream)\s*\]\s*::\s*(?:read\w*|open\w*|copy|move|replace|new)\s*\(\s*(['"]?)([^'",)]*)\1/gi;
// ([IO.StreamReader]'.env').ReadToEnd() and New-Object System.IO.StreamReader('.env') open the file as well
const DOTNET_FILE_CAST = /\[\s*(?:system\.)?io\.(?:fileinfo|streamreader|filestream|binaryreader)\s*\]\s*(['"])([^'"]*)\1/gi;
const DOTNET_FILE_NEW_OBJECT = /new-object\s+(?:-typename\s+)?(?:system\.)?io\.(?:streamreader|filestream|fileinfo|binaryreader)\b[^;|\n]*?(['"])([^'"]*)\1/gi;
// An interpreter's read call with a quoted path as its first argument, and the quoted mode after it (open('.env', 'w')).
const CODE_READ_CALL = /\b(?:open|openSync|fopen|file|read|readFile|readFileSync|readTextFile|readTextFileSync|readlines|createReadStream|read_text|read_bytes|file_get_contents|loadEnvFile|dotenv_values|load_dotenv)\s*\(\s*(?:(?:file|path|filename|dotenv_path)\s*=\s*)?[rRbBuU]{0,2}(['"`])([^'"`]+)\1(?:\s*,\s*(?:mode\s*=\s*)?(['"`])([^'"`]*)\3)?/g;
// Path('.env').read_text() and .open()
const CODE_PATH_READ = /\bPath\s*\(\s*[rRbBuU]{0,2}(['"`])([^'"`]+)\1\s*\)\s*\.\s*(?:read_text|read_bytes|open)\b/g;
// The dotenv loaders called with no path read .env: process.loadEnvFile(), load_dotenv(), dotenv_values(),
// require('dotenv').config()
const CODE_DEFAULT_ENV_READ = /\b(?:loadEnvFile|load_dotenv|dotenv_values)\s*\(\s*\)|dotenv['"`)]*\s*\.\s*config\s*\(\s*\)/;
// a mode that only writes, appends or creates: w, a, x (with b or t)
const CODE_WRITE_MODE = /^[wax][bt]?$/;
// Safe commands that print the names, paths or items of what they name, one list for the secret and the guard checks:
// a name they hand on (into a pipe, a $( ), a variable, a file, an outer command or a method call on the item) reaches
// a reader or a writer all the same (ls .env | xargs cat, gc (gi .env), du -a <guard folder> | xargs rm).
const NAME_PRINTERS = new Set(['ls', 'dir', 'get-childitem', 'gci', 'get-item', 'gi', 'find', 'fd', 'eza', 'tree', 'stat',
  'du', 'file', 'realpath', 'readlink', 'resolve-path', 'rvpa', 'convert-path', 'cvpa', 'cygpath', 'dirname', 'basename',
  'split-path', 'join-path']);
// Name printers that list a folder: with a show-hidden flag (or in PowerShell, whose listing shows dot names) the
// names of the secret files in it are printed too (ls -A | xargs cat).
const FOLDER_LISTERS = new Set(['ls', 'dir', 'eza', 'get-childitem', 'gci']);
const POWERSHELL_HIDDEN_FLAG = /^-(?:fo|for|forc|force|h|hi|hid|hidd|hidde|hidden)(?::\S*)?$/i;
// Commands that pass names on or only count, sort or show them: a name printer's output that reaches only these is
// never used as a path (ls .env | head, Get-ChildItem .env | Select-Object Length); grep and rg only without paths.
const NAME_ONLY_FILTERS = new Set(['head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'grep', 'rg', 'tee', 'tee-object',
  'select-object', 'select', 'measure-object', 'measure', 'where-object', 'where', '?', 'sort-object', 'out-string',
  'format-table', 'format-list', 'format-wide', 'format-custom', 'ft', 'fl', 'fw']);
// PowerShell keywords whose ( ) is a condition, not an argument of a command: if ((Get-Item .env).Length -gt 0)
const POWERSHELL_CONDITION_KEYWORDS = new Set(['if', 'elseif', 'while', 'until', 'switch', 'foreach', 'for']);
// git subcommands that show or store a file's contents (git diff .env, git grep x -- .env, git blame .env, and
// git add -f .env or git update-index --add .env, whose staged copy git diff --cached shows; git format-patch writes
// the changes to a file)
const GIT_SECRET_READ_SUBCOMMANDS = new Set(['grep', 'blame', 'diff', 'cat-file', 'archive', 'mv', 'add', 'stage',
  'hash-object', 'update-index', 'format-patch']);
// git log -p -- .env and git log -L1,2:.env show the file's changes; git log --oneline -- .env only its commits
// (git diff-tree, diff-index and diff-files likewise print a patch only with a patch flag)
const GIT_PATCH_LOG_SUBCOMMANDS = new Set(['log', 'reflog', 'whatchanged', 'diff-tree', 'diff-index', 'diff-files']);
const GIT_PATCH_FLAG = /^(?:-p|-u|--patch(?:-with-(?:stat|raw))?|-U\d*|--unified(?:=.*)?|--word-diff(?:=.*)?|--color-words(?:=.*)?|--cc|-c|-L.*)$/;
// git show prints a commit's patch unless one of these leaves it out (git show --stat HEAD -- .env)
const GIT_NO_PATCH_FLAG = /^(?:-s|--no-patch|--stat(?:=.*)?|--numstat|--shortstat|--name-only|--name-status|--summary|--raw|--dirstat(?:=.*)?|--compact-summary)$/;
// The short flags of a search that take a value (alone, or as the last letter of a group like -nm 1).
const SEARCH_VALUE_LETTERS = { rg: 'efgtTmMCABjdrE', grep: 'efmABCdD' };
const GREP_LONG_VALUE_FLAGS = new Set(['--regexp', '--file', '--max-count', '--after-context', '--before-context',
  '--context', '--include', '--exclude', '--exclude-dir', '--exclude-from', '--label', '--devices', '--directories',
  '--binary-files', '--group-separator']);
// grep's flags that take a value, from the two lists above (-e and --regexp give the pattern instead)
const GREP_SHORT_VALUE_FLAGS = [...SEARCH_VALUE_LETTERS.grep].filter(letter => letter !== 'e').map(letter => `-${letter}`);
const GREP_VALUE_FLAGS = new Set([...GREP_SHORT_VALUE_FLAGS, ...[...GREP_LONG_VALUE_FLAGS].filter(flag => flag !== '--regexp')]);
const GREP_SYNTAX = {
  valueFlags: GREP_VALUE_FLAGS,
  patternFlags: new Set(['-e', '--regexp']),
  fileFlags: new Set(['-f', '--file']),
};
const AWK_SYNTAX = {
  valueFlags: new Set(['-f', '-v', '-F', '--file', '--assign', '--field-separator']),
  patternFlags: new Set(),
  fileFlags: new Set(['-f', '--file']),
};
// rg's flags that choose which files it reads (checkSecretFilesSearched hands them to rg --files): alone, with a value,
// and the letters of a short group (-u, -uu and -. show hidden and ignored files, -L follows links; -g, -t, -T, -d)
const RG_SELECTION_FLAGS = new Set(['--hidden', '--no-hidden', '--unrestricted', '--follow', '--no-follow', '--no-ignore',
  '--ignore', '--no-ignore-vcs', '--no-ignore-dot', '--no-ignore-parent', '--no-ignore-global', '--no-ignore-exclude',
  '--no-ignore-files', '--glob-case-insensitive', '--one-file-system']);
const RG_SELECTION_VALUE_FLAGS = new Set(['-g', '-t', '-T', '-d', '--glob', '--iglob', '--type', '--type-not',
  '--max-depth', '--type-add', '--ignore-file']);
const RG_SELECTION_LETTERS = new Map([['u', '-u'], ['.', '--hidden'], ['L', '-L']]);
const RG_SELECTION_VALUE_LETTERS = 'gtTd';
// rg runs that read no file contents
const RG_NO_SEARCH_FLAGS = new Set(['--files', '--type-list', '--version', '-V', '--help', '-h']);
// the listing of an rg search's files gets up to 5 s and leaves 1 s of the hook's time for the rest of the checks
const SEARCH_LISTING_MAX_MS = 5000;
const SEARCH_LISTING_RESERVE_MS = 1000;
// lines of a file listing scanned between two looks at the clock
const SEARCH_LISTING_CHECK_INTERVAL = 2000;
// How rg, grep, sed, awk and jq take their pattern, script or filter (see secretReadCandidates).
const PATTERN_FIRST_COMMANDS = new Map([
  ['rg', { valueFlags: RG_VALUE_FLAGS, patternFlags: new Set(['-e', '--regexp']), fileFlags: new Set(['-f', '--file']) }],
  ['grep', GREP_SYNTAX],
  ['egrep', GREP_SYNTAX],
  ['fgrep', GREP_SYNTAX],
  ['sed', { valueFlags: new Set(['-f', '-l', '--file', '--line-length']), patternFlags: new Set(['-e', '--expression']),
    fileFlags: new Set(['-f', '--file']) }],
  ['awk', AWK_SYNTAX],
  ['gawk', AWK_SYNTAX],
  // jq's first positional is the filter (jq '.env' settings.json reads settings.json, not .env)
  ['jq', { valueFlags: new Set(['-f', '--from-file', '-L', '--indent']), patternFlags: new Set(),
    fileFlags: new Set(['-f', '--from-file']) }],
  ['yq', { valueFlags: new Set(['-f', '--from-file', '-I', '--indent', '-o', '--output-format', '-p', '--input-format']),
    patternFlags: new Set(), fileFlags: new Set(['--from-file']) }],
]);
// A browser test run needs both of these pointed at <temp>/browser-profiles, by an assignment before it.
const PROFILE_VARIABLES = ['TEMP', 'TMP'];
const PROFILE_FOLDER = /browser-profiles/i;
// NAME=value (bash, env, export, cmd's set) and PowerShell's $env:NAME=value as one word
const VARIABLE_ASSIGNMENT = /^(?:\$env:)?([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/i;
const POWERSHELL_ENV_TARGET = /^\$env:([A-Za-z_][A-Za-z0-9_]*)$/i;
// Commands whose NAME=value arguments set variables for the rest of the command line
const EXPORT_COMMANDS = new Set(['export', 'declare', 'typeset']);
// Settings "ask" rules prompt even in bypassPermissions mode, so these confirmations live here instead.
const MODE_WITHOUT_CONFIRMATIONS = 'bypassPermissions';
// Plan mode is read-only, so a confirmation there is a refusal (until the plan is approved).
const READ_ONLY_MODE = 'plan';
const PYTHON_COMMANDS = new Set(['python', 'python3', 'py']);
// Git Bash turns a plain /tmp/x argument into a Windows path, but not one inside the code string of node -e,
// python -c or pwsh -Command: there the program resolves it to C:\tmp\x. The path must follow some character (a
// quote, a space, a paren: a word that starts with it is a plain argument) and end the name /tmp (/tmp/, '/tmp'):
// prose such as "the /tmp path" stays allowed.
const NODE_CODE_FLAGS = new Set(['-e', '-p', '-pe', '--eval', '--print']);
// python options whose value is the next word
const PYTHON_VALUE_OPTIONS = new Set(['-W', '-X']);
const GIT_BASH_TMP_PATH = /[^\w.:/\\$~-]\/tmp(?=\/|['"`)]|$)/;
// In PowerShell code a statement or pipeline also ends a path: Get-ChildItem /tmp; ... or /tmp | ...
const GIT_BASH_TMP_PATH_PWSH = /[^\w.:/\\$~-]\/tmp(?=[\/'"`)]|\s*[;|,]|\s*$)/;
// PowerShell list commands (Get-ChildItem and its gci, dir and ls aliases) whose -Recurse walks the tree like fd.
const POWERSHELL_LIST_COMMANDS = new Set(['get-childitem', 'gci', 'dir', 'ls']);
// -Depth implies -Recurse; -de is its shortest unambiguous prefix (-di is -Directory)
const DEPTH_MIN_LENGTH = 3;
// ls --rec is the shortest prefix GNU ls takes for --recursive (--re could be --reverse)
const LS_RECURSIVE_MIN_LENGTH = 5;
const STOP_PROCESS_COMMANDS = new Set(['stop-process', 'spps', 'kill']);
// ps is Get-Process only in PowerShell; in bash it lists every process.
const GET_PROCESS_COMMANDS = new Set(['get-process', 'gps']);
// Commands that pick processes by name (or list them all) for a kill to read their PIDs from.
const PROCESS_LOOKUP_COMMANDS = new Set(['pgrep', 'pidof', 'ps', 'tasklist']);
// The filters that pick a bash ps or tasklist listing's lines by name: ps -W | grep node, tasklist | findstr node.
const PROCESS_FILTER_COMMANDS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'awk', 'gawk', 'sed', 'findstr', 'select-string',
  'sls', 'where-object', '?', 'where']);
// Get-CimInstance and Get-WmiObject list processes, by name or command line, with the Win32_Process class.
const CIM_QUERY_COMMANDS = new Set(['get-ciminstance', 'gcim', 'get-wmiobject', 'gwmi']);
const PROCESS_CLASS = /win32_process\b/i;
// The .NET calls that list processes by name or all of them: [Diagnostics.Process]::GetProcessesByName('node').
const PROCESS_LIST_CALL = /::getprocesses(?:byname)?\s*\(/i;
// The lookups inside a quoted substitution such as kill "$(pgrep node)".
const PROCESS_LOOKUP_TEXT = /(^|[\s;&|(`])(pgrep|pidof|ps|tasklist|get-process|gps)(?=[\s;&|)`]|$)|::getprocesses(?:byname)?\s*\(|win32_process\b/i;
// The .Kill() method of a process object ((Get-Process node).Kill()) and .Terminate() of a WMI one.
const KILL_METHOD = /\.(?:kill|terminate)\(/i;
// Invoke-CimMethod -MethodName Terminate and Invoke-WmiMethod -Name Terminate end the processes they are given.
const CIM_METHOD_COMMANDS = new Set(['invoke-cimmethod', 'icim', 'invoke-wmimethod', 'iwmi']);
// wmic process where <filter> delete (or call terminate) ends what the filter picks; only processid=<n> is one PID.
const WMIC_STOP = /(?:^|\s)(?:delete|call\s+terminate)(?:\s|$)/i;
const WMIC_PID_FILTER = /^where\s+["'(]*\s*processid\s*=\s*\d+\s*["')]*\s+(?:delete|call\s+terminate)\b/i;
const TASKKILL_NAME_FLAGS = new Set(['/im', '//im', '-im']);
// taskkill /PID <n> stops one exact process.
const TASKKILL_PID_FLAGS = new Set(['/pid', '//pid', '-pid']);
// taskkill /FI "<filter>" picks by name, window title, user and so on; only "PID eq <n>" is one exact PID.
const TASKKILL_FILTER_FLAGS = new Set(['/fi', '//fi', '-fi']);
const TASKKILL_PID_FILTER = /^pid\s+eq\s+\d+$/i;
// bash kill: -s and -n take the signal
const KILL_VALUE_FLAGS = new Set(['-s', '-n']);
const BARE_REPO_ENTRIES = ['HEAD', 'objects', 'refs'];
// Folders that hold global config or programs: a shell write outside temp never goes there (isProtectedFolder).
const PROTECTED_FOLDER_VARIABLES = ['APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'SystemRoot'];
// Stop-Process switches: they take no value, so the word after one is a target.
const POWERSHELL_STOP_SWITCHES = ['-force', '-passthru', '-whatif', '-confirm', '-verbose', '-debug'];
// a PID, a comma list of PIDs, a variable ($pid, $process.Id) or a bash job spec (%1)
const PROCESS_ID = /^(\d+,?)+$|^[$%]/;
// Only numeric PIDs (a comma list included): a kill whose targets are all numbers is a literal, safe kill.
const NUMERIC_PIDS = /^(\d+,?)+$/;
// ForEach-Object (and its % and foreach aliases): `Get-Process node | % Kill` calls .Kill() on each process.
const FOREACH_COMMANDS = new Set(['foreach-object', 'foreach', '%']);
// A word only known at run time: a variable or a bash $( ) kept in its word, a PowerShell array @( ), splat @name or
// hashtable @{ } (git @{a='stash'}.a runs git stash).
const COMPUTED_WORD = /^(\$|@[\w({]|`)/;
// PowerShell's splat of a variable as a whole word: @params
const POWERSHELL_SPLAT = /^@([A-Za-z_]\w*)$/;
// a variable or $( ) inside a word ("pu$('sh')", pu$x): a policy word holding one is computed too
const EMBEDDED_EXPANSION = /\$[\w{(]/;
// cmd's variables %NAME% (and %NAME:~0,3%) and, with delayed expansion, !NAME!: at the start of a word and inside one
const CMD_COMPUTED_WORD = /^(?:%[A-Za-z_][^%\s]*%|![A-Za-z_][^!\s]*!)/;
const CMD_EMBEDDED_EXPANSION = /%[A-Za-z_][^%\s]*%|![A-Za-z_][^!\s]*!/;
// $@, $*, ${a[@]} and ${a[*]}: a list of words of unknown length (the command name and as many words as it holds)
const WORD_LIST_EXPANSION = /\$(?:[@*]|\{[^}]*\[[@*]\]\})/;
// The word that stands for what xargs reads from an input the hook cannot see.
const XARGS_INPUT_WORD = '$(xargs input)';
// A PowerShell $( ) or ( ) right after a command's last word is that command's next word.
const GROUP_OPENERS = new Set(['$(', '(', '@(']);
// Variables of the system and the shell itself that the hook leaves as written in a command's words (the path checks
// read them): they are no text a command of the same line computed.
const READABLE_VARIABLES = new Set(['home', 'userprofile', 'temp', 'tmp', 'tmpdir', 'pwd', 'oldpwd', 'user', 'username',
  'path', 'shell', 'hostname', 'computername', 'appdata', 'localappdata', 'programdata', 'programfiles', 'systemroot',
  'windir', 'os', 'random', 'seconds', 'lineno', 'ppid', 'bashpid', 'uid', 'euid', '$', '?', '!', '#', 'true', 'false',
  'null', 'pshome', 'psscriptroot', 'homedrive', 'homepath']);
const DEFAULT_IFS = ' \t\n';
const DEFAULT_IFS_SPLIT = /[ \t\n]+/;
// node flags that take the next word as their value (NODE_CODE_FLAGS run code instead of a script)
const NODE_VALUE_FLAGS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '-C',
  '--conditions', '--input-type', '--title']);
// IFS=: a pattern that matches nothing
const NO_SPLIT = /(?!)/;
// the operators before a statement that still run it whatever came before (a group closing, ;, a new line), and the
// first operator after one that runs it in a pipe or in the background
const SURE_RUN_OPERATORS = new Set([';', '\n', ')', '}']);
const RUNS_APART_OPERATORS = new Set(['|', '|&', '&']);
// PowerShell commands that set variables by name
const POWERSHELL_VARIABLE_COMMANDS = new Set(['set-variable', 'sv', 'new-variable', 'nv', 'clear-variable', 'clv',
  'remove-variable', 'rv', 'get-variable', 'gv']);
// the variable: drive, [ref], the PSVariable API and .Value = (on what Get-Variable returns) set PowerShell variables
// too
const POWERSHELL_VARIABLE_WRITE = /variable:|\[ref\]|psvariable|\.value\s*=(?!=)/i;
// $h = $HOME: the home folder, as an unquoted ~ stands for it
const POWERSHELL_HOME_VARIABLE = /^\$(?:home|env:userprofile|env:home)$/i;
// a $( ) whose only command prints shell set-up (eval "$(ssh-agent -s)", eval $(opam env)): eval runs that set-up
// (one line: a line break would start another command)
// (a bare ssh-agent prints the set-up for the shell it runs in)
const ENV_SETUP_BODY = /^(?:ssh-agent(?:\.exe)?(?:[ \t]+-[sc])?|(?:mise[ \t]+(?:activate|env)|direnv[ \t]+(?:hook|export)|fnm[ \t]+env|opam[ \t]+env|brew[ \t]+shellenv)(?:[ \t]+[\w.=-]+)*)$/;
// a line that defines a function or alias named like one of those tools runs its own text instead (PowerShell too:
// function Mise { }, Set-Alias mise x, ${function:mise} = { })
const ENV_SETUP_TOOL_DEFINITION = /(?:^|[^\w.-])(?:ssh-agent|mise|direnv|fnm|opam|brew)(?:\.exe)?\s*\(\s*\)|\b(?:function|alias|set-alias|new-alias|sal|nal)\s+(?:-name\s+)?['"]?(?:ssh-agent|mise|direnv|fnm|opam|brew)(?![\w.-])|function:(?:ssh-agent|mise|direnv|fnm|opam|brew)(?![\w.-])/i;
// mise activate pwsh, fnm env --shell powershell: the word that makes a set-up tool print PowerShell
const POWERSHELL_SHELL_WORDS = new Set(['pwsh', 'powershell']);
// The most values of for-loop variables one word or command text is checked with, one by one.
const MAX_LOOP_VALUES = 16;
// bash commands that set variables from NAME=value arguments, and those that set them from input or a list
const DECLARE_COMMANDS = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
const VARIABLE_READ_COMMANDS = new Set(['read', 'mapfile', 'readarray']);
const ALIAS_COMMANDS = new Set(['set-alias', 'sal', 'new-alias', 'nal']);
// Set-Alias/New-Alias parameters other than -Value that take a value
const ALIAS_VALUE_PARAMETERS = ['-name', '-description', '-option', '-scope'];
const DOTNET_STATIC_DELETE = /\[\s*(system\.)?io\.(file|directory|fileinfo|directoryinfo)\s*\]\s*::\s*delete\s*\(/i;
const DOTNET_DELETE_METHOD = /\.delete\s*\(/i;
// [Diagnostics.Process]::Start(<file>, <arguments>) and [scriptblock]::Create(<text>) as the lexer leaves them in a
// word (quotes and the closing parenthesis gone); group 1 is the text after the opening parenthesis.
const DOTNET_RUN_CALL = /^\[\s*(?:system\.)?(?:diagnostics\.process|scriptblock|management\.automation\.scriptblock)\s*\]::(?:start|create)\((.*)$/i;
// $ExecutionContext.InvokeCommand.InvokeScript(<text>) and .NewScriptBlock(<text>) run or build a script from text.
const DOTNET_SCRIPT_CALL = /\.(?:invokescript|newscriptblock)\((.*)$/i;
// A PowerShell call operator (& or .) before a variable, $( ) or ( ), read on the text with quoted parts blanked;
// group 2 is the operator, group 3 the start of the target.
const COMPUTED_CALL = /(^|[\s;|{(])([&.])[ \t]*(\$\(|\(|\$)/g;
// $g, ${g}, $env:TOOL, $tool.Path
const POWERSHELL_VARIABLE = /^\$(\{[^}]*\}|[\w:]+)(\.\w+)*/;
const STATEMENT_END = /[;|\n})]|&&/;
// Commands that read a file's contents: kill $(cat x.pid) and Stop-Process -Id (Get-Content x.pid) read a PID file.
const FILE_READ_COMMANDS = new Set(['cat', 'get-content', 'gc', 'type', 'more']);
// The PowerShell cmdlets (and their aliases) whose -Exclude leaves files out; a native program gets -Exclude as a word.
const EXCLUDE_COMMANDS = new Set(['get-content', 'gc', 'cat', 'type', 'copy-item', 'copy', 'cp', 'cpi', 'move-item', 'move',
  'mv', 'mi', 'get-childitem', 'gci', 'dir', 'ls', 'remove-item', 'rm', 'del', 'ri', 'erase', 'rd', 'rmdir', 'get-item', 'gi',
  'clear-content', 'clc', 'set-content', 'sc', 'add-content', 'ac', 'clear-item', 'cli', 'set-item', 'si', 'invoke-item', 'ii',
  'get-itemproperty', 'gp', 'test-path']);
const SUBSTITUTION_TEXT = /\$\(|`/;

// The watch flag as a whole argument word, quoted or not (--watch=false stays allowed, as below).
const WATCH_WORD = /^--watch(all|-path)?$|^--watch(all|-path)?=(?!false$)/i;
// --headed, --ui and --ui=<value> open a test runner's browser or UI
const INTERACTIVE_TEST_FLAG = /^--(headed|ui)(=|$)/;
// Commands whose arguments are search patterns, text or messages: a quoted "--watch" there is no watch mode.
const TEXT_ARGUMENT_COMMANDS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'git', 'echo', 'printf', 'sed', 'awk', 'gawk',
  'ast-grep', 'sg', 'fd', 'write-output', 'write-host']);
// Searches whose first positional (or -e value) is a pattern, not a path (checkForeignRoots).
const SEARCH_COMMANDS = new Set(['rg', 'grep', 'egrep', 'fgrep']);
// rg modes without a pattern: every positional is a path.
const SEARCH_WITHOUT_PATTERN = new Set(['--files', '--type-list']);
// Flags whose value is text (a message, a search, a title, a code pattern), never a path: the value word follows, or
// is glued on (-mtext, --grep=text). git also takes -m as the last letter of a group (-am "text").
const TEXT_VALUE_FLAGS = new Map([
  ['git', { separate: new Set(['-m', '--message', '--grep', '-S', '-G', '--author', '--committer']),
    glued: /^(?:-[a-z]*m.|--message=|--grep=|-S.|-G.|--author=|--committer=)/, group: /^-[^-mFCctSu]*m$/ }],
  ['gh', { separate: new Set(['-t', '--title', '-b', '--body', '--subject']), glued: /^(?:--title=|--body=|--subject=)/ }],
  ['ast-grep', { separate: new Set(['-p', '--pattern', '-r', '--rewrite']), glued: /^(?:--pattern=|--rewrite=)/ }],
  ['sg', { separate: new Set(['-p', '--pattern', '-r', '--rewrite']), glued: /^(?:--pattern=|--rewrite=)/ }],
]);
// PowerShell commands that write the text they are given, and the parameter that takes it
const CONTENT_VALUE_PARAMS = new Map([['set-content', '-value'], ['add-content', '-value'], ['out-file', '-inputobject']]);
// their parameters that take no value
const CONTENT_SWITCHES = ['-force', '-nonewline', '-passthru', '-whatif', '-confirm', '-asbytestream', '-noclobber', '-append',
  '-verbose', '-debug'];
// Programs that run a heredoc or here-string as code: its text is searched for another client's folders.
const CODE_INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'deno', 'bun', 'ruby', 'perl', 'php', 'pwsh',
  'powershell', 'tsx', 'ts-node']);
// Commands that change the working directory, and those that run in the folder of their -C value.
const DIRECTORY_COMMANDS = new Set(['cd', 'chdir', 'set-location', 'sl', 'pushd', 'push-location']);
const DIRECTORY_FLAG_COMMANDS = new Set(['git', 'tar', 'make']);
// The links that start a command inside an unquoted $( ) or <( ) group.
const SUBSTITUTION_OPENERS = new Set(['$(', '<(']);
// The links between the commands of one PowerShell expression split at its parentheses, and the longest text such a
// chain is followed for (a path expression is short; a long chain is a script).
const GROUP_LINKS = new Set(['(', ')']);
const MAX_CONCATENATION = 4096;
// How much of a word naming another client's folder the refusal quotes (a code string can be long).
const FOREIGN_WORD_SHOWN = 120;
// git flags whose value is the next word (a message, file, author, ...): -m "-n is blocked" is no -n.
const GIT_MESSAGE_VALUE_FLAGS = new Set(['-m', '--message', '-F', '--file', '-C', '-c', '--reuse-message',
  '--reedit-message', '--author', '--date', '--template', '-t', '--fixup', '--squash', '--trailer', '--cleanup']);

// "Anywhere" rules: tested on the command text with quoted parts blanked out. Get-ChildItem -Recurse, Select-String,
// --no-verify, dotnet watch and the interactive test UI are checked per command (checkCommand), so a search
// pattern, an echo or a name such as sls-app stays text; a followed log is caught anywhere, since ssh host tail -f
// and docker exec c tail -f follow one through another command.
const ANYWHERE_RULES = [
  // following a log polls it until the call's timeout: one bounded read, or the run's own completion notice. A Monitor
  // call (monitorAllowed) streams the lines it follows as events and is killed at its own timeout.
  { pattern: /\btail\b[^\n;|&]*\s(?:-(?!fo)[a-eg-zA-EG-Z]*[fF][a-zA-Z]?(?![\w-])|--follow\b)|\b(?:get-content|gc|cat|type)\b[^\n;|&]*\s-wait\b/i,
    rule: 'following a log never ends and polls until the timeout', use: `tail -n 20 <log> once, or ${lib.client.waitHint}`,
    monitorAllowed: true },
];

// A wait loop (until/while … sleep, PowerShell while/do/for(;;) … Start-Sleep) started detached from the call outlives
// its caller when the text it waits for never comes (a run that never started, a deleted log). Checked on the raw
// command, so a loop inside bash -c '…' or a Start-Job { } block counts too. Each loop is judged by its own text and
// the statements that enclose it, found in single passes (a long command must not cost the hook its time budget).
// A for/foreach/ForEach-Object/% { } over a list (group 1 or 2) ends by itself: only a foreground one is refused (it
// polls all the same).
const WAIT_LOOP_START = /\b(?:until|while)\b|\bdo\s*\{|\bfor\s*\(\(?\s*;\s*;\s*\)\)?|\b(for(?:each(?:-object)?)?)\b|(?<![\w$%])(%)(?=\s*\{)/gi;
const WAIT_WORD = /\b(?:start-)?sleep\b|\bping(?:\.exe)?\s+-n\b|\bwait-event\b|\btimeout(?:\.exe)?\s+\/t\b/i;
// Where a statement starts, and the commands that wait: one copy in waitloop.js, shared with the sweep.
const STATEMENT_START = waitloop.STATEMENT_START;
const WAIT_STATEMENT = new RegExp(`${STATEMENT_START}(?:${waitloop.WAIT_COMMANDS})`, 'i');
// do and done as keywords start a statement (a path such as /tmp/x/done is no loop end)
const POSIX_LOOP_KEYWORD = /(?:^|[;&|\n])\s*(do|done)\b/gi;
const POWERSHELL_CONDITION_OPENER = /^\s*\(/;
const POWERSHELL_BODY_OPENER = /^\s*\{/;
const POWERSHELL_TAIL_CONDITION = /^\s*(?:while|until)\s*\(/i;
const POWERSHELL_TAIL_SPAN = 64;
const MAX_WAIT_LOOPS = 64;
// for NAME in WORDS; do (bash), foreach ($x in LIST) { (PowerShell), 1..5 | ForEach-Object { (the range before the pipe)
const POSIX_FOR_LIST = /^\s+\w+\s+in\s+([^;\n]*?)\s*(?:;|\n)\s*do\b/i;
const POWERSHELL_FOREACH_LIST = /^\s*\(\s*\$\w+\s+in\s+([^()$]*?)\s*\)\s*\{/i;
const PIPED_RANGE = /(-?\d+\.\.-?\d+)\s*\|\s*$/;
const RANGE_ITEM = /^\{?(-?\d+)\.\.(-?\d+)\}?$/;
// one literal word of a list: a name, a number, a path, a quoted text without a substitution
const PLAIN_ITEM = /^(?:[\w.:/@%+=~-]+|'[^']*'|"[^"$`]*")$/;
const RETRY_EXIT = /\bbreak\b/i;
// ForEach-Object -Process { } and its other parameters before or between the script blocks
const FOREACH_OBJECT_WORD = /^(?:foreach-object|%)$/i;
const FOREACH_PARAMETER = /^\s+-(?:process|parallel|begin|end|throttlelimit|timeoutseconds|asjob)(?::?\s*\d+)?(?=\s)/i;
const FOREACH_NEXT_BLOCK = /^\s+-(?:process|begin|end)(?=\s*\{)/i;
// cmd: for /l %i in (1,1,100) do timeout /t 5
const CMD_FOR_HEADER = /^\s+(?:\/[a-z]\s+)?%%?\w+\s+in\s*\(/i;
const CMD_FOR_BODY_END = /[\n"']/;
// name() { ... } and function name { ... }: group 1 or 2 is the name, the match ends at the {
const SLEEP_FUNCTION_DEFINITION = /(?:^|[;&|\n({])\s*(?:function\s+([\w-]+)\s*(?:\(\s*\))?|([\w-]+)\s*\(\s*\))\s*\{/gi;
const MAX_FUNCTIONS = 16;
const FOREGROUND_WAIT_RULE = 'a sleep-based wait loop or long sleep polls instead of waiting for the job';
// this client's way to wait for a job (client.json waitHint, from its phrases.json wait-hint slot)
const FOREGROUND_WAIT_USE = lib.client.waitHint;
// a loop also polls a log or a server: only a loop that names a request tool gets the curl advice
const LOOP_WAIT_USE = `${FOREGROUND_WAIT_USE}; read its log once with tail -n 20`;
const SERVER_WAIT_USE = '; wait for a server with one curl --retry 30 --retry-delay 2 --retry-connrefused';
const REQUEST_TOOL = /\b(?:curl|wget|invoke-webrequest|iwr)\b/i;
// Sleeps adding up to more than this, outside the background, are a wait too (sleep 119; tail log).
const MAX_FOREGROUND_SLEEP_SECONDS = 30;
// sleep 90, Start-Sleep -Seconds 90, Start-Sleep -Milliseconds 90000 (group 1 = the parameter), timeout /t 90 (group 4),
// ping -n 91 (group 5, one second per echo after the first).
const SLEEP_STATEMENT = new RegExp(`${STATEMENT_START}(?:(?:start-)?sleep\\s+(?:-(s[a-z]*|m[a-z]*)\\s+)?(\\d+(?:\\.\\d+)?)([smhd]?)(?![\\w.])`
  + `|timeout(?:\\.exe)?\\s+\\/t\\s+(\\d+)|ping(?:\\.exe)?\\s+-n\\s+(\\d+))`, 'gi');
const SLEEP_BRACE_GROUP = new RegExp(`${STATEMENT_START}sleep\\s+[^;&|\\n]*\\{`, 'i');
const SLEEP_UNIT_SECONDS = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };
// one operand of GNU sleep: a number (1.5, .5, 1e3, +900, 0x400) or inf/infinity, with an optional unit
const SLEEP_OPERAND = /^\+?(0x[0-9a-f]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?)([smhd]?)$/i;
// [Threading.Thread]::Sleep(600000): the lexer keeps the call and its first argument in one word
const THREAD_SLEEP_CALL = new RegExp(`^${waitloop.THREAD_SLEEP_CALL_START}(.*)$`, 'i');
const PROCESS_START_INFO_NEW = /^\[\s*(?:system\.)?diagnostics\.processstartinfo\s*\]::new\((.*)$/i;
const PROCESS_START_INFO_TYPE = /^(?:system\.)?diagnostics\.processstartinfo$/i;
const MILLISECONDS_PER_SECOND = 1000;
// Detached: a job or process start in a statement that encloses the loop, or a lone & ending the loop's statement.
const DETACH_WORD = /\b(?:nohup|setsid|start-job|start-threadjob|start-process)\b/i;
// sticky: tried at one position of the text, without copying it
const REDIRECTION = /\d*(?:&>>?|[<>]+&?[\d-]*)/y;
// What bounds a loop: a timeout command in a statement that encloses it, or in the loop's own text a deadline or a
// counter compare.
const TIMEOUT_PREFIX = /(?:^|[\s(])timeout(?:\.exe)?\s+(?:--?\w[\w-]*(?:=\S+|\s+[A-Z]+\b|\s+\d[\w.]*)?\s+)*\d+(?:\.\d+)?[smhd]?\s/i;
const LOOP_BOUND = /get-date|stopwatch|\$deadline\b|\[datetime\]|\s-(?:lt|le|gt|ge)\s+["']?[$\w]|\(\((?:[^()]|\([^()]*\))*[<>]=?\s*[$\w]/i;
// A while/until/for keyword starts a statement (git log --grep=while is text); the look-behind, taken before the
// keyword's leading blanks, is short.
const STATEMENT_START_BEFORE = /(?:[;&|\n({!'"`]|\b(?:do|then|else|time))\s*$/;
const STATEMENT_LOOK_BEHIND = 32;
// Shell block keywords at a statement start: an opener adds a level, fi/done/esac close one.
const BLOCK_KEYWORD = /(?:^|[;&|\n(]|\b(?:then|do|else|elif|time))\s*(if|for|while|until|case|select|fi|done|esac)\b/gi;
const BLOCK_CLOSERS = new Set(['fi', 'done', 'esac']);
const BLOCK_OPENER_WORDS = new Set(['if', 'for', 'while', 'until', 'case', 'select']);
// words that may stand before the keyword that opens a block ( do if x; ... )
const BLOCK_PREFIX_WORDS = new Set(['do', 'then', 'else', 'elif', 'time', '!']);
// Quotes are levels too: bash -c '…' and pwsh -Command "…" hold a nested script.
const GROUP_CLOSERS = { '(': ')', '{': '}', "'": "'", '"': '"' };
const STATEMENT_SEPARATORS = new Set([';', '\n', '|', '&']);

function isQuote(char) {
  return char === "'" || char === '"';
}

// Opening bracket index -> closing bracket index, quotes ignored.
function matchingBrackets(text) {
  const closers = new Map();
  const open = [];
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '(' || char === '{') open.push(index);
    else if ((char === ')' || char === '}') && open.length > 0) closers.set(open.pop(), index);
  }
  return closers;
}

// Whether the character at `index` opens a group inside the group closed by `closer`: no quote opens inside a quote,
// and inside double quotes only $( and ${ open a bracket ("(" is text).
function opensGroup(text, index, closer) {
  const char = text[index];
  if (!GROUP_CLOSERS[char]) return false;
  if (isQuote(char)) return !isQuote(closer);
  return closer !== '"' || text[index - 1] === '$';
}

// A # that opens a comment: at the start, or after white space, a separator or an opening bracket ($# and ${#x} are
// no comments).
function startsComment(text, index) {
  return text[index] === '#' && (index === 0 || /[\s;&|(]/.test(text[index - 1]));
}

// The index of the line break that ends the line holding `index`, or the text's length.
function lineEnd(text, index) {
  const lineBreak = text.indexOf('\n', index);
  return lineBreak === -1 ? text.length : lineBreak;
}

function startsStatement(text, index) {
  let position = index;
  while (position > 0 && (text[position - 1] === ' ' || text[position - 1] === '\t')) position--;
  if (position === 0) return true;
  return STATEMENT_START_BEFORE.test(text.slice(Math.max(0, position - STATEMENT_LOOK_BEHIND), position));
}

// The index after the first fi/done/esac from `from` on that closes a block opened before `from` (the loop sits in
// that block, which a & after it may send to the background), or -1 when none does.
function enclosingBlockEnd(text, from) {
  let depth = 0;
  BLOCK_KEYWORD.lastIndex = from;
  for (let match = BLOCK_KEYWORD.exec(text); match; match = BLOCK_KEYWORD.exec(text)) {
    depth += BLOCK_CLOSERS.has(match[1].toLowerCase()) ? -1 : 1;
    if (depth < 0) return match.index + match[0].length;
  }
  return -1;
}

// For each loop start: `statements`, the text of every statement that encloses it, outermost first, each from its
// start to the bracket or quote that opens the next level (the last one ends at the loop); `closers`, the closing
// characters of the groups it sits in, innermost last. A loop start inside a comment gets no entry.
function enclosingStatements(text, loopStarts) {
  const wanted = new Set(loopStarts);
  const found = new Map();
  const levels = [];
  let statementStart = 0;
  for (let index = 0; index < text.length; index++) {
    if (wanted.has(index)) {
      const statements = [...levels.map(level => text.slice(level.statementStart, level.openedAt)), text.slice(statementStart, index)];
      found.set(index, { statements, closers: levels.map(level => level.closer) });
    }
    const char = text[index];
    const top = levels[levels.length - 1];
    // a comment's apostrophe opens no quote
    if (startsComment(text, index) && !isQuote(top?.closer)) index = lineEnd(text, index) - 1;
    // a backslash-escaped quote inside double quotes stays text
    else if (char === '\\' && top?.closer === '"' && isQuote(text[index + 1])) index++;
    else if (top && char === top.closer) statementStart = levels.pop().statementStart;
    else if (STATEMENT_SEPARATORS.has(char)) statementStart = index + 1;
    else if (opensGroup(text, index, top?.closer)) {
      levels.push({ statementStart, openedAt: index, closer: GROUP_CLOSERS[char] });
      statementStart = index + 1;
    }
  }
  return found;
}

// The end of a POSIX loop: the done that closes the first do from `from` on, nested loops counted; -1 when there is
// none (prose with "while" in it).
function posixLoopEnd(text, from) {
  let depth = 0;
  POSIX_LOOP_KEYWORD.lastIndex = from;
  for (let match = POSIX_LOOP_KEYWORD.exec(text); match; match = POSIX_LOOP_KEYWORD.exec(text)) {
    depth += match[1].toLowerCase() === 'do' ? 1 : -1;
    if (depth <= 0) return depth === 0 ? match.index + match[0].length : -1;
  }
  return -1;
}

// The group closer that matches the opener a pattern ends with, right after `from`; undefined when there is none.
function closerAfter(text, from, pattern, closers) {
  const opener = pattern.exec(text.slice(from, from + POWERSHELL_TAIL_SPAN));
  return opener ? closers.get(from + opener[0].length - 1) : undefined;
}

// do { } while/until ( ): ends at the condition's ); -1 for a bash do { …; } group, which is no loop.
function doLoopEnd(text, start, closers) {
  const bodyEnd = closers.get(start.matchEnd - 1);
  if (bodyEnd === undefined) return -1;
  const conditionEnd = closerAfter(text, bodyEnd + 1, POWERSHELL_TAIL_CONDITION, closers);
  return conditionEnd === undefined ? -1 : conditionEnd + 1;
}

// The end of the loop at `start`, or -1 when the text there is no loop: while/until/for with a ( ) condition and a
// { } body is a PowerShell loop ending at the body's }, anything else a POSIX loop ending at its done.
function waitLoopEnd(text, start, closers) {
  if (start.opensBlock) return doLoopEnd(text, start, closers);
  if (!startsStatement(text, start.index)) return -1;
  const cmdEnd = cmdForEnd(text, start, closers);
  if (cmdEnd !== -1) return cmdEnd;
  let conditionEnd = start.matchEnd;
  const forEachObject = FOREACH_OBJECT_WORD.test(text.slice(start.index, start.matchEnd));
  if (forEachObject) conditionEnd += forEachParametersLength(text, conditionEnd);
  if (POWERSHELL_CONDITION_OPENER.test(text.slice(conditionEnd, conditionEnd + POWERSHELL_TAIL_SPAN))) {
    const close = closerAfter(text, conditionEnd, POWERSHELL_CONDITION_OPENER, closers);
    if (close === undefined) return -1;
    conditionEnd = close + 1;
  }
  if (!POWERSHELL_BODY_OPENER.test(text.slice(conditionEnd, conditionEnd + POWERSHELL_TAIL_SPAN))) return posixLoopEnd(text, start.matchEnd);
  const bodyEnd = closerAfter(text, conditionEnd, POWERSHELL_BODY_OPENER, closers);
  if (bodyEnd === undefined) return -1;
  return forEachObject ? forEachLastBlockEnd(text, bodyEnd, closers) + 1 : bodyEnd + 1;
}

// The length of the parameters (-Process, -ThrottleLimit 4) between ForEach-Object and its first script block.
function forEachParametersLength(text, from) {
  let length = 0;
  for (let found = FOREACH_PARAMETER.exec(text.slice(from, from + POWERSHELL_TAIL_SPAN)); found;
    found = FOREACH_PARAMETER.exec(text.slice(from + length, from + length + POWERSHELL_TAIL_SPAN))) {
    length += found[0].length;
  }
  return length;
}

// ForEach-Object -Begin { } -Process { } -End { }: the closing bracket of the last script block that follows
// the one closed at `bodyEnd`.
function forEachLastBlockEnd(text, bodyEnd, closers) {
  let end = bodyEnd;
  for (let next = FOREACH_NEXT_BLOCK.exec(text.slice(end + 1, end + 1 + POWERSHELL_TAIL_SPAN)); next;
    next = FOREACH_NEXT_BLOCK.exec(text.slice(end + 1, end + 1 + POWERSHELL_TAIL_SPAN))) {
    const blockEnd = closers.get(text.indexOf('{', end + 1 + next[0].length));
    if (blockEnd === undefined) return end;
    end = blockEnd;
  }
  return end;
}

// cmd's for [/l] %i in (list) do <statement>: the statement runs to the end of the line or of the quote around it;
// -1 when the text is no such loop.
function cmdForEnd(text, start, closers) {
  const header = CMD_FOR_HEADER.exec(text.slice(start.matchEnd, start.matchEnd + POWERSHELL_TAIL_SPAN));
  if (!header) return -1;
  const listEnd = closers.get(start.matchEnd + header[0].length - 1);
  if (listEnd === undefined || !/^\s*do\b/i.test(text.slice(listEnd + 1, listEnd + 1 + POWERSHELL_TAIL_SPAN))) return -1;
  const bodyEnd = text.slice(listEnd + 1).search(CMD_FOR_BODY_END);
  return bodyEnd === -1 ? text.length : listEnd + 1 + bodyEnd;
}

// The index after a group of the scan's own that is open (closer innermost last), stepping over a \" in double
// quotes and opening the groups inside it.
function stepInsideGroup(text, index, open) {
  const char = text[index];
  const closer = open[open.length - 1];
  if (char === '\\' && closer === '"') return index + 1;
  if (char === closer) open.pop();
  else if (opensGroup(text, index, closer)) open.push(GROUP_CLOSERS[char]);
  return index;
}

// The length of a redirection (2>&1, &>, >>, <) at `index`, else 0; a digit counts only where a run of digits
// starts, so a long number is read once.
function redirectionLength(text, index) {
  const char = text[index];
  const opens = /[<>&]/.test(char) || (/\d/.test(char) && !/\d/.test(text[index - 1] || ''));
  if (!opens) return 0;
  REDIRECTION.lastIndex = index;
  const redirection = REDIRECTION.exec(text);
  return redirection ? redirection[0].length : 0;
}

// Whether the loop's statement, from the loop's end on, ends with a lone & (not &&, |&, &> or >&). It steps over
// && and || chains, pipes, redirections, comments, words and groups of its own, and goes on past a ) } or quote that
// closes a group holding the loop (`outer`, innermost last), so { …; done; } & and bash -c '…' & count. After a ; or
// line break inside such a group the loop's statement is over: the group's other statements are skipped up to its
// closer, and the statement the group belongs to goes on.
function endsDetached(text, end, outer) {
  const open = [];
  const enclosing = [...outer];
  let skippingSiblings = false;
  for (let index = end; index < text.length; index++) {
    const char = text[index];
    if (open.length > 0) {
      index = stepInsideGroup(text, index, open);
      continue;
    }
    if (startsComment(text, index)) {
      index = lineEnd(text, index) - 1;
      continue;
    }
    if (char === enclosing[enclosing.length - 1]) {
      enclosing.pop();
      skippingSiblings = false;
      continue;
    }
    // at the scan's own level any quote opens a group, even inside an enclosing quote of the other kind
    if (isQuote(char) || opensGroup(text, index, enclosing[enclosing.length - 1])) {
      open.push(GROUP_CLOSERS[char]);
      continue;
    }
    if (skippingSiblings) continue;
    const redirection = redirectionLength(text, index);
    if (redirection > 0) index += redirection - 1;
    else if ((char === '&' || char === '|') && text[index + 1] === char) index++;
    else if (char === '|' && text[index + 1] === '&') index++;
    else if (char === '&') return true;
    else if ((char === ';' || char === '\n') && enclosing.length > 0) skippingSiblings = true;
    else if (char === ';' || char === '\n') {
      // the statement is over, unless the loop sits in an if/for/while/case block that goes on: then its end
      const blockEnd = enclosingBlockEnd(text, index);
      if (blockEnd === -1) return false;
      index = blockEnd - 1;
    }
  }
  return false;
}

function waitLoopStarts(command) {
  const starts = [];
  WAIT_LOOP_START.lastIndex = 0;
  for (let match = WAIT_LOOP_START.exec(command); match && starts.length < MAX_WAIT_LOOPS; match = WAIT_LOOP_START.exec(command)) {
    starts.push({ index: match.index, matchEnd: match.index + match[0].length, opensBlock: /^do/i.test(match[0]),
      finite: match[1] !== undefined || match[2] !== undefined });
  }
  return starts;
}

// How many times a for/foreach/% loop runs, read from its header: a word list (for i in 1 2 3), a brace or .. range, a
// comma list; NaN when the list is computed ($(seq 1 100), a glob, a variable) or the header is not one of these.
function loopIterations(command, start) {
  const header = command.slice(start.matchEnd, start.matchEnd + POWERSHELL_TAIL_SPAN * 2);
  const listText = (POSIX_FOR_LIST.exec(header) || POWERSHELL_FOREACH_LIST.exec(header) || [])[1];
  if (listText !== undefined) return countListItems(listText);
  const piped = PIPED_RANGE.exec(command.slice(Math.max(0, start.index - POWERSHELL_TAIL_SPAN), start.index));
  return piped ? countListItems(piped[1]) : Number.NaN;
}

function countListItems(listText) {
  let count = 0;
  for (const item of listText.trim().split(/[\s,]+/)) {
    const range = RANGE_ITEM.exec(item);
    if (range) count += Math.abs(Number(range[2]) - Number(range[1])) + 1;
    else if (PLAIN_ITEM.test(item)) count += 1;
    else return Number.NaN;
  }
  return count;
}

// A loop that tries a few times and leaves at its first success (a retry after a transient file lock, a server that
// is about to answer) and waits no more in all than a single sleep may: items x the seconds of one pass <= 30, every
// wait of the loop a literal one. A loop with no break, a computed list or a nested loop stays a wait.
function isShortRetryLoop(command, start, loopText) {
  const wait = retryLoopWait(command, start, loopText);
  return wait !== null && wait.total <= MAX_FOREGROUND_SLEEP_SECONDS;
}

// The seconds a retry loop (finite list, leaves at a success, every wait a literal sleep) can wait: `total` for all its
// passes, `afterFirstPass` for the passes after the first (checkLongSleep counts the loop's sleeps once); null when the
// loop is none.
function retryLoopWait(command, start, loopText) {
  if (!start.finite || !RETRY_EXIT.test(loopText) || waitLoopStarts(loopText).length !== 1) return null;
  if (loopCallsSleepingFunction(command, loopText)) return null;
  const waits = loopText.match(new RegExp(WAIT_STATEMENT.source, 'gi')) || [];
  const sleeps = [...loopText.matchAll(SLEEP_STATEMENT)];
  if (waits.length === 0 || waits.length !== sleeps.length) return null;
  const secondsPerPass = sleeps.reduce((total, match) => total + sleepSeconds(match), 0);
  const iterations = loopIterations(command, start);
  if (Number.isNaN(iterations)) return null;
  return { total: iterations * secondsPerPass, afterFirstPass: Math.max(0, iterations - 1) * secondsPerPass };
}

// True when the loop calls a function the command defines whose body sleeps: its seconds are no literal ones of the
// loop, so the loop's total cannot be counted.
function loopCallsSleepingFunction(command, loopText) {
  const closers = matchingBrackets(command);
  const callPatternOf = name => new RegExp(`${STATEMENT_START}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i');
  const bodies = [];
  for (const definition of [...command.matchAll(SLEEP_FUNCTION_DEFINITION)].slice(0, MAX_FUNCTIONS)) {
    const open = definition.index + definition[0].length - 1;
    const close = closers.get(open);
    if (close !== undefined) bodies.push({ name: definition[1] || definition[2], body: command.slice(open, close) });
  }
  // a function sleeps when its body sleeps or calls a function that sleeps (g(){ f; } with f(){ sleep 25; })
  const sleeping = new Set(bodies.filter(item => [...item.body.matchAll(SLEEP_STATEMENT)].length > 0).map(item => item.name));
  for (let added = true; added;) {
    added = false;
    for (const item of bodies) {
      if (sleeping.has(item.name) || ![...sleeping].some(name => callPatternOf(name).test(item.body))) continue;
      sleeping.add(item.name);
      added = true;
    }
  }
  return [...sleeping].some(name => callPatternOf(name).test(loopText));
}

// The seconds the short retry loops of a command wait beyond the one pass its sleeps are counted for.
function retryLoopExtraSeconds(command) {
  if (!WAIT_WORD.test(command)) return 0;
  const closers = matchingBrackets(command);
  let extra = 0;
  for (const start of waitLoopStarts(command)) {
    const end = waitLoopEnd(command, start, closers);
    if (end === -1) continue;
    const wait = retryLoopWait(command, start, command.slice(start.index, end));
    if (wait !== null) extra += wait.afterFirstPass;
  }
  return extra;
}

// `bounded`: the call ends at a time limit of its own (a Monitor call, killed at its timeout_ms).
function checkWaitLoop(command, runsInBackground, bounded = false) {
  if (!WAIT_WORD.test(command)) return;
  const starts = waitLoopStarts(command);
  if (starts.length === 0) return;
  const closers = matchingBrackets(command);
  const enclosing = enclosingStatements(command, starts.map(start => start.index));
  for (const start of starts) {
    const end = waitLoopEnd(command, start, closers);
    const loopText = end === -1 ? '' : command.slice(start.index, end);
    if (!WAIT_STATEMENT.test(loopText)) continue;
    const found = enclosing.get(start.index);
    if (!found) continue;
    const { statements, closers: outer } = found;
    const detached = runsInBackground || statements.some(statement => DETACH_WORD.test(statement))
      || endsDetached(command, end, outer);
    // a foreground wait loop, bounded or not, holds the call (and its agent) polling until the text comes or the
    // call times out
    if (!detached) {
      if (isShortRetryLoop(command, start, loopText)) continue;
      lib.block(HOOK, FOREGROUND_WAIT_RULE, REQUEST_TOOL.test(loopText) ? LOOP_WAIT_USE + SERVER_WAIT_USE : LOOP_WAIT_USE);
    }
    if (bounded || start.finite || LOOP_BOUND.test(loopText) || statements.some(statement => TIMEOUT_PREFIX.test(statement))) continue;
    lib.block(HOOK, 'a background wait loop with no time limit keeps running after this session when the text it waits for never comes',
      'wait for the completion notice, or bound the loop: timeout <seconds> before it, a counter (-lt 30) or a Get-Date deadline');
  }
}

// Commands that read a heredoc only as data (cat > x.sh <<'EOF', tee x <<'EOF', git commit -F - <<'EOF')
const DATA_HEREDOC_READERS = new Set(['cat', 'tee', 'git']);
// What starts a command substitution that runs inside data text: $( ) everywhere, `...` in bash
const DATA_SUBSTITUTION_START = { posix: /\$\(|`/g, powershell: /\$\(/g, cmd: /(?!)/g };

const blankText = text => text.replace(/[^\n]/g, ' ');

// The text from `start` to `end` blanked, but for the commands of each $( ) (and bash `...`) in it, which run: they
// stay as waitScanText leaves them. The result is as long as the part it replaces.
function blankKeepingSubstitutions(text, start, end, dialect) {
  const opener = new RegExp(DATA_SUBSTITUTION_START[dialect].source, 'g');
  const escapeChar = ESCAPE_CHARS[dialect];
  let result = '';
  let cursor = start;
  opener.lastIndex = start;
  for (let match = opener.exec(text); match && match.index < end; match = opener.exec(text)) {
    const bodyStart = match.index + match[0].length;
    const closer = match[0] === '`' ? closingBacktick(text, match.index) : closingParen(text, match.index + 1, escapeChar);
    const close = Math.min(closer, end);
    result += blankText(text.slice(cursor, bodyStart)) + waitScanText(text.slice(bodyStart, close), dialect);
    cursor = close;
    opener.lastIndex = Math.max(close, bodyStart);
  }
  return result + blankText(text.slice(cursor, end));
}

// The command text the wait checks scan: the raw text with its plain data blanked, so a helper script written to a
// file, a commit message or a note that mentions a sleep is no wait. Blanked are the bodies of heredocs cat, tee or git
// read, the text Set-Content, Add-Content and Out-File write, and the words a command reads as text only (a git -m
// message, what echo prints), each only when nothing pipes it on; a $( ) inside them runs, so it stays. Any other
// text stays as written (bash -c '...', a heredoc fed to a shell, a PowerShell variable's here-string), so a loop
// there still counts. The result is as long as the text, so positions in it are positions in the text.
function waitScanText(text, dialect) {
  const ranges = [];
  const commands = splitCommands(lex(text, dialect).tokens, dialect);
  // a command inside a ( ) or { } group, or the left side of an output >( ), that feeds a pipe is piped on as well
  const producedFor = new Set();
  for (const producer of pipeProducers(commands)) {
    if (!producer) continue;
    for (let index = producer.start; index <= producer.end; index++) producedFor.add(index);
  }
  for (const [position, command] of commands.entries()) {
    const words = command.words.map(token => token.value);
    const start = commandStart(words, null, dialect);
    if (start === 0 && feedsContentWriter(command, dialect)) ranges.push(command.words[0]);
    const pipesOn = command.after === '|' || command.after === '|&' || SUBSTITUTION_OPENERS.has(command.before)
      || producedFor.has(position);
    if (start >= words.length || pipesOn) continue;
    const name = commandName(words[start]);
    if (DATA_HEREDOC_READERS.has(name)) {
      command.heredocs.forEach(heredoc => ranges.push({ start: heredoc.bodyStart, end: heredoc.bodyEnd,
        runsSubstitutions: !heredoc.quoted }));
    }
    // sed's e command runs its text
    if (name === 'sed') continue;
    const textOnly = textOnlyIndexes(name, words.slice(start + 1), command.words.slice(start + 1), dialect);
    textOnly.forEach(index => ranges.push(command.words[start + 1 + index]));
  }
  let result = '';
  let cursor = 0;
  // a word made from a $( ) that names the command has no place in the text
  const placed = ranges.filter(range => range && range.start !== undefined && range.start >= 0);
  const sorted = placed.sort((left, right) => left.start - right.start);
  for (const range of sorted) {
    if (range.start < cursor) continue;
    result += text.slice(cursor, range.start);
    // a quoted heredoc runs nothing; a word or an unquoted heredoc runs its $( )
    result += range.runsSubstitutions === false ? blankText(text.slice(range.start, range.end))
      : blankKeepingSubstitutions(text, range.start, range.end, dialect);
    cursor = range.end;
  }
  return result + text.slice(cursor);
}

// The seconds one SLEEP_STATEMENT match waits.
function sleepSeconds(match) {
  const [, parameter, amount, unit, timeoutSeconds, pingCount] = match;
  if (timeoutSeconds !== undefined) return Number(timeoutSeconds);
  if (pingCount !== undefined) return Math.max(Number(pingCount) - 1, 0);
  if (parameter && parameter.toLowerCase().startsWith('m')) return Number(amount) / MILLISECONDS_PER_SECOND;
  return Number(amount) * SLEEP_UNIT_SECONDS[unit.toLowerCase()];
}

// The sleeps of a function body, once more for each call after the first (f() { sleep 20; }; f; f sleeps 40): the
// text holds the sleep once, the run waits for every call.
function repeatedFunctionSleepSeconds(command) {
  let extra = 0;
  const closers = matchingBrackets(command);
  for (const definition of [...command.matchAll(SLEEP_FUNCTION_DEFINITION)].slice(0, MAX_FUNCTIONS)) {
    const open = definition.index + definition[0].length - 1;
    const close = closers.get(open);
    if (close === undefined) continue;
    let bodySeconds = 0;
    for (const match of command.slice(open, close).matchAll(SLEEP_STATEMENT)) bodySeconds += sleepSeconds(match);
    if (bodySeconds === 0) continue;
    const callPattern = new RegExp(`${STATEMENT_START}${definition[1] || definition[2]}(?![\\w-])`, 'gi');
    const calls = [...command.matchAll(callPattern)].filter(call => call.index < definition.index || call.index > open);
    extra += bodySeconds * Math.max(0, calls.length - 1);
  }
  return extra;
}

// sleep 119; tail log: long sleeps in the foreground (sleep 25 && sleep 25 adds up) wait for a job the way a loop does.
function checkLongSleep(command, runsInBackground) {
  if (runsInBackground) return;
  // sleep {1..1000} sleeps the sum of every number the group makes
  if (SLEEP_BRACE_GROUP.test(command)) lib.block(HOOK, FOREGROUND_WAIT_RULE, FOREGROUND_WAIT_USE);
  let total = 0;
  for (const match of command.matchAll(SLEEP_STATEMENT)) total += sleepSeconds(match);
  total += repeatedFunctionSleepSeconds(command);
  total += retryLoopExtraSeconds(command);
  if (total > MAX_FOREGROUND_SLEEP_SECONDS) lib.block(HOOK, FOREGROUND_WAIT_RULE, FOREGROUND_WAIT_USE);
}

// Set while the value of a git alias is checked, so that a block names the alias as its cause.
let blockCause = '';

// Above 0 while a nested text is read as written (analyzeWrittenText): a refusal there ends only that reading.
let writtenReadings = 0;
const WRITTEN_READING_STOPPED = Symbol('written reading stopped');

function stop(rule, replacement) {
  if (writtenReadings > 0) throw WRITTEN_READING_STOPPED;
  lib.block(HOOK, blockCause ? `${blockCause}: ${rule}` : rule, replacement);
}

// Fail closed: a command the check cannot finish before the hook's time ends would otherwise be let through by the
// client's own timeout. Called in the loops whose cost grows with the command.
function stopWhenOutOfTime() {
  if (lib.remainingMs() > 0) return;
  writtenReadings = 0;
  stop('the command takes too long to check before the hook times out', 'split it into smaller commands');
}

const INSTALLABLE_TOOLS = new Set(['rg', 'fd', 'eza', 'tokei']);

// What to use while a tool is missing; '' when nothing fits (tokei's counts need rg).
function missingToolFallback(executable) {
  if (executable === 'rg') return 'git grep -n inside a repo';
  if (!lib.resolveCommand('rg')) return executable === 'tokei' ? '' : 'git ls-files';
  return executable === 'tokei' ? "rg -c '' <file>" : "rg --files -g '<glob>'";
}

// rg, fd, eza and tokei may be missing on a fresh PC: say how to install them and what to use meanwhile.
function withInstallHint(tool) {
  const executable = tool.split(' ')[0];
  if (!INSTALLABLE_TOOLS.has(executable) || lib.resolveCommand(executable)) return tool;
  const fallback = missingToolFallback(executable);
  return `${tool} (not installed → skill fresh-pc-setup${fallback ? `; meanwhile ${fallback}` : ''})`;
}

// Reads the heredoc operator at `index` (`<<`): the whole delimiter word, quotes and backslashes removed.
// Null when the delimiter cannot be read reliably, so that nothing is skipped.
function parseHeredocStart(text, index) {
  let cursor = index + 2;
  const stripTabs = text[cursor] === '-';
  if (stripTabs) cursor++;
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor++;
  let delimiter = '';
  let quoted = false;
  let quote = null;
  for (; cursor < text.length; cursor++) {
    const char = text[cursor];
    if (quote) {
      if (char === quote) quote = null;
      else delimiter += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      quoted = true;
    } else if (char === '\\') {
      cursor++;
      if (cursor >= text.length) return null;
      delimiter += text[cursor];
      quoted = true;
    } else if (/[\s;&|<>()]/.test(char)) {
      break;
    } else if (char === '$' || char === '`') {
      return null;
    } else {
      delimiter += char;
    }
  }
  if (quote || delimiter === '') return null;
  return { delimiter, stripTabs, quoted, length: cursor - index, body: '' };
}

// True when only whitespace follows `pos` up to the end of its line: a PowerShell here-string opener (@' or @")
// must stand at the end of its line, so @'foo'@ on one line is not a here-string.
function hereStringStartsLine(text, pos) {
  let cursor = pos;
  while (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\r') cursor++;
  return cursor >= text.length || text[cursor] === '\n';
}

// The PowerShell here-string starting at `index` (@' or @", curly quotes too): its literal body and the index past
// the closing '@/"@. The body ends at a line that begins with a quote of the same kind (straight or curly) and @.
// @" interpolates, so $( ) in it runs.
function parsePowershellHereString(text, index) {
  const quoteChar = normalizedQuote(text[index + 1], 'powershell');
  const isTerminator = lineStart => normalizedQuote(text[lineStart], 'powershell') === quoteChar && text[lineStart + 1] === '@';
  const openerLineEnd = text.indexOf('\n', index + 2);
  // an opener on the last line has no body; without this guard the body would start at 0 and the scan run backwards
  if (openerLineEnd < 0) return { interpolated: quoteChar === '"', bodyStart: text.length, bodyEnd: text.length, end: text.length };
  const bodyStart = openerLineEnd + 1;
  let bodyEnd = text.length;
  let end = text.length;
  for (let lineStart = bodyStart; lineStart <= text.length;) {
    if (isTerminator(lineStart)) {
      bodyEnd = lineStart;
      end = lineStart + 2;
      break;
    }
    const nextNewline = text.indexOf('\n', lineStart);
    if (nextNewline < 0) break;
    lineStart = nextNewline + 1;
  }
  return { interpolated: quoteChar === '"', bodyStart, bodyEnd, end };
}

// True when the text at `start` (just after >&) is an fd number or '-' ending the word: >&2, >&-, not >&file.
function isDuplicationTarget(text, start) {
  let cursor = start;
  while (/[\d-]/.test(text[cursor] || '')) cursor++;
  return cursor > start && (cursor >= text.length || /[\s;&|()<>]/.test(text[cursor]));
}

// The masked text with spaces put back where an escape or a line continuation made it shorter, so that each of its
// positions is the same position in the text (computedCalls cuts the text at positions found in it).
function alignedMask(masked, shifts) {
  let aligned = '';
  let cursor = 0;
  for (const { at, count } of shifts) {
    aligned += masked.slice(cursor, at) + ' '.repeat(count);
    cursor = at;
  }
  return aligned + masked.slice(cursor);
}

// PowerShell's `u{70} at `index` (the backtick) is the character of that code point: { text, length } or null.
function powershellUnicodeEscape(text, index, dialect) {
  if (dialect !== 'powershell') return null;
  const match = /^`u\{([0-9a-fA-F]{1,6})\}/.exec(text.slice(index, index + 11));
  if (!match) return null;
  const codePoint = parseInt(match[1], 16);
  if (codePoint > MAX_CODE_POINT) return null;
  return { text: String.fromCodePoint(codePoint), length: match[0].length };
}

// The escape at `index` (a backslash) inside bash $'...': its text and how many characters it spans.
function decodeAnsiEscape(text, index) {
  const rest = text.slice(index + 1, index + 4);
  const hex = /^x([0-9a-fA-F]{1,2})/.exec(rest);
  if (hex) return { text: String.fromCharCode(Number.parseInt(hex[1], 16)), length: hex[0].length + 1 };
  const octal = /^[0-7]{1,3}/.exec(rest);
  if (octal) return { text: String.fromCharCode(Number.parseInt(octal[0], 8)), length: octal[0].length + 1 };
  const next = text[index + 1];
  return { text: Object.prototype.hasOwnProperty.call(ANSI_ESCAPES, next) ? ANSI_ESCAPES[next] : next, length: 2 };
}

// True when `closer` appears between `start` and the end of its line.
function closesOnLine(text, start, closer) {
  const lineEnd = text.indexOf('\n', start);
  return text.slice(start, lineEnd < 0 ? text.length : lineEnd).includes(closer);
}

// Index just after the bodies of the pending heredocs, which start at `start`; each ends at its delimiter line.
// Inside $( ) a line `EOF)` also ends the body: the index then points at the `)`.
// The text of each body is stored on its heredoc.
function skipHeredocBodies(text, start, pendingHeredocs, insideGroup) {
  let position = start;
  while (pendingHeredocs.length > 0) {
    const heredoc = pendingHeredocs.shift();
    const bodyStart = position;
    heredoc.body = text.slice(bodyStart);
    // where the body lies in the text (for waitScanText)
    heredoc.bodyStart = bodyStart;
    heredoc.bodyEnd = text.length;
    while (position < text.length) {
      const lineStart = position;
      let lineEnd = text.indexOf('\n', position);
      if (lineEnd < 0) lineEnd = text.length;
      const line = text.slice(position, lineEnd).replace(/\r$/, '');
      position = lineEnd;
      const delimiterLine = heredoc.stripTabs ? line.replace(/^\t+/, '') : line;
      if (delimiterLine === heredoc.delimiter) {
        heredoc.body = text.slice(bodyStart, lineStart);
        heredoc.bodyEnd = lineStart;
        break;
      }
      if (insideGroup && delimiterLine.startsWith(`${heredoc.delimiter})`)) {
        heredoc.body = text.slice(bodyStart, lineStart);
        heredoc.bodyEnd = lineStart;
        position = lineStart + (line.length - delimiterLine.length) + heredoc.delimiter.length;
        break;
      }
      position = Math.min(lineEnd + 1, text.length);
    }
  }
  return position;
}

// The straight quote a quote character stands for ('/") so a straight opener can close a curly one in PowerShell;
// null when the character is no quote in this dialect.
function normalizedQuote(char, dialect) {
  if (char === "'" || char === '"') return char;
  if (dialect !== 'powershell') return null;
  if (POWERSHELL_SINGLE_QUOTES.includes(char)) return "'";
  if (POWERSHELL_DOUBLE_QUOTES.includes(char)) return '"';
  return null;
}

// Index of the backtick closing the one at `start`; the text length when it is not closed.
function closingBacktick(text, start) {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '`') return index;
  }
  return text.length;
}

// Index of the ) closing the ( at `start`, past quoted text and nested ( ); the text length when it is not closed.
// In bash (escape character \) it also passes comments and heredoc bodies, whose quotes and parentheses are text:
// "$(cat <<'EOF'\nit's done\nEOF\n)" ends at the ) after EOF.
function closingParen(text, start, escapeChar) {
  const posix = escapeChar === '\\';
  let depth = 0;
  let quote = null;
  const pendingHeredocs = [];
  // the depth of an open (( )) (0: none): inside it << is a shift, no heredoc
  let arithmeticDepth = 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    const heredocStart = posix && !quote && arithmeticDepth === 0 && char === '<' && text[index + 1] === '<'
      && text[index + 2] !== '<' ? parseHeredocStart(text, index) : null;
    if (char === escapeChar && quote !== "'") {
      index++;
    } else if (quote) {
      if (char === quote) quote = null;
    } else if (heredocStart) {
      pendingHeredocs.push(heredocStart);
      index += heredocStart.length - 1;
    } else if (posix && char === '\n' && pendingHeredocs.length > 0) {
      // the bodies start on the next line; a line `EOF)` ends a body and leaves the ) to be read
      index = skipHeredocBodies(text, index + 1, pendingHeredocs, true) - 1;
    } else if (posix && char === '#' && /[\s;&|(]/.test(text[index - 1] || ' ')) {
      // a comment runs to the end of the line
      const lineEnd = text.indexOf('\n', index);
      index = (lineEnd < 0 ? text.length : lineEnd) - 1;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '(') {
      depth++;
      if (posix && text[index + 1] === '(' && arithmeticDepth === 0) arithmeticDepth = depth;
    } else if (char === ')') {
      if (depth === arithmeticDepth) arithmeticDepth = 0;
      depth--;
      if (depth === 0) return index;
    }
  }
  return text.length;
}

// The command substitution starting at `index` (bash `...`, or $( ) inside double quotes): its end index and the
// command text it runs. Inside backticks a backslash before $, ` or \ only escapes that character.
function readSubstitution(text, index, escapeChar) {
  if (text[index] === '`') {
    const end = closingBacktick(text, index);
    return { end, body: text.slice(index + 1, end).replace(/\\([$`\\])/g, '$1') };
  }
  const end = closingParen(text, index + 1, escapeChar);
  return { end, body: text.slice(index + 2, end) };
}

// A command whose whole output is the home folder: echo ~, cygpath -u ~, realpath "$HOME", Resolve-Path ~, ...
const HOME_REFERENCE = String.raw`(['"]?)(?:${spellings.HOME_SUBSTITUTION_ALTERNATION})\1`;
const HOME_PRINTING = new RegExp(String.raw`^\s*(?:(?:echo|cygpath(?:\s+-[a-z]+)*|realpath(?:\s+-[a-z]+)*|readlink\s+-[a-z]*f[a-z]*`
  + String.raw`|resolve-path|convert-path|rvpa|cvpa|get-item|gi)(?:\s+-(?:path|literalpath|lp))?\s+)?${HOME_REFERENCE}\s*$`, 'i');
// The same command in PowerShell parentheses, with the member that holds the path: (Resolve-Path ~).Path
const POWERSHELL_HOME_WRAPPED = /^\s*\(([\s\S]*)\)\s*(?:\.(?:path|providerpath|fullname))?\s*$/i;
const POWERSHELL_HOME_MEMBER = /^\.(?:path|providerpath|fullname)\b/i;
// What such a substitution starts with, tested before its end is looked for (sticky, at the text after the opener).
const HOME_SUBSTITUTION_START = /\s*\(?\s*(?:echo|cygpath|realpath|readlink|resolve-path|convert-path|rvpa|cvpa|get-item|gi|~|\$)/iy;
// A character after $ that starts a variable: $name, ${name}, $1, $@, $*, $#, $?, $$, $!
const VARIABLE_START = /[A-Za-z_{0-9@*#?$!]/;

function homePrintingBody(body) {
  if (HOME_PRINTING.test(body)) return true;
  const wrapped = POWERSHELL_HOME_WRAPPED.exec(body);
  return Boolean(wrapped) && HOME_PRINTING.test(wrapped[1]);
}

// The index after a substitution that only prints the home folder, whose ( or backtick is at `open` (in PowerShell
// with a .Path member after its parenthesis); -1 for any other substitution.
function homeSubstitutionEnd(text, open, escapeChar, dialect) {
  HOME_SUBSTITUTION_START.lastIndex = open + 1;
  if (!HOME_SUBSTITUTION_START.test(text)) return -1;
  const close = text[open] === '`' ? closingBacktick(text, open) : closingParen(text, open, escapeChar);
  if (close >= text.length || !homePrintingBody(text.slice(open + 1, close))) return -1;
  const member = dialect === 'powershell' ? POWERSHELL_HOME_MEMBER.exec(text.slice(close + 1, close + 16)) : null;
  return close + 1 + (member ? member[0].length : 0);
}

// Splits a command line into words and operators. Quoted text stays inside its word, so separators and
// redirections inside quotes are ignored; `masked` is the text with every quoted part blanked out.
// `dialect` (posix, powershell or cmd) sets the escape character, the quotes, comments and heredocs.
// `substitutions` holds the command text of each `...` and of each $( ) inside double quotes: it runs too.
function lex(text, dialect) {
  const posix = dialect === 'posix';
  const escapeChar = ESCAPE_CHARS[dialect];
  const quoteChars = dialect === 'cmd' ? '"' : dialect === 'powershell' ? POWERSHELL_QUOTE_CHARS : '\'"';
  const tokens = [];
  const substitutions = [];
  let masked = '';
  // where the masked text is shorter than the text (an escape or a line continuation): for alignedMask
  const maskShifts = [];
  let word = '';
  let inWord = false;
  let wordQuoted = false;
  let wordExpansions = [];
  // where in the word a variable or a substitution is expanded (not inside single quotes), for expandWords
  let wordRefs = [];
  // an unquoted { in the word: bash may expand it as {a,b} or {a..c}
  let wordBraces = false;
  // PowerShell: the word calls a method in an argument ('stash'.Trim()), and the kind of the last glued ( read
  let wordMethodCall = false;
  let parenKind = null;
  let quote = null;
  let ansiQuote = false;
  let dollarIndex = -1;
  const pendingHeredocs = [];
  // open (, $( , (( , $(( , $[ , ${ and { groups: inside arithmetic and ${ } `<<` and `>` are no operators.
  // A command group or script block ('block') is like a subshell ('group'): redirections inside it are real.
  const groups = [];
  // the $( operator token that opened each group (null for the others), so its ) can record the text inside
  const groupOpeners = [];
  const openGroup = (kind, opener = null) => {
    groups.push(kind);
    groupOpeners.push(opener);
  };
  const closeGroup = () => {
    groups.pop();
    return groupOpeners.pop() || null;
  };
  const inExpansion = () => groups.some(group => group !== 'group' && group !== 'block');
  // PowerShell: where the unquoted commas of the word are (outside a ( [ { glued in it): it is a list, a,b or
  // '.env','x.txt' (see listItemsOf), and how deep the word's own brackets are
  let wordCommas = [];
  let wordNesting = 0;
  // PowerShell: one level for the line and one per open ( ), $( ), @( ) or { } (they open and close with an operator
  // token, as `groups` does), for the statement being read at that level: its first words (three hold $p = Start-Process),
  // whether a separator came before it in the level, whether the statement around the level's opener starts a process
  // (see processStatement), and how many ( glued in a word ($s.Replace(, see gluedParenKind) wait for their ).
  // A ( ), $( ) or @( ) that is an argument of a command (words come before it in its statement, or it stands in such a
  // group) records where its opener is among the tokens (`listStart`), and its own words and its ; and line breaks
  // (`content`), and whether nothing else came in it (`literal`): see closeList.
  const newLevel = (holdsProcess, listStart, opensAt) => ({ words: [], separated: false, holdsProcess, listStart, opensAt,
    wordParens: 0, content: listStart >= 0 ? [] : null, literal: true });
  const levels = [newLevel(false, -1)];
  let closedLevel = null;
  // True when the statement being read is a Start-Process (saps) command, or is the first statement of a group that is
  // an argument of one (Start-Process git -ArgumentList (@('stash'))), or any statement of such a group that is a list
  // (@('reset'; @('--hard'))); a leading assignment ($p = Start-Process) counts.
  const processStatement = () => {
    const level = levels[levels.length - 1];
    return statementStartsProcess(level.words) || ((!level.separated || level.listStart >= 0) && level.holdsProcess);
  };
  // a group in this level is an argument: Get-Content ('.env'), $a = @('x'), not if ('x'), foreach ($i in 1) or
  // ('x').Length
  const keywordStatement = level => level.words.length > 0 && POWERSHELL_GROUP_KEYWORDS.has(level.words[0].value.toLowerCase());
  const isArgumentLevel = level => !keywordStatement(level) && (level.listStart >= 0 || level.words.length > 0);
  const noteWord = token => {
    const level = levels[levels.length - 1];
    if (level.words.length < STATEMENT_START_WORDS) level.words.push(token);
    if (level.content) level.content.push(token);
  };
  const noteOperator = (value, opensAt, wordParen) => {
    closedLevel = null;
    const level = levels[levels.length - 1];
    if (wordParen) return;
    if (GROUP_OPENERS.has(value)) {
      const inProcess = processStatement();
      const listed = (inProcess && !keywordStatement(level)) || isArgumentLevel(level);
      levels.push(newLevel(inProcess, listed ? tokens.length - 1 : -1, opensAt));
    } else if (value === '{') {
      // a script block's statements start afresh
      if (level.content) level.literal = false;
      levels.push(newLevel(false, -1));
    } else if ((value === ')' || value === '}') && levels.length > 1) {
      closedLevel = levels.pop();
      // the statement after a } starts afresh; one after a ( ) goes on
      if (value === '}') Object.assign(levels[levels.length - 1], { words: [], separated: true });
    } else if (value !== ')' && value !== '}') {
      if (level.content && (value === ';' || value === '\n')) level.content.push(tokens[tokens.length - 1]);
      else if (level.content) level.literal = false;
      level.words = [];
      level.separated = true;
    }
  };
  // where the current word starts in the text, and the index the loop is at (the word ends there): for waitScanText
  let wordStart = 0;
  let position = 0;
  const pushWord = () => {
    if (inWord) {
      const token = { type: 'word', value: word, quoted: wordQuoted, expansions: wordExpansions, refs: wordRefs,
        braces: wordBraces, start: wordStart, end: position };
      if (wordCommas.length > 0) token.items = splitAtOffsets(word, wordCommas);
      if (wordMethodCall) token.methodCall = true;
      tokens.push(token);
      if (dialect === 'powershell') noteWord(token);
    }
    word = '';
    inWord = false;
    wordQuoted = false;
    wordExpansions = [];
    wordRefs = [];
    wordBraces = false;
    wordMethodCall = false;
    wordCommas = [];
    wordNesting = 0;
  };
  const pushOp = (value, details = {}) => {
    pushWord();
    const token = { type: 'op', value, ...details };
    tokens.push(token);
    if (dialect === 'powershell') noteOperator(value, position, Boolean(details.wordParen));
    return token;
  };
  // At the ) of an argument ( ), $( ) or @( ) (`level`, closed): one that holds only literals (@('reset', '--hard'),
  // ('stash'), @(@('a'), 'b'), @('x'; '.env')) and ends where its value ends is one word, its items joined by commas,
  // so the words after it (-FilePath git, ,'.env') stay the command's and the list's items are checked
  // (collapseLiteralList). One that holds anything else (a command, an expression, @(git stash), ('st'+'ash')) stays a
  // group whose commands are checked; in a Start-Process statement it becomes a computed word instead, its text checked
  // as a substitution (computedListWord): the program gets arguments the hook cannot read.
  const closeList = (level, gluedAfter) => {
    const parent = levels[levels.length - 1];
    const items = level.literal && !gluedAfter ? literalListItems(level.content, text) : null;
    // @() holds no item: it stays a group, as an empty list adds no word
    if (items !== null && items.length === 0) return;
    if (items !== null) {
      collapseLiteralList(level, items);
      return;
    }
    if (parent.content) parent.literal = false;
    if (level.holdsProcess) computedListWord(level, parent, gluedAfter);
  };
  const collapseLiteralList = (level, items) => {
    const words = level.content.filter(token => token.type === 'word');
    tokens.splice(level.listStart);
    // one plain word stays as it is, with what it expands ("$HOME/.ssh/id_rsa"); a list is its items
    const token = words.length === 1 && !words[0].literalList && !listItemsOf(words[0]) ? words[0]
      : { type: 'word', value: items.join(','), quoted: words.some(word => word.quoted), expansions: [], refs: [],
        braces: false, start: level.opensAt, end: position + 1, items, literalList: true };
    tokens.push(token);
    noteWord(token);
  };
  // The computed word stands where the list stood, so the words after its ) stay in the statement (Start-Process
  // -ArgumentList @((Get-Date), 'stash') git runs git); the list's text runs as a substitution. A list inside another
  // Start-Process list only hands its word to that list, which becomes one computed word with every literal in it.
  // A group a member read is glued to ((Get-Command git).Source) stays a group, the computed word before it, so the
  // program it looks up is read (withGroupArguments).
  const computedListWord = (level, parent, gluedAfter) => {
    const literalItems = level.content.flatMap(token => literalWordItems(token, text));
    const token = { type: 'word', value: COMPUTED_LIST_WORD, quoted: false, expansions: [], refs: [], braces: false,
      start: level.opensAt, end: level.opensAt, literalItems, computedList: true };
    if (parent.holdsProcess && parent.listStart >= 0) {
      parent.content.push(token);
      return;
    }
    if (gluedAfter) {
      tokens.splice(level.listStart, 0, token);
      if (parent.content) parent.content.push(token);
      return;
    }
    const openerLength = text[level.opensAt] === '(' ? 1 : 2;
    substitutions.push(text.slice(level.opensAt + openerLength, position));
    // the quoted literals anywhere in it, script blocks too (@(foreach ($i in 1) { 'stash' })), as withGroupArguments
    // reads those of a group
    token.groupLiterals = tokens.slice(level.listStart).filter(word => word.type === 'word' && word.quoted)
      .flatMap(word => (listItemsOf(word) || powershellIdParts(word.value)).filter(Boolean))
      .map(part => ({ type: 'word', value: part, quoted: true, expansions: [], refs: [], braces: false, fromGroup: true }));
    tokens.splice(level.listStart);
    tokens.push(token);
    noteWord(token);
  };
  // PowerShell: what a ( glued to the word being read is. Inside the word's own brackets ($s.Replace((git stash), 'x'),
  // @{a=(git stash)}, $a[(git stash)]) it stays in the word, and its text runs as a substitution ('inline'); after a
  // method name ($s.Replace(, 'a'.Split(, [IO.File]::WriteAllText() it is the call's and stays in the word
  // ('method'); after any other word it opens a group ('group'), as PowerShell reads it: a(git stash), $f=(git stash),
  // $f=@(git stash), -Path:(git stash), 'a',(git stash) and ,@(git stash) run git stash.
  // The word's source as written decides: the member name ends it outside quotes ('b.c'(x) is a text and a group), a
  // leading . follows a ) ((Get-Date).AddDays(1), not ./x.ps1(x)), and a [type] starts an expression (at the start
  // of a statement or after $x =; an argument [x].y(x) is a word and a group).
  let inlineGroupEnd = -1;
  const gluedParenKind = index => {
    if (wordNesting > 0) return 'inline';
    const source = text.slice(wordStart, index);
    if (!POWERSHELL_METHOD_WORD.test(source) || !POWERSHELL_METHOD_SOURCE_START.test(source)) return 'group';
    if (source.startsWith('.') && text[wordStart - 1] !== ')') return 'group';
    if (source.startsWith('[') && !atExpressionStart()) return 'group';
    return 'method';
  };
  // PowerShell reads the statement's next word as an expression: nothing came before it in the statement but an
  // assignment and casts ($x = [IO.File]::ReadAllText(...), [void] [IO.File]::WriteAllText(...)).
  const atExpressionStart = () => {
    const words = levels[levels.length - 1].words;
    const assignment = powershellAssignment(words);
    const valueWords = assignment ? assignment.valueTokens : words;
    return valueWords.every(token => !token.quoted && POWERSHELL_CAST_WORD.test(token.value));
  };
  // A substitution that only prints the home folder ($(cygpath -u ~), `echo ~`, PowerShell (Resolve-Path ~).Path)
  // becomes ~ in its word, so the path glued to it is read as a home path. `open` is the ( or backtick; the index of
  // the text after the substitution, or -1 when it is no such substitution. `start` ($ or the opener) is in `masked`
  // already.
  const takeHomeSubstitution = (start, open) => {
    const end = homeSubstitutionEnd(text, open, escapeChar, dialect);
    if (end < 0) return -1;
    word += '~';
    inWord = true;
    masked += text.slice(start + 1, end).replace(/[^\n]/g, ' ');
    return end;
  };
  // The substitution stays in its word as written; its command text goes to `substitutions`, blanked in `masked`.
  const takeSubstitution = index => {
    const homeEnd = takeHomeSubstitution(index, text[index] === '`' ? index : index + 1);
    if (homeEnd >= 0) return homeEnd - 1;
    const { end, body } = readSubstitution(text, index, escapeChar);
    wordRefs.push({ offset: word.length, kind: 'substitution', body, length: end + 1 - index, quoted: quote !== null });
    substitutions.push(body);
    // kept as written in the word, and listed: bash replaces it by its output before the program starts
    wordExpansions.push(text.slice(index, end + 1));
    word += text.slice(index, end + 1);
    inWord = true;
    masked += text.slice(index + 1, end + 1).replace(/[^\n]/g, ' ');
    return end;
  };
  let powershellHomeEnd = -1;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    position = index;
    if (!inWord) wordStart = index;
    if (quote) {
      masked += char === '\n' ? '\n' : ' ';
      // bash: \" \\ \$ \` inside "..." (so "\`x\`" and "\$(x)" run nothing), and \ before a newline drops both;
      // PowerShell: the backtick escapes inside "..."
      const quotedEscape = quote === '"' && (posix ? char === '\\' && next !== undefined && POSIX_QUOTED_ESCAPES.includes(next)
        : dialect === 'powershell' && char === '`' && next !== undefined);
      if (normalizedQuote(char, dialect) === quote) {
        quote = null;
        ansiQuote = false;
      } else if (ansiQuote && char === '\\' && next !== undefined) {
        const decoded = decodeAnsiEscape(text, index);
        word += decoded.text;
        masked += ' '.repeat(decoded.length - 1);
        index += decoded.length - 1;
      } else if (quotedEscape) {
        const unicode = powershellUnicodeEscape(text, index, dialect);
        const lineContinues = posix && next === '\n';
        word += unicode ? unicode.text : lineContinues ? '' : next;
        masked += lineContinues ? '\n' : ' '.repeat(unicode ? unicode.length - 1 : 1);
        index += unicode ? unicode.length - 1 : 1;
      } else if (quote === '"' && opensQuotedSubstitution(text, index, dialect)) {
        index = takeSubstitution(index);
      } else {
        if (quote === '"' && dialect !== 'cmd' && char === '$' && VARIABLE_START.test(next || '')) {
          wordRefs.push({ offset: word.length, kind: 'variable', quoted: true });
        }
        word += char;
      }
      continue;
    }
    masked += quoteChars.includes(char) ? ' ' : char;
    const canStartHeredoc = posix && char === '<' && next === '<' && text[index + 2] !== '<' && !inExpansion();
    const heredocStart = canStartHeredoc ? parseHeredocStart(text, index) : null;
    const continuesLine = char === escapeChar && (next === '\n' || (next === '\r' && text[index + 2] === '\n'));
    // bash drops an unquoted backslash before any character (g\it runs git); PowerShell and cmd drop their escape
    const escapes = char === escapeChar && next !== undefined;
    if (quoteChars.includes(char)) {
      // bash $'...' (escapes decoded) and $"...": the $ is not part of the word
      if (posix && dollarIndex === index - 1 && word.endsWith('$')) {
        word = word.slice(0, -1);
        ansiQuote = char === "'";
      }
      quote = normalizedQuote(char, dialect);
      inWord = true;
      wordQuoted = true;
    } else if (continuesLine) {
      // escape-newline (bash \, PowerShell `, cmd ^) continues the line
      const skipped = next === '\n' ? 1 : 2;
      maskShifts.push({ at: masked.length, count: skipped });
      index += skipped;
    } else if (escapes) {
      // the escape character leaves the masked text too, so --no-ver\ify still reads --no-verify
      const unicode = powershellUnicodeEscape(text, index, dialect);
      const escaped = unicode ? unicode.text : next;
      const consumed = unicode ? unicode.length : 2;
      word += escaped;
      masked = masked.slice(0, -1) + escaped;
      maskShifts.push({ at: masked.length - escaped.length, count: consumed - escaped.length });
      inWord = true;
      index += consumed - 1;
    } else if (posix && char === '`') {
      masked = `${masked.slice(0, -1)} `;
      index = takeSubstitution(index);
    } else if (dialect === 'powershell' && char === '@' && normalizedQuote(next, dialect) !== null
      && (!inWord || HERE_STRING_AFTER_WORD.test(word)) && hereStringStartsLine(text, index + 2)) {
      // PowerShell here-string @'...'@ / @"..."@ (also glued: $s=@', 'x',@'): its body is literal text (no quote
      // inside it desyncs the lexer) and the word's value (git @'<line>stash<line>'@ runs git stash); @" interpolates,
      // so each $( ) in the body not escaped by a backtick is analysed as a command.
      const here = parsePowershellHereString(text, index);
      if (here.interpolated) {
        for (let scan = here.bodyStart; scan < here.bodyEnd; scan++) {
          if (text[scan] === '`') {
            scan++;
          } else if (text[scan] === '$' && text[scan + 1] === '(') {
            const close = closingParen(text, scan + 1, escapeChar);
            substitutions.push(text.slice(scan + 2, close));
            scan = close;
          }
        }
      }
      word += text.slice(here.bodyStart, here.bodyEnd).replace(/\r?\n$/, '');
      inWord = true;
      wordQuoted = true;
      masked += text.slice(index + 1, here.end).replace(/[^\n]/g, ' ');
      index = here.end - 1;
    } else if (char === '#' && !inWord && dialect !== 'cmd') {
      // a comment runs to the end of the line
      let lineEnd = text.indexOf('\n', index);
      if (lineEnd < 0) lineEnd = text.length;
      masked += ' '.repeat(lineEnd - index - 1);
      index = lineEnd - 1;
    } else if (dialect === 'powershell' && char === '<' && next === '#' && !inWord) {
      // PowerShell block comment <# ... #>
      const closer = text.indexOf('#>', index + 2);
      const commentEnd = closer < 0 ? text.length : closer + 2;
      masked += text.slice(index + 1, commentEnd).replace(/[^\n]/g, ' ');
      index = commentEnd - 1;
    } else if (char === ' ' || char === '\t' || char === '\r') {
      pushWord();
    } else if (char === '\n') {
      pushOp('\n');
      // an unclosed $[ or ${ ends with its line
      for (let position = groups.length - 1; position >= 0; position--) {
        if (groups[position] === 'arithmetic-bracket' || groups[position] === 'brace') {
          groups.splice(position, 1);
          groupOpeners.splice(position, 1);
        }
      }
      // the body of a heredoc is data, not commands
      const bodyEnd = skipHeredocBodies(text, index + 1, pendingHeredocs, groups.includes('group'));
      masked += text.slice(index + 1, bodyEnd).replace(/[^\n]/g, ' ');
      index = bodyEnd - 1;
    } else if (heredocStart) {
      // cat<<EOF: the word before ends at the operator
      pushWord();
      pendingHeredocs.push(heredocStart);
      tokens.push({ type: 'heredoc', heredoc: heredocStart });
      masked += ' '.repeat(heredocStart.length - 1);
      index += heredocStart.length - 1;
    } else if (posix && char === '<' && next === '<' && text[index + 2] === '<') {
      // here-string: the next word is fed to the command's input
      masked += '<<';
      index += 2;
      pushOp('herestring');
    } else if (posix && (char === '<' || char === '>') && next === '(') {
      // process substitution <( ) and >( ): a command group like $( )
      openGroup('group');
      masked += next;
      index++;
      // process: bash <(curl ...) runs the group's output as its script (processSubstitutionScript)
      pushOp('$(', { process: char });
    } else if (opensInputRedirect(text, index, dialect) && !inExpansion()) {
      // <file and 0<file feed the file to the command's input; <&3 duplicates a descriptor
      const fdPrefix = inWord && !wordQuoted && /^\d$/.test(word);
      if (fdPrefix) {
        word = '';
        inWord = false;
      } else {
        pushWord();
      }
      if (next === '&' && isDuplicationTarget(text, index + 2)) {
        let cursor = index + 2;
        while (/[\d-]/.test(text[cursor] || '')) cursor++;
        masked += text.slice(index + 1, cursor);
        index = cursor - 1;
        pushOp('dup');
      } else {
        pushOp('input');
      }
    } else if (char === '>') {
      // inside (( )), $(( )), $[ ] and ${ } > is no redirection
      if (inExpansion()) {
        word += char;
        inWord = true;
        continue;
      }
      // 2>f and &>f: the word before is part of the operator; x>f: the word before is an argument
      const fdPrefix = inWord && !wordQuoted && /^(\d|&)$/.test(word);
      if (fdPrefix) {
        word = '';
        inWord = false;
      } else {
        pushWord();
      }
      let cursor = index + 1;
      // >> appends, >| overrides noclobber
      if (text[cursor] === '>' || text[cursor] === '|') cursor++;
      if (text[cursor] === '&' && isDuplicationTarget(text, cursor + 1)) {
        // fd duplication such as 2>&1: no file target
        cursor++;
        while (/[\d-]/.test(text[cursor] || '')) cursor++;
        masked += text.slice(index + 1, cursor);
        index = cursor - 1;
        pushOp('dup');
      } else {
        // >&file writes both streams to the file
        if (text[cursor] === '&') cursor++;
        masked += text.slice(index + 1, cursor);
        index = cursor - 1;
        pushOp('redir');
      }
    } else if (char === '&') {
      if (next === '>' && !inWord) {
        word = '&';
        inWord = true;
      } else if (next === '&') {
        masked += next;
        index++;
        pushOp('&&');
      } else {
        pushOp('&');
      }
    } else if (char === '|') {
      if (next === '|' || next === '&') {
        masked += next;
        index++;
        pushOp(next === '|' ? '||' : '|&');
      } else {
        pushOp('|');
      }
    } else if (char === ';') {
      pushOp(';');
    } else if (char === '$' && next === '(') {
      // $(( is bash arithmetic; PowerShell and cmd have none, so their > stays a redirect
      const opensArithmetic = posix && text[index + 2] === '(';
      const homeEnd = opensArithmetic ? -1 : takeHomeSubstitution(index, index + 1);
      if (homeEnd >= 0) {
        index = homeEnd - 1;
        continue;
      }
      // glued: the $( continues a word (x=$(...), a$(...)); its ) records the text inside and what follows it
      const glued = inWord;
      const opener = pushOp('$(', { start: index, glued, arithmetic: opensArithmetic, body: null });
      openGroup(opensArithmetic ? 'arithmetic' : 'group', opener);
      masked += next;
      index++;
      if (opensArithmetic) {
        masked += '(';
        index++;
        pushOp('(');
      }
    } else if (posix && char === '$' && next === '[' && closesOnLine(text, index + 2, ']')) {
      openGroup('arithmetic-bracket');
      masked += next;
      word += '$[';
      inWord = true;
      index++;
    } else if (char === ']' && groups[groups.length - 1] === 'arithmetic-bracket') {
      closeGroup();
      word += char;
      inWord = true;
    } else if (posix && char === '$' && next === '{' && closesOnLine(text, index + 2, '}')) {
      // ${x/<</y}: a parameter expansion, no heredoc or redirection inside
      openGroup('brace');
      masked += next;
      wordRefs.push({ offset: word.length, kind: 'variable', quoted: false });
      word += '${';
      inWord = true;
      index++;
    } else if (char === '}' && groups[groups.length - 1] === 'brace') {
      closeGroup();
      word += char;
      inWord = true;
    } else if (char === '{' && !inExpansion() && (!inWord || (dialect === 'powershell' && !wordQuoted
      && (word === '.' || HASHTABLE_KEY_START.test(word) || opensScriptBlock(word))))
      && (dialect === 'powershell' || next === undefined || /\s/.test(next))) {
      // a command group or script block: { git stash; } in bash, ForEach-Object { git stash } in PowerShell.
      // A glued { (brace expansion {a,b}, a PowerShell @{ } hashtable) stays part of the word; PowerShell's .{ } is
      // the dot-source operator before a script block, as . { } is, and a hashtable key's ={ opens one
      // (Select-Object @{n='x';e={Remove-Item $_}} runs it for each item); so does a { glued to ForEach-Object, Where-Object,
      // % or ? (Where-Object{ ... }, %{ ... }).
      openGroup('block');
      pushOp('{');
    } else if (char === '}' && groups[groups.length - 1] === 'block') {
      // pushOp first flushes the pending word, so git stash} closes the block after the stash word
      closeGroup();
      pushOp('}');
    } else if (char === ')' && dialect === 'powershell' && levels[levels.length - 1].wordParens > 0) {
      // the ) of a ( that stays in its word ($s.Replace('a', 'b'), see gluedParenKind): no group closes
      levels[levels.length - 1].wordParens--;
      pushOp(char, { opener: null, gluedAfter: next !== undefined && !/[\s;&|()<>]/.test(next), wordParen: true });
    } else if (char === ')') {
      const closesArithmetic = groups[groups.length - 1] === 'arithmetic' && next === ')';
      const opener = closeGroup();
      if (opener) opener.body = text.slice(opener.start + 2, index);
      // gluedAfter: a word starts right after the ) and continues the word of the substitution ($(echo gi)t)
      pushOp(char, { opener, gluedAfter: next !== undefined && !/[\s;&|()<>]/.test(next) });
      if (closedLevel && closedLevel.listStart >= 0) closeList(closedLevel, next !== undefined && !LITERAL_GROUP_FOLLOWERS.test(next));
      if (closesArithmetic) {
        masked += next;
        index++;
        pushOp(')');
      }
    } else if (char === '@' && next === '(' && dialect === 'powershell' && (!inWord || gluedParenKind(index) === 'group')) {
      // a PowerShell array @( ) is a command group like ( ), glued to a word too (see gluedParenKind; closeList for
      // a list of literals)
      openGroup('group');
      pushOp('@(');
      masked += next;
      index++;
    } else if (char === '(' && dialect === 'powershell' && inWord && !POWERSHELL_CAST_WORD.test(word)
      && (parenKind = gluedParenKind(index)) !== 'group') {
      // a ( in a word's brackets or a method call's (see gluedParenKind): the text of one in brackets runs, once for
      // the outermost such ( so nested ones are not read again here. A method call in an argument (git 'stash'.Trim())
      // gives a value the hook cannot read: the word is marked (see withComputedMethodCalls).
      if (parenKind === 'method' && !atExpressionStart()) wordMethodCall = true;
      if (wordNesting > 0 && index > inlineGroupEnd) {
        inlineGroupEnd = closingParen(text, index, escapeChar);
        substitutions.push(text.slice(index + 1, inlineGroupEnd));
      }
      levels[levels.length - 1].wordParens++;
      wordNesting++;
      word += char;
    } else if (char === '(' && !posix && !inWord && (powershellHomeEnd = takeHomeSubstitution(index, index)) >= 0) {
      // PowerShell (Resolve-Path ~) and (Resolve-Path ~).Path print the home folder: ~ in the word
      index = powershellHomeEnd - 1;
    } else if (char === '(' && (!inWord || (posix && next === '(')
      || (!posix && POWERSHELL_CAST_WORD.test(word)) || dialect === 'powershell')) {
      // (( also opens arithmetic when glued to a word: for((i=0; ...)), if((x << y)); bash only.
      // In PowerShell/cmd a [type] cast glued before ( wraps a command group: [void](git stash); PowerShell opens one
      // after any word but a method name or the word's own brackets (gluedParenKind)
      const opensArithmetic = posix && next === '(';
      openGroup(opensArithmetic ? 'arithmetic' : 'group');
      pushOp(char);
      if (opensArithmetic) {
        masked += next;
        index++;
        pushOp('(');
      }
    } else {
      if (char === '$') {
        dollarIndex = index;
        if (dialect !== 'cmd' && VARIABLE_START.test(next || '')) wordRefs.push({ offset: word.length, kind: 'variable', quoted: false });
      }
      // a { outside quotes and outside ${ }: bash's brace expansion {a,b} (PowerShell and cmd have none)
      if (char === '{' && posix) wordBraces = true;
      if (dialect === 'powershell') {
        if (char === ',' && wordNesting === 0) wordCommas.push(word.length);
        if ('([{'.includes(char)) wordNesting++;
        else if (']}'.includes(char)) wordNesting = Math.max(0, wordNesting - 1);
      }
      word += char;
      inWord = true;
    }
  }
  position = text.length;
  pushWord();
  return { tokens, masked, aligned: alignedMask(masked, maskShifts), substitutions };
}

// A PowerShell word that takes a script block glued to it: Where-Object{, ForEach-Object{, %{, ?{.
function opensScriptBlock(word) {
  const name = commandName(word);
  return FOREACH_COMMANDS.has(name) || PROCESS_FILTER_COMMANDS.has(name);
}

// The parts of a word between the commas at `offsets` (a,b, -> a, b and an empty last part).
function splitAtOffsets(word, offsets) {
  const parts = [];
  let from = 0;
  offsets.forEach(offset => {
    parts.push(word.slice(from, offset));
    from = offset + 1;
  });
  parts.push(word.slice(from));
  return parts;
}

// The list items a PowerShell word holds (a,b and '.env','x.txt' hold two; a, ends in an empty item that a comma
// joins to the next word), or null for a word that is no list or whose value changed after the lexer split it.
function listItemsOf(token) {
  return token.items && token.items.join(',') === token.value ? token.items : null;
}

// PowerShell words as the shell binds them: the words a comma joins ('reset', '--hard' or a.txt ,b.txt) are one
// value. One entry per value: the words it takes (`count`), its items (empty ones dropped) and whether it is a list.
// A word's comma is one its lexer items show: its first item is empty when it starts with a comma, its last when it
// ends with one; a list word joined by the lexer (`literalList`) has neither.
function commaRuns(tokens) {
  const runs = [];
  let joinsNext = false;
  for (const token of tokens) {
    const parts = listItemsOf(token) || [token.value];
    const commaParts = !token.literalList && parts.length > 1;
    const run = joinsNext || (commaParts && parts[0] === '' && runs.length > 0) ? runs[runs.length - 1] : null;
    const items = parts.filter(part => part !== '');
    if (run) {
      run.count++;
      run.items.push(...items);
      run.list = true;
    } else {
      runs.push({ count: 1, items, list: parts.length > 1 || Boolean(token.literalList) });
    }
    joinsNext = commaParts && parts[parts.length - 1] === '';
  }
  return runs;
}

// The arguments of a PowerShell command as it binds them (see commaRuns): { value, items, words, fromGroup } with the
// items of a list (null for a plain word), the words it takes as written and whether its first word is a literal of
// a group after the command (see withGroupArguments); a list's value is its items joined by commas.
function powershellArguments(argTokens) {
  const bound = [];
  let position = 0;
  for (const run of commaRuns(argTokens)) {
    const token = argTokens[position];
    const value = run.list && run.count > 1 ? run.items.join(',') : token.value;
    const words = argTokens.slice(position, position + run.count).map(word => word.value);
    bound.push({ value, items: run.list ? run.items : null, words, fromGroup: Boolean(token.fromGroup) });
    position += run.count;
  }
  return bound;
}

// The items of a ( ) or @( ) whose words (`content`) are only literals: quoted texts, numbers and variables joined by
// commas, ; or line breaks, and lists of that kind already joined into one word (@(@('a'), 'b')); null when it holds
// anything else (a command, an operator, a group, two literals with no comma between them). `text` is the lexed text,
// where each word's source is read.
function literalListItems(content, text) {
  const items = [];
  let statement = [];
  const endStatement = () => {
    const runs = commaRuns(statement);
    statement = [];
    if (runs.length > 1) return false;
    if (runs.length === 1) items.push(...runs[0].items);
    return true;
  };
  for (const token of content) {
    if (token.type === 'op' && (token.value === ';' || token.value === '\n')) {
      if (!endStatement()) return null;
      continue;
    }
    if (token.type !== 'word' || !isLiteralWord(token, text)) return null;
    statement.push(token);
  }
  return endStatement() ? items : null;
}

// A word of a PowerShell list that is only literals (see LITERAL_LIST_WORD), or a list the lexer joined.
function isLiteralWord(token, text) {
  if (token.literalList) return true;
  if (token.computedList) return false;
  const source = text.slice(token.start, token.end).replace(SMART_SINGLE_QUOTES, "'").replace(SMART_DOUBLE_QUOTES, '"')
    .replace(LITERAL_HERE_STRING, "''");
  return LITERAL_LIST_WORD.test(source);
}

// The literal items one word of a PowerShell ( ) holds ('reset', gives reset; a computed list word the literals it
// holds), for the reading of a Start-Process list with its literals only (see analyzeCommand); none for any other word.
function literalWordItems(token, text) {
  if (token.type !== 'word') return [];
  if (token.computedList) return token.literalItems;
  if (!isLiteralWord(token, text)) return [];
  return (listItemsOf(token) || [token.value]).filter(item => item !== '');
}

function statementStartsProcess(words) {
  const wordTokens = words.filter(token => token.type === 'word');
  const assignment = powershellAssignment(wordTokens);
  const valueTokens = assignment ? assignment.valueTokens : wordTokens;
  // the dot-source operator runs the command after it: . Start-Process git, $p = . saps git
  const dotSourced = valueTokens.length > 1 && !valueTokens[0].quoted && valueTokens[0].value === '.';
  const first = valueTokens[dotSourced ? 1 : 0];
  return Boolean(first) && START_PROCESS_COMMANDS.has(commandName(first.value));
}

// A single < (no heredoc or here-string <<) is input redirection in bash and cmd; PowerShell has none.
function opensInputRedirect(text, index, dialect) {
  if (dialect === 'powershell' || text[index] !== '<') return false;
  return text[index + 1] !== '<' && text[index - 1] !== '<';
}

// Inside "...": bash runs `...` and $( ) (not $(( arithmetic)), PowerShell runs $( ); cmd has neither.
function opensQuotedSubstitution(text, index, dialect) {
  const char = text[index];
  if (dialect === 'posix' && char === '`') return true;
  if (dialect === 'cmd' || char !== '$' || text[index + 1] !== '(') return false;
  return !(dialect === 'posix' && text[index + 2] === '(');
}

// Groups tokens into simple commands: words, redirection targets, heredocs and here-strings. `before` and `after`
// name the separator joining a command to its neighbours: one operator, 'mixed' for several different ones, 'start'/'end'.
// `opensBefore` and `closesAfter` count the posix ( ) subshells that open right before a command and close right
// after it (a 'mixed' link hides them).
function splitCommands(tokens, dialect = 'posix') {
  const newCommand = () => ({ words: [], redirectTargets: [], redirectTokens: [], inputs: [], heredocs: [], hereStrings: [], before: 'start',
    after: 'end', opensBefore: 0, closesAfter: 0 });
  const all = [];
  let current = newCommand();
  const tracker = subshellTracker();
  let previousOp = null;
  // bash runs the output of a $( ) that stands where a command name goes ($(echo git) push): the command after its )
  // starts with that substitution as one computed word, and a word glued to the ) continues it ($(echo gi)t).
  const commandNameGroups = [];
  let glueNextWord = false;
  // echo x > $(echo src)/x.txt: the target is the substitution's output (with a word glued after its ) ), read like the
  // quoted "$(echo src)/x.txt"; `pendingRedirect` is the slot the next $( fills, `glueRedirect` the slot a glued word joins
  let pendingRedirect = null;
  let glueRedirect = null;
  // { } blocks open around the current command; with the ( ) and $( ) frames: its groupDepth (an assignment in a
  // group may not run, or runs in a subshell)
  let blockDepth = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type === 'op' && token.value === '{') blockDepth++;
    if (token.type === 'op' && token.value === '}') blockDepth = Math.max(0, blockDepth - 1);
    if (token.type === 'op' && SEPARATOR_OPS.has(token.value)) {
      const substitution = dialect === 'posix' && token.value === '$(' && !token.arithmetic && token.start !== undefined;
      const namesCommand = substitution && !token.glued
        && current.words.length === commandStart(current.words.map(word => word.value));
      const outer = current;
      // bash <(...): the command reads a file a <( ) group's output fills
      if (token.process === '<') current.afterInputProcess = true;
      // cat x | tee >(bash): the command writes into the group, whose first command reads that output
      if (token.process === '>') current.afterOutputProcess = true;
      tracker.finish(current);
      tracker.operator(token.value, previousOp);
      // (the ) of a PowerShell method call, $s.Replace('a', 'b'), is told apart for groupStatements: WORD_PAREN)
      all.push(current, token.wordParen ? WORD_PAREN : token.value);
      current = newCommand();
      glueNextWord = false;
      glueRedirect = null;
      if (token.value === '$(' || token.value === '(' || token.value === '@(') {
        const redirect = substitution && pendingRedirect ? { command: pendingRedirect.command, slot: pendingRedirect.slot } : null;
        commandNameGroups.push({ namesCommand, outer: substitution && !namesCommand && !redirect ? outer : null, glued: token.glued, redirect });
        pendingRedirect = null;
      }
      const group = token.value === ')' && token.opener ? commandNameGroups.pop() : null;
      if (token.value === ')' && !token.opener && commandNameGroups.length > 0) commandNameGroups.pop();
      if (group && group.namesCommand) {
        const value = `$(${token.opener.body ?? ''})`;
        current.words.push({ type: 'word', value, quoted: false, expansions: [value],
          refs: [{ offset: 0, kind: 'substitution', body: token.opener.body ?? '', length: value.length }], braces: false });
        glueNextWord = Boolean(token.gluedAfter);
      } else if (group && group.redirect) {
        const value = `$(${token.opener.body ?? ''})`;
        const { command: owner, slot } = group.redirect;
        owner.redirectTargets[slot] = value;
        owner.redirectTokens[slot] = { type: 'word', value, quoted: false, expansions: [value],
          refs: [{ offset: 0, kind: 'substitution', body: token.opener.body ?? '', length: value.length }], braces: false };
        glueRedirect = token.gluedAfter ? group.redirect : null;
      } else if (group && group.outer) {
        // a word glued after the ) continues the substitution's word in a fragment of its own: left as it is
        if (!token.gluedAfter) addLiteralOutput(group.outer, token.opener.body ?? '', group.glued, dialect);
      }
    } else if (token.type === 'word' && glueNextWord) {
      const computed = current.words[current.words.length - 1];
      const offset = computed.value.length;
      computed.value += token.value;
      computed.quoted = token.quoted;
      computed.expansions = [...computed.expansions, ...(token.expansions || [])];
      computed.refs = [...computed.refs, ...(token.refs || []).map(ref => ({ ...ref, offset: ref.offset + offset }))];
      computed.braces = Boolean(token.braces);
      glueNextWord = false;
    } else if (token.type === 'word' && glueRedirect) {
      const owner = glueRedirect.command;
      const written = owner.redirectTokens[glueRedirect.slot];
      const offset = written.value.length;
      written.value += token.value;
      owner.redirectTargets[glueRedirect.slot] = written.value;
      written.expansions = [...written.expansions, ...(token.expansions || [])];
      written.refs = [...written.refs, ...(token.refs || []).map(ref => ({ ...ref, offset: ref.offset + offset }))];
      glueRedirect = null;
    } else if (token.type === 'op' && token.value === 'redir') {
      const target = tokens[index + 1];
      if (target && target.type === 'word') {
        current.redirectTargets.push(target.value);
        current.redirectTokens.push(target);
        index++;
      } else if (dialect === 'posix' && target && target.type === 'op' && target.value === '$(' && !target.arithmetic && target.start !== undefined) {
        // the $( ) after it fills this slot (see pendingRedirect)
        pendingRedirect = { command: current, slot: current.redirectTargets.length };
        current.redirectTargets.push('$(');
        current.redirectTokens.push({ type: 'word', value: '$(', quoted: false, expansions: [], refs: [], braces: false });
      }
    } else if (token.type === 'op' && token.value === 'input') {
      const source = tokens[index + 1];
      if (source && source.type === 'word') {
        current.inputs.push(source.value);
        index++;
      }
    } else if (token.type === 'op' && token.value === 'herestring') {
      const hereString = tokens[index + 1];
      if (hereString && hereString.type === 'word') {
        current.hereStrings.push(hereString.value);
        index++;
      }
    } else if (token.type === 'word') {
      if (current.words.length === 0) {
        tracker.firstWord(token.value);
        current.groupDepth = tracker.depth() + blockDepth;
      }
      current.words.push(token);
    } else if (token.type === 'heredoc') {
      current.heredocs.push(token.heredoc);
    }
    previousOp = token.type === 'op' ? token.value : null;
  }
  tracker.finish(current);
  all.push(current);
  const commands = [];
  let operators = [];
  let rawOperators = [];
  all.forEach(item => {
    if (typeof item === 'string') {
      operators.push(item === WORD_PAREN ? ')' : item);
      rawOperators.push(item);
      return;
    }
    if (isEmptyCommand(item)) return;
    const link = operators.length > 0 && operators.every(operator => operator === operators[0]) ? operators[0] : 'mixed';
    const previous = commands[commands.length - 1];
    if (previous) {
      previous.after = link;
      previous.afterOperators = operators;
      previous.afterRawOperators = rawOperators;
      // the guard check looks at what follows a ( ): (Get-Item x).Length reads a property of it
      previous.next = item;
    }
    // the command before, for a PowerShell ( ) that is an argument of it: gc (gi .env)
    item.previous = previous;
    if (previous || operators.length > 0) item.before = link;
    item.beforeOperators = operators;
    item.beforeRawOperators = rawOperators;
    // PowerShell's call operator & right before the command ($g = 'git'; & $g stash links it by ; and &)
    item.afterAmpersand = operators[operators.length - 1] === '&';
    operators = [];
    rawOperators = [];
    commands.push(item);
  });
  return commands;
}

// git $(echo stash): the literal output of a $( ) in an argument becomes the command's next words; when the $( is
// glued to the word before it (x=$(echo git)) the output completes that word, which is then marked `substituted` (no
// computed value). A $( ) whose output the hook cannot read leaves the command as it is.
function addLiteralOutput(command, body, endsWord, dialect) {
  const output = literalOutput(body, dialect);
  // eval "$(ssh-agent -s)" runs the shell setup the tool prints
  if (output === null && ENV_SETUP_BODY.test(body.trim())) command.afterEnvSetup = true;
  if (output === null) return;
  // the words as written, for the asks a computed word gets (writtenWords): the output only adds words to check
  if (!command.writtenWords) command.writtenWords = command.words.map(token => ({ ...token }));
  // the $( right after the command (its `after`) is read: eval $(echo git status) runs known text
  command.afterResolved = true;
  const last = command.words[command.words.length - 1];
  if (endsWord && last) {
    last.value += output;
    last.substituted = true;
    return;
  }
  output.split(/\s+/).filter(Boolean).forEach(value => command.words.push({ type: 'word', value, quoted: false, expansions: [],
    refs: [], braces: false }));
}

function isEmptyCommand(command) {
  return command.words.length === 0 && command.redirectTargets.length === 0 && command.inputs.length === 0
    && command.heredocs.length === 0 && command.hereStrings.length === 0;
}

// Counts posix subshells for splitCommands. A ( opens one; the ( and ) of $( ), <( ), >( ) and $(( )) do not, and
// neither does the ) ending a case pattern (case x in a) ...) or a stray ), so only a subshell's own ) closes one.
function subshellTracker() {
  const frames = [{ subshell: false, openCases: 0 }];
  let opensPending = 0;
  let lastCommand = null;
  return {
    // a command ends: the subshells opened since the last command with content open before it
    finish(command) {
      if (isEmptyCommand(command)) return;
      command.opensBefore = opensPending;
      opensPending = 0;
      lastCommand = command;
    },
    // the ( ) and $( ) frames open around the next command
    depth() {
      return frames.length - 1;
    },
    firstWord(word) {
      const frame = frames[frames.length - 1];
      if (word === 'case') frame.openCases++;
      else if (word === 'esac' && frame.openCases > 0) frame.openCases--;
    },
    operator(value, previousOp) {
      const frame = frames[frames.length - 1];
      if (value === '(' || value === '@(' || value === '$(') {
        // the second ( of $(( belongs to the substitution
        const subshell = (value === '(' || value === '@(') && previousOp !== '$(';
        frames.push({ subshell, openCases: 0 });
        if (subshell) opensPending++;
        return;
      }
      if (value !== ')' || frame.openCases > 0 || frames.length === 1) return;
      frames.pop();
      if (frame.subshell && lastCommand) lastCommand.closesAfter++;
    },
  };
}

// The index of the program cmd's start runs, from `index` (the word after start): past a title (an empty or quoted
// word with a space, which start reads as the window title) and its /switches, three of which take a value.
function cmdStartProgramIndex(words, index) {
  let cursor = index;
  if (cursor < words.length && (words[cursor] === '' || /\s/.test(words[cursor]))) cursor++;
  while (cursor < words.length && /^\/\/?[a-z]+$/i.test(words[cursor])) {
    const switchName = words[cursor].replace(/^\/+/, '').toLowerCase();
    cursor++;
    if (CMD_START_VALUE_SWITCHES.has(switchName)) cursor++;
  }
  return cursor;
}

function skipFlags(words, start, valueFlags) {
  let index = start;
  while (index < words.length && words[index].startsWith('-')) {
    const flag = words[index];
    index++;
    if (valueFlags.includes(flag)) index++;
  }
  return index;
}

// node [node flags] <...>/heavy.mjs [--pwsh] -- <command>: index of the command; -1 when the script is not heavy.mjs.
// heavy.mjs refuses a call without --, but the words after the script are still checked as the command then, so a
// blocked command is never let through by leaving the -- out. A single word after it is a whole command line in Git
// Bash or, with --pwsh, PowerShell syntax: it goes to `wrapped`.
function heavyCommandStart(words, index, wrapped) {
  let scriptIndex = index + 1;
  while (scriptIndex < words.length && words[scriptIndex].startsWith('-')) scriptIndex++;
  if (commandName(words[scriptIndex] || '') !== HEAVY_SCRIPT) return -1;
  const separator = words.indexOf('--', scriptIndex + 1);
  const start = separator < 0 ? scriptIndex + 1 : separator + 1;
  if (wrapped && start === words.length - 1) {
    wrapped.text = words[start];
    wrapped.dialect = words.slice(scriptIndex + 1, start).includes('--pwsh') ? 'powershell' : 'posix';
  }
  return start;
}

// The env short flag in a group (-iS, -vu NAME) that takes a value: the first of -u, -C and -S; the rest of the
// group is its value, or the next word when nothing follows. Null when the group holds none.
function envValueFlag(flag) {
  if (!/^-[^-]/.test(flag)) return null;
  for (let position = 1; position < flag.length; position++) {
    if (ENV_VALUE_LETTERS.includes(flag[position])) {
      return { letter: flag[position], gluedValue: flag.slice(position + 1) };
    }
  }
  return null;
}

// The text of env -S <text> / -S<text> / -iS <text> / --split-string[=]<text> with the words after it, which env
// splits into a command line; null when `flag` is no split-string flag.
function envSplitText(words, flagIndex) {
  const flag = words[flagIndex];
  const valueFlag = envValueFlag(flag);
  let text = null;
  if (valueFlag && valueFlag.letter === 'S') text = valueFlag.gluedValue;
  else if (flag === '--split-string') text = '';
  else if (flag.startsWith('--split-string=')) text = flag.slice('--split-string='.length);
  if (text === null) return null;
  const separate = text === '' && !flag.startsWith('--split-string=');
  if (separate) text = words[flagIndex + 1] === undefined ? '' : words[flagIndex + 1];
  return [text, ...words.slice(flagIndex + (separate ? 2 : 1))].join(' ');
}

// True when an env flag takes the next word as its value: -u NAME, -C DIR (alone or ending a group), --unset, --chdir.
function envFlagTakesNextWord(flag) {
  if (ENV_LONG_VALUE_FLAGS.has(flag)) return true;
  const valueFlag = envValueFlag(flag);
  return Boolean(valueFlag) && valueFlag.gluedValue === '';
}

// Skips VAR=value assignments, statement keywords ({, !, if, then, do, ..., builtin) and wrapper words
// (time, timeout, nice, env, xargs, npx, sudo, winpty, mise x --, node heavy.mjs --, ...).
// A wrapper holding the command as one text (env -S, heavy.mjs -- '<text>') stores it in `wrapped`.
function commandStart(words, wrapped = null, dialect = 'posix') {
  let index = 0;
  for (;;) {
    while (index < words.length && ASSIGNMENT.test(words[index])) index++;
    const word = (words[index] || '').toLowerCase();
    const heavyStart = commandName(word) === 'node' ? heavyCommandStart(words, index, wrapped) : -1;
    if (dialect === 'powershell' && POWERSHELL_ASSIGNMENT_TARGET.test(word)
      && POWERSHELL_ASSIGNMENT_OPS.has(words[index + 1])) {
      index += 2;
    } else if (dialect === 'powershell' && POWERSHELL_GLUED_ASSIGNMENT_WORD.test(word) && index + 1 < words.length) {
      // $f= git stash
      index++;
    } else if (STATEMENT_KEYWORDS.has(word)) {
      index++;
    } else if (heavyStart >= 0) {
      index = heavyStart;
    } else if (dialect === 'powershell' && START_PROCESS_COMMANDS.has(commandName(word.replace(POWERSHELL_GLUED_ASSIGNMENT_PREFIX, '')))) {
      if (wrapped) {
        const inner = startProcessInner(words, index);
        if (inner) Object.assign(wrapped, { text: inner, dialect: 'powershell' });
      }
      return words.length;
    } else if (dialect !== 'powershell' && commandName(word) === 'start') {
      // cmd's start (Git Bash's start runs it too): start ["title"] [/b /min /d <dir> ...] <program> <args>
      index = cmdStartProgramIndex(words, index + 1);
    } else if (dialect === 'cmd' && word === 'call') {
      index++;
    } else if (commandName(word) === 'ssh-agent') {
      index = skipFlags(words, index + 1, SSH_AGENT_VALUE_FLAGS);
    } else if (word === 'mise' && MISE_EXEC_WORDS.has((words[index + 1] || '').toLowerCase())) {
      const separator = words.indexOf('--', index + 2);
      if (separator < 0) return index;
      index = separator + 1;
    } else if (word === 'wsl') {
      index = skipFlags(words, index + 1, WSL_VALUE_FLAGS);
    } else if (['time', 'command', 'nohup', 'winpty', 'coproc'].includes(word)) {
      // coproc git push runs git push; coproc NAME { ... } runs the group, which the lexer splits off
      index = skipFlags(words, index + 1, []);
    } else if (word === 'exec') {
      // exec -a NAME cmd: NAME is the name the command runs under, not the command
      index = skipFlags(words, index + 1, ['-a']);
    } else if (word === 'stdbuf') {
      index = skipFlags(words, index + 1, ['-i', '-o', '-e']);
    } else if (word === 'sudo') {
      index = skipFlags(words, index + 1, SUDO_VALUE_FLAGS);
    } else if (word === 'timeout') {
      index = skipFlags(words, index + 1, ['-k', '-s', '--kill-after', '--signal']);
      if (/^\d/.test(words[index] || '')) index++;
    } else if (word === 'nice') {
      index = skipFlags(words, index + 1, ['-n', '--adjustment']);
    } else if (word === 'env') {
      index++;
      while (index < words.length && (words[index].startsWith('-') || ASSIGNMENT.test(words[index]))) {
        const splitText = envSplitText(words, index);
        if (splitText !== null) {
          if (wrapped) Object.assign(wrapped, { text: splitText, dialect: 'posix' });
          return words.length;
        }
        const flag = words[index];
        index++;
        if (envFlagTakesNextWord(flag)) index++;
      }
    } else if (word === 'xargs') {
      index = skipFlags(words, index + 1, XARGS_VALUE_FLAGS);
    } else if (['npx', 'bunx', 'pnpx'].includes(commandName(word))) {
      // npx -c 'git push': the value is a command line
      const callText = commandName(word) === 'npx' ? npmCallText(words, index + 1) : null;
      if (callText !== null) {
        if (wrapped) Object.assign(wrapped, { text: callText, dialect: 'posix' });
        return words.length;
      }
      index = skipFlags(words, index + 1, ['-p', '--package']);
    } else if (packageExecIndex(words, index) >= 0) {
      const subcommand = packageExecIndex(words, index);
      const callText = commandName(word) === 'npm' ? npmCallText(words, subcommand + 1) : null;
      if (callText !== null) {
        if (wrapped) Object.assign(wrapped, { text: callText, dialect: 'posix' });
        return words.length;
      }
      index = skipFlags(words, subcommand + 1, PACKAGE_EXEC_VALUE_FLAGS);
    } else if (commandName(word) === 'uvx') {
      index = skipFlags(words, index + 1, UV_RUN_VALUE_FLAGS);
    } else if (commandName(word) === 'uv' && uvRunIndex(words, index) >= 0) {
      index = skipFlags(words, uvRunIndex(words, index) + 1, UV_RUN_VALUE_FLAGS);
    } else if (commandName(word) === 'corepack' && COREPACK_TOOLS.has(commandName(words[index + 1] || ''))) {
      index++;
    } else {
      return index;
    }
  }
}

function commandName(word) {
  const parts = word.split(/[\\/]/);
  const base = parts.pop().toLowerCase();
  // PowerShell finds npm.ps1 (and a .com) on the PATH by its bare name; a path to a script is that script
  const bareName = parts.length === 0 ? base.replace(/\.(ps1|com)$/, '') : base;
  return bareName.replace(/\.(exe|cmd|bat)$/, '').replace(/(.)@.*$/, '$1');
}

// npm --yes exec, pnpm -r exec, yarn workspace web exec, bun --cwd x x: the index of the package manager's exec
// subcommand after its flags (a PACKAGE_VALUE_FLAGS flag takes the next word) and yarn's workspace <name>; -1 when the
// subcommand is no exec one.
function packageExecIndex(words, index) {
  const name = commandName(words[index] || '');
  const subcommands = PACKAGE_EXEC_SUBCOMMANDS.get(name);
  if (!subcommands) return -1;
  const valueFlags = PACKAGE_VALUE_FLAGS.get(name);
  let position = index + 1;
  while (position < words.length) {
    const word = words[position];
    if (name === 'yarn' && word === 'workspace') position += 2;
    else if (word.startsWith('-') && word.length > 1) position += valueFlags.has(word) ? 2 : 1;
    else break;
  }
  return subcommands.has((words[position] || '').toLowerCase()) ? position : -1;
}

// npm exec -c 'git push', npx --call='git push': the command line of the -c/--call value among the flags from `from`
// on; null without one.
function npmCallText(words, from) {
  for (let position = from; position < words.length; position++) {
    const word = words[position];
    if (word === '--' || !word.startsWith('-')) return null;
    if (NPM_EXEC_CALL_FLAGS.has(word)) return words[position + 1] ?? '';
    if (word.startsWith('--call=')) return word.slice('--call='.length);
    if (PACKAGE_EXEC_VALUE_FLAGS.includes(word)) position++;
  }
  return null;
}

// uv --directory x run, uv tool run: the index of run after uv's global flags; -1 when uv runs no command.
function uvRunIndex(words, index) {
  let position = skipFlags(words, index + 1, UV_GLOBAL_VALUE_FLAGS);
  if (words[position] === 'tool') position = skipFlags(words, position + 1, UV_GLOBAL_VALUE_FLAGS);
  return words[position] === 'run' ? position : -1;
}

// A PowerShell parameter word (-Arg, -ArgumentList, -File:x) is an unambiguous prefix of `full`.
function psParameterPrefix(word, full) {
  const name = word.toLowerCase().split(':')[0];
  return name.length >= 2 && name.startsWith('-') && full.startsWith(name);
}

// A Start-Process -ArgumentList value: 'stash', stash,pop or @('stash','pop') split into separate argument words.
function splitArgumentList(word) {
  const array = /^@?\((.*?)\)?$/.exec(word);
  const text = array ? array[1] : word;
  return text.split(',').map(part => part.trim()).filter(Boolean);
}

// Start-Process git -ArgumentList 'stash' -Wait: the inner command text (the file then its arguments), or null.
// A list with a space around a comma ('reset', '--hard' or 'reset' ,'--hard') arrives as several words: they are one
// value, joined while a comma ends one word or starts the next. -ArgumentList:'stash' holds its value; -Wait:$true too.
function startProcessInner(words, index) {
  const rest = words.slice(index + 1);
  let filePath = null;
  const argumentWords = [];
  const positionals = [];
  let position = 0;
  const takeList = first => {
    let value = first;
    while (position + 1 < rest.length && (value.endsWith(',') || rest[position + 1].startsWith(','))) value += `,${rest[++position]}`;
    return value;
  };
  for (; position < rest.length; position++) {
    const word = rest[position];
    // Start-Process pwsh '-c git push': a quoted argument list with spaces is no parameter
    if (word.startsWith('-') && word.length > 1 && !/\s/.test(word)) {
      const colon = word.indexOf(':');
      const glued = colon >= 0 ? word.slice(colon + 1) : '';
      const hasValue = glued !== '' || rest[position + 1] !== undefined;
      const takeValue = () => takeList(glued !== '' ? glued : rest[++position]);
      const valueParam = START_PROCESS_VALUE_PARAMS.find(param => psParameterPrefix(word, param));
      if (valueParam === '-filepath' && hasValue) filePath = takeValue();
      else if ((psParameterPrefix(word, '-argumentlist') || psParameterPrefix(word, '-args')) && hasValue) {
        argumentWords.push(...splitArgumentList(takeValue()));
      } else if ((valueParam || word.endsWith(':')) && glued === '') {
        position++;
      }
    } else {
      positionals.push(takeList(word));
    }
  }
  // the positional words fill -FilePath, then -ArgumentList; with -FilePath named the first one is the list
  const listPosition = filePath === null ? 1 : 0;
  if (filePath === null) filePath = positionals[0];
  if (argumentWords.length === 0 && positionals.length > listPosition) argumentWords.push(...splitArgumentList(positionals[listPosition]));
  return filePath ? [filePath, ...argumentWords].join(' ') : null;
}

// A cluster of short flags (-nm) whose first value-taking flag is its last letter takes the next word as that value
// (-nm 1); one with letters after it holds the value itself (-m1n).
function clusterTakesNextWord(arg, valueFlags) {
  if (arg.startsWith('--') || arg.length < 3) return false;
  const letters = [...arg.slice(1)];
  return letters.findIndex(letter => valueFlags.has(`-${letter}`)) === letters.length - 1;
}

// The first value-taking flag letter of a short-flag cluster or single short flag (-ne -> e), else null.
function firstValueLetter(arg, valueFlags) {
  if (!/^-[^-]/.test(arg)) return null;
  return [...arg.slice(1)].find(letter => valueFlags.has(`-${letter}`)) || null;
}

// Non-flag arguments, skipping the values of flags that take one; `clusters` also reads short-flag clusters.
// After -- every word is an argument, a dash word too (rg -- -x C:/ searches C:/ for -x).
function positionals(args, valueFlags, stopFlags = new Set(), clusters = false) {
  const result = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (stopFlags.has(arg)) break;
    if (arg === '--') {
      result.push(...args.slice(index + 1));
      break;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      if (valueFlags.has(arg) || (clusters && clusterTakesNextWord(arg, valueFlags))) index++;
      continue;
    }
    result.push(arg);
  }
  return result;
}

function searchRoots(name, args) {
  if (name === 'rg') {
    // -e and -f (also in a cluster: -ne x, -efoo) give the pattern, so every positional is a root
    const explicitPattern = args.some(arg => ['--regexp', '--file', '--files', '--type-list'].includes(arg) || /^--(regexp|file)=/.test(arg)
      || ['e', 'f'].includes(firstValueLetter(arg, RG_VALUE_FLAGS)));
    const words = positionals(args, RG_VALUE_FLAGS, new Set(), true);
    return explicitPattern ? words : words.slice(1);
  }
  if (name === 'fd') {
    const roots = [];
    const bases = [];
    args.forEach((arg, index) => {
      const glued = FD_ROOT_FLAG_VALUE.exec(arg);
      const flag = glued ? `--${glued[1]}` : arg;
      const value = glued ? glued[2] : args[index + 1];
      if (!(glued || FD_ROOT_FLAGS.has(arg)) || !value) return;
      roots.push(value);
      if (flag === '--base-directory') bases.push(value);
    });
    // fd enters the --base-directory first: its relative roots start there, not in the working directory
    const positionalRoots = positionals(args, new Set([...FD_VALUE_FLAGS, ...FD_ROOT_FLAGS]), FD_STOP_FLAGS, true).slice(1);
    const underBase = root => (bases.length === 0 || FD_ABSOLUTE_ROOT.test(root) ? [root] : bases.map(base => `${base}/${root}`));
    return roots.concat(positionalRoots.flatMap(underBase));
  }
  const words = positionals(args, AST_GREP_VALUE_FLAGS, new Set(), true);
  return AST_GREP_SUBCOMMANDS.has(words[0]) ? words.slice(1) : words;
}

// A search of a drive root or the home folder is refused; so is a search of a folder that holds another client's
// folder (the temp root holds every client's temp folder), which would read that folder too. No root: the working
// directory is searched. A root with glob characters is checked as every folder it matches.
function checkSearchRoots(name, args, context) {
  const roots = searchRoots(name, args);
  if (roots.some(root => BAD_SEARCH_ROOT.test(root))) stop('search root is a drive root or home', 'scope the search to the project folder');
  // fd lists names only; rg and grep read every file's contents, so the home folder (C:/Users/x, or cd ~ first) is
  // no exemption for them
  // ... unless its names are handed on (fd | xargs cat reads every file it lists)
  const homeExempt = name === 'fd' && !context.fdNamesHandedOn;
  for (const root of roots.length > 0 ? roots : ['.']) {
    stopWhenOutOfTime();
    // bash makes /{tmp,x} into /tmp and /x without checking that they exist
    const alternatives = foreign.braceAlternatives(root);
    if (alternatives.truncated) stop('search root has too many {...} alternatives to check', 'name the folders to search');
    for (const alternative of alternatives) {
      const folders = SEARCH_GLOB_CHARACTER.test(alternative)
        ? globPaths(lib.normalizeSlashes(alternative), context.pathDirectories, { left: MAX_GLOB_MATCHES })
        : [foreign.directoryOf(alternative, context.pathDirectories)];
      // a drive root also when it is spelled D:/. or D:/x/.., or is the working directory (cd / is Git Bash's root)
      if (folders.some(folder => folder && DRIVE_ROOT_FOLDER.test(lib.normalizeSlashes(folder)))) {
        stop('search root is a drive root or home', 'scope the search to the project folder');
      }
      for (const folder of folders.filter(Boolean)) {
        if (foreign.foreignRootOfPath(folder)) refuseForeign(root);
        // the root only holds another client's folders: the search is too wide, it is no foreign path
        if (foreign.foreignRootBelow(folder, homeExempt)) {
          stop(`search root ${root} holds another agent client's folders`, 'scope the search to the project folder');
        }
      }
    }
  }
}

// A folder entry a glob matched: { name, linked } (linked: a junction or link, which can lead anywhere).
function folderEntries(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).map(entry => ({ name: entry.name, linked: entry.isSymbolicLink() }));
}

function resolvedFolder(folder) {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return folder;
  }
}

// The paths a glob path (forward slashes) matches that may lead to another client's folder, as directoryOf gives
// them: each glob segment is matched against the entries of the folder before it; after a leading / (Git Bash)
// against the folders bash has there (tmp, the drives). Only a match that is a foreign root, holds one or lies in one
// (compared as text, the folder also resolved), or is a link, is kept and checked in full; every other match cannot
// reach one, so a glob over many files costs no disk look-ups. [a-z] classes count as one character of any kind,
// which only refuses more. More than MAX_GLOB_MATCHES kept matches are refused rather than checked in part.
function globPaths(text, directories, budget) {
  const segments = text.split('/');
  const globIndex = segments.findIndex(segment => SEARCH_GLOB_CHARACTER.test(segment));
  if (globIndex < 0) return [foreign.directoryOf(text, directories)];
  const prefix = segments.slice(0, globIndex).join('/');
  const glob = segments[globIndex].replace(/\[[^\]]*\]/g, '?');
  const rest = segments.slice(globIndex + 1);
  const fromGitBashRoot = prefix === '' && text.startsWith('/');
  let entries;
  let mayLead;
  if (fromGitBashRoot) {
    entries = GIT_BASH_ROOT_NAMES.map(name => ({ name, linked: false }));
    mayLead = name => {
      const folder = foreign.directoryOf(`/${name}`, directories);
      return Boolean(folder) && foreign.mayLeadToForeign(folder);
    };
  } else {
    const folder = foreign.directoryOf(prefix === '' ? '.' : `${prefix}/`, directories);
    if (!folder) return [];
    try {
      entries = folderEntries(folder);
    } catch {
      return [];
    }
    const resolved = resolvedFolder(folder);
    // the plain part of the path after the match (up to the next glob) may pass through a link below the match
    const nextGlob = rest.findIndex(segment => SEARCH_GLOB_CHARACTER.test(segment));
    const plainRest = rest.slice(0, nextGlob < 0 ? rest.length : nextGlob);
    mayLead = name => foreign.mayLeadToForeign(path.join(folder, name)) || foreign.mayLeadToForeign(path.join(resolved, name))
      || (plainRest.length > 0 && foreign.mayLeadToForeign(foreign.canonical(path.join(folder, name, ...plainRest))));
  }
  const kept = entries.filter(entry => lib.secrets.globMatches(glob, entry.name) && (entry.linked || mayLead(entry.name)));
  budget.left -= kept.length;
  if (budget.left < 0) stop('search root glob matches too many folders near other clients\' folders', 'name the folders to search');
  const base = prefix === '' && !fromGitBashRoot ? '' : `${prefix}/`;
  return kept.flatMap(entry => globPaths([`${base}${entry.name}`, ...rest].join('/'), directories, budget));
}

function isNullTarget(target, dialect) {
  return (dialect === 'powershell' ? POWERSHELL_NULL_TARGETS : NULL_TARGETS).has(target.toLowerCase());
}

function isUnderTemp(target, cwd, dialect) {
  const lowered = lib.normalizeSlashes(target).toLowerCase();
  if (isNullTarget(lowered, dialect)) return true;
  // resolve `..` before the prefix test, so /tmp/<temp name>/../../x does not count as temp
  const normalized = path.posix.normalize(lowered);
  const prefixes = dialect === 'powershell' ? TEMP_PREFIXES : [...POSIX_TEMP_PREFIXES, ...TEMP_PREFIXES];
  if (prefixes.some(prefix => normalized.startsWith(prefix))) return true;
  // only the real temp folder counts (C:/..., /c/..., ~/...), never a temp/<temp name> folder elsewhere
  if (lib.normalizeSlashes(toWindowsPath(normalized)).toLowerCase().startsWith(TEMP_DIR_PREFIX)) return true;
  const isRelative = !/^([a-z]:|\/|~|\$|%)/i.test(lowered);
  if (!isRelative || !cwd) return false;
  return isUnderTemp(`${lib.normalizeSlashes(cwd)}/${normalized}`, null, dialect);
}

// Git Bash and shell paths as Windows paths: /c/Users/x -> C:/Users/x, ~ and $HOME -> the home folder.
function toWindowsPath(text) {
  const normalized = lib.normalizeSlashes(text);
  if (/^(~|\$home|\$\{home\}|\$env:userprofile)(\/|$)/i.test(normalized)) {
    return path.join(os.homedir(), normalized.replace(/^[^/]*/, ''));
  }
  if (process.platform !== 'win32') return normalized;
  return normalized.replace(/^\/([a-z])(?=\/|$)/i, (match, drive) => `${drive.toUpperCase()}:`);
}

// Every folder and file name of the path is tested (out/con/x, /tmp/x/aux/). The hint for a write names the way to
// discard output in the shell's own dialect; `discards` false (cp, mv, mkdir: the name is a real file) asks for
// another name.
function checkReservedName(target, dialect = 'posix', discards = true) {
  const reserved = lib.normalizeSlashes(target).split('/').filter(Boolean).find(segment => RESERVED_NAME.test(segment));
  if (reserved === undefined) return;
  const discard = dialect === 'powershell' ? '$null' : '/dev/null';
  const hint = discards && !reserved.includes('.') ? discard : `another file name (${discard} discards output)`;
  stop(`"${reserved}" is a reserved device name`, hint);
}

// The existing folder a write target lands in when that folder is outside every git work tree and outside this
// client's own config dir and owned paths (a work folder such as ~/project-work/out): shell writes there cannot drift a
// repo file's line endings or encoding. False for a target with a variable, glob or POSIX-only path, or an unknown cwd.
function isFreeWorkFolderTarget(target, cwd) {
  const windowsTarget = lib.normalizeSlashes(toWindowsPath(lib.normalizeSlashes(target)));
  if (/[$%`*?{}]/.test(windowsTarget) || windowsTarget.startsWith('/')) return false;
  const isAbsolute = /^[a-z]:\//i.test(windowsTarget);
  if (!isAbsolute && !cwd) return false;
  // resolved, so an 8.3 short name (CLAUDE~1) or a junction is judged by the folder it leads to
  const full = foreign.canonical(path.resolve(isAbsolute ? windowsTarget : path.join(cwd, windowsTarget)));
  const directory = path.dirname(full);
  if (!fs.existsSync(directory) || foreign.isOwnClientPath(full) || isProtectedFolder(directory)) return false;
  for (let folder = directory; ; folder = path.dirname(folder)) {
    if (isRepoFolder(folder)) return false;
    if (path.dirname(folder) === folder) return true;
  }
}

// A work tree (.git folder or file) or a bare repo (HEAD, objects and refs).
function isRepoFolder(folder) {
  if (fs.existsSync(path.join(folder, '.git'))) return true;
  return BARE_REPO_ENTRIES.every(entry => fs.existsSync(path.join(folder, entry)));
}

// The home folder and every folder above it, a dot-folder of home (.ssh, .config, ~/.bashrc sits in home itself),
// and the app-data, program and Windows folders: global config, never a work folder.
function isProtectedFolder(directory) {
  const home = foreign.canonical(os.homedir());
  if (foreign.isWithin(home, directory)) return true;
  const fromHome = path.relative(home, directory);
  const insideHome = fromHome !== '' && !fromHome.startsWith('..') && !path.isAbsolute(fromHome);
  if (insideHome && fromHome.split(/[\\/]/)[0].startsWith('.')) return true;
  // the Windows temp folder sits in LOCALAPPDATA and holds every program's scratch, no config
  const windowsTemp = process.env.LOCALAPPDATA && foreign.canonical(path.join(process.env.LOCALAPPDATA, 'Temp'));
  if (windowsTemp && foreign.isWithin(directory, windowsTemp)) return false;
  return PROTECTED_FOLDER_VARIABLES.some(name => process.env[name] && foreign.isWithin(directory, foreign.canonical(process.env[name])));
}

// Both readings must be safe: a backslash is a path separator for Windows tools and an escape for bash,
// where /tmp/<temp name>/\.\./x means /tmp/<temp name>/../x.
function checkWriteTarget(target, cwd, dialect = 'posix') {
  const bashTarget = target.replace(/\\(.)/g, '$1');
  checkReservedName(target, dialect);
  checkReservedName(bashTarget, dialect);
  if (dialect === 'powershell' && NULL_TARGETS.has(target.toLowerCase()) && !isNullTarget(target, dialect)) {
    stop(`${target} is no PowerShell path (it means C:\\dev there)`, '$null discards output');
  }
  const bashClimbs = bashTarget.split('/').includes('..');
  const allowed = candidate => isUnderTemp(candidate, cwd, dialect) || isFreeWorkFolderTarget(candidate, cwd);
  if (!allowed(target) || (bashClimbs && !allowed(bashTarget))) {
    // /tmp/<temp name>/ and $temp/<temp name>/ are Git Bash's temp folder; PowerShell reads them as C:\tmp and a variable never set
    const posixTemp = dialect === 'powershell' && POSIX_TEMP_PREFIXES.find(prefix => target.toLowerCase().startsWith(prefix));
    if (posixTemp) {
      const prefixName = posixTemp.startsWith('/tmp/') ? '/tmp is C:\\tmp' : `${posixTemp.slice(0, posixTemp.indexOf('/'))} is not set`;
      stop(`${prefixName} in PowerShell`, `$env:TEMP\\${lib.client.tempName}\\...`);
    }
    stop(`shell writes to ${target} (a repo, this client's own files, or a home, app-data or program folder)`, `${TOOL_NAMES.edit} tool, or redirect into <temp> or a work folder outside every repo`);
  }
}

// The folder values of tar -C x / --directory x / --directory=x and unzip -d x (also glued: -Cx, -dx), which make or enter that folder.
function directoryOptionValues(name, args) {
  const pattern = DIRECTORY_OPTIONS.get(name);
  if (!pattern) return [];
  const values = [];
  args.forEach((arg, index) => {
    const match = pattern.exec(arg);
    if (!match) return;
    const separate = match[1] === '' && !arg.startsWith('--directory=');
    values.push(separate ? args[index + 1] : match[1]);
  });
  return values.filter(value => value);
}

// Every file a write command writes: bash tee writes each file it names; the PowerShell commands (tee there is
// Tee-Object) write the value of -FilePath/-Path/-LiteralPath (-FilePath x or -FilePath:x), else their first positional.
function writeCommandTargets(name, args, dialect) {
  if (name === 'tee' && dialect !== 'powershell') return args.filter(arg => !arg.startsWith('-'));
  const named = [];
  let firstPositional = null;
  let itemName;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('-') || arg.length === 1) {
      if (firstPositional === null) firstPositional = arg;
      continue;
    }
    const takesPath = PATH_PARAMETERS.some(parameter => psParameterPrefix(arg, parameter));
    const takesValue = takesPath || WRITE_VALUE_PARAMETERS.some(parameter => psParameterPrefix(arg, parameter));
    // -Path:x holds its value; -Path: (before a ( ) PowerShell reads as a value of its own) takes the next word
    const colon = arg.indexOf(':');
    let value = colon >= 0 && colon < arg.length - 1 ? arg.slice(colon + 1) : undefined;
    if (value === undefined && takesValue) value = args[++index];
    if (takesPath && value !== undefined) named.push(value);
    if (psParameterPrefix(arg, '-name') && value !== undefined) itemName = value;
  }
  // New-Item -Path <folder> -Name <file> makes <folder>/<file>; with no -Path it is the current folder's
  if (name === 'new-item' && itemName !== undefined) return [`${named[0] ?? firstPositional ?? '.'}/${itemName}`];
  // Start-Transcript with no path writes a transcript file into the user's own folders: judged as the home folder
  if (name === 'start-transcript' && named.length === 0 && firstPositional === null) {
    return [path.join(os.homedir(), 'PowerShell_transcript.txt')];
  }
  if (named.length > 0) return named;
  return firstPositional === null ? [] : [firstPositional];
}

// The words of a package manager command from its subcommand on: flag values are skipped and
// yarn workspace <name> is dropped, so pnpm --filter web add react and yarn workspace web add react read as add.
function packageWords(name, args, extraValueFlags = []) {
  const words = positionals(args, new Set([...PACKAGE_VALUE_FLAGS.get(name), ...extraValueFlags]));
  return name === 'yarn' && words[0] === 'workspace' ? words.slice(2) : words;
}

// The script a package manager command runs (npm run dev, yarn dev), or undefined.
function packageScript(name, args) {
  const scriptWords = packageWords(name, args);
  const scriptIndex = scriptWords[0] === 'run' || scriptWords[0] === 'run-script' ? 1 : 0;
  return scriptWords[scriptIndex];
}

// Runs that watch for changes and never end: vitest watch, cargo watch, a *:watch script, webpack -w.
function isWatchRun(name, args) {
  const words = args.filter(arg => !arg.startsWith('-'));
  if (PACKAGE_RUNNERS.has(name)) return WATCH_SCRIPT.test(packageScript(name, args) || '');
  if (WATCH_SUBCOMMANDS.has(name)) return WATCH_SUBCOMMANDS.get(name).has(words[0]);
  return WATCH_SHORT_FLAG_COMMANDS.has(name) && args.includes('-w');
}

// The project a `dotnet run` runs: --project <value>, --project=<value>, -p <value> (a -p value with = is a property),
// or the current folder.
function dotnetRunProject(args, cwd) {
  const beforeSeparator = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  const flagged = beforeSeparator.find(arg => arg.startsWith('--project='));
  const flagIndex = beforeSeparator.findIndex(arg => arg === '--project' || arg === '-p');
  const nextWord = flagIndex >= 0 ? beforeSeparator[flagIndex + 1] || '' : '';
  const named = flagged ? flagged.slice('--project='.length) : nextWord;
  const hasProject = Boolean(flagged) || (flagIndex >= 0 && (beforeSeparator[flagIndex] === '--project' || !nextWord.includes('=')));
  return path.resolve(cwd || process.cwd(), hasProject ? named : '.');
}

// True when a project file is a plain console project that runs to its end: only the Microsoft.NET.Sdk SDK, no window
// or host property, and an Exe or unset output type.
function dotnetProjectRunsToEnd(projectText) {
  const sdkNames = [...projectText.matchAll(DOTNET_SDK_NAMES)].map(match => match[1]);
  if (sdkNames.some(sdkName => sdkName !== DOTNET_PLAIN_SDK)) return false;
  if (DOTNET_RUNNING_PROPERTY.test(projectText)) return false;
  return [...projectText.matchAll(DOTNET_OUTPUT_TYPE)].every(match => match[1].toLowerCase() === 'exe');
}

// Whether `dotnet run` may not end (a server, a window, a worker, a dashboard, a launchSettings.json with an
// applicationUrl) or the project cannot be read: only a plain console project that runs to its end is allowed.
function dotnetRunNeverEnds(args, cwd) {
  const target = dotnetRunProject(args, cwd);
  try {
    const projectFile = DOTNET_PROJECT_FILE.test(target) ? target : dotnetProjectIn(target);
    if (!projectFile) return true;
    if (fs.statSync(projectFile).size > DOTNET_PROJECT_MAX_BYTES) return true;
    if (!dotnetProjectRunsToEnd(fs.readFileSync(projectFile, 'utf8'))) return true;
    const launchSettings = path.join(path.dirname(projectFile), 'Properties', 'launchSettings.json');
    return fs.existsSync(launchSettings) && /"applicationUrl"/.test(fs.readFileSync(launchSettings, 'utf8'));
  } catch {
    return true;
  }
}

// The one project file in a folder, or null when there are none or several (dotnet run itself refuses several).
function dotnetProjectIn(folder) {
  const projects = fs.readdirSync(folder).filter(entry => DOTNET_PROJECT_FILE.test(entry));
  return projects.length === 1 ? path.join(folder, projects[0]) : null;
}

function isDevServer(name, args, cwd) {
  // serve --help and serve --version print and end; words after -- belong to the program the script runs, and -h is
  // flask run's --host
  const ownArgs = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  const informationFlags = name === 'flask' ? FLASK_INFORMATION_FLAGS : INFORMATION_FLAGS;
  if (ownArgs.some(arg => arg !== '--list' && informationFlags.has(arg))) return false;
  const words = args.filter(arg => !arg.startsWith('-'));
  if (PACKAGE_RUNNERS.has(name)) return DEV_SCRIPTS.has(packageScript(name, args));
  if (name === 'vite') return words.length === 0 || ['dev', 'serve', 'preview'].includes(words[0]);
  if (['next', 'nuxt', 'astro'].includes(name)) return words[0] === 'dev';
  if (name === 'ng' || name === 'webpack') return words[0] === 'serve';
  if (ALWAYS_SERVERS.has(name)) return true;
  if (['python', 'python3', 'py'].includes(name)) {
    const runsManage = /(^|[\\/])manage\.py$/.test(words[0] || '') && words[1] === 'runserver';
    return runsManage || (args[args.indexOf('-m') + 1] === 'http.server' && args.includes('-m'));
  }
  if (name === 'php') return args.includes('-S') || (words[0] === 'artisan' && words[1] === 'serve');
  if (name === 'hugo') return words[0] === 'server';
  if (name === 'django-admin') return words[0] === 'runserver';
  if (name === 'dotnet') return words[0] === 'run' && dotnetRunNeverEnds(args, cwd);
  if (name === 'flask') return words[0] === 'run';
  return false;
}

function isBrowserTestRun(name, args) {
  if (args.some(arg => INFORMATION_FLAGS.has(arg))) return false;
  if (name === 'lighthouse') return true;
  if (name === 'playwright') return args[0] === 'test';
  if (name === 'pnpm') return args[0] === 'exec' && commandName(args[1] || '') === 'playwright' && args[2] === 'test';
  if (name === 'yarn') return args[0] === 'playwright' && args[1] === 'test';
  return false;
}

function pathExists(cwd, candidate) {
  try {
    return fs.existsSync(path.resolve(cwd || process.cwd(), candidate));
  } catch {
    return false;
  }
}

// Index of the git subcommand, skipping global flags (the ones in GIT_GLOBAL_VALUE_FLAGS take a separate value).
function gitSubcommandIndex(args) {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    index += GIT_GLOBAL_VALUE_FLAGS.has(args[index]) ? 2 : 1;
  }
  return index;
}

// Config values set by global -c / --config-env flags before the subcommand (--config-env=<value> too).
function globalConfigValues(args, subcommandIndex) {
  const values = [];
  args.slice(0, subcommandIndex).forEach((arg, index) => {
    if (args[index - 1] === '-c' || args[index - 1] === '--config-env') values.push(arg);
    else if (arg.startsWith(CONFIG_ENV_PREFIX)) values.push(arg.slice(CONFIG_ENV_PREFIX.length));
  });
  return values;
}

// True when a global -c / --config-env turns clean.requireForce off, so git clean deletes without --force.
function dropsCleanForce(args, subcommandIndex) {
  return globalConfigValues(args, subcommandIndex).some(value => CLEAN_FORCE_OFF.test(value));
}

// True when a global -c sets core.hooksPath, which swaps out the repo's hooks.
function overridesHooksPath(args, subcommandIndex) {
  return globalConfigValues(args, subcommandIndex).some(value => GIT_HOOKS_PATH.test(value));
}

// True when a global -c defines an alias, which can hide any subcommand (git -c alias.r='reset --hard' r).
function definesAlias(args, subcommandIndex) {
  return globalConfigValues(args, subcommandIndex).some(value => GIT_ALIAS.test(value));
}

// True when any argument is the long flag, a prefix git accepts for it (--har for --hard), or a short flag group
// holding the letter (-SW holds S and W). minimumLength keeps ambiguous prefixes like --m (--mixed/--merge) out.
function hasGitFlag(args, longFlag, minimumLength, shortLetter) {
  const shortGroup = shortLetter ? new RegExp(`^-[A-Za-z]*${shortLetter}[A-Za-z]*$`) : null;
  return args.some(arg => {
    const name = arg.split('=')[0];
    if (name.startsWith('--') && name.length >= minimumLength && longFlag.startsWith(name)) return true;
    return Boolean(shortGroup && shortGroup.test(arg));
  });
}

// What to do instead of a refused discarding form, per subcommand (all of these keep every change).
function discardHint(subcommand) {
  if (subcommand === 'restore') return 'git diff to see the changes, git restore --staged to unstage; else ask';
  if (subcommand === 'reset') return 'git diff to see the changes, git reset --keep or git restore --staged to unstage; else ask';
  if (subcommand === 'clean') return 'git clean -n lists what would go; else ask';
  if (subcommand === 'switch') return 'git switch <branch> without --force; else ask';
  return 'ask';
}

// Unstaging (restore --staged without --worktree) and reset without --hard/--merge keep every file change;
// the other forms throw changes away. reset --keep stays allowed: it aborts instead of overwriting a changed file.
// clean deletes only with --force, or when clean.requireForce is off and it is no --dry-run;
// switch throws changes away with --force or --discard-changes
// (--force needs its full spelling there: --forc could also be --force-create).
function discardsChanges(subcommand, rest, cleanForceOff) {
  if (subcommand === 'restore') {
    return !hasGitFlag(rest, '--staged', 4, 'S') || hasGitFlag(rest, '--worktree', 3, 'W');
  }
  if (subcommand === 'reset') return hasGitFlag(rest, '--hard', 3) || hasGitFlag(rest, '--merge', 4);
  if (subcommand === 'clean') {
    return hasGitFlag(rest, '--force', 3, 'f') || (cleanForceOff && !hasGitFlag(rest, '--dry-run', 3, 'n'));
  }
  if (subcommand === 'switch') return hasGitFlag(rest, '--force', 7, 'f') || hasGitFlag(rest, '--discard-changes', 4);
  // checkout-index -a/-f and read-tree -u --reset overwrite working-tree files
  if (subcommand === 'checkout-index') return hasGitFlag(rest, '--force', 3, 'f') || hasGitFlag(rest, '--all', 3, 'a');
  if (subcommand === 'read-tree') return rest.includes('-u') && hasGitFlag(rest, '--reset', 4);
  return false;
}

// True when a short flag group (-n, -an) holds the letter before any letter that takes a value: in -mnote the
// n is part of the message.
function shortGroupHas(args, letter, valueLetters) {
  return args.some(arg => {
    if (!/^-[A-Za-z]/.test(arg)) return false;
    for (const char of arg.slice(1)) {
      if (char === letter) return true;
      if (valueLetters.includes(char) || !/[A-Za-z]/.test(char)) return false;
    }
    return false;
  });
}

// The value of git config alias.<x> runs as `git <value>`, or with a leading ! as a shell command: it gets the
// same checks as that command, so an alias cannot hide one that is blocked or one that asks.
function checkGitAliasValue(cause, value, context) {
  const confirmation = context.confirmation;
  blockCause = cause;
  const text = value.startsWith('!') ? value.slice(1) : `git ${value}`;
  analyzeText(text, context, context.depth + 1, 'posix');
  blockCause = '';
  context.confirmation = confirmation || context.confirmation;
}

// The aliases git reads for a folder (repo, global and system config, includes too), name (lower case) -> value;
// null when git cannot tell. Asked once per folder.
const gitAliasesByFolder = new Map();
const DASHED_COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const GIT_EXEC_PATH_TIMEOUT_MS = 2000;
function configuredGitAliases(context) {
  const folder = toWindowsPath(context.cwd || context.inputCwd || process.cwd());
  if (gitAliasesByFolder.has(folder)) return gitAliasesByFolder.get(folder);
  const result = lib.run('git', ['-C', folder, 'config', '-z', '--get-regexp', '^alias\\.'], { timeout: GIT_ALIAS_TIMEOUT_MS });
  let aliases = null;
  // exit 1 with no output: no alias is set
  if (result.status === 0 || (result.status === 1 && result.stdout === '')) {
    aliases = new Map();
    result.stdout.split('\0').forEach(entry => {
      const match = /^alias\.([^\n]+)\n([\s\S]*)$/i.exec(entry);
      if (match) aliases.set(match[1].toLowerCase(), match[2]);
    });
  }
  gitAliasesByFolder.set(folder, aliases);
  return aliases;
}

// git pp with alias.pp = push: a subcommand git does not have runs the alias of that name, set earlier in the text
// (git config alias.pp push; git pp) or in git's config. Its value is checked with the words after it.
// True when git would run `git-<name>` as a program: an .exe or a script without extension in git's exec path or on PATH
// (git for Windows does not run git-<name>.cmd or .bat as one).
function runsAsGitProgram(subcommand) {
  if (!DASHED_COMMAND_NAME.test(subcommand)) return false;
  const execPath = lib.run('git', ['--exec-path'], { timeout: GIT_EXEC_PATH_TIMEOUT_MS });
  const pathText = process.env.PATH || process.env.Path || '';
  const directories = [...(execPath.status === 0 ? [execPath.stdout.trim()] : []), ...pathText.split(path.delimiter)].filter(Boolean);
  const fileNames = [`git-${subcommand}.exe`, `git-${subcommand}`];
  return directories.some(directory => fileNames.some(fileName => {
    const found = fs.statSync(path.join(directory, fileName), { throwIfNoEntry: false });
    return Boolean(found) && found.isFile();
  }));
}

function checkGitAliasUse(subcommand, rest, context) {
  const name = subcommand.toLowerCase();
  let value = context.gitAliases ? context.gitAliases.get(name) : undefined;
  if (value === undefined) {
    const aliases = configuredGitAliases(context);
    if (aliases === null) {
      if (!context.confirmation) context.confirmation = `git ${subcommand} (maybe a git alias; git's config could not be read)`;
      return;
    }
    value = aliases.get(name);
  }
  if (value === undefined) return;
  // git runs a git-<name> program before it looks at an alias of that name (git lfs, git flow); looked for only now,
  // when an alias exists, because it costs a disk search
  if (runsAsGitProgram(subcommand)) return;
  checkGitAliasValue(`git ${subcommand} (alias.${name})`, [value, ...rest.map(shellQuoted)].join(' '), context);
}

// git config [--global] [set] core.hooksPath <dir> swaps out the hooks for good; git config alias.<x> '<value>'
// may hide a blocked command behind a new name. Reading or unsetting a key stays allowed.
function checkGitConfig(rest, context) {
  const firstWord = rest.find(arg => !arg.startsWith('-'));
  if (rest.some(arg => GIT_CONFIG_READ_FLAGS.has(arg)) || GIT_CONFIG_READ_SUBCOMMANDS.has(firstWord)) return;
  const keyIndex = rest.findIndex(word => GIT_HOOKS_PATH.test(word) || GIT_ALIAS.test(word) || CLEAN_FORCE_KEY.test(word));
  if (keyIndex < 0) return;
  const key = rest[keyIndex];
  const value = rest[keyIndex + 1];
  if (value === undefined) return;
  if (GIT_HOOKS_PATH.test(key)) stop('core.hooksPath skips the hooks', 'fix the hook failure');
  if (CLEAN_FORCE_KEY.test(key)) {
    if (!GIT_TRUE_VALUE.test(value)) stop('clean.requireForce off lets git clean delete without --force', 'leave clean.requireForce on; git clean -n lists what would go, else ask');
    return;
  }
  if (!context.gitAliases) context.gitAliases = new Map();
  context.gitAliases.set(key.replace(GIT_ALIAS, '').toLowerCase(), value);
  checkGitAliasValue(`git config ${key}`, value, context);
}

// The arguments without the value word after each flag in `valueFlags`.
// valueLetterGroup (optional): a short flag group whose last letter takes a value (-qm "text") drops that value too.
function withoutFlagValues(args, valueFlags, valueLetterGroup) {
  const result = [];
  for (let index = 0; index < args.length; index++) {
    result.push(args[index]);
    if (valueFlags.has(args[index]) || (valueLetterGroup && valueLetterGroup.test(args[index]))) index++;
  }
  return result;
}

// git add/stage/mv/update-index --add/commit -a of a reverse-engineering target in a repo with .agents/project/re/
// (re-artifacts.js). Loaded when a git call needs it: a missing module ends in the hook's own fail-closed refusal.
const GIT_RE_GUARDED = new Set(['add', 'stage', 'mv', 'update-index', 'commit']);
function checkGitReArtifacts(globalArgs, subcommand, rest, flagWords, context, inputUnknown, prefixWords) {
  if (!GIT_RE_GUARDED.has(subcommand)) return;
  const commitAll = subcommand === 'commit'
    && (hasGitFlag(flagWords, '--all', 5) || shortGroupHas(flagWords, 'a', GIT_COMMIT_VALUE_LETTERS));
  // names from xargs, fd -x {} or a variable cannot be listed; a commit message may hold a variable
  const computedNames = subcommand !== 'commit'
    && [...globalArgs, ...rest].some(word => word.includes('{}') || isComputedWord(word) || EMBEDDED_EXPANSION.test(word));
  const verdict = require('./re-artifacts').check({
    globalArgs,
    prefixWords,
    flagWords,
    subcommand,
    rest,
    folder: toWindowsPath(context.cwd || context.inputCwd || process.cwd()),
    run: lib.run,
    toPath: toWindowsPath,
    inputUnknown: inputUnknown || computedNames,
    commitAll,
    commitPathspecs: subcommand === 'commit' ? flagWords.filter(word => !word.startsWith('-')) : [],
  });
  if (verdict) stop(verdict.rule, verdict.hint);
}

// The arguments as git's words ('git reset --hard') when checkGit would refuse them for discarding or stashing
// changes (a checkout path is not looked up: only checkout --force or --), else null.
function refusedGitForm(args) {
  const index = gitSubcommandIndex(args);
  const subcommand = args[index];
  const rest = args.slice(index + 1);
  const discards = discardsChanges(subcommand, rest, dropsCleanForce(args, index))
    || (subcommand === 'checkout' && (hasGitFlag(rest, '--force', 3, 'f') || rest.includes('--')));
  const stashes = subcommand === 'stash' && !GIT_STASH_READ_ONLY.has(rest[0]);
  return discards || stashes ? `git ${args.join(' ')}` : null;
}

// restore and reset discard changes in the forms above; checkout with --force or with a path.
// A path counts when it exists from the followed directory or from the directory the hook was started in.
function checkGit(args, context, inputUnknown = false, prefixWords = []) {
  const index = gitSubcommandIndex(args);
  if (overridesHooksPath(args, index)) stop('core.hooksPath skips the hooks', 'fix the hook failure');
  if (definesAlias(args, index)) stop('a one-off -c alias hides the real subcommand', 'run the git command itself');
  if (globalConfigValues(args, index).some(value => GIT_INCLUDE_PATH.test(value))) {
    stop('git -c include.path pulls in a config file the hook cannot see', 'run the git command itself');
  }
  const subcommand = args[index];
  const rest = args.slice(index + 1);
  const flagWords = withoutFlagValues(rest, GIT_MESSAGE_VALUE_FLAGS, subcommand === 'commit' ? GIT_COMMIT_VALUE_GROUP : undefined);
  if (hasGitFlag(flagWords, '--no-verify', 9)
    || (subcommand === 'commit' && shortGroupHas(flagWords, 'n', GIT_COMMIT_VALUE_LETTERS))) {
    stop('--no-verify skips the hooks', 'fix the hook failure');
  }
  // git diff --no-index /dev/null .env and git show :.env / HEAD:.env read a secret file's contents, and so do
  // git cat-file -p HEAD:.env and git diff HEAD~1:.env HEAD:.env (a REV:path word names the file after its last :)
  const secretRevArg = arg => isSecretFile(arg.includes(':') ? arg.slice(arg.lastIndexOf(':') + 1) : arg);
  if (GIT_SECRET_READ_SUBCOMMANDS.has(subcommand)
    && secretReadCandidates(subcommand, rest).some(secretRevArg)) {
    secretReadBlocked();
  }
  if (subcommand === 'show' && rest.some(arg => arg.includes(':') && secretRevArg(arg))) secretReadBlocked();
  const patchFlag = rest.some(arg => GIT_PATCH_FLAG.test(arg));
  // git show HEAD -- .env prints the file's changes unless --stat, --name-only or -s leaves the patch out
  const showsPatch = subcommand === 'show' && (patchFlag || !rest.some(arg => GIT_NO_PATCH_FLAG.test(arg)));
  // git stash show -p -- .env, like git log -p
  const stashPatch = subcommand === 'stash' && rest[0] === 'show' && patchFlag;
  // git range-diff always prints the patches of two ranges
  const rangeDiffPatch = subcommand === 'range-diff';
  if ((showsPatch || stashPatch || rangeDiffPatch || (GIT_PATCH_LOG_SUBCOMMANDS.has(subcommand) && patchFlag)) && rest.some(secretRevArg)) {
    secretReadBlocked();
  }
  checkGitReArtifacts(args.slice(0, index), subcommand, rest, flagWords, context, inputUnknown, prefixWords);
  if (subcommand === 'config') checkGitConfig(rest, context);
  if (subcommand !== undefined && !GIT_COMMANDS.has(subcommand) && !isComputedWord(subcommand)) {
    checkGitAliasUse(subcommand, rest, context);
  }
  if (discardsChanges(subcommand, rest, dropsCleanForce(args, index))) stop('never discard changes you did not make', discardHint(subcommand));
  if (subcommand === 'stash' && !GIT_STASH_READ_ONLY.has(rest[0])) {
    stop('never stash changes you did not make', 'commit your own work on a branch or use git worktree add; git stash list or show to read; else ask');
  }
  if (subcommand !== 'checkout') return;
  if (hasGitFlag(rest, '--force', 3, 'f')) stop('never discard changes you did not make', 'git switch <branch> to change branches; else ask');
  if (rest.some(arg => GIT_SAFE_FLAGS.has(arg))) return;
  const directories = [context.cwd, context.inputCwd].filter(Boolean).map(toWindowsPath);
  const namesPath = rest.some(arg => !arg.startsWith('-')
    && directories.some(directory => pathExists(directory, toWindowsPath(arg))));
  if (rest.includes('--') || namesPath) {
    stop('never discard changes you did not make', 'git switch <branch> to change branches; restoring files needs the owner\'s go');
  }
}

// The file a word may read: a flag word's glued value (--file=.env, -Path:.env), dd's if=/of= value, curl's @file;
// null for an exclusion glob or a plain flag.
function secretCandidateOf(word) {
  if (!word) return null;
  // a leading ! is an exclusion glob (rg --glob '!*.pem'): a filter, never a file the command reads
  if (word.startsWith('!')) return null;
  let value = word.startsWith('-') ? word.replace(/^-[^=:]*[=:]/, '') : word;
  if (value.startsWith('-') || value.startsWith('!')) return null;
  // dd reads if=<file> and writes of=<file>
  value = value.replace(/^(if|of)=/i, '');
  // curl -d @.env, -F f=@.env and -F 'f=<.env' (httpie x=@.env) send the file's contents
  return value.replace(/^(?:[\w.-]*=)?[@<]/, '');
}

// A file name of secrets.js's list, or a glob that could match one (cat .e*, cat ~/.ssh/id_*, cat *.pem; a catch-all
// such as * or .* is none), or one of the client's credential stores by its whole path (relative to `directory`).
function isSecretFile(word, directory) {
  const value = secretCandidateOf(word);
  return value !== null && value !== '' && lib.secrets.mayNameSecret(value, directory);
}

// True when the word names a secret file in any folder the command line may be in (never hand isSecretFile to .some():
// its second argument is the folder, not the index).
function namesSecretFile(word, context) {
  return secretDirectories(context).some(folder => isSecretFile(word, folder));
}

// Refuses the read when the word names a secret file in any folder the command line may be in, with the hint of the
// store it names.
function refuseSecretWord(word, context) {
  const folders = secretDirectories(context);
  const matched = folders.findIndex(folder => isSecretFile(word, folder));
  if (matched >= 0) secretReadBlocked(word, folders[matched]);
}

// The folders a relative word of a command may be relative to, as Windows paths: the working directory when the hook
// knows it, else (after cd ~ ; ..., a newline, ||, a subshell or pushd) the start folder and every folder the line
// changed to. Never empty: a word is then read against the hook's own folder.
function secretDirectories(context) {
  // a followed cd's folder is a Git Bash path (cd /tmp/x && ...): resolved as recordDirectoryChange resolves it
  const followed = context.cwd ? foreign.directoryOf(context.cwd, context.pathDirectories || []) : null;
  const folders = followed ? [followed] : [context.inputCwd, ...(context.pathDirectories || [])];
  const known = [...new Set(folders.filter(Boolean).map(toWindowsPath))];
  return known.length > 0 ? known : [undefined];
}

// A PowerShell command's bound arguments (see powershellArguments) without each -Exclude (-ex, -Exclude:x too) and
// its value: what a copy, move, read or listing leaves out, which it never reads. The value is the one bound argument
// after it, so a list ('.env', '.git' or .env, .git) is left out whole, and a quoted comma ('x,' .env) is text: .env
// is read. A value glued on (-Exclude:x) takes no word after it.
function withoutExcludeValues(bound) {
  const kept = [];
  for (let index = 0; index < bound.length; index++) {
    const { value } = bound[index];
    const name = value.toLowerCase().split(':')[0];
    if (name.length < 3 || !'-exclude'.startsWith(name)) {
      kept.push(bound[index]);
      continue;
    }
    const glued = value.includes(':') && !value.endsWith(':');
    if (!glued) index++;
  }
  return kept;
}

// The words a reading command may take as files: for rg, grep, sed and awk not the pattern or script (the first
// positional unless -e/-f gives it, and every -e value), so rg id_rsa src only searches for the text.
function secretReadCandidates(name, args) {
  // rg --files lists file names and reads no content
  if (name === 'rg' && args.includes('--files')) return [];
  const syntax = PATTERN_FIRST_COMMANDS.get(name);
  if (!syntax) return args;
  let patternGiven = args.some(arg => syntax.patternFlags.has(arg) || syntax.fileFlags.has(arg)
    || /^--(regexp|file|expression)=/.test(arg));
  const candidates = [];
  // after -- every word is the pattern or a file, a dash word too (rg -- -x .env)
  let optionsEnded = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!optionsEnded && arg === '--') {
      optionsEnded = true;
    } else if (optionsEnded) {
      if (patternGiven) candidates.push(arg);
      patternGiven = true;
    } else if (syntax.patternFlags.has(arg)) {
      index++;
    } else if (arg.startsWith('-') && arg.length > 1) {
      candidates.push(arg);
      if (syntax.valueFlags.has(arg)) candidates.push(args[++index]);
    } else if (patternGiven) {
      candidates.push(arg);
    } else {
      patternGiven = true;
    }
  }
  return candidates;
}

// ${C:.env} reads a file through PowerShell's drive provider; [IO.File]::ReadAllText('.env') and the other .NET reads,
// opens, copies and moves take the path as their first argument.
function checkPowershellSecretReads(text, context) {
  for (const match of text.matchAll(PROVIDER_PATH_WORD)) refuseSecretWord(match[1], context);
  for (const pattern of [DOTNET_FILE_READ, DOTNET_FILE_CAST, DOTNET_FILE_NEW_OBJECT]) {
    for (const match of text.matchAll(pattern)) refuseSecretWord(match[2], context);
  }
}

// The code an interpreter runs (python -c, node -e, deno eval, a heredoc fed to it) reads a secret file through a read
// call whose first argument is a quoted path: open('.env'), readFileSync(".env"), Deno.readTextFile('.env'),
// File.read('.env'), file_get_contents('.env'), dotenv_values('.env'), and Path('.env').read_text(). Only read calls
// count: os.path.exists('.env') or a text that names .env passes, and so does open('.env', 'w'), a write.
function checkInterpreterSecretReads(name, args, command, context) {
  if (!CODE_INTERPRETERS.has(name)) return;
  const codes = [...args, ...command.heredocs.map(heredoc => heredoc.body), ...command.hereStrings];
  for (const code of codes) {
    if (CODE_DEFAULT_ENV_READ.test(code)) secretReadBlocked();
    for (const match of code.matchAll(CODE_READ_CALL)) {
      const writes = match[4] !== undefined && CODE_WRITE_MODE.test(match[4]);
      if (!writes) refuseSecretWord(match[2], context);
    }
    for (const match of code.matchAll(CODE_PATH_READ)) refuseSecretWord(match[2], context);
  }
}

// A name printer (NAME_PRINTERS) that prints a secret file's name and hands its output on reads it: into a
// pipe that reaches a command using the names as paths, a $( ) or backticks, a PowerShell assignment, an outer
// command of a ( ) (gc (gi .env)), a ( ) whose item gets a method call ((Get-Item .env).Length passes), fd -x, or a
// file (ls .env > l.txt). It prints one when its words name one, a filter after it does (ls -a | grep -x .env), or it
// lists a folder that holds one (ls -A | xargs cat).
function checkSecretNamesHandedOn(command, name, args, words, start, context) {
  if (!NAME_PRINTERS.has(name)) return;
  const { dialect } = context;
  const pipe = followNamesPipe(command, context);
  const secretArg = args.find(arg => namesSecretFile(arg, context));
  const namesSecret = secretArg !== undefined || pipe.filterNamesSecret;
  const powershell = dialect === 'powershell';
  const callsItem = powershell && command.after === ')' && !readsMember(command.next);
  const execs = name === 'fd' && args.some(arg => FD_STOP_FLAGS.has(arg) || /^--exec(-batch)?=/.test(arg));
  const handedOn = context.outputHandedOn || pipe.reachesPathUser || SUBSTITUTION_OPENERS.has(command.before)
    || assignsOutput(words, start, dialect) || callsItem || (powershell && isArgumentGroup(command)) || execs;
  const writesNames = command.redirectTargets.some(target => !isNullTarget(target, dialect)
    && !isCmdNullDevice(target, dialect));
  if (namesSecret && (handedOn || writesNames)) {
    if (secretArg !== undefined) refuseSecretWord(secretArg, context);
    secretReadBlocked();
  }
  if (!namesSecret && handedOn && listsSecretFile(name, args, context)) secretReadBlocked();
}

// Follows a pipe from a name printer past NAME_ONLY_FILTERS: reachesPathUser when another command gets the names
// (xargs cat, Get-Content, while read) or a filter hands them into a block; filterNamesSecret when a filter's words
// name a secret file (grep -x .env). grep x file reads its own file, not the names.
function followNamesPipe(command, context) {
  const { dialect } = context;
  let current = command;
  let filterNamesSecret = false;
  while (PIPE_LINKS.has(current.after) && current.next) {
    const nextWords = current.next.words.map(token => token.value);
    const nextStart = commandStart(nextWords, null, dialect);
    const nextName = commandName(nextWords[nextStart] || '');
    const nextArgs = nextWords.slice(nextStart + 1);
    // xargs rg x: the names become rg's file arguments, so rg reads them instead of filtering them
    const viaXargs = nextWords.slice(0, nextStart).some(word => commandName(word) === 'xargs');
    if (viaXargs || !NAME_ONLY_FILTERS.has(nextName)) return { reachesPathUser: true, filterNamesSecret };
    if (nextArgs.some(arg => namesSecretFile(arg, context))) filterNamesSecret = true;
    const searchesFiles = (nextName === 'grep' || nextName === 'rg')
      && secretReadCandidates(nextName, nextArgs).some(arg => !arg.startsWith('-'));
    if (searchesFiles) return { reachesPathUser: false, filterNamesSecret };
    current = current.next;
  }
  const endsChain = current === command || MEMBER_READ_ENDS.has(current.after);
  return { reachesPathUser: !endsChain, filterNamesSecret };
}

// A PowerShell ( ) that is an argument of the command before it: gc (gi .env), Get-Content -Path (gci x).FullName;
// not one that starts the statement ((Get-Item .env).Length) or a condition (if ((gi x).Length -gt 0)).
function isArgumentGroup(command) {
  const operators = command.beforeOperators || [];
  if (!command.previous || operators.length === 0 || !operators.every(operator => operator === '(' || operator === '@(' || operator === '$(')) {
    return false;
  }
  const previousWords = command.previous.words.map(token => token.value);
  return previousWords.length > 0 && !POWERSHELL_CONDITION_KEYWORDS.has(previousWords[0].toLowerCase());
}

// True when a folder lister lists a folder holding a secret file it shows (a dot name only with a show-hidden flag,
// or in PowerShell), or fd shows hidden files (its depth is unknown). One readdir per listed folder, no recursion.
function listsSecretFile(name, args, context) {
  const powershell = context.dialect === 'powershell';
  // fd -H/-u/--hidden; ls -a/-A/-la/--all, eza -a; Get-ChildItem -Force/-Hidden
  const hiddenLetter = name === 'fd' ? /^-[a-zA-Z]*[Hu]/ : /^-[a-zA-Z]*[aA]/;
  const showsHidden = args.some(arg => (powershell && name !== 'fd' && name !== 'eza' ? POWERSHELL_HIDDEN_FLAG.test(arg)
    : /^--(?:all|almost-all|hidden|unrestricted)$/.test(arg) || hiddenLetter.test(arg)));
  // fd -H -g '*.bak-*' or -e js prints only matches of a glob or extension that names no secret (one that does is
  // refused as a named secret)
  if (name === 'fd') return showsHidden && !args.some(arg => /^(?:-g|--glob|-e|--extension)(?:=|$)/.test(arg));
  if (!FOLDER_LISTERS.has(name)) return false;
  const showsDotNames = showsHidden || powershell;
  const cwds = secretDirectories(context).filter(Boolean);
  if (cwds.length === 0) return false;
  const operands = args.filter(arg => !arg.startsWith('-'));
  const folders = operands.length === 0 ? cwds
    : cwds.flatMap(cwd => operands.map(operand => path.resolve(cwd, toWindowsPath(operand))));
  return folders.some(folder => {
    let entries;
    try {
      entries = fs.readdirSync(folder);
    } catch {
      return false;
    }
    // the whole path: a credential store (auth.json) is a secret only in its own folder
    return entries.some(entry => (showsDotNames || !entry.startsWith('.')) && lib.secrets.isSecretPath(path.join(folder, entry)));
  });
}

// A catch-all glob word of a reading command (cat ssh/*, Get-Content keys/*.*) reads every file it matches: one readdir
// of its folder finds a secret file among them (a dot name only where the glob matches one: PowerShell, or a glob that
// starts with a dot). A glob in the folder part or a variable is not followed.
function globReachesSecretFile(word, context) {
  if (!word || word.startsWith('-')) return false;
  const normalized = lib.normalizeSlashes(word);
  const slash = normalized.lastIndexOf('/');
  const folderPart = slash < 0 ? '.' : normalized.slice(0, slash) || '/';
  const pattern = normalized.slice(slash + 1);
  if (!/[*?[]/.test(pattern) || /[*?[{$%]/.test(folderPart)) return false;
  const matchesDotNames = context.dialect === 'powershell' || pattern.startsWith('.');
  return secretDirectories(context).filter(Boolean).some(cwd => {
    const folder = path.resolve(cwd, toWindowsPath(folderPart));
    let entries;
    try {
      entries = fs.readdirSync(folder);
    } catch {
      return false;
    }
    return entries.some(entry => (matchesDotNames || !entry.startsWith('.'))
      && lib.secrets.globMatches(pattern, entry) && lib.secrets.isSecretPath(path.join(folder, entry)));
  });
}

// The flags of an rg search that choose the files it reads (hidden and ignored files, globs, types, depth, links), in
// a form rg --files takes: -u, -uu, -. and -L in a short group become their own words.
function rgSelectionFlags(args) {
  const flags = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') break;
    const gluedLong = /^(--[a-z-]+)=/.exec(arg);
    if (RG_SELECTION_FLAGS.has(arg) || (gluedLong && RG_SELECTION_VALUE_FLAGS.has(gluedLong[1]))) {
      flags.push(arg);
    } else if (RG_SELECTION_VALUE_FLAGS.has(arg)) {
      if (index + 1 < args.length) flags.push(arg, args[++index]);
    } else if (RG_VALUE_FLAGS.has(arg)) {
      index++;
    } else if (/^-[^-]/.test(arg)) {
      index += rgShortGroupSelection(arg, args[index + 1], flags);
    }
  }
  return flags;
}

// Adds the file-choosing letters of a short flag group (-nuu, -g*.ts, -ng '*.ts') to `flags`; returns 1 when the group's
// last letter took the next word as its value, else 0.
function rgShortGroupSelection(group, nextWord, flags) {
  for (let position = 1; position < group.length; position++) {
    const letter = group[position];
    if (RG_SELECTION_LETTERS.has(letter)) flags.push(RG_SELECTION_LETTERS.get(letter));
    if (!SEARCH_VALUE_LETTERS.rg.includes(letter)) continue;
    const gluedValue = group.slice(position + 1);
    const value = gluedValue || nextWord;
    if (RG_SELECTION_VALUE_LETTERS.includes(letter) && value !== undefined) flags.push(`-${letter}`, value);
    return gluedValue ? 0 : 1;
  }
  return 0;
}

// The rg listings checkSecretFilesSearched already found free of secret files (folder and arguments), for this run.
const searchesListed = new Set();

// rg reads every file below its folders that its flags choose (rg -uu reads an ignored .env, rg BEGIN keys reads a
// plain id_ed25519): rg --files with the same flags lists them, and a secret file among them refuses the search, as the
// Grep tool's search is refused. No folder: the working directory, unless rg reads its input (a pipe, < x, xargs).
// A folder with a glob or a variable is not listed (cat keys/* is globReachesSecretFile's). The working directory is
// each folder a relative word may be relative to (secretDirectories): after cd x; rg foo, or Set-Location x; rg foo,
// both the start folder and x.
function checkSecretFilesSearched(command, args, context) {
  if (args.some(arg => RG_NO_SEARCH_FLAGS.has(arg))) return;
  const roots = searchRoots('rg', args);
  // a pipe right before rg feeds it, after a ) too (diff <(jq . a) <(jq . b) | rg x)
  const piped = PIPE_LINKS.has(command.before) || PIPE_LINKS.has((command.beforeOperators || []).at(-1));
  const readsInput = piped || command.inputs.length > 0 || command.heredocs.length > 0
    || command.hereStrings.length > 0 || Boolean(command.xargsInputUnknown);
  if (roots.length === 0 && readsInput) return;
  secretDirectories(context).filter(Boolean).forEach(directory => checkSecretFilesSearchedIn(directory, args, roots));
}

// checkSecretFilesSearched for one working directory (a Windows path).
function checkSecretFilesSearchedIn(directory, args, roots) {
  // a folder that does not exist holds no file to read: no rg is started for it
  const folders = (roots.length > 0 ? roots : ['.']).filter(root => root !== '-' && !/[*?[{$%`]/.test(root))
    .map(toWindowsPath).filter(folder => fs.existsSync(path.resolve(directory, folder)));
  if (folders.length === 0) return;
  const listingArgs = ['--files', ...rgSelectionFlags(args), '--', ...folders];
  // the same search twice in one command line is listed once
  const key = JSON.stringify([directory, listingArgs]);
  if (searchesListed.has(key)) return;
  searchesListed.add(key);
  const timeout = Math.min(SEARCH_LISTING_MAX_MS, lib.remainingMs() - SEARCH_LISTING_RESERVE_MS);
  const result = lib.run('rg', listingArgs, { cwd: directory, timeout });
  // no rg: the search does not run either
  if (result.errorCode === 'ENOENT') return;
  // a listing that timed out or overflowed its buffer is cut short and may be huge: stop before scanning it
  if (result.status === -1 || result.errorCode) {
    stop('the files this rg search would read could not be listed in time for secret files', 'search a smaller folder or name a glob');
  }
  let scanned = 0;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (++scanned % SEARCH_LISTING_CHECK_INTERVAL === 0) stopWhenOutOfTime();
    if (line === '' || !lib.secrets.isSecretPath(line, directory)) continue;
    stop(`never read secrets from the shell: ${line} is a secret file this search would read`,
      `${lib.secrets.secretHint(line, directory)}, or a folder or -g glob that leaves it out`);
  }
}

// `word`, when known, is the word that names the secret file: a credential store's own replacement (its client.json
// credentialPaths `use`) is named.
function secretReadBlocked(word, directory) {
  const value = word === undefined ? null : secretCandidateOf(word);
  stop('never read secrets from the shell', value ? lib.secrets.secretHint(value, directory) : lib.secrets.SECRET_HINT);
}

// Where an exact PID comes from: the client's background task id (when its transcript shows background tasks), or the
// PID recorded when the process was started.
function stopByNameBlocked() {
  const taskHint = lib.client.backgroundTasks.launched.length > 0 ? 'TaskStop <task id>, or ' : '';
  stop('processes are never stopped by name', `stop by exact PID, only a process this session started: ${taskHint}`
    + 'the PID recorded at its start ($!, (Start-Process -PassThru).Id)');
}

// PowerShell takes any unambiguous prefix of a parameter, and -Name:value glues the value on: -N, -Na:node, -Pr.
function namesProcessParameter(word) {
  const parameter = word.toLowerCase().split(':')[0];
  return (parameter.length >= 2 && '-name'.startsWith(parameter))
    || (parameter.length >= 3 && '-processname'.startsWith(parameter));
}

// True for a PowerShell parameter that takes the next word as its value: every Stop-Process parameter but its
// switches (-Force, -PassThru, -WhatIf, -Confirm, -Verbose, -Debug, or any prefix of one) and a glued -Name:value.
// -ErrorAction SilentlyContinue and -InputObject $p skip their value; an ambiguous prefix (-W) counts as a switch, so
// the word after it stays a target.
function takesProcessValue(word) {
  const parameter = word.toLowerCase();
  if (parameter.includes(':')) return false;
  return !POWERSHELL_STOP_SWITCHES.some(name => parameter.length >= 2 && name.startsWith(parameter));
}

// The PIDs one PowerShell word holds: a list such as 1,2 or @(1, 2) is split, and its commas and brackets are no
// targets (-Id 1 , 2 gives the words 1 , 2).
function powershellIdParts(word) {
  return word.replace(/^@?\(/, '').replace(/\)$/, '').split(',').map(part => part.trim()).filter(Boolean);
}

// Arguments that name the processes to stop: the words left after the flags and their values.
function stopTargets(args, powershell) {
  const targets = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('-') || arg.length === 1) {
      targets.push(arg);
      continue;
    }
    // Stop-Process -Id <n>: the value is the target PID, not a skipped option value
    if (powershell && /^-id$/i.test(arg) && index + 1 < args.length) {
      targets.push(args[++index]);
      continue;
    }
    const takesValue = powershell ? takesProcessValue(arg) : KILL_VALUE_FLAGS.has(arg);
    if (takesValue) index++;
  }
  return powershell ? targets.flatMap(powershellIdParts) : targets;
}

// taskkill /IM <name>, or /FI with any filter but "PID eq <n>".
function taskkillByName(args) {
  return args.some((arg, index) => TASKKILL_NAME_FLAGS.has(arg.toLowerCase())
    || (TASKKILL_FILTER_FLAGS.has(arg.toLowerCase()) && !TASKKILL_PID_FILTER.test((args[index + 1] || '').trim())));
}

// wmic process where <filter> delete (or call terminate): by name unless the filter is one exact ProcessId.
function wmicStopsByName(args) {
  const processIndex = args.findIndex(arg => arg.toLowerCase() === 'process');
  if (processIndex < 0 || !WMIC_STOP.test(args.join(' '))) return false;
  return !WMIC_PID_FILTER.test(args.slice(processIndex + 1).join(' '));
}

// pkill and killall; taskkill /IM or /FI; wmic process ... delete; Stop-Process, spps and PowerShell's kill with
// -Name, a name in place of a PID, or a quoted substitution that looks processes up ("$(pgrep node)").
// bash kill takes PIDs and job specs only (-n is its signal number there); kill -l lists signal names.
function stopsProcessByName(name, args, dialect) {
  if (name === 'pkill' || name === 'killall') return true;
  if (name === 'taskkill') return taskkillByName(args);
  if (name === 'wmic') return wmicStopsByName(args);
  if (!STOP_PROCESS_COMMANDS.has(name)) return false;
  if (args.some(arg => SUBSTITUTION_TEXT.test(arg) && PROCESS_LOOKUP_TEXT.test(arg))) return true;
  const powershell = name !== 'kill' || dialect === 'powershell';
  if (powershell && args.some(namesProcessParameter)) return true;
  if (!powershell && args.some(arg => /^-[lL]$/.test(arg))) return false;
  return stopTargets(args, powershell).some(target => !PROCESS_ID.test(target));
}

// The words an ask entry's "words" are compared with, and the arguments its "options" are looked for in: for git the
// subcommand (global flags skipped) and the arguments after it; for a package manager its words from the subcommand on
// (see packageWords); for any other command its arguments that do not start with '-', and all of its arguments.
// rg flags whose next word is the text to search for
const PATTERN_VALUE_FLAGS = new Set(['-e', '--regexp']);

function policyWords(name, args) {
  if (name === 'git') {
    // the subcommand, then the words after it that are no flags (git worktree remove)
    const index = gitSubcommandIndex(args);
    const rest = args.slice(index + 1);
    const words = [...args.slice(index, index + 1), ...rest.filter(arg => !arg.startsWith('-'))];
    return { words, readings: [words], options: rest, flagArgs: rest };
  }
  // npm --registry x install y, gh --repo o/r pr merge: a --flag the hook does not know may take the next word as its
  // value, so the words are read both ways and either reading counts
  const unknownLongFlags = args.filter(arg => /^--[^=]+$/.test(arg) && arg !== '--');
  if (PACKAGE_RUNNERS.has(name)) {
    const words = packageWords(name, args);
    return { words, readings: [words, packageWords(name, args, unknownLongFlags)], options: args, flagArgs: args };
  }
  const words = args.filter(arg => !arg.startsWith('-'));
  const valueFlags = new Set([...(COMMAND_VALUE_FLAGS.get(name) || []), ...unknownLongFlags]);
  return { words, readings: [words, positionals(args, valueFlags)], options: args, flagArgs: flagArguments(name, args) };
}

// The words of a command line that are in flag position, read left to right: the words before a -- reached in flag
// position, without the value of a flag in valueFlags (skipped, so a value that is -e or -- is no flag and no end
// marker: rg -e -- --count f searches for --). `ended` tells that a -- ended the options.
function wordsInFlagPosition(args, valueFlags) {
  const words = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--') return { words, ended: true };
    if (valueFlags.includes(args[index])) {
      index++;
      continue;
    }
    words.push(args[index]);
  }
  return { words, ended: false };
}

// The arguments of a command that can be its flags: those before a -- (what follows is a file or a pattern), without
// the value of rg -e/--regexp (rg -e --pre x searches for the text --pre).
function flagArguments(name, args) {
  return wordsInFlagPosition(args, name === 'rg' ? [...PATTERN_VALUE_FLAGS] : []).words;
}

// True when one argument is one of the entry's options: an exact flag, a long flag alone or as --flag=value, a
// shortened long flag git takes (--del for --delete), or a short flag letter in a group (-xa) before any letter that
// takes a value (in fd -tx the x is the type, not --exec).
function hasPolicyOption(options, args) {
  const exact = options.exact || [];
  const withValue = options.withValue || [];
  if (args.some(arg => exact.includes(arg) || withValue.some(flag => arg === flag || arg.startsWith(`${flag}=`)))) return true;
  const prefixOf = options.prefixOf || [];
  const isPrefix = arg => {
    const flag = arg.split('=')[0];
    return flag.startsWith('--') && flag.length >= MIN_LONG_FLAG_PREFIX && prefixOf.some(full => full.startsWith(flag));
  };
  if (args.some(isPrefix)) return true;
  const valueLetters = options.shortValueLetters || '';
  return [...(options.shortLetters || '')].some(letter => shortGroupHas(args, letter, valueLetters));
}

// python -m pip, python -mpip and python -Im pip: the module a python command runs and the index of the word after
// it; null when it runs none (a script, -c code or - first).
function pythonModule(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('-') || arg === '-' || arg === '--') return null;
    // switches may come before the m in one group; -c, -W and -X take the rest as their own value
    const group = /^-([A-Za-z]*?)m(.*)$/.exec(arg);
    if (group && !/[cWX]/.test(group[1])) {
      return group[2] !== '' ? { name: group[2], next: index + 1 } : { name: args[index + 1], next: index + 2 };
    }
    if (/^-[A-Za-z]*c/.test(arg)) return null;
    if (PYTHON_VALUE_OPTIONS.has(arg)) index++;
  }
  return null;
}

// python -m pip install: the module is one of module.names and module.then follows it.
function runsPolicyModule(module, args) {
  const found = pythonModule(args);
  return Boolean(found) && module.names.includes(found.name) && args.slice(found.next).includes(module.then);
}

// The reading of the command's words that the entry's words start (all of them when it names none); null when none.
function matchingWords(entry, parsed) {
  if (!entry.words) return parsed.words;
  const startsReading = reading => entry.words.every((choices, index) => choices.includes(reading[index]));
  return parsed.readings.find(startsReading) || null;
}

// yarn with no words (only flags such as --frozen-lockfile, or --cwd web) installs; yarn --version does not.
function hasNoPolicyWords(args, parsed) {
  return parsed.readings.some(reading => reading.length === 0) && !args.some(arg => INFO_FLAGS.has(arg));
}

// Every condition the entry names holds: the leading words, an option, an argument matching its argPattern, no words
// at all, a python module, and none of its `unless` arguments.
function matchesPolicyEntry(entry, args, parsed) {
  if (matchingWords(entry, parsed) === null) return false;
  if (entry.options && !hasPolicyOption(entry.options, parsed.flagArgs || parsed.options)) return false;
  // argNotLast: the last argument is where cp writes, so cp x /dev/null copies into nothing and empties no file
  const patternArgs = entry.argNotLast ? parsed.options.slice(0, -1) : parsed.options;
  const patternIndex = entry.argRegExp ? patternArgs.findIndex(arg => entry.argRegExp.test(arg)) : 0;
  if (patternIndex < 0) return false;
  // skipBefore: node --check land.mjs only reads the script, so these flags before the matching argument end the ask;
  // another word before it (node tools/x.mjs --check land.mjs) makes the flag that word's own
  const wordsBefore = patternArgs.slice(0, patternIndex);
  if (entry.skipBefore && wordsBefore.every(arg => arg.startsWith('-')) && wordsBefore.some(arg => entry.skipBefore.includes(arg))) return false;
  if (entry.noArgs && !hasNoPolicyWords(args, parsed)) return false;
  if (entry.module && !runsPolicyModule(entry.module, args)) return false;
  if (entry.unless && args.some(arg => entry.unless.includes(arg))) return false;
  return true;
}

// The entry's reason with {command} and {word} filled in.
function policyReason(entry, name, parsed) {
  const words = matchingWords(entry, parsed) || parsed.words;
  return entry.reason.replace('{command}', name).replace('{word}', words[0]);
}

// pip3.14 is pip, and python3.12 or pythonw is python, for the ask list: the name an entry lists, for a command whose
// own name no entry lists.
function policyCommandName(name) {
  if (/^pip\d+(\.\d+)*$/.test(name)) return 'pip';
  if (/^pythonw?\d*(\.\d+)*$/.test(name)) return 'python';
  return name;
}

// Commands that need your confirmation outside bypassPermissions mode (the "ask" list of policy/shell-policy.json, the
// first matching entry of the command); null when none is needed. Without a usable list every command needs it.
function confirmationReason(name, args) {
  const askEntries = askEntriesByCommand();
  if (askEntries === null) return POLICY_UNREADABLE_REASON;
  const entries = askEntries.get(name) || askEntries.get(policyCommandName(name));
  if (!entries) return null;
  const parsed = policyWords(policyCommandName(name), args);
  const entry = entries.find(candidate => matchesPolicyEntry(candidate, args, parsed));
  if (!entry) return null;
  return policyReason(entry, name, parsed);
}

// A word whose value is only known when the command runs: a variable ($c, $(...) kept in a bash word), a PowerShell
// array or splat (@('push'), @params); in cmd text also %NAME% and !NAME!.
function isComputedWord(word, dialect = 'posix') {
  return COMPUTED_WORD.test(word) || (dialect === 'cmd' && CMD_COMPUTED_WORD.test(word));
}

// True when a variable or a $( ) stands inside the word (pu$x, "pu$('sh')"; in cmd text pu%x%).
function hasEmbeddedExpansion(word, dialect) {
  return EMBEDDED_EXPANSION.test(word) || (dialect === 'cmd' && CMD_EMBEDDED_EXPANSION.test(word));
}

// The ask a command with a computed name ($g push, & $g push, & (Get-Command git) push) would need for its arguments:
// the reason of the first ask entry with words, options or a module whose conditions the arguments meet, named with
// the computed name; null when none fits. Entries that ask for any arguments (rm, Remove-Item) or for none (yarn) are
// left out: they would make every computed call ask; delete-style arguments (-rf, -Recurse, -Force with a path) ask as
// rm or Remove-Item. Arguments in a form git refuses (reset --hard, clean -f,
// checkout -- ., stash) ask too: the name may be git.
function computedCommandReason(target, args) {
  const gitForm = refusedGitForm(args);
  if (gitForm) return `${gitForm} (run through ${target}, a command name the hook cannot see)`;
  const askEntries = askEntriesByCommand();
  if (askEntries === null) return POLICY_UNREADABLE_REASON;
  for (const [name, entries] of askEntries) {
    const parsed = policyWords(name, args);
    const entry = entries.find(candidate => (candidate.words || candidate.options || candidate.module)
      && matchesPolicyEntry(candidate, args, parsed));
    if (entry) {
      const reason = policyReason(entry, name, parsed);
      return `${reason} (run through ${target}, a command name the hook cannot see)`;
    }
  }
  if (hasDeleteStyleArguments(args)) return `rm or Remove-Item (run through ${target}, a command name the hook cannot see)`;
  return null;
}

// -r, -rf, -fr, -Recurse, -Force or --recursive with a path: the arguments of rm and Remove-Item.
function hasDeleteStyleArguments(args) {
  const hasFlag = args.some(arg => /^(-(r|rf|fr)|--?(recurse|recursive|force))$/i.test(arg));
  return hasFlag && args.some(arg => !arg.startsWith('-'));
}

// An ask command whose policy word is computed (git $c, git $('push'), git @('push'), gh pr $x): the word the ask
// depends on is unknown, so the command may be the one that needs confirmation. `after` is the operator after the
// command's last word: a PowerShell $( or ( right there is the next word, a computed one.
function computedPolicyWordReason(name, args, after, dialect = 'posix') {
  const askEntries = askEntriesByCommand();
  const wordEntries = askEntries === null ? []
    : (askEntries.get(name) || askEntries.get(policyCommandName(name)) || []).filter(entry => entry.words);
  if (wordEntries.length === 0) return null;
  const neededWords = Math.max(...wordEntries.map(entry => entry.words.length));
  const words = policyWords(name, args).words.slice(0, neededWords);
  // A word at this index matters only when the literal words before it start some entry (gh api $url: no gh entry
  // starts with api).
  const entryContinuesAt = index => wordEntries.some(entry => entry.words.length > index
    && entry.words.slice(0, index).every((choices, position) => choices.includes(words[position].toLowerCase())));
  const computedIndex = words.findIndex(word => isComputedWord(word, dialect) || hasEmbeddedExpansion(word, dialect));
  if (computedIndex >= 0) {
    if (!entryContinuesAt(computedIndex)) return null;
    // the lexer leaves @('push') as @(push
    const shown = words.slice(0, computedIndex + 1).map(word => (word.startsWith('@(') ? '@(...)' : word));
    return `${name} ${shown.join(' ')} (a computed word; the command may need confirmation)`;
  }
  if (words.length < neededWords && GROUP_OPENERS.has(after) && entryContinuesAt(words.length)) {
    return `${name} ${[...words, `${after}...)`].join(' ')} (a computed word; the command may need confirmation)`;
  }
  return null;
}

// Set-Alias g git, New-Alias -Name zz -Value Remove-Item: the alias target (the -Value value, else the second
// positional word), or null.
function aliasTarget(args) {
  const positional = [];
  for (let index = 0; index < args.length; index++) {
    const { name, value } = splitParameter(args[index]);
    if (!name.startsWith('-') || name.length < 2) {
      positional.push(args[index]);
    } else if ('-value'.startsWith(name)) {
      return value !== null ? value : (args[index + 1] ?? null);
    } else if (ALIAS_VALUE_PARAMETERS.some(parameter => parameter.startsWith(name)) && value === null) {
      index++;
    }
  }
  return positional[1] ?? null;
}

// An alias for a command of the ask list runs it under a name the hook does not know, in this command line or in a
// later one of the same shell session, so defining it needs the confirmation.
function aliasReason(name, args) {
  if (!ALIAS_COMMANDS.has(name)) return null;
  const target = aliasTarget(args);
  if (!target) return null;
  const targetName = commandName(target);
  const askEntries = askEntriesByCommand();
  if (askEntries !== null && !askEntries.has(targetName)) return null;
  return `an alias for ${target} (${name})`;
}

// .NET deletes in a PowerShell line: [System.IO.File]::Delete(...), [IO.Directory]::Delete(...), and a .Delete()
// method call on a FileInfo or DirectoryInfo ((Get-Item x).Delete(), $_.Delete()). They delete as Remove-Item does,
// so they need its confirmation (the remove-item entry of the ask list). Read on the text with quoted parts blanked.
function dotNetDeleteReason(masked) {
  const staticDelete = DOTNET_STATIC_DELETE.exec(masked);
  const methodDelete = DOTNET_DELETE_METHOD.test(masked);
  if (!staticDelete && !methodDelete) return null;
  const form = staticDelete ? staticDelete[0].replace(/[\s(]/g, '') : '.Delete()';
  const reason = confirmationReason('remove-item', []);
  return reason === null ? null : `${reason} (${form})`;
}

// [Diagnostics.Process]::Start('git', 'push'), [scriptblock]::Create('git push') and
// $ExecutionContext.InvokeCommand.InvokeScript('git push'): { text, form, computed }, the text they run read from the
// command's words (the lexer keeps the call and its first argument in one word: [scriptblock]::Create(git push), or
// null. computed: a script text from a variable or an expression ([scriptblock]::Create($v)), unknown to the hook.
function dotNetRunText(command, context) {
  const words = command.words.map(token => token.value);
  for (let index = 0; index < words.length; index++) {
    const match = DOTNET_RUN_CALL.exec(words[index]) || DOTNET_SCRIPT_CALL.exec(words[index]);
    if (!match) continue;
    const runsScript = !/diagnostics\.process/i.test(words[index]);
    const argumentStart = words[index].length - match[1].length;
    const callToken = command.words[index];
    // only the expansions inside the call's parentheses: $ExecutionContext before them is no script text
    const argumentPart = { value: callToken.value, refs: (callToken.refs || []).filter(ref => ref.offset >= argumentStart) };
    const unknown = resolveWord(argumentPart, context, 'powershell').unresolved
      || command.words.slice(index + 1).some(token => token.unresolved) || (match[1] === '' && GROUP_OPENERS.has(command.after));
    const form = words[index].slice(0, argumentStart - 1);
    // [Diagnostics.Process]::Start($p): a program from a variable or an expression (a ProcessStartInfo) asks
    return { text: [match[1], ...words.slice(index + 1)].join(' ').replace(/,/g, ' '), form, computed: runsScript && unknown,
      unknownProcess: !runsScript && unknown };
  }
  return null;
}

// & $g push, & (Get-Command git) push, . $(...) x: a PowerShell call operator before a variable or an expression
// (PowerShell runs a variable or expression as a command only after & or .). The lexer splits an expression from
// the words after it and joins & to the operators before it, so the calls are read from the text: each call's target
// and its argument text up to the end of its statement.
function computedCalls(text, masked) {
  const calls = [];
  for (const match of masked.matchAll(COMPUTED_CALL)) {
    stopWhenOutOfTime();
    const targetStart = match.index + match[0].length - match[3].length;
    let targetEnd;
    if (match[3] === '$') {
      const variable = POWERSHELL_VARIABLE.exec(text.slice(targetStart));
      targetEnd = targetStart + (variable ? variable[0].length : 1);
    } else {
      targetEnd = closingParen(text, match.index + match[0].length - 1, ESCAPE_CHARS.powershell) + 1;
    }
    const statementEnd = masked.slice(targetEnd).search(STATEMENT_END);
    const argumentText = statementEnd < 0 ? text.slice(targetEnd) : text.slice(targetEnd, targetEnd + statementEnd);
    calls.push({ target: `${match[2]} ${text.slice(targetStart, targetEnd)}`, argumentText });
  }
  return calls;
}

// The asks of a PowerShell call operator with a computed target: the arguments decide (computedCommandReason).
function checkComputedCalls(text, masked, context) {
  if (context.confirmation) return;
  for (const call of computedCalls(text, masked)) {
    stopWhenOutOfTime();
    const args = lex(call.argumentText, 'powershell').tokens.filter(token => token.type === 'word').map(token => token.value);
    const reason = computedCommandReason(call.target, args);
    if (reason) {
      context.confirmation = reason;
      return;
    }
  }
}

// The parameter name and its -Name:value value (null without a colon), lower case.
function splitParameter(word) {
  const lower = word.toLowerCase();
  const colon = lower.indexOf(':');
  return colon < 0 ? { name: lower, value: null } : { name: lower.slice(0, colon), value: lower.slice(colon + 1) };
}

// Get-ChildItem walks the tree with -Recurse (any prefix, unless -Recurse:$false) or with -Depth above 0: the name of
// the parameter that does, else ''.
function recursiveListingParameter(args) {
  for (const [index, arg] of args.entries()) {
    const { name, value: ownValue } = splitParameter(arg);
    // -Recurse: $false and -Depth: 2 put the value in the next word, as -Depth 2 does
    const value = ownValue === '' ? (args[index + 1] || '').toLowerCase() : ownValue;
    if (name.length >= 2 && '-recurse'.startsWith(name) && value !== '$false') return '-Recurse';
    if (name.length < DEPTH_MIN_LENGTH || !'-depth'.startsWith(name)) continue;
    const depth = value === null ? args[index + 1] : value;
    if (depth !== '0') return '-Depth';
  }
  return '';
}

// Index of the code word after the interpreter's own options: node -e/-p/--eval=; -1 when there is none. The first
// non-option word is the script: a later -p is the script's own flag.
function nodeCodeIndex(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (/^--(eval|print)=/.test(arg)) return index;
    if (NODE_CODE_FLAGS.has(arg)) return index + 1;
    if (!arg.startsWith('-') || arg === '-' || arg === '--') return -1;
    if (NODE_VALUE_FLAGS.has(arg)) index++;
  }
  return -1;
}

// python -c, also in a group such as -Ic; -1 when there is none. A script, - or -m ends the interpreter's options.
function pythonCodeIndex(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (/^-[A-Za-z]*c$/.test(arg)) return index + 1;
    if (/^-[A-Za-z]*m$/.test(arg) || !arg.startsWith('-') || arg === '-') return -1;
    if (PYTHON_VALUE_OPTIONS.has(arg)) index++;
  }
  return -1;
}

// The code words a program runs from its own flag (node -e, python -c, pwsh -Command ...), without the $( ) that
// bash expands in them; [] when it has none. pwsh -Command takes every word after it: each is tested on its own,
// because a word that is a bare /tmp path is a plain argument.
function codeStringsOf(name, argTokens) {
  const args = argTokens.map(token => token.value);
  let first = -1;
  let end = -1;
  if (name === 'node') first = nodeCodeIndex(args);
  else if (PYTHON_COMMANDS.has(name)) first = pythonCodeIndex(args);
  else if (name === 'pwsh' || name === 'powershell') {
    const flagIndex = args.findIndex(isPowershellTextFlag);
    first = flagIndex < 0 ? -1 : flagIndex + 1;
    if (name === 'powershell' && flagIndex < 0) first = windowsPowershellCommandIndex(args);
    // -CommandWithArgs takes one word of text: the words after it are its $args
    end = flagIndex >= 0 && powershellCommandFlag(args[flagIndex]) === 'commandWithArgs' ? first + 1 : args.length;
  }
  if (first < 0 || first >= args.length) return [];
  if (end < 0) end = first + 1;
  return argTokens.slice(first, end).map(token => (token.expansions || [])
    .reduce((text, expansion) => text.split(expansion).join(''), token.value));
}

function stopGitBashTmp(dialect) {
  if (dialect === 'powershell') {
    stop('a /tmp path inside the code string of node -e, python -c or pwsh -Command resolves to C:\\tmp there',
      `a plain argument (node -e "...process.argv[1]" $env:TEMP\\${lib.client.tempName}\\x), or process.env.TEMP / os.environ["TEMP"] in the code`);
  }
  stop('a Git Bash /tmp path inside the code string of node -e, python -c or pwsh -Command resolves to C:\\tmp there',
    `a plain argument (node -e "...process.argv[1]" /tmp/${lib.client.tempName}/x; Git Bash converts it), process.env.TEMP or `
    + `os.environ["TEMP"] in the code, or "$(cygpath -m /tmp/${lib.client.tempName}/x)" (forward slashes; backslashes break JS and Python strings)`);
}

// Select-String (sls only in PowerShell: in bash it is the serverless CLI), --no-verify, dotnet watch and an
// interactive test UI (--headed, --ui, show-report) as the words of a command, not as text an rg or echo holds.
function checkCommandWords(name, args, dialect) {
  if (name === 'select-string' || (name === 'sls' && dialect === 'powershell')) stop('Select-String is blocked', withInstallHint('rg'));
  if (TEXT_ARGUMENT_COMMANDS.has(name)) return;
  const lowerArgs = args.map(arg => arg.toLowerCase());
  if (lowerArgs.some(arg => arg === '--no-verify' || arg.startsWith('--no-verify='))) stop('--no-verify skips the hooks', 'fix the hook failure');
  if (name === 'dotnet' && lowerArgs.find(arg => !arg.startsWith('-')) === 'watch') stop('watch mode never ends', 'run once');
  if (lowerArgs.some(arg => INTERACTIVE_TEST_FLAG.test(arg) || arg === 'show-report')) {
    stop('interactive test UI is blocked', 'headless, --reporter');
  }
}

function checkCommand(name, args, context, argTokens = [], inputUnknown = false, prefixWords = []) {
  const lowerArgs = args.map(arg => arg.toLowerCase());
  const shortFlags = args.filter(arg => /^-[^-]/.test(arg));
  const tmpPattern = name === 'pwsh' || name === 'powershell' ? GIT_BASH_TMP_PATH_PWSH : GIT_BASH_TMP_PATH;
  if (codeStringsOf(name, argTokens).some(code => tmpPattern.test(code))) stopGitBashTmp(context.dialect);
  // cmd's find is the text finder (find /c /v "" counts lines): rg does that, fd does not
  if (name === 'find') stop('find is blocked', withInstallHint(context.dialect === 'cmd' ? 'rg' : 'fd'));
  if (name === 'tree') stop('tree is blocked', withInstallHint('eza -T'));
  // PowerShell's ls is Get-ChildItem, whose -ReadOnly is no -R: its own check below
  if (name === 'ls' && ((context.dialect !== 'powershell' && shortFlags.some(flag => /^-[A-Za-z]*R[A-Za-z]*$/.test(flag)))
    || lowerArgs.some(arg => arg.length >= LS_RECURSIVE_MIN_LENGTH && '--recursive'.startsWith(arg)))) {
    stop('ls -R is blocked', withInstallHint('eza -T'));
  }
  if (name === 'dir' && lowerArgs.includes('/s')) stop('dir /s is blocked', withInstallHint('fd'));
  // PowerShell dir/ls/gci/Get-ChildItem -Recurse (any prefix, any case, not :$false) or -Depth above 0 walks the
  // tree like Get-ChildItem
  const walkingParameter = context.dialect === 'powershell' && POWERSHELL_LIST_COMMANDS.has(name) ? recursiveListingParameter(args) : '';
  if (walkingParameter) stop(`Get-ChildItem ${walkingParameter} is blocked`, withInstallHint('fd'));
  if (['grep', 'egrep', 'fgrep'].includes(name)
    && (shortFlags.some(flag => /[rR]/.test(flag))
      || lowerArgs.some((arg, index) => arg === '--recursive' || arg === '--dereference-recursive'
        || arg === '--directories=recurse' || (arg === '-d' && lowerArgs[index + 1] === 'recurse')))) {
    stop('recursive grep is blocked', withInstallHint('rg'));
  }
  if (name === 'wc') stop('wc is blocked', `rg -c '' <file> or <command> | rg -c '' (line count), ${withInstallHint('tokei')} (code stats)`);
  if (name === 'cloc') stop('cloc is blocked', withInstallHint('tokei'));
  if (name === 'findstr') stop('findstr is blocked', withInstallHint('rg'));
  if (name === 'fzf' && !args.some(arg => arg === '-f' || /^-f./.test(arg) || arg.startsWith('--filter'))) stop('fzf is human-only', "fzf -f '<query>' as a filter, or rg");
  if (name === 'bat' && !args.some(arg => arg === '--show-all' || /^-[A-Za-z]*A/.test(arg))) stop('bat is human-only', `the ${TOOL_NAMES.read} tool, or bat -A -pp for invisible characters`);
  if (name === 'delta') stop('delta is human-only', 'git diff --stat or git diff');
  // the anywhere rules see only unquoted text; a quoted "--watch" reaches the program all the same
  // (a quoted "--no-verify" matters to git only, where checkGit reads it)
  if (!TEXT_ARGUMENT_COMMANDS.has(name) && args.some(arg => WATCH_WORD.test(arg))) stop('watch mode never ends', 'run once');
  checkCommandWords(name, args, context.dialect);
  // PowerShell lists ('.env','x.txt', a.txt, b.txt, $f = @('.env', 'x.txt')): every item is a path to check, and a
  // native program such as git gets each item as an argument of its own
  const bound = context.dialect === 'powershell' && argTokens.length === args.length ? powershellArguments(argTokens) : null;
  const listItems = new Map((bound || []).filter(arg => arg.items).map(arg => [arg.value, arg.items]));
  const boundValues = bound ? bound.map(arg => arg.value) : args;
  const itemsOf = values => (listItems.size === 0 ? [] : values.flatMap(value => listItems.get(value) || []));
  // a list is its items only (Set-Content -Path 'a.txt','b.txt' writes a.txt and b.txt, no file named a.txt,b.txt)
  const asItems = values => values.flatMap(value => listItems.get(value) || [value]);
  // the command's own arguments: not the literals of a command group after it (see withGroupArguments)
  const ownValues = bound ? bound.filter(arg => !arg.fromGroup).map(arg => arg.value) : args;
  const ownArgs = bound ? args.filter((arg, index) => !argTokens[index].fromGroup) : args;
  // PowerShell's -Exclude names what a copy, move or read leaves out (Copy-Item src d -Exclude .env,.git)
  const kept = bound && EXCLUDE_COMMANDS.has(name) ? withoutExcludeValues(bound) : bound;
  const readArgs = kept ? kept.flatMap(arg => arg.words) : args;
  const readValues = kept ? kept.map(arg => arg.value) : boundValues;
  if (!SECRET_SAFE_COMMANDS.has(name)) {
    const directories = secretDirectories(context);
    for (const arg of [...secretReadCandidates(name, readArgs), ...itemsOf(secretReadCandidates(name, readValues))]) {
      const matched = directories.findIndex(folder => isSecretFile(arg, folder));
      if (matched >= 0) secretReadBlocked(arg, directories[matched]);
      if (globReachesSecretFile(arg, context)) secretReadBlocked(arg, directories[0]);
    }
  }
  if (name === 'git') checkGit(args, context, inputUnknown, prefixWords);
  if (name === 'git' && listItems.size > 0) checkGit(bound.flatMap(arg => arg.items || [arg.value]), context, inputUnknown, prefixWords);
  // fd -x git add {}: the names come from fd's output
  const execAt = name === 'fd' ? args.findIndex(arg => /^(-x|-X|--exec|--exec-batch)$/.test(arg)) : -1;
  if (execAt >= 0 && commandName(args[execAt + 1] || '') === 'git') checkGit(args.slice(execAt + 2), context, true);
  if (stopsProcessByName(name, args, context.dialect)) stopByNameBlocked();
  if (['fd', 'rg', 'ast-grep', 'sg'].includes(name)) checkSearchRoots(name, args, context);
  if (isWatchRun(name, args)) stop('watch mode never ends', 'run once');
  if (isDevServer(name, args, context.cwd || context.inputCwd)) stop(DEV_SERVER_HINT.rule, DEV_SERVER_HINT.use);
  // PowerShell's aliases sc, ac and ni are Set-Content, Add-Content and New-Item
  const writer = context.dialect === 'powershell' ? POWERSHELL_WRITE_ALIASES.get(name) || name : name;
  if (WRITE_COMMANDS.has(writer) || (writer === 'new-item' && args.some(arg => psParameterPrefix(arg, '-value')))) {
    asItems(writeCommandTargets(writer, ownValues, context.dialect))
      .forEach(target => checkWriteTarget(target, context.cwd, context.dialect));
  }
  if (PATH_ARG_COMMANDS.has(writer)) {
    asItems(ownValues.filter(arg => !arg.startsWith('-')))
      .forEach(arg => checkReservedName(arg, context.dialect, WRITE_COMMANDS.has(writer)));
  }
  directoryOptionValues(name, ownArgs).forEach(value => checkReservedName(value, context.dialect, false));
  // Remembered, not answered yet: a later block in the same command line must still win.
  if (!context.confirmation) context.confirmation = confirmationReason(name, ownArgs);
  // a native program gets each list item as an argument of its own: git ('push','origin') and git push,--force ask
  // as git push does
  const ownLists = bound ? bound.filter(arg => !arg.fromGroup) : [];
  if (!context.confirmation && ownLists.some(arg => arg.items)) {
    context.confirmation = confirmationReason(name, ownLists.flatMap(arg => arg.items || [arg.value]));
  }
}

// True when a word is a shell program, however it is wrapped (sudo bash, wsl bash, mise exec -- bash ...).
function hasShellWord(command) {
  return command.words.some(token => SHELL_PROGRAMS.has(commandName(token.value)));
}

// source /dev/stdin, . /dev/stdin and eval "$(cat)" run what their input holds.
function runsInputAsScript(command, dialect) {
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, dialect);
  const name = commandName(words[start] || '');
  if (name === 'eval') return true;
  return (name === 'source' || name === '.') && STDIN_SCRIPT_PATHS.has(words[start + 1]);
}

// For each command, whether it (or a later command of its pipeline) is a shell that executes what feeds it; a ( ) or
// { } group before a | feeds it as a whole ((cat <<EOF ...) | bash). `producers` from pipeProducers.
// Computed in one backward pass so the whole analysis stays linear in the command length.
function computeFeedsShell(commands, dialect, producers) {
  const feeds = new Array(commands.length).fill(false);
  // the members of one fed group share their left side: it is marked once
  const marked = new Set();
  for (let index = commands.length - 1; index >= 0; index--) {
    const command = commands[index];
    feeds[index] = feeds[index] || hasShellWord(command) || runsInputAsScript(command, dialect);
    const producer = producers[index];
    if (!feeds[index] || !producer || marked.has(producer)) continue;
    marked.add(producer);
    for (let at = producer.start; at <= producer.end; at++) feeds[at] = true;
  }
  return feeds;
}

// eval, source and . : they run text as a script.
function isScriptRunner(command, dialect) {
  const words = command.words.map(token => token.value);
  return SCRIPT_RUNNERS.has(commandName(words[commandStart(words, null, dialect)] || ''));
}

function isNestedCommandFlag(shell, word) {
  return NESTED_COMMAND_FLAGS.has(word.toLowerCase()) || (POSIX_SHELLS.has(shell) && GROUPED_COMMAND_FLAG.test(word));
}

// pwsh/powershell take any unambiguous prefix of -Command (-c, -com, ...) and of -EncodedCommand (-e, -enc, ...), and
// its alias -ec; pwsh 7.4 and later also -CommandWithArgs (-cwa, or a prefix from -commandw on).
// -Command is followed by the command text; -EncodedCommand by base64 (UTF-16LE) that decodes to it;
// -CommandWithArgs by the command text, the words after it being its $args.
function powershellCommandFlag(word) {
  const flag = powershellSwitch(word).toLowerCase();
  if (flag.length >= 2 && '-command'.startsWith(flag)) return 'command';
  if (flag === '-ec' || (flag.length >= 2 && '-encodedcommand'.startsWith(flag))) return 'encoded';
  if (flag === '-cwa' || (flag.length >= '-commandw'.length && '-commandwithargs'.startsWith(flag))) return 'commandWithArgs';
  return null;
}

// True for a flag that is followed by PowerShell command text: -Command or -CommandWithArgs.
function isPowershellTextFlag(word) {
  const flag = powershellCommandFlag(word);
  return flag === 'command' || flag === 'commandWithArgs';
}

// powershell /c, pwsh /Command and powershell <en dash>c: powershell.exe and pwsh read a leading / or Unicode dash
// of an argument as the - of a parameter.
const POWERSHELL_SWITCH_START = new RegExp(`^(?:/|${POWERSHELL_DASH.source}).`);

function powershellSwitch(word) {
  return POWERSHELL_SWITCH_START.test(word) ? `-${word.slice(1)}` : word;
}

// Decodes a -EncodedCommand base64 (UTF-16LE) argument and analyses it as PowerShell.
function analyzeEncodedCommand(word, context, depth) {
  const decoded = Buffer.from(word, 'base64').toString('utf16le');
  if (decoded) analyzeText(decoded, context, depth + 1, 'powershell');
}

// pwsh -EncodedCommand <word>: literal base64 is decoded and checked; a value the hook cannot read (a variable,
// "$(cat f)", a ( ) or $( ) right after the flag, text that is no base64) is refused.
function analyzeEncodedWord(command, words, wordIndex, form, context, depth) {
  const token = command.words[wordIndex];
  if (!token) {
    if (GROUP_OPENERS.has(command.after) && !command.afterResolved) stopComputedText(form);
    return;
  }
  const isBase64 = BASE64_TEXT.test(token.value) && token.value.length % BASE64_GROUP_LENGTH === 0;
  if (token.unresolved || !isBase64) stopComputedText(form);
  analyzeEncodedCommand(words[wordIndex], context, depth);
}

function shellDialect(shell) {
  if (shell === 'cmd') return 'cmd';
  if (shell === 'pwsh' || shell === 'powershell') return 'powershell';
  return 'posix';
}

// bash -c '...', bash -lc '...', cmd /c ..., pwsh -Command ..., "$SHELL" -c ... : the rest after a shell word and
// its flag is a command of its own, in that shell's syntax. A variable as the command word is taken for a POSIX shell.
function analyzeNestedShell(command, words, context, depth) {
  const nested = nestedShellCommand(words, context.dialect);
  if (!nested) return;
  const form = nested.bare ? nested.shell : `${nested.shell} ${words[nested.flagIndex]}`;
  if (nested.encoded) {
    analyzeEncodedWord(command, words, nested.commandIndex, form, context, depth);
    return;
  }
  // bash -c "$x" and pwsh -Command $x run text from a variable or a command: the command text word for a POSIX shell
  // (the words after it are its $0, $1, ...) and for pwsh -CommandWithArgs, every word after the flag for PowerShell
  const singleWord = POSIX_SHELLS.has(nested.shell) || nested.withArgs;
  const textTokens = singleWord ? command.words.slice(nested.commandIndex, nested.commandIndex + 1)
    : command.words.slice(nested.commandIndex);
  const afterFlag = nested.commandIndex >= words.length && command.after === '$(' && !command.afterResolved;
  // cat x | xargs sh -c, xargs pwsh -c echo: xargs adds the words it reads, which become the text (or join it)
  const inputIsText = command.xargsInputUnknown && (!singleWord || nested.commandIndex >= words.length);
  if (textTokens.some(token => token.tooManyLoopValues)) stopTooManyLoopValues(form);
  if (textTokens.some(token => token.unresolved) || afterFlag || inputIsText) stopComputedText(form);
  if (nested.commandIndex < words.length) {
    const tokens = command.words.slice(nested.commandIndex);
    // cmd /cgit push: the text glued to /c starts the command
    if (nested.glued !== undefined) tokens[0] = { value: nested.glued };
    const texts = wordTextVariants(tokens);
    if (texts === null) stopTooManyLoopValues(form);
    // the nested shell is a process of its own: what its text sets ends with it
    texts.forEach(text => withOwnKnownValues(context, () => analyzeText(text, context, depth + 1, shellDialect(nested.shell))));
    analyzeWrittenNestedShell(command, texts[0], context, depth);
  }
}

// bash -c "git $x" read as written too (analyzeWrittenText).
function analyzeWrittenNestedShell(command, text, context, depth) {
  if (!command.writtenWords) return;
  const written = command.writtenWords;
  const nested = nestedShellCommand(written.map(token => token.value), context.dialect);
  if (!nested || nested.encoded || nested.commandIndex >= written.length) return;
  const tokens = written.slice(nested.commandIndex);
  if (nested.glued !== undefined) tokens[0] = { value: nested.glued };
  const writtenText = tokens.map(token => token.value).join(' ');
  analyzeWrittenText(writtenText, text, context, depth + 1, shellDialect(nested.shell));
}

// The texts some words may join to when a word holds a for-loop variable (for b in x y; do bash -c "echo $b"; done):
// one text per combination of the loop values; null when there are more than MAX_LOOP_VALUES.
function wordTextVariants(tokens) {
  let texts = [''];
  for (let index = 0; index < tokens.length; index++) {
    const choices = tokens[index].variants || [tokens[index].value];
    texts = texts.flatMap(text => choices.map(choice => (index === 0 ? choice : `${text} ${choice}`)));
    if (texts.length > MAX_LOOP_VALUES) return null;
  }
  return texts;
}

// The first shell word with a command flag: { shell, commandIndex (the first word of its command text), encoded },
// or null.
function nestedShellCommand(words, dialect) {
  const start = commandStart(words, null, dialect);
  for (let shellIndex = 0; shellIndex < words.length; shellIndex++) {
    // "$SHELL" -c: a variable as the command is taken for a POSIX shell in bash only ($targets -contains $x in
    // PowerShell is a comparison)
    const variableShell = dialect === 'posix' && shellIndex === start && VARIABLE_WORD.test(words[shellIndex]);
    const shell = variableShell ? 'sh' : commandName(words[shellIndex]);
    if (!SHELL_PROGRAMS.has(shell)) continue;
    const isPowershell = shell === 'pwsh' || shell === 'powershell';
    // only as the command itself: rg -n powershell docs names the word
    const runsBare = shell === 'powershell' && shellIndex === start;
    const bareIndex = runsBare ? windowsPowershellCommandIndex(words.slice(shellIndex + 1)) : -1;
    for (let index = shellIndex + 1; index < words.length; index++) {
      if (bareIndex >= 0 && index === shellIndex + 1 + bareIndex) {
        return { shell, commandIndex: index, flagIndex: shellIndex, encoded: false, bare: true };
      }
      const powershellFlag = isPowershell ? powershellCommandFlag(words[index]) : null;
      if (powershellFlag === 'encoded') return { shell, commandIndex: index + 1, flagIndex: index, encoded: true };
      if (powershellFlag === 'commandWithArgs') {
        return { shell, commandIndex: index + 1, flagIndex: index, encoded: false, withArgs: true };
      }
      if (powershellFlag === 'command' || isNestedCommandFlag(shell, words[index])) {
        // bash -c -- 'git stash': a -- ends the options, so the command is the word after it, not the -- itself.
        // bash -c -x 'git stash': a POSIX shell reads options after -c too, up to the first word that is none.
        const commandIndex = POSIX_SHELLS.has(shell) ? posixCommandTextIndex(words, index + 1)
          : words[index + 1] === '--' ? index + 2 : index + 1;
        return { shell, commandIndex, flagIndex: index, encoded: false };
      }
      // cmd /cgit push and cmd /c"git push": cmd reads the text glued to /c (or /k) as the start of the command
      const glued = shell === 'cmd' ? CMD_GLUED_COMMAND_FLAG.exec(words[index]) : null;
      if (glued) return { shell, commandIndex: index, flagIndex: index, encoded: false, glued: glued[1] };
    }
  }
  return null;
}

// The index of a POSIX shell's command text from `index` (the word after its -c): past the options bash still reads
// there (-x, +e, -o pipefail), up to the first word that is none; a - or -- ends them.
function posixCommandTextIndex(words, index) {
  let cursor = index;
  while (cursor < words.length && /^[-+]/.test(words[cursor])) {
    const option = words[cursor];
    cursor++;
    if (option === '-' || option === '--') break;
    if (POSIX_SHELL_VALUE_OPTION.test(option)) cursor++;
  }
  return cursor;
}

// How a POSIX shell's arguments (after its name) give it a script: { commandFlag: a -c flag runs a text,
// readsStdin: -s reads standard input, operand: the index of the script file word, -1 for none }.
// bash -o pipefail x.sh: the value of -o, -O, --rcfile and --init-file is no script; a - or -- ends the options.
function posixShellScript(shell, args) {
  let readsStdin = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '-' || arg === '--') return { commandFlag: false, readsStdin, operand: index + 1 < args.length ? index + 1 : -1 };
    if (!/^[-+]/.test(arg)) return { commandFlag: false, readsStdin, operand: index };
    if (isNestedCommandFlag(shell, arg)) return { commandFlag: true, readsStdin, operand: -1 };
    if (GROUPED_STDIN_FLAG.test(arg)) readsStdin = true;
    if (POSIX_SHELL_VALUE_OPTION.test(arg)) index++;
  }
  return { commandFlag: false, readsStdin, operand: -1 };
}

// powershell -NoProfile git push: the index of the first bare word of powershell.exe's arguments, which 5.1 runs as
// its command text; -1 when a -Command, -EncodedCommand, -File or - (standard input) comes first, or none is bare.
function windowsPowershellCommandIndex(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = powershellSwitch(args[index]);
    if (!arg.startsWith('-')) return index;
    if (arg === '-' || powershellCommandFlag(arg) || psParameterPrefix(arg, WINDOWS_POWERSHELL_FILE_PARAM)) return -1;
    // -ExecutionPolicy:Bypass holds its value
    const takesValue = WINDOWS_POWERSHELL_VALUE_PARAMS.some(param => psParameterPrefix(arg, param));
    if (takesValue && !arg.includes(':')) index++;
  }
  return -1;
}

// A heredoc body or here-string is data, unless a shell reads it or (heredoc with unquoted delimiter) it contains
// command substitutions. Both exist only in POSIX shells, so their text is POSIX too.
function analyzeHeredocBodies(command, runsAsScript, context, depth) {
  command.heredocs.forEach(heredoc => {
    const substitutes = !heredoc.quoted && /\$\(|`/.test(heredoc.body);
    if (runsAsScript || substitutes) analyzeText(heredoc.body, context, depth + 1, 'posix');
  });
  if (runsAsScript) command.hereStrings.forEach(hereString => analyzeText(hereString, context, depth + 1, 'posix'));
}

// The value names the profile folder, or a variable already set to it ($TEMP, ${TEMP}, $env:TEMP). cmd's %TEMP% is
// not followed: cmd expands it when the whole line is read, before an earlier set on that line has run.
function namesProfileFolder(value, profileVariables) {
  if (PROFILE_FOLDER.test(value)) return true;
  const reference = /^\$\{?(?:env:)?([A-Za-z_]\w*)\}?$/i.exec(value);
  return Boolean(reference) && profileVariables.has(reference[1].toUpperCase());
}

// Records in `profileVariables` whether each NAME=value assignment sets TEMP or TMP to the profile folder.
// `known` is what references in the values see: the same set for TEMP=x TMP=$TEMP (bash assigns these one by one),
// a copy from before the statement for export, whose arguments are all expanded before it runs.
function recordAssignments(assignments, profileVariables, known = profileVariables) {
  for (const word of assignments) {
    const match = VARIABLE_ASSIGNMENT.exec(word);
    if (!match) continue;
    const name = match[1].toUpperCase();
    if (!PROFILE_VARIABLES.includes(name)) continue;
    if (namesProfileFolder(match[2], known)) profileVariables.add(name);
    else profileVariables.delete(name);
  }
}

// A statement that sets variables for the commands after it: TEMP=x alone, export/declare TEMP=x, cmd's set TEMP=x,
// PowerShell's $env:TEMP = x.
function recordStatementAssignments(command, context) {
  const words = command.words.map(token => token.value);
  if (words.length === 0) return;
  const powershellTarget = POWERSHELL_ENV_TARGET.exec(words[0]);
  if (context.dialect === 'powershell' && powershellTarget && words[1] === '=' && words.length >= 3) {
    // $env:TEMP = Join-Path $env:TEMP '<temp>\browser-profiles': the expression's text names the folder
    recordAssignments([`${powershellTarget[1]}=${words.slice(2).join(' ')}`], context.profileVariables);
    return;
  }
  const name = commandName(words[0]);
  if (words.every(word => VARIABLE_ASSIGNMENT.test(word))) {
    recordAssignments(words, context.profileVariables);
  } else if (EXPORT_COMMANDS.has(name) || (context.dialect === 'cmd' && name === 'set')) {
    recordAssignments(words.slice(1), context.profileVariables, new Set(context.profileVariables));
  } else if (name === 'unset' && context.dialect === 'posix') {
    words.slice(1).forEach(word => context.profileVariables.delete(word.toUpperCase()));
  }
}

// A browser test run needs TEMP and TMP set to the profile folder: by an earlier statement of the command line, or
// by NAME=value words before the command (TEMP=x TMP=y npx playwright test, env TEMP=x ..., heavy.mjs after them).
function checkBrowserProfile(prefixWords, context) {
  const profileVariables = new Set(context.profileVariables);
  recordAssignments(prefixWords, profileVariables);
  if (!PROFILE_VARIABLES.every(name => profileVariables.has(name))) {
    const assignment = context.dialect === 'powershell' ? "; first: $env:TEMP = '<temp>\\browser-profiles'; $env:TMP = $env:TEMP" : '';
    stop('browser run without the profile folder', `run with TEMP and TMP set to <temp>/browser-profiles${assignment}`);
  }
}

// The context the text a command runs sees: its NAME=value prefix words set for that text only.
function withPrefixAssignments(prefixWords, context) {
  if (prefixWords.length === 0) return context;
  const profileVariables = new Set(context.profileVariables);
  recordAssignments(prefixWords, profileVariables);
  return { ...context, profileVariables };
}

function isCmdNullDevice(target, dialect) {
  return dialect === 'cmd' && target.toLowerCase() === CMD_NULL_DEVICE;
}

// The pattern indexes of an rg or grep argument list: the first positional, or each -e/--regexp value (alone, glued,
// or ending a short-flag group: -ne x). With -f/--file (the patterns come from a file, which is checked as a path) or
// rg --files there is no pattern word.
function searchPatternIndexes(name, args) {
  const program = name === 'rg' ? 'rg' : 'grep';
  const letters = SEARCH_VALUE_LETTERS[program];
  const longValueFlags = program === 'rg' ? new Set([...RG_VALUE_FLAGS].filter(flag => flag.startsWith('--')))
    : GREP_LONG_VALUE_FLAGS;
  const patterns = new Set();
  const values = new Set();
  let explicitPattern = false;
  for (let index = 0; index < args.length && args[index] !== '--'; index++) {
    const arg = args[index];
    if (SEARCH_WITHOUT_PATTERN.has(arg)) {
      explicitPattern = true;
    } else if (arg.startsWith('--')) {
      const [flag, glued] = arg.split(/=(.*)/s);
      if (flag === '--regexp' || flag === '--file') explicitPattern = true;
      if (flag === '--regexp' && glued !== undefined) patterns.add(index);
      if (glued !== undefined || !longValueFlags.has(flag)) continue;
      values.add(index + 1);
      if (flag === '--regexp') patterns.add(index + 1);
      index++;
    } else if (arg.startsWith('-') && arg.length > 1) {
      const position = [...arg].findIndex((letter, at) => at > 0 && letters.includes(letter));
      if (position < 0) continue;
      const letter = arg[position];
      const glued = position < arg.length - 1;
      if (letter === 'e' || letter === 'f') explicitPattern = true;
      if (letter === 'e') patterns.add(glued ? index : index + 1);
      if (glued) continue;
      values.add(index + 1);
      index++;
    }
  }
  if (explicitPattern) return patterns;
  let afterSeparator = false;
  for (let index = 0; index < args.length; index++) {
    if (!afterSeparator && args[index] === '--') {
      afterSeparator = true;
    } else if ((afterSeparator || !args[index].startsWith('-')) && !values.has(index)) {
      patterns.add(index);
      break;
    }
  }
  return patterns;
}

// The script indexes of a sed argument list: each -e/--expression value, else the first positional (-f files are
// paths and checked).
function sedScriptIndexes(args) {
  const scripts = new Set();
  let explicitScript = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (/^-[a-z]*e$/i.test(arg) || arg === '--expression') {
      explicitScript = true;
      scripts.add(++index);
    } else if (/^(-e.|--expression=)/.test(arg)) {
      explicitScript = true;
      scripts.add(index);
    } else if (/^-[a-z]*f$/i.test(arg) || arg === '--file') {
      explicitScript = true;
      index++;
    } else if (arg.startsWith('--file=')) {
      explicitScript = true;
    }
  }
  if (explicitScript) return scripts;
  const first = args.findIndex(arg => !arg.startsWith('-'));
  if (first >= 0) scripts.add(first);
  return scripts;
}

// The argument indexes of the text Set-Content and Add-Content write (-Value, or their second positional) and Out-File
// writes (-InputObject): text, never a path.
function contentValueIndexes(name, args) {
  const valueParam = CONTENT_VALUE_PARAMS.get(name);
  const indexes = new Set();
  let positionalCount = 0;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('-') || arg.length === 1) {
      positionalCount++;
      if (positionalCount === 2 && valueParam === '-value') indexes.add(index);
      continue;
    }
    // -Value:text holds its value; -Va text has it in the next word (-v alone could be -Verbose)
    const glued = arg.includes(':');
    if (arg.length >= 3 && psParameterPrefix(arg, valueParam)) indexes.add(glued ? index : index + 1);
    if (!glued && !CONTENT_SWITCHES.some(switchName => psParameterPrefix(arg, switchName))) index++;
  }
  return indexes;
}

// True when the command is a lone string or here-string piped into Set-Content, Add-Content or Out-File, which write
// it as content ('text' | Set-Content x.md); Get-Content would take it as a path.
function feedsContentWriter(command, dialect) {
  if (dialect !== 'powershell' || command.words.length !== 1 || !command.words[0].quoted) return false;
  if (command.after !== '|' || !command.next) return false;
  const nextWords = command.next.words.map(token => token.value);
  return CONTENT_VALUE_PARAMS.has(commandName(nextWords[commandStart(nextWords, null, dialect)] || ''));
}

// The argument indexes a program reads as text, never as a path: everything echo and printf print (but an unquoted
// glob, which bash expands into the folder's names: echo ~/.x/*), a search pattern, a sed script, and the values of the
// TEXT_VALUE_FLAGS (git messages and searches, gh titles and bodies, ast-grep patterns).
function textOnlyIndexes(name, args, tokens, dialect) {
  if (SHELL_TEXT_PRODUCERS.has(name)) {
    const expands = index => dialect === 'posix' && !tokens[index].quoted && /[*?[]/.test(args[index]);
    return new Set([...args.keys()].filter(index => !expands(index)));
  }
  if (SEARCH_COMMANDS.has(name)) return searchPatternIndexes(name, args);
  if (name === 'sed') return sedScriptIndexes(args);
  if (CONTENT_VALUE_PARAMS.has(name)) return contentValueIndexes(name, args);
  const indexes = new Set();
  const flags = TEXT_VALUE_FLAGS.get(name);
  if (!flags) return indexes;
  args.forEach((arg, index) => {
    if (flags.separate.has(arg) || (flags.group && flags.group.test(arg))) indexes.add(index + 1);
    else if (flags.glued.test(arg)) indexes.add(index);
  });
  return indexes;
}

// The word indexes the analyzer reads again as a script of their own (bash -c '<text>', eval, Invoke-Expression,
// heavy.mjs -- '<text>'): their commands are checked there, word by word, so their text is not checked here as one
// word (a pattern inside bash -c 'rg -n "~/.x" src' stays a pattern).
function nestedScriptIndexes(words, start, wrapped, dialect) {
  const indexes = new Set();
  const name = start < words.length ? commandName(words[start]) : null;
  if (name === 'eval' || INVOKE_EXPRESSION_COMMANDS.has(name)) {
    for (let index = start + 1; index < words.length; index++) indexes.add(index);
  }
  if (wrapped.text !== null && words[start] === wrapped.text) indexes.add(start);
  const nested = name ? nestedShellCommand(words, dialect) : null;
  if (nested && !nested.encoded) {
    for (let index = nested.commandIndex; index < words.length; index++) indexes.add(index);
  }
  return indexes;
}

// The folders a command's relative words are resolved against: the working directories the command line may be in,
// plus a -C <dir> of git, tar and make.
function commandDirectories(name, args, context) {
  const directories = [...context.pathDirectories];
  if (!DIRECTORY_FLAG_COMMANDS.has(name)) return directories;
  args.forEach((arg, index) => {
    const value = arg === '-C' ? args[index + 1] : (/^--directory=(.+)$/.exec(arg) || [])[1];
    const directory = value === undefined ? null : foreign.directoryOf(value, context.pathDirectories);
    if (directory) directories.push(directory);
  });
  return directories;
}

// Join-Path's folder and child names as one path (Join-Path $HOME .x/y -> $HOME/.x/y); null for any other command.
function joinPathText(name, args) {
  if (name !== 'join-path') return null;
  // positional names and the values of -Path, -ChildPath and -AdditionalChildPath, in order
  const parts = args.filter(arg => !arg.startsWith('-'));
  return parts.length > 1 ? parts.join('/') : null;
}

// A path PowerShell builds with + reaches the checks split at its ( and ): ([IO.Path]::GetTempPath() + 'x\y') is three
// commands. The checked words of commands linked by ( or ) are put back together, once with the quotes of quoted
// words restored (GetTempPath() + 'x') and once without them (GetFolderPath('UserProfile') loses its inner quotes);
// both texts are returned once a lone + is among them, or a word ending in a comma after an opening ( (the arguments
// of [IO.Path]::Combine; a plain list such as Get-ChildItem $HOME, .x stays separate words), none before.
function concatenatedTexts(command, isChecked, context) {
  // ($h + '/.x') with $h = $HOME: a variable that starts a ( ) stays as written, so its known value is put in here
  const homeVariable = token => {
    const variable = !token.quoted && /^\$([A-Za-z_]\w*)$/.exec(token.value);
    return Boolean(variable) && variableValue(variable[1], context, 'powershell').value === '~';
  };
  const tokens = command.words.filter((token, index) => isChecked(index))
    .map(token => (context.dialect === 'powershell' && homeVariable(token) ? { ...token, value: '~' } : token));
  const previous = GROUP_LINKS.has(command.before) ? context.concatenation : null;
  const link = previous ? command.before : '';
  const current = {
    quoted: (previous ? previous.quoted : '') + link
      // (Resolve-Path ~).Path + '\.x' joins the home folder (the lexer's unquoted ~) to the quoted text
      + tokens.map(token => (token.value === '~' && !token.quoted ? '$HOME' : token.quoted ? `'${token.value}'` : token.value))
        .join(' '),
    plain: (previous ? previous.plain : '') + link + tokens.map(token => token.value).join(' '),
    plus: Boolean(previous && previous.plus) || tokens.some(token => token.value === '+' || (previous && token.value.endsWith(','))),
  };
  const continues = GROUP_LINKS.has(command.after) && current.quoted.length <= MAX_CONCATENATION;
  context.concatenation = continues ? current : null;
  // chain: the words of the expression so far, its outer command first (checkInstalledGuards)
  return { texts: current.plus ? [current.quoted, current.plain] : [], chain: current.plain, chained: Boolean(previous) };
}

function foreignRootOfCandidate(candidate, directories, options) {
  return foreign.foreignRootIn(candidate) || foreign.foreignRootOfWord(candidate, directories, options);
}

function refuseForeign(text) {
  const shown = text.length > FOREIGN_WORD_SHOWN ? `${text.slice(0, FOREIGN_WORD_SHOWN)}...` : text;
  stop(`${shown} belongs to another agent client`, foreign.ownCopyHint());
}

// Another client's folders (client.json foreignRoots) are neither read nor written: every redirect, input and word of
// the command is checked as text (code strings included) and as a path resolved against the working directories,
// except the text-only arguments and the words read again as a script; so is the code a heredoc or here-string feeds
// to an interpreter.
function checkForeignRoots(command, words, start, wrapped, context) {
  const name = start < words.length ? commandName(words[start]) : null;
  const args = words.slice(start + 1);
  // what echo prints into a $( ) or <( ) becomes a word of the outer command (cat $(echo ~/.x)/y), and what it prints
  // into a pipe the next command may read as paths (echo ~/.x | xargs cat): a path again
  const feedsWord = SUBSTITUTION_OPENERS.has(command.before) || command.after === '|' || command.after === '|&';
  const textOnly = name && !(feedsWord && SHELL_TEXT_PRODUCERS.has(name))
    ? textOnlyIndexes(name, args, command.words.slice(start + 1), context.dialect) : new Set();
  // 'text' | Set-Content x.md: the lone string (at index -1, the command word) is content
  if (start === 0 && feedsContentWriter(command, context.dialect)) textOnly.add(-1);
  const nested = nestedScriptIndexes(words, start, wrapped, context.dialect);
  const isChecked = index => !textOnly.has(index - start - 1) && !nested.has(index);
  const checkedWords = words.filter((word, index) => isChecked(index));
  const directories = commandDirectories(name, args, context);
  const joinedPath = joinPathText(name, args);
  // a PowerShell list word (a.txt,~/.x/y) names each of its items
  const listedItems = context.dialect === 'powershell'
    ? command.words.filter((token, index) => isChecked(index)).flatMap(token => listItemsOf(token) || []).filter(Boolean) : [];
  const candidates = [...command.redirectTargets, ...command.inputs, ...checkedWords, ...listedItems, ...(joinedPath ? [joinedPath] : [])];
  const options = { dotNamesHidden: context.dialect === 'posix' };
  for (const candidate of candidates) {
    stopWhenOutOfTime();
    const found = foreignRootOfCandidate(candidate, directories, options);
    if (found === foreign.TOO_MANY_ALTERNATIVES) {
      const sample = foreign.numberRangeSample(candidate);
      const sampleFound = sample === candidate ? found : foreignRootOfCandidate(sample, directories, options);
      if (sampleFound === foreign.TOO_MANY_ALTERNATIVES) stopTooManyAlternatives();
      if (sampleFound) refuseForeign(candidate);
      continue;
    }
    if (found) refuseForeign(candidate);
  }
  const concatenation = concatenatedTexts(command, isChecked, context);
  for (const concatenated of concatenation.texts) {
    if (foreign.foreignRootIn(concatenated)) refuseForeign(concatenated);
  }
  const codes = CODE_INTERPRETERS.has(name) ? [...command.heredocs.map(heredoc => heredoc.body), ...command.hereStrings] : [];
  for (const code of codes) {
    if (foreign.foreignRootIn(code)) refuseForeign(code);
  }
  // the same candidates for checkInstalledGuards
  return { name, args, words, start, isChecked, directories, options, joinedPath, concatenation, codes };
}

// --- The installed guards (<config dir>/hooks/, client.json guardFiles, the config dir itself) ---
// install.ps1 builds them from the set-up repo; a command that writes, moves, deletes or links one would turn a guard
// off (a deleted hook script is a non-blocking error to the client, so every later command runs unchecked). Reading
// them stays allowed.
const GUARD_HINT = 'ask me (install.ps1 rebuilds it from the set-up repo)';
const PIPE_LINKS = new Set(['|', '|&']);
// Commands that only read what they name and print text, not names (a guard may be their argument, their output may
// go down a pipe), and cd, which only enters a folder.
const GUARD_CONTENT_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'type', 'get-content', 'gc', 'rg', 'grep',
  'egrep', 'fgrep', 'diff', 'cmp', 'wc', 'sha256sum', 'sha1sum', 'md5sum', 'cksum', 'od', 'xxd', 'hexdump', 'strings',
  'jq', 'yq', 'sed', 'sort', 'uniq', 'cut', 'tr', 'nl', 'tac', 'select-string', 'sls', 'get-filehash', 'test-path', 'compare-object', 'tokei', 'test', '[',
  'cd', 'chdir', 'set-location', 'sl', 'pushd', 'push-location', 'measure-object', 'select-object', 'where-object',
  'sort-object', 'format-list', 'format-table', 'convertfrom-json', 'out-string']);
// Commands that print the names (or paths) of what they name: harmless alone, but a pipe, a $( ) or a variable may
// hand those names to a command that deletes them.
const GUARD_NAME_PRINTERS = new Set([...NAME_PRINTERS, ...SHELL_TEXT_PRODUCERS]);
// The flags with which a reader or name printer writes after all: sed -i, yq -i, sort -o, find -delete/-exec, fd -x,
// rg --pre (runs a program on each file), git diff/log/show --output, less -o/-O and --log-file.
const GUARD_WRITE_FLAGS = new Map([
  ['sed', /^(?:-[a-zA-Z]*i|--in-place)/],
  ['yq', /^(?:-[a-zA-Z]*i|--inplace)/],
  ['sort', /^(?:-[a-zA-Z]*o|--output)/],
  ['perl', /^-[a-zA-Z]*i/],
  ['find', /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/],
  ['fd', /^(?:-[a-zA-Z]*[xX]|--exec|--exec-batch)/],
  ['rg', /^--pre(?:=|$)/],
  ['git', /^--output(?:=|$)/],
  ['less', /^(?:-[a-zA-Z]*[oO]|--log-file|--LOG-FILE)/],
]);
// xxd options that take the next word as their value: the second word left is the file xxd writes.
const XXD_VALUE_FLAGS = new Set(['-c', '-cols', '-g', '-groupsize', '-l', '-len', '-n', '-name', '-o', '-offset', '-s', '-seek']);
// A call on a PowerShell item that deletes, moves or writes it: $_.Delete(), $_.MoveTo('x'), $_.OpenWrite().
const ITEM_WRITE_METHOD = /\.(?:delete|moveto|copyto|replace|encrypt|decrypt|create\w*|open\w*|appendtext|setaccesscontrol)\s*\(/i;
// $_ and $PSItem: the pipeline item a script block gets
const PIPELINE_ITEM = /\$(?:_|psitem)(?![\w])/i;
// The first word of a PowerShell expression rather than a command: a variable, a group, a cast, an operator, a string
// or a number ($_.Length -gt 10, -not $_.PSIsContainer, [IO.File]::Exists($_)).
const EXPRESSION_START = /^[-$([!'"\d@]/;
const GIT_READ_SUBCOMMANDS = new Set(['diff', 'show', 'log', 'status', 'blame', 'ls-files', 'ls-tree', 'cat-file', 'grep',
  'rev-parse', 'shortlog', 'describe']);
const POWERSHELL_COPY_COMMANDS = new Set(['copy-item', 'copy', 'cpi']);
// The interpreter flags whose value is code (node -e, python -c, ruby -e, php -r, ...).
const INTERPRETER_CODE_FLAGS = new Set([...NODE_CODE_FLAGS, '-c', '-E', '-r']);
// The PowerShell parameters whose value is the script file, and those that take another value.
const POWERSHELL_FILE_FLAG = /^-f(?:ile)?$/i;
const POWERSHELL_VALUE_FLAGS = /^-(?:executionpolicy|ep|ex|workingdirectory|wd|outputformat|of|inputformat|if|windowstyle|w|configurationname|settingsfile)$/i;
// Code that writes, moves, deletes or links a file, or runs another program: code naming a guard and holding one of
// these is refused (node -e "fs.writeFileSync(...)", python -c "open(..., 'w')", [IO.File]::WriteAllText(...)).
const WRITE_CODE = new RegExp([
  String.raw`\b(?:write|append)File(?:Sync)?\b`, String.raw`\bcreateWriteStream\b`, String.raw`\bfile_put_contents\b`,
  String.raw`\b(?:rm|rmdir|unlink|rename|copyFile|cp|symlink|link|truncate|ftruncate|open|write|writev|chmod)Sync\b`,
  String.raw`\bfs(?:\.promises)?\.(?:rm|rmdir|unlink|rename|copyFile|cp|symlink|link|truncate|open|write|writev)\b`,
  String.raw`\b(?:f?open)\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+>]`, String.raw`\bopen\s*\([^)]*['"]\+?[>|]`,
  String.raw`\.(?:write_text|write_bytes|unlink|rename|replace|rmdir|touch|symlink_to|hardlink_to)\s*\(`,
  String.raw`\bos\.(?:remove|unlink|rename|replace|rmdir|removedirs|symlink|link|truncate)\b`, String.raw`\bshutil\.`,
  String.raw`\bFile(?:Utils)?\.(?:write|delete|unlink|rename|symlink|link|truncate|open|rm|mv|cp)\w*`,
  String.raw`\b(?:WriteAll|AppendAll)\w*`, String.raw`\]::(?:Delete|Move|Copy|Replace|Create\w*|AppendText|Open\w*|Write\w*)\b`,
  String.raw`\b(?:Set|Add|Clear)-Content\b`, String.raw`\bOut-File\b`, String.raw`\b(?:Remove|Move|Copy|Rename|New)-Item\b`,
  String.raw`\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|system|popen|Popen|run|call|check_call|check_output)\s*\(`,
  String.raw`\bchild_process\b`, String.raw`\bsubprocess\b`, String.raw`\bunlink\b`,
].join('|'), 'i');
// The .NET calls that only read a file or test for it: [IO.File]::ReadAllText($HOME + '\x') reads.
const DOTNET_READ_CALL = /^\[(?:system\.)?io\.(?:file|directory)\]::(?:read\w*|exists|get\w*)$/i;
const DOTNET_READ_WORD = /^\[(?:system\.)?io\.(?:file|directory)\]::(?:read\w*|exists|get\w*)\(/i;

// The index of the word an interpreter runs as its script (node x.js, pwsh -File x.ps1, python x.py); -1 for code
// given as text (-e, -c) or none.
function interpreterScriptIndex(name, args) {
  if (name === 'node') {
    const script = nodeScriptWord(args);
    return script === null ? -1 : args.indexOf(script);
  }
  const powershell = name === 'pwsh' || name === 'powershell';
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (powershell && POWERSHELL_FILE_FLAG.test(arg)) return index + 1;
    if (INTERPRETER_CODE_FLAGS.has(arg) || arg === '-m') return -1;
    if (!arg.startsWith('-')) return index;
    if (powershell && POWERSHELL_VALUE_FLAGS.test(arg)) index++;
  }
  return -1;
}

// The index of the code text an interpreter runs (node -e <code>, --eval=<code>, python -c <code>); -1 when none.
function interpreterCodeIndex(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (INTERPRETER_CODE_FLAGS.has(arg)) return index + 1;
    if (/^--(?:eval|print)=/.test(arg)) return index;
    if (!arg.startsWith('-')) return -1;
  }
  return -1;
}

// The argument indexes a copy writes: cp's last positional or its -t value, Copy-Item's -Destination or second
// positional; every index when cp makes links (-l, -s), which write through to the guard later.
function copyDestinationIndexes(name, args, dialect) {
  const powershell = POWERSHELL_COPY_COMMANDS.has(name) || (dialect === 'powershell' && name === 'cp');
  const positionals = [];
  const destinations = new Set();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (powershell && psParameterPrefix(arg, '-destination')) {
      if (arg.includes(':')) destinations.add(index);
      else destinations.add(++index);
    } else if (!powershell && (arg === '-t' || arg === '--target-directory')) {
      destinations.add(++index);
    } else if (!powershell && /^(?:--target-directory=|-[a-zA-Z]*t.)/.test(arg)) {
      destinations.add(index);
    } else if (!powershell && /^(?:-[a-zA-Z]*[ls]|--link|--symbolic-link)/.test(arg)) {
      return new Set(args.keys());
    } else if (!arg.startsWith('-')) {
      positionals.push(index);
    }
  }
  if (destinations.size > 0) return destinations;
  const destination = powershell ? positionals[1] : positionals[positionals.length - 1];
  return new Set(destination === undefined || positionals.length < 2 ? [] : [destination]);
}

// The client's own scripts/workflow.mjs (the workflow skill) writes only workflow.json in the folder its --config-dir
// names, and the skill passes the config dir itself: that value is read, not a guard the script changes.
const OWN_WORKFLOW_SCRIPT = 'scripts/workflow.mjs';

// A path spelled with ~, $HOME, an MSYS drive or backslashes as one comparable text (lower case, no trailing slash);
// null when a variable in it is unknown.
function comparablePath(word) {
  const expanded = foreign.expandWord(word);
  return expanded === null ? null : expanded.replace(/\/+$/, '').toLowerCase();
}

// The indexes of the --config-dir values when node runs this client's own scripts/workflow.mjs and every such value
// is the config dir itself; else none. A word whose expansion the hook cannot read (HOME="$(cat f)" earlier in the
// line) is never trusted: the hook's environment would spell it differently from the shell's.
function ownWorkflowConfigDirIndexes(args, scriptIndex, tokens) {
  const none = new Set();
  const configDir = lib.configDir();
  const ownDir = configDir ? comparablePath(configDir) : null;
  if (scriptIndex < 0 || !ownDir) return none;
  const unresolved = index => Boolean(tokens && tokens[index] && tokens[index].unresolved);
  if (unresolved(scriptIndex) || comparablePath(args[scriptIndex]) !== `${ownDir}/${OWN_WORKFLOW_SCRIPT}`) return none;
  const values = new Set();
  for (let index = scriptIndex + 1; index < args.length; index++) {
    if (args[index] !== '--config-dir') continue;
    if (unresolved(index + 1) || comparablePath(args[index + 1] ?? '') !== ownDir) return none;
    values.add(++index);
  }
  return values;
}

// The index of the file xxd writes: its second word that is no option or option value (- for the input counts); -1
// when it has none.
function xxdOutputIndex(args) {
  const files = [];
  for (let index = 0; index < args.length; index++) {
    if (XXD_VALUE_FLAGS.has(args[index])) index++;
    else if (!args[index].startsWith('-') || args[index] === '-') files.push(index);
  }
  return files.length > 1 ? files[1] : -1;
}

// How a command uses the guards it names at these argument indexes (-1: a word before the command, such as an
// assignment it runs with): 'read', 'names' (prints their names) or 'write'. `tokens`: the resolved words of args, when
// the caller has them.
function guardUse(name, args, namedIndexes, dialect, tokens) {
  const writeFlag = GUARD_WRITE_FLAGS.get(name);
  if (writeFlag && args.some(arg => writeFlag.test(arg))) return 'write';
  // uniq <input> <output> writes its second file, and so does xxd (xxd -r -p hex.txt <file>)
  if (name === 'uniq' && args.filter(arg => !arg.startsWith('-')).length > 1) return 'write';
  if (name === 'xxd' && xxdOutputIndex(args) >= 0 && namedIndexes.includes(xxdOutputIndex(args))) return 'write';
  if (GUARD_CONTENT_READERS.has(name)) return 'read';
  if (GUARD_NAME_PRINTERS.has(name)) return 'names';
  if (name === 'git') return GIT_READ_SUBCOMMANDS.has(args[gitSubcommandIndex(args)]) ? 'read' : 'write';
  if (name === 'cp' || POWERSHELL_COPY_COMMANDS.has(name)) {
    const destinations = copyDestinationIndexes(name, args, dialect);
    return namedIndexes.some(index => index < 0 || destinations.has(index)) ? 'write' : 'read';
  }
  if (CODE_INTERPRETERS.has(name)) {
    const script = interpreterScriptIndex(name, args);
    const code = interpreterCodeIndex(args);
    const configDirValues = name === 'node' ? ownWorkflowConfigDirIndexes(args, script, tokens) : new Set();
    const harmless = index => index === script || configDirValues.has(index)
      || (index === code && !WRITE_CODE.test(args[index]));
    return namedIndexes.every(harmless) ? 'read' : 'write';
  }
  if (name === 'tar' || name === 'bsdtar') return tarUse(args, namedIndexes);
  if (name === 'rsync') return rsyncUse(args, namedIndexes);
  return 'write';
}

// tar and rsync read what they copy: only their archive or destination is written (tar -c/-r/-u -f, rsync's last
// path), and tar -x writes wherever it extracts (its -C folder or the working folder). tar's short flags that take a
// value (the rest of the cluster or the next word), and its long ones written with a separate value.
const TAR_VALUE_LETTERS = new Set(['f', 'C', 'T', 'X', 'b', 'H', 'K', 'N', 'g', 'L', 'V', 'F', 'I']);
const TAR_LONG_VALUE_FLAGS = new Set(['--file', '--directory', '--files-from', '--exclude-from', '--exclude',
  '--listed-incremental', '--transform', '--use-compress-program']);
const TAR_MODES = { c: 'create', r: 'create', u: 'create', A: 'create', x: 'extract', t: 'list', d: 'list' };
const TAR_LONG_MODES = { '--create': 'create', '--append': 'create', '--update': 'create', '--concatenate': 'create',
  '--catenate': 'create', '--extract': 'extract', '--get': 'extract', '--list': 'list', '--diff': 'list',
  '--compare': 'list' };
// the tar flags whose value is only read: the lists of files to archive or leave out
const TAR_READ_VALUE_FLAGS = new Set(['T', 'X', '--files-from', '--exclude-from', '--exclude']);

function tarValueRole(flag) {
  if (flag === 'f' || flag === '--file') return 'archive';
  if (flag === 'C' || flag === '--directory') return 'directory';
  return TAR_READ_VALUE_FLAGS.has(flag) ? 'read' : 'value';
}

// tar's mode (create, extract, list; null when none is given), whether it deletes what it archived, and each argument
// index's role: 'archive' (-f), 'directory' (-C), 'read' (a file list), 'value' (another flag's value), 'flag' or
// 'member' (a file to archive or extract).
function tarRoles(args) {
  const roles = new Map();
  const pending = [];
  let mode = null;
  let removesFiles = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (pending.length > 0) {
      roles.set(index, pending.shift());
      continue;
    }
    // old style: tar czf a.tgz x takes every value from the next words
    const oldStyle = index === 0 && /^[A-Za-z]+$/.test(arg);
    if (arg.startsWith('--')) {
      const [flag, value] = arg.split(/=(.*)/s);
      mode = TAR_LONG_MODES[flag] || mode;
      if (flag === '--remove-files') removesFiles = true;
      roles.set(index, value === undefined ? 'flag' : tarValueRole(flag));
      if (value === undefined && TAR_LONG_VALUE_FLAGS.has(flag)) pending.push(tarValueRole(flag));
    } else if (oldStyle || (arg.startsWith('-') && arg.length > 1)) {
      roles.set(index, 'flag');
      const letters = oldStyle ? arg : arg.slice(1);
      for (let position = 0; position < letters.length; position++) {
        const letter = letters[position];
        mode = TAR_MODES[letter] || mode;
        if (!TAR_VALUE_LETTERS.has(letter)) continue;
        // -fa.tgz and -Cdir take the rest of the cluster
        if (!oldStyle && position + 1 < letters.length) {
          roles.set(index, tarValueRole(letter));
          break;
        }
        pending.push(tarValueRole(letter));
      }
    } else {
      roles.set(index, 'member');
    }
  }
  return { mode, roles, removesFiles };
}

// What tar does with the guards at these argument indexes: a create writes only its archive, an extract writes.
function tarUse(args, namedIndexes) {
  const { mode, roles, removesFiles } = tarRoles(args);
  if (mode === null || mode === 'extract' || removesFiles) return 'write';
  const reads = index => {
    const role = roles.get(index);
    if (role === 'archive') return mode === 'list';
    return role === 'member' || role === 'read' || role === 'directory';
  };
  return namedIndexes.every(reads) ? 'read' : 'write';
}

// rsync's flags that take the next word as their value, and those whose value it only reads.
const RSYNC_VALUE_FLAGS = new Set(['-e', '-f', '-T', '-B', '-M', '--rsh', '--filter', '--exclude', '--include',
  '--exclude-from', '--include-from', '--files-from', '--log-file', '--backup-dir', '--temp-dir', '--partial-dir',
  '--compare-dest', '--copy-dest', '--link-dest', '--password-file', '--out-format', '--chmod', '--rsync-path',
  '--suffix', '--write-batch', '--only-write-batch', '--read-batch', '--remote-option']);
const RSYNC_READ_VALUE_FLAGS = new Set(['-f', '--filter', '--exclude', '--include', '--exclude-from', '--include-from',
  '--files-from', '--compare-dest', '--copy-dest', '--link-dest', '--password-file', '--read-batch', '--out-format',
  '--chmod']);
const RSYNC_SOURCE_REMOVERS = new Set(['--remove-source-files', '--remove-sent-files']);

// What rsync does with the guards at these argument indexes: its sources are read, its destination (the last path)
// and the files other flags name are written; --remove-source-files deletes the sources too.
function rsyncUse(args, namedIndexes) {
  const positionals = [];
  const readIndexes = new Set();
  let removesSources = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const flag = arg.split('=')[0];
    if (RSYNC_SOURCE_REMOVERS.has(flag)) removesSources = true;
    if (RSYNC_VALUE_FLAGS.has(arg)) {
      if (RSYNC_READ_VALUE_FLAGS.has(arg)) readIndexes.add(index + 1);
      index++;
    } else if (arg.startsWith('-')) {
      if (arg.includes('=') && RSYNC_READ_VALUE_FLAGS.has(flag)) readIndexes.add(index);
    } else {
      positionals.push(index);
    }
  }
  const destination = positionals.length >= 2 ? positionals[positionals.length - 1] : null;
  const reads = index => readIndexes.has(index)
    || (!removesSources && positionals.includes(index) && index !== destination);
  return namedIndexes.every(reads) ? 'read' : 'write';
}

// sed's w and W commands and the s command's w flag write the file named after them (sed -n 'w x', s/a/b/w x).
const SED_WRITE_COMMAND = /(?:^|[\s;{}!/\d$=])[wW]\s*[^\s;}/]/;

// sed commands whose argument is the rest of the line: r/R read a file, w/W write one, e runs a command, a/i/c add
// text; those that take a label or a number up to the next ; and those that take none.
const SED_LINE_ARGUMENT_COMMANDS = 'rRwWeaic';
const SED_SHORT_ARGUMENT_COMMANDS = ':btTvlqQL';
// GNU sed's own names for its output streams (w /dev/stdout), no files
const SED_SPECIAL_FILES = new Set(['/dev/stdout', '/dev/stderr']);

// The end of a sed s or y part that starts at `start` and ends at the unescaped `delimiter`.
function sedPartEnd(script, start, delimiter) {
  let cursor = start;
  while (cursor < script.length && script[cursor] !== delimiter && script[cursor] !== '\n') {
    cursor += script[cursor] === '\\' ? 2 : 1;
  }
  return cursor;
}

// The end of a sed address at `start`: line numbers, $, /regex/ and \cregexc with their I and M flags, first~step,
// and a second address after a comma.
function sedAddressEnd(script, start) {
  let cursor = start;
  for (;;) {
    if (script[cursor] === '/' || (script[cursor] === '\\' && cursor + 1 < script.length)) {
      const delimiter = script[cursor] === '/' ? '/' : script[cursor + 1];
      cursor = sedPartEnd(script, cursor + (delimiter === '/' ? 1 : 2), delimiter) + 1;
      while (/[IM]/.test(script[cursor] || '')) cursor++;
    } else {
      while (/[\d$~+]/.test(script[cursor] || '')) cursor++;
    }
    if (script[cursor] !== ',') return cursor;
    cursor++;
  }
}

// The text of a sed command's argument: from `start` past leading blanks to the end of the line.
function sedLineArgument(script, start) {
  const lineEnd = script.indexOf('\n', start);
  const end = lineEnd < 0 ? script.length : lineEnd;
  return { text: script.slice(start, end).replace(/^[ \t]+/, ''), end };
}

// What a sed script does beyond editing text: { reads, writes, runs, runsInput } — the files its r/R commands read,
// the files its w/W commands and s///w flags write, the command texts of its e commands, and whether it runs text it
// reads from its input (e alone, the s///e flag).
function sedScriptActions(script) {
  const actions = { reads: [], writes: [], runs: [], runsInput: false };
  let cursor = 0;
  while (cursor < script.length) {
    if (/[\s;{}!]/.test(script[cursor])) {
      cursor++;
      continue;
    }
    cursor = sedAddressEnd(script, cursor);
    while (/[\s!]/.test(script[cursor] || '')) cursor++;
    const command = script[cursor];
    if (command === undefined) break;
    cursor++;
    if (command === '#') {
      cursor = sedLineArgument(script, cursor).end;
    } else if (SED_LINE_ARGUMENT_COMMANDS.includes(command)) {
      const argument = sedLineArgument(script, cursor);
      if ('rR'.includes(command)) actions.reads.push(argument.text);
      if ('wW'.includes(command)) actions.writes.push(argument.text);
      if (command === 'e' && argument.text === '') actions.runsInput = true;
      if (command === 'e' && argument.text !== '') actions.runs.push(argument.text);
      // a\ and a line ending in \ go on with the next line of text (a\<newline>write this is text, no w command)
      let line = argument;
      while ('aic'.includes(command) && line.text.endsWith('\\') && line.end < script.length) {
        line = sedLineArgument(script, line.end + 1);
      }
      cursor = line.end;
    } else if (SED_SHORT_ARGUMENT_COMMANDS.includes(command)) {
      while (cursor < script.length && !/[;\n}]/.test(script[cursor])) cursor++;
    } else if (command === 's' || command === 'y') {
      const delimiter = script[cursor];
      const patternEnd = sedPartEnd(script, cursor + 1, delimiter);
      cursor = sedPartEnd(script, patternEnd + 1, delimiter) + 1;
      // the s flags: g, p, a number, i/I, m/M, e (run the result), w <file> (the rest of the line)
      while (command === 's' && /[^\s;}]/.test(script[cursor] || '')) {
        const flag = script[cursor];
        cursor++;
        if (flag === 'e') actions.runsInput = true;
        if (flag === 'w') {
          const argument = sedLineArgument(script, cursor);
          actions.writes.push(argument.text);
          cursor = argument.end;
        }
      }
    }
  }
  return actions;
}

// sed runs the command of its e command, and with e alone or the s///e flag a command it reads from its input; its r
// and R commands read a file, its w and W commands and the s///w flag write one: each file is checked like a file a
// command reads or a redirect writes, and each command text like the commands of a nested shell.
function checkSedScripts(args, context, depth) {
  const options = { dotNamesHidden: context.dialect === 'posix' };
  const isForeign = file => foreignRootOfCandidate(file, context.pathDirectories, options);
  for (const index of sedScriptIndexes(args)) {
    if (args[index] === undefined) continue;
    const actions = sedScriptActions(args[index]);
    if (actions.runsInput) stopComputedText('sed e (or the s///e flag)');
    for (const file of [...actions.reads, ...actions.writes]) if (isForeign(file)) refuseForeign(file);
    actions.reads.forEach(file => refuseSecretWord(file, context));
    actions.writes.filter(file => !SED_SPECIAL_FILES.has(file)).forEach(file => checkWriteTarget(file, context.cwd, context.dialect));
    actions.runs.forEach(text => analyzeText(text, context, depth + 1, 'posix'));
  }
}

// awk and its variants run commands (system("cmd"), print | "cmd", "cmd" | getline) and write files (print > "f",
// printf >> "f"); their own names for the output streams are no files.
const AWK_COMMANDS = new Set(['awk', 'gawk', 'mawk', 'nawk']);
const AWK_SPECIAL_FILES = new Set(['/dev/stdout', '/dev/stderr', '-']);
// After these code characters a / starts a regular expression, not a division.
const AWK_REGEX_FOLLOWS = /[(,{};!~&|=?:\n]/;

// The indexes of the program texts awk runs: each -e/--source value (gawk), else its first word that is no option or
// option value; none when -f names a program file.
function awkProgramIndexes(args) {
  const indexes = [];
  let programGiven = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '-e' || arg === '--source') {
      indexes.push(++index);
      programGiven = true;
    } else if (AWK_SYNTAX.fileFlags.has(arg) || arg.startsWith('--file=')) {
      programGiven = true;
      if (AWK_SYNTAX.fileFlags.has(arg)) index++;
    } else if (arg === '--' || !arg.startsWith('-') || arg === '-') {
      const program = arg === '--' ? index + 1 : index;
      if (!programGiven) indexes.push(program);
      break;
    } else if (AWK_SYNTAX.valueFlags.has(arg)) {
      index++;
    }
  }
  return indexes.filter(index => index < args.length);
}

// The end of the awk string or regular expression literal that opens at `start` (the index of its closing character,
// or the text's length when it is not closed).
function awkLiteralEnd(program, start, closer) {
  let cursor = start + 1;
  while (cursor < program.length && program[cursor] !== closer && !(closer === '/' && program[cursor] === '\n')) {
    cursor += program[cursor] === '\\' ? 2 : 1;
  }
  return Math.min(cursor, program.length);
}

// The program with the inside of every string, regular expression and comment blanked out (same length), and each
// string's value by the index of its opening quote: the scan then finds print, system and | only in code.
function awkMaskedProgram(program) {
  let masked = '';
  const strings = new Map();
  let previousCode = '';
  let index = 0;
  while (index < program.length) {
    const char = program[index];
    const opensRegex = char === '/' && (previousCode === '' || AWK_REGEX_FOLLOWS.test(previousCode));
    if (char === '"' || opensRegex) {
      const end = awkLiteralEnd(program, index, char);
      if (char === '"') strings.set(index, program.slice(index + 1, end).replace(/\\(.)/g, '$1'));
      // an unclosed regular expression ends at the newline, which stays
      masked += char + ' '.repeat(Math.max(0, end - index - 1)) + (end < program.length ? program[end] : '');
      previousCode = char;
      index = end + 1;
    } else if (char === '#') {
      const lineEnd = program.indexOf('\n', index);
      const end = lineEnd < 0 ? program.length : lineEnd;
      masked += ' '.repeat(end - index);
      index = end;
    } else {
      masked += char;
      if (!/\s/.test(char)) previousCode = char;
      index++;
    }
  }
  return { masked, strings };
}

// The end of the awk expression that starts at `start`: the first ; } newline or unmatched ) outside brackets, or one of
// the `stops` characters there.
function awkExpressionEnd(masked, start, stops = '') {
  let depth = 0;
  for (let cursor = start; cursor < masked.length; cursor++) {
    const char = masked[cursor];
    if (char === '(' || char === '[') depth++;
    if ((char === ')' || char === ']') && --depth < 0) return cursor;
    if (depth === 0 && (';}\n'.includes(char) || stops.includes(char))) return cursor;
  }
  return masked.length;
}

// The value of an expression that is one string literal ("rm x"), else null (a variable, a concatenation, a call).
function awkLiteral(masked, strings, start, end) {
  const text = masked.slice(start, end);
  const offset = text.length - text.trimStart().length;
  return /^" *"$/.test(text.trim()) ? strings.get(start + offset) : null;
}

// What an awk program does beyond printing: { runs, piped, writes, computed } — the command texts it runs
// (system("...") and "..." | getline; piped: print | "...", which gets awk's output as its input), the files print and
// printf write (> and >>), and the form whose command or file is computed (system(cmd), print > $1 ".txt"), which the
// hook cannot read.
function awkProgramActions(program) {
  const { masked, strings } = awkMaskedProgram(program);
  const actions = { runs: [], piped: [], writes: [], computed: null };
  const take = (start, end, form, list) => {
    const value = awkLiteral(masked, strings, start, end);
    if (value === null || value === undefined) actions.computed = actions.computed || form;
    else list.push(value);
  };
  for (const match of masked.matchAll(/\bsystem\s*\(/g)) {
    const start = match.index + match[0].length;
    take(start, awkExpressionEnd(masked, start), 'awk system()', actions.runs);
  }
  for (const match of masked.matchAll(/\bprintf?\b/g)) {
    const statementEnd = awkExpressionEnd(masked, match.index + match[0].length);
    const output = /(>>?|(?<!\|)\|&?)(?!\|)/.exec(awkOutsideBrackets(masked, match.index + match[0].length, statementEnd));
    if (!output) continue;
    const targetStart = match.index + match[0].length + output.index + output[0].length;
    const pipes = output[1].startsWith('|');
    take(targetStart, statementEnd, pipes ? 'awk print |' : 'awk print >', pipes ? actions.piped : actions.writes);
  }
  for (const match of masked.matchAll(/(?<!\|)\|&?\s*getline\b/g)) {
    // the command is the expression right before the |: from the last ( ; { } newline , or = before it
    const before = masked.slice(0, match.index);
    const start = Math.max(...['(', ';', '{', '}', '\n', ',', '='].map(char => before.lastIndexOf(char))) + 1;
    take(start, match.index, 'awk | getline', actions.runs);
  }
  return actions;
}

// The part of a print statement outside ( ) and [ ] (blanked inside them), where a > or | is an output redirection.
function awkOutsideBrackets(masked, start, end) {
  let depth = 0;
  let text = '';
  for (let cursor = start; cursor < end; cursor++) {
    const char = masked[cursor];
    if (char === '(' || char === '[') depth++;
    text += depth === 0 ? char : ' ';
    if (char === ')' || char === ']') depth--;
  }
  return text;
}

// An awk program's commands are checked like the commands of a nested shell, and the files it writes like the
// targets of a redirect (another client's folders and the installed guards included).
function checkAwkPrograms(args, context, depth) {
  const options = { dotNamesHidden: context.dialect === 'posix' };
  for (const index of awkProgramIndexes(args)) {
    const actions = awkProgramActions(args[index]);
    if (actions.computed) stopComputedText(actions.computed);
    for (const file of actions.writes.filter(name => !AWK_SPECIAL_FILES.has(name))) {
      if (foreignRootOfCandidate(file, context.pathDirectories, options)) refuseForeign(file);
      if (foreign.guardRootIn(file) || foreign.guardRootOfWord(file, context.pathDirectories, options)) {
        refuseGuard(file, 'its awk program writes it');
      }
      checkWriteTarget(file, context.cwd, context.dialect);
    }
    actions.runs.forEach(text => analyzeText(text, context, depth + 1, 'posix'));
    // the command reads what awk prints, text the hook cannot see (print | "sh" runs it)
    actions.piped.forEach(text => analyzeText(`cat | ${text}`, context, depth + 1, 'posix'));
  }
}

// The sed script that writes an installed guard it names, else null.
function sedWritingScript(args) {
  return [...sedScriptIndexes(args)].map(index => args[index])
    .find(script => script !== undefined && SED_WRITE_COMMAND.test(script) && foreign.guardRootIn(script)) || null;
}

// The words after a ( ) that only read a property of what it printed: (Get-Item x).Length, then the end or ; (not a
// method call such as .Delete(), and not into a pipe).
const MEMBER_READ = /^(?:\.[A-Za-z_]\w*)+$/;
const MEMBER_READ_ENDS = new Set(['end', ';', '&&', '||', '\n']);

function readsMember(next) {
  return Boolean(next) && next.before === ')' && next.words.length === 1 && MEMBER_READ.test(next.words[0].value)
    && next.redirectTargets.length === 0 && MEMBER_READ_ENDS.has(next.after);
}

function refuseGuard(text, how) {
  const shown = text.length > FOREIGN_WORD_SHOWN ? `${text.slice(0, FOREIGN_WORD_SHOWN)}...` : text;
  stop(`${shown} is an installed guard (${how})`, GUARD_HINT);
}

// A PowerShell assignment before the command ($x = Get-ChildItem ...): the names it prints are kept for later use.
function assignsOutput(words, start, dialect) {
  return dialect === 'powershell' && start >= 2 && POWERSHELL_ASSIGNMENT_TARGET.test(words[0]);
}

// After a reader handed guard items opens a script block (Get-ChildItem <hooks> | Where-Object { $_ | Remove-Item }),
// the rest of the line is checked for what the items reach: the block's first command, one linked to it by a pipe (or
// a mixed link such as } |) and one that names $_ or $PSItem may only read them, and no call may delete, move or write
// one. An expression ($_.Length -gt 10, -not $_.PSIsContainer) only reads.
function checkGuardItemsInBlock(command, name, args, words, start, context) {
  const reached = ['{', '|', '|&', 'mixed'].includes(command.before) || words.some(word => PIPELINE_ITEM.test(word));
  if (!reached) return;
  const shown = `${words.join(' ')} (handed the guard's items)`;
  if (words.some(word => ITEM_WRITE_METHOD.test(word) || WRITE_CODE.test(word))) refuseGuard(shown, 'it may write them');
  const expression = name === null || EXPRESSION_START.test(words[start]) || STATEMENT_KEYWORDS.has(name);
  if (!expression && guardUse(name, args, [-1], context.dialect) === 'write') refuseGuard(shown, `${name} may write them`);
}

// The installed guards are never written, moved, deleted or linked by a shell command, in any mode: the candidates of
// checkForeignRoots (redirect targets, checked words, the joined path, the concatenated texts and an interpreter's
// code) are compared with them, and a command that names one passes only when it reads it (guardUse). Names printed
// into a pipe pass only to readers; into a $( ), a variable or an outer command of a ( ) expression only to a reader.
function checkInstalledGuards(scope, command, context) {
  const { name, args, words, start, isChecked, directories, options, joinedPath, concatenation, codes } = scope;
  const fedNames = context.guardNamesFed && PIPE_LINKS.has(command.before);
  context.guardNamesFed = false;
  if (context.guardItemsInBlock) checkGuardItemsInBlock(command, name, args, words, start, context);
  const guardOf = candidate => foreign.guardRootIn(candidate) || foreign.guardRootOfWord(candidate, directories, options);
  for (const target of command.redirectTargets) {
    if (guardOf(target)) refuseGuard(target, 'the redirect writes it');
  }
  // [IO.File]::ReadAllText("$HOME\x") is one word: a read when the call is one
  if (start < words.length && DOTNET_READ_WORD.test(words[start])) return;
  const namedIndexes = [];
  let shown = null;
  const code = CODE_INTERPRETERS.has(name) ? interpreterCodeIndex(args) : -1;
  const codeIndex = code >= 0 ? start + 1 + code : -1;
  // a word with spaces is a text (a --note, a message), not one path: only an interpreter's code is searched as text
  const namesGuard = (word, index) => (/\s/.test(word) && index !== codeIndex
    ? foreign.guardRootOfWord(word, directories, options) : guardOf(word));
  words.forEach((word, index) => {
    // the program a command runs is executed, not written (but a .NET call word holds its arguments)
    if (!isChecked(index) || (index === start && !word.includes('(')) || !namesGuard(word, index)) return;
    namedIndexes.push(index > start ? index - start - 1 : -1);
    shown = shown || word;
  });
  if (joinedPath && guardOf(joinedPath)) {
    namedIndexes.push(0);
    shown = shown || joinedPath;
  }
  const namedCode = codes.find(code => guardOf(code));
  if (namedCode && WRITE_CODE.test(namedCode)) refuseGuard(namedCode, `${name} runs code that writes it`);
  const sedScript = name === 'sed' ? sedWritingScript(args) : null;
  if (sedScript) refuseGuard(sedScript, 'its sed script writes it');
  // the chain's first word: Get-Content(Join-Path ... gives get-content
  const outerName = commandName(concatenation.chain.split(/[\s()]+/).find(Boolean) || '');
  const outerReads = GUARD_CONTENT_READERS.has(outerName) || DOTNET_READ_CALL.test(outerName);
  const namedText = concatenation.texts.find(text => guardOf(text));
  if (namedText && (!outerReads || WRITE_CODE.test(namedText))) refuseGuard(namedText, `${outerName} may write it`);
  if (fedNames) {
    // the names a command before it printed into the pipe: this command gets them as its input
    const use = name === null ? 'read' : guardUse(name, args, [-1], context.dialect);
    if (use === 'write') refuseGuard(`${name} (fed the guard's names by the pipe)`, `${name} may write what it is given`);
    if (PIPE_LINKS.has(command.after)) context.guardNamesFed = true;
    // Where-Object { ... }, Sort-Object { ... }: the script block gets each item as $_
    if (command.after === '{' && context.dialect === 'powershell') context.guardItemsInBlock = true;
  }
  // a plain assignment: its value is checked where a command uses it
  if (namedIndexes.length === 0 || name === null) return;
  if (concatenation.chained) {
    // inside a ( ) of a PowerShell expression: the outer command decides what happens to the value, which the inner
    // one is (a path as its first word) or prints (Join-Path, Resolve-Path)
    const innerWrites = !guardOf(words[start]) && guardUse(name, args, namedIndexes, context.dialect) === 'write';
    if (innerWrites || !outerReads || WRITE_CODE.test(concatenation.chain)) refuseGuard(shown, `${outerName} may write it`);
    return;
  }
  const use = guardUse(name, args, namedIndexes, context.dialect, command.words.slice(start + 1));
  if (use === 'write') refuseGuard(shown, `${name} writes, moves, deletes or links it`);
  if (use !== 'names') return;
  if (PIPE_LINKS.has(command.after)) {
    context.guardNamesFed = true;
  } else if (command.after === ')' && readsMember(command.next) && !SUBSTITUTION_OPENERS.has(command.before)
    && !assignsOutput(words, start, context.dialect)) {
    // (Get-Item <guard>).Length: a property of the item is read, its name is not handed on
  } else if (SUBSTITUTION_OPENERS.has(command.before) || GROUP_LINKS.has(command.after) || command.after === 'mixed'
    || assignsOutput(words, start, context.dialect)) {
    refuseGuard(shown, `the names ${name} prints are handed on`);
  }
}

// Commands that only delete what they name: a deleted settings file turns no switch on.
const DELETE_ONLY_COMMANDS = new Set(['rm', 'del', 'erase', 'remove-item', 'ri', 'rmdir', 'rd', 'unlink']);
// git subcommands that leave the working file as it is: they stage, commit or delete it.
const GIT_INDEX_SUBCOMMANDS = new Set(['add', 'stage', 'commit', 'rm']);
const MOVE_COMMANDS = new Set(['mv', 'move-item', 'mi', 'move']);

// True when a git command does not change the content of the files it names: the index commands, git restore --staged
// (no --worktree), git reset with no --hard, --merge or --keep, and git mv away from the named file (its source).
function gitLeavesFilesAlone(args, namedIndexes, context) {
  const subcommandIndex = gitSubcommandIndex(args);
  const subcommand = args[subcommandIndex];
  const options = args.slice(subcommandIndex + 1);
  if (GIT_INDEX_SUBCOMMANDS.has(subcommand)) return true;
  if (subcommand === 'restore') {
    return options.some(option => option === '--staged' || option === '-S') && !options.some(option => option === '--worktree' || option === '-W');
  }
  if (subcommand === 'reset') return !options.some(option => ['--hard', '--merge', '--keep'].includes(option));
  if (subcommand !== 'mv') return false;
  const destinations = copyDestinationIndexes('cp', options, context.dialect);
  return !namedIndexes.some(index => destinations.has(index - subcommandIndex - 1));
}

// True when a command writes the switch settings files it names at these argument indexes: as guardUse says, but a
// delete, git add/commit/rm, and a copy or move away from it leave its content alone.
function writesSwitchSettings(name, args, namedIndexes, context) {
  if (DELETE_ONLY_COMMANDS.has(name)) return false;
  if (name === 'git' && gitLeavesFilesAlone(args, namedIndexes, context)) return false;
  if (MOVE_COMMANDS.has(name)) {
    const copyName = name === 'mv' && context.dialect !== 'powershell' ? 'cp' : 'copy-item';
    const destinations = copyDestinationIndexes(copyName, args, context.dialect);
    return namedIndexes.some(index => destinations.has(index));
  }
  return guardUse(name, args, namedIndexes, context.dialect) === 'write';
}

// client.json guardSwitches: a project's settings file wins over the user's, so a shell command that writes one
// (yq -i, sed -i, cp onto it, a redirect, interpreter code) may turn a switch on in a form checkGuardSwitches cannot
// see in its text (yq ".disableAllHooks = true"); the edit tool checks the switch. Reading it, copying it away,
// deleting, staging and committing it stay allowed.
function checkSwitchSettingsWrites(scope, command, context) {
  const switches = lib.client.guardSwitches || [];
  if (switches.length === 0) return;
  const refuse = text => {
    const shown = text.length > FOREIGN_WORD_SHOWN ? `${text.slice(0, FOREIGN_WORD_SHOWN)}...` : text;
    stop(`a shell command writes ${shown}, where ${switches.join(' or ')} switches every hook off`,
      'the Write/Edit tool (it checks the switch)');
  };
  const target = command.redirectTargets.find(foreign.isSwitchSettingsFile);
  if (target) refuse(target);
  const { name, args, words, start, isChecked, codes } = scope;
  if (name === null) return;
  const code = CODE_INTERPRETERS.has(name) ? args[interpreterCodeIndex(args)] : undefined;
  const writingCode = [...codes, ...(code === undefined ? [] : [code])]
    .find(text => foreign.namesSwitchSettingsFile(text) && WRITE_CODE.test(text));
  if (writingCode) refuse(writingCode);
  const namedIndexes = [];
  words.forEach((word, index) => {
    if (index > start && isChecked(index) && foreign.isSwitchSettingsFile(word)) namedIndexes.push(index - start - 1);
  });
  if (namedIndexes.length > 0 && writesSwitchSettings(name, args, namedIndexes, context)) refuse(args[namedIndexes[0]]);
}

// Commands that move or delete whole folders, and those that copy or archive them: a folder that holds another
// client's folder takes it along (mv ~/.config x moves OpenCode's config, tar -C ~ -czf x.tgz .config copies it), and
// one that holds this client's config dir moves or deletes the guards in it.
const FOLDER_MOVE_COMMANDS = new Set([...MOVE_COMMANDS, 'rename-item', 'ren', 'rni', 'rm', 'rmdir', 'rd', 'del', 'erase',
  'remove-item', 'ri']);
const FOLDER_COPY_COMMANDS = new Set(['cp', ...POWERSHELL_COPY_COMMANDS, 'robocopy', 'xcopy', 'rsync', 'tar', 'bsdtar',
  'zip', '7z', 'compress-archive']);
// robocopy and xcopy switches (/E, /MIR, /XD:x), which are no paths
const WINDOWS_COPY_COMMANDS = new Set(['robocopy', 'xcopy']);
const WINDOWS_SWITCH = /^\/[a-z0-9]+(?::\S*)?$/i;

// The argument indexes a copy or move writes to (its destination), which may hold anything.
function folderDestinationIndexes(name, args, dialect) {
  if (MOVE_COMMANDS.has(name)) {
    return copyDestinationIndexes(name === 'mv' && dialect !== 'powershell' ? 'cp' : 'copy-item', args, dialect);
  }
  if (name === 'cp' || POWERSHELL_COPY_COMMANDS.has(name)) return copyDestinationIndexes(name, args, dialect);
  if (!WINDOWS_COPY_COMMANDS.has(name) && name !== 'rsync') return new Set();
  const paths = [...args.keys()].filter(index => !args[index].startsWith('-') && !WINDOWS_SWITCH.test(args[index]));
  if (paths.length < 2) return new Set();
  return new Set([name === 'rsync' ? paths[paths.length - 1] : paths[1]]);
}

// A move, copy, archive or delete of a folder that holds another client's folder (the home folder only for a move or
// delete), or of a folder above this client's config dir, is refused; its destination is not checked.
function checkFoldersHoldingRoots(scope, context) {
  const { name, args, start, isChecked, directories } = scope;
  const movesOrDeletes = FOLDER_MOVE_COMMANDS.has(name);
  if (!movesOrDeletes && !FOLDER_COPY_COMMANDS.has(name)) return;
  const destinations = folderDestinationIndexes(name, args, context.dialect);
  const configDir = lib.configDir();
  args.forEach((arg, index) => {
    const isSwitch = arg.startsWith('-') || (WINDOWS_COPY_COMMANDS.has(name) && WINDOWS_SWITCH.test(arg));
    if (isSwitch || destinations.has(index) || !isChecked(start + 1 + index)) return;
    const folder = foreign.directoryOf(arg, directories);
    if (!folder) return;
    const root = foreign.foreignRootBelow(folder, !movesOrDeletes);
    if (root) {
      stop(`${arg} holds ${root}, which belongs to another agent client`, 'name only the files or folders of this task inside it');
    }
    const aboveConfigDir = configDir && foreign.isWithin(configDir, folder) && !foreign.isWithin(folder, configDir);
    if (movesOrDeletes && aboveConfigDir) refuseGuard(arg, `${name} moves or deletes the folder that holds the config dir`);
  });
}

// After cd, Set-Location or pushd, relative words are resolved against the new folder, the start folder and every
// folder the line changed to before (the cd may have failed, run in a subshell, or a cd -, popd or Pop-Location may
// go back); kept for the rest of the command line, nested shells included. The newest folder comes last: the next
// relative cd starts from it.
function recordDirectoryChange(command, context) {
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, context.dialect);
  const name = start < words.length ? commandName(words[start]) : null;
  if (!DIRECTORY_COMMANDS.has(name)) return;
  // cmd's cd /d <dir> also changes the drive: /d is a switch, not the target (a lone cd /d is Git Bash's D: drive)
  const allArgs = command.words.slice(start + 1);
  const args = allArgs.length > 1 ? allArgs.filter(token => token.value.toLowerCase() !== '/d') : allArgs;
  const target = directoryChangeTarget(args, context.dialect);
  // a bare cd goes home; cd - and an unreadable target leave the folders as they are
  if (target === undefined && args.length > 0) return;
  const latest = context.pathDirectories.slice(-1);
  const texts = target === undefined ? [''] : directoryTargetTexts(target, context.dialect);
  const directories = texts.map(text => foreign.directoryOf(text, latest)).filter(Boolean);
  if (directories.length === 0) return;
  const cdPathDirectories = name === 'cd' && target !== undefined ? cdPathTargets(target.value, latest, context) : [];
  const added = [...new Set([...directories, ...cdPathDirectories])];
  context.pathDirectories = [...context.pathDirectories.filter(folder => !added.includes(folder)), ...added];
}

// The word a cd, Set-Location or Push-Location goes to: the value of -Path or -LiteralPath (spelled out, a prefix or
// an alias, glued on as -Path:../x too), else the first word that is no parameter; undefined when there is none.
function directoryChangeTarget(args, dialect) {
  if (dialect !== 'powershell') return args.find(token => !token.value.startsWith('-'));
  for (let index = 0; index < args.length; index++) {
    const value = args[index].value;
    const colon = value.indexOf(':');
    const name = (colon > 0 ? value.slice(0, colon) : value).toLowerCase();
    if (!isLocationParameter(name)) continue;
    if (colon < 0 || colon === value.length - 1) return args[index + 1];
    return { ...args[index], value: value.slice(colon + 1), refs: [], variants: null, unresolved: false };
  }
  return args.find(token => !token.value.startsWith('-'));
}

// Set-Location's and Push-Location's folder parameters: -Path (from -pat: -pa is -PassThru too), -LiteralPath and its
// aliases -LP and -PSPath.
function isLocationParameter(name) {
  if (name.length >= 4 && '-path'.startsWith(name)) return true;
  if (name.length >= 2 && '-literalpath'.startsWith(name)) return true;
  return name === '-lp' || (name.length >= 3 && '-pspath'.startsWith(name));
}

// The texts a cd target may stand for: each value of a for-loop variable (for d in a b; do cd "$d"), the target with
// the fixed text of its $( ) put in (cd "$(printf %s ../keys)", printf formats filled in), else the word as it is.
function directoryTargetTexts(token, dialect) {
  if (token.variants) return token.variants;
  const refs = token.refs || [];
  if (!token.unresolved || refs.length === 0 || refs.some(ref => ref.kind !== 'substitution')) return [token.value];
  let text = '';
  let cursor = 0;
  for (const ref of refs) {
    const output = ref.offset < cursor ? null : literalOutput(ref.body, dialect, true);
    if (output === null) return [token.value];
    text += token.value.slice(cursor, ref.offset) + output;
    cursor = ref.offset + ref.length;
  }
  return [text + token.value.slice(cursor)];
}

// CDPATH=~ cd .codex: with CDPATH set in the line, bash's cd looks for a relative target (not ./x, ../x or /x) in each
// CDPATH folder first. The folders it may land in; a CDPATH value the hook cannot read is refused.
function cdPathTargets(target, latest, context) {
  if (context.dialect !== 'posix' || !CDPATH_MENTION.test(context.raw) || /^(\.\.?(\/|$)|[\\/~$%]|[a-z]:)/i.test(target)) return [];
  const values = [...context.raw.matchAll(CDPATH_ASSIGNMENT)].map(match => match[1] ?? match[2] ?? match[3]);
  const entries = values.flatMap(value => value.split(/:(?![\\/])/));
  const texts = entries.map(entry => (entry === '' ? target : `${entry}/${target}`));
  // the folder cd lands in is the word as cd reads it: another client's folder is refused as cd ~/.x is
  const foreignText = texts.find(text => foreign.foreignRootOfWord(text, latest));
  if (foreignText) refuseForeign(foreignText);
  const directories = texts.map(text => foreign.directoryOf(text, latest));
  const assignments = (context.raw.match(/\bCDPATH=/g) || []).length;
  if (values.length === 0 || values.length < assignments || directories.includes(null)) {
    stop('cd with CDPATH set to folders the hook cannot read may land anywhere', 'cd with the full path, without CDPATH');
  }
  return directories;
}

// The variable that starts at `offset` of a word: { name, length }, or { length, complex: true } for a form the hook
// does not follow (${x:-y}, ${#x}, PowerShell $x.Path and $x[0] outside quotes); null when no variable starts there.
function variableAt(value, offset, dialect, quoted) {
  const rest = value.slice(offset);
  if (rest.startsWith('${')) {
    const close = rest.indexOf('}');
    if (close < 0) return { length: rest.length, complex: true };
    const inner = rest.slice(2, close);
    const simple = dialect === 'powershell' ? /^[^}]+$/.test(inner) : /^[A-Za-z_]\w*$/.test(inner);
    return simple ? { name: inner, length: close + 1 } : { length: close + 1, complex: true };
  }
  if (dialect === 'powershell') {
    const match = /^\$((?:env:|script:|global:|local:)?[A-Za-z_]\w*)/i.exec(rest);
    if (!match) return null;
    const member = !quoted && /^(?:\.[A-Za-z_]|\[)/.test(rest.slice(match[0].length));
    return member ? { length: match[0].length, complex: true } : { name: match[1], length: match[0].length };
  }
  const match = /^\$([A-Za-z_]\w*|[0-9@*#?$!-])/.exec(rest);
  return match ? { name: match[1], length: match[0].length } : null;
}

// What a variable of the command line stands for: { value } for one set to literal text earlier in the line (and
// bash's default IFS), { readable: true } for a variable of the system the hook leaves as written ($HOME, $env:TEMP),
// else {} (computed: set from a command, or not set in this line at all). A for-loop variable gives { values } for a
// list of literal words, { globs } for a list with glob words (its value is unknown, but matches one of them).
function variableValue(name, context, dialect) {
  const key = dialect === 'powershell' ? `ps:${name.toLowerCase()}` : name;
  const followed = !context.unknownValues.has(dialect) && !context.ambiguousVariables.has(key);
  if (!followed && (context.knownValues.has(key) || (dialect === 'posix' && name === 'IFS'))) return {};
  if (context.knownValues.has(key)) {
    const value = context.knownValues.get(key);
    if (Array.isArray(value)) return { values: value };
    // a PowerShell list ($a = @('reset', '--hard')) stands as its items joined by commas
    if (value !== null && typeof value === 'object' && value.list) return { value: value.list.join(','), list: value.list };
    if (value !== null && typeof value === 'object') return { globs: value.globs };
    return value === null ? {} : { value };
  }
  if (dialect === 'posix' && name === 'IFS') return { value: DEFAULT_IFS };
  const plain = name.toLowerCase().replace(/^(?:env|script|global|local):/, '');
  if (READABLE_VARIABLES.has(plain) || /^env:/i.test(name)) return { readable: true };
  return {};
}

// The literal output of a substitution body that only prints fixed text (echo git, printf push, Write-Output x),
// trailing line breaks dropped as bash drops them; null for any other body. A printf with a format or several words
// is read only when `fillsPrintfFormats` asks for it (a folder a cd goes to: more folders are only more checks).
function literalOutput(body, dialect, fillsPrintfFormats = false) {
  const { tokens, substitutions } = lex(body, dialect);
  if (substitutions.length > 0 || tokens.some(token => token.type !== 'word')) return null;
  const words = tokens.filter(token => token.type === 'word');
  if (words.length === 0 || words.some(token => token.refs.length > 0 || token.braces)) return null;
  const name = commandName(words[0].value);
  const args = words.slice(1).map(token => token.value);
  // printf -- -D prints -D
  const printfOperands = name === 'printf' && args[0] === '--' ? args.slice(1) : args;
  if (name === 'printf' && !fillsPrintfFormats && (printfOperands.length !== 1 || printfOperands[0].includes('%'))) return null;
  const text = producerText(name, args);
  return text === null ? null : text.replace(/\n+$/, '');
}

// The text echo, printf, Write-Output or Write-Host prints for these arguments; null for another command, or when an
// escape the hook does not read (\x70, \165, \c) may change it: echo -e and printf turn them into other characters.
function producerText(name, args) {
  if (!SHELL_TEXT_PRODUCERS.has(name)) return null;
  if (name === 'printf') return printfText(args);
  // echo takes only leading -n, -e and -E groups as flags and prints any other word (echo --hard); Write-Output and
  // Write-Host take -Parameters
  let flagCount = 0;
  if (name === 'echo') while (flagCount < args.length && /^-[neE]+$/.test(args[flagCount])) flagCount++;
  const flags = args.slice(0, flagCount);
  const printed = name === 'echo' ? args.slice(flagCount)
    : args.filter(arg => !(arg.startsWith('-') && arg.length > 1));
  const text = printed.join(' ');
  const interpretsEscapes = name === 'echo' && flags.some(flag => flag.includes('e'));
  if (interpretsEscapes && UNREAD_ESCAPE.test(text)) return null;
  return applyTextEscapes(text);
}

// The text printf prints. A format with %s, %b or %q is filled with the arguments, once per group of arguments it
// takes, as printf repeats it; any other directive (%d, %5s, %c) gives null. A format with none is read with its
// arguments joined, as before. printf -v NAME sets a variable and prints nothing; after -- no word is an option.
function printfText(args) {
  if (args[0] === '-v') return '';
  const operands = args[0] === '--' ? args.slice(1) : args;
  if (operands.length === 0) return '';
  const [format, ...values] = operands;
  const directives = [...format.matchAll(PRINTF_DIRECTIVE)];
  const valueDirectives = directives.filter(match => match[0] !== '%%');
  if (valueDirectives.length === 0) {
    const printed = args[0] === '--' ? operands : operands.filter(arg => !(arg.startsWith('-') && arg.length > 1));
    const text = printed.join(' ').replace(/%%/g, '%');
    return UNREAD_ESCAPE.test(text) ? null : applyTextEscapes(text);
  }
  if (valueDirectives.some(match => !PRINTF_TEXT_DIRECTIVES.has(match[0]))) return null;
  if (UNREAD_ESCAPE.test(format.replace(PRINTF_DIRECTIVE, ''))) return null;
  const passes = Math.max(1, Math.ceil(values.length / valueDirectives.length));
  let output = '';
  let next = 0;
  for (let pass = 0; pass < passes; pass++) {
    let cursor = 0;
    for (const match of directives) {
      output += applyTextEscapes(format.slice(cursor, match.index));
      cursor = match.index + match[0].length;
      // a missing argument prints as empty text
      const value = match[0] === '%%' ? '%' : printfValue(match[0], next < values.length ? values[next] : '');
      if (match[0] !== '%%') next++;
      if (value === null) return null;
      output += value;
    }
    output += applyTextEscapes(format.slice(cursor));
    // a long format repeated for many arguments: more text than a command may hold is not read
    if (output.length > MAX_COMMAND_BYTES) return null;
  }
  return output;
}

// The text one printf directive prints for its argument; null for a %b escape the hook does not read.
function printfValue(directive, value) {
  if (directive === '%q') return shellQuoted(value);
  if (directive === '%b') return UNREAD_ESCAPE.test(value) ? null : applyTextEscapes(value);
  return value;
}

// One word with each expansion the hook can read put in: a variable set to literal text earlier in the line, a
// substitution that prints literal text. { value, fields, changed, unresolved, variants }: value is the word with
// the known values put in (a for-loop variable kept as written); fields are the words bash makes of it, splitting
// only the unquoted expansions; unresolved when an expansion stays unknown, the split uses an IFS other than bash's
// default, or the for-loop values make too many combinations; variants lists every value the word takes when it
// holds for-loop variables (one value per loop pass for every reference to the same variable).
function resolveWord(token, context, dialect) {
  const splat = dialect === 'powershell' && !token.quoted ? POWERSHELL_SPLAT.exec(token.value) : null;
  if (splat) return splatValue(token, splat[1], context);
  const pieces = [];
  let cursor = 0;
  let changed = false;
  let unresolved = false;
  // PowerShell: the items of a list variable that is the whole unquoted word (git $a hands each item on)
  let items;
  const addLiteral = text => pieces.push({ text, splits: false });
  for (const ref of token.refs || []) {
    if (ref.offset < cursor) continue;
    addLiteral(token.value.slice(cursor, ref.offset));
    cursor = ref.offset;
    // only an unquoted expansion splits, also in a word quoted elsewhere ($x"")
    const splits = dialect === 'posix' && !ref.quoted;
    if (ref.kind === 'substitution') {
      const output = literalOutput(ref.body, dialect);
      const written = token.value.slice(ref.offset, ref.offset + ref.length);
      pieces.push(output === null ? { text: written, splits: false } : { text: output, splits });
      changed = changed || output !== null;
      unresolved = unresolved || output === null;
      cursor = ref.offset + ref.length;
      continue;
    }
    const variable = variableAt(token.value, ref.offset, dialect, ref.quoted);
    if (!variable) continue;
    const known = variable.complex ? {} : variableValue(variable.name, context, dialect);
    const written = token.value.slice(ref.offset, ref.offset + variable.length);
    if (known.values) pieces.push({ text: written, loop: variable.name, values: known.values, splits });
    else pieces.push(known.value === undefined ? { text: written, splits: false } : { text: known.value, splits });
    if (known.list && !ref.quoted && ref.offset === 0 && variable.length === token.value.length) items = known.list;
    changed = changed || known.value !== undefined;
    unresolved = unresolved || (known.value === undefined && !known.readable && !known.values);
    cursor = ref.offset + variable.length;
  }
  addLiteral(token.value.slice(cursor));
  const value = pieces.map(piece => piece.text).join('');
  const splitter = splitPattern(context, pieces);
  if (splitter === null) unresolved = true;
  const fields = splitter === null ? [value] : wordFields(pieces, splitter, {});
  const loopNames = [...new Set(pieces.filter(piece => piece.loop).map(piece => piece.loop))];
  if (loopNames.length === 0) return { value, fields, splitUnknown: splitter === null, changed, unresolved, variants: null, items };
  // count the combinations before making them: one per pass of every loop variable
  const combinations = loopNames.reduce((count, name) => count * pieces.find(piece => piece.loop === name).values.length, 1);
  if (combinations > MAX_LOOP_VALUES || splitter === null) {
    return { value, fields, splitUnknown: splitter === null, changed, unresolved: true, variants: null,
      tooManyLoopValues: combinations > MAX_LOOP_VALUES && !unresolved };
  }
  let passes = [{}];
  loopNames.forEach(name => {
    const values = pieces.find(piece => piece.loop === name).values;
    passes = passes.flatMap(pass => values.map(loopValue => ({ ...pass, [name]: loopValue })));
  });
  const variantFields = passes.map(pass => wordFields(pieces, splitter, pass));
  // a loop value the shell splits into more words is not followed: the word stays unknown
  if (variantFields.some(words => words.length !== 1)) return { value, fields, splitUnknown: splitter === null, changed, unresolved: true, variants: null };
  return { value, fields, splitUnknown: splitter === null, changed, unresolved, variants: variantFields.map(words => words[0]) };
}

// PowerShell's splat @name of a variable the line set to a list or a text ($f = @('x', '.env'); Get-Content @f
// reads both): its items as the command's arguments, as resolveWord gives them; the word as written (a computed word,
// see COMPUTED_WORD) when the value is unknown.
function splatValue(token, name, context) {
  const known = variableValue(name, context, 'powershell');
  const value = known.value === undefined ? token.value : known.value;
  return { value, fields: [value], splitUnknown: false, changed: known.value !== undefined, unresolved: false, variants: null,
    items: known.list };
}

// The characters bash splits unquoted expansions at: bash's default IFS (also when IFS is unset in the line), or the
// characters of an IFS set to literal text (IFS=, splits at commas; IFS= splits nowhere); null when the word has an
// unquoted expansion and IFS is computed.
function splitPattern(context, pieces) {
  if (!pieces.some(piece => piece.splits)) return DEFAULT_IFS_SPLIT;
  const ifs = variableValue('IFS', context, 'posix');
  if (ifs.value === undefined) return null;
  if (ifs.value === DEFAULT_IFS) return DEFAULT_IFS_SPLIT;
  if (ifs.value === '') return NO_SPLIT;
  return new RegExp(`[${[...ifs.value].map(char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}]+`);
}

// The words bash makes of a word's pieces: the text of an unquoted expansion splits at the IFS characters, literal
// and quoted text never does; `pass` gives the for-loop variables their values. Empty words from a split are dropped.
function wordFields(pieces, splitter, pass) {
  const fields = [''];
  let split = false;
  pieces.forEach(piece => {
    const text = piece.loop && pass[piece.loop] !== undefined ? pass[piece.loop] : piece.text;
    if (!piece.splits) {
      fields[fields.length - 1] += text;
      return;
    }
    const parts = text.split(splitter);
    if (parts.length > 1) split = true;
    fields[fields.length - 1] += parts[0];
    parts.slice(1).forEach(part => fields.push(part));
  });
  return split ? fields.filter(Boolean) : fields;
}

// bash's brace expansion of one word ({git,x}, file{,.bak}, {a..c}); a ${...} inside the word is no brace group.
// Null when it makes more than foreign.MAX_BRACE_ALTERNATIVES words.
function braceExpansions(value) {
  const parameters = [];
  const masked = value.replace(/\$\{[^}]*\}/g, match => {
    parameters.push(match);
    return `\u0000${parameters.length - 1}\u0000`;
  });
  const alternatives = foreign.braceAlternatives(masked);
  if (alternatives.truncated) return null;
  return alternatives.map(alternative => alternative.replace(/\u0000(\d+)\u0000/g, (match, index) => parameters[Number(index)]));
}

function stopTooManyAlternatives() {
  stop(`a {...} group has more than ${foreign.MAX_BRACE_ALTERNATIVES} alternatives to check`, 'write the words out');
}

// The command's words as the shell will run them, as far as the hook can read them: variables set to literal text
// earlier in the line and substitutions that print literal text put in (bash then splits an unquoted result into
// words, so $IFS splits too), and bash's brace expansion. A word whose expansion stays unknown is marked unresolved.
// A PowerShell assignment target ($x = ...) and a PowerShell variable as the command name without & stay as written.
function expandCommandWords(command, context, dialect) {
  if (dialect === 'cmd') return command;
  const assigns = dialect === 'powershell' && command.words.length > 1 && POWERSHELL_ASSIGNMENT_OPS.has(command.words[1].value);
  let changed = false;
  const words = [];
  command.words.forEach((token, index) => {
    const keep = index === 0 && dialect === 'powershell' && (assigns || !command.afterAmpersand);
    // (a PowerShell splat @name has no ref of the lexer: resolveWord reads it)
    const hasRefs = !keep && ((token.refs && token.refs.length > 0)
      || (dialect === 'powershell' && !token.quoted && POWERSHELL_SPLAT.test(token.value)));
    const expandsBraces = dialect === 'posix' && token.braces;
    if (!hasRefs && !expandsBraces) {
      words.push(token);
      return;
    }
    const resolved = hasRefs ? resolveWord(token, context, dialect)
      : { value: token.value, fields: [token.value], changed: false, unresolved: false, variants: null };
    let values = resolved.fields;
    let sampled = false;
    if (expandsBraces) {
      let expanded = values.map(braceExpansions);
      // too many alternatives: a number range stands as a * for every word it makes (git push{,{1..100}} is checked
      // as git push push*, cat id_ed{1..30000} as cat id_ed*); a group that still makes too many words is refused
      if (expanded.some(alternatives => alternatives === null)) {
        sampled = true;
        expanded = values.map(value => {
          const sample = foreign.numberRangeGlob(value);
          return sample === value ? null : braceExpansions(sample);
        });
        if (expanded.some(alternatives => alternatives === null)) stopTooManyAlternatives();
      }
      values = expanded.flat();
    }
    // loop values are followed in one word only; a word the shell splits or brace-expands as well stays unknown
    const variants = values.length === 1 && !sampled ? resolved.variants : null;
    const unresolved = resolved.unresolved || sampled || (resolved.variants !== null && values.length > 1);
    // IFS set to computed text: bash may split the word anywhere
    const splitUnknown = Boolean(resolved.splitUnknown);
    // the loop values make more combinations than are checked: the word is literal text, just too many texts
    const tooManyLoopValues = Boolean(resolved.tooManyLoopValues);
    if (!resolved.changed && values.length === 1 && values[0] === token.value) {
      const marked = unresolved || variants;
      words.push(marked ? { ...token, unresolved, variants, splitUnknown, tooManyLoopValues } : token);
      if (marked) changed = true;
      return;
    }
    changed = true;
    // (the lexer's list items of the word as written no longer fit its value: a list variable gives its own)
    values.forEach(value => words.push({ ...token, value, refs: [], braces: false, unresolved, variants, splitUnknown,
      sampled, tooManyLoopValues, items: values.length === 1 ? resolved.items : undefined }));
  });
  // the words as written keep the asks a computed word gets (analyzeCommand): a value the hook reads only adds checks
  return changed ? { ...command, words, writtenWords: command.writtenWords || command.words } : command;
}

// The variables a statement sets for the rest of the command line (context.knownValues): to its literal value, or to
// null (computed) when the value comes from a command, an expansion the hook cannot read, read, for or a +=.
// A statement that may not run, or runs in a subshell or child scope, leaves its variables unknown afterwards: one
// after || or && or in a pipe, one sent to the background, one inside ( ), $( ), { } or a block, and every statement of
// text a command in such a place runs (eval, Invoke-Expression).
function mayNotSetVariables(command, context) {
  const before = command.beforeOperators || [];
  const endsWith = (command.afterOperators || [])[0];
  return context.uncertainRun || command.groupDepth > 0 || !before.every(operator => SURE_RUN_OPERATORS.has(operator))
    || RUNS_APART_OPERATORS.has(endsWith);
}

function recordKnownValues(command, context, dialect) {
  const words = command.words;
  if (words.length === 0) return;
  const values = words.map(token => token.value);
  const uncertain = mayNotSetVariables(command, context);
  const name = commandName(values[commandStart(values, null, dialect)] || '');
  if (dialect === 'powershell') {
    // Set-Variable, . ./script.ps1 and the like set variables the hook does not follow
    if (POWERSHELL_VARIABLE_COMMANDS.has(name) || values[0] === '.') context.unknownValues.add('powershell');
    const assignment = powershellAssignment(words);
    if (!assignment) return;
    const { target, operator, valueTokens } = assignment;
    // $p.x = 'v' and $p[0] = 'v' set a member or an item, not a variable the hook reads
    if (/[.[]/.test(target)) return;
    // (Resolve-Path ~).Path stands as an unquoted ~ (the lexer's home substitution), and so does $HOME
    const single = operator === '=' && valueTokens.length === 1 && !GROUP_OPENERS.has(command.after) && !uncertain;
    const home = single && !valueTokens[0].quoted && POWERSHELL_HOME_VARIABLE.test(valueTokens[0].value);
    const literal = single && !valueTokens[0].unresolved && (valueTokens[0].quoted || valueTokens[0].value === '~');
    // $a = @('reset', '--hard'): the literals of the group right after the = (the group is the next command);
    // $a = 'reset', '--hard': a list of quoted literals
    const grouped = operator === '=' && valueTokens.length === 0 && command.after === '@(' && !uncertain
      && command.afterOperators[0] === '@(' ? arrayLiteralValue(command.next) : null;
    const listed = operator === '=' && !uncertain && !GROUP_OPENERS.has(command.after) ? quotedListValue(valueTokens) : null;
    const known = home ? '~' : listed || (literal ? valueTokens[0].value : grouped);
    context.knownValues.set(`ps:${target.toLowerCase().replace(/^\{|\}$/g, '')}`, known);
    return;
  }
  if (dialect !== 'posix') return;
  // source and . run a file in this shell; declare -n makes a name stand for another variable
  const namesReference = DECLARE_COMMANDS.has(name) && values.some(value => /^-[A-Za-z]*n/.test(value));
  // declare "${n:-x}=push", export $(cat vars): a name the hook does not see as written
  const writtenValues = (command.writtenWords || words).map(token => token.value);
  const computedName = DECLARE_COMMANDS.has(name) && writtenValues.slice(writtenValues.indexOf(name) + 1)
    .some(value => !value.startsWith('-') && !/^[A-Za-z_]\w*(?:\+?=|$)/.test(value));
  if (name === 'source' || name === '.' || namesReference || computedName) context.unknownValues.add('posix');
  // do for y in c d; then x=1: the statement after its keywords
  let keywords = 0;
  while (keywords < values.length - 1 && STATEMENT_KEYWORDS.has(values[keywords]) && values[keywords] !== 'builtin') keywords++;
  const statement = words.slice(keywords);
  const statementValues = values.slice(keywords);
  const first = statementValues[0];
  let assignments = [];
  if (statementValues.every(value => ASSIGNMENT.test(value) || /^[A-Za-z_]\w*\+=/.test(value))) assignments = statement;
  else if (DECLARE_COMMANDS.has(first)) assignments = statement.slice(1).filter(token => /^[A-Za-z_]\w*\+?=/.test(token.value));
  else if (VARIABLE_READ_COMMANDS.has(first)) statementValues.slice(1).filter(word => /^[A-Za-z_]\w*$/.test(word)).forEach(word => context.knownValues.set(word, null));
  else if (first === 'for' && /^[A-Za-z_]\w*$/.test(statementValues[1] || '')) {
    context.knownValues.set(statementValues[1], uncertain ? null : forLoopValues(statement) || forLoopGlobs(statement));
  }
  else if (first === 'unset') statementValues.slice(1).forEach(word => context.knownValues.delete(word));
  assignments.forEach(token => {
    const [, variable, append, value] = /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/.exec(token.value);
    const glued = command.after === '$(' && token === words[words.length - 1] && !token.substituted;
    // after then, do or else the assignment may not run (the variable keeps a value from before the line)
    // a=(git push) sets an array: its words are not followed
    const array = !token.quoted && value.startsWith('(');
    const computed = append || token.unresolved || token.variants || glued || uncertain || keywords > 0 || array;
    context.knownValues.set(variable, computed ? null : value);
  });
}

// The variables the command line may set in more than one place, or in a way the hook does not follow (printf -v,
// read, getopts, ${x:=v}, foreach): their value stays unknown wherever they are used. Read from the whole text, nested
// shell text included, so an assignment in a function body, a loop or a branch counts wherever it runs. PowerShell
// names are keyed ps:<lower case>.
function ambiguousVariables(raw) {
  const counts = new Map();
  const ambiguous = new Set();
  const count = key => counts.set(key, (counts.get(key) || 0) + 1);
  for (const match of raw.matchAll(/(?:^|[^\w$.:-])([A-Za-z_]\w*)\+?=/g)) count(match[1]);
  for (const match of raw.matchAll(/\b(?:for|select)\s+([A-Za-z_]\w*)\s+in\b/g)) count(match[1]);
  for (const match of raw.matchAll(/\$\{([A-Za-z_]\w*):?=/g)) count(match[1]);
  for (const match of raw.matchAll(/\$(?:(?:script|global|local|private):)?([A-Za-z_]\w*)\s*[+\-*/%]?=(?!=)/gi)) {
    count(`ps:${match[1].toLowerCase()}`);
  }
  for (const match of raw.matchAll(/\bforeach\s*\(\s*\$([A-Za-z_]\w*)/gi)) ambiguous.add(`ps:${match[1].toLowerCase()}`);
  // a few flags may come before -v (bounded, so a long line stays a linear scan)
  for (const match of raw.matchAll(/\bprintf\s+(?:\S+\s+){0,4}?-v\s*["']?([A-Za-z_]\w*)/g)) ambiguous.add(match[1]);
  for (const match of raw.matchAll(/\bgetopts\s+\S+\s+([A-Za-z_]\w*)/g)) ambiguous.add(match[1]);
  for (const match of raw.matchAll(/\b(?:read|mapfile|readarray)\b([^;&|\n)]*)/g)) {
    match[1].split(/\s+/).filter(word => /^[A-Za-z_]\w*$/.test(word)).forEach(word => ambiguous.add(word));
  }
  counts.forEach((total, key) => {
    if (total > 1) ambiguous.add(key);
  });
  return ambiguous;
}

// The known values of a nested text: its own changes over its parent's values, which it leaves as they are (a copy
// per nested text made long lines with many $( ) slow).
class LayeredValues {
  constructor(parent) {
    this.parent = parent;
    this.own = new Map();
    this.removed = new Set();
  }

  has(key) {
    return this.own.has(key) || (!this.removed.has(key) && this.parent.has(key));
  }

  get(key) {
    if (this.own.has(key)) return this.own.get(key);
    return this.removed.has(key) ? undefined : this.parent.get(key);
  }

  set(key, value) {
    this.own.set(key, value);
    this.removed.delete(key);
    return this;
  }

  delete(key) {
    const had = this.has(key);
    this.own.delete(key);
    this.removed.add(key);
    return had;
  }
}

// Runs a nested text (bash -c, pwsh -Command, $( ), a wrapper's command) with its own layer of the known values: what
// it sets ends with its process or subshell.
function withOwnKnownValues(context, run) {
  const shared = context.knownValues;
  context.knownValues = new LayeredValues(shared);
  try {
    run();
  } finally {
    context.knownValues = shared;
  }
}

// A nested text built from words the hook put known values in (eval git $x run as git status) is read again as
// written, with no known values, for the asks its computed words get: a variable may hold another value when the
// line runs. Only its asks count; the reading with the values put in makes the refusals.
// The reading leaves the context as it found it but for its asks and function definitions; a refusal there (eval $y
// with $y unknown) may hide the asks after it, so it asks.
function analyzeWrittenText(writtenText, text, context, depth, dialect, inputsRunAsScript = false) {
  if (writtenText === null || writtenText === text) return;
  const saved = { ...context, profileVariables: new Set(context.profileVariables), unknownValues: new Set(context.unknownValues),
    pathDirectories: [...(context.pathDirectories || [])] };
  const cause = blockCause;
  context.knownValues = new Map();
  writtenReadings++;
  try {
    analyzeText(writtenText, context, depth, dialect, inputsRunAsScript);
  } catch (error) {
    if (error !== WRITTEN_READING_STOPPED) throw error;
    if (!context.confirmation) {
      context.confirmation = 'a nested text built from variables runs computed text as written (the command may need confirmation)';
    }
  } finally {
    writtenReadings--;
    blockCause = cause;
    const { confirmation, definesFunction } = context;
    Object.keys(context).filter(key => !(key in saved)).forEach(key => delete context[key]);
    Object.assign(context, saved, { confirmation, definesFunction: definesFunction || saved.definesFunction });
  }
}

// The command's words as written (before known values and literal output were put in) from its command word on, or
// null when the hook put nothing in or the written command is another one.
function writtenCommandWords(command, name, dialect) {
  if (!command.writtenWords) return null;
  const values = command.writtenWords.map(token => token.value);
  const start = commandStart(values, null, dialect);
  if (start >= values.length || commandName(values[start]) !== name) return null;
  return command.writtenWords.slice(start);
}

// for b in sites-a pub-a: the literal words the loop variable takes, in order; null when the list is computed, a glob,
// empty (for b; do reads the arguments) or longer than MAX_LOOP_VALUES.
function forLoopValues(words) {
  if ((words[2] || {}).value !== 'in') return null;
  const list = words.slice(3);
  const isLiteral = token => !token.unresolved && !token.variants && (token.quoted || !/[*?[]/.test(token.value));
  if (list.length === 0 || list.length > MAX_LOOP_VALUES || !list.every(isLiteral)) return null;
  return list.map(token => token.value);
}

// for f in tests/*.test.mjs: { globs }, the words of a loop list of plain unquoted words with at least one glob, whose
// matches the loop variable takes; null for any other list.
function forLoopGlobs(words) {
  if ((words[2] || {}).value !== 'in') return null;
  const list = words.slice(3);
  const isPlain = token => !token.unresolved && !token.variants && !token.quoted;
  if (list.length === 0 || list.length > MAX_LOOP_VALUES || !list.every(isPlain)) return null;
  return list.some(token => /[*?[]/.test(token.value)) ? { globs: list.map(token => token.value) } : null;
}

// The value of an @( ) group of quoted literals in any of its statements ($a = @('stash') holds stash,
// $a = @('reset'; '--hard') the list reset, --hard), or null. (The lexer makes most such groups one list word; this
// reads one it left, such as @('stash')[0].)
function arrayLiteralValue(group) {
  if (!group) return null;
  const tokens = groupLiteralTokens(group, true);
  if (!tokens || tokens.length === 0) return null;
  return tokens.length === 1 ? tokens[0].value : { list: tokens.map(token => token.value) };
}

// The list that quoted literals joined by commas make ('.env','x.txt' or 'reset', '--hard'), or null for one item
// or a word that is no quoted literal.
function quotedListValue(valueTokens) {
  const isQuotedLiteral = token => token.quoted && !token.unresolved && (token.refs || []).length === 0;
  if (valueTokens.length === 0 || !valueTokens.every(isQuotedLiteral)) return null;
  const runs = commaRuns(valueTokens);
  return runs.length === 1 && runs[0].items.length > 1 ? { list: runs[0].items } : null;
}

// A PowerShell assignment in any spacing ($x = 'v', $x='v', $x= 'v', $x ='v'; a member or item target $p.x, $p[0]):
// { target, operator, valueTokens, gluedValue } with the value's tokens (a glued value as a token of its own, with its
// list items: $f='.env','x.txt'), or null.
function powershellAssignment(words) {
  const values = words.map(token => token.value);
  if (POWERSHELL_ASSIGNMENT_TARGET.test(values[0]) && POWERSHELL_ASSIGNMENT_OPS.has(values[1])) {
    return { target: values[0].slice(1), operator: values[1], valueTokens: words.slice(2), gluedValue: false };
  }
  const glued = /^\$((?:[\w:]+|\{[^}]*\})(?:\.\w+|\[[^\]]*\])*)([+\-*/%]?=)([\s\S]*)$/.exec(values[0] || '');
  if (glued) {
    if (glued[3] === '') return { target: glued[1], operator: glued[2], valueTokens: words.slice(1), gluedValue: false };
    const valueToken = gluedValueToken(words[0], values[0].length - glued[3].length);
    return { target: glued[1], operator: glued[2], valueTokens: [valueToken, ...words.slice(1)], gluedValue: true };
  }
  const gluedValue = POWERSHELL_ASSIGNMENT_TARGET.test(values[0]) ? /^([+\-*/%]?=)([\s\S]+)$/.exec(values[1] || '') : null;
  if (!gluedValue) return null;
  return { target: values[0].slice(1), operator: gluedValue[1],
    valueTokens: [gluedValueToken(words[1], gluedValue[1].length), ...words.slice(2)], gluedValue: true };
}

// The value part of a word an assignment is glued to ($f='.env','x.txt' from `offset` on), with the word's list items
// and expansions in it.
function gluedValueToken(token, offset) {
  const items = listItemsOf(token);
  const refs = (token.refs || []).filter(ref => ref.offset >= offset).map(ref => ({ ...ref, offset: ref.offset - offset }));
  return { ...token, value: token.value.slice(offset), refs, items: items && items[0].length >= offset
    ? [items[0].slice(offset), ...items.slice(1)] : undefined };
}

// The ask a computed word of the command as written gets (git $x, $g push, git $(echo push)), whatever value the hook
// read for it: a variable may hold another value when the line runs, and literal output only adds words to check.
function writtenWordsReason(command, callsName, context) {
  const written = command.writtenWords.map(token => token.value);
  const start = commandStart(written, null, context.dialect);
  if (start >= written.length) return null;
  const args = written.slice(start + 1);
  if (callsName && isComputedWord(written[start], context.dialect)) {
    const reason = computedCommandReason(written[start], args);
    if (reason) return reason;
  }
  const name = commandName(written[start]);
  return computedPolicyWordReason(name, args, command.after, context.dialect)
    || computedArgReason(name, args, command.after, context.dialect, context);
}

// node $s, robocopy a b $m, gh api $u: an ask entry that matches by an argument pattern (argPattern) may match the
// computed argument, so the command asks when every other condition of the entry holds. A $( ) or ( ) right after the
// command (`after`) is a computed argument too.
function computedArgReason(name, args, after, dialect = 'posix', context = null) {
  const askEntries = askEntriesByCommand();
  // cp $x y (argNotLast) overwrites y with whatever $x is, /dev/null or not: an unknown source adds nothing to ask
  const entries = askEntries === null ? []
    : (askEntries.get(name) || askEntries.get(policyCommandName(name)) || []).filter(entry => entry.argRegExp && !entry.argNotLast);
  if (entries.length === 0) return null;
  const allArgs = GROUP_OPENERS.has(after) ? [...args, '$(...)'] : args;
  // node runs its script word: the words after it are the script's own (node x.mjs $y runs x.mjs)
  const candidates = name === 'node' ? [nodeScriptWord(allArgs)].filter(Boolean) : allArgs;
  const parsed = policyWords(name, allArgs);
  const mayMatch = (word, pattern) => computedWordMayMatch(word, pattern, dialect, context);
  const entry = entries.find(candidate => candidates.some(word => mayMatch(word, candidate.argRegExp))
    && matchesPolicyEntry({ ...candidate, argRegExp: null }, allArgs, parsed));
  if (!entry) return null;
  const computed = candidates.find(word => mayMatch(word, entry.argRegExp));
  const shown = allArgs.slice(0, allArgs.indexOf(computed) + 1).map(word => (word.startsWith('@(') ? '@(...)' : word));
  return `${name} ${shown.join(' ')} (a computed word; the command may need confirmation)`;
}

// git rm --cached "$f" leaves the working tree alone, and git refuses --list together with -D: a computed word cannot
// turn either command into the dangerous option.
function computedOptionIsHarmless(name, args) {
  if (name !== 'git') return false;
  const rest = args.slice(gitSubcommandIndex(args));
  if (rest[0] === 'rm') return rest.includes('--cached');
  return rest[0] === 'branch' && (rest.includes('--list') || rest.includes('-l'));
}

// git branch "$flag" foo, git rm $opt f, rg $opt cat pat: an ask entry that matches by an option (git branch -D,
// rg --pre) may match a computed argument the shell turns into that option, so the command asks when every other
// condition of the entry holds. A word that starts with literal text, comes after --, or is the value of a flag
// (rg -e "$pattern"), or a for-loop variable over globs that start with literal text (for f in src/*.js), is no
// option. A $( ) or ( ) right after the command (`after`) is a computed argument too.
function computedOptionReason(name, args, after, context) {
  const dialect = context.dialect;
  const askEntries = askEntriesByCommand();
  const entries = askEntries === null ? []
    : (askEntries.get(name) || []).filter(entry => entry.options && !COMPUTED_OPTION_EXEMPT_ENTRIES.has(entry.id));
  if (entries.length === 0 || computedOptionIsHarmless(name, args)) return null;
  const parsed = policyWords(name, args);
  const valueFlags = OPTION_VALUE_FLAGS.get(name) || [];
  const flagPosition = wordsInFlagPosition(parsed.options, valueFlags);
  const optionWords = flagPosition.words;
  const mayBeOption = word => isComputedWord(word, dialect) && !isLoopOverPaths(word, context);
  const computed = optionWords.find(mayBeOption);
  const groupAfter = GROUP_OPENERS.has(after) && !flagPosition.ended;
  if (computed === undefined && !groupAfter) return null;
  const entry = entries.find(candidate => matchesPolicyEntry({ ...candidate, options: null }, args, parsed));
  if (!entry) return null;
  const shownArgs = computed === undefined ? [...args, `${after}...)`] : args.slice(0, args.indexOf(computed) + 1);
  const shown = shownArgs.map(word => (word.startsWith('@(') ? '@(...)' : word));
  return `${name} ${shown.join(' ')} (a computed word may be an option unless -- comes before it; the command may need confirmation)`;
}

// A computed word may be an argument the pattern matches: always when an expansion ends it ($s, $(...)); when known
// text with a / or \ follows the last expansion ($S/make-rows.mjs), only when the pattern matches that text from its
// first separator on. A for-loop variable over globs ($f of for f in tests/*.test.mjs) may match only when a glob does.
function computedWordMayMatch(word, pattern, dialect = 'posix', context = null) {
  if (!isComputedWord(word, dialect)) return false;
  const loopVariable = dialect === 'posix' && context ? VARIABLE_WORD.exec(word) : null;
  const globs = loopVariable ? variableValue(loopVariable[1].replace(/^\{|\}$/g, ''), context, dialect).globs : undefined;
  if (globs) return globs.some(glob => globMayMatch(glob, pattern));
  // cmd's %x% and !x! end at their closing % or !
  const lastCmdExpansion = dialect === 'cmd' ? Math.max(word.lastIndexOf('%'), word.lastIndexOf('!')) : -1;
  const lastExpansion = Math.max(word.lastIndexOf('$'), word.lastIndexOf(')'), word.lastIndexOf('`'), word.lastIndexOf('}'),
    lastCmdExpansion);
  const tail = word.slice(lastExpansion + 1);
  const separator = tail.search(/[\\/]/);
  if (separator < 0) return true;
  return pattern.test(tail.slice(separator));
}

// $f of for f in src/*.js docs/*.md: a for-loop variable whose every glob starts with literal text other than a -, so
// every path it takes does too, and none is an option.
function isLoopOverPaths(word, context) {
  const loopVariable = context.dialect === 'posix' ? VARIABLE_WORD.exec(word) : null;
  if (!loopVariable) return false;
  const globs = variableValue(loopVariable[1].replace(/^\{|\}$/g, ''), context, 'posix').globs;
  return Boolean(globs) && globs.every(glob => /^[^-*?[]/.test(glob));
}

// True unless no path a glob matches can match the pattern. Read only for a pattern that names one file
// ((^|[\\/])land\.mjs$: a path whose last name is land.mjs) and a glob whose last name holds only letters, digits,
// . _ - * and ?: that last name, as a glob, is tested on the file name. Any other pattern or glob may match.
function globMayMatch(glob, pattern) {
  const fileName = FILE_NAME_PATTERN.exec(pattern.source);
  const lastName = glob.split(/[\\/]/).pop();
  if (!fileName || !/^[\w.*?-]*$/.test(lastName)) return true;
  const lastNamePattern = lastName.replace(/[.-]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${lastNamePattern}$`, 'i').test(fileName[1].replace(/\\\./g, '.'));
}

// The script word node runs (its first word after the flags; - for standard input); null for node -e, -p or none.
function nodeScriptWord(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (NODE_CODE_FLAGS.has(arg) || /^--(?:eval|print)=/.test(arg)) return null;
    if (arg === '-' || !arg.startsWith('-')) return arg;
    if (NODE_VALUE_FLAGS.has(arg)) index++;
  }
  return null;
}

function stopComputedText(form) {
  // eval and Invoke-Expression most often run a tool's printed shell set-up, which mise exec runs without
  const runsSetup = form === 'eval' || INVOKE_EXPRESSION_COMMANDS.has(form);
  stop(`${form} runs computed text the guard cannot read`,
    runsSetup ? 'write the command out in full, or mise exec -- <command>' : 'write the command out in full');
}

// for a in 1 2 3 4 5; do for b in 1 2 3 4; do bash -c "echo $a $b": the text is literal, but each combination of the
// loop values is checked on its own, and there are too many.
function stopTooManyLoopValues(form) {
  stop(`${form} text takes more than ${MAX_LOOP_VALUES} loop-value combinations to check`,
    `fewer values per loop, or put the loop inside the ${form} text`);
}

// "${a[@]}" reset --hard, "$@", $a $b: a command name the hook cannot read whose words are unknown as well (a word
// list of unknown length, or no literal word after it) may be any command line, so it asks.
function unknownCommandWordsReason(token, args) {
  if (!token.unresolved) return null;
  if (!WORD_LIST_EXPANSION.test(token.value) && !args.every(isComputedWord)) return null;
  return `${token.value} (the command name is computed and its words are unknown; the command may need confirmation)`;
}

// A word as shell text that stands for that one word again.
function shellQuoted(word) {
  return /^[\w./:@%+=,-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

// alias g=git, alias rr='rm -rf': the shell runs a later g push as git push. Each name=value word is kept for the rest
// of the text; a value the hook cannot read is kept as null.
function recordShellAliases(argTokens, context) {
  argTokens.forEach(token => {
    const match = /^([^=\s/$`'"]+)=([\s\S]*)$/.exec(token.value);
    if (!match) return;
    if (!context.shellAliases) context.shellAliases = new Map();
    context.shellAliases.set(match[1], token.unresolved ? null : match[2]);
  });
}

// A use of an alias of the text is checked as its value followed by the words after it; the alias itself is left out
// while its value is read, as bash does (alias ls='ls -la' is no loop).
function analyzeShellAlias(aliasName, args, context, depth) {
  const value = context.shellAliases.get(aliasName);
  if (value === null) {
    if (!context.confirmation) context.confirmation = `${aliasName} (an alias the hook cannot read; the command may need confirmation)`;
    return;
  }
  const aliases = context.shellAliases;
  context.shellAliases = new Map(aliases);
  context.shellAliases.delete(aliasName);
  try {
    analyzeText([value, ...args.map(shellQuoted)].join(' '), context, depth + 1, 'posix');
  } finally {
    context.shellAliases = aliases;
  }
}

// New-Object [System.]Diagnostics.ProcessStartInfo 'git','push' and [Diagnostics.ProcessStartInfo]::new('git', 'push'):
// the program and arguments it holds as one text, or null.
function processStartInfoText(words) {
  for (let index = 0; index < words.length; index++) {
    const created = PROCESS_START_INFO_NEW.exec(words[index]);
    const named = PROCESS_START_INFO_TYPE.test(words[index]) && words.slice(0, index).some(word => commandName(word) === 'new-object');
    if (!created && !named) continue;
    const parts = [...(created ? [created[1]] : []), ...words.slice(index + 1)].filter(word => !word.startsWith('-'));
    const text = parts.join(' ').replace(/[,()]/g, ' ').trim();
    return text === '' ? null : text;
  }
  return null;
}

// The seconds one literal sleep operand waits (GNU sleep: 1.5, 1e3, 2m, inf), NaN for a word sleep does not take.
function posixSleepOperandSeconds(word) {
  const match = SLEEP_OPERAND.exec(word);
  if (!match) return Number.NaN;
  const amount = /^inf/i.test(match[1]) ? Number.POSITIVE_INFINITY : Number(match[1]);
  return amount * SLEEP_UNIT_SECONDS[(match[2] || '').toLowerCase()];
}

// Start-Sleep's wait from its words: -Seconds/-Milliseconds/-Duration (any prefix, -Name:value too) or a positional
// number of seconds. { seconds, unknown }.
function startSleepSeconds(tokens) {
  let seconds = 0;
  let unknown = false;
  for (let index = 0; index < tokens.length; index++) {
    const { name, value } = splitParameter(tokens[index].value);
    const isParameter = name.startsWith('-') && name.length > 1;
    // -Verbose, -WhatIf and the other switches take no value
    if (isParameter && !/^-[smd]/.test(name)) continue;
    const valueToken = !isParameter ? tokens[index] : value !== null ? { ...tokens[index], value } : tokens[++index];
    if (!valueToken) break;
    const text = valueToken.value;
    if (valueToken.unresolved) {
      unknown = true;
      continue;
    }
    let operand = Number(text);
    if (isParameter && name.startsWith('-m')) operand /= MILLISECONDS_PER_SECOND;
    else if (isParameter && name.startsWith('-d')) operand = timeSpanSeconds(text);
    // 600kb, (60*30), (New-TimeSpan ...): a value the hook cannot read
    if (Number.isNaN(operand)) unknown = true;
    else seconds += operand;
  }
  return { seconds, unknown };
}

// A TimeSpan text ([d.]hh:mm[:ss[.fff]], or a plain number of days) in seconds; NaN when it is none.
function timeSpanSeconds(text) {
  const match = /^(?:(\d+)\.)?(\d+):(\d+)(?::(\d+(?:\.\d+)?))?$/.exec(text.trim());
  if (!match) return /^\d+$/.test(text.trim()) ? Number(text) * SLEEP_UNIT_SECONDS.d : Number.NaN;
  const [, days, hours, minutes, secs] = match;
  return Number(days || 0) * SLEEP_UNIT_SECONDS.d + Number(hours) * SLEEP_UNIT_SECONDS.h + Number(minutes) * SLEEP_UNIT_SECONDS.m
    + Number(secs || 0);
}

// sleep, Start-Sleep and [Threading.Thread]::Sleep(ms) read from their words (quotes removed, known variables put in):
// their waits add up over the text, and a wait the hook cannot read refuses in the foreground, as a long one does.
function checkSleepWords(command, words, start, context) {
  if (context.runsInBackground) return;
  const name = start < words.length ? commandName(words[start]) : '';
  const argTokens = command.words.slice(start + 1);
  let seconds = 0;
  let unknown = false;
  if (name === 'start-sleep' || (name === 'sleep' && context.dialect === 'powershell')) {
    ({ seconds, unknown } = startSleepSeconds(argTokens));
    // Start-Sleep -Seconds (60*30): a ( ) or $( ) after its words gives a value the hook cannot read
    if (command.after === '(' || SUBSTITUTION_OPENERS.has(command.after)) unknown = true;
  } else if (name === 'sleep' && context.dialect === 'posix') {
    argTokens.filter(token => !token.value.startsWith('-')).forEach(token => {
      const operand = posixSleepOperandSeconds(token.value);
      if (token.unresolved || Number.isNaN(operand)) unknown = true;
      else seconds += operand;
    });
    // sleep $((60*30)) or sleep $(cmd): an arithmetic or command substitution gives a value the hook cannot read
    // (its operators: $( and the ( of the arithmetic, so the link is 'mixed')
    if (SUBSTITUTION_OPENERS.has((command.afterOperators || [])[0])) unknown = true;
  }
  words.forEach((word, index) => {
    const call = THREAD_SLEEP_CALL.exec(word);
    if (!call) return;
    const milliseconds = Number((call[1] || words[index + 1] || '').replace(/[()\s]/g, '') || Number.NaN);
    if (Number.isNaN(milliseconds) || (command.words[index] && command.words[index].unresolved)) unknown = true;
    else seconds += milliseconds / MILLISECONDS_PER_SECOND;
  });
  context.sleepSeconds = (context.sleepSeconds || 0) + (Number.isNaN(seconds) ? 0 : seconds);
  if (unknown || context.sleepSeconds > MAX_FOREGROUND_SLEEP_SECONDS) stop(FOREGROUND_WAIT_RULE, FOREGROUND_WAIT_USE);
}

// The redirect target with the variables the line set put in ("$W/out.txt" after W=/tmp/x), so a target in temp is
// judged by where it lands; the written text when a value stays unknown or the word splits into several.
function resolvedRedirectTarget(token, written, context) {
  if (!token || !token.refs || token.refs.length === 0) return written;
  const resolved = resolveWord(token, context, context.dialect);
  return !resolved.unresolved && resolved.fields.length === 1 ? resolved.value : written;
}

// The file [IO.File]::WriteAllText($path, ...) and its siblings write, with the variables the line set put in; the
// written text when a value stays unknown. null for any other word.
function dotNetWriteTarget(command, start, context) {
  // [void] [IO.File]::WriteAllText( 'x', ...): a cast word before the call, a space after its (
  let first = start;
  while (first + 1 < command.words.length && /^\[[\w.]+\]$/.test(command.words[first].value)) first++;
  let token = command.words[first];
  const next = command.words[first + 1];
  if (next && token.value.endsWith('(')) {
    const offset = token.value.length;
    token = { ...token, value: token.value + next.value, quoted: next.quoted, expansions: [...(token.expansions || []), ...(next.expansions || [])],
      refs: [...(token.refs || []), ...(next.refs || []).map(ref => ({ ...ref, offset: ref.offset + offset }))] };
  }
  const written = DOTNET_WRITE_WORD.exec(token.value);
  if (!written) return null;
  const resolved = resolveWord(token, context, context.dialect);
  const known = resolved.unresolved ? null : DOTNET_WRITE_WORD.exec(resolved.value);
  return (known || written)[2];
}

// A PowerShell command is checked as written (a command glued to an assignment split off: $p=git stash), then again
// with the literals of the group after it as its arguments, then with each computed list word of a Start-Process
// statement as the literals it holds (the first ask it finds, a computed word, keeps its reason), and with each method
// call in an argument as a computed word.
function analyzeCommand(command, runsAsScript, context, depth, dotSources = 0) {
  const powershell = context.dialect === 'powershell';
  const written = powershell ? withGluedAssignmentSplit(command) : command;
  analyzeCommandWords(written, runsAsScript, context, depth, dotSources);
  const grouped = powershell ? withGroupArguments(written) : written;
  if (grouped !== written) analyzeCommandWords(grouped, runsAsScript, context, depth, dotSources);
  const literal = powershell ? withLiteralListItems(grouped) : grouped;
  if (literal !== grouped) analyzeCommandWords(literal, runsAsScript, context, depth, dotSources);
  const computedCalls = powershell ? withComputedMethodCalls(written) : written;
  if (computedCalls !== written) analyzeCommandWords(computedCalls, runsAsScript, context, depth, dotSources);
}

// The command with each argument that calls a method (git 'stash'.Trim(), see the lexer's methodCall) as a computed
// word, so it asks as git $(...) does; the reading as written keeps its literal text for the other checks. The command
// itself when it has no such word.
function withComputedMethodCalls(command) {
  if (!command.words.some(token => token.methodCall)) return command;
  const words = command.words.map(token => (token.methodCall
    ? { type: 'word', value: COMPUTED_LIST_WORD, quoted: false, expansions: [], refs: [], braces: false } : token));
  return { ...command, words };
}

// $p=git stash, $p.x=git stash, $p =git stash: PowerShell runs the command glued to the assignment. The command with
// the target, the operator and the value's first word as words of their own; the command itself for any other one, or
// a value that is no command name (a quoted text, a number, a variable).
function withGluedAssignmentSplit(command) {
  const assignment = powershellAssignment(command.words);
  if (!assignment || !assignment.gluedValue) return command;
  const [first, ...rest] = assignment.valueTokens;
  if (first.quoted || !/^[A-Za-z_.\\/]/.test(first.value)) return command;
  const target = { ...command.words[0], value: `$${assignment.target}`, items: undefined };
  const operator = { type: 'word', value: assignment.operator, quoted: false, expansions: [], refs: [], braces: false };
  return { ...command, words: [target, operator, first, ...rest] };
}

// The command with each computed list word (see the lexer's closeList) as a list of the literals it holds, or left out
// when it holds none: Start-Process git -ArgumentList @((Get-Date), 'stash') is read as -ArgumentList 'stash' too.
// The command itself when it has no such word.
function withLiteralListItems(command) {
  if (!command.words.some(token => token.computedList)) return command;
  const words = command.words.flatMap(token => {
    if (!token.computedList) return [token];
    if (token.literalItems.length === 0) return [];
    return [{ type: 'word', value: token.literalItems.join(','), quoted: true, expansions: [], refs: [], braces: false,
      items: token.literalItems, literalList: true }];
  });
  return { ...command, words };
}

function analyzeCommandWords(command, runsAsScript, context, depth, dotSources) {
  stopWhenOutOfTime();
  // the command line's context: TEMP=x before bash -c gives the nested text a copy (withPrefixAssignments)
  const lineContext = context;
  const words = command.words.map(token => token.value);
  const wrapped = { text: null, dialect: null };
  const start = commandStart(words, wrapped, context.dialect);
  // first, so a write into another client's folder names that folder rather than the write
  const candidates = checkForeignRoots(command, words, start, wrapped, context);
  command.redirectTargets.forEach((target, index) => {
    if (isCmdNullDevice(target, context.dialect)) return;
    checkWriteTarget(resolvedRedirectTarget(command.redirectTokens[index], target, context), context.cwd, context.dialect);
  });
  checkInstalledGuards(candidates, command, context);
  checkSwitchSettingsWrites(candidates, command, context);
  checkFoldersHoldingRoots(candidates, context);
  // < .env feeds the secret to any command; so does xargs -a .env
  const inputFiles = [...command.inputs, ...xargsArgFiles(words.slice(0, start))];
  const secretInput = inputFiles.find(file => secretDirectories(context).some(folder => isSecretFile(file, folder)));
  if (secretInput !== undefined) {
    secretReadBlocked(secretInput, secretDirectories(context).find(folder => isSecretFile(secretInput, folder)));
  }
  // [Diagnostics.Process]::Start('git', 'push') and [scriptblock]::Create('git push') run their text as commands
  const dotNetRun = context.dialect === 'powershell' ? dotNetRunText(command, context) : null;
  if (dotNetRun && dotNetRun.computed) stopComputedText(dotNetRun.form);
  if (dotNetRun && dotNetRun.unknownProcess && !context.confirmation) {
    context.confirmation = `${dotNetRun.form} (it starts a process the hook cannot see; the command may need confirmation)`;
  }
  // [IO.File]::WriteAllText('core/x.txt', ...) writes a file as Set-Content does
  const dotNetTarget = context.dialect === 'powershell' && start < words.length ? dotNetWriteTarget(command, start, context) : null;
  if (dotNetTarget !== null) checkWriteTarget(dotNetTarget, context.cwd, context.dialect);
  if (dotNetRun) withOwnKnownValues(context, () => analyzeText(dotNetRun.text, context, depth + 1, 'powershell'));
  // New-Object System.Diagnostics.ProcessStartInfo 'git','push': the program and arguments Process.Start runs
  const startInfo = context.dialect === 'powershell' ? processStartInfoText(words) : null;
  if (startInfo) withOwnKnownValues(context, () => analyzeText(startInfo, context, depth + 1, 'powershell'));
  checkSleepWords(command, words, start, context);
  if (start < words.length) {
    const name = commandName(words[start]);
    // alias g=git earlier in the text: g push runs git push
    if (context.dialect === 'posix' && context.shellAliases && context.shellAliases.has(words[start])
      && !command.words[start].quoted) {
      analyzeShellAlias(words[start], words.slice(start + 1), context, depth);
    }
    if (name === 'alias' && context.dialect === 'posix') recordShellAliases(command.words.slice(start + 1), context);
    // PowerShell's dot-source operator runs the command after it, as & does: . git stash
    if (name === '.' && context.dialect === 'powershell' && start + 1 < words.length) {
      // fail closed: a long run of dots would recurse until the stack overflows
      if (dotSources >= MAX_NESTING) stop(`the command chains more than ${MAX_NESTING} dot-source operators`, 'run the inner command directly');
      const dotSourced = { ...command, words: command.words.slice(start + 1), redirectTargets: [], redirectTokens: [], inputs: [], heredocs: [],
        hereStrings: [] };
      analyzeCommand(dotSourced, runsAsScript, context, depth, dotSources + 1);
      return;
    }
    const args = words.slice(start + 1);
    // fd's names go to a command that reads them (| xargs cat, $(fd ...)): checkSearchRoots keeps home closed then
    context.fdNamesHandedOn = name === 'fd' && Boolean(context.outputHandedOn || SUBSTITUTION_OPENERS.has(command.before)
      || followNamesPipe(command, context).reachesPathUser);
    checkCommand(name, args, context, command.words.slice(start + 1), Boolean(command.xargsInputUnknown),
      words.slice(0, start));
    checkSecretNamesHandedOn(command, name, args, words, start, context);
    checkInterpreterSecretReads(name, args, command, context);
    if (name === 'rg') checkSecretFilesSearched(command, args, context);
    // computed names and words hide what runs ($g push, git $c, git $('push')); an alias renames an ask command.
    // PowerShell runs a computed name only after & (checkComputedCalls reads the text for the other forms):
    // foreach ($r in $x) and if ($c -eq 'push') start with a variable and run nothing.
    const callsName = context.dialect !== 'powershell' || command.before === '&';
    if (!context.confirmation && callsName && isComputedWord(words[start], context.dialect)) {
      // named as checkComputedCalls names it (& $g), so the line's list holds the ask once
      const target = context.dialect === 'powershell' ? `& ${words[start]}` : words[start];
      context.confirmation = computedCommandReason(target, args) || unknownCommandWordsReason(command.words[start], args);
    }
    // xargs runs the command with words it reads from its input: unknown input makes them computed words
    const policyArgs = command.xargsInputUnknown ? [...args, XARGS_INPUT_WORD] : args;
    if (!context.confirmation) context.confirmation = computedPolicyWordReason(name, policyArgs, command.after, context.dialect);
    if (!context.confirmation) context.confirmation = computedArgReason(name, policyArgs, command.after, context.dialect, context);
    // (the words as the shell runs them: a for-loop variable over literal words is read; xargs input of file names is
    // not taken for options, as fd -e js | xargs rg foo)
    if (!context.confirmation) context.confirmation = computedOptionReason(name, args, command.after, context);
    // a value the hook reads for a variable or a $( ) only adds checks: the words as written keep their asks
    if (!context.confirmation && command.writtenWords) context.confirmation = writtenWordsReason(command, callsName, context);
    // IFS=$y; $x: the command name may split into any command and its words
    if (!context.confirmation && callsName && command.words[start].splitUnknown) {
      context.confirmation = `${words[start]} (split at an IFS the hook cannot read; the command may need confirmation)`;
    }
    // {git,x}{,{1..70}} push: the command and its first words come from a group checked by a sample only
    if (!context.confirmation && command.words[start].sampled) {
      context.confirmation = `${words[start]} (a {...} group with a number range makes the command; it may need confirmation)`;
    }
    if (!context.confirmation && context.dialect === 'powershell') context.confirmation = aliasReason(name, args);
    if (isBrowserTestRun(name, words.slice(start + 1))) checkBrowserProfile(words.slice(0, start), context);
    // TEMP=x TMP=y before bash -c, eval or heavy.mjs -- "<text>" also hold for the commands in that text
    context = withPrefixAssignments(words.slice(0, start), context);
    analyzeNestedShell(command, words, context, depth);
    // eval runs its arguments, and the output of any $( ) in them: heredocs there are scripts too. Text it gets from
    // a variable or a command ($x, "$(cmd)", $(cmd)) is unknown to the hook.
    if (name === 'eval') {
      // eval "$(ssh-agent -s)", eval $(opam env): the shell set-up a tool prints
      const isEvalText = token => !isEnvSetupWord(token, context);
      const textTokens = command.words.slice(start + 1).filter(isEvalText);
      const groupAfter = command.after === '$(' && !command.afterResolved
        && !(command.afterEnvSetup && !context.envSetupShadowed);
      if (textTokens.some(token => token.tooManyLoopValues)) stopTooManyLoopValues('eval');
      // cat x | xargs eval: eval runs the words xargs reads as shell text
      if (textTokens.some(token => token.unresolved) || groupAfter || command.xargsInputUnknown) stopComputedText('eval');
      const texts = wordTextVariants(textTokens);
      if (texts === null) stopTooManyLoopValues('eval');
      texts.forEach(text => analyzeText(text, context, depth + 1, 'posix', true));
      const written = writtenCommandWords(command, name, context.dialect);
      if (written) {
        const writtenText = written.slice(1).filter(isEvalText).map(token => token.value).join(' ');
        analyzeWrittenText(writtenText, texts[0], context, depth + 1, 'posix', true);
      }
    }
    // trap 'git push' EXIT runs its action as shell text when the signal comes, as eval does
    if (name === 'trap' && context.dialect === 'posix') {
      const action = command.words.slice(start + 1).find(token => !token.value.startsWith('-'));
      if (action && action.unresolved) stopComputedText('trap');
      if (action) analyzeText(action.value, context, depth + 1, 'posix');
    }
    if (name === 'sed') checkSedScripts(args, context, depth);
    if (AWK_COMMANDS.has(name)) checkAwkPrograms(args, context, depth);
    // PowerShell's eval: Invoke-Expression [-Command] "<text>"
    if (INVOKE_EXPRESSION_COMMANDS.has(name)) {
      const invokeText = tokens => tokens.filter(token => !isCommandParameter(token.value))
        .map(token => hereStringBody(token.value)).join(' ');
      const textTokens = command.words.slice(start + 1).filter(token => !isCommandParameter(token.value));
      if (textTokens.some(token => token.unresolved) || GROUP_OPENERS.has(command.after)) stopComputedText(name);
      const text = invokeText(textTokens);
      analyzeText(text, context, depth + 1, 'powershell');
      const written = writtenCommandWords(command, name, context.dialect);
      if (written) analyzeWrittenText(invokeText(written.slice(1)), text, context, depth + 1, 'powershell');
    }
  }
  if (wrapped.text !== null) withOwnKnownValues(context, () => analyzeText(wrapped.text, context, depth + 1, wrapped.dialect));
  if (wrapped.text !== null && command.writtenWords) {
    const writtenWrapped = { text: null, dialect: null };
    commandStart(command.writtenWords.map(token => token.value), writtenWrapped, context.dialect);
    if (writtenWrapped.text !== null) {
      analyzeWrittenText(writtenWrapped.text, wrapped.text, context, depth + 1, writtenWrapped.dialect);
    }
  }
  withOwnKnownValues(context, () => analyzeHeredocBodies(command, runsAsScript, context, depth));
  // an ask or function definition found through the copy (do bash -c 'git push', TEMP=x bash -c ...) holds for the
  // whole command line
  if (context !== lineContext) {
    lineContext.confirmation = lineContext.confirmation || context.confirmation;
    lineContext.definesFunction = lineContext.definesFunction || context.definesFunction;
  }
}

// The quoted literals of a PowerShell group's words ('.env', @('a', 'b') as a, b), as tokens; null when the group holds
// a word that is no literal (a command, a variable) and `onlyLiterals` asks for none.
function groupLiteralTokens(group, onlyLiterals = false) {
  const tokens = [];
  for (const token of groupStatements(group).flatMap(statement => statement.words)) {
    const isComma = /^,+$/.test(token.value);
    if (!token.quoted && !isComma) {
      if (onlyLiterals) return null;
      continue;
    }
    const parts = listItemsOf(token) || powershellIdParts(token.value);
    // each item a word of its own: the list's items stay with the list (copied into every item, a long list costs
    // its square in the later checks)
    tokens.push(...parts.filter(Boolean).map(part => ({ ...token, value: part, items: undefined, literalList: undefined })));
  }
  return tokens;
}

// The commands of a PowerShell group, from its first one (`group`, after the openers before it) to the ) that closes
// it: every statement (@('x'; Get-Date; '.env')) and those of the groups in it.
function groupStatements(group) {
  const statements = [];
  let depth = (group.beforeRawOperators || []).filter(operator => GROUP_OPENERS.has(operator)).length;
  for (let current = group; current && depth > 0; current = current.next) {
    statements.push(current);
    for (const operator of current.afterRawOperators || []) {
      if (GROUP_OPENERS.has(operator)) depth++;
      else if (operator === ')') depth--;
      if (depth === 0) break;
    }
  }
  return statements;
}

// PowerShell: a ( ), $( ) or @( ) right after a command's words is one of its arguments. Its quoted literals are
// handed to the command as words, so the path, secret, write and argument checks read them (Get-Content ('.env'),
// Set-Content ('x.txt') y, Start-Process git -ArgumentList (@('stash'))); and Start-Process (Get-Command git).Source
// -ArgumentList 'stash' runs the program the Get-Command names, with the words after .Source.
// The literals of a group that runs a command or computes (Join-Path $env:TEMP 'x.txt', 'x' -replace 'a', 'b') are
// its words, not its value: marked `fromGroup`, they are read as paths and secrets but not as files written, names
// or ask words (checkCommand). An assignment ($ids = (Get-Process).Id) gets none: no command takes them.
// A Start-Process list the lexer made one computed word (closeList) hands on the quoted literals in it the same way.
function withGroupArguments(command) {
  const listLiterals = command.words.flatMap(token => token.groupLiterals || []);
  const withListLiterals = listLiterals.length === 0 ? command : { ...command, words: [...command.words, ...listLiterals] };
  const group = command.next;
  if (!group || group.previous !== command || !isArgumentGroup(group)) return withListLiterals;
  const assignment = powershellAssignment(command.words);
  if (assignment && assignment.valueTokens.length === 0) return withListLiterals;
  const computes = groupLiteralTokens(group, true) === null;
  const extra = [...listLiterals, ...groupLiteralTokens(group).map(token => (computes ? { ...token, fromGroup: true } : token))];
  const startsProcess = command.words.some(token => START_PROCESS_COMMANDS.has(commandName(token.value)));
  const lookup = group.words.map(token => token.value);
  const memberRead = group.next && group.next.previous === group && (group.next.words[0]?.value || '').startsWith('.');
  if (startsProcess && memberRead && /^(?:get-command|gcm)$/i.test(lookup[0] || '')) {
    const program = group.words.slice(1).find(token => !token.value.startsWith('-'));
    if (program) extra.push(program, ...group.next.words.slice(1));
  }
  return extra.length === 0 ? command : { ...command, words: [...command.words, ...extra] };
}

// A word that is one $( ) printing shell set-up ("$(ssh-agent -s)", "$(mise activate bash)"), from a tool the line
// does not define itself.
function isEnvSetupWord(token, context) {
  if (context.envSetupShadowed) return false;
  const refs = token.refs || [];
  if (refs.length !== 1 || refs[0].kind !== 'substitution') return false;
  return refs[0].offset === 0 && refs[0].length === token.value.length && ENV_SETUP_BODY.test(refs[0].body.trim());
}

// -C, -Co, ..., -Command: the parameter of Invoke-Expression that holds the text
function isCommandParameter(word) {
  const parameter = word.toLowerCase();
  return parameter.length >= 2 && '-command'.startsWith(parameter);
}

function commandNameOf(command, dialect) {
  const words = command.words.map(token => token.value);
  return commandName(words[commandStart(words, null, dialect)] || '');
}

// The dialect of a shell that runs its script from stdin (so piped text is executed); null when it does not.
// A posix shell reads stdin with -s, a /dev/stdin script, or no -c flag and no script file; source and . with a
// /dev/stdin script; cmd without /c or /k; pwsh/powershell without command text or a script file; wsl alone.
function readsStdinAsScript(command, dialect) {
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, dialect);
  const name = commandName(words[start] || '');
  const rest = words.slice(start + 1);
  if (POSIX_SHELLS.has(name)) {
    const script = posixShellScript(name, rest);
    if (script.commandFlag) return null;
    const readsStdin = script.readsStdin || script.operand < 0 || STDIN_SCRIPT_PATHS.has(rest[script.operand]);
    return readsStdin ? 'posix' : null;
  }
  if (dialect === 'posix' && (name === 'source' || name === '.')) return STDIN_SCRIPT_PATHS.has(rest[0]) ? 'posix' : null;
  if (name === 'cmd') return rest.some(word => CMD_TEXT_FLAG.test(word)) ? null : 'cmd';
  if (name === 'pwsh' || name === 'powershell') return powershellReadsStdin(rest) ? 'powershell' : null;
  // wsl with no command runs the distribution's shell, which reads stdin (wsl bash, wsl -e bash: bash is the name)
  if (start >= words.length && words.some(word => commandName(word) === 'wsl')) return 'posix';
  return null;
}

// pwsh/powershell run standard input as their script unless they get command text (-Command <text>, -EncodedCommand,
// -CommandWithArgs, powershell's bare words) or a script file (-File <file>, pwsh's first bare word); - and
// -Command - / -File - name standard input.
function powershellReadsStdin(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = powershellSwitch(args[index]);
    if (arg === '-') return true;
    const flag = powershellCommandFlag(arg);
    if (flag === 'encoded') return false;
    if (flag || psParameterPrefix(arg, WINDOWS_POWERSHELL_FILE_PARAM)) return args[index + 1] === '-';
    if (!arg.startsWith('-')) return false;
    // -ExecutionPolicy:Bypass holds its value
    const takesValue = PWSH_VALUE_PARAMS.some(param => psParameterPrefix(arg, param));
    if (takesValue && !arg.includes(':')) index++;
  }
  return true;
}

// A backslash escape other than \n, \t and \r: echo -e and printf print another character for it.
const UNREAD_ESCAPE = /\\[^ntr]/;

// \n, \t and \r in a producer's literal text (printf 'git reset --hard\n') become the characters a shell would see.
function applyTextEscapes(text) {
  return text.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '');
}

// The literal text a producer feeds down a pipe: a lone quoted string, or echo/printf/Write-Output arguments.
// Null when the producer is anything else (cat, curl, a variable), whose output the hook cannot see, or when a word
// holds a value the hook cannot read (echo "git reset $mode"; PowerShell keeps a first word such as "$cmd" as written).
function producerScriptText(command, dialect) {
  if (command.words.some(token => token.unresolved)) return null;
  const first = command.words[0];
  if (dialect === 'powershell' && first && (first.refs || []).length > 0) return null;
  if (command.words.length === 1 && first.quoted) return applyTextEscapes(first.value);
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, dialect);
  return producerText(commandName(words[start] || ''), words.slice(start + 1));
}

// The text Invoke-Expression gets from one producer: a lone string or here-string as its text, else as for a shell.
function invokeProducerText(command, dialect) {
  const lone = command.words.length === 1 && command.words[0].quoted;
  if (lone && !command.words[0].unresolved && (command.words[0].refs || []).length === 0) return hereStringBody(command.words[0].value);
  return producerScriptText(command, dialect);
}

// For each command, the left side of the pipe whose output it reads, or null: { start, end } (the indices of that
// command, or of every command of a ( ) or { } group before the |), with `argument` when the group is an argument of
// a command before it (echo $(cat f) | bash), whose output the hook cannot put together. A command reads the pipe
// when a | links it to that side, also inside a group the pipe feeds (cat x | (bash), cat x | { true; bash; }).
function pipeProducers(commands) {
  const producers = new Array(commands.length).fill(null);
  commands.forEach((command, index) => {
    const operators = command.beforeOperators || [];
    if (index > 0 && commands[index - 1].afterOutputProcess && operators[operators.length - 1] === '$(') {
      producers[index] = outputProcessProducer(commands, index - 1);
      return;
    }
    const pipeAt = operators.findLastIndex(operator => PIPE_OPERATORS.has(operator));
    if (pipeAt < 0 || index === 0) return;
    const producer = pipeLeftSide(commands, index, operators.slice(0, pipeAt));
    const opens = operators.slice(pipeAt + 1).filter(operator => GROUP_OPEN_OPERATORS.has(operator)).length;
    pipeFedGroup(commands, index, opens).forEach(fed => {
      producers[fed] = producer;
    });
  });
  return producers;
}

// The left side that feeds the first command of a >( ) group: the command with the >( ) (cat x > >(bash)), or for tee
// the left side of its own pipe (cat x | tee >(bash)), which tee copies into the group.
function outputProcessProducer(commands, writerIndex) {
  const writer = commands[writerIndex];
  const words = writer.words.map(token => token.value);
  const pipeAt = (writer.beforeOperators || []).findLastIndex(operator => PIPE_OPERATORS.has(operator));
  const isTee = commandName(words[commandStart(words, null, 'posix')] || '') === 'tee';
  if (!isTee || pipeAt < 0 || writerIndex === 0) return { start: writerIndex, end: writerIndex, argument: false };
  return pipeLeftSide(commands, writerIndex, writer.beforeOperators.slice(0, pipeAt));
}

// The commands before a | that feed it: the command right before, or the ( ) or { } group the operators before the |
// close (`closing`).
function pipeLeftSide(commands, index, closing) {
  let depth = 0;
  for (let position = closing.length - 1; position >= 0; position--) {
    if (GROUP_CLOSE_OPERATORS.has(closing[position])) depth++;
    if (GROUP_OPEN_OPERATORS.has(closing[position]) && depth > 0) depth--;
  }
  if (depth === 0) return { start: index - 1, end: index - 1, argument: false };
  for (let start = index - 1; start >= 0; start--) {
    const operators = commands[start].beforeOperators || [];
    for (let position = operators.length - 1; position >= 0; position--) {
      if (GROUP_CLOSE_OPERATORS.has(operators[position])) depth++;
      if (GROUP_OPEN_OPERATORS.has(operators[position])) depth--;
      if (depth > 0) continue;
      // a separator (;, &&, a line break, |) or nothing before the opening: the group stands alone; else it is an
      // argument of the command before it
      const before = operators.slice(0, position);
      const standsAlone = (start === 0 && before.length === 0)
        || before.some(operator => !GROUP_OPEN_OPERATORS.has(operator) && !GROUP_CLOSE_OPERATORS.has(operator));
      return { start, end: index - 1, argument: !standsAlone };
    }
  }
  return { start: 0, end: index - 1, argument: true };
}

// The change one command makes to the depth of if/for/while/until/select/case blocks: +1 for a statement that opens one
// (after a do, then or else, a ! or time too), -1 for fi, done or esac.
function blockDepthChange(command) {
  const words = command.words.map(token => token.value);
  const first = words.findIndex(word => !BLOCK_PREFIX_WORDS.has(word));
  if (first < 0) return 0;
  if (BLOCK_OPENER_WORDS.has(words[first])) return 1;
  return BLOCK_CLOSERS.has(words[first]) ? -1 : 0;
}

// The commands that read a pipe's output: the command after the |, and with `opens` ( or { right after the |, every
// command of that group that no pipe of its own feeds; when that command opens a while, until, for, select, if or
// case statement, every command up to its done, fi or esac that no pipe of its own feeds (a shell in the loop reads
// the loop's input).
function pipeFedGroup(commands, index, opens) {
  const fed = [index];
  if (opens === 0) {
    let blockDepth = blockDepthChange(commands[index]);
    for (let at = index + 1; blockDepth > 0 && at < commands.length; at++) {
      const ownPipe = (commands[at].beforeOperators || []).some(operator => PIPE_OPERATORS.has(operator));
      if (!ownPipe) fed.push(at);
      blockDepth += blockDepthChange(commands[at]);
    }
    return fed;
  }
  let depth = opens;
  for (let at = index; depth > 0 && at < commands.length; at++) {
    const ownPipe = (commands[at].beforeOperators || []).some(operator => PIPE_OPERATORS.has(operator));
    if (at > index && !ownPipe) fed.push(at);
    for (const operator of commands[at].afterOperators || []) {
      if (GROUP_OPEN_OPERATORS.has(operator)) depth++;
      if (GROUP_CLOSE_OPERATORS.has(operator)) depth--;
      if (depth === 0) break;
    }
  }
  return fed;
}

// The literal text the left side of a pipe prints, one command's after another's; null when any part of it cannot
// be read. `readOne` reads one producer.
function pipedText(commands, producer, dialect, readOne = producerScriptText) {
  if (producer.argument) return null;
  const texts = [];
  for (let index = producer.start; index <= producer.end; index++) {
    const text = readOne(commands[index], dialect);
    if (text === null) return null;
    texts.push(text);
  }
  return texts.join('\n');
}

// echo 'git stash' | bash, printf '...' | sh, '...' | pwsh -Command - : analyse the producer's literal text as the
// shell's script; when the producer's output cannot be read (cat, curl, a variable), block instead.
function checkTextPipedToShell(commands, index, producer, context, depth) {
  if (!producer) return;
  const consumerDialect = readsStdinAsScript(commands[index], context.dialect);
  if (!consumerDialect) return;
  const text = pipedText(commands, producer, context.dialect);
  if (text !== null) analyzeText(text, context, depth + 1, consumerDialect);
  else stop('a shell runs text piped into it that the hook cannot see', 'run the command directly, not piped into a shell');
}

// bash <(curl ...), source <(cat x), . <(echo ...): a POSIX shell with no -c, -s or script word, and source or . with
// no file word, run what the <( ) right after them prints as their script. Its literal text is checked as that
// script, a tool's shell set-up (source <(mise activate bash)) runs as eval "$(mise activate bash)" does, and any
// other output is refused. The group's commands, from the one after the command to the one `processScriptGroup`
// returns, are read once their own turn has checked them (a heredoc there is checked as script first).
function processScriptGroup(commands, index, dialect) {
  const command = commands[index];
  if (dialect !== 'posix' || !command.afterInputProcess || command.after !== '$(' || index + 1 >= commands.length) return null;
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, 'posix');
  const name = commandName(words[start] || '');
  const rest = words.slice(start + 1);
  const shellScript = POSIX_SHELLS.has(name) ? posixShellScript(name, rest) : null;
  const runsGroup = shellScript ? !shellScript.commandFlag && !shellScript.readsStdin && shellScript.operand < 0
    : (name === 'source' || name === '.') && rest.length === 0;
  return runsGroup ? { start: index + 1, end: groupEndIndex(commands, index + 1) } : null;
}

// The check of processScriptGroup's group as the script it is.
function checkProcessScriptGroup(commands, group, context, depth) {
  const firstWords = commands[group.start].words.map(token => token.value);
  if (group.end === group.start && !context.envSetupShadowed && ENV_SETUP_BODY.test(firstWords.join(' '))) return;
  const texts = [];
  for (let at = group.start; at <= group.end; at++) {
    // source <(cat <<'EOF' ... EOF): the heredoc was checked as the script in its command's own turn
    if (printsOnlyHeredocs(commands[at])) continue;
    const text = producerScriptText(commands[at], 'posix');
    if (text === null) stop('a shell runs text from a <( ) the hook cannot see', 'run the command directly');
    texts.push(text);
  }
  analyzeText(texts.join('\n'), context, depth + 1, 'posix');
}

// cat <<'EOF' ... EOF: a bare cat that prints only its heredocs.
function printsOnlyHeredocs(command) {
  const words = command.words.map(token => token.value);
  return words.length === 1 && words[0] === 'cat' && command.heredocs.length > 0 && command.inputs.length === 0
    && command.hereStrings.length === 0;
}

// The index of the last command of the ( ), $( ) or <( ) group that `first` opens.
function groupEndIndex(commands, first) {
  let depth = 1;
  for (let at = first; at < commands.length; at++) {
    for (const operator of commands[at].afterOperators || []) {
      if (GROUP_OPEN_OPERATORS.has(operator)) depth++;
      if (GROUP_CLOSE_OPERATORS.has(operator)) depth--;
      if (depth === 0) return at;
    }
  }
  return commands.length - 1;
}

// "<text>" | iex: the literal text before the pipe (a string, a here-string, Write-Output/echo text) is what
// Invoke-Expression runs; any other producer (a variable, Get-Content, a download) feeds it text the hook cannot read.
// A tool's PowerShell set-up (mise activate pwsh | Out-String | iex) runs as eval "$(mise activate bash)" does.
function analyzeTextPipedToInvokeExpression(commands, index, producers, context, depth) {
  const producer = producers[index];
  if (!producer) return;
  const name = commandNameOf(commands[index], context.dialect);
  if (!INVOKE_EXPRESSION_COMMANDS.has(name)) return;
  if (pipesPowershellSetup(commands, producers, producer, context)) return;
  const text = pipedText(commands, producer, context.dialect, invokeProducerText);
  if (text === null) stopComputedText(name);
  analyzeText(text, context, depth + 1, 'powershell');
}

// mise activate pwsh | Out-String | iex, (& fnm env --shell powershell) | iex: the left side of the pipe is one
// command printing a tool's PowerShell set-up (through Out-String or not), from a tool the line does not define itself.
function pipesPowershellSetup(commands, producers, producer, context) {
  const single = side => Boolean(side) && !side.argument && side.start === side.end;
  if (context.envSetupShadowed || !single(producer)) return false;
  let setup = commands[producer.start];
  const outString = setup.words.map(token => token.value);
  if (outString.length === 1 && commandName(outString[0]) === 'out-string') {
    const before = producers[producer.start];
    if (!single(before)) return false;
    setup = commands[before.start];
  }
  if (setup.words.some(token => token.unresolved || token.quoted)) return false;
  const words = setup.words.map(token => token.value);
  const start = commandStart(words, null, 'powershell');
  const printsPowershell = words.slice(start + 1).some(word => POWERSHELL_SHELL_WORDS.has(word.toLowerCase()));
  return printsPowershell && ENV_SETUP_BODY.test(words.slice(start).join(' '));
}

// xargs <command> runs the command with the words it reads from its input: the literal text an echo or printf pipes
// into it is appended to the words (or put in for the -I string); an input the hook cannot read is marked
// (xargsInputUnknown), so a policy word it may supply makes the command ask.
function withXargsInput(command, commands, index, dialect) {
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, dialect);
  const xargsIndex = words.slice(0, start).findIndex(word => commandName(word) === 'xargs');
  if (xargsIndex < 0 || start >= words.length) return command;
  const flags = words.slice(xargsIndex + 1, start);
  const readsFile = flags.some(flag => /^(?:-a|--arg-file)/.test(flag));
  const producer = index > 0 && continuesPipeline(command) && !readsFile ? commands[index - 1] : null;
  const text = producer ? producerScriptText(producer, dialect) : null;
  const replace = xargsReplaceString(flags);
  if (text === null) return { ...withUnknownXargsInput(command, start, replace), xargsInputUnknown: true };
  const input = text.trim();
  if (replace !== null) {
    return { ...command, words: command.words.map((token, position) => (position <= start ? token
      : { ...token, value: token.value.split(replace).join(input) })) };
  }
  const added = input.split(/\s+/).filter(Boolean).map(value => ({ type: 'word', value, quoted: false, expansions: [], refs: [],
    braces: false }));
  return { ...command, words: [...command.words, ...added] };
}

// xargs -I{} with an input the hook cannot read: a word that is only the -I string becomes a computed word (sh -c {},
// git {}, node {}), and the string inside a longer word becomes a variable the hook cannot read
// (bash -c 'echo {}' reads as echo "$XARGS_INPUT").
function withUnknownXargsInput(command, start, replace) {
  if (replace === null || replace === '') return command;
  const words = command.words.map((token, position) => {
    if (position <= start || !token.value.includes(replace)) return token;
    if (token.value === replace) return { ...token, value: XARGS_INPUT_WORD, quoted: false, refs: [], unresolved: true };
    return { ...token, value: token.value.split(replace).join('"$XARGS_INPUT"'), refs: [] };
  });
  return { ...command, words };
}

// The string xargs replaces with each input line: -I X, -IX, -i, -iX, --replace[=X]; null without one.
function xargsReplaceString(flags) {
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === '-I') return flags[index + 1] ?? null;
    const glued = /^-[Ii](.+)$/.exec(flag) || /^--replace=(.+)$/.exec(flag);
    if (glued) return glued[1];
    if (flag === '-i' || flag === '--replace') return '{}';
  }
  return null;
}

// The files xargs reads its words from (-a X, -aX, --arg-file X, --arg-file=X) among the words before the command
// it runs; [] without xargs.
function xargsArgFiles(prefixWords) {
  const xargsIndex = prefixWords.findIndex(word => commandName(word) === 'xargs');
  if (xargsIndex < 0) return [];
  const files = [];
  for (let index = xargsIndex + 1; index < prefixWords.length; index++) {
    const flag = prefixWords[index];
    if (flag === '-a' || flag === '--arg-file') files.push(prefixWords[++index]);
    const glued = /^-a(.+)$/.exec(flag) || /^--arg-file=(.+)$/.exec(flag);
    if (glued) files.push(glued[1]);
  }
  return files;
}

// A here-string word (@'…'@ or @"…"@, kept whole by the lexer) as the text inside it, so Invoke-Expression's text is
// checked as commands; any other word is returned as it is.
function hereStringBody(word) {
  const match = /^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n?\1@$/.exec(word);
  return match ? match[2] : word;
}

// A process listing through CIM, WMI or .NET: Get-CimInstance Win32_Process (any filter, by name or command line),
// wmic process, [Diagnostics.Process]::GetProcessesByName('node') or ::GetProcesses().
function listsProcessesByQuery(name, args) {
  if (CIM_QUERY_COMMANDS.has(name) && args.some(arg => PROCESS_CLASS.test(arg))) return true;
  if (name === 'wmic' && args.some(arg => arg.toLowerCase() === 'process')) return true;
  return PROCESS_LIST_CALL.test(name) || args.some(arg => PROCESS_LIST_CALL.test(arg));
}

// pgrep, pidof, ps and tasklist pick processes by name or list them all, and so do the CIM, WMI and .NET listings;
// Get-Process too, unless it picks them by -Id or -InputObject.
function looksUpProcessesByName(name, args, dialect) {
  if (GET_PROCESS_COMMANDS.has(name) || (name === 'ps' && dialect === 'powershell')) return !args.some(takesProcessValue);
  return PROCESS_LOOKUP_COMMANDS.has(name) || listsProcessesByQuery(name, args);
}

function continuesPipeline(command) {
  return command.before === '|' || command.before === '|&';
}

// True when the operators before a command end in a | (line breaks after it do not count) that stands after the last
// ) or } among them: the pipeline goes on after a script block or group (Get-Process | Where-Object { ... } | Stop-Process).
function pipeFollowsLastClose(operators) {
  const lastClose = operators.findLastIndex(operator => GROUP_CLOSE_OPERATORS.has(operator));
  const afterClose = operators.slice(lastClose + 1).filter(operator => operator !== '\n');
  return PIPE_OPERATORS.has(afterClose.at(-1));
}

// True when a command enumerates processes by name: pgrep/pidof and the CIM, WMI and .NET listings always,
// Get-Process/ps (PowerShell) only with a name. A bare ps, tasklist or Get-Process (no name) and a lookup by -Id are
// not by-name lookups (but a bash ps or tasklist filtered by name is: checkStopsByLookup).
function isByNameLookup(name, args, dialect) {
  if (name === 'pgrep' || name === 'pidof') return true;
  if (GET_PROCESS_COMMANDS.has(name) || (name === 'ps' && dialect === 'powershell')) return hasProcessName(args);
  return listsProcessesByQuery(name, args);
}

// A bash ps or tasklist listing (PowerShell's ps is Get-Process), whose lines a filter or a $( ) hands on.
function isProcessListing(name, dialect) {
  return name === 'tasklist' || (name === 'ps' && dialect !== 'powershell');
}

// The words a PowerShell foreach statement loops over: foreach ($p in Get-Process node) gives Get-Process node.
function foreachSourceWords(command, previous, dialect) {
  const words = command.words.map(token => token.value);
  const opensForeach = dialect === 'powershell' && command.before === '(' && previous
    && previous.words.length === 1 && previous.words[0].value.toLowerCase() === 'foreach';
  return opensForeach && (words[1] || '').toLowerCase() === 'in' ? words.slice(2) : null;
}

// True when a word sets the variable `name` ($id = …, $id+=…, Set-Variable id, -OutVariable id, -ov:id) or a word
// right before it assigns ($id followed by =).
function setsVariable(words, index, name) {
  const word = words[index].toLowerCase();
  if (word === name || word.endsWith(`:${name}`)) return true;
  if (new RegExp(`^\\$${name}[-+*/%]?=`).test(word)) return true;
  return word === `$${name}` && /^[-+*/%]?=/.test(words[index + 1] || '');
}

// The loop variables of PowerShell foreach statements over numeric literals only (foreach ($id in 35912, 31240)
// gives id), so a Stop-Process -Id $id inside stops literal PIDs. A variable the line sets anywhere else (another
// foreach, $id = …, Set-Variable id, -OutVariable id) is not one.
function literalPidVariables(commands, dialect) {
  const variables = new Set();
  const headers = new Set();
  const computed = new Set();
  commands.forEach((command, index) => {
    const source = foreachSourceWords(command, commands[index - 1], dialect);
    const variable = /^\$(\w+)$/.exec(command.words[0]?.value || '');
    if (!source || !variable) return;
    headers.add(command);
    // no words after in: a ( ) or $( ) group gives the list
    if (source.length > 0 && source.every(word => word === ',' || NUMERIC_PIDS.test(word))) variables.add(variable[1].toLowerCase());
    else computed.add(variable[1].toLowerCase());
  });
  // another foreach over a lookup reuses the name: it is no literal PID any more
  for (const name of computed) variables.delete(name);
  for (const name of [...variables]) {
    const setElsewhere = commands.some(command => {
      const words = command.words.map(token => token.value);
      const from = headers.has(command) ? 1 : 0;
      return words.some((word, index) => index >= from && setsVariable(words, index, name));
    });
    if (setElsewhere) variables.delete(name);
  }
  return variables;
}

// taskkill's /PID values are not plainly safe: one is no number, or a $( ) or ( ) group gives them
// (taskkill /PID (Get-Process node).Id), unless that group reads a file.
function isUnsafeTaskkill(command, commands, index, args, dialect) {
  if (command.after === '$(' || command.after === '(') return !readsFileGroup(commands, index, dialect);
  const pids = args.filter((arg, argIndex) => argIndex > 0 && TASKKILL_PID_FLAGS.has(args[argIndex - 1].toLowerCase()));
  return pids.some(pid => !NUMERIC_PIDS.test(pid));
}

// True when a Get-Process/Stop-Process argument list names a process: a positional, or -Name/-ProcessName;
// -Id and -InputObject (and their values) do not name one.
function hasProcessName(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('-') || arg.length === 1) return true;
    if (namesProcessParameter(arg)) return true;
    if (takesProcessValue(arg)) index++;
  }
  return false;
}

// True when the group the stop command reads ($( ) or ( ) right after it) is a file read (cat/Get-Content of a .pid),
// which is a safe source of PIDs; the group's first command is the next command in the list.
function readsFileGroup(commands, index, dialect) {
  const inner = commands[index + 1];
  if (!inner) return false;
  const words = inner.words.map(token => token.value);
  return FILE_READ_COMMANDS.has(commandName(words[commandStart(words, null, dialect)] || ''));
}

// True when a command kills processes with PIDs that are not plainly safe (not only numeric literals or a file read):
// a variable, a .Kill() method, a ForEach-Object Kill, a stop reading a lookup group, or a bare piped stop. The loop
// variable of a foreach over literal PIDs counts as a literal (literalPids).
function isUnsafeKill(command, commands, index, dialect, literalPids = new Set()) {
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, dialect);
  const name = commandName(words[start] || '');
  const args = words.slice(start + 1);
  if (words.some(word => KILL_METHOD.test(word))) return true;
  if (FOREACH_COMMANDS.has(name) && args.some(arg => /^(?:kill|terminate)$/i.test(arg))) return true;
  if (CIM_METHOD_COMMANDS.has(name) && args.some(arg => arg.toLowerCase() === 'terminate')) return true;
  if (name === 'taskkill') return isUnsafeTaskkill(command, commands, index, args, dialect);
  if (!STOP_PROCESS_COMMANDS.has(name)) return false;
  if (command.after === '$(' || command.after === '(') return !readsFileGroup(commands, index, dialect);
  const targets = stopTargets(args, name !== 'kill' || dialect === 'powershell');
  const isLiteral = target => NUMERIC_PIDS.test(target)
    || (target.startsWith('$') && literalPids.has(target.slice(1).toLowerCase()));
  return targets.length === 0 || targets.some(target => !isLiteral(target));
}

// The number of open PowerShell @{ } hashtables after a command's words: a word that starts with @{ opens one, and
// its braces and the later unquoted words with braces balance it (the tokenizer keeps @{ and a } after a block as words).
function hashtableDepthAfter(tokens, depth, dialect) {
  if (dialect !== 'powershell') return 0;
  let open = depth;
  // a word that starts with @{ counts although it holds a quoted value (@{n='x'): its braces are the hashtable's
  tokens.filter(token => !token.quoted || token.value.startsWith('@{')).forEach(token => {
    if (open === 0 && !token.value.startsWith('@{')) return;
    const opens = token.value.split('{').length - 1;
    const closes = token.value.split('}').length - 1;
    open = Math.max(0, open + opens - closes);
  });
  return open;
}

// A kill fed by a process lookup stops processes by name. Two shapes block:
// a pipeline lookup reaching a stop (pgrep node | xargs kill, Get-Process node | Stop-Process, also inside the script
// block of a ForEach-Object or Where-Object it reaches), and a by-name lookup co-occurring with an unsafe kill
// (kill $(pgrep node), $p = Get-Process node; $p.Kill(), pids=$(pgrep node); kill $pids, foreach ($p in Get-Process
// node) { $p.Kill() }). A bash ps or tasklist counts as by name once a filter picks its lines (ps -W | grep node) or a
// $( ) hands them on. A kill whose PIDs are literals or a file read, and a bare listing without a name, do not count.
function checkStopsByLookup(commands, dialect) {
  let pipelineLooksUp = false;
  // how many PowerShell @{ } hashtables are open: the ; inside one (Select-Object @{ n='x'; e={ $_.Id } }) separates
  // its keys, not statements, so it does not end the pipeline
  let hashtableDepth = 0;
  // one entry per open ( { or $( : what pipelineLooksUp was before it, and whether it is the script block of a
  // ForEach-Object/Where-Object (its pipeline is the one before it)
  const openGroups = [];
  // a script block leaves the pipeline as it was before it; a group that feeds a pipe is one link of it
  const closeGroup = group => {
    pipelineLooksUp = group.isItemBlock ? group.lookedUp : group.lookedUp || pipelineLooksUp;
  };
  // a process listing filtered by a Where-Object-like command in the pipeline being read
  let filteredPipeline = false;
  let byNameLookup = false;
  let unsafeKill = false;
  let previous = null;
  let previousName = null;
  const literalPids = literalPidVariables(commands, dialect);
  commands.forEach((command, index) => {
    const allWords = command.words.map(token => token.value);
    const words = foreachSourceWords(command, previous, dialect) || allWords;
    const start = commandStart(words, null, dialect);
    const name = commandName(words[start] || '');
    const args = words.slice(start + 1);
    const callsKillMethod = allWords.some(word => KILL_METHOD.test(word));
    const operators = command.beforeOperators || [];
    const opensItemBlock = operators[0] === '{' && (FOREACH_COMMANDS.has(previousName) || PROCESS_FILTER_COMMANDS.has(previousName));
    const pipelineGoesOn = pipeFollowsLastClose(operators);
    const insideHashtable = hashtableDepth > 0;
    hashtableDepth = hashtableDepthAfter(command.words, hashtableDepth, dialect);
    operators.forEach((operator, operatorIndex) => {
      if (GROUP_OPEN_OPERATORS.has(operator)) {
        const isItemBlock = opensItemBlock && operatorIndex === 0;
        openGroups.push({ operator, lookedUp: pipelineLooksUp, isItemBlock });
        if (!isItemBlock) pipelineLooksUp = false;
        return;
      }
      // a close that does not match the group on top is one the tokenizer split out of a word (@(1).Count): ignored
      const top = openGroups.at(-1);
      if (!GROUP_CLOSE_OPERATORS.has(operator) || !top || (operator === '}') !== (top.operator === '{')) return;
      closeGroup(openGroups.pop());
    });
    if (!pipelineGoesOn && !insideHashtable && !(opensItemBlock && operators.length === 1)) {
      pipelineLooksUp = false;
      filteredPipeline = false;
    }
    const stops = STOP_PROCESS_COMMANDS.has(name) || name === 'taskkill' || CIM_METHOD_COMMANDS.has(name) || callsKillMethod;
    if ((pipelineLooksUp || filteredPipeline) && stops) stopByNameBlocked();
    const filtersListing = continuesPipeline(command) && PROCESS_FILTER_COMMANDS.has(name)
      && isProcessListing(previousName, dialect);
    // PowerShell: Get-Process | Where-Object { ... } filters the listing by a property, which is how Stop-Process -Id
    // (Get-Process | Where-Object { $_.Name -eq 'node' }).Id picks its PIDs. The filtered listing is handed on from a ( ),
    // $( ) or @( ) that is open (( ).Id, $ids = ( ... )); one filtered in a statement of its own only reaches a stop
    // that the same pipeline goes on to
    const filtersProcesses = dialect === 'powershell' && pipelineLooksUp && continuesPipeline(command) && PROCESS_FILTER_COMMANDS.has(name);
    const insideListGroup = openGroups.some(group => group.operator !== '{');
    const filtersLookup = filtersProcesses && insideListGroup;
    if (filtersProcesses && !insideListGroup) filteredPipeline = true;
    const handsOn = command.before === '$(' || (dialect === 'powershell' && (command.before === '(' || command.before === '@('));
    const listingHandedOn = isProcessListing(name, dialect) && handsOn;
    if (looksUpProcessesByName(name, args, dialect)) pipelineLooksUp = true;
    if (isByNameLookup(name, args, dialect) || filtersListing || filtersLookup || listingHandedOn) byNameLookup = true;
    if (isUnsafeKill(command, commands, index, dialect, literalPids)) unsafeKill = true;
    // a } the tokenizer left as a word (after @(1).Count) still closes the script block; a quoted '}' is text, and a
    // } that closes a hashtable is not a block's
    const lastToken = command.words.at(-1);
    if (lastToken && !lastToken.quoted && lastToken.value === '}' && !insideHashtable && openGroups.at(-1)?.operator === '{') closeGroup(openGroups.pop());
    previous = command;
    previousName = name;
  });
  if (byNameLookup && unsafeKill) stopByNameBlocked();
}

// Directory after the command: a path for `cd <dir>`, null when it is unknown, undefined when nothing changes.
// Only a plain `cd <dir>` is followed: any word before it (if, {, !, builtin, VAR=x, a wrapper) makes it unknown,
// and so does a shell function defined in the command line, or a relative target when it mentions CDPATH.
function directoryAfter(command, context) {
  const words = command.words.map(token => token.value);
  const start = commandStart(words, null, context.dialect);
  const name = commandName(words[start] || '');
  if (UNKNOWN_DIRECTORY_COMMANDS.has(name)) return null;
  if (name !== 'cd') return undefined;
  if (start > 0 || context.definesFunction) return null;
  const target = words.slice(start + 1).find(arg => !arg.startsWith('-'));
  if (!target) return null;
  const normalized = lib.normalizeSlashes(target);
  if (/^([a-z]:|\/|~|\$|%)/i.test(normalized)) return normalized;
  const cwd = context.cwd;
  if (!cwd || CDPATH_MENTION.test(context.raw)) return null;
  return path.posix.normalize(`${lib.normalizeSlashes(cwd)}/${normalized}`);
}

// `dialect`: posix, powershell or cmd. `inputsRunAsScript`: every heredoc and here-string in the text is executed
// (text that eval runs).
function analyzeText(text, context, depth, dialect, inputsRunAsScript = false) {
  // fail closed: text nested deeper than this is never checked, so it may not run
  if (depth > MAX_NESTING) stop(`the command nests more than ${MAX_NESTING} levels deep to check`, 'run the inner command directly');
  // –Recurse and –Command are real parameters, and git<no-break space>push is two words
  if (dialect === 'powershell') text = text.replace(POWERSHELL_DASH, '-').replace(POWERSHELL_UNICODE_SPACE, ' ');
  const startDialect = context.dialect;
  const startDepth = context.depth;
  context.dialect = dialect;
  context.depth = depth;
  const { tokens, masked, aligned, substitutions } = lex(text, dialect);
  // stays set for the rest of the command line, nested shells included
  if (FUNCTION_DEFINITION.test(masked)) context.definesFunction = true;
  if (dialect === 'powershell') {
    if (!context.confirmation) context.confirmation = dotNetDeleteReason(masked);
    checkComputedCalls(text, aligned, context);
    checkPowershellSecretReads(text, context);
  }
  for (const check of ANYWHERE_RULES) {
    if (context.monitored && check.monitorAllowed) continue;
    if (check.pattern.test(masked)) stop(check.rule, check.use);
  }
  // tested on the word values with quotes removed, so core.hooks'P'ath and "ali"as.r are read as the real keys
  const dequoted = tokens.map(token => token.value || '').join(' ');
  if (GIT_CONFIG_ENVIRONMENT.test(dequoted)) {
    stop('GIT_CONFIG_* variables would set core.hooksPath, an alias or clean.requireForce', 'run the git command itself');
  }
  // only an assignment word (GIT_CONFIG_GLOBAL=x, PowerShell $env:GIT_CONFIG_GLOBAL), not the same text inside a
  // commit message or a search pattern
  // that a git command after it would read (git log -S "GIT_CONFIG_GLOBAL=" has the text after git)
  // (git as a word of any later token, so a nested bash -c 'git …', eval or iex text counts too)
  const setsConfigFile = tokens.some((token, index) => GIT_CONFIG_FILE_ENV.test(token.value || '')
    && tokens.slice(index + 1).some(later => /(^|[^\w.-])git(\.exe)?([^\w.-]|$)/i.test(later.value || '')));
  if (setsConfigFile) {
    stop('GIT_CONFIG, GIT_CONFIG_GLOBAL or GIT_CONFIG_SYSTEM points git at a config file the hook cannot see',
      'run the git command itself');
  }
  // a $( ) runs in a subshell: what it sets ends there
  // (and its output is handed on: checkSecretNamesHandedOn)
  substitutions.forEach(body => withOwnKnownValues(context, () => {
    const outer = context.outputHandedOn;
    context.outputHandedOn = true;
    try {
      analyzeText(body, context, depth + 1, dialect);
    } finally {
      context.outputHandedOn = outer;
    }
  }));
  // A relative redirect is judged against the directory of a `cd <dir> &&` before it. Any other way of reaching
  // the redirect (||, ;, |, &, newline, subshell, $( ), a failed cd or another directory command leaves it unknown.
  const startCwd = context.cwd;
  const commands = splitCommands(tokens, dialect);
  checkStopsByLookup(commands, dialect);
  const producers = pipeProducers(commands);
  const feedsShellAt = computeFeedsShell(commands, dialect, producers);
  let followedCd = false;
  // eval $( ... ), source <( ... ): from there on, heredocs are the script's source
  let insideScriptGroup = false;
  // bash <( ... ): the <( ) groups whose output a shell runs, checked when their last command has been
  const scriptGroups = [];
  // a posix ( ) subshell's TEMP=x or export ends with it: the variables as they were before each open (
  const subshellProfileVariables = [];
  collectConfirmation(context);
  commands.forEach((unexpanded, index) => {
    stopWhenOutOfTime();
    // the words as the shell runs them, as far as the hook can read them; later checks of the line see them too
    const command = withXargsInput(expandCommandWords(unexpanded, context, dialect), commands, index, dialect);
    commands[index] = command;
    if (command.before !== '&&' && followedCd) {
      context.cwd = null;
      followedCd = false;
    }
    for (let open = 0; dialect === 'posix' && open < command.opensBefore; open++) {
      subshellProfileVariables.push(new Set(context.profileVariables));
    }
    const runsAsScript = inputsRunAsScript || insideScriptGroup || feedsShellAt[index];
    // eval text of a statement that may not run sets nothing for sure either
    const outerUncertain = context.uncertainRun;
    context.uncertainRun = mayNotSetVariables(command, context);
    analyzeCommand(command, runsAsScript, context, depth);
    context.uncertainRun = outerUncertain;
    recordKnownValues(command, context, dialect);
    recordStatementAssignments(command, context);
    recordDirectoryChange(command, context);
    for (let close = 0; dialect === 'posix' && close < command.closesAfter && subshellProfileVariables.length > 0; close++) {
      context.profileVariables = subshellProfileVariables.pop();
    }
    analyzeTextPipedToInvokeExpression(commands, index, producers, context, depth);
    checkTextPipedToShell(commands, index, producers[index], context, depth);
    const scriptGroup = processScriptGroup(commands, index, dialect);
    if (scriptGroup) scriptGroups.push(scriptGroup);
    scriptGroups.filter(group => group.end === index).forEach(group => checkProcessScriptGroup(commands, group, context, depth));
    collectConfirmation(context);
    if ((isScriptRunner(command, dialect) && command.after === '$(') || scriptGroup) insideScriptGroup = true;
    const changed = directoryAfter(command, context);
    if (changed === undefined) return;
    followedCd = changed !== null && CD_FOLLOWABLE_BEFORE.has(command.before) && command.after === '&&';
    context.cwd = followedCd ? changed : null;
  });
  // a cd inside the text moves the folder its own .NET reads name their file from
  if (dialect === 'powershell') checkPowershellSecretReads(text, { ...context, cwd: null });
  context.cwd = startCwd;
  context.dialect = startDialect;
  context.depth = startDepth;
}

// Moves the ask found so far into the line's list, so the next command's ask is found too: git push && rm -rf x
// names both, and the user who confirms knows every part that needs it.
function collectConfirmation(context) {
  if (!context.confirmation) return;
  if (!context.confirmations.includes(context.confirmation)) context.confirmations.push(context.confirmation);
  context.confirmation = null;
}

// client.json guardSwitches: a project's settings file wins over the user's, so a command line that names one and
// turns a switch on in its text (echo '{"<switch>": true}' > <folder>/settings.local.json) would switch every hook off.
function checkGuardSwitches(command) {
  const pattern = foreign.guardSwitchPattern();
  if (!pattern || !foreign.namesSwitchSettingsFile(command) || !pattern.test(command)) return;
  stop(`the command turns on ${lib.client.guardSwitches.join(' or ')} in a settings file, which switches every hook off`, 'ask me');
}

// The shell the command is written for: client.json shellDialect, where 'tool-name' means PowerShell for the
// PowerShell tool and a POSIX shell (Git Bash) for any other.
function inputDialect(toolName) {
  if (lib.client.shellDialect === 'powershell' || lib.client.shellDialect === 'posix') return lib.client.shellDialect;
  return toolName === 'PowerShell' ? 'powershell' : 'posix';
}

// Bypass: no output; plan mode: refused until the plan is approved; any other mode: a confirmation dialog.
function confirmationDecision(confirmation, mode) {
  if (mode === MODE_WITHOUT_CONFIRMATIONS) return null;
  if (mode === READ_ONLY_MODE) {
    return {
      permissionDecision: 'deny',
      permissionDecisionReason: `plan mode is read-only: ${confirmation} runs after the plan is approved`,
    };
  }
  return {
    permissionDecision: 'ask',
    permissionDecisionReason: `${confirmation} needs your confirmation (skipped in Bypass permissions mode)`,
  };
}

// The quick sweep (hooks/cc/quick-sweep.js): at most every few minutes this shell call starts a detached orphans-only
// sweep. Deciding costs one file create or stat in this process, so no second hook process runs per shell call
// (audit3 Z1-01, L4-03). A failure here must never refuse or delay the call.
function startQuickSweep() {
  try {
    require('./quick-sweep').startOrphansRunIfDue();
  } catch {
    // the next shell call after the interval tries again
  }
}

lib.main(HOOK, input => {
  if (lib.client.quickSweepInPreBash === true) startQuickSweep();
  const command = lib.field(lib.field(input, 'tool_input'), 'command');
  if (typeof command !== 'string' || command.trim() === '') return;
  if (Buffer.byteLength(command, 'utf8') > MAX_COMMAND_BYTES) {
    // a command this large is nearly always inline text or a heredoc, which the edit tool writes in one call
    lib.block(HOOK, `the command is over ${MAX_COMMAND_BYTES / 1024} KB, too large to check before the hook times out`,
      `${TOOL_NAMES.edit} tool for large text, else split it into smaller commands`);
  }
  if (bracketDepth(command) > MAX_BRACKET_DEPTH) {
    lib.block(HOOK, `the command nests brackets more than ${MAX_BRACKET_DEPTH} deep, too deep to check before the hook times out`,
      'split it into smaller commands');
  }
  // Claude Code's Monitor runs its command detached and kills it at its timeout_ms (at most 30 minutes): a wait loop
  // or a followed log there is its purpose, an event stream, not a poll that holds the call
  const monitored = lib.field(input, 'tool_name') === MONITOR_TOOL;
  const runsInBackground = lib.field(lib.field(input, 'tool_input'), 'run_in_background') === true || monitored;
  const dialect = inputDialect(lib.field(input, 'tool_name'));
  // the data in the text (a heredoc written to a file, a commit message) is no wait; read only when a wait word is in it
  const waitText = WAIT_WORD.test(command) ? waitScanText(command, dialect) : command;
  checkWaitLoop(waitText, runsInBackground, monitored);
  checkLongSleep(waitText, runsInBackground);
  checkGuardSwitches(command);
  const cwd = lib.field(input, 'cwd');
  const startDirectory = typeof cwd === 'string' ? cwd : process.cwd();
  // profileVariables: TEMP and TMP once a statement has set them to the browser-profiles folder
  // pathDirectories: every folder the command line may be in (the start folder and each cd target), for
  // checkForeignRoots
  // confirmations: the asks of the commands checked so far (collectConfirmation), confirmation the current one's
  const context = { raw: command, cwd: startDirectory, inputCwd: startDirectory, confirmation: null, confirmations: [],
    definesFunction: false, runsInBackground, monitored, sleepSeconds: 0,
    dialect: null, depth: 0, profileVariables: new Set(), knownValues: new Map(), uncertainRun: false,
    ambiguousVariables: ambiguousVariables(command), envSetupShadowed: ENV_SETUP_TOOL_DEFINITION.test(command),
    unknownValues: new Set(POWERSHELL_VARIABLE_WRITE.test(command) ? ['powershell'] : []),
    pathDirectories: [foreign.directoryOf(path.resolve(startDirectory), [])].filter(Boolean) };
  askEntriesByCommand();
  analyzeText(command, context, 0, dialect);
  collectConfirmation(context);
  if (context.confirmations.length === 0) return;
  const decision = confirmationDecision(context.confirmations.join('; '), lib.field(input, 'permission_mode'));
  if (decision) lib.writeOut(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }));
}, { failClosed: true });

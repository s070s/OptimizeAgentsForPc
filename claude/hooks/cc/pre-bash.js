'use strict';
// PreToolUse for Bash and PowerShell: blocks slow, interactive or risky commands and names the replacement.
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

const HOOK = 'pre-bash';
const MAX_NESTING = 5;
const SEPARATOR_OPS = new Set([';', '&&', '||', '|', '|&', '&', '\n', '$(', '(', ')']);
const NESTED_COMMAND_FLAGS = new Set(['-c', '-command', '/c', '/k']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const RESERVED_NAME = /^(nul|con|prn|aux|com[1-9]|lpt[1-9])(\..*)?$/i;
const BAD_SEARCH_ROOT = /^(\/|\/[a-z]\/?|[a-z]:[\\/]?|~[\\/]?|\$home[\\/]?|\$\{home\}[\\/]?|\$env:userprofile[\\/]?|\$userprofile[\\/]?|%userprofile%[\\/]?)$/i;
const NULL_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '$null', '&1', '&2']);
const TEMP_PREFIXES = ['/tmp/claude/', '$tmpc/', '${tmpc}/', '$temp/claude/', '${temp}/claude/', '$env:temp/claude'];
const WRITE_COMMANDS = new Set(['tee', 'set-content', 'out-file', 'add-content']);
const PATH_ARG_COMMANDS = new Set(['touch', 'mkdir', 'cp', 'mv', 'new-item', 'out-file', 'set-content', 'add-content']);
const PATH_PARAMETERS = new Set(['-path', '-filepath', '-literalpath']);
const GIT_SAFE_FLAGS = new Set(['-b', '-B', '--orphan', '--track', '--detach', '--staged']);
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const DEV_SCRIPTS = new Set(['dev', 'start', 'serve', 'preview']);
const ALWAYS_SERVERS = new Set(['webpack-dev-server', 'nodemon', 'live-server', 'http-server', 'uvicorn']);
const RG_VALUE_FLAGS = new Set(['-e', '-f', '-g', '-t', '-T', '-m', '-M', '-C', '-A', '-B', '-j', '-d', '-r', '-E',
  '--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--max-columns', '--context',
  '--after-context', '--before-context', '--threads', '--max-depth', '--replace', '--sort', '--sortr', '--color',
  '--colors', '--encoding', '--pre', '--max-filesize', '--engine', '--type-add', '--path-separator']);
const FD_VALUE_FLAGS = new Set(['-e', '-E', '-t', '-d', '-j', '-c', '-S', '--extension', '--exclude', '--type',
  '--max-depth', '--min-depth', '--exact-depth', '--changed-within', '--changed-before', '--max-results', '--threads',
  '--color', '--size', '--owner', '--format', '--ignore-file']);
const FD_ROOT_FLAGS = new Set(['--search-path', '--base-directory']);
const FD_STOP_FLAGS = new Set(['-x', '-X', '--exec', '--exec-batch']);
const AST_GREP_VALUE_FLAGS = new Set(['-p', '-l', '-r', '-c', '-j', '--pattern', '--lang', '--rewrite', '--config',
  '--selector', '--strictness', '--threads', '--globs', '--rule', '--inline-rules']);
const AST_GREP_SUBCOMMANDS = new Set(['run', 'scan', 'test', 'new', 'lsp', 'completions']);
const PROFILE_TEMP_ASSIGNMENT = /(^|[\s;&|(])(export\s+)?TEMP=("[^"]*browser-profiles[^"]*"|'[^']*browser-profiles[^']*'|[^\s;&|]*browser-profiles)/i;
const PROFILE_TEMP_POWERSHELL = /\$env:TEMP\s*=\s*\S*browser-profiles/i;
// Settings "ask" rules prompt even in bypassPermissions mode, so these confirmations live here instead.
const MODE_WITHOUT_CONFIRMATIONS = 'bypassPermissions';
const GIT_BRANCH_DELETE_FLAGS = new Set(['-d', '-D', '--delete']);
const NPM_INSTALL_WORDS = new Set(['install', 'i', 'ci']);

// "Anywhere" rules: tested on the command text with quoted parts blanked out.
const ANYWHERE_RULES = [
  { pattern: /\b(get-childitem|gci)\b[^\n;|]*\s-r(ec\w*)?\b/i, rule: 'Get-ChildItem -Recurse is blocked', use: 'fd' },
  { pattern: /\b(select-string|sls)\b/i, rule: 'Select-String is blocked', use: 'rg' },
  { pattern: /(^|\s)--no-verify\b/i, rule: '--no-verify skips the hooks', use: 'fix the hook failure' },
  { pattern: /(^|\s)--watch(all)?(?![\w=])|(^|\s)--watch(all)?=(?!false\b)/i, rule: 'watch mode never ends', use: 'run once' },
  { pattern: /\bdotnet\s+watch\b/i, rule: 'watch mode never ends', use: 'run once' },
  { pattern: /(^|\s)(--headed|--ui)(?![\w-])|\bshow-report\b/i, rule: 'interactive test UI is blocked', use: 'headless, --reporter' },
];

function stop(rule, replacement) {
  lib.block(HOOK, rule, replacement);
}

// fd, eza and tokei may be missing on a fresh PC: say how to install them and what to use meanwhile.
function withInstallHint(tool) {
  const executable = tool.split(' ')[0];
  if (!['fd', 'eza', 'tokei'].includes(executable) || lib.resolveCommand(executable)) return tool;
  return `${tool} (not installed → skill fresh-pc-setup; meanwhile rg --files -g '<glob>')`;
}

// Splits a command line into words and operators. Quoted text stays inside its word, so separators and
// redirections inside quotes are ignored; `masked` is the text with every quoted part blanked out.
function lex(text) {
  const tokens = [];
  let masked = '';
  let word = '';
  let inWord = false;
  let wordQuoted = false;
  let quote = null;
  const pushWord = () => {
    if (inWord) tokens.push({ type: 'word', value: word, quoted: wordQuoted });
    word = '';
    inWord = false;
    wordQuoted = false;
  };
  const pushOp = value => {
    pushWord();
    tokens.push({ type: 'op', value });
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (quote) {
      masked += char === '\n' ? '\n' : ' ';
      if (char === quote) {
        quote = null;
      } else if (char === '\\' && quote === '"' && (next === '"' || next === '\\')) {
        word += next;
        masked += ' ';
        index++;
      } else {
        word += char;
      }
      continue;
    }
    masked += char === "'" || char === '"' ? ' ' : char;
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      wordQuoted = true;
    } else if (char === '\\' && next !== undefined && /["'\\;&|<>]/.test(next)) {
      word += next;
      masked += next;
      inWord = true;
      index++;
    } else if (char === ' ' || char === '\t' || char === '\r') {
      pushWord();
    } else if (char === '\n') {
      pushOp('\n');
    } else if (char === '>') {
      const fdPrefix = inWord && !wordQuoted && /^(\d|&)$/.test(word);
      if ((inWord && !fdPrefix) || next === '(') {
        word += char;
        inWord = true;
        continue;
      }
      word = '';
      inWord = false;
      let cursor = index + 1;
      if (text[cursor] === '>') cursor++;
      if (text[cursor] === '&') {
        // fd duplication such as 2>&1: no file target
        cursor++;
        while (/[\d-]/.test(text[cursor] || '')) cursor++;
        masked += text.slice(index + 1, cursor);
        index = cursor - 1;
        pushOp('dup');
      } else {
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
      masked += next;
      index++;
      pushOp('$(');
    } else if (char === ')' || (char === '(' && !inWord)) {
      pushOp(char);
    } else {
      word += char;
      inWord = true;
    }
  }
  pushWord();
  return { tokens, masked };
}

// Groups tokens into simple commands: words plus redirection targets.
function splitCommands(tokens) {
  const commands = [];
  let current = { words: [], redirectTargets: [] };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type === 'op' && SEPARATOR_OPS.has(token.value)) {
      commands.push(current);
      current = { words: [], redirectTargets: [] };
    } else if (token.type === 'op' && token.value === 'redir') {
      const target = tokens[index + 1];
      if (target && target.type === 'word') {
        current.redirectTargets.push(target.value);
        index++;
      }
    } else if (token.type === 'word') {
      current.words.push(token);
    }
  }
  commands.push(current);
  return commands.filter(command => command.words.length > 0 || command.redirectTargets.length > 0);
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

// Skips VAR=value assignments and wrapper words (time, timeout, nice, env, xargs, npx, ...).
function commandStart(words) {
  let index = 0;
  for (;;) {
    while (index < words.length && ASSIGNMENT.test(words[index])) index++;
    const word = (words[index] || '').toLowerCase();
    if (['time', 'command', 'exec', 'nohup'].includes(word)) {
      index = skipFlags(words, index + 1, []);
    } else if (word === 'timeout') {
      index = skipFlags(words, index + 1, ['-k', '-s', '--kill-after', '--signal']);
      if (/^\d/.test(words[index] || '')) index++;
    } else if (word === 'nice') {
      index = skipFlags(words, index + 1, ['-n', '--adjustment']);
    } else if (word === 'env') {
      index++;
      while (index < words.length && (words[index].startsWith('-') || ASSIGNMENT.test(words[index]))) {
        const flag = words[index];
        index++;
        if (flag === '-u' || flag === '-C') index++;
      }
    } else if (word === 'xargs') {
      index = skipFlags(words, index + 1, ['-I', '-d', '-E', '-n', '-L', '-P', '-s']);
    } else if (['npx', 'bunx', 'pnpx'].includes(word)) {
      index = skipFlags(words, index + 1, ['-p', '--package']);
    } else {
      return index;
    }
  }
}

function commandName(word) {
  const base = word.split(/[\\/]/).pop().toLowerCase();
  return base.replace(/\.(exe|cmd|bat)$/, '').replace(/(.)@.*$/, '$1');
}

// Non-flag arguments, skipping the values of flags that take one.
function positionals(args, valueFlags, stopFlags = new Set()) {
  const result = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (stopFlags.has(arg)) break;
    if (arg.startsWith('-') && arg.length > 1) {
      if (valueFlags.has(arg)) index++;
      continue;
    }
    result.push(arg);
  }
  return result;
}

function searchRoots(name, args) {
  if (name === 'rg') {
    const explicitPattern = args.some(arg => ['-e', '-f', '--regexp', '--file', '--files', '--type-list'].includes(arg) || /^--(regexp|file)=/.test(arg));
    const words = positionals(args, RG_VALUE_FLAGS);
    return explicitPattern ? words : words.slice(1);
  }
  if (name === 'fd') {
    const roots = [];
    args.forEach((arg, index) => {
      if (FD_ROOT_FLAGS.has(arg) && args[index + 1]) roots.push(args[index + 1]);
    });
    return roots.concat(positionals(args, new Set([...FD_VALUE_FLAGS, ...FD_ROOT_FLAGS]), FD_STOP_FLAGS).slice(1));
  }
  const words = positionals(args, AST_GREP_VALUE_FLAGS);
  return AST_GREP_SUBCOMMANDS.has(words[0]) ? words.slice(1) : words;
}

function isUnderTemp(target, cwd) {
  const normalized = lib.normalizeSlashes(target).toLowerCase();
  if (NULL_TARGETS.has(normalized)) return true;
  if (TEMP_PREFIXES.some(prefix => normalized.startsWith(prefix))) return true;
  if (normalized.includes('/temp/claude/')) return true;
  const isRelative = !/^([a-z]:|\/|~|\$|%)/i.test(normalized);
  return isRelative && Boolean(cwd) && `${lib.normalizeSlashes(cwd).toLowerCase()}/${normalized}`.includes('/temp/claude/');
}

function checkReservedName(target) {
  const lastSegment = lib.normalizeSlashes(target).split('/').pop();
  if (RESERVED_NAME.test(lastSegment)) stop(`"${lastSegment}" is a reserved device name`, '/dev/null');
}

function checkWriteTarget(target, cwd) {
  checkReservedName(target);
  if (!isUnderTemp(target, cwd)) stop(`shell writes to ${target}`, 'Write/Edit tool, or redirect into <temp>');
}

function writeCommandTarget(name, args) {
  if (name !== 'tee') {
    const parameterIndex = args.findIndex(arg => PATH_PARAMETERS.has(arg.toLowerCase()));
    if (parameterIndex >= 0) return args[parameterIndex + 1] || null;
  }
  return args.find(arg => !arg.startsWith('-')) || null;
}

function isDevServer(name, args) {
  const words = args.filter(arg => !arg.startsWith('-'));
  if (PACKAGE_RUNNERS.has(name)) {
    const scriptIndex = words[0] === 'run' || words[0] === 'run-script' ? 1 : 0;
    return DEV_SCRIPTS.has(words[scriptIndex]);
  }
  if (name === 'vite') return words.length === 0 || ['dev', 'serve', 'preview'].includes(words[0]);
  if (['next', 'nuxt', 'astro'].includes(name)) return words[0] === 'dev';
  if (name === 'ng' || name === 'webpack') return words[0] === 'serve';
  if (ALWAYS_SERVERS.has(name)) return true;
  if (['python', 'python3', 'py'].includes(name)) return args[args.indexOf('-m') + 1] === 'http.server' && args.includes('-m');
  if (name === 'php') return args.includes('-S');
  if (name === 'dotnet' || name === 'flask') return words[0] === 'run';
  return false;
}

function isBrowserTestRun(name, args) {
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

// Index of the git subcommand, skipping global flags (-C and -c take a value).
function gitSubcommandIndex(args) {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    index += args[index] === '-C' || args[index] === '-c' ? 2 : 1;
  }
  return index;
}

function checkGit(args, cwd) {
  const index = gitSubcommandIndex(args);
  const subcommand = args[index];
  if (subcommand !== 'checkout' && subcommand !== 'restore') return;
  const rest = args.slice(index + 1);
  if (rest.some(arg => GIT_SAFE_FLAGS.has(arg))) return;
  const namesPath = rest.some(arg => !arg.startsWith('-') && pathExists(cwd, arg));
  if (rest.includes('--') || namesPath) stop('never discard changes you did not make', 'ask');
}

// Commands that need your confirmation outside bypassPermissions mode; null when none is needed.
function confirmationReason(name, args) {
  const words = args.filter(arg => !arg.startsWith('-'));
  if (name === 'git') {
    const index = gitSubcommandIndex(args);
    const subcommand = args[index];
    if (subcommand === 'push') return 'git push';
    if (subcommand === 'branch' && args.slice(index + 1).some(arg => GIT_BRANCH_DELETE_FLAGS.has(arg))) return 'git branch delete';
  }
  if (name === 'gh' && words[0] === 'pr' && words[1] === 'merge') return 'gh pr merge';
  if (name === 'mise' && words[0] === 'use') return 'mise use';
  if (name === 'npm' && NPM_INSTALL_WORDS.has(words[0])) return `npm ${words[0]}`;
  if (name === 'rm') return 'rm';
  if (name === 'remove-item') return 'Remove-Item';
  return null;
}

function checkCommand(name, args, context) {
  const lowerArgs = args.map(arg => arg.toLowerCase());
  const shortFlags = args.filter(arg => /^-[^-]/.test(arg));
  if (name === 'find') stop('find is blocked', withInstallHint('fd'));
  if (name === 'tree') stop('tree is blocked', withInstallHint('eza -T'));
  if (name === 'ls' && shortFlags.some(flag => /^-[A-Za-z]*R[A-Za-z]*$/.test(flag))) stop('ls -R is blocked', withInstallHint('eza -T'));
  if (name === 'dir' && lowerArgs.includes('/s')) stop('dir /s is blocked', withInstallHint('fd'));
  if (['grep', 'egrep', 'fgrep'].includes(name)
    && (shortFlags.some(flag => /[rR]/.test(flag)) || lowerArgs.some(arg => arg === '--recursive' || arg === '--dereference-recursive'))) {
    stop('recursive grep is blocked', 'rg');
  }
  if (name === 'wc') stop('wc is blocked', withInstallHint('rg -c or tokei'));
  if (name === 'cloc') stop('cloc is blocked', withInstallHint('tokei'));
  if (name === 'findstr') stop('findstr is blocked', 'rg');
  if (name === 'fzf' && !args.some(arg => arg === '-f' || /^-f./.test(arg) || arg.startsWith('--filter'))) stop('fzf is human-only', "fzf -f '<query>' as a filter, or rg");
  if (name === 'bat' && !args.some(arg => arg === '--show-all' || /^-[A-Za-z]*A/.test(arg))) stop('bat is human-only', 'the Read tool, or bat -A -pp for invisible characters');
  if (name === 'delta') stop('delta is human-only', 'git diff --stat or git diff');
  if (name === 'git') checkGit(args, context.cwd);
  const stopsByName = (name === 'taskkill' && lowerArgs.includes('/im'))
    || (['stop-process', 'spps', 'kill'].includes(name) && lowerArgs.some(arg => arg === '-name' || arg === '-processname'))
    || name === 'pkill' || name === 'killall';
  if (stopsByName) stop('processes are never stopped by name', 'stop by exact PID, only a process this session started');
  if (['fd', 'rg', 'ast-grep', 'sg'].includes(name) && searchRoots(name, args).some(root => BAD_SEARCH_ROOT.test(root))) {
    stop('search root is a drive root or home', 'scope the search to the project folder');
  }
  if (isBrowserTestRun(name, args) && !PROFILE_TEMP_ASSIGNMENT.test(context.raw) && !PROFILE_TEMP_POWERSHELL.test(context.raw)) {
    stop('browser run without the profile folder', 'run with TEMP and TMP set to <temp>/browser-profiles');
  }
  if (isDevServer(name, args)) stop('dev servers are not started from a shell', '.claude/launch.json or preview tools');
  if (WRITE_COMMANDS.has(name)) {
    const target = writeCommandTarget(name, args);
    if (target) checkWriteTarget(target, context.cwd);
  }
  if (PATH_ARG_COMMANDS.has(name)) args.filter(arg => !arg.startsWith('-')).forEach(checkReservedName);
  // Remembered, not answered yet: a later block in the same command line must still win.
  if (!context.confirmation) context.confirmation = confirmationReason(name, args);
}

function analyzeCommand(command, context, depth) {
  command.redirectTargets.forEach(target => checkWriteTarget(target, context.cwd));
  const words = command.words.map(token => token.value);
  const start = commandStart(words);
  if (start >= words.length) return;
  const name = commandName(words[start]);
  const args = words.slice(start + 1);
  checkCommand(name, args, context);
  // cmd /c dir /s, pwsh -Command Get-ChildItem ... : the rest is a command of its own
  const nestedIndex = args.findIndex(arg => NESTED_COMMAND_FLAGS.has(arg.toLowerCase()));
  const runsNested = ['cmd', 'pwsh', 'powershell', 'bash', 'sh'].includes(name) && nestedIndex >= 0;
  if (runsNested && nestedIndex + 1 < args.length) analyzeText(args.slice(nestedIndex + 1).join(' '), context, depth + 1);
}

function analyzeText(text, context, depth) {
  if (depth > MAX_NESTING) return;
  const { tokens, masked } = lex(text);
  for (const check of ANYWHERE_RULES) {
    if (check.pattern.test(masked)) stop(check.rule, check.use);
  }
  // a quoted argument after -c/-Command//c is a command line of its own
  tokens.forEach((token, index) => {
    const previous = tokens[index - 1];
    if (token.type === 'word' && token.quoted && previous && previous.type === 'word' && NESTED_COMMAND_FLAGS.has(previous.value.toLowerCase())) {
      analyzeText(token.value, context, depth + 1);
    }
  });
  splitCommands(tokens).forEach(command => analyzeCommand(command, context, depth));
}

lib.main(HOOK, input => {
  const command = lib.field(lib.field(input, 'tool_input'), 'command');
  if (typeof command !== 'string' || command.trim() === '') return;
  const cwd = lib.field(input, 'cwd');
  const context = { raw: command, cwd: typeof cwd === 'string' ? cwd : process.cwd(), confirmation: null };
  analyzeText(command, context, 0);
  if (!context.confirmation || lib.field(input, 'permission_mode') === MODE_WITHOUT_CONFIRMATIONS) return;
  const decision = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: `${context.confirmation} needs your confirmation (skipped in Bypass permissions mode)`,
    },
  };
  lib.writeOut(JSON.stringify(decision));
});

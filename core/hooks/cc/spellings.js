'use strict';
// How shells, scripts and rules spell the home folder and the temp folder, and how code joins a folder name onto one.
// Every text is compared lower-cased with backslashes turned into slashes. One source for the guards (foreign.js) and
// the static isolation test (tests/isolation/static.test.mjs). Node built-ins only, and nothing read at load time.

// The folder itself as the start of a path: "<prefix>/<name>".
const HOME_PREFIXES = ['~', '$home', '${home}', '$env:home', '${env:home}', '$userprofile', '${userprofile}',
  '$env:userprofile', '${env:userprofile}', '%userprofile%', '$homedrive$homepath', '${homedrive}${homepath}',
  '$env:homedrive$env:homepath', '%homedrive%%homepath%'];
const TEMP_PREFIXES = ['/tmp', '$temp', '${temp}', '$tmp', '${tmp}', '$tmpdir', '${tmpdir}', '$env:temp', '${env:temp}',
  '$env:tmp', '${env:tmp}', '%temp%', '%tmp%', '$localappdata/temp', '${localappdata}/temp', '$env:localappdata/temp',
  '${env:localappdata}/temp', '%localappdata%/temp'];
// A call with one name argument, in each quote style and as the shell hands it on, its inner quotes removed.
const quotedCalls = (call, name) => [`${call}('${name}')`, `${call}("${name}")`, `${call}(${name})`];

// How code reads an environment variable NAME (lower case): process.env.X and process.env['X'] (Node),
// os.environ['X'], os.environ.get('X') and os.getenv('X') (Python), [Environment]::GetEnvironmentVariable('X').
function codeVariableSpellings(name) {
  return [`process.env.${name}`, ...['process.env[', 'os.environ['].flatMap(index => [`${index}'${name}']`, `${index}"${name}"]`]),
    ...['os.environ.get', 'os.getenv', 'getenvironmentvariable'].flatMap(call => quotedCalls(call, name))];
}

// The special folders [Environment]::GetFolderPath names for a variable's folder: by its name ('ApplicationData') and
// by the enum ([Environment+SpecialFolder]::ApplicationData).
const SPECIAL_FOLDERS = { userprofile: 'userprofile', appdata: 'applicationdata', localappdata: 'localapplicationdata' };

function folderPathSpellings(variable) {
  const folder = SPECIAL_FOLDERS[variable];
  if (!folder) return [];
  return [...quotedCalls('getfolderpath', folder), `getfolderpath([environment+specialfolder]::${folder})`,
    `getfolderpath([system.environment+specialfolder]::${folder})`];
}

// Code whose value is the folder, the base of a path join: join(homedir(), '.x'), `${tmpdir()}/x`, homedir() + '/.x',
// Path.home() / '.x', [IO.Path]::GetTempPath() + 'x', [Environment]::GetFolderPath('UserProfile') + '\.x',
// os.environ['USERPROFILE'] + '/.x' (also as the shell hands it on, its inner quotes removed).
const HOME_CALLS = ['homedir()', "expanduser('~')", 'expanduser("~")', 'path.home()', ...codeVariableSpellings('home'),
  ...codeVariableSpellings('userprofile'), ...folderPathSpellings('userprofile')];
const TEMP_CALLS = ['tmpdir()', 'gettempdir()', 'gettemppath()', ...codeVariableSpellings('temp'),
  ...codeVariableSpellings('tmp')];

// Between a join's base (or one folder name) and the next folder name: an optional closing quote, } of a template or
// ) of a call, then a slash (also after a +), a + and a quote (GetTempPath() ends in a separator), the next argument
// of a join, or a whitespace-separated argument (Join-Path $HOME .x).
const JOINER = String.raw`['"\x60]?[})]*(?:\s*(?:\+\s*)?['"\x60]?\/+\s*['"\x60]?|\s*\+\s*['"\x60]|\s*,\s*['"\x60]?|\s+['"\x60]?)`;
// A folder name ends where no name character follows (.x is not .x-old, .xy or .x.json).
const NAME_END = String.raw`(?![\w.-])`;

// The spellings of an environment variable NAME (lower case) in every shell and in code (Node, Python, .NET), and
// the GetFolderPath call of its special folder ($APPDATA: GetFolderPath('ApplicationData')).
function variableSpellings(name) {
  return [`$${name}`, `\${${name}}`, `$env:${name}`, `\${env:${name}}`, `%${name}%`, ...codeVariableSpellings(name),
    ...folderPathSpellings(name)];
}

// The prefixes a join may start from: the $ spellings and the calls (a bare ~, /tmp or %x% is never a join base).
function joinBases(prefixes, calls) {
  return [...prefixes.filter(prefix => prefix.startsWith('$') && !prefix.includes('/')), ...calls];
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The prefixes as a regular expression alternation (escaped, longest first so $homedrive$homepath is not cut at $home).
const alternationOf = prefixes => [...prefixes].sort((first, second) => second.length - first.length).map(escapeRegExp).join('|');
// Command substitution exists only in bash and PowerShell, and both print %x% literally: the cmd-only spellings are
// not home inside $( ).
const HOME_SUBSTITUTION_ALTERNATION = alternationOf(HOME_PREFIXES.filter(prefix => !prefix.includes('%')));

// The pattern of a path join from one of `bases` through the folder names of `rest` ("x/y" -> x JOINER y), or null
// without a rest.
function joinPattern(bases, rest) {
  if (!rest) return null;
  const names = rest.toLowerCase().split('/').filter(Boolean).map(escapeRegExp);
  const alternation = bases.map(escapeRegExp).join('|');
  return `(?<![\\w$])(?:${alternation})${JOINER}${names.join(JOINER)}${NAME_END}`;
}

module.exports = {
  HOME_CALLS,
  HOME_PREFIXES,
  JOINER,
  NAME_END,
  TEMP_CALLS,
  TEMP_PREFIXES,
  escapeRegExp,
  HOME_SUBSTITUTION_ALTERNATION,
  joinBases,
  joinPattern,
  variableSpellings,
};

'use strict';
// PreToolUse for the read-only file tools (Read, Glob, Grep; a client with other read tools has its plugin pass their
// input as it is) and for MCP tools (Claude's matcher ^mcp__; the adapters also send the tools they do not know):
// refuses a read of another agent client's folders and files (client.json foreignRoots), so their
// settings, sign-ins and sessions stay unread, as pre-bash refuses cat and Get-Content of them, and a read of a secret
// file (secrets.js: .env, *.pem, id_rsa, ...) in any folder, except by a tool that only lists names. Every text of the
// input, in arrays and nested objects too, is checked as a path (relative ones against the tool's path field and the
// working directory) and as a folder the tool may search recursively; a search's pattern is text.
const path = require('path');

const HOOK = 'pre-read';
const lib = require('./boot').loadLib(HOOK, 'refuse');
const foreign = lib.foreign;
// tool name (lower case) -> the input fields that hold a search text, never a path
const TEXT_FIELDS = { grep: new Set(['pattern']) };
// the input fields that name the folder a tool reads in (Glob's and Grep's path, Codex list_dir's dir_path)
const FOLDER_FIELDS = ['path', 'directory', 'cwd', 'dir_path'];
// the file tools that search or list a folder (Grep, Glob, List: the adapters pass their clients' file tools under
// these names): they read the working directory without a path. Any other tool (a web search, an MCP tool named
// search or list) reads no file of the working directory.
const SEARCH_TOOL = /^(grep|glob|list)$/;
// the file tools that only list file names: a secret file's name is no read of its contents
const NAME_LIST_TOOL = /^(glob|list)$/;
const SECRET_HINT = 'leave secret files to me ("Steps only I can do")';
const GLOB_CHARACTER = /[*?[]/;
// the file tools' globs match names that start with a dot too (*/settings.json finds .client/settings.json)
const TOOL_GLOBS = { dotNamesHidden: false };
// nested input deeper than this is not a tool's input shape; its texts are still checked up to this depth
const MAX_INPUT_DEPTH = 8;
// An MCP tool's input mixes paths with prose, search queries, typed text and web addresses. A text with a space or a
// line break, or a URL other than file:, is prose: it is searched for a client's folder spelled as a whole path (code
// such as readFileSync('~/.client/auth.json')), never for a secret's name. A bare name (.env, server.key) counts as a
// file only in a field named for one.
const MCP_TOOL = /^mcp__/;
const URL_SCHEME = /^[a-z][\w+.-]*:\/\//i;
const FILE_URL = /^file:/i;
const BARE_NAME = /^[^/\\~$%]+$/;
const PATH_FIELD = /path|file|dir|folder|cwd|root|uri|location|source|target|dest/i;
const GREP_TOOL = 'grep';
// more texts than this in one input are refused unchecked; checking stops when less than MIN_REMAINING_MS is left
const MAX_INPUT_TEXTS = 500;
const MIN_REMAINING_MS = 1000;
// the rg listing of a Grep's files ends this long before the hook's own time, and never runs longer than the max
const LISTING_RESERVE_MS = 1000;
const LISTING_MAX_MS = 5000;

function stop(rule, replacement) {
  lib.block(HOOK, rule, replacement);
}

// The working directories a relative input field is read from: the tool's folder field, then the session's folder.
function readDirectories(toolInput, cwd) {
  const folders = FOLDER_FIELDS.map(name => toolInput[name]).filter(value => typeof value === 'string' && value !== '');
  return [...folders.map(folder => path.resolve(cwd, folder)), cwd]
    .map(directory => foreign.directoryOf(directory, []))
    .filter(Boolean);
}

// Every non-empty text of a field's value, in arrays and nested objects too, with the name of the field that holds it:
// { paths: ['a', 'b'] } gives a and b, both of paths.
function textsOf(value, field, depth, found) {
  if (typeof value === 'string') {
    if (value !== '') found.push({ value, field });
  } else if (Array.isArray(value) && depth < MAX_INPUT_DEPTH) {
    for (const item of value) textsOf(item, field, depth + 1, found);
  } else if (value && typeof value === 'object' && depth < MAX_INPUT_DEPTH) {
    for (const [name, item] of Object.entries(value)) textsOf(item, name, depth + 1, found);
  }
  return found;
}

// A question tool (client.json questionTools) only shows its text to the user and reads no file, so its prose may
// name any folder (a recap of an install).
const SHOWN_TEXT_TOOLS = new Set((lib.client.questionTools || []).map(tool => String(tool.name).toLowerCase()));

// True for an MCP text that is prose or a web address, not a path (MCP_TOOL above).
function isProse(value) {
  return /\s/.test(value) || (URL_SCHEME.test(value) && !FILE_URL.test(value));
}

// The refusal for a text that names a foreign root as a path or a code string, or a folder holding one (Grep in
// ~/.config); null when it names none.
// control characters (a line break inside a path) are shown escaped so the refusal stays one line
function shownText(value) {
  return value.replace(/[\u0000-\u001f\u007f]/g, character => JSON.stringify(character).slice(1, -1));
}

// A Grep of `folder` narrowed by its glob: the literal folder names the glob starts with move into the folder
// (Desktop/Dev/** in the home folder searches <home>/Desktop/Dev with **). Several globs, or one that starts with a
// pattern, a negation (!x) or .., leave both as they are. The rest of the glob may match deeper than rg's anchored
// glob would, so the narrowed search covers at least the files the Grep reads.
function narrowedSearch(folder, glob) {
  const whole = { folder, glob };
  if (!glob || grepGlobs(glob).length !== 1) return whole;
  const names = glob.replace(/\\/g, '/').replace(/^\/+/, '').split('/');
  let literal = 0;
  while (literal < names.length - 1 && !/[*?[{!,]/.test(names[literal]) && !['', '.', '..'].includes(names[literal])) literal++;
  if (literal === 0) return whole;
  return { folder: path.posix.join(folder, ...names.slice(0, literal)), glob: names.slice(literal).join('/') };
}

// `search`: { homeExempt, glob } of foreign.foreignRootBelow and narrowedSearch above. Code strings in prose count
// (fs.readFileSync('C:/Users/x/.client/auth.json')): foreignRootIn finds a root's spelling only as a whole path.
function refusalOf(value, directories, search) {
  const shown = shownText(value);
  const found = foreign.foreignRootIn(value) || foreign.foreignRootOfWord(value, directories, TOOL_GLOBS)
    || (!GLOB_CHARACTER.test(value) && path.isAbsolute(value) ? foreign.foreignRootOfPath(value) : null);
  if (found === foreign.TOO_MANY_ALTERNATIVES) {
    stop(`${shown} has a {...} group of more than ${foreign.MAX_BRACE_ALTERNATIVES} alternatives to check`, 'name the paths');
  }
  if (found) return `${shown} belongs to another agent client`;
  if (GLOB_CHARACTER.test(value)) return null;
  const folder = foreign.directoryOf(value, directories);
  const below = folder ? foreign.foreignRootBelow(narrowedSearch(folder, search.glob).folder, search.homeExempt) : null;
  return below ? `${shown} holds another agent client's folder (${below}); search a folder below it` : null;
}

// Grep's glob field split as the client passes it to rg: at spaces, and at commas outside a {...} group.
function grepGlobs(glob) {
  if (typeof glob !== 'string') return [];
  return glob.split(/\s+/).flatMap(part => (part.includes('{') ? [part] : part.split(','))).filter(Boolean);
}

const RG_MISSING = Symbol('rg is not installed');

// The secret files (secrets.js) a Grep reads: rg lists the files the search covers as Grep runs it (hidden files
// included, the ignore files honoured, its glob and type applied; a glob overrides the ignore files), and the secret
// ones are picked out. A git-ignored .env is thus no reason to refuse; an unignored one, or *.toml reaching an ignored
// mise.local.toml, is. Null when rg could not list them in time, RG_MISSING when rg does not start (lib.run reports
// both as status -1).
function secretFilesSearched(folder, toolInput) {
  const search = narrowedSearch(folder, typeof toolInput.glob === 'string' ? toolInput.glob : '');
  const args = ['--files', '--hidden', ...grepGlobs(search.glob).flatMap(glob => ['--glob', glob])];
  if (typeof toolInput.type === 'string' && toolInput.type !== '') args.push('--type', toolInput.type);
  const timeout = Math.min(LISTING_MAX_MS, lib.remainingMs() - LISTING_RESERVE_MS);
  const result = lib.run('rg', [...args, '--', search.folder], { timeout });
  if (result.errorCode === 'ENOENT') return RG_MISSING;
  if (result.status === -1) return null;
  return result.stdout.split(/\r?\n/).filter(line => line !== '' && lib.secrets.isSecretPath(line));
}

function refuseSecretsSearched(folder, toolInput) {
  const found = secretFilesSearched(folder, toolInput);
  if (found === RG_MISSING) stop(`rg is not installed, so the files ${folder} holds cannot be checked for secret files`, 'install the toolkit (skill fresh-pc-setup)');
  if (found === null) stop(`the files ${folder} holds could not be listed in time for secret files (rg)`, 'search a smaller folder or name a glob');
  if (found.length > 0) stop(`${shownText(found[0])} is a secret file this search would read`, `${SECRET_HINT}, or a glob that leaves it out`);
}

lib.main(HOOK, input => {
  const toolInput = lib.field(input, 'tool_input');
  if (!toolInput || typeof toolInput !== 'object') return;
  const toolName = String(lib.field(input, 'tool_name') || '').toLowerCase();
  if (SHOWN_TEXT_TOOLS.has(toolName)) return;
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const textFields = TEXT_FIELDS[toolName] || new Set();
  // .env, *.pem, id_rsa (secrets.js) are never read, wherever they are; Grep's glob *.key would read them too
  const readsContents = !NAME_LIST_TOOL.test(toolName);
  const isGrep = toolName === GREP_TOOL;
  // Grep reads every file's contents (rg --hidden): the home folder is no exemption for it, unless its glob limits it
  // to a folder below (Desktop/**); a name listing (Glob, List) reads no contents there
  const search = { homeExempt: !isGrep, glob: isGrep && typeof toolInput.glob === 'string' ? toolInput.glob : '' };
  const directories = readDirectories(toolInput, cwd);
  // a search with no folder field reads the working directory: refused when that folder holds another client's folder
  const folderField = FOLDER_FIELDS.find(name => typeof toolInput[name] === 'string' && toolInput[name] !== '');
  const cwdRoot = folderField || !SEARCH_TOOL.test(toolName) ? null
    : foreign.foreignRootBelow(narrowedSearch(foreign.directoryOf(cwd, []) || cwd, search.glob).folder, search.homeExempt);
  if (cwdRoot) stop(`${cwd} holds another agent client's folder (${cwdRoot}); give the search a path`, foreign.ownCopyHint());
  const mcpTool = MCP_TOOL.test(toolName);
  const texts = Object.entries(toolInput).filter(([name]) => !textFields.has(name))
    .flatMap(([name, fieldValue]) => textsOf(fieldValue, name, 0, []));
  // each text costs a few disk lookups: an input of thousands would run past the client's timeout, which lets it through
  if (texts.length > MAX_INPUT_TEXTS) stop(`the input holds ${texts.length} texts, more than the ${MAX_INPUT_TEXTS} the guard checks`, 'split the call');
  for (const { value, field } of texts) {
    if (lib.remainingMs() < MIN_REMAINING_MS) stop('the input could not be checked in time', 'split the call');
    const prose = mcpTool && isProse(value);
    const namesFile = !(mcpTool && BARE_NAME.test(value) && !PATH_FIELD.test(field));
    // Grep's glob reads a secret only when one is on disk where it searches (refuseSecretsSearched below)
    const checksName = readsContents && !prose && namesFile && !(isGrep && field === 'glob');
    if (checksName && lib.secrets.mayNameSecret(value, cwd)) stop(`${shownText(value)} is a secret file`, SECRET_HINT);
    const refusal = refusalOf(value, directories, search);
    if (refusal) stop(refusal, foreign.ownCopyHint());
  }
  if (isGrep) refuseSecretsSearched(folderField ? foreign.directoryOf(toolInput[folderField], directories) || toolInput[folderField] : cwd, toolInput);
}, { failClosed: true });

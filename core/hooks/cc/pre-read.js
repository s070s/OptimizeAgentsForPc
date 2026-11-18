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
// line break, or a URL other than file:, is no path: it is checked as a path only, never searched for a client's
// folder spelling or a secret's name. A bare name (.env, server.key) counts as a file only in a field named for one.
const MCP_TOOL = /^mcp__/;
const URL_SCHEME = /^[a-z][\w+.-]*:\/\//i;
const FILE_URL = /^file:/i;
const BARE_NAME = /^[^/\\~$%]+$/;
const PATH_FIELD = /path|file|dir|folder|cwd|root|uri|location|source|target|dest/i;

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

function refusalOf(value, directories, prose) {
  const shown = shownText(value);
  const found = (prose ? null : foreign.foreignRootIn(value)) || foreign.foreignRootOfWord(value, directories, TOOL_GLOBS)
    || (!GLOB_CHARACTER.test(value) && path.isAbsolute(value) ? foreign.foreignRootOfPath(value) : null);
  if (found === foreign.TOO_MANY_ALTERNATIVES) {
    stop(`${shown} has a {...} group of more than ${foreign.MAX_BRACE_ALTERNATIVES} alternatives to check`, 'name the paths');
  }
  if (found) return `${shown} belongs to another agent client`;
  if (GLOB_CHARACTER.test(value)) return null;
  const folder = foreign.directoryOf(value, directories);
  const below = folder ? foreign.foreignRootBelow(folder) : null;
  return below ? `${shown} holds another agent client's folder (${below}); search a folder below it` : null;
}

lib.main(HOOK, input => {
  const toolInput = lib.field(input, 'tool_input');
  if (!toolInput || typeof toolInput !== 'object') return;
  const toolName = String(lib.field(input, 'tool_name') || '').toLowerCase();
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const textFields = TEXT_FIELDS[toolName] || new Set();
  // .env, *.pem, id_rsa (secrets.js) are never read, wherever they are; Grep's glob *.key would read them too
  const readsContents = !NAME_LIST_TOOL.test(toolName);
  const directories = readDirectories(toolInput, cwd);
  // a search with no folder field reads the working directory: refused when that folder holds another client's folder
  const namesFolder = FOLDER_FIELDS.some(name => typeof toolInput[name] === 'string' && toolInput[name] !== '');
  const cwdRoot = namesFolder || !SEARCH_TOOL.test(toolName) ? null : foreign.foreignRootBelow(cwd);
  if (cwdRoot) stop(`${cwd} holds another agent client's folder (${cwdRoot}); give the search a path`, foreign.ownCopyHint());
  const mcpTool = MCP_TOOL.test(toolName);
  for (const [name, fieldValue] of Object.entries(toolInput)) {
    if (textFields.has(name)) continue;
    for (const { value, field } of textsOf(fieldValue, name, 0, [])) {
      const prose = mcpTool && isProse(value);
      const namesFile = !(mcpTool && BARE_NAME.test(value) && !PATH_FIELD.test(field));
      if (readsContents && !prose && namesFile && lib.secrets.mayNameSecret(value)) stop(`${shownText(value)} is a secret file`, SECRET_HINT);
      const refusal = refusalOf(value, directories, prose);
      if (refusal) stop(refusal, foreign.ownCopyHint());
    }
  }
}, { failClosed: true });

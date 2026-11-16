'use strict';
// PreToolUse for the read-only file tools (Read, Glob, Grep; a client with other read tools has its plugin pass their
// input as it is): refuses a read of another agent client's folders and files (client.json foreignRoots), so their
// settings, sign-ins and sessions stay unread, as pre-bash refuses cat and Get-Content of them. Every text field of the
// input is checked as a path (relative ones against the tool's path field and the working directory); a search's
// pattern is text.
const path = require('path');

const HOOK = 'pre-read';
const lib = require('./boot').loadLib(HOOK, 'refuse');
const foreign = lib.foreign;
// tool name (lower case) -> the input fields that hold a search text, never a path
const TEXT_FIELDS = { grep: new Set(['pattern']) };
// the input fields that name the folder a tool reads in (Glob's and Grep's path)
const FOLDER_FIELDS = ['path', 'directory', 'cwd'];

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

lib.main(HOOK, input => {
  const toolInput = lib.field(input, 'tool_input');
  if (!toolInput || typeof toolInput !== 'object') return;
  const toolName = String(lib.field(input, 'tool_name') || '').toLowerCase();
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const textFields = TEXT_FIELDS[toolName] || new Set();
  const directories = readDirectories(toolInput, cwd);
  for (const [name, value] of Object.entries(toolInput)) {
    if (typeof value !== 'string' || value === '' || textFields.has(name)) continue;
    const absolute = path.isAbsolute(value) && !/[*?[]/.test(value);
    const found = foreign.foreignRootIn(value) || foreign.foreignRootOfWord(value, directories)
      || (absolute && foreign.foreignRootOfPath(value));
    if (found) stop(`${value} belongs to another agent client`, foreign.ownCopyHint());
  }
});

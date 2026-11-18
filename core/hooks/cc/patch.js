'use strict';
// apply_patch texts ("*** Begin Patch" ... "*** End Patch") turned into the edit payloads pre-edit-write.js and
// post-edit-write.js read, one per file. Shared by the client adapters whose edit tool sends a patch text instead of a
// file path (Codex's apply_patch). Node built-ins only; no hook runs this file itself.
const path = require('path');

const PATCH_START = '*** Begin Patch';
// Codex trims the first line of a file's section before it reads it, so spaces around a header still name a file;
// inside an Update File section only a line that starts with *** ends the section, and a space-led line is context,
// so there a space-led header line stays a line of the current file (its + and - lines are not moved to another file).
const FILE_HEADER = /^\s*\*\*\* (Add|Update|Delete) File: (.+)$/;
const LEADING_SPACE = /^\s/;
const MOVE_HEADER = /^\s*\*\*\* Move to: (.+)$/;
// Fields a tool input may carry the patch text in (Codex: command).
const PATCH_FIELDS = ['command', 'input', 'patch', 'patchText'];

const isText = value => typeof value === 'string' && value !== '';

// File paths and the added and removed lines of a patch text ("*** Update File: path", "*** Move to: path",
// "+added", "-removed"), in patch order: [{ action, filePath, moveTo, added[], removed[] }].
function parsePatch(patchText) {
  const files = [];
  let current = null;
  for (const line of String(patchText || '').split(/\r?\n/)) {
    const isUpdateContext = current !== null && current.action === 'Update' && LEADING_SPACE.test(line);
    const header = isUpdateContext ? null : FILE_HEADER.exec(line);
    if (header) {
      current = { action: header[1], filePath: header[2].trim(), moveTo: null, added: [], removed: [] };
      files.push(current);
      continue;
    }
    const move = MOVE_HEADER.exec(line);
    if (move && current) {
      current.moveTo = move[1].trim();
      continue;
    }
    if (!current || line.startsWith('***') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) current.added.push(line.slice(1));
    else if (line.startsWith('-')) current.removed.push(line.slice(1));
  }
  return files;
}

// True when the text holds a patch (a "*** Begin Patch" line).
function hasPatch(text) {
  return typeof text === 'string' && text.includes(PATCH_START);
}

// The patch text of a tool input: the input itself when it is a text, else its first field that holds a patch; null
// when there is none.
function patchTextOf(toolInput) {
  if (typeof toolInput === 'string') return hasPatch(toolInput) ? toolInput : null;
  if (!toolInput || typeof toolInput !== 'object') return null;
  const field = PATCH_FIELDS.find(name => hasPatch(toolInput[name]));
  return field ? toolInput[field] : null;
}

// A patch path as the tool means it: a relative path is relative to the session's folder.
function resolveFrom(directory, filePath) {
  if (!isText(directory) || !isText(filePath)) return filePath;
  return path.resolve(directory, filePath);
}

// Claude-hook edit payloads ({ tool_name: 'Edit', tool_input: { file_path, old_string, new_string } }) for a patch
// text: one per file, and one more for the target of a move. includeDeleted = false leaves deleted files out (nothing
// is left to check after the edit).
function editPayloads(patchText, directory, { includeDeleted = true } = {}) {
  return parsePatch(patchText)
    .filter(file => includeDeleted || file.action !== 'Delete')
    .flatMap(file => [file.filePath, file.moveTo].filter(Boolean).map(target => ({
      tool_name: 'Edit',
      tool_input: { file_path: resolveFrom(directory, target), old_string: file.removed.join('\n'), new_string: file.added.join('\n') },
    })));
}

module.exports = { PATCH_START, editPayloads, hasPatch, parsePatch, patchTextOf };

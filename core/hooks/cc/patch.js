'use strict';
// apply_patch texts ("*** Begin Patch" ... "*** End Patch") turned into the edit payloads pre-edit-write.js and
// post-edit-write.js read, one per file. Shared by the client adapters whose edit tool sends a patch text instead of a
// file path (Codex's apply_patch). Node built-ins only; no hook runs this file itself.
const path = require('path');

const PATCH_START = '*** Begin Patch';
// Codex trims the first line of a file's section before it reads it, so spaces around a header still name a file;
// inside an Update File section only a line that starts with *** ends the section, and a space-led line is context,
// so there a space-led header line stays a line of the current file (its + and - lines are not moved to another file).
// Rust's str::trim also strips U+0085 (next line), which the JS \s lacks.
const WHITESPACE = '[\\s\\u0085]';
const FILE_HEADER = new RegExp(`^${WHITESPACE}*\\*\\*\\* (Add|Update|Delete) File: (.+?)${WHITESPACE}*$`);
const LEADING_SPACE = /^\s/;
const MOVE_HEADER = new RegExp(`^${WHITESPACE}*\\*\\*\\* Move to: (.+?)${WHITESPACE}*$`);
// Fields a tool input may carry the patch text in (Codex: command).
const PATCH_FIELDS = ['command', 'input', 'patch', 'patchText'];

const isText = value => typeof value === 'string' && value !== '';

// File paths and the added and removed lines of a patch text ("*** Update File: path", "*** Move to: path",
// "+added", "-removed"), in patch order: [{ action, filePath, moveTo, moveTargets[], added[], removed[], hunks[] }].
// moveTo is the move line Codex reads (the line right after an Update header). moveTargets lists every move-like line of
// the section, a space-led context line included, so a target Codex might still use is never left unchecked. hunks
// splits the changed lines at each @@ and *** line: [{ removed[], added[] }].
function parsePatch(patchText) {
  const files = [];
  let current = null;
  let openHunk = null;
  let expectMove = false;
  for (const line of String(patchText || '').split(/\r?\n/)) {
    const afterHeader = expectMove;
    expectMove = false;
    const isUpdateContext = current !== null && current.action === 'Update' && LEADING_SPACE.test(line);
    const header = isUpdateContext ? null : FILE_HEADER.exec(line);
    if (header) {
      current = { action: header[1], filePath: header[2], moveTo: null, moveTargets: [], added: [], removed: [], hunks: [] };
      files.push(current);
      openHunk = null;
      expectMove = header[1] === 'Update';
      continue;
    }
    const move = MOVE_HEADER.exec(line);
    if (move && current) {
      current.moveTargets.push(move[1]);
      if (afterHeader && current.moveTo === null) current.moveTo = move[1];
      openHunk = null;
      continue;
    }
    if (!current) continue;
    if (line.startsWith('***') || line.startsWith('@@')) {
      openHunk = null;
      continue;
    }
    const isAdded = line.startsWith('+');
    if (!isAdded && !line.startsWith('-')) continue;
    if (!openHunk) {
      openHunk = { removed: [], added: [] };
      current.hunks.push(openHunk);
    }
    (isAdded ? current.added : current.removed).push(line.slice(1));
    (isAdded ? openHunk.added : openHunk.removed).push(line.slice(1));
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

// The Claude-hook payload of one patched file at one path. An added file is a Write of its whole text (Codex ends each
// + line with a newline), so the checks compare it with the file's current text as they do for any Write; an update is
// an Edit with one old/new pair per hunk, so a silencer moved from one hunk to another still counts as added.
function payloadFor(file, target, directory) {
  const filePath = resolveFrom(directory, target);
  if (file.action === 'Add') {
    return { tool_name: 'Write', tool_input: { file_path: filePath, content: file.added.map(line => `${line}\n`).join('') } };
  }
  const edits = file.hunks.map(hunk => ({ old_string: hunk.removed.join('\n'), new_string: hunk.added.join('\n') }));
  return { tool_name: 'Edit', tool_input: { file_path: filePath, edits } };
}

// Claude-hook edit payloads ({ tool_name, tool_input: { file_path, content | edits } }, see payloadFor) for a patch
// text: one per file, and one more for each move target. includeDeleted = false leaves deleted files out (nothing
// is left to check after the edit).
function editPayloads(patchText, directory, { includeDeleted = true } = {}) {
  return parsePatch(patchText)
    .filter(file => includeDeleted || file.action !== 'Delete')
    .flatMap(file => [file.filePath, ...new Set([file.moveTo, ...file.moveTargets])]
      .filter(Boolean)
      .map(target => payloadFor(file, target, directory)));
}

module.exports = { PATCH_START, editPayloads, hasPatch, parsePatch, patchTextOf };

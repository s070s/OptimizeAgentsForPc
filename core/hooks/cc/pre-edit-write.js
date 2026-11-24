'use strict';
// PreToolUse for Edit, MultiEdit, Write and NotebookEdit (a client with other edit tools has its plugin map
// their arguments to file_path, old_string, new_string and content): blocks lockfiles, secret files,
// generated files, check-silencing code, files in another agent client's folders (client.json foreignRoots) and the
// installed guards (<config dir>/hooks/, client.json guardFiles).
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = 'pre-edit-write';
const lib = require('./boot').loadLib(HOOK, 'refuse');
const foreign = lib.foreign;
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock',
  'bun.lockb', 'uv.lock', 'poetry.lock', 'pipfile.lock', 'cargo.lock', 'composer.lock', 'gemfile.lock', 'go.sum',
  'packages.lock.json', 'flake.lock', 'deno.lock', 'pdm.lock', 'pixi.lock', 'pubspec.lock', 'podfile.lock', 'mix.lock', 'paket.lock',
  'gradle.lockfile']);
// coverage and obj are git-ignored where a project generates them (isGitIgnored below), and are real source folders elsewhere
const GENERATED_SEGMENTS = new Set(['node_modules', '.next']);
const GENERATED_NAME = /\.g\.cs$|\.Designer\.cs$|\.generated\.|\.min\.(js|css)$/i;
// only on a comment line: a doc that mentions generated output in prose is no generated file
const GENERATED_MARKER = /^\s*(\/\/|#|\/\*|\*|<!--|--|;|'|"""|''')[^\n]*(auto-generated|@generated|do not edit)/im;
// the marker is looked for in the first lines, read in chunks of this size up to the maximum
const MARKER_CHUNK_BYTES = 64 * 1024;
const MARKER_READ_MAX_BYTES = 1024 * 1024;
const LINE_FEED = 0x0a;
// whole-file silencing check: a larger file is checked by its changed texts only
const WHOLE_FILE_CHECK_MAX_BYTES = 16 * 1024 * 1024;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// the client's local instruction file (client.json localInstructionFile) is git-ignored on purpose
const IGNORED_BUT_EDITABLE = new RegExp(`^(${escapeRegExp(lib.client.localInstructionFile)}|settings\\.local\\.json)$|\\.local\\.`, 'i');

// A git-ignored file the agent may still edit: the ones above, and the dev-server config <settings folder>/launch.json
// (the rules point the agent at it, and a project may ignore its whole settings folder).
function isIgnoredButEditable(filePath, name) {
  if (IGNORED_BUT_EDITABLE.test(name)) return true;
  const folder = foreign.projectSettingsFolder();
  const parent = path.basename(path.dirname(filePath));
  return folder !== null && name.toLowerCase() === 'launch.json' && parent.toLowerCase() === folder.toLowerCase();
}

const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte', '.py', '.cs', '.rs', '.go', '.java', '.kt',
  '.ipynb']);
// Counted per pattern, so that swapping one silencer for another is still an addition.
// .skip counts when unconditional: skip(), skip(true, ...), a title string first, or a title then a function
// (anything but a string). Playwright's conditional skip(condition, 'reason') stays allowed.
const SILENCING_PATTERNS = [
  /(\/\/|\/\*|#)[^\n]*?@ts-(ignore)/,
  /(\/\/|\/\*|#)[^\n]*?@ts-(nocheck)/,
  /(\/\/|\/\*|#)[^\n]*?eslint-disable/,
  /\b(it|test|describe|suite|context)\.only\(/,
  /\b(it|test|describe|suite|context)\.skip\(\s*(\)|['"`]|true\b|[\w$.]+\s*,\s*[\w$(])/,
  /\bx(it|describe|test)\(/,
  // JS/TS: more silencers and Playwright's fixme
  /(\/\/|\/\*|#)[^\n]*?@ts-expect-error/,
  /(\/\/|\/\*)[^\n]*?biome-ignore/,
  /\b(it|test)\.fixme\(/,
  // Python: comment pragmas and test-skipping decorators
  /#\s*noqa\b/,
  /#\s*type:\s*ignore\b/,
  /#\s*pylint:\s*disable\b/,
  /\bpytest\.mark\.skip(if)?\b/,
  /@unittest\.skip(If|Unless)?\b/,
  // C#: pragma at the line start, skipped xUnit tests, NUnit/MSTest [Ignore]
  /^[ \t]*#pragma\s+warning\s+disable\b/m,
  /\[(Fact|Theory)\s*\([^\])\n]*\bSkip\s*=/,
  /\[Ignore\b/,
  // Rust: attributes only (#[...] / #![...])
  /#\[ignore\b/,
  /#!?\[allow\(/,
  // Go: nolint comments and unconditional t.Skip
  /\/\/\s*nolint\b/,
  /\bt\.Skip\(/,
  // Java/Kotlin: annotations at a word start, so e-mail-like text and plain words do not trip
  /(?:^|\s)@(Disabled|Ignore|SuppressWarnings)\b/m,
];
const MARKER_LINES = 5;

// The pattern's own flags stay (m lets ^ match at every line start), plus g to count every match.
function countMatches(pattern, text) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return (text.match(new RegExp(pattern.source, flags)) || []).length;
}

function addsSilencing(before, after) {
  return SILENCING_PATTERNS.some(pattern => countMatches(pattern, after) > countMatches(pattern, before));
}

function readCurrentContent(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

// cell-N: how NotebookEdit names the Nth cell (from 0) of a notebook whose cells have no id (nbformat 4.4)
const CELL_INDEX_ID = /^cell-(\d+)$/;

// The cell a NotebookEdit cell_id names: by its id, else by its cell-N place; null when none matches.
function findCell(cells, cellId) {
  if (typeof cellId !== 'string' || cellId === '') return null;
  const byId = cells.find(candidate => candidate && candidate.id === cellId);
  if (byId) return byId;
  const index = CELL_INDEX_ID.exec(cellId);
  const byIndex = index ? cells[Number(index[1])] : null;
  return byIndex && !byIndex.id ? byIndex : null;
}

// The current source of a notebook cell; '' when the notebook, the cell or its source cannot be read.
function readCellSource(notebookPath, cellId) {
  try {
    const notebook = JSON.parse(readCurrentContent(notebookPath));
    const cell = findCell(Array.isArray(notebook.cells) ? notebook.cells : [], cellId);
    const source = cell ? cell.source : '';
    return Array.isArray(source) ? source.join('') : String(source || '');
  } catch {
    return '';
  }
}

// [old, new] text pairs of this tool call: only silencing code that is added counts, an Edit may keep existing one.
// NotebookEdit replaces (or inserts) one cell: its new_source against that cell's current source.
function changedTexts(toolInput, filePath) {
  const asText = value => (typeof value === 'string' ? value : '');
  const edits = Array.isArray(toolInput.edits) ? toolInput.edits : [toolInput];
  // a null or non-object edit carries no text
  const pairs = edits.filter(edit => edit && typeof edit === 'object')
    .map(edit => [asText(edit.old_string), asText(edit.new_string)]);
  if (typeof toolInput.content === 'string') pairs.push([readCurrentContent(filePath), toolInput.content]);
  if (typeof toolInput.new_source === 'string') {
    const before = toolInput.edit_mode === 'insert' ? '' : readCellSource(filePath, toolInput.cell_id);
    pairs.push([before, toolInput.new_source]);
  }
  // an edit that finishes a silencer whose start is already in the file (// @ts-fo -> ignore) shows only against the whole text
  if (typeof toolInput.content !== 'string' && typeof toolInput.new_source !== 'string' && isWholeFileCheckable(filePath)) {
    const before = readCurrentContent(filePath).replace(/\r\n/g, '\n');
    pairs.push([before, resultingText(toolInput, before)]);
  }
  return pairs;
}

function isWholeFileCheckable(filePath) {
  try {
    const stats = fs.statSync(filePath);
    return stats.isFile() && stats.size <= WHOLE_FILE_CHECK_MAX_BYTES;
  } catch {
    return false;
  }
}

function nearestExistingDir(filePath) {
  let directory = path.dirname(filePath);
  while (!fs.existsSync(directory)) {
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
  return directory;
}

// Long-form, forward-slash, lower-case path; the existing part of its folder is resolved (foreign.canonical) so 8.3
// short names expand. The file's own name stays as given: a link at the file is not followed.
function canonical(filePath) {
  const resolved = path.join(foreign.canonical(path.dirname(filePath)), path.basename(filePath));
  return lib.normalizeSlashes(resolved).toLowerCase();
}

// The canonical form of each folder, ending in a slash, so a path under it starts with it.
function prefixesOf(folders) {
  return folders.map(folder => canonical(path.join(folder, 'x')).replace(/x$/, ''));
}

// The client's own temp folders (foreign.tempFolders: the same list the foreign-root checks use), each with a trailing slash.
function ownTempPrefixes() {
  return prefixesOf(foreign.tempFolders().map(temp => path.join(temp, lib.client.tempName)));
}

// client.json readOnlyModes (optional; Claude Code's plan mode): the permission modes in which no dialog guards an
// edit any more (permission-request.js approves them all), so this hook refuses every edit there except in the
// client's own config dir (the plan file, memory files) and temp folder (scratch). A plans folder moved elsewhere
// (Claude Code's plansDirectory setting) is not known here.
function isReadOnlyMode(mode) {
  return (lib.client.readOnlyModes || []).includes(mode);
}

// The installed guards (<config dir>/hooks/ and client.json guardFiles, foreign.guardRootOfPath) are built by
// install.ps1 from the set-up repo, so no edit changes one, in any mode: Bypass approves every dialog, and an edited
// guard would let the next command through unchecked.
// the agent does not rebuild the guards itself: install.ps1 is the owner's step
const GUARD_HINT = 'ask me (install.ps1 rebuilds it from the set-up repo)';

// The file's text after this tool call: a Write's content, or the current text with each edit applied in turn (an
// old_string the text lacks changes nothing, as the client then refuses the edit). Line ends are compared as \n.
function resultingText(toolInput, current) {
  if (typeof toolInput.content === 'string') return toolInput.content;
  const unixLines = text => text.replace(/\r\n/g, '\n');
  const edits = Array.isArray(toolInput.edits) ? toolInput.edits : [toolInput];
  let text = unixLines(current);
  for (const edit of edits) {
    if (!edit || typeof edit !== 'object' || typeof edit.old_string !== 'string' || typeof edit.new_string !== 'string') continue;
    const oldText = unixLines(edit.old_string);
    const newText = unixLines(edit.new_string);
    if (oldText === '') text = `${newText}${text}`;
    else if (edit.replace_all === true) text = text.split(oldText).join(newText);
    else if (text.includes(oldText)) text = text.replace(oldText, () => newText);
  }
  return text;
}

// The guard switches (client.json guardSwitches) a settings text sets to true; null when the text is no JSON.
function switchesOn(text) {
  try {
    const settings = JSON.parse(text.replace(/^﻿/, ''));
    return lib.client.guardSwitches.filter(name => settings && typeof settings === 'object' && settings[name] === true);
  } catch {
    return null;
  }
}

// True when a text that is no JSON still names a guard switch (\uXXXX escapes read as their characters).
function namesGuardSwitch(text) {
  const decoded = text.replace(/\\u([0-9a-f]{4})/gi, (match, code) => String.fromCharCode(parseInt(code, 16))).toLowerCase();
  return lib.client.guardSwitches.some(name => decoded.includes(name.toLowerCase()));
}

// True when the tool call leaves a settings file with a guard switch set to true that was not before. The resulting
// file is parsed as JSON, so escapes ("disableAllHooks") and an edit of the value alone (false -> true) count;
// a result that does not parse but names a switch is refused too.
function addsGuardSwitch(toolInput, filePath) {
  if ((lib.client.guardSwitches || []).length === 0) return false;
  const before = readCurrentContent(filePath);
  const afterText = resultingText(toolInput, before);
  const after = switchesOn(afterText);
  if (after === null) return namesGuardSwitch(afterText);
  const wasOn = switchesOn(before) || [];
  return after.some(name => !wasOn.includes(name));
}

// How the client opens a file path: ~ is the home folder, /c/... is drive C (the Git Bash form), a set environment
// variable (%NAME%, ${NAME}, $NAME) is its value, and a relative path lies in the session's folder.
function clientPath(filePath, cwd) {
  const expanded = filePath
    .replace(/%([A-Za-z_]\w*)%|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (match, ...names) => {
      const value = process.env[names.slice(0, 3).find(Boolean)];
      return value === undefined || value === '' ? match : value;
    })
    .replace(/^~(?=[\\/]|$)/, os.homedir())
    .replace(/^[\\/]([a-z])(?=[\\/]|$)/i, '$1:');
  return path.isAbsolute(expanded) || typeof cwd !== 'string' || cwd === '' ? expanded : path.resolve(cwd, expanded);
}

function isGitIgnored(filePath) {
  const directory = nearestExistingDir(filePath);
  if (!directory) return false;
  const relative = lib.normalizeSlashes(path.relative(directory, filePath));
  return lib.run('git', ['-C', directory, 'check-ignore', '-q', '--', relative]).status === 0;
}

// The first MARKER_LINES lines of the file, read in chunks until they are complete (at most MARKER_READ_MAX_BYTES, so a
// huge file or a file without line ends is not read whole); '' when it cannot be read.
function readHead(filePath) {
  let descriptor;
  try {
    if (!fs.statSync(filePath).isFile()) return '';
    descriptor = fs.openSync(filePath, 'r');
    const chunks = [];
    let position = 0;
    let lineEnds = 0;
    while (position < MARKER_READ_MAX_BYTES && lineEnds < MARKER_LINES) {
      const buffer = Buffer.alloc(MARKER_CHUNK_BYTES);
      const bytesRead = fs.readSync(descriptor, buffer, 0, MARKER_CHUNK_BYTES, position);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      lineEnds += buffer.subarray(0, bytesRead).filter(byte => byte === LINE_FEED).length;
      position += bytesRead;
    }
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).slice(0, MARKER_LINES).join('\n');
  } catch {
    return '';
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function hasGeneratedMarker(filePath) {
  return GENERATED_MARKER.test(readHead(filePath));
}

// Why the file counts as not hand-written: 'generated' (folder, name or marker), 'ignored' (git-ignored only), else null.
function generatedKind(filePath, name) {
  const segments = lib.normalizeSlashes(filePath).split('/');
  if (segments.some(segment => GENERATED_SEGMENTS.has(segment.toLowerCase()))) return 'generated';
  if (GENERATED_NAME.test(name)) return 'generated';
  if (!isIgnoredButEditable(filePath, name) && isGitIgnored(filePath)) return 'ignored';
  return hasGeneratedMarker(filePath) ? 'generated' : null;
}

// How the file system opens the path as written: only ~ is expanded; . and .. and a relative path are resolved
// lexically, so a variable name or a /x/ drive form in it is just a folder name here.
function literalPath(filePath, cwd) {
  const homeExpanded = filePath.replace(/^~(?=[\\/]|$)/, os.homedir());
  return path.resolve(typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd(), homeExpanded);
}

const PARENT_SEGMENT = /(^|[\\/])\.\.([\\/]|$)/;

// The guards that refuse a path for where it leads: another client's folder, an installed guard, a settings file
// that would switch the hooks off.
function checkPlacement(reading, givenPath, toolInput) {
  // \\?\ prefixes, 8.3 short names and junctions are resolved first
  if (foreign.foreignRootOfPath(reading)) {
    stop(`${givenPath} belongs to another agent client`, foreign.ownCopyHint());
  }
  // the same path handling: \\?\, the loopback share, 8.3 short names, trailing dots, an NTFS stream
  if (foreign.guardRootOfPath(reading)) stop(`${givenPath} is an installed guard file`, GUARD_HINT);
  // a project's settings file wins over the user's: a guard switch turned on there switches every guard off
  if (foreign.isSwitchSettingsFile(reading) && addsGuardSwitch(toolInput, reading)) {
    stop(`${givenPath} would switch every hook off (${lib.client.guardSwitches.join(', ')})`, 'ask me');
  }
}

lib.main(HOOK, input => {
  const toolInput = lib.field(input, 'tool_input');
  // NotebookEdit names its file notebook_path
  const givenPath = lib.field(toolInput, 'file_path') || lib.field(toolInput, 'notebook_path');
  if (typeof givenPath !== 'string' || givenPath === '') return;
  // every check sees the file the client opens: ~, /c/ and variables expanded
  const filePath = clientPath(givenPath, lib.field(input, 'cwd'));
  // The client may expand a variable or a /x/ form where the file system does not, and Windows resolves a .. after it
  // lexically: a path like proj/$TEMP/../../.codex/x leads into another folder than the expanded reading shows. The
  // placement guards check both readings (the second only when it differs).
  const literal = literalPath(givenPath, lib.field(input, 'cwd'));
  const readings = path.resolve(filePath).toLowerCase() === literal.toLowerCase() ? [filePath] : [filePath, literal];
  for (const reading of readings) checkPlacement(reading, givenPath, toolInput);
  // an allowance (the plan file, scratch folders) needs every reading inside it; a path without .. lies in one place
  const targets = (PARENT_SEGMENT.test(givenPath) ? readings : [filePath]).map(canonical);
  const configPrefixes = prefixesOf([lib.configDir()]);
  const tempPrefixes = ownTempPrefixes();
  const mode = lib.field(input, 'permission_mode');
  const isInside = prefixes => targets.every(target => prefixes.some(prefix => target.startsWith(prefix)));
  if (isReadOnlyMode(mode) && !isInside([...configPrefixes, ...tempPrefixes])) {
    stop(`${mode} mode is read-only: ${givenPath} is changed after the plan is approved`, 'write only the plan file until then');
  }
  if (isInside([...configPrefixes, ...tempPrefixes.map(prefix => `${prefix}new/`)])) return;

  const name = path.basename(lib.normalizeSlashes(filePath));
  if (LOCKFILES.has(name.toLowerCase())) stop('lockfiles are generated', 'regenerate with the package manager');
  // the whole path: an 8.3 short name (ENV~1) is resolved and a trailing \ or \. dropped
  if (lib.secrets.isSecretPath(filePath)) stop('secret file', 'leave secret files to me ("Steps only I can do")');
  const kind = generatedKind(filePath, name);
  if (kind === 'generated') stop('generated file', 'regenerate instead');
  if (kind === 'ignored') stop('git-ignored file', 'edit the source it is built from; for a hand-written ignored file, ask me');

  if (!CODE_EXTENSIONS.has(path.extname(name).toLowerCase())) return;
  if (changedTexts(toolInput, filePath).some(([before, after]) => addsSilencing(before, after))) {
    stop('code silences a check or focuses/skips tests', 'fix the root cause or ask');
  }
}, { failClosed: true });

function stop(rule, replacement) {
  lib.block(HOOK, rule, replacement);
}

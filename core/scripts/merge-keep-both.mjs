// Resolves diff3 merge conflicts in append-only files (test lists, appendices, logs) by keeping both sides. Usage:
//   node {{agents:config-dir}}/scripts/merge-keep-both.mjs <file>...
// Each block (<<<<<<< ours, ||||||| base, =======, >>>>>>> theirs) becomes ours followed by what theirs added, with one
// blank line between them when ours does not end with one. That holds only when the base is empty or a prefix of both
// sides (both sides only appended); the base is then kept once. Any other block, two-way markers (no ||||||| section:
// set merge.conflictStyle=diff3 and redo the merge), unfinished blocks, a marker line outside a block and a file with
// no block (e.g. a non-default conflict-marker-size) are refused: no file is written, and the refusal names the file
// and line. Files are written next to the target first and renamed over it only when every write worked. Line
// endings (CRLF or LF) and a BOM are kept. Exit code: 0 all resolved (the blocks per file are printed), 1 refused,
// unreadable or unwritable file, 2 usage error.
import fs from 'node:fs';

const REFUSED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const USAGE_TEXT = 'usage: node merge-keep-both.mjs <file>...';
const BOM = '﻿';
const START_MARKER = /^<{7}( |$)/;
const BASE_MARKER = /^\|{7}( |$)/;
const MIDDLE_MARKER = /^={7}$/;
const END_MARKER = /^>{7}( |$)/;
const TWO_WAY_HINT = 'two-way markers (no ||||||| base section): set merge.conflictStyle=diff3 '
  + '(git config merge.conflictStyle diff3) and redo the merge, or for this file run git checkout --conflict=diff3 <file>, '
  + 'then run this again';
const TEMP_SUFFIX = '.merge-keep-both.tmp';

// A reason to leave the files alone; `line` is the 1-based line it concerns (0 when it concerns the whole file).
class Refusal extends Error {
  constructor(message, line = 0) {
    super(message);
    this.line = line;
  }
}

// Lines with their own ending: [{ text, eol }]; the last line has eol '' when the file does not end with a newline.
function splitLines(text) {
  const lines = [];
  for (const match of text.matchAll(/([^\r\n]*)(\r\n|\n|$)/g)) {
    if (match[0] === '' && match.index >= text.length) break;
    lines.push({ text: match[1], eol: match[2] });
  }
  return lines;
}

function isBlank(line) {
  return line.text.trim() === '';
}

function startsWith(lines, prefix) {
  return prefix.length <= lines.length && prefix.every((line, index) => line.text === lines[index].text);
}

// ours, then what theirs added after the base, one blank line between them; throws Refusal when not append-only.
function resolveBlock(block, fileEol) {
  const { ours, base, theirs } = block;
  if (!startsWith(ours, base) || !startsWith(theirs, base)) {
    throw new Refusal('the base is not the start of both sides, so this is not an append-only conflict', block.line);
  }
  const added = theirs.slice(base.length);
  const needsBlank = ours.length > 0 && added.length > 0 && !isBlank(ours[ours.length - 1]);
  const separator = needsBlank ? [{ text: '', eol: ours[ours.length - 1].eol || fileEol }] : [];
  return [...ours, ...separator, ...added];
}

// Reads the blocks and returns the lines of the resolved file and the number of blocks resolved.
function resolveLines(lines, fileEol) {
  const output = [];
  let block = null;
  let resolved = 0;
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (START_MARKER.test(line.text)) {
      if (block) throw new Refusal(`a conflict block starts inside the block from line ${block.line}`, lineNumber);
      block = { line: lineNumber, ours: [], base: [], theirs: [], part: 'ours' };
    } else if (!block) {
      // a marker left outside a block (a theirs line that looked like >>>>>>>) would stay in the file
      if (BASE_MARKER.test(line.text) || END_MARKER.test(line.text)) {
        throw new Refusal('a conflict marker outside a conflict block', lineNumber);
      }
      output.push(line);
    } else if (BASE_MARKER.test(line.text) && block.part === 'ours') {
      block.part = 'base';
    } else if (MIDDLE_MARKER.test(line.text) && block.part === 'ours') {
      throw new Refusal(TWO_WAY_HINT, block.line);
    } else if (MIDDLE_MARKER.test(line.text) && block.part === 'base') {
      block.part = 'theirs';
    } else if (END_MARKER.test(line.text) && block.part === 'theirs') {
      output.push(...resolveBlock(block, fileEol));
      block = null;
      resolved++;
    } else if (END_MARKER.test(line.text)) {
      throw new Refusal(block.part === 'ours' ? TWO_WAY_HINT : 'the block ends before its ======= line', block.line);
    } else {
      block[block.part].push(line);
    }
  });
  if (block) throw new Refusal('the conflict block is never closed with >>>>>>>', block.line);
  return { lines: output, resolved };
}

// The resolved text of one file and how many blocks were resolved; throws Refusal.
function resolveFile(file) {
  let buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch (error) {
    throw new Refusal(`cannot read the file (${error.code || error.message})`);
  }
  const text = buffer.toString('utf8');
  // rewriting text that is not UTF-8 would change bytes outside the blocks
  if (!Buffer.from(text, 'utf8').equals(buffer)) throw new Refusal('the file is not valid UTF-8');
  const hasBom = text.startsWith(BOM);
  const body = hasBom ? text.slice(BOM.length) : text;
  const fileEol = body.includes('\r\n') ? '\r\n' : '\n';
  const { lines, resolved } = resolveLines(splitLines(body), fileEol);
  // markers of another size (conflict-marker-size) or a file git did not mark: nothing was resolved
  if (resolved === 0) throw new Refusal('no conflict block with 7-character markers found');
  const resolvedText = (hasBom ? BOM : '') + lines.map(line => line.text + line.eol).join('');
  return { resolvedText, resolved };
}

function main(files) {
  if (files.length === 0) {
    console.error(USAGE_TEXT);
    return USAGE_EXIT_CODE;
  }
  const results = [];
  for (const file of files) {
    try {
      results.push({ file, ...resolveFile(file) });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const where = error.line > 0 ? `${file}:${error.line}` : file;
      console.error(`merge-keep-both: refused, no file was changed. ${where}: ${error.message}`);
      return REFUSED_EXIT_CODE;
    }
  }
  const failure = writeAll(results);
  if (failure) {
    console.error(`merge-keep-both: ${failure}`);
    return REFUSED_EXIT_CODE;
  }
  for (const { file, resolved } of results) {
    console.log(`${file}: ${resolved} ${resolved === 1 ? 'block' : 'blocks'} resolved`);
  }
  return 0;
}

// Writes every file next to its target first and renames them over the targets only when all writes worked, so a
// failed write changes nothing. Returns null, or the message naming what failed and which files were already replaced.
function writeAll(results) {
  const temps = [];
  try {
    for (const { file, resolvedText } of results) {
      const temp = file + TEMP_SUFFIX;
      // Something already at the temp path is not ours to overwrite or remove.
      if (fs.existsSync(temp)) {
        removeTemps(temps);
        return `${temp} already exists, no file was changed`;
      }
      // Listed before the write, so a write that fails after creating the file (disk full) leaves no temp behind.
      temps.push(temp);
      fs.writeFileSync(temp, resolvedText, 'utf8');
    }
  } catch (error) {
    removeTemps(temps);
    return `write failed (${error.code || error.message}), no file was changed`;
  }
  const replaced = [];
  try {
    results.forEach(({ file }, index) => {
      fs.renameSync(temps[index], file);
      replaced.push(file);
    });
  } catch (error) {
    removeTemps(temps);
    const list = replaced.length > 0 ? replaced.join(', ') : 'none';
    return `could not replace a file (${error.code || error.message}); already resolved: ${list}`;
  }
  return null;
}

// Best effort: a temp file that is already gone (renamed) is not an error.
function removeTemps(temps) {
  for (const temp of temps) fs.rmSync(temp, { force: true });
}

process.exitCode = main(process.argv.slice(2));

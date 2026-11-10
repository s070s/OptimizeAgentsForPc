// Resolves diff3 merge conflicts in append-only files (test lists, appendices, logs) by keeping both sides. Usage:
//   node ~/.claude/scripts/merge-keep-both.mjs <file>...
// Each block (<<<<<<< ours, ||||||| base, =======, >>>>>>> theirs) becomes ours followed by what theirs added, with one
// blank line between them when ours does not end with one. That holds only when the base is empty or a prefix of both
// sides (both sides only appended); the base is then kept once. Any other block, two-way markers (no ||||||| section:
// set merge.conflictStyle=diff3 and redo the merge) and unfinished blocks are refused: no file is written, and the
// refusal names the file and line. Line endings (CRLF or LF) and a BOM are kept. Exit code: 0 all resolved (the
// blocks per file are printed), 1 refused or unreadable file, 2 usage error.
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
  + '(git config merge.conflictStyle diff3), redo the merge and run this again';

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
  // every file resolved: only now write, and only files that had blocks
  for (const { file, resolvedText, resolved } of results) {
    if (resolved > 0) fs.writeFileSync(file, resolvedText, 'utf8');
    console.log(`${file}: ${resolved} ${resolved === 1 ? 'block' : 'blocks'} resolved`);
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));

// Codex config.toml: the keys this repo sets live in one managed block between two comment lines,
//   # >>> tailor-agents ...      (start marker)
//   # owned: [["agents","searcher"], ...]   (the tables the block holds, as key paths)
//   # repo-keys: {"[\"agents\",\"searcher\"]": ["[\"description\"]", ...], ...}   (the key ids the repo wrote per table)
//   ...tables...
//   # <<< tailor-agents          (end marker)
// and everything outside the markers is the PC's own and stays byte for byte. Zero dependencies: a TOML 1.0 parser
// (validation, data and statement positions) is part of this file. Usage (JSON result on stdout, exit 0 unless the
// arguments are wrong (2) or export cannot read the file (1, with { error })):
//   node tools/toml-merge.mjs merge <live config.toml> <block template> [--omit <table key>]...
//       -> { state: created|merged|unchanged|refused, text, notes[], kept[] }; the file is not written
//   node tools/toml-merge.mjs export <live config.toml> <repo template> <spec.json>
//       -> { text, secretPaths[], notes[] }: the repo template with the live managed block's tables (sync.ps1)
//   node tools/toml-merge.mjs remove <live config.toml> [<block template>] [--remove-changed] [--keep <root>]...
//       -> { state: removed|unchanged|refused, text, notes[], kept[] }: the managed block taken out (uninstall.ps1);
//          with the template, repo values the PC changed stay and are named in kept, unless --remove-changed; the
//          repo tables under a --keep root (mcp_servers) stay whole as the PC's own
//   node tools/toml-merge.mjs check <file>   -> { valid, error? }
// merge: a missing or empty file gets the block alone; a file without markers gets the block before its first table
// (TOML keys above any table belong to the root table, so the block never goes above them); a file with markers gets
// its block replaced. Tables inside the old markers that the old owned list does not name (Codex appends the tables it
// writes, such as [hooks.state."..."] or [projects."..."], at the end of the file, which can be inside the markers)
// are moved below the end marker, never dropped. A table the PC defines itself is left as it is and the block's copy
// of it is dropped (named in kept). The result is parsed again and must hold exactly the PC's data plus the block's;
// any doubt refuses and leaves the file alone. A BOM and CRLF line endings are kept.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

export const START_MARKER = '# >>> tailor-agents';
export const END_MARKER = '# <<< tailor-agents';
// the marker name before the repo was renamed from OptimizeAgentsForPc (2026-12-20), at the start of a line
const FORMER_MARKER_LINE = /^# (>>>|<<<) optimize-agents(?=$|[\s:(])/gm;
export const OWNED_PREFIX = '# owned: ';
const REPO_KEYS_PREFIX = '# repo-keys: ';
const START_LINE = `${START_MARKER}: written by install.ps1 (TailorAgents), which rewrites everything up to the end marker; keep your own keys outside it`;
// Ends the start line when merge put a blank line above the block (the PC's text had none there), so remove takes that
// blank line out again and gives back the PC's text as it was.
const ADDED_BLANK_NOTE = ' (and the blank line above)';
const BOM = '﻿';
const USAGE_EXIT_CODE = 2;
const EXPORT_FAILED_EXIT_CODE = 1;

export class TomlError extends Error {
  constructor(message, line, column) {
    super(`line ${line}, column ${column}: ${message}`);
    this.line = line;
    this.column = column;
  }
}

// A TOML date, time or date-time, kept as its text.
export class TomlDateTime {
  constructor(text) {
    this.text = text;
  }
}

// --- parser

// table kinds: implicit (named on the way to a [header]), explicit ([header]), dotted (by a dotted key), inline ({ }),
// inline-dotted (by a dotted key inside { }, so a dotted key never extends a { } value written whole)
const TABLE_KINDS = new WeakMap();
// arrays of tables ([[header]]); every other array is static
const TABLE_ARRAYS = new WeakSet();

const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof TomlDateTime);
const hasKey = (table, key) => Object.prototype.hasOwnProperty.call(table, key);
const BARE_KEY_CHARACTER = /[A-Za-z0-9_-]/;
const VALUE_TOKEN = /[0-9A-Za-z_:.+-]+/y;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))?)?$/;
const LOCAL_TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/;
const DECIMAL_INTEGER = /^[+-]?(?:0|[1-9](?:_?\d)*)$/;
const PREFIXED_INTEGERS = [[/^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/, 16], [/^0o[0-7](?:_?[0-7])*$/, 8], [/^0b[01](?:_?[01])*$/, 2]];
const FLOAT = /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/;
const SPECIAL_FLOAT = /^[+-]?(?:inf|nan)$/;
const ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
const MAX_CODE_POINT = 0x10ffff;
const SURROGATES = [0xd800, 0xdfff];
const MAX_QUOTE_RUN = 5;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const FEBRUARY = 2;

const isLeapYear = year => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysInMonth = (year, month) => (month === FEBRUARY && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]);

function newTable(kind) {
  const table = Object.create(null);
  TABLE_KINDS.set(table, kind);
  return table;
}

// Control characters TOML allows nowhere outside multi-line strings (tab is allowed).
const isControl = character => {
  const code = character.charCodeAt(0);
  return (code < 0x20 && character !== '\t') || code === 0x7f;
};

class Parser {
  constructor(text) {
    this.text = text;
    this.pos = 0;
    this.root = newTable('explicit');
    this.statements = [];
  }

  fail(message, at = this.pos) {
    const before = this.text.slice(0, at);
    const line = before.split('\n').length;
    const column = at - before.lastIndexOf('\n');
    throw new TomlError(message, line, column);
  }

  peek(offset = 0) {
    return this.text[this.pos + offset];
  }

  startsWith(text) {
    return this.text.startsWith(text, this.pos);
  }

  expect(text) {
    if (!this.startsWith(text)) this.fail(`expected ${JSON.stringify(text)}`);
    this.pos += text.length;
  }

  skipSpaces() {
    while (this.peek() === ' ' || this.peek() === '\t') this.pos++;
  }

  // A newline (LF or CRLF) at pos: its length, else 0.
  newlineLength() {
    if (this.peek() === '\n') return 1;
    if (this.peek() === '\r' && this.peek(1) === '\n') return 2;
    return 0;
  }

  skipComment() {
    this.pos++;
    while (this.pos < this.text.length && this.newlineLength() === 0) {
      if (isControl(this.peek())) this.fail('control character in a comment');
      this.pos++;
    }
  }

  // After a key/value pair or a header: spaces, an optional comment, then a newline or the end.
  endLine() {
    this.skipSpaces();
    if (this.peek() === '#') this.skipComment();
    if (this.pos >= this.text.length) return;
    const length = this.newlineLength();
    if (length === 0) this.fail('expected the end of the line');
    this.pos += length;
  }

  // Spaces, newlines and comments (inside arrays).
  skipBlank() {
    for (;;) {
      this.skipSpaces();
      if (this.peek() === '#') { this.skipComment(); continue; }
      const length = this.newlineLength();
      if (length === 0) return;
      this.pos += length;
    }
  }

  parse() {
    let current = this.root;
    let currentKey = [];
    while (this.pos < this.text.length) {
      const start = this.pos;
      this.skipSpaces();
      if (this.pos >= this.text.length) break;
      const newline = this.newlineLength();
      if (newline > 0) { this.pos += newline; continue; }
      if (this.peek() === '\r') this.fail('carriage return without a line feed');
      if (this.peek() === '#') {
        const commentStart = this.pos;
        this.skipComment();
        const text = this.text.slice(commentStart, this.pos);
        this.endLine();
        this.statements.push({ kind: 'comment', text, start, end: this.pos });
        continue;
      }
      if (this.peek() === '[') {
        const isArray = this.peek(1) === '[';
        this.pos += isArray ? 2 : 1;
        this.skipSpaces();
        const key = this.parseKey();
        this.expect(isArray ? ']]' : ']');
        this.endLine();
        current = isArray ? this.defineTableArrayItem(key) : this.defineTable(key);
        currentKey = key;
        this.statements.push({ kind: isArray ? 'tableArray' : 'table', key, start, end: this.pos });
        continue;
      }
      const key = this.parseKey();
      this.expect('=');
      this.skipSpaces();
      const value = this.parseValue();
      this.assign(current, key, value, 'dotted', start);
      this.endLine();
      this.statements.push({ kind: 'pair', key, table: currentKey, start, end: this.pos });
    }
    return { data: this.root, statements: this.statements };
  }

  parseKey() {
    const segments = [];
    for (;;) {
      this.skipSpaces();
      const character = this.peek();
      if (character === '"') segments.push(this.parseBasicString());
      else if (character === "'") segments.push(this.parseLiteralString());
      else {
        const start = this.pos;
        while (this.pos < this.text.length && BARE_KEY_CHARACTER.test(this.peek())) this.pos++;
        if (this.pos === start) this.fail('expected a key');
        segments.push(this.text.slice(start, this.pos));
      }
      this.skipSpaces();
      if (this.peek() !== '.') return segments;
      this.pos++;
    }
  }

  // The table one step down a [header]'s path: created as implicit when missing, the last item of an array of tables.
  descendForHeader(table, key, at) {
    if (!hasKey(table, key)) {
      const created = newTable('implicit');
      table[key] = created;
      return created;
    }
    const existing = table[key];
    if (Array.isArray(existing)) {
      if (!TABLE_ARRAYS.has(existing)) this.fail(`${key} is an array, not a table`, at);
      return existing[existing.length - 1];
    }
    if (!isTable(existing)) this.fail(`${key} is a value, not a table`, at);
    if (TABLE_KINDS.get(existing) === 'inline') this.fail(`${key} is an inline table and cannot be extended`, at);
    return existing;
  }

  defineTable(keys) {
    const at = this.pos;
    let table = this.root;
    for (const key of keys.slice(0, -1)) table = this.descendForHeader(table, key, at);
    const last = keys[keys.length - 1];
    if (!hasKey(table, last)) {
      const created = newTable('explicit');
      table[last] = created;
      return created;
    }
    const existing = table[last];
    if (isTable(existing) && TABLE_KINDS.get(existing) === 'implicit') {
      TABLE_KINDS.set(existing, 'explicit');
      return existing;
    }
    return this.fail(`table [${keys.join('.')}] is defined more than once`, at);
  }

  defineTableArrayItem(keys) {
    const at = this.pos;
    let table = this.root;
    for (const key of keys.slice(0, -1)) table = this.descendForHeader(table, key, at);
    const last = keys[keys.length - 1];
    const item = newTable('explicit');
    if (!hasKey(table, last)) {
      const list = [item];
      TABLE_ARRAYS.add(list);
      table[last] = list;
      return item;
    }
    const existing = table[last];
    if (!Array.isArray(existing) || !TABLE_ARRAYS.has(existing)) this.fail(`[[${keys.join('.')}]] names something that is not an array of tables`, at);
    existing.push(item);
    return item;
  }

  // key = value into a table; the tables a dotted key passes are created with the given kind.
  assign(table, keys, value, dottedKind, at) {
    let current = table;
    for (const key of keys.slice(0, -1)) {
      if (!hasKey(current, key)) {
        const created = newTable(dottedKind);
        current[key] = created;
        current = created;
        continue;
      }
      const existing = current[key];
      if (!isTable(existing) || TABLE_KINDS.get(existing) !== dottedKind) this.fail(`a dotted key cannot add to ${key}: it is defined elsewhere`, at);
      current = existing;
    }
    const last = keys[keys.length - 1];
    if (hasKey(current, last)) this.fail(`key ${keys.join('.')} is defined more than once`, at);
    current[last] = value;
  }

  parseValue() {
    const character = this.peek();
    if (character === '"') return this.startsWith('"""') ? this.parseMultilineString('"""') : this.parseBasicString();
    if (character === "'") return this.startsWith("'''") ? this.parseMultilineString("'''") : this.parseLiteralString();
    if (character === '[') return this.parseArray();
    if (character === '{') return this.parseInlineTable();
    if (this.startsWith('true') && !BARE_KEY_CHARACTER.test(this.peek(4) || '')) { this.pos += 4; return true; }
    if (this.startsWith('false') && !BARE_KEY_CHARACTER.test(this.peek(5) || '')) { this.pos += 5; return false; }
    return this.parseScalar();
  }

  // Numbers, dates and times: one token (a date and a time may be joined by one space).
  parseScalar() {
    const start = this.pos;
    VALUE_TOKEN.lastIndex = this.pos;
    const match = VALUE_TOKEN.exec(this.text);
    if (!match) this.fail('expected a value');
    let token = match[0];
    this.pos += token.length;
    if (DATE_ONLY.test(token) && this.peek() === ' ' && /\d{2}:/.test(this.text.slice(this.pos + 1, this.pos + 4))) {
      VALUE_TOKEN.lastIndex = this.pos + 1;
      const time = VALUE_TOKEN.exec(this.text);
      token = `${token} ${time[0]}`;
      this.pos += 1 + time[0].length;
    }
    if (DECIMAL_INTEGER.test(token)) return BigInt(token.replace(/_/g, ''));
    for (const [pattern, radix] of PREFIXED_INTEGERS) {
      if (pattern.test(token)) return BigInt(`0${'xob'[[16, 8, 2].indexOf(radix)]}${token.slice(2).replace(/_/g, '')}`);
    }
    if (SPECIAL_FLOAT.test(token)) return token.endsWith('nan') ? NaN : (token.startsWith('-') ? -Infinity : Infinity);
    if (FLOAT.test(token)) return Number(token.replace(/_/g, ''));
    if (this.isDateTime(token)) return new TomlDateTime(token);
    return this.fail(`not a TOML value: ${token}`, start);
  }

  isDateTime(token) {
    const date = DATE_TIME.exec(token);
    if (date) {
      const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] = date.map(Number);
      const timeOk = date[4] === undefined || (hour < 24 && minute < 60 && second <= 60);
      const offsetOk = date[7] === undefined || (offsetHour < 24 && offsetMinute < 60);
      const monthOk = month >= 1 && month <= 12;
      return monthOk && day >= 1 && day <= daysInMonth(year, month) && timeOk && offsetOk;
    }
    const time = LOCAL_TIME.exec(token);
    return Boolean(time) && Number(time[1]) < 24 && Number(time[2]) < 60 && Number(time[3]) <= 60;
  }

  parseEscape() {
    const at = this.pos;
    const character = this.peek(1);
    if (character in ESCAPES) { this.pos += 2; return ESCAPES[character]; }
    const length = character === 'u' ? 4 : character === 'U' ? 8 : 0;
    if (length === 0) this.fail(`invalid escape \\${character}`, at);
    const digits = this.text.slice(this.pos + 2, this.pos + 2 + length);
    if (!/^[0-9A-Fa-f]+$/.test(digits) || digits.length !== length) this.fail('invalid unicode escape', at);
    const codePoint = parseInt(digits, 16);
    if (codePoint > MAX_CODE_POINT || (codePoint >= SURROGATES[0] && codePoint <= SURROGATES[1])) this.fail('escape is not a unicode scalar value', at);
    this.pos += 2 + length;
    return String.fromCodePoint(codePoint);
  }

  parseBasicString() {
    const start = this.pos;
    this.pos++;
    let value = '';
    for (;;) {
      const character = this.peek();
      if (character === undefined || character === '\n' || character === '\r') this.fail('unterminated string', start);
      if (character === '"') { this.pos++; return value; }
      if (character === '\\') { value += this.parseEscape(); continue; }
      if (isControl(character)) this.fail('control character in a string');
      value += character;
      this.pos++;
    }
  }

  parseLiteralString() {
    const start = this.pos;
    this.pos++;
    const close = this.text.indexOf("'", this.pos);
    const lineEnd = this.text.slice(this.pos).search(/[\r\n]/);
    if (close === -1 || (lineEnd !== -1 && this.pos + lineEnd < close)) this.fail('unterminated string', start);
    const value = this.text.slice(this.pos, close);
    if ([...value].some(isControl)) this.fail('control character in a string');
    this.pos = close + 1;
    return value;
  }

  // """...""" (escapes, line-ending backslash) or '''...''' (raw); a newline right after the opening is dropped.
  parseMultilineString(delimiter) {
    const start = this.pos;
    const isBasic = delimiter === '"""';
    const quote = delimiter[0];
    this.pos += 3;
    this.pos += this.newlineLength();
    let value = '';
    for (;;) {
      if (this.pos >= this.text.length) this.fail('unterminated multi-line string', start);
      if (this.startsWith(delimiter)) {
        let run = 0;
        while (this.peek(run) === quote) run++;
        if (run > MAX_QUOTE_RUN) this.fail('too many quotes at the end of a multi-line string');
        value += quote.repeat(run - 3);
        this.pos += run;
        return value;
      }
      const newline = this.newlineLength();
      if (newline > 0) { value += '\n'; this.pos += newline; continue; }
      const character = this.peek();
      if (isBasic && character === '\\') {
        if (this.skipLineEndingBackslash()) continue;
        value += this.parseEscape();
        continue;
      }
      if (isControl(character)) this.fail('control character in a string');
      value += character;
      this.pos++;
    }
  }

  // A backslash followed only by spaces up to the end of the line: it and every following space and newline go.
  skipLineEndingBackslash() {
    let probe = this.pos + 1;
    while (this.text[probe] === ' ' || this.text[probe] === '\t') probe++;
    const isNewline = this.text[probe] === '\n' || (this.text[probe] === '\r' && this.text[probe + 1] === '\n');
    if (!isNewline) return false;
    this.pos = probe;
    for (;;) {
      this.skipSpaces();
      const length = this.newlineLength();
      if (length === 0) return true;
      this.pos += length;
    }
  }

  parseArray() {
    this.pos++;
    const list = [];
    for (;;) {
      this.skipBlank();
      if (this.peek() === ']') { this.pos++; return list; }
      list.push(this.parseValue());
      this.skipBlank();
      if (this.peek() === ',') { this.pos++; continue; }
      if (this.peek() === ']') { this.pos++; return list; }
      this.fail('expected , or ] in an array');
    }
  }

  parseInlineTable() {
    this.pos++;
    const table = newTable('inline');
    this.skipSpaces();
    if (this.peek() === '}') { this.pos++; return table; }
    for (;;) {
      const at = this.pos;
      const key = this.parseKey();
      this.expect('=');
      this.skipSpaces();
      this.assign(table, key, this.parseValue(), 'inline-dotted', at);
      this.skipSpaces();
      if (this.peek() === ',') { this.pos++; this.skipSpaces(); continue; }
      if (this.peek() === '}') { this.pos++; return table; }
      this.fail('expected , or } in an inline table');
    }
  }
}

// The parsed data and the top-level statements ({ kind: comment|table|tableArray|pair, key, start, end }, offsets of
// whole lines) of a TOML text; throws TomlError.
export function parseToml(text) {
  return new Parser(text).parse();
}

// "a.\"b c\"" -> ["a", "b c"]
export function parseDottedKey(text) {
  const parser = new Parser(text);
  const key = parser.parseKey();
  if (parser.pos !== text.length) parser.fail('not a single key');
  return key;
}

// --- managed block

class Refusal extends Error {}

const keyId = key => JSON.stringify(key);
const startsWithKey = (key, prefix) => prefix.length <= key.length && prefix.every((segment, index) => key[index] === segment);

// The text cut into sections: the part before the first header (header null) and each header with everything up to
// the next header.
function sections(text, statements, from = 0, to = text.length) {
  const inside = statements.filter(statement => statement.start >= from && statement.end <= to);
  const headers = inside.filter(statement => statement.kind === 'table' || statement.kind === 'tableArray');
  const result = [];
  const firstHeader = headers.length > 0 ? headers[0].start : to;
  result.push({ key: null, kind: null, text: text.slice(from, firstHeader), statements: inside.filter(statement => statement.end <= firstHeader) });
  headers.forEach((header, index) => {
    const end = index + 1 < headers.length ? headers[index + 1].start : to;
    result.push({ key: header.key, kind: header.kind, text: text.slice(header.start, end), statements: inside.filter(statement => statement.start >= header.start && statement.end <= end) });
  });
  return result;
}

// The managed block of a parsed text: { start, end, bodyStart, bodyEnd, owned } or null without markers.
function findBlock(statements) {
  const comments = statements.filter(statement => statement.kind === 'comment');
  const starts = comments.filter(comment => comment.text.startsWith(START_MARKER));
  const ends = comments.filter(comment => comment.text.startsWith(END_MARKER));
  if (starts.length === 0 && ends.length === 0) return null;
  if (starts.length !== 1 || ends.length !== 1 || ends[0].start < starts[0].end) {
    throw new Refusal(`its "${START_MARKER}" and "${END_MARKER}" lines are not one pair in that order`);
  }
  const ownedLine = comments.find(comment => comment.start === starts[0].end && comment.text.startsWith(OWNED_PREFIX));
  let owned;
  try {
    owned = JSON.parse(ownedLine.text.slice(OWNED_PREFIX.length));
    if (!Array.isArray(owned) || !owned.every(key => Array.isArray(key) && key.every(segment => typeof segment === 'string'))) throw new Error('not a list of keys');
  } catch {
    throw new Refusal(`the "${OWNED_PREFIX.trim()}" line right after "${START_MARKER}" is missing or unreadable`);
  }
  // the repo's key names per table (an older block has no such line: every extra key then counts as the PC's)
  const repoKeysLine = comments.find(comment => comment.start === ownedLine.end && comment.text.startsWith(REPO_KEYS_PREFIX));
  let repoKeys = null;
  if (repoKeysLine) {
    try {
      repoKeys = JSON.parse(repoKeysLine.text.slice(REPO_KEYS_PREFIX.length));
      if (!isTable(repoKeys) || !Object.values(repoKeys).every(names => Array.isArray(names) && names.every(name => typeof name === 'string'))) throw new Error('not a map of key lists');
    } catch {
      throw new Refusal(`the "${REPO_KEYS_PREFIX.trim()}" line after "${OWNED_PREFIX.trim()}" is unreadable`);
    }
  }
  const addedBlank = starts[0].text.endsWith(ADDED_BLANK_NOTE);
  return { start: starts[0].start, end: ends[0].end, bodyStart: (repoKeysLine || ownedLine).end, bodyEnd: ends[0].start, owned, repoKeys, addedBlank };
}

// A value at a key path of parsed data: { found, value, blocked } (blocked: a non-table or an inline table, which no
// header may extend, sits on the way).
function lookUp(data, key) {
  let node = data;
  for (const segment of key) {
    if (Array.isArray(node) && TABLE_ARRAYS.has(node)) node = node[node.length - 1];
    if (!isTable(node) || TABLE_KINDS.get(node) === 'inline') return { found: false, blocked: true };
    if (!hasKey(node, segment)) return { found: false, blocked: false };
    node = node[segment];
  }
  return { found: true, value: node, blocked: false };
}

// The PC's data plus the block's tables, as a fresh tree (for the re-parse comparison).
function mergeData(base, addition) {
  const merged = Object.create(null);
  for (const key of Object.keys(base)) merged[key] = base[key];
  for (const key of Object.keys(addition)) {
    merged[key] = isTable(merged[key]) && isTable(addition[key]) ? mergeData(merged[key], addition[key]) : addition[key];
  }
  return merged;
}

const ensureNewline = text => (text === '' || text.endsWith('\n') ? text : `${text}\n`);

function blockText(blockSections, addedBlank = false) {
  const owned = blockSections.map(section => section.key);
  const body = ensureNewline(blockSections.map(section => section.text).join('')).replace(/\n+$/, '\n');
  // the key names the repo wrote per table, so a later install can tell a key the repo dropped from one the PC added
  const repoKeys = Object.fromEntries(blockSections.map(section => [keyId(section.key), section.repoKeys || repoKeyNames(section)]));
  return `${START_LINE}${addedBlank ? ADDED_BLANK_NOTE : ''}\n${OWNED_PREFIX}${JSON.stringify(owned)}\n${REPO_KEYS_PREFIX}${JSON.stringify(repoKeys)}\n${body}${END_MARKER}\n`;
}

// Where a new block goes in a file without markers: before the first header and the comment lines right above it.
function insertionPoint(statements, textLength) {
  const index = statements.findIndex(statement => statement.kind === 'table' || statement.kind === 'tableArray');
  if (index === -1) return textLength;
  let point = statements[index].start;
  for (let previous = index - 1; previous >= 0; previous--) {
    const statement = statements[previous];
    if (statement.kind !== 'comment' || statement.end !== point) break;
    point = statement.start;
  }
  return point;
}

// The block template's tables, without the omitted ones (and their sub-tables); refuses keys outside a table.
function templateSections(blockTemplate, omit) {
  const parsed = parseToml(blockTemplate);
  const [preamble, ...tables] = sections(blockTemplate, parsed.statements);
  if (preamble.statements.some(statement => statement.kind === 'pair')) throw new Refusal('the block template has keys outside a table');
  if (tables.some(section => section.kind !== 'table')) throw new Refusal('the block template may hold only [tables]');
  return tables.filter(section => !omit.some(prefix => startsWithKey(section.key, prefix)));
}

function detectLayout(rawText) {
  const hasBom = rawText.startsWith(BOM);
  const text = hasBom ? rawText.slice(1) : rawText;
  const crlfCount = (text.match(/\r\n/g) || []).length;
  const lfCount = (text.match(/\n/g) || []).length - crlfCount;
  return { hasBom, crlf: crlfCount > lfCount, raw: text, text: withCurrentMarkers(text.replace(/\r\n/g, '\n')) };
}

// A block written before the repo was renamed (2026-12-20) has the former marker lines: they count as the managed
// block's, and a merge writes them with the current name (raw keeps them, so the file reads as changed).
function withCurrentMarkers(text) {
  return text.replace(FORMER_MARKER_LINE, (match, arrows) => (arrows === '>>>' ? START_MARKER : END_MARKER));
}

const restoreLayout = (text, layout) => `${layout.hasBom ? BOM : ''}${layout.crlf ? text.replace(/\n/g, '\r\n') : text}`;

// The lines of a text with their endings ('\r\n', '\n', or '' for a last line without one).
const linesOf = text => (text.match(/[^\n]*\n|[^\n]+$/g) || []).map(line => {
  if (line.endsWith('\r\n')) return { text: line.slice(0, -2), ending: '\r\n' };
  if (line.endsWith('\n')) return { text: line.slice(0, -1), ending: '\n' };
  return { text: line, ending: '' };
});

// For each result line the index of the same original line, in order (a longest common subsequence); -1 for a new line.
// The unchanged lines before and after the block match one to one, so only the part between them is compared in full
// (a table of every line pair would cost seconds and hundreds of MB on a config with thousands of trust entries).
function matchLines(resultLines, originalLines) {
  const matches = new Array(resultLines.length).fill(-1);
  let prefix = 0;
  while (prefix < resultLines.length && prefix < originalLines.length && resultLines[prefix] === originalLines[prefix]) {
    matches[prefix] = prefix;
    prefix++;
  }
  let suffix = 0;
  while (suffix < resultLines.length - prefix && suffix < originalLines.length - prefix
    && resultLines[resultLines.length - 1 - suffix] === originalLines[originalLines.length - 1 - suffix]) {
    matches[resultLines.length - 1 - suffix] = originalLines.length - 1 - suffix;
    suffix++;
  }
  const middleResult = resultLines.slice(prefix, resultLines.length - suffix);
  const middleOriginal = originalLines.slice(prefix, originalLines.length - suffix);
  const lengths = Array.from({ length: middleResult.length + 1 }, () => new Uint32Array(middleOriginal.length + 1));
  for (let row = middleResult.length - 1; row >= 0; row--) {
    for (let column = middleOriginal.length - 1; column >= 0; column--) {
      lengths[row][column] = middleResult[row] === middleOriginal[column]
        ? lengths[row + 1][column + 1] + 1
        : Math.max(lengths[row + 1][column], lengths[row][column + 1]);
    }
  }
  for (let row = 0, column = 0; row < middleResult.length && column < middleOriginal.length;) {
    if (middleResult[row] === middleOriginal[column]) matches[prefix + row++] = prefix + column++;
    else if (lengths[row + 1][column] >= lengths[row][column + 1]) row++;
    else column++;
  }
  return matches;
}

// The merged LF text with the PC's line endings: a line outside the managed block that the PC's file had keeps its own
// ending (a file with mixed endings stays mixed); the block's lines and new lines get the ending most lines use.
function restoreLineEndings(text, layout) {
  const majority = layout.crlf ? '\r\n' : '\n';
  const original = linesOf(layout.raw);
  const result = linesOf(text);
  // a file with one kind of line ending gives every line that ending: no line needs matching
  const originalEndings = new Set(original.filter(line => line.ending !== '').map(line => line.ending));
  if (originalEndings.size <= 1) return `${layout.hasBom ? BOM : ''}${result.map(line => (line.ending === '' ? line.text : line.text + majority)).join('')}`;
  const matches = matchLines(result.map(line => line.text), original.map(line => line.text));
  let inBlock = false;
  const restored = result.map((line, index) => {
    if (line.text.startsWith(START_MARKER)) inBlock = true;
    const originalLine = matches[index] === -1 ? null : original[matches[index]];
    const keepsOwn = !inBlock && originalLine !== null && originalLine.ending !== '';
    if (line.text === END_MARKER) inBlock = false;
    if (line.ending === '') return line.text;
    return line.text + (keepsOwn ? originalLine.ending : majority);
  });
  return `${layout.hasBom ? BOM : ''}${restored.join('')}`;
}

const pairsOf = section => section.statements.filter(statement => statement.kind === 'pair');
// key ids, not dotted names: a quoted "a.b" and a dotted a.b are different keys
const repoKeyNames = section => pairsOf(section).map(pair => keyId(pair.key));
const tableOf = section => lookUp(parseToml(section.text).data, section.key).value;
// An MCP server's own `enabled` switch is the PC's (Codex's /mcp toggle writes it, and the repo ships it off).
const keepsPcValue = (tableKey, pairKey) => tableKey[0] === 'mcp_servers' && keyId(pairKey) === keyId(['enabled']);

// The template section with the PC's edits of the old block's section of the same table: keys the template does not set
// stay, an MCP server's `enabled` stays, any other differing value goes back to the template's and is noted.
function carryPcEdits(template, live, liveText, notes, oldRepoKeys) {
  const templatePairs = pairsOf(template);
  const templateTable = tableOf(template);
  const liveTable = tableOf(live);
  const base = template.statements[0].start;
  const edits = [];
  const extraLines = [];
  for (const livePair of pairsOf(live)) {
    const liveLine = ensureNewline(liveText.slice(livePair.start, livePair.end));
    const match = templatePairs.find(pair => keyId(pair.key) === keyId(livePair.key));
    if (!match) {
      if (oldRepoKeys?.includes(keyId(livePair.key))) {
        notes.push(`config.toml: ${[...template.key, ...livePair.key].join('.')} removed (no longer in the repo)`);
        continue;
      }
      extraLines.push(liveLine);
      continue;
    }
    if (isDeepStrictEqual(lookUp(templateTable, match.key).value, lookUp(liveTable, livePair.key).value)) continue;
    if (keepsPcValue(template.key, livePair.key)) {
      edits.push({ start: match.start - base, end: match.end - base, text: liveLine });
      continue;
    }
    const oldValue = liveLine.replace(/^[^=]*=/, '').trim().replace(/\s*\n\s*/g, ' ');
    notes.push(`config.toml: ${[...template.key, ...livePair.key].join('.')} reset to the repo value (was ${oldValue})`);
  }
  let text = template.text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  const body = ensureNewline(text).replace(/\n+$/, '\n');
  return { ...template, text: body + extraLines.join('') + ensureNewline(text).slice(body.length), repoKeys: repoKeyNames(template) };
}

// The merge itself on LF text: { text, kept[], notes[] }.
function mergeText(liveText, blockTemplate, omit) {
  const notes = [];
  let parsed;
  try {
    parsed = parseToml(liveText);
  } catch (error) {
    throw new Refusal(`it is not valid TOML (${error.message})`);
  }
  const block = findBlock(parsed.statements);
  let before = liveText;
  let after = '';
  let moved = '';
  const oldBlockSections = new Map();
  if (block) {
    const [preamble, ...inner] = sections(liveText, parsed.statements, block.bodyStart, block.bodyEnd);
    const ownedIds = new Set(block.owned.map(keyId));
    // keys right after the owned line belong to the table above the block: they stay above it
    const keptPreamble = preamble.statements.some(statement => statement.kind === 'pair') ? preamble.text : '';
    for (const section of inner.filter(section => ownedIds.has(keyId(section.key)))) oldBlockSections.set(keyId(section.key), section);
    const foreign = inner.filter(section => !ownedIds.has(keyId(section.key)));
    for (const section of foreign) notes.push(`[${section.key.join('.')}] was inside the managed block but is not the repo's: moved below it`);
    before = ensureNewline(liveText.slice(0, block.start) + keptPreamble);
    moved = foreign.map(section => section.text).join('');
    after = liveText.slice(block.end);
  }
  const placeAt = block ? before.length : insertionPoint(parsed.statements, liveText.length);
  if (!block) {
    before = liveText.slice(0, placeAt);
    after = liveText.slice(placeAt);
  }
  const userText = `${ensureNewline(before)}${ensureNewline(moved)}${after}`;
  let userData;
  try {
    userData = parseToml(userText).data;
  } catch (error) {
    throw new Refusal(`without its managed block it is not valid TOML (${error.message})`);
  }
  const kept = [];
  const chosen = templateSections(blockTemplate, omit).filter(section => {
    const lookup = lookUp(userData, section.key);
    if (!lookup.found && !lookup.blocked) return true;
    // a table that exists only through a deeper header of the PC ([mcp_servers.x.env] alone) is not the PC's own:
    // the block's [mcp_servers.x] still defines it (a header may come before its sub-tables' headers), unless a key of
    // the block's table is already one of the PC's sub-tables ([shell_environment_policy.set] against `set = { ... }`)
    const implicit = lookup.found && isTable(lookup.value) && TABLE_KINDS.get(lookup.value) === 'implicit';
    if (implicit && !pairsOf(section).some(pair => hasKey(lookup.value, pair.key[0]))) return true;
    kept.push(section.key.join('.'));
    return false;
  });
  const keptKeys = kept.map(name => parseDottedKey(name));
  const finalSections = chosen
    .filter(section => !keptKeys.some(prefix => startsWithKey(section.key, prefix)))
    .map(section => (oldBlockSections.has(keyId(section.key)) ? carryPcEdits(section, oldBlockSections.get(keyId(section.key)), liveText, notes, block?.repoKeys?.[keyId(section.key)]) : section));
  const separator = before !== '' && !before.endsWith('\n\n') && finalSections.length > 0 ? '\n' : '';
  // a blank line an earlier merge added stays recorded, so a re-install leaves the start line as it was
  const addedBlank = separator !== '' || (Boolean(block?.addedBlank) && before.endsWith('\n\n'));
  const newBlock = finalSections.length > 0 ? blockText(finalSections, addedBlank) : '';
  const text = `${ensureNewline(before)}${separator}${newBlock}${moved !== '' ? ensureNewline(moved) : ''}${after}`;
  verify(text, userData, finalSections);
  return { text, kept, notes };
}

// The result must parse and hold exactly the PC's data plus the block's tables.
function verify(text, userData, blockSections) {
  let resultData;
  try {
    resultData = parseToml(text).data;
  } catch (error) {
    throw new Refusal(`the merged text would not be valid TOML (${error.message})`);
  }
  const blockData = blockSections.length > 0 ? parseToml(blockSections.map(section => ensureNewline(section.text)).join('')).data : Object.create(null);
  if (!isDeepStrictEqual(resultData, mergeData(userData, blockData))) throw new Refusal('the merged text would not hold the same keys as before plus the block');
}

// config.toml text (or '' when missing) + block template -> { state, text, notes, kept }.
export function mergeManagedBlock(rawLive, blockTemplate, { omit = [] } = {}) {
  const layout = detectLayout(rawLive || '');
  const template = blockTemplate.replace(/\r\n/g, '\n');
  try {
    if (layout.text.trim() === '') {
      const sectionsToWrite = templateSections(template, omit);
      const text = sectionsToWrite.length > 0 ? blockText(sectionsToWrite) : '';
      verify(text, Object.create(null), sectionsToWrite);
      return { state: rawLive ? 'merged' : 'created', text: restoreLayout(text, layout), notes: [], kept: [] };
    }
    const result = mergeText(layout.text, template, omit);
    const text = restoreLineEndings(result.text, layout);
    return { state: text === rawLive ? 'unchanged' : 'merged', text, notes: result.notes, kept: result.kept };
  } catch (error) {
    if (!(error instanceof Refusal) && !(error instanceof TomlError)) throw error;
    return { state: 'refused', text: rawLive, notes: [`config.toml was left alone: ${error.message}`], kept: [] };
  }
}

// --- remove (uninstall.ps1): the managed block taken out

// Tables under these roots are whole entries the repo defines (an agent role, an MCP server): a key the PC added to
// one cannot work without the repo's keys, so it goes with them (noted). In any other repo table it stays.
const ENTRY_TABLE_ROOTS = new Set(['agents', 'mcp_servers']);

// The PC's own keys of a repo table (those its repo-keys line does not name), under the table's header; '' for none.
function pcKeySection(section, liveText, repoKeys, notes) {
  if (!repoKeys) return '';
  const pcPairs = pairsOf(section).filter(pair => !repoKeys.includes(keyId(pair.key)));
  if (pcPairs.length === 0) return '';
  const name = section.key.join('.');
  if (ENTRY_TABLE_ROOTS.has(section.key[0])) {
    notes.push(`config.toml: your own key(s) ${pcPairs.map(pair => pair.key.join('.')).join(', ')} of [${name}] went with the repo's table`);
    return '';
  }
  notes.push(`config.toml: your own key(s) of [${name}] stayed, in [${name}] below`);
  const header = section.statements[0];
  return ensureNewline(liveText.slice(header.start, header.end)) + pcPairs.map(pair => ensureNewline(liveText.slice(pair.start, pair.end))).join('');
}

// The keys of a live repo table whose value differs from the repo's template section (an MCP server's own `enabled`
// is the PC's switch, not a change).
function changedRepoKeys(section, template) {
  if (!template) return [];
  const templateTable = tableOf(template);
  const liveTable = tableOf(section);
  const templateIds = new Set(repoKeyNames(template));
  return pairsOf(section)
    .filter(pair => templateIds.has(keyId(pair.key)) && !keepsPcValue(section.key, pair.key))
    .filter(pair => !isDeepStrictEqual(lookUp(templateTable, pair.key).value, lookUp(liveTable, pair.key).value))
    .map(pair => pair.key);
}

// What a repo table leaves: { rest: the PC's own keys ('' for none), keptSection }. A table holding a repo value the PC
// changed (without removeChanged) stays whole as keptSection, which goes back into a smaller managed block with its repo
// key names, so a later run with removeChanged still finds it. Names of what stayed for a change go into kept.
function repoTableRest(section, liveText, template, repoKeys, { removeChanged, notes, kept }) {
  const changed = removeChanged ? [] : changedRepoKeys(section, template);
  if (changed.length === 0) return { rest: pcKeySection(section, liveText, repoKeys, notes), keptSection: null };
  const name = section.key.join('.');
  if (ENTRY_TABLE_ROOTS.has(section.key[0])) kept.push(name);
  else for (const key of changed) kept.push(`${name}.${key.join('.')}`);
  const text = `${section.text.replace(/\n+$/, '\n')}\n`;
  return { rest: '', keptSection: { key: section.key, text, repoKeys: repoKeys || repoKeyNames(template) } };
}

// The removal on LF text: { text, notes[], kept[] }, or null when the text has no managed block. With the block
// template, a repo value the PC changed stays and is named in kept (removeChanged: it goes too). The repo tables under
// keepRoots (first key, such as mcp_servers) stay whole as the PC's own text.
function removeText(liveText, blockTemplate, removeChanged, keepRoots) {
  const notes = [];
  const kept = [];
  const templates = new Map((blockTemplate ? templateSections(blockTemplate.replace(/\r\n/g, '\n'), []) : []).map(section => [keyId(section.key), section]));
  let parsed;
  try {
    parsed = parseToml(liveText);
  } catch (error) {
    throw new Refusal(`it is not valid TOML (${error.message})`);
  }
  const block = findBlock(parsed.statements);
  if (!block) return null;
  const [preamble, ...inner] = sections(liveText, parsed.statements, block.bodyStart, block.bodyEnd);
  const ownedIds = new Set(block.owned.map(keyId));
  const keptPreamble = preamble.statements.some(statement => statement.kind === 'pair') ? preamble.text : '';
  const foreign = inner.filter(section => !ownedIds.has(keyId(section.key)));
  for (const section of foreign) notes.push(`[${section.key.join('.')}] was inside the managed block but is not the repo's: it stayed`);
  const keptWhole = inner.filter(section => ownedIds.has(keyId(section.key)) && keepRoots.has(section.key[0]));
  for (const section of keptWhole) notes.push(`[${section.key.join('.')}] stayed as your own (kept on request)`);
  const rests = inner
    .filter(section => ownedIds.has(keyId(section.key)) && !keepRoots.has(section.key[0]))
    .map(section => {
      const template = templates.get(keyId(section.key));
      // an older block has no repo-keys line: the template's keys stand in for it
      const repoKeys = block.repoKeys?.[keyId(section.key)] ?? (template ? repoKeyNames(template) : null);
      return repoTableRest(section, liveText, template, repoKeys, { removeChanged, notes, kept });
    });
  const keptSections = rests.map(result => result.keptSection).filter(Boolean);
  // the PC's own keys, then the block of what stayed for a change
  const pcText = [...rests.map(result => result.rest), keptSections.length > 0 ? blockText(keptSections) : '']
    .filter(rest => rest !== '')
    .join('\n');
  // the blank line merge added above the block goes with it
  const beforeBlock = liveText.slice(0, block.start);
  const before = (block.addedBlank && beforeBlock.endsWith('\n\n') ? beforeBlock.slice(0, -1) : beforeBlock) + keptPreamble;
  const moved = [...foreign, ...keptWhole].map(section => ensureNewline(section.text)).join('');
  const head = `${before}${moved !== '' ? ensureNewline(moved) : ''}`;
  // the blank line merge put after the block is not doubled
  const after = head.endsWith('\n\n') || head === '' ? liveText.slice(block.end).replace(/^\n+/, '') : liveText.slice(block.end);
  // a block at the end leaves no blank line behind it
  const userText = after === '' ? head.replace(/\n\n+$/, '\n') : `${head}${after}`;
  // the PC's kept keys go last, after a blank line
  let separator = '';
  if (userText.endsWith('\n')) separator = userText.endsWith('\n\n') ? '' : '\n';
  else separator = '\n\n';
  const text = userText.trim() === '' ? pcText : `${userText}${pcText !== '' ? separator : ''}${pcText}`;
  let userData;
  let resultData;
  try {
    userData = parseToml(userText).data;
    resultData = parseToml(text).data;
  } catch (error) {
    throw new Refusal(`without its managed block it is not valid TOML (${error.message})`);
  }
  const pcData = pcText !== '' ? parseToml(pcText).data : Object.create(null);
  if (!isDeepStrictEqual(resultData, mergeData(userData, pcData))) throw new Refusal('the text without the block would not hold the same keys as before');
  return { text: text.trim() === '' ? '' : text, notes, kept };
}

// config.toml text (or '' when missing) -> { state: removed|unchanged|refused, text, notes, kept }. blockTemplate (the
// rendered block, optional): repo values the PC changed stay and are listed in kept, unless removeChanged. keepRoots:
// the first keys (mcp_servers) whose repo tables stay as the PC's own.
export function removeManagedBlock(rawLive, { blockTemplate = '', removeChanged = false, keepRoots = [] } = {}) {
  const layout = detectLayout(rawLive || '');
  if (layout.text.trim() === '') return { state: 'unchanged', text: rawLive || '', notes: [], kept: [] };
  try {
    const result = removeText(layout.text, blockTemplate, removeChanged, new Set(keepRoots));
    if (!result) return { state: 'unchanged', text: rawLive, notes: ['config.toml has no managed block'], kept: [] };
    const text = result.text === '' ? '' : restoreLineEndings(result.text, layout);
    return { state: text === rawLive ? 'unchanged' : 'removed', text, notes: result.notes, kept: result.kept };
  } catch (error) {
    if (!(error instanceof Refusal) && !(error instanceof TomlError)) throw error;
    return { state: 'refused', text: rawLive, notes: [`config.toml was left alone: ${error.message}`], kept: [] };
  }
}

// --- export (sync.ps1): the live managed block's tables back into the repo template

// A pattern of the export spec: a regular expression text, or { source, flags }.
const toRegExp = pattern => (typeof pattern === 'string' ? new RegExp(pattern) : new RegExp(pattern.source, pattern.flags || ''));
const QUOTED_TEXT = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
// Keys whose values name environment variables (bearer_token_env_var = "MS_TOKEN", env_vars = [...],
// env_http_headers = { Authorization = "MY_VAR" }): like {env:NAME} on the other clients they hold no secret, so their
// names are not tested (a real token pasted there is still caught by its value).
const NAMES_ONLY_KEY = /(^|_)env_var$|^env_vars$|^env_http_headers$/i;
// In an argument list: a flag (--api-key, -token) whose next item is its value, and a name=value item (--token=...).
const FLAG_ITEM = /^-{1,2}([A-Za-z0-9_.-]+)$/;
const NAME_VALUE_ITEM = /^-*([A-Za-z0-9_.-]+)=/;
// Tables whose values are a name -> value map (environment variables, HTTP headers): a long random word there is a
// token, as sync.ps1 treats env and header maps.
const MAP_TABLE = /^(env|http_headers|headers)$/i;
// Characters that end a path inside TOML text (the next one is a separator, a quote, a bracket, space or the end).
const WHOLE_PATH_END = '(?=$|[\\\\/\\s"\'`;,|()<>\\[\\]{}*?:])';

// The texts inside quotes of a TOML value.
const quotedTexts = value => [...value.matchAll(QUOTED_TEXT)].map(match => match[1] ?? match[2]);

// The keys of the tables inside a parsed value, at any depth (env = { TOKEN = "..." }); none for a plain value.
function innerKeyNames(value) {
  if (Array.isArray(value)) return value.flatMap(innerKeyNames);
  if (!isTable(value)) return [];
  return Object.keys(value).flatMap(name => [name, ...innerKeyNames(value[name])]);
}

// On/off flags (--no-auth, --use-keyring): the item after one is an ordinary argument, not its value.
const SWITCH_FLAG = /^(no|use|enable|disable|with|without|skip)-/i;
// {env:NAME} and {file:path} only name where a value comes from; they hold no secret themselves.
const REFERENCE = /\{(env|file):[^}]*\}/g;

// True when the value of a secret-named argument is more than a reference, a header name before it (Authorization:)
// or a Bearer/Basic word.
function isSecretArgumentValue(value) {
  const rest = value.replace(REFERENCE, '').trim().replace(/^[A-Za-z0-9-]+:\s*/, '').trim().replace(/^(Bearer|Basic)/i, '').trim();
  return rest.length > 0;
}

// True when an argument list of the value, at any depth, passes a secret: a flag with a secret name followed by its
// value (["--api-key", "..."]) or a name=value item with a secret name (["--token=..."]); not an on/off flag
// (--no-auth) and not a value that is only a reference.
function hasSecretArgument(value, namePattern) {
  if (isTable(value)) return Object.values(value).some(item => hasSecretArgument(item, namePattern));
  if (!Array.isArray(value)) return false;
  return value.some((item, index) => {
    if (typeof item !== 'string') return hasSecretArgument(item, namePattern);
    const nameValue = NAME_VALUE_ITEM.exec(item);
    if (nameValue) return namePattern.test(nameValue[1]) && !SWITCH_FLAG.test(nameValue[1]) && isSecretArgumentValue(item.slice(nameValue[0].length));
    const flag = FLAG_ITEM.exec(item);
    const next = value[index + 1];
    return Boolean(flag) && namePattern.test(flag[1]) && !SWITCH_FLAG.test(flag[1]) && typeof next === 'string' && !next.startsWith('-') && isSecretArgumentValue(next);
  });
}

// A name=value pair inside a longer text (https://x/mcp?token=..., "--api-key=... --other") after ? & ; # , or a space.
const EMBEDDED_ASSIGNMENT = /(?:^|[?&;#,\s])-*([A-Za-z0-9_.-]+)=([^&?#,\s"']+)/g;

// True when a text of the value holds such a pair with a secret name and a value that is more than a reference.
function hasEmbeddedSecret(texts, namePattern) {
  return texts.some(text => [...text.matchAll(EMBEDDED_ASSIGNMENT)].some(pair => namePattern.test(pair[1]) && !SWITCH_FLAG.test(pair[1]) && isSecretArgumentValue(pair[2])));
}

// A pair whose key, a key inside its inline-table value (env = { TOKEN = "..." }), an argument of a list in it or its
// value looks secret; a value of a map table, or of an inline table, is secret as one long random word too
// (secrets: { namePattern, valuePatterns[], longWordPattern? }). Keys that name environment variables are tested by
// value only.
function isSecretPair(statementText, key, secrets, sectionKey) {
  const namePattern = toRegExp(secrets.namePattern);
  const value = statementText.slice(statementText.indexOf('=') + 1);
  // a {env:NAME}/{file:path} reference holds no secret: each text sees the patterns without it, as sync.ps1 does
  // (per quoted text, so the closing quote does not stand after "Bearer")
  const texts = quotedTexts(value).length > 0 ? quotedTexts(value) : [value];
  const withoutReferences = texts.map(text => text.replace(REFERENCE, '').trim());
  if (secrets.valuePatterns.some(pattern => withoutReferences.some(text => toRegExp(pattern).test(text)))) return true;
  if ([...sectionKey, ...key].some(segment => NAMES_ONLY_KEY.test(segment))) return false;
  // the value as TOML, so names come from its tables' keys and never from the text of a string
  let parsedValue = parseToml(ensureNewline(statementText)).data;
  for (const segment of key) parsedValue = parsedValue[segment];
  if ([...key, ...innerKeyNames(parsedValue)].some(name => namePattern.test(name))) return true;
  if (hasSecretArgument(parsedValue, namePattern)) return true;
  if (hasEmbeddedSecret(withoutReferences, namePattern)) return true;
  if (!secrets.longWordPattern) return false;
  // the table holding the value: the section, or the table a dotted key names inside it (env.OTHER = "...")
  const parentName = String([...sectionKey, ...key.slice(0, -1)].at(-1) || '');
  const isMapValue = value.trim().startsWith('{') || MAP_TABLE.test(parentName);
  const longWord = toRegExp(secrets.longWordPattern);
  return isMapValue && quotedTexts(value).some(text => longWord.test(text.trim()));
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// One pattern per [pc path, token] of spec.paths: the path as a whole path in any letter case, written with /, with \
// or with the \\ of a TOML basic string; every form becomes the token (Codex reads / paths on Windows).
function pathPatterns(spec) {
  return (spec.paths || []).map(([pcPath, token]) => {
    const forward = pcPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const forms = [forward, forward.replace(/\//g, '\\'), forward.replace(/\//g, '\\\\')];
    return { pattern: new RegExp(`(?:${forms.map(escapeRegExp).join('|')})${WHOLE_PATH_END}`, 'gi'), token };
  });
}

// The text of a section's pair with the given key id; null when the section has none.
function pairTextOf(section, id) {
  const pair = pairsOf(section).find(statement => keyId(statement.key) === id);
  if (!pair) return null;
  const sectionStart = section.statements[0].start;
  return ensureNewline(section.text.slice(pair.start - sectionStart, pair.end - sectionStart));
}

// A live section with secret pairs removed, a value that is this PC's own switch (an MCP server's `enabled`) as the
// template has it, and this PC's paths turned back into tokens; secret paths are collected.
function portableSection(section, spec, secretPaths, templateSection) {
  let text = section.text;
  const pairs = pairsOf(section);
  const sectionStart = section.statements.length > 0 ? section.statements[0].start : 0;
  if (templateSection) {
    // a switch this PC took out (Codex then turns the server on) goes back in as the template has it, after the last
    // pair, which the loop below never moves
    const liveIds = new Set(pairs.map(pair => keyId(pair.key)));
    const missing = pairsOf(templateSection).filter(pair => keepsPcValue(section.key, pair.key) && !liveIds.has(keyId(pair.key)));
    const lastStatement = pairs.at(-1) || section.statements[0];
    const insertAt = lastStatement ? lastStatement.end - sectionStart : text.length;
    const added = missing.map(pair => pairTextOf(templateSection, keyId(pair.key))).join('');
    text = text.slice(0, insertAt) + added + text.slice(insertAt);
  }
  for (const pair of [...pairs].reverse()) {
    const start = pair.start - sectionStart;
    const end = pair.end - sectionStart;
    const pairText = text.slice(start, end);
    const templatePairText = templateSection && keepsPcValue(section.key, pair.key) ? pairTextOf(templateSection, keyId(pair.key)) : null;
    if (templatePairText !== null) {
      text = text.slice(0, start) + templatePairText + text.slice(end);
      continue;
    }
    if (!isSecretPair(pairText, pair.key, spec.secrets, section.key)) continue;
    secretPaths.push([...section.key, ...pair.key].join('.'));
    text = text.slice(0, start) + text.slice(end);
  }
  for (const { pattern, token } of pathPatterns(spec)) text = text.replace(pattern, () => token);
  return text;
}

// spec: { paths: [[pc path, token]], secrets: { namePattern, valuePatterns[], longWordPattern? } }; a pattern is a
// regular expression text or { source, flags }.
export function exportManagedBlock(rawLive, rawTemplate, spec) {
  const live = detectLayout(rawLive).text;
  const template = rawTemplate.replace(/\r\n/g, '\n');
  const parsed = parseToml(live);
  const block = findBlock(parsed.statements);
  if (!block) return { text: null, secretPaths: [], notes: ['config.toml has no managed block (install.ps1 has not run here)'] };
  const ownedIds = new Set(block.owned.map(keyId));
  const liveSections = sections(live, parsed.statements, block.bodyStart, block.bodyEnd).slice(1).filter(section => ownedIds.has(keyId(section.key)));
  const templateParsed = parseToml(template);
  const [templatePreamble, ...templateTables] = sections(template, templateParsed.statements);
  const secretPaths = [];
  const liveById = new Map(liveSections.map(section => [keyId(section.key), section]));
  const pieces = templateTables.map(section => {
    const liveSection = liveById.get(keyId(section.key));
    liveById.delete(keyId(section.key));
    return liveSection ? portableSection(liveSection, spec, secretPaths, section) : section.text;
  });
  for (const section of liveById.values()) pieces.push(portableSection(section, spec, secretPaths));
  const body = pieces.map(ensureNewline).join('');
  const text = ensureNewline(`${templatePreamble.text}${body}`.replace(/\n+$/, '\n'));
  parseToml(text);
  return { text, secretPaths, notes: [] };
}

// --- command line

function readText(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
}

function main(args) {
  const [command, ...rest] = args;
  if (command === 'merge' && rest.length >= 2) {
    const omit = [];
    for (let index = 2; index < rest.length; index += 2) {
      if (rest[index] !== '--omit' || rest[index + 1] === undefined) return usage();
      omit.push(parseDottedKey(rest[index + 1]));
    }
    return print(mergeManagedBlock(readText(rest[0]), readText(rest[1]), { omit }));
  }
  if (command === 'remove') return removeCommand(rest);
  if (command === 'export' && rest.length === 3) {
    const spec = JSON.parse(readText(rest[2]).replace(/^﻿/, ''));
    try {
      return print(exportManagedBlock(readText(rest[0]), readText(rest[1]), spec));
    } catch (error) {
      if (!(error instanceof TomlError) && !(error instanceof Refusal)) throw error;
      // one line naming the problem instead of a stack trace
      print({ error: `config.toml: ${error.message}` });
      return EXPORT_FAILED_EXIT_CODE;
    }
  }
  if (command === 'check' && rest.length === 1) {
    try {
      parseToml(detectLayout(readText(rest[0])).text);
      return print({ valid: true });
    } catch (error) {
      if (!(error instanceof TomlError)) throw error;
      return print({ valid: false, error: error.message });
    }
  }
  return usage();
}

// remove <live> [<block>], then the flags: --remove-changed and --keep <root> (any number, any order).
function removeCommand(args) {
  const firstFlag = args.findIndex(argument => argument.startsWith('--'));
  const files = firstFlag === -1 ? args : args.slice(0, firstFlag);
  const flags = firstFlag === -1 ? [] : args.slice(firstFlag);
  if (files.length < 1 || files.length > 2) return usage();
  let removeChanged = false;
  const keepRoots = [];
  for (let index = 0; index < flags.length; index++) {
    if (flags[index] === '--remove-changed') removeChanged = true;
    else if (flags[index] === '--keep' && flags[index + 1] !== undefined && !flags[index + 1].startsWith('--')) keepRoots.push(flags[++index]);
    else return usage();
  }
  return print(removeManagedBlock(readText(files[0]), { blockTemplate: files[1] ? readText(files[1]) : '', removeChanged, keepRoots }));
}

function usage() {
  console.error('usage: node tools/toml-merge.mjs merge <live> <block> [--omit <key>]... | remove <live> [<block>] [--remove-changed] [--keep <root>]... | export <live> <template> <spec.json> | check <file>');
  return USAGE_EXIT_CODE;
}

// Non-ASCII as \u escapes, so a PowerShell reading the output with another code page gets the same text.
function print(result) {
  process.stdout.write(JSON.stringify(result).replace(/[^ -~]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

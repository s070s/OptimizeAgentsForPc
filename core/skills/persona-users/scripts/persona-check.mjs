// Checks a folder of persona profiles written by skill persona-users or persona-roles. Usage:
//   node persona-check.mjs --kind users|roles --dir <persona folder> --count <n> --app <app folder>
// --app is the base of every path in the profiles. No app folder on this PC: give the persona folder; only sources
// that are no file (owner, address, screen, research) can then be used.
// The templates of the kind (<skill>/assets/profile-template.md, index-template.md) are the only definition of the format:
//   - the `## ` headings of a file are those of its template, in the same order;
//   - the text above the first heading and the whole Brief are the template's, nothing missing and nothing added; only
//     its [FILL: ...] places differ;
//   - in a section whose template bullets end in (source: ...) or (assumed), so does every bullet of the profile, and
//     every "Label:" bullet of the template is there.
// A source that is a file of the app must exist there; a quote with a line must begin on that line, a quote without one
// stand somewhere in the file, and of a line without a quote only its number is checked. The script cannot see whether
// a source carries the trait, nor find the name of a real person.
// It only reads, and prints neither what a source holds nor private data it finds, only the line.
// Exit 0 = OK, 1 = problems (one line each), 2 = wrong arguments or a damaged skill folder. "look again" lines are hints.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KINDS = {
  users: { skill: 'persona-users', neverAssumed: 'User group', hasMissions: true, ownedSection: null, standardsSection: null, requiredStart: 'Review' },
  roles: { skill: 'persona-roles', neverAssumed: 'Needed because', hasMissions: false, ownedSection: 'Owns', standardsSection: 'Standards', requiredStart: null },
};
const USAGE = 'usage: node persona-check.mjs --kind users|roles --dir <persona folder> --count <n> --app <app folder>';
const SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INDEX_FILE = 'index.md';
const PROFILE_NAME = /^(\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const PLACEHOLDER = /\[FILL\b[^\]\n]*\]?/;
const MAX_PROBLEMS_SHOWN = 30;
const MIN_MISSIONS = 3;
const MAX_MISSIONS = 5;
const MIN_QUOTE_CHARS = 12;
const MAX_QUOTE_WORDS = 15;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const WRAPPED_LINES = 2; // a quote may run on over this many lines after the one it begins on
const DAY_MS = 24 * 60 * 60 * 1000;

const MARK_START = /\((?:assumed\b|source:)/gi;
// words in quotes, with no other quote sign between the two; the inch sign of 6.1" opens none, because a digit stands before it
const QUOTED_WORDS = /(?<![\p{L}\p{N}])["\u201C-\u201E](?=\S)[^"\u201C-\u201E]*(?<=\S)["\u201C-\u201E](?![\p{L}\p{N}])/gu;
const ASSUMED_MARK = /^\(assumed(?:: [^\n]+)?\)\.?$/i;
const SOURCE_MARK = /^\(source:(.*)\)\.?$/i;
const DATED_SOURCE = /^(?:owner|screen: \S.*|research: \S.*|https?:\/\/\S+), (\d{4}-\d{2}-\d{2})$/i;
// screen/home.txt and owner.md are files, "owner said so" is not; "research notes/a.md" is one when it exists
const UNDATED_SOURCE = /^(?:owner|screen|research)(?=[\s,:(]|$)|^https?:/i;
const FILE_SOURCE = /^(.+?)(?::(\d+)(?:-(\d+))?)?(?: "(.*)")?$/;
const SOURCE_FORMS = 'path:line "words", or with the date you read it: owner, 2026-01-31 / screen: <name>, 2026-01-31 / research: <name>, 2026-01-31 / https://..., 2026-01-31';

const MISSION = /^\S.* Success: \S.* Needs go: (yes|no)\.?$/i;
// verbs that delete, send or sign up: the strong ones anywhere, the others where a mission's order to act stands. An
// order, booking or payment on a local or staging build mostly needs no go (Brief, "Go:"), so its verbs are not here
const RISKY_MISSION = /\b(?:deletes?|erases?|sends?|publish(?:es)?|cancels?)\b|(?:^|\b(?:and|then|to) |, )(?:remove|invite|message|post|share|submit|register|sign up|subscribe|unsubscribe|transfer|donate|refund|reset)\b/i;
const LOOSE_TARGET = /\b(?:production|live|exceptions?|allowed|fine|real)\b/i;

const START_SKILL = /^([A-Z][a-z ]+): Load (.+), then run skill ([a-z0-9]+(?:-[a-z0-9]+)*)\.$/;
const START_OWN_TESTS = /^(Live test): Load (.+), then run the project's own tests: \S.*\.$/;
const START_NOT_LIVE = /^(Live test): not tested live: \S/;
// these change code, tests or dependencies, so only a Work line starts them; skill audit reads their scanners' output
const CHANGING_SKILLS = new Set(['security-audit', 'code-health', 'test-coverage', 'optimize-performance', 'maintainable-code', 'tdd', 'dependency-upgrades']);

const MAIL = /(?<![\w.+-])[\w.+-]{1,64}@((?:[\w-]{1,63}\.){1,8}[a-z]{2,24})\b/gi;
const IMAGE_SCALE = /^\d+x\.(?:png|jpe?g|webp|gif|svg|avif)$/i; // logo@2x.png
const TEST_MAIL_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid)$/i;
const DATES = /\b(?:\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|\d{4}-\d{2}-\d{2})\b|(?<![\w+])(?:0?[1-9]|1[0-2])\/(?:19|20)\d{2}\b/g;
// +00 ..., a leading 0 with a space, slash or hyphen in it, or 555-123-4567; a bare number such as 0012345678 is no phone number
const PHONES = /(?<![\w+])\+\d[\d ().\/-]{6,20}\d|(?<![\w.,:\/+-])\(?0\d{1,5}\)?[ \/-]\d[\d ()\/-]{3,14}\d|(?<![\w-])(?:\(\d{3}\) |\d{3}-)\d{3}-\d{4}\b/g;
const MIN_PHONE_DIGITS = 9;
// "name: value" with a digit or sign in the value, also in bold or as JSON; "the password: field rejects it" and
// "password: 8-64 characters" are none
const SECRET = /\b(?:password|passwd|passcode|api[ _-]?key|token|secret)["'`*_]{0,3}\s{0,3}[:=]["'`*_\s]{0,5}(?!\d{1,3}[-\u2013]\d{1,3}(?:[\s,;.)]|$))(?=\S{0,80}[\d!@#$%^&])[^\s[(]{4,}/i;
const PRIVATE_DATA = [
  ['mail address that is not an example.com one', line => [...line.matchAll(MAIL)].some(match => !TEST_MAIL_DOMAIN.test(match[1]) && !IMAGE_SCALE.test(match[1]))],
  ['looks like a phone number', line => [...line.replace(DATES, '#').matchAll(PHONES)].some(match => match[0].replace(/\D/g, '').length >= MIN_PHONE_DIGITS)],
  ['looks like a password or key', line => SECRET.test(line)],
];
// a numbered part of a standard: known by heart it is often out of date
const CLAUSE = /\b(?:clause|section|article|criterion|art\.)\s*\d|\b\d+\.\d+\.\d+\b/i;

const problems = [];
const hints = [];
const counts = { sourced: 0, assumed: 0, foundInApp: 0 };
const assumedPerFile = [];
const byHand = new Map();
const sourceTexts = new Map();

function stop(message) {
  console.error(message);
  process.exit(2);
}

const isFolder = folder => fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() === true;
const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
const oneLine = text => text.replace(/\s+/g, ' ').trim();
const forwardSlashes = text => text.replaceAll('\\', '/');
// /c/Users/me, as Git Bash writes C:\Users\me
const nativePath = text => (process.platform === 'win32' ? text.replace(/^\/([a-z])(?=\/|$)/i, '$1:') : text);
const isAbsolutePath = text => path.posix.isAbsolute(text) || path.win32.isAbsolute(text);

function readArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!['--kind', '--dir', '--count', '--app'].includes(argv[index]) || !argv[index + 1]) stop(USAGE);
    values[argv[index].slice(2)] = argv[index + 1];
  }
  if (!Object.hasOwn(KINDS, values.kind ?? '')) stop(`--kind must be users or roles\n${USAGE}`);
  if (!/^[1-9]\d?$/.test(values.count ?? '')) stop(`--count must be a whole number from 1 to 99\n${USAGE}`);
  for (const name of ['dir', 'app']) {
    if (!values[name]) stop(`--${name} is missing\n${USAGE}`);
    const folder = path.resolve(nativePath(values[name]));
    if (!isFolder(folder)) stop(`--${name}: no such folder: ${folder}`);
    // the long, real spelling, so that two spellings of one folder compare equal
    values[name] = fs.realpathSync.native(folder);
  }
  return { kind: KINDS[values.kind], directory: values.dir, app: values.app, count: Number(values.count) };
}

// The text with \n line ends and no BOM; null when the file is not UTF-8 text.
function readText(filePath) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(filePath));
    return text.includes('\0') ? null : text.replace(/\r\n?/g, '\n');
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

// { top, sections: [{ heading, lineNumber, items }] }; top = the items above the first `## ` heading. An item is a
// bullet, a numbered line, a # or > line or a paragraph, with the lines that continue it joined to it.
function parse(text) {
  const top = [];
  const sections = [];
  let open = null;
  text.split('\n').forEach((line, index) => {
    const lineNumber = index + 1;
    const items = sections.at(-1)?.items ?? top;
    const listItem = /^\s*(?:([-*+])|\d+[.)])\s+(\S.*)$/.exec(line);
    if (/^## /.test(line)) {
      sections.push({ heading: line.slice(3).trim(), lineNumber, items: [] });
      open = null;
    } else if (line.trim() === '') {
      open = null;
    } else if (listItem) {
      open = { text: oneLine(listItem[2]), kind: listItem[1] ? 'bullet' : 'number', lineNumber };
      items.push(open);
    } else if (/^[#>]/.test(line)) {
      items.push({ text: oneLine(line), kind: 'text', lineNumber });
      open = null;
    } else if (open) {
      open.text = oneLine(`${open.text} ${line}`);
    } else {
      open = { text: oneLine(line), kind: 'text', lineNumber };
      items.push(open);
    }
  });
  return { top, sections };
}

const sectionOf = (parsed, heading) => parsed.sections.find(section => section.heading === heading);
const labelOf = item => /^([A-Z][^:(\[]{0,40}):/.exec(item.text)?.[1];

// The index behind the bracket that closes the one at start, brackets inside quotes not counted; without one the text's end.
function closingEnd(text, start) {
  let depth = 0;
  let isQuoted = false;
  for (let index = start; index < text.length; index++) {
    if (/["\u201C-\u201E]/.test(text[index])) isQuoted = !isQuoted;
    else if (!isQuoted && text[index] === '(') depth++;
    else if (!isQuoted && text[index] === ')' && --depth === 0) return index + 1;
  }
  return text.length;
}

// The (source: ...) or (assumed) at the end of a trait: { trait, sources, isOnlyMark } with sources null for an
// assumption; null without one.
function readMark(text) {
  const starts = [];
  const quotes = [...text.matchAll(QUOTED_WORDS)].map(match => ({ from: match.index, to: match.index + match[0].length }));
  let end = 0;
  for (const { index } of text.matchAll(MARK_START)) {
    if (index < end) continue; // words of a quote inside the mark before
    if (quotes.some(({ from, to }) => from < index && index < to)) continue; // words of a quote in the trait
    starts.push(index);
    end = closingEnd(text, index);
  }
  if (starts.length === 0) return null;
  const trait = text.slice(0, starts.at(-1)).trim();
  const mark = text.slice(starts.at(-1));
  const isOnlyMark = starts.length === 1;
  if (ASSUMED_MARK.test(mark)) return { trait, sources: null, isOnlyMark };
  const source = SOURCE_MARK.exec(mark);
  return source ? { trait, sources: splitSources(source[1]), isOnlyMark } : null;
}

// Splits at the semicolons outside quotes.
function splitSources(text) {
  const sources = [''];
  let isQuoted = false;
  for (const character of text.replace(/[\u201C\u201D\u201E]/g, '"')) {
    if (character === '"') isQuoted = !isQuoted;
    if (character === ';' && !isQuoted) sources.push('');
    else sources[sources.length - 1] += character;
  }
  return sources.map(source => source.trim());
}

function readTemplate(kind, name) {
  const filePath = path.join(SKILLS_DIR, kind.skill, 'assets', name);
  const text = fs.existsSync(filePath) ? readText(filePath) : null;
  if (text === null) stop(`template missing or not UTF-8: ${filePath}`);
  const parsed = parse(text);
  const traitLabels = new Map(parsed.sections
    .filter(section => section.items.length > 0 && section.items.every(item => item.kind === 'bullet' && readMark(item.text)))
    .map(section => [section.heading, section.items.map(labelOf).filter(Boolean)]));
  return { ...parsed, traitLabels };
}

// A template line as a pattern: its [FILL: ...] places match any text, everything else only itself.
function linePattern(item) {
  const escaped = item.text.split(/\[FILL\b[^\]]*\]/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('(.+)')}$`);
}

// Every line of the template once, and no other line. where = the part of the file, for the message.
function checkFixedLines(templateItems, items, where, report) {
  const matched = new Set();
  for (const templateItem of templateItems) {
    const pattern = linePattern(templateItem);
    const found = items.find(item => !matched.has(item) && item.kind === templateItem.kind && pattern.test(item.text));
    if (found) matched.add(found);
    else report(`${where}: line of the template missing or changed: "${templateItem.text.slice(0, 70)}"`);
  }
  for (const item of items) if (!matched.has(item)) report(`${where}: text the template does not have`, item.lineNumber);
}

function checkHeadings(template, parsed, report) {
  const wanted = template.sections.map(section => section.heading);
  const found = parsed.sections.map(section => section.heading);
  if (wanted.join('\n') !== found.join('\n')) report(`the ## headings must be, each once and in this order: ${wanted.join(', ')}`);
}

// ---- sources --------------------------------------------------------------------------------------------------------

// Text without what a reader does not see: quote signs, emphasis, link targets, JSON escapes.
function comparable(text) {
  return oneLine(text
    .replace(/\\u([0-9a-f]{4})/gi, (match, code) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/\\[nrt]/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\[([^\[\]\n]{0,300})\]\([^()\s]{0,500}\)/g, '$1')
    .replace(/["'`\u00B4\u2018\u2019\u201C-\u201E*_\\]/g, '')).normalize('NFC').toLowerCase();
}

const withoutTags = text => text.replace(/<[^<>\n]{1,300}>/g, '');

const searchable = text => ({ plain: comparable(text), tagless: comparable(withoutTags(text)) });

function holds({ plain, tagless }, quote) {
  const words = searchable(quote);
  return plain.includes(words.plain) || (words.tagless !== '' && tagless.includes(words.tagless));
}

// True when the quote begins on one of the lines first to last (from 1).
function beginsOn(lines, first, last, quote) {
  const holdsBetween = (from, to) => holds(searchable(lines.slice(from - 1, to).join('\n')), quote);
  return holdsBetween(first, last) || (holdsBetween(first, last + WRAPPED_LINES) && !holdsBetween(last + 1, last + WRAPPED_LINES));
}

// { lines, whole } of a file of the app; null when it is no text or too large to search.
function readSource(filePath) {
  if (!sourceTexts.has(filePath)) {
    const text = fs.statSync(filePath).size > MAX_SOURCE_BYTES ? null : readText(filePath);
    sourceTexts.set(filePath, text === null ? null : { lines: text.replace(/\n$/, '').split('\n'), whole: searchable(text) });
  }
  return sourceTexts.get(filePath);
}

function isInside(target, folder) {
  const relative = path.relative(folder, target);
  // path.relative gives an absolute path between two Windows drives
  return relative !== '' && !/^\.\.(?:[\\/]|$)/.test(relative) && !path.isAbsolute(relative);
}

const isRealDate = text => new Date(`${text}T00:00:00Z`).toJSON()?.startsWith(text) === true;

// What is wrong with one source, or null. A source the script cannot open is counted as "by hand".
function sourceProblem(source, needsQuote, app, file) {
  const noteByHand = () => byHand.set(source, (byHand.get(source) ?? new Set()).add(file.slice(0, 2)));
  const date = DATED_SOURCE.exec(source)?.[1];
  if (date) {
    if (!isRealDate(date)) return `no such date: ${date}`;
    // a day more than now, because the PC's own date can be ahead of UTC
    if (Date.parse(date) > Date.now() + DAY_MS) return `the date is in the future: ${date}`;
    noteByHand();
    return null;
  }
  // a date behind a path changes nothing: the file is still checked
  const parts = FILE_SOURCE.exec(source.replace(/^[^"]+/, place => place.replaceAll('`', '')).replace(/,? \(?\d{4}-\d{2}-\d{2}\)?$/, ''));
  if (!parts) return `write a source as ${SOURCE_FORMS}`;
  const [, writtenPath, firstLine, lastLine, quote] = parts;
  const place = { relative: forwardSlashes(writtenPath), firstLine, lastLine, quote };
  // the message must not repeat private data that stands where a path belongs
  const shown = PRIVATE_DATA.some(([, isIn]) => isIn(source)) ? '(not shown)' : place.relative;
  try {
    if (UNDATED_SOURCE.test(source) && !isFile(path.resolve(app, place.relative))) return `write a source as ${SOURCE_FORMS}`;
    return fileSourceProblem(place, shown, needsQuote, app, noteByHand);
  } catch (error) {
    if (!error.code) throw error;
    return `cannot open the source (${error.code}); write a source as ${SOURCE_FORMS}`;
  }
}

function fileSourceProblem({ relative, firstLine, lastLine, quote }, shown, needsQuote, app, noteByHand) {
  if (isAbsolutePath(relative)) return 'write the path of a source from the app folder, not from the drive';
  const filePath = path.resolve(app, relative);
  const stat = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stat || !isInside(fs.realpathSync.native(filePath), app)) return `no such file in the app folder: ${shown} (write a source as ${SOURCE_FORMS})`;
  if (!stat.isFile()) return `the source is a folder, name the file: ${shown}`;
  const content = readSource(filePath);
  if (!content) {
    noteByHand();
    return null;
  }
  const { lines, whole } = content;
  const first = Number(firstLine ?? 1);
  const last = Number(lastLine ?? first);
  const named = lastLine ? `lines ${first}-${last}` : `line ${first}`;
  if (first < 1 || last < first || last > lines.length) return `${shown} has ${lines.length} lines, the source names ${named}`;
  if (quote === undefined) {
    if (needsQuote) return `this source needs the exact words: ${shown}${firstLine ? `:${firstLine}` : ''} "words"`;
  } else {
    if (comparable(quote).length < MIN_QUOTE_CHARS) return `the quote is too short to prove anything, take at least ${MIN_QUOTE_CHARS} characters`;
    if (quote.trim().split(/\s+/).length > MAX_QUOTE_WORDS) return `the quote has more than ${MAX_QUOTE_WORDS} words`;
    if (!holds(whole, quote)) return `the quoted words are not in ${shown}: copy them exactly, or mark the trait (assumed)`;
    if (firstLine && !beginsOn(lines, first, last, quote)) {
      const found = lines.findIndex((line, index) => beginsOn(lines, index + 1, index + 1, quote)) + 1;
      return `the quoted words do not begin on ${named} of ${shown}${found ? `, they stand on line ${found}` : ''}`;
    }
  }
  counts.foundInApp++;
  return null;
}

function checkTraits(parsed, template, file, { kind, app }, report) {
  let assumed = 0;
  let total = 0;
  for (const section of parsed.sections) {
    const labels = template.traitLabels.get(section.heading);
    if (!labels) continue;
    for (const label of labels) {
      if (!section.items.some(item => labelOf(item) === label)) report(`## ${section.heading} has no "${label}:" bullet`, section.lineNumber);
    }
    for (const item of section.items) {
      const mark = item.kind === 'bullet' ? readMark(item.text) : null;
      if (!mark || mark.trait === '') {
        report('a trait is one "- " bullet that ends in (source: ...) or (assumed)', item.lineNumber);
        continue;
      }
      total++;
      if (!mark.isOnlyMark) report('one mark per trait, at its end: split the trait or drop the mark in its middle', item.lineNumber);
      const isAnchor = labelOf(item) === kind.neverAssumed;
      if (!mark.sources) {
        assumed++;
        if (isAnchor) report(`"${kind.neverAssumed}" needs a source, never (assumed): without one, drop this persona or ask the owner`, item.lineNumber);
        if (section.heading === kind.standardsSection && CLAUSE.test(mark.trait)) hints.push(`${file}:${item.lineNumber}: a clause or section number in a standard that was not opened: open its page, or leave the number out`);
        continue;
      }
      if (PLACEHOLDER.test(item.text)) continue; // reported as not filled
      for (const source of mark.sources) {
        const problem = sourceProblem(source, isAnchor, app, file);
        if (problem) report(problem, item.lineNumber);
      }
    }
  }
  counts.assumed += assumed;
  counts.sourced += total - assumed;
  assumedPerFile.push(`${file.slice(0, 2)}: ${assumed} of ${total}`);
}

// ---- the other parts of a profile -----------------------------------------------------------------------------------

// Each section outside the traits, the missions, the Brief and Start: at least one bullet, nothing but bullets.
function checkOtherSections(parsed, template, report) {
  for (const { heading, lineNumber, items } of parsed.sections) {
    if (items.length === 0) report(`## ${heading} is empty`, lineNumber);
    if (template.traitLabels.has(heading) || ['Missions', 'Brief', 'Start'].includes(heading)) continue;
    for (const item of items) if (item.kind !== 'bullet') report(`## ${heading} holds "- " bullets only`, item.lineNumber);
  }
}

function checkMissions(section, file, report) {
  if (!section) return;
  const { items, lineNumber } = section;
  if (items.length < MIN_MISSIONS || items.length > MAX_MISSIONS) report(`${items.length} missions, need ${MIN_MISSIONS} to ${MAX_MISSIONS}`, lineNumber);
  for (const item of items) {
    const needsGo = item.kind === 'number' ? MISSION.exec(item.text)?.[1].toLowerCase() : null;
    if (!needsGo) report('a mission reads "1. <what>. Success: <what is seen>. Needs go: yes" (or no)', item.lineNumber);
    const risky = RISKY_MISSION.exec(item.text.split(' Success: ')[0]);
    if (needsGo === 'no' && risky) {
      hints.push(`${file}:${item.lineNumber}: "${oneLine(risky[0].replace(/^[, ]+/, ''))}" with "Needs go: no" is right only for invented data on a local or staging build, with nothing deleted and no message sent`);
    }
  }
}

function checkBrief(template, parsed, file, report) {
  const section = sectionOf(parsed, 'Brief');
  if (!section) return;
  checkFixedLines(sectionOf(template, 'Brief').items, section.items, '## Brief', report);
  for (const item of section.items) {
    if (/^(?:App|Target): /.test(item.text) && LOOSE_TARGET.test(item.text)) {
      hints.push(`${file}:${item.lineNumber}: name only the app and its address here; an exception to the safety lines is never written into a profile`);
    }
  }
}

// null when the path in a Start line is this profile: from the app folder, or absolute when it is saved outside it or
// there is no app folder (--app is then the persona folder).
function startPathProblem(written, filePath, app) {
  const named = nativePath(forwardSlashes(written.replaceAll('`', '')));
  const isInApp = app !== path.dirname(filePath) && isInside(filePath, app);
  const expected = forwardSlashes(isInApp ? path.relative(app, filePath) : filePath);
  const target = path.resolve(app, named);
  const isSameFile = fs.existsSync(target) && fs.realpathSync.native(target) === filePath;
  return isSameFile && isAbsolutePath(named) !== isInApp ? null : `the Start path must be ${expected}`;
}

function checkSkillInstalled(name, lineNumber, report) {
  if (!fs.existsSync(path.join(SKILLS_DIR, name, 'SKILL.md'))) report(`no skill "${name}" is installed`, lineNumber);
}

function checkStart(template, parsed, filePath, { kind, app }, report) {
  const section = sectionOf(parsed, 'Start');
  if (!section) return;
  const labels = sectionOf(template, 'Start').items.map(labelOf);
  const used = new Set();
  let skillLines = 0;
  for (const item of section.items) {
    const skillLine = START_SKILL.exec(item.text);
    const line = skillLine ?? START_OWN_TESTS.exec(item.text) ?? START_NOT_LIVE.exec(item.text);
    if (item.kind !== 'bullet' || !line || !labels.includes(line[1])) {
      report(`a line under ## Start reads "- ${labels.join('|')}: Load <path of this file>, then run skill <name>." and nothing else`, item.lineNumber);
      continue;
    }
    if (used.has(line[1])) report(`"${line[1]}:" stands twice under ## Start`, item.lineNumber);
    used.add(line[1]);
    const pathProblem = line[2] ? startPathProblem(line[2], filePath, app) : null;
    if (pathProblem) report(pathProblem, item.lineNumber);
    if (!skillLine) continue;
    skillLines++;
    checkSkillInstalled(skillLine[3], item.lineNumber, report);
    if (skillLine[1] !== 'Work' && CHANGING_SKILLS.has(skillLine[3])) report(`skill ${skillLine[3]} changes files: a ${skillLine[1]} line must not start it`, item.lineNumber);
  }
  if (kind.requiredStart && !used.has(kind.requiredStart)) report(`## Start has no "${kind.requiredStart}:" line`, section.lineNumber);
  if (skillLines === 0) report('## Start needs one line "Load <path of this file>, then run skill <name>."', section.lineNumber);
}

function checkSkillList(section, report) {
  for (const item of section?.items ?? []) {
    const name = /^`?([a-z0-9]+(?:-[a-z0-9]+)*)`?: \S/.exec(item.text)?.[1];
    if (name) checkSkillInstalled(name, item.lineNumber, report);
    else report('write "- <skill name>: <what for>"', item.lineNumber);
  }
}

// Names the line, never the value: the output must not repeat private data.
function checkContent(text, report) {
  text.split('\n').forEach((line, index) => {
    if (PLACEHOLDER.test(line)) report('a [FILL: ...] place is not filled', index + 1);
    for (const [message, isIn] of PRIVATE_DATA) if (isIn(line)) report(message, index + 1);
  });
}

function checkProfile(file, options, template, report) {
  const filePath = path.join(options.directory, file);
  const text = readText(filePath);
  if (text === null) {
    report('not UTF-8 text: save the file as UTF-8');
    return null;
  }
  const parsed = parse(text);
  checkHeadings(template, parsed, report);
  checkFixedLines(template.top, parsed.top, 'above the first heading', report);
  checkTraits(parsed, template, file, options, report);
  checkOtherSections(parsed, template, report);
  if (options.kind.hasMissions) checkMissions(sectionOf(parsed, 'Missions'), file, report);
  else checkSkillList(sectionOf(parsed, 'Skills to use'), report);
  checkBrief(template, parsed, file, report);
  checkStart(template, parsed, filePath, options, report);
  checkContent(text, report);
  return parsed;
}

// ---- the folder -----------------------------------------------------------------------------------------------------

const traitText = item => comparable(readMark(item.text)?.trait ?? item.text);

// Personas with the same traits find the same problems; two roles that own the same thing give the same findings.
function checkTwins(profiles, template, kind) {
  const seenTraits = new Map();
  const seenOwned = new Map();
  for (const { file, parsed } of profiles) {
    const traits = parsed.sections.filter(section => template.traitLabels.has(section.heading))
      .flatMap(section => section.items.map(item => `${section.heading}|${traitText(item)}`)).sort().join('\n');
    if (traits && seenTraits.has(traits)) problems.push(`${file}: same traits as ${seenTraits.get(traits)}: they must differ where it changes the result`);
    else seenTraits.set(traits, file);
    for (const item of sectionOf(parsed, kind.ownedSection)?.items ?? []) {
      const owner = seenOwned.get(traitText(item));
      if (owner && owner !== file) problems.push(`${file}:${item.lineNumber}: ${owner} owns the same: merge the two or split what they own`);
      else seenOwned.set(traitText(item), file);
    }
  }
}

function checkIndex(options, template, files, report) {
  const filePath = path.join(options.directory, INDEX_FILE);
  if (!isFile(filePath)) {
    report('file is missing');
    return;
  }
  const text = readText(filePath);
  if (text === null) {
    report('not UTF-8 text: save the file as UTF-8');
    return;
  }
  const parsed = parse(text);
  checkHeadings(template, parsed, report);
  checkFixedLines(template.top, parsed.top, 'above the first heading', report);
  checkOtherSections(parsed, template, report);
  checkContent(text, report);
  const countLine = parsed.top.find(item => item.text.startsWith('Count:'));
  const stated = /^Count: (\d+)\b/.exec(countLine?.text ?? '')?.[1];
  if (countLine && !stated) report('"Count:" needs the number of profiles in digits', countLine.lineNumber);
  else if (stated && Number(stated) !== options.count) report(`"Count:" says ${stated}, --count says ${options.count}`);
  const listed = [];
  for (const item of sectionOf(parsed, 'Personas')?.items ?? []) {
    const name = /^`?([^\s:`]+\.md)`?: \S/.exec(item.text)?.[1];
    if (!name) report('write "- <file>: <one line>"', item.lineNumber);
    else if (listed.includes(name)) report(`${name} is listed twice`, item.lineNumber);
    else if (!files.includes(name)) report(`${name} is listed but there is no such file`, item.lineNumber);
    listed.push(name);
  }
  for (const file of files) if (!listed.includes(file)) report(`${file} is not listed`);
}

function printResult(options, fileCount) {
  const plural = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
  for (const line of problems.slice(0, MAX_PROBLEMS_SHOWN)) console.log(line);
  if (problems.length > MAX_PROBLEMS_SHOWN) console.log(`... and ${problems.length - MAX_PROBLEMS_SHOWN} more`);
  for (const line of hints) console.log(`look again: ${line}`);
  if (problems.length > 0) {
    console.log(`FAILED: ${plural(problems.length, 'problem')}`);
    process.exitCode = 1;
    return;
  }
  for (const [source, numbers] of byHand) console.log(`check by hand: ${source} (${[...numbers].join(', ')})`);
  console.log(`assumed traits: ${assumedPerFile.join('; ')}`);
  console.log(`OK: ${plural(fileCount, `${options.kind.skill} profile`)} and ${INDEX_FILE}; ${plural(counts.sourced, 'trait')} with a source, ${counts.assumed} assumed; ${plural(counts.foundInApp, 'source')} found in the app, ${byHand.size} to check by hand`);
}

function main() {
  const options = readArguments(process.argv.slice(2));
  const profileTemplate = readTemplate(options.kind, 'profile-template.md');
  const indexTemplate = readTemplate(options.kind, 'index-template.md');
  if (profileTemplate.traitLabels.size === 0 || !sectionOf(profileTemplate, 'Brief') || !sectionOf(profileTemplate, 'Start') || !sectionOf(indexTemplate, 'Personas')) {
    stop(`damaged template in ${path.join(SKILLS_DIR, options.kind.skill, 'assets')}`);
  }
  const reporterFor = file => (message, lineNumber) => problems.push(`${file}${lineNumber ? `:${lineNumber}` : ''}: ${message}`);
  const files = fs.readdirSync(options.directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.md') && entry.name !== INDEX_FILE)
    .map(entry => entry.name).sort();
  const numbers = new Map();
  const profiles = [];
  for (const file of files) {
    const report = reporterFor(file);
    const number = PROFILE_NAME.exec(file)?.[1];
    if (!number) {
      report('the file name must be <nn>-<slug>.md (lower-case letters, digits, hyphens)');
      continue;
    }
    if (numbers.has(number)) report(`number ${number} is also used by ${numbers.get(number)}`);
    numbers.set(number, file);
    const parsed = checkProfile(file, options, profileTemplate, report);
    if (parsed) profiles.push({ file, parsed });
  }
  checkTwins(profiles, profileTemplate, options.kind);
  if (files.length !== options.count) problems.push(`${files.length} profiles in the folder, --count says ${options.count}`);
  checkIndex(options, indexTemplate, files, reporterFor(INDEX_FILE));
  printResult(options, files.length);
}

main();

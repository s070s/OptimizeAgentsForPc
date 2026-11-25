// Checks the references into docs/OPENCODE-FACTS.md (audit3 K1-01, Z3-06): docs/CLIENT-FACTS.md names a section and a
// row of it (`OPENCODE-FACTS §<n> (<row>)`), never a line number, which an edit above the row moves; every such section
// exists and holds the row's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT_FACTS = fs.readFileSync(path.join(REPO_DIR, 'docs', 'CLIENT-FACTS.md'), 'utf8');
// the other files that cite the OpenCode facts
const CITING_FILES = ['docs/CLIENT-FACTS.md', '.agents/project/DESIGN.md', 'README.md', 'AGENTS.md'];
const OPENCODE_FACTS = fs.readFileSync(path.join(REPO_DIR, 'docs', 'OPENCODE-FACTS.md'), 'utf8');
// `docs/OPENCODE-FACTS.md:56` or `DESIGN.md:24`: a reference by line number
const LINE_REFERENCE = /(?:OPENCODE-FACTS|DESIGN)\.md:\d/g;
// `OPENCODE-FACTS §4 (Skills)`: a section number and the row's words
const SECTION_REFERENCE = /OPENCODE-FACTS §(\d+) \(([^)]+)\)/g;

// The text of each numbered section (`## 4. Agents, commands, skills` up to the next `## `), by its number.
function sectionsByNumber(markdown) {
  const sections = new Map();
  for (const part of markdown.split(/^## /m).slice(1)) {
    const number = /^(\d+)\./.exec(part);
    if (number) sections.set(number[1], part);
  }
  return sections;
}

test('no doc names a line of OPENCODE-FACTS.md or DESIGN.md', () => {
  for (const file of CITING_FILES) {
    const text = fs.readFileSync(path.join(REPO_DIR, file), 'utf8');
    assert.deepEqual(text.match(LINE_REFERENCE) || [], [], file);
  }
});

test('every OPENCODE-FACTS section reference names a section that holds the row', () => {
  const sections = sectionsByNumber(OPENCODE_FACTS);
  const references = [...CLIENT_FACTS.matchAll(SECTION_REFERENCE)];
  assert.ok(references.length > 0, 'the OpenCode rows of CLIENT-FACTS cite OPENCODE-FACTS by section');
  for (const [reference, number, row] of references) {
    assert.ok(sections.has(number), `${reference}: OPENCODE-FACTS.md has no section ${number}`);
    assert.ok(sections.get(number).toLowerCase().includes(row.toLowerCase()), `${reference}: section ${number} does not hold "${row}"`);
  }
});

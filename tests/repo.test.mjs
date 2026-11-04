// Static checks of the repo: JSON files parse, skills have frontmatter within the description budget, the
// inventory is consistent, settings.json has no ask rules, and every hook script compiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLAUDE_DIR = path.join(REPO_DIR, 'claude');
const SKILLS_DIR = path.join(CLAUDE_DIR, 'skills');
const HOOKS_DIR = path.join(CLAUDE_DIR, 'hooks');
const INVENTORY_PATH = path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json');
const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);
// Claude Code lists every skill description in context; the sum stays within this budget.
const DESCRIPTION_BUDGET_CHARS = 8000;
const CHECK_TIMEOUT_MS = 30000;

function filesUnder(directory, extension) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) found.push(...filesUnder(fullPath, extension));
    else if (entry.isFile() && entry.name.endsWith(extension)) found.push(fullPath);
  }
  return found;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^﻿/, ''));
}

// name and description from the YAML frontmatter; a quoted value is unquoted, a block value (>, |) joined.
function readFrontmatter(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text);
  if (!match) return null;
  const fields = {};
  const lines = match[1].split('\n');
  for (let index = 0; index < lines.length; index++) {
    const field = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[index]);
    if (!field) continue;
    let value = field[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const blockLines = [];
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) blockLines.push(lines[++index].trim());
      value = blockLines.join(' ');
    } else if (value.startsWith('"')) {
      value = JSON.parse(value);
    } else if (value.startsWith("'")) {
      value = value.slice(1, -1).replace(/''/g, "'");
    }
    fields[field[1]] = value;
  }
  return fields;
}

function skillFiles() {
  return fs.readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(SKILLS_DIR, entry.name, 'SKILL.md'))
    .filter(filePath => fs.existsSync(filePath));
}

test('every JSON file under claude/ and in the repo root parses', () => {
  const rootJson = fs.readdirSync(REPO_DIR).filter(name => name.endsWith('.json')).map(name => path.join(REPO_DIR, name));
  const files = [...filesUnder(CLAUDE_DIR, '.json'), ...rootJson];
  assert.ok(files.length > 0);
  for (const filePath of files) {
    assert.doesNotThrow(() => readJson(filePath), `${path.relative(REPO_DIR, filePath)} does not parse`);
  }
});

test('every skill has frontmatter with a name and a description', () => {
  const files = skillFiles();
  assert.ok(files.length > 0);
  for (const filePath of files) {
    const fields = readFrontmatter(filePath);
    const label = path.relative(REPO_DIR, filePath);
    assert.ok(fields, `${label} has no frontmatter`);
    assert.ok(fields.name, `${label} has no name`);
    assert.ok(fields.description, `${label} has no description`);
  }
});

test(`skill descriptions together stay within ${DESCRIPTION_BUDGET_CHARS} characters`, () => {
  const total = skillFiles().reduce((sum, filePath) => sum + ((readFrontmatter(filePath) || {}).description || '').length, 0);
  assert.ok(total <= DESCRIPTION_BUDGET_CHARS, `descriptions total ${total} characters`);
});

const TECH_GUIDES_DIR = path.join(SKILLS_DIR, 'tech-guides');
const GUIDE_HEADINGS = ['## Correctness', '## Performance', '## Security', '## Errors and causes', '## Bad practices', '## Edge cases', '## Verify'];

function relativeLinks(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]).filter(target => !/^[a-z]+:/i.test(target) && !target.startsWith('#'));
}

// Collects every problem before failing, so one run lists them all.
test('tech-guides: every relative link resolves, every guide is indexed and has the required headings', () => {
  const markdownFiles = filesUnder(TECH_GUIDES_DIR, '.md');
  const problems = [];
  for (const filePath of markdownFiles) {
    for (const target of relativeLinks(filePath)) {
      const resolved = path.resolve(path.dirname(filePath), target.split('#')[0]);
      if (!fs.existsSync(resolved)) problems.push(`${path.relative(REPO_DIR, filePath)} links to missing ${target}`);
    }
  }
  const indexed = new Set(relativeLinks(path.join(TECH_GUIDES_DIR, 'SKILL.md')).map(target => path.resolve(TECH_GUIDES_DIR, target)));
  const guides = markdownFiles.filter(filePath => path.dirname(filePath) !== TECH_GUIDES_DIR);
  assert.ok(guides.length > 0);
  for (const filePath of guides) {
    const label = path.relative(REPO_DIR, filePath);
    if (!indexed.has(filePath)) problems.push(`${label} is not linked from SKILL.md`);
    const headings = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(line => line.startsWith('## '));
    if (headings.join('|') !== GUIDE_HEADINGS.join('|')) problems.push(`${label}: ## headings are ${headings.join(', ')}; need exactly ${GUIDE_HEADINGS.join(', ')}`);
  }
  assert.deepEqual(problems, []);
});

const MAX_GUIDE_LINES = 250;
const RULE_SECTIONS = ['## Correctness', '## Performance', '## Security', '## Edge cases'];

function guideFiles() {
  return filesUnder(TECH_GUIDES_DIR, '.md').filter(filePath => path.dirname(filePath) !== TECH_GUIDES_DIR);
}

function readLines(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n');
}

test(`tech-guides: every guide has at most ${MAX_GUIDE_LINES} lines`, () => {
  const tooLong = guideFiles().map(filePath => `${path.relative(REPO_DIR, filePath)}: ${readLines(filePath).length} lines`)
    .filter(label => Number.parseInt(label.split(': ')[1], 10) > MAX_GUIDE_LINES);
  assert.deepEqual(tooLong, []);
});

// A | inside a table cell, even inside backticks, starts a new column unless it is written \|.
test('tech-guides: every row of a table has as many columns as the table before it, so no | is left unescaped in a cell', () => {
  const problems = [];
  for (const filePath of guideFiles()) {
    let expectedColumns = 0;
    readLines(filePath).forEach((line, index) => {
      if (!line.startsWith('|')) {
        expectedColumns = 0;
        return;
      }
      const columns = line.split(/(?<!\\)\|/).length;
      if (expectedColumns === 0) expectedColumns = columns;
      if (columns !== expectedColumns) problems.push(`${path.relative(REPO_DIR, filePath)}:${index + 1} has ${columns - 1} pipes, the table header has ${expectedColumns - 1}`);
    });
  }
  assert.deepEqual(problems, []);
});

// A bullet may continue on indented lines; its source link can sit on the last one.
test('tech-guides: every rule bullet in the rule sections has a markdown link', () => {
  const problems = [];
  for (const filePath of guideFiles()) {
    let inRuleSection = false;
    let bullet = null;
    const closeBullet = () => {
      if (bullet && !/\]\([^)\s]+\)/.test(bullet.text)) problems.push(`${path.relative(REPO_DIR, filePath)}:${bullet.lineNumber} has no link`);
      bullet = null;
    };
    readLines(filePath).forEach((line, index) => {
      if (line.startsWith('## ')) {
        closeBullet();
        inRuleSection = RULE_SECTIONS.includes(line.trim());
      } else if (inRuleSection && line.startsWith('- ')) {
        closeBullet();
        bullet = { lineNumber: index + 1, text: line };
      } else if (bullet && /^\s+\S/.test(line)) {
        bullet.text += ` ${line.trim()}`;
      } else {
        closeBullet();
      }
    });
    closeBullet();
  }
  assert.deepEqual(problems, []);
});

test('inventory.json: unique ids, and every needs, with and group reference exists', () => {
  const inventory = readJson(INVENTORY_PATH);
  const items = [...inventory.tools, ...inventory.plugins];
  const ids = items.map(item => item.id);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), [], 'duplicate item ids');
  const groupIds = inventory.groups.map(group => group.id);
  assert.deepEqual(groupIds.filter((id, index) => groupIds.indexOf(id) !== index), [], 'duplicate group ids');
  // items are referenced by id, plugins by their short name (the part before @), as inventory.ps1 does;
  // needs is one name or a list of names
  const names = new Set(items.map(item => item.id.split('@')[0]));
  for (const item of items) {
    for (const needed of [].concat(item.needs || [], item.with || [])) {
      assert.ok(names.has(needed), `${item.id} needs unknown item ${needed}`);
    }
    for (const group of item.groups || []) assert.ok(groupIds.includes(group), `${item.id} names unknown group ${group}`);
  }
});

test('claude/settings.json has no permissions.ask (pre-bash.js asks instead)', () => {
  const settings = readJson(path.join(CLAUDE_DIR, 'settings.json'));
  assert.equal(Object.prototype.hasOwnProperty.call(settings.permissions || {}, 'ask'), false);
});

test('every hook script passes node --check', () => {
  const files = filesUnder(HOOKS_DIR, '.js');
  assert.ok(files.length > 0);
  for (const filePath of files) {
    const result = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8', timeout: CHECK_TIMEOUT_MS });
    assert.equal(result.status, 0, `${path.relative(REPO_DIR, filePath)}: ${result.stderr}`);
  }
});

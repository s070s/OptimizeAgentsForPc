// Static checks of every client's scratch render (tests/support/rendered-clients.mjs): JSON files parse, skills have
// frontmatter within the description budget, the tech guides are complete and well formed, the toolkit inventory is
// consistent, and every hook and plugin script compiles. Client-only checks of the native config live in
// tests/<client>/config.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_CLIENTS, REPO_DIR, describeEachClient } from './support/rendered-clients.mjs';
import { filesUnder, readFrontmatter, readJson, skillFiles } from './support/tree-files.mjs';
import { readManifest } from '../tools/render.mjs';

// Every client lists every skill description in its context; the sum stays within this budget.
const DESCRIPTION_BUDGET_CHARS = 8000;
const DESCRIPTION_WARN_SHARE = 0.95;
const CHECK_TIMEOUT_MS = 30000;
// extension and content hash of a script -> the result of its node --check, shared by the renders of every client
const CHECKED_SCRIPTS = new Map();
const GUIDE_HEADINGS = ['## Correctness', '## Performance', '## Security', '## Errors and causes', '## Bad practices', '## Edge cases', '## Verify'];
const MAX_GUIDE_LINES = 250;
const RULE_SECTIONS = ['## Correctness', '## Performance', '## Security', '## Edge cases'];
// Clients whose rules run long jobs in one foreground call (OpenCode does not use its background shells: the stop guard
// cannot track them; Codex has none).
const FOREGROUND_ONLY_CLIENTS = ['opencode', 'codex'];
// Clients whose guards refuse a removal command instead of asking (Copilot cannot show a hook's question; Codex refuses
// every wrapped form such as `cmd /c rd`).
const REMOVAL_REFUSED_CLIENTS = ['copilot', 'codex'];

test('every JSON file in the repo root parses', () => {
  for (const name of fs.readdirSync(REPO_DIR).filter(entry => entry.endsWith('.json'))) {
    assert.doesNotThrow(() => readJson(path.join(REPO_DIR, name)), `${name} does not parse`);
  }
});

function relativeLinks(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]).filter(target => !/^[a-z]+:/i.test(target) && !target.startsWith('#'));
}

function readLines(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n');
}

describeEachClient(ALL_CLIENTS, target => {
  const SKILLS_DIR = path.join(target.treeDir, 'skills');
  const TECH_GUIDES_DIR = path.join(SKILLS_DIR, 'tech-guides');
  const label = filePath => path.relative(target.treeDir, filePath);
  const guideFiles = () => filesUnder(TECH_GUIDES_DIR, '.md').filter(filePath => path.dirname(filePath) !== TECH_GUIDES_DIR);

  test('every JSON file of the render parses', () => {
    const files = filesUnder(target.treeDir, '.json');
    assert.ok(files.length > 0);
    for (const filePath of files) {
      assert.doesNotThrow(() => readJson(filePath), `${label(filePath)} does not parse`);
    }
  });

  test('every skill has frontmatter with a name and a description', () => {
    const files = skillFiles(SKILLS_DIR);
    assert.ok(files.length > 0);
    for (const filePath of files) {
      const fields = readFrontmatter(filePath);
      assert.ok(fields, `${label(filePath)} has no frontmatter`);
      assert.ok(fields.name, `${label(filePath)} has no name`);
      assert.ok(fields.description, `${label(filePath)} has no description`);
    }
  });

  // The 8000 is this repo's own ceiling on the descriptions alone; each client's documented skill-listing budget, or
  // that none was found, is in docs/CLIENT-FACTS.md ("Skill-listing budget"). What a client lists each session is
  // name + description, so that size and the headroom are printed on every run, with a warning above 95 % of the
  // ceiling; the assertion stays on the descriptions.
  test(`skill descriptions together stay within ${DESCRIPTION_BUDGET_CHARS} characters`, t => {
    const fieldsOfSkills = skillFiles(SKILLS_DIR).map(filePath => readFrontmatter(filePath) || {});
    const total = fieldsOfSkills.reduce((sum, fields) => sum + (fields.description || '').length, 0);
    const listed = fieldsOfSkills.reduce((sum, fields) => sum + (fields.name || '').length + (fields.description || '').length, 0);
    const warning = total > DESCRIPTION_BUDGET_CHARS * DESCRIPTION_WARN_SHARE ? ' WARNING: above 95 % of the budget' : '';
    t.diagnostic(`${target.id}: descriptions ${total} of ${DESCRIPTION_BUDGET_CHARS} characters (${DESCRIPTION_BUDGET_CHARS - total} left), name + description ${listed}${warning}`);
    assert.ok(total <= DESCRIPTION_BUDGET_CHARS, `descriptions total ${total} characters`);
  });

  // Collects every problem before failing, so one run lists them all.
  test('tech-guides: every relative link resolves, every guide is indexed and has the required headings', () => {
    const problems = [];
    for (const filePath of filesUnder(TECH_GUIDES_DIR, '.md')) {
      for (const linkTarget of relativeLinks(filePath)) {
        const resolved = path.resolve(path.dirname(filePath), linkTarget.split('#')[0]);
        if (!fs.existsSync(resolved)) problems.push(`${label(filePath)} links to missing ${linkTarget}`);
      }
    }
    const indexed = new Set(relativeLinks(path.join(TECH_GUIDES_DIR, 'SKILL.md')).map(linkTarget => path.resolve(TECH_GUIDES_DIR, linkTarget)));
    const guides = guideFiles();
    assert.ok(guides.length > 0);
    for (const filePath of guides) {
      if (!indexed.has(filePath)) problems.push(`${label(filePath)} is not linked from SKILL.md`);
      const headings = readLines(filePath).filter(line => line.startsWith('## '));
      if (headings.join('|') !== GUIDE_HEADINGS.join('|')) problems.push(`${label(filePath)}: ## headings are ${headings.join(', ')}; need exactly ${GUIDE_HEADINGS.join(', ')}`);
    }
    assert.deepEqual(problems, []);
  });

  test(`tech-guides: every guide has at most ${MAX_GUIDE_LINES} lines`, () => {
    const tooLong = guideFiles().filter(filePath => readLines(filePath).length > MAX_GUIDE_LINES)
      .map(filePath => `${label(filePath)}: ${readLines(filePath).length} lines`);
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
        if (columns !== expectedColumns) problems.push(`${label(filePath)}:${index + 1} has ${columns - 1} pipes, the table header has ${expectedColumns - 1}`);
      });
    }
    assert.deepEqual(problems, []);
  });

  // A bullet may continue on indented lines; its source link can sit on the last one.
  // The source is an https link, inline or reference-style (`[text][label]` with a `[label]: https://...` line in the same guide).
  test('tech-guides: every rule bullet in the rule sections has an https source link and every reference label is defined', () => {
    const problems = [];
    for (const filePath of guideFiles()) {
      const definedLabels = new Set([...fs.readFileSync(filePath, 'utf8').matchAll(/^\[([^\]]+)\]:\s*https?:\/\/\S+\s*$/gm)].map(match => match[1].toLowerCase()));
      const usedLabels = text => [...text.replace(/`[^`]*`/g, '').matchAll(/\[[^\]]+\]\[([^\]]+)\]/g)].map(match => match[1].toLowerCase());
      const hasSource = text => /\]\(https?:\/\/[^)\s]+\)/.test(text) || usedLabels(text).some(labelName => definedLabels.has(labelName));
      // A pointer bullet only links to another guide (relative .md links), as guide-format.md asks for rules a cross-cutting guide holds.
      const isPointer = text => /\]\((?!https?:)[^)\s]+\.md[^)\s]*\)/.test(text) && !/\]\(https?:/.test(text);
      readLines(filePath).forEach((line, index) => {
        for (const labelName of usedLabels(line)) {
          if (!definedLabels.has(labelName)) problems.push(`${label(filePath)}:${index + 1} uses the undefined link label [${labelName}]`);
        }
      });
      let inRuleSection = false;
      let bullet = null;
      const closeBullet = () => {
        if (bullet && !hasSource(bullet.text) && !isPointer(bullet.text)) problems.push(`${label(filePath)}:${bullet.lineNumber} has no https source link`);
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
    const inventory = readJson(path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json'));
    // Claude's inventory lists plugins, the other clients' list MCP servers
    const items = [...inventory.tools, ...(inventory.plugins ?? []), ...(inventory.mcp ?? [])];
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

  test('every hook and plugin script passes node --check', () => {
    const folders = ['hooks', 'plugins'].map(name => path.join(target.treeDir, name)).filter(folder => fs.existsSync(folder));
    const files = folders.flatMap(folder => [...filesUnder(folder, '.js'), ...filesUnder(folder, '.mjs')]);
    assert.ok(files.length > 0);
    for (const filePath of files) {
      // The shared hook files are byte-identical in every render, and no render has a package.json: one check per
      // distinct content and extension (the extension decides CommonJS or ES module) gives the same verdict.
      const key = `${path.extname(filePath)}:${crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')}`;
      if (!CHECKED_SCRIPTS.has(key)) {
        const result = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8', timeout: CHECK_TIMEOUT_MS });
        CHECKED_SCRIPTS.set(key, { status: result.status, stderr: result.stderr });
      }
      const checked = CHECKED_SCRIPTS.get(key);
      assert.equal(checked.status, 0, `${label(filePath)}: ${checked.stderr}`);
    }
  });

  const rulesText = () => fs.readFileSync(path.join(target.treeDir, readManifest(target.id).targets['rules/global.md']), 'utf8');
  const agentTexts = () => {
    const files = filesUnder(path.join(target.treeDir, 'agents'), '');
    return new Map(files.map(filePath => [path.basename(filePath), fs.readFileSync(filePath, 'utf8')]));
  };

  test('the implementer waits for long runs the way this client runs them', () => {
    const implementer = [...agentTexts()].find(([name]) => name.startsWith('implementer.'));
    assert.ok(implementer, 'no implementer agent file');
    if (FOREGROUND_ONLY_CLIENTS.includes(target.id)) {
      assert.doesNotMatch(implementer[1], /completion notice|background run/);
      assert.match(implementer[1], /one foreground `heavy\.mjs` call/);
    } else {
      assert.match(implementer[1], /never in a sleep or polling loop/);
    }
  });

  test('no agent description offers reviews to the implementer, and the reviewer answers a non-review brief directly', () => {
    const files = [...agentTexts().values()];
    const codexConfig = path.join(target.treeDir, 'config.toml');
    if (fs.existsSync(codexConfig)) files.push(fs.readFileSync(codexConfig, 'utf8'));
    for (const text of files) assert.doesNotMatch(text, /single-file reviews/);
    const reviewer = [...agentTexts()].find(([name]) => name.startsWith('reviewer.'));
    assert.match(reviewer[1], /instead of a review gets a direct answer/);
  });

  test('the rules file names only this client\'s tools and steps', () => {
    const text = rulesText();
    assert.doesNotMatch(text, /session's task list/);
    if (target.id !== 'claude') assert.doesNotMatch(text, /TaskStop/);
    // where the guards refuse every removal, the rules hand the reserved-name recipe to the user instead of running it
    if (REMOVAL_REFUSED_CLIENTS.includes(target.id)) assert.match(text, /give the exact command \(`cmd \/c rd [^`]+`\) for me to run/);
    else assert.match(text, /remove it at once \(pwsh: `cmd \/c rd/);
  });

  test('the C# and justfile rules reach the client, as a rule file or inline in the rules file', () => {
    const texts = filesUnder(target.treeDir, '.md').map(filePath => fs.readFileSync(filePath, 'utf8'));
    assert.ok(texts.some(text => text.includes('`roslynator analyze <sln|csproj> -v m`')), 'no C# rule');
    assert.ok(texts.some(text => text.includes('set windows-shell := ["pwsh"')), 'no justfile rule');
  });
});

// Static checks of the repo: JSON files parse, skills have frontmatter OpenCode accepts within the description budget,
// the inventory is consistent, opencode.json uses only the 1.x schema, agents and commands are well formed, no file
// still names a Claude Code only tool, and every guard script compiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENCODE_DIR = path.join(REPO_DIR, 'opencode');
const SKILLS_DIR = path.join(OPENCODE_DIR, 'skills');
const HOOKS_DIR = path.join(OPENCODE_DIR, 'hooks');
const INVENTORY_PATH = path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json');
const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);
// OpenCode lists every skill description in context; the sum stays within this budget.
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

test('every JSON file under opencode/ and in the repo root parses', () => {
  const rootJson = fs.readdirSync(REPO_DIR).filter(name => name.endsWith('.json')).map(name => path.join(REPO_DIR, name));
  const files = [...filesUnder(OPENCODE_DIR, '.json'), ...rootJson];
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
  const items = [...inventory.tools, ...inventory.mcp];
  const ids = items.map(item => item.id);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), [], 'duplicate item ids');
  const groupIds = inventory.groups.map(group => group.id);
  assert.deepEqual(groupIds.filter((id, index) => groupIds.indexOf(id) !== index), [], 'duplicate group ids');
  // items are referenced by id (tools and MCP servers share one namespace), as inventory.ps1 does;
  // needs is one name or a list of names
  const names = new Set(items.map(item => item.id));
  for (const item of items) {
    for (const needed of [].concat(item.needs || [], item.with || [])) {
      assert.ok(names.has(needed), `${item.id} needs unknown item ${needed}`);
    }
    for (const group of item.groups || []) assert.ok(groupIds.includes(group), `${item.id} names unknown group ${group}`);
  }
});

// OpenCode 2 (the version OpenCode Desktop bundles) reads its own key names; the OpenCode 1 names are deprecated there,
// and an entry must not mix the two formats, so the repo writes only the 2.x names.
const V1_ONLY_KEYS = ['permission', 'agent', 'mode', 'command', 'plugin', 'autoupdate', 'provider', 'tools', 'snapshot', 'attachment', 'reference', 'autoshare'];
const PERMISSION_EFFECTS = ['allow', 'ask', 'deny'];
// OpenCode 2 Core permission actions (docs/OPENCODE-FACTS.md); bash, task, write and patch were OpenCode 1's names.
const PERMISSION_ACTIONS = ['read', 'edit', 'glob', 'grep', 'shell', 'subagent', 'skill', 'question', 'webfetch', 'websearch', 'external_directory', 'execute'];

test('opencode.json: 2.x keys only, valid permission rules, no per-PC or secret values', () => {
  const config = readJson(path.join(OPENCODE_DIR, 'opencode.json'));
  assert.equal(config.$schema, 'https://opencode.ai/config.json');
  for (const key of V1_ONLY_KEYS) assert.ok(!(key in config), `${key} is an OpenCode 1 key`);
  for (const key of ['model', 'small_model', 'provider', 'providers', 'enabled_providers', 'disabled_providers', 'username', 'shell', 'agents']) {
    assert.ok(!(key in config), `${key} is per PC: bootstrap.ps1 (-Model, -AgentModel, Git Bash) or the owner sets it`);
  }
  assert.equal(config.update, 'notify');
  assert.ok(Array.isArray(config.permissions), 'permissions is an ordered list');
  for (const rule of config.permissions) {
    assert.deepEqual(Object.keys(rule).sort(), ['action', 'effect', 'resource'], JSON.stringify(rule));
    assert.ok(PERMISSION_ACTIONS.includes(rule.action), `action ${rule.action}`);
    assert.ok(PERMISSION_EFFECTS.includes(rule.effect), `effect ${rule.effect}`);
    assert.equal(typeof rule.resource, 'string');
  }
  // An edit allow-all comes after the plan and explore agents' own edit deny (the last match wins) and would let them
  // edit; the build agent allows edits by default. An external_directory catch-all would come after OpenCode's own
  // allow rules for its folders.
  assert.ok(!config.permissions.some(rule => rule.action === 'edit'), 'no top-level edit rule');
  assert.ok(!config.permissions.some(rule => rule.action === 'external_directory' && rule.resource === '*'), 'no catch-all in external_directory');
  assert.deepEqual(Object.keys(config.mcp), ['servers']);
  for (const [name, server] of Object.entries(config.mcp.servers)) {
    assert.ok(['local', 'remote'].includes(server.type), `mcp.servers.${name} needs a type`);
    assert.equal(server.disabled, true, `mcp.servers.${name} stays off until a project needs it`);
    assert.ok(!('enabled' in server), `mcp.servers.${name}: "enabled" is the OpenCode 1 name`);
    if (server.type === 'local') assert.ok(Array.isArray(server.command), `mcp.servers.${name}.command is an array`);
    for (const value of Object.values(server.headers || {})) assert.match(value, /\{env:[A-Z0-9_]+\}/, `mcp.servers.${name} headers use an {env:} reference`);
  }
  const inventory = readJson(INVENTORY_PATH);
  assert.deepEqual(Object.keys(config.mcp.servers).sort(), inventory.mcp.map(server => server.id).sort(), 'opencode.json mcp servers = inventory mcp');
  assert.deepEqual(config.instructions, ['<CFG>/rules/machine.md']);
});

test('env.json: text values only, no secret-looking name', () => {
  const environment = readJson(path.join(OPENCODE_DIR, 'env.json'));
  for (const [name, value] of Object.entries(environment)) {
    assert.equal(typeof value, 'string', name);
    assert.doesNotMatch(name, /KEY|TOKEN|SECRET|PASSWORD|CRED|AUTH|COOKIE|SESSION/i, name);
  }
});

// OpenCode: the skill id comes from the folder; the name field should match it, in lowercase kebab case, 1 to 64 characters.
test('every skill folder name is a valid OpenCode skill id and equals the name in its frontmatter', () => {
  for (const filePath of skillFiles()) {
    const folder = path.basename(path.dirname(filePath));
    assert.match(folder, /^[a-z0-9]+(-[a-z0-9]+)*$/, folder);
    assert.ok(folder.length <= 64, folder);
    assert.equal(readFrontmatter(filePath).name, folder, filePath);
  }
});

test('agents: a description, mode subagent, no model (per PC), 2.x permission rules, read-only roles deny edits', () => {
  const agentsDir = path.join(OPENCODE_DIR, 'agents');
  const names = fs.readdirSync(agentsDir).map(name => name.replace(/\.md$/, '')).sort();
  assert.deepEqual(names, ['implementer', 'reviewer', 'searcher']);
  for (const name of names) {
    const text = fs.readFileSync(path.join(agentsDir, `${name}.md`), 'utf8').replace(/\r\n/g, '\n');
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(frontmatter, name);
    assert.match(frontmatter[1], /^description: ".+"$/m, name);
    assert.match(frontmatter[1], /^mode: subagent$/m, name);
    assert.doesNotMatch(frontmatter[1], /^(model|variant|temperature|tools|permission|prompt|maxSteps):/m, `${name}: no OpenCode 1 key, no per-PC model`);
    assert.match(frontmatter[1], /^permissions:$/m, name);
    // a file that mixes the formats is read as 2.x and its 1.x fields are dropped: every rule is a 2.x rule
    for (const line of frontmatter[1].split('\n').filter(entry => /^\s+- /.test(entry))) {
      const rule = /^\s+- \{ action: ([a-z_]+), resource: "([^"]*)", effect: (allow|ask|deny) \}$/.exec(line);
      assert.ok(rule, `${name}: ${line}`);
      assert.ok(PERMISSION_ACTIONS.includes(rule[1]), `${name}: action ${rule[1]}`);
    }
  }
  const permissionOf = name => fs.readFileSync(path.join(agentsDir, `${name}.md`), 'utf8');
  assert.match(permissionOf('searcher'), /action: edit, resource: "\*", effect: deny/);
  assert.match(permissionOf('searcher'), /action: shell, resource: "\*", effect: deny/);
  assert.match(permissionOf('reviewer'), /action: edit, resource: "\*", effect: deny/);
  assert.doesNotMatch(permissionOf('implementer'), /action: edit, resource: "\*", effect: deny/);
});

test('commands: each has a description and a body', () => {
  const commandsDir = path.join(OPENCODE_DIR, 'commands');
  const files = fs.readdirSync(commandsDir).filter(name => name.endsWith('.md'));
  assert.ok(files.length > 0);
  for (const name of files) {
    const text = fs.readFileSync(path.join(commandsDir, name), 'utf8').replace(/\r\n/g, '\n');
    const match = /^---\ndescription: .+\n---\n\n(\S[\s\S]*)$/.exec(text);
    assert.ok(match, `${name} needs a description and a body`);
    assert.doesNotMatch(text, /^template:/m, `${name}: the body is the template`);
  }
});

// What the port replaced must not creep back in: Claude Code tool names, its folders, its variables.
const CLAUDE_ONLY = /~\/\.claude\/(skills|scripts|hooks|rules)|\$HOME\/\.claude\/(skills|scripts|hooks)|CLAUDE_SKILL_DIR|AskUserQuestion|preview_start|SendMessage|TodoWrite|ExitPlanMode|mcp__ccd_|claude mcp add|claude plugin/;

test('no installed file names a Claude Code only tool, folder or variable', () => {
  const problems = [];
  for (const filePath of filesUnder(OPENCODE_DIR, '')) {
    if (!/\.(md|js|mjs|sh|py|ps1|json)$/.test(filePath) || /[\\/](adapters|evals)[\\/]/.test(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    const match = CLAUDE_ONLY.exec(text);
    if (match) problems.push(`${path.relative(REPO_DIR, filePath)}: ${match[0]}`);
  }
  assert.deepEqual(problems, []);
});

test('every guard script and the plugin pass node --check', () => {
  const files = [...filesUnder(HOOKS_DIR, '.js'), ...filesUnder(HOOKS_DIR, '.mjs'), ...filesUnder(path.join(OPENCODE_DIR, 'plugins'), '.js')];
  assert.ok(files.length > 0);
  for (const filePath of files) {
    const result = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8', timeout: CHECK_TIMEOUT_MS });
    assert.equal(result.status, 0, `${path.relative(REPO_DIR, filePath)}: ${result.stderr}`);
  }
});

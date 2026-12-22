// Lists every item of each client's render and checks the parity matrix of docs/PARITY.md against them. Usage:
//   node tools/parity-inventory.mjs            prints each matrix problem (exit 1) or "parity matrix complete"
//   node tools/parity-inventory.mjs --rows     prints a matrix row for every item, `present` where a client has it
//                                              and `?` where it does not (fill those in by hand)
// An item is `<kind>:<name>`: skill, skill-file (a file of a skill other than SKILL.md), rule, command, agent, event
// (a hook event, kebab-case), mcp, plugin, env (shell environment), setting (a top-level key of the client's own
// config files), guard (a non-empty key of hooks/cc/client.json) and file (every other rendered file).
// The matrix ("## Matrix" of docs/PARITY.md) has one row per item, `| \`<item>\` | <Claude> | <OpenCode> | <Codex> |
// <Copilot> |`: `present` where the client's render has the item, else `equivalent: ...` or `gap: ...`. A skill file
// every client has needs no row (its skill's row covers it).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_DIR, renderClient } from './render.mjs';
import { parseToml } from './toml-merge.mjs';

export const CLIENTS = ['claude', 'opencode', 'codex', 'copilot'];
export const PARITY_FILE = path.join(REPO_DIR, 'docs', 'PARITY.md');
const MATRIX_HEADING = '## Matrix';
const ABSENT_CELL = /^(equivalent|gap): \S/;
const PRESENT_CELL = 'present';

// The global rules file and the folders and suffixes each client renders a rule, an agent or a command as.
const GLOBAL_RULE_FILES = new Set(['CLAUDE.md', 'AGENTS.md', 'instructions/tailor-agents.instructions.md']);
const RULE_PATTERNS = [/^rules\/([^/]+)\.md$/, /^skills\/rules-([^/]+)\/SKILL\.md$/, /^instructions\/([^/]+)\.instructions\.md$/];
const AGENT_PATTERN = /^agents\/([^/.]+)(?:\.agent)?\.(?:md|toml)$/;
const COMMAND_PATTERN = /^commands\/([^/]+)\.md$/;
const SKILL_PATTERN = /^skills\/([^/]+)\/(.+)$/;
// OpenCode's plugin registers no named events: the guards plugin's hooks, and the hook event each one stands for.
const OPENCODE_HOOK_EVENTS = [
  ["ctx.session.hook('context'", 'session-start'],
  ["ctx.session.hook('prompt'", 'user-prompt-submit'],
  ["ctx.tool.hook('execute.before'", 'pre-tool-use'],
  ["ctx.permission.hook('evaluate'", 'permission-request'],
  ["ctx.tool.hook('execute.after'", 'post-tool-use'],
  ["ctx.session.hook('compaction'", 'pre-compact'],
  ["'session.execution.succeeded'", 'stop'],
  ["run('sweep.js', [], { cwd: directory })", 'session-end'],
];

const kebab = name => name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
const textOf = (rendered, relativePath) => rendered.get(relativePath)?.toString('utf8').replace(/^\uFEFF/, '');
const jsonOf = (rendered, relativePath) => {
  const text = textOf(rendered, relativePath);
  return text === undefined ? null : JSON.parse(text);
};
const isFilled = value => value !== null && value !== undefined && value !== ''
  && !(Array.isArray(value) && value.length === 0) && !(typeof value === 'object' && Object.keys(value).length === 0);

// The item a rendered path stands for, or null when a config file's contents stand for its items instead.
function pathItem(relativePath) {
  if (GLOBAL_RULE_FILES.has(relativePath)) return 'rule:global';
  for (const pattern of RULE_PATTERNS) {
    const match = pattern.exec(relativePath);
    if (match) return `rule:${match[1]}`;
  }
  const agent = AGENT_PATTERN.exec(relativePath);
  if (agent) return `agent:${agent[1]}`;
  const command = COMMAND_PATTERN.exec(relativePath);
  if (command) return `command:${command[1]}`;
  if (relativePath === 'skills/SKILLS-INDEX.md') return 'file:SKILLS-INDEX.md';
  const skill = SKILL_PATTERN.exec(relativePath);
  if (skill) return skill[2] === 'SKILL.md' ? `skill:${skill[1]}` : `skill-file:${skill[1]}/${skill[2]}`;
  return `file:${relativePath}`;
}

// The hook events of the client's native hook config, kebab-case (permissionRequest and PermissionRequest are one).
function eventItems(rendered) {
  const hookFiles = ['settings.json', 'codex-hooks.json', 'tailor-agents.hooks.json'];
  const events = hookFiles.flatMap(file => Object.keys(jsonOf(rendered, file)?.hooks || {}));
  const plugin = textOf(rendered, 'hooks/guard-core.mjs') || '';
  for (const [marker, event] of OPENCODE_HOOK_EVENTS) if (plugin.includes(marker)) events.push(event);
  return events.map(event => `event:${kebab(event)}`);
}

function codexConfig(rendered) {
  const text = textOf(rendered, 'config.toml');
  return text === undefined ? null : parseToml(text).data;
}

function mcpItems(rendered) {
  const opencode = Object.keys(jsonOf(rendered, 'opencode.json')?.mcp?.servers || {});
  const copilot = Object.keys(jsonOf(rendered, 'mcp-config.json')?.mcpServers || {});
  const codex = Object.keys(codexConfig(rendered)?.mcp_servers || {});
  return [...opencode, ...copilot, ...codex].map(id => `mcp:${id}`);
}

// Claude Code plugins, by name without their marketplace.
function pluginItems(rendered) {
  return (jsonOf(rendered, 'plugins.json')?.plugins || []).map(plugin => `plugin:${plugin.id.split('@')[0]}`);
}

// The variables set in the client's shell tool environment.
function envItems(rendered) {
  const claude = Object.keys(jsonOf(rendered, 'settings.json')?.env || {});
  const opencode = Object.keys(jsonOf(rendered, 'env.json') || {});
  const codex = Object.keys(codexConfig(rendered)?.shell_environment_policy?.set || {});
  return [...claude, ...opencode, ...codex].map(name => `env:${name}`);
}

// The top-level keys of the client's own config files (Claude's and Copilot's settings.json, opencode.json,
// Codex's config.toml).
function settingItems(rendered) {
  const settings = Object.keys(jsonOf(rendered, 'settings.json') || {});
  const opencode = Object.keys(jsonOf(rendered, 'opencode.json') || {}).filter(key => key !== '$schema');
  const codex = Object.keys(codexConfig(rendered) || {});
  return [...settings, ...opencode, ...codex].map(key => `setting:${key}`);
}

function guardItems(rendered) {
  const client = jsonOf(rendered, 'hooks/cc/client.json') || {};
  return Object.entries(client).filter(([, value]) => isFilled(value)).map(([key]) => `guard:${key}`);
}

// Every item of one client's render (a Map of installed path to bytes, as renderClient returns it).
export function inventoryOf(rendered) {
  const items = new Set([...rendered.keys()].filter(relativePath => relativePath !== '.rendered').map(pathItem));
  for (const item of [...eventItems(rendered), ...mcpItems(rendered), ...pluginItems(rendered), ...envItems(rendered),
    ...settingItems(rendered), ...guardItems(rendered)]) items.add(item);
  return items;
}

export function renderInventories() {
  return Object.fromEntries(CLIENTS.map(client => [client, inventoryOf(renderClient(client))]));
}

// The matrix rows of the PARITY.md text: Map of item to its four cells (Claude, OpenCode, Codex, Copilot), plus the
// items listed twice.
export function parseMatrix(text) {
  const start = text.indexOf(`\n${MATRIX_HEADING}\n`);
  if (start < 0) return { rows: new Map(), duplicates: [], found: false };
  const end = text.indexOf('\n## ', start + 1);
  const rows = new Map();
  const duplicates = [];
  for (const line of text.slice(start, end < 0 ? undefined : end).split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    const item = cells[0].replace(/^`|`$/g, '');
    if (rows.has(item)) duplicates.push(item);
    rows.set(item, cells.slice(1));
  }
  return { rows, duplicates, found: true };
}

// A skill file every client has is covered by its skill's row.
function needsRow(item, inventories) {
  return !item.startsWith('skill-file:') || CLIENTS.some(client => !inventories[client].has(item));
}

// Every way the matrix and the renders disagree, as sentences; empty when the matrix is complete.
export function parityProblems(inventories, text) {
  const { rows, duplicates, found } = parseMatrix(text);
  if (!found) return [`docs/PARITY.md has no "${MATRIX_HEADING}" section`];
  const problems = duplicates.map(item => `${item}: listed twice`);
  const allItems = new Set(CLIENTS.flatMap(client => [...inventories[client]]));
  for (const item of [...allItems].sort()) {
    if (!rows.has(item) && needsRow(item, inventories)) {
      const holders = CLIENTS.filter(client => inventories[client].has(item));
      problems.push(`${item}: in the render of ${holders.join(', ')} but has no row`);
    }
  }
  for (const [item, cells] of rows) {
    if (!allItems.has(item)) {
      problems.push(`${item}: has a row but no client renders it`);
      continue;
    }
    if (cells.length !== CLIENTS.length) {
      problems.push(`${item}: ${cells.length} cells instead of ${CLIENTS.length}`);
      continue;
    }
    CLIENTS.forEach((client, index) => {
      const cell = cells[index];
      if (inventories[client].has(item) && cell !== PRESENT_CELL) problems.push(`${item}: ${client} has it, the cell says "${cell}"`);
      if (!inventories[client].has(item) && !ABSENT_CELL.test(cell)) {
        problems.push(`${item}: ${client} lacks it and the cell is neither "equivalent: ..." nor "gap: ..." ("${cell}")`);
      }
    });
  }
  return problems;
}

function matrixRows(inventories) {
  const allItems = new Set(CLIENTS.flatMap(client => [...inventories[client]]));
  return [...allItems].filter(item => needsRow(item, inventories)).sort().map(item =>
    `| \`${item}\` | ${CLIENTS.map(client => (inventories[client].has(item) ? PRESENT_CELL : '?')).join(' | ')} |`);
}

function main(args) {
  const inventories = renderInventories();
  if (args[0] === '--rows') {
    console.log(matrixRows(inventories).join('\n'));
    return 0;
  }
  const problems = parityProblems(inventories, fs.readFileSync(PARITY_FILE, 'utf8'));
  for (const problem of problems) console.log(problem);
  if (problems.length === 0) console.log('parity matrix complete');
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

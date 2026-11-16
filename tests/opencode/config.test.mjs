// Checks the OpenCode 2 native config of a scratch render of the opencode tree against the shared hooks and skills:
// every guard script the plugin starts has a lib.js time budget equal to guard-core.mjs's timeout, opencode.json's
// shell deny rules leave the read-only git stash forms to pre-bash, opencode.json, env.json, the agents and the commands
// use OpenCode 2's format with no per-PC or secret values, skill ids are valid, and the installed files use OpenCode's
// agent calls, never Claude Code's tool options, folders or variables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderClients } from '../support/rendered-clients.mjs';
import { filesUnder, readFrontmatter, readJson, skillFiles } from '../support/tree-files.mjs';

const TREE_DIR = renderClients(['opencode'])[0].treeDir;
const lib = createRequire(import.meta.url)(path.join(TREE_DIR, 'hooks', 'cc', 'lib.js'));
const SKILLS_DIR = path.join(TREE_DIR, 'skills');

test('every guard script the plugin starts has a time budget in lib.js equal to its timeout', async () => {
  const { HOOK_TIMEOUTS_MS } = await import(pathToFileURL(path.join(TREE_DIR, 'hooks', 'guard-core.mjs')).href);
  assert.ok(lib.HOOK_TIME_BUDGETS_MS, 'lib.js names the time budget of each script');
  for (const [key, timeoutMs] of Object.entries(HOOK_TIMEOUTS_MS)) {
    assert.equal(lib.HOOK_TIME_BUDGETS_MS[key], timeoutMs, key);
  }
  for (const key of Object.keys(lib.HOOK_TIME_BUDGETS_MS)) {
    // sweep.js --orphans is started detached by --quick, not by the plugin
    if (key !== 'sweep.js --orphans') assert.ok(key in HOOK_TIMEOUTS_MS, `${key} has a timeout in guard-core.mjs`);
  }
});

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// True when a bash permission pattern of opencode.json covers the command: `*` stands for any text, and a pattern
// ending in ` *` also covers the bare command.
function patternMatches(pattern, command) {
  const parts = pattern.endsWith(' *') ? pattern.slice(0, -2) : pattern;
  const source = parts.split('*').map(escapeRegex).join('.*');
  return new RegExp('^' + source + (pattern.endsWith(' *') ? '( .*)?' : '') + '$').test(command);
}

test('opencode.json shell deny rules leave the read-only git stash list and show to the hook', () => {
  const config = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'opencode.json'), 'utf8'));
  const denyPatterns = config.permissions.filter(rule => rule.action === 'shell' && rule.effect === 'deny').map(rule => rule.resource);
  assert.ok(denyPatterns.length > 0, 'the config denies the destructive git forms');
  for (const command of ['git stash list', 'git stash show -p']) {
    assert.deepEqual(denyPatterns.filter(pattern => patternMatches(pattern, command)), [], command);
  }
});

// OpenCode 2 (the version OpenCode Desktop bundles) reads its own key names; the OpenCode 1 names are deprecated there,
// and an entry must not mix the two formats, so the repo writes only the 2.x names.
const V1_ONLY_KEYS = ['permission', 'agent', 'mode', 'command', 'plugin', 'autoupdate', 'provider', 'tools', 'snapshot', 'attachment', 'reference', 'autoshare'];
const PERMISSION_EFFECTS = ['allow', 'ask', 'deny'];
// OpenCode 2 Core permission actions (docs/OPENCODE-FACTS.md); bash, task, write and patch were OpenCode 1's names.
const PERMISSION_ACTIONS = ['read', 'edit', 'glob', 'grep', 'shell', 'subagent', 'skill', 'question', 'webfetch', 'websearch', 'external_directory', 'execute'];

test('opencode.json: 2.x keys only, valid permission rules, no per-PC or secret values', () => {
  const config = readJson(path.join(TREE_DIR, 'opencode.json'));
  assert.equal(config.$schema, 'https://opencode.ai/config.json');
  for (const key of V1_ONLY_KEYS) assert.ok(!(key in config), `${key} is an OpenCode 1 key`);
  for (const key of ['model', 'small_model', 'provider', 'providers', 'enabled_providers', 'disabled_providers', 'username', 'shell', 'agents']) {
    assert.ok(!(key in config), `${key} is per PC: install.ps1 (-Model, -AgentModel, Git Bash) or the owner sets it`);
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
  const inventory = readJson(path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json'));
  assert.deepEqual(Object.keys(config.mcp.servers).sort(), inventory.mcp.map(server => server.id).sort(), 'opencode.json mcp servers = inventory mcp');
  assert.deepEqual(config.instructions, ['<CFG>/rules/machine.md']);
});

test('env.json: text values only, no secret-looking name', () => {
  const environment = readJson(path.join(TREE_DIR, 'env.json'));
  for (const [name, value] of Object.entries(environment)) {
    assert.equal(typeof value, 'string', name);
    assert.doesNotMatch(name, /KEY|TOKEN|SECRET|PASSWORD|CRED|AUTH|COOKIE|SESSION/i, name);
  }
});

// OpenCode: the skill id comes from the folder; the name field should match it, in lowercase kebab case, 1 to 64 characters.
test('every skill folder name is a valid OpenCode skill id and equals the name in its frontmatter', () => {
  for (const filePath of skillFiles(SKILLS_DIR)) {
    const folder = path.basename(path.dirname(filePath));
    assert.match(folder, /^[a-z0-9]+(-[a-z0-9]+)*$/, folder);
    assert.ok(folder.length <= 64, folder);
    assert.equal(readFrontmatter(filePath).name, folder, filePath);
  }
});

test('agents: a description, mode subagent, no model (per PC), 2.x permission rules, read-only roles deny edits', () => {
  const agentsDir = path.join(TREE_DIR, 'agents');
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
  const commandsDir = path.join(TREE_DIR, 'commands');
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
  for (const filePath of filesUnder(TREE_DIR, '')) {
    if (!/\.(md|js|mjs|sh|py|ps1|json)$/.test(filePath) || /[\\/](adapters|evals)[\\/]/.test(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    const match = CLAUDE_ONLY.exec(text);
    if (match) problems.push(`${path.relative(TREE_DIR, filePath)}: ${match[0]}`);
  }
  assert.deepEqual(problems, []);
});

test('the worktree-item-pipeline skill prescribes rg -uu', () => {
  const skill = fs.readFileSync(path.join(SKILLS_DIR, 'worktree-item-pipeline', 'SKILL.md'), 'utf8');
  assert.match(skill, /rg -uu/);
});

// The AGENTS.md Agents rule: a helper is started by naming an agent (its model comes from opencode.json). The skills
// must not carry the Claude Code tool options that OpenCode's task tool does not have.
test('no skill uses Claude-only agent options, and the helper template names an agent', () => {
  const claudeOnly = /subagent_type|SendMessage|Workflow\(|run_in_background|isolation: "worktree"|preview_start|ToolSearch/;
  for (const filePath of filesUnder(SKILLS_DIR, '')) {
    if (!/\.(md|js|mjs|sh|py)$/.test(filePath) || /[\\/](adapters|evals)[\\/]/.test(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    // the translation notes may name what they replaced
    if (/OpenCode (has no|cannot)/.test(text) && !claudeOnly.test(text)) continue;
    assert.doesNotMatch(text, claudeOnly, `${path.relative(TREE_DIR, filePath)} names a Claude Code only tool option`);
  }
  const reference = fs.readFileSync(path.join(SKILLS_DIR, 'parallel-helpers', 'reference.md'), 'utf8');
  assert.match(reference, /Task call: the project's implementer agent/);
});

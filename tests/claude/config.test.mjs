// Checks the Claude Code native config of a scratch render of the claude tree against the shared hooks and skills:
// settings.json hook timeouts equal lib.js's time budgets, it has no ask rules, it allows every Bash and PowerShell command and still denies the destructive git forms, its deny rules leave the read-only git stash forms to
// pre-bash and refuse reads of the usual .env files, every hook command runs an installed script, the matchers run pre-bash,
// pre-edit-write and pre-read (MCP tools included) for the tools they guard, and the Claude-only Workflow script
// of worktree-item-pipeline (item-pipeline.js) sets model and effort on every agent call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { matcherMatches } from '../support/hook-matcher.mjs';
import { renderClients } from '../support/rendered-clients.mjs';

const TREE_DIR = renderClients(['claude'])[0].treeDir;
const SETTINGS = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'settings.json'), 'utf8'));
const lib = createRequire(import.meta.url)(path.join(TREE_DIR, 'hooks', 'cc', 'lib.js'));
const SKILLS_DIR = path.join(TREE_DIR, 'skills');
const ITEM_PIPELINE = path.join(SKILLS_DIR, 'worktree-item-pipeline', 'scripts', 'item-pipeline.js');
const SECOND_MS = 1000;

// [script and mode flags, timeout in ms] of every hook command in settings.json
function settingsHookTimeouts() {
  const timeouts = [];
  for (const groups of Object.values(SETTINGS.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        const match = /hooks\/cc\/([\w-]+\.js)"?((?:\s+--[\w-]+)*)/.exec(hook.command);
        assert.ok(match, `a hook command this test can read: ${hook.command}`);
        const modes = match[2].trim().split(/\s+/).filter(Boolean);
        timeouts.push([[match[1], ...modes].join(' '), hook.timeout * SECOND_MS]);
      }
    }
  }
  return timeouts;
}

test('every hook in settings.json has a time budget in lib.js equal to its timeout', () => {
  assert.ok(lib.HOOK_TIME_BUDGETS_MS, 'lib.js names the time budget of each hook');
  for (const [key, timeoutMs] of settingsHookTimeouts()) {
    assert.equal(lib.HOOK_TIME_BUDGETS_MS[key], timeoutMs, key);
  }
});

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// True when a permission rule such as Bash(git stash:*) or PowerShell(git stash *) covers the command:
// `:*` at the end is a prefix rule, `*` stands for any text.
function ruleMatches(rule, tool, command) {
  const match = /^(\w+)\((.*)\)$/.exec(rule);
  if (!match || match[1] !== tool) return false;
  const pattern = match[2].replace(/:\*$/, '*');
  return new RegExp(`^${pattern.split('*').map(escapeRegex).join('.*')}$`).test(command);
}

test('settings.json has no permissions.ask (pre-bash.js asks instead)', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(SETTINGS.permissions || {}, 'ask'), false);
});

test('settings.json allows every shell command (pre-bash.js asks and refuses instead), and still denies the destructive git forms', () => {
  // a rule that is only the tool name covers every command of that tool (Bash rules cover Monitor commands too); the
  // narrow rules stay for auto mode, which drops broad shell rules
  for (const tool of ['Bash', 'PowerShell']) {
    assert.ok(SETTINGS.permissions.allow.includes(tool), `allow has ${tool}`);
    assert.ok(SETTINGS.permissions.deny.some(rule => ruleMatches(rule, tool, 'git reset --hard HEAD')), `${tool} git reset --hard stays denied`);
  }
  assert.ok(SETTINGS.permissions.allow.includes('Bash(rg *)'), 'the narrow rules stay');
});

test('settings.json deny rules leave the read-only git stash list and show to the hook', () => {
  const denyRules = SETTINGS.permissions.deny;
  for (const tool of ['Bash', 'PowerShell']) {
    for (const command of ['git stash list', 'git stash show -p']) {
      const denying = denyRules.filter(rule => ruleMatches(rule, tool, command));
      assert.deepEqual(denying, [], `${tool} ${command}`);
    }
  }
});

test('settings.json deny rules refuse a Read of the usual .env files and leave the templates readable', () => {
  const denyRules = SETTINGS.permissions.deny;
  const denies = name => denyRules.some(rule => ruleMatches(rule.replace('**/', '*/'), 'Read', `C:/p/${name}`));
  for (const name of ['.env', '.env.local', '.env.development.local', '.env.development', '.env.production', '.env.test',
    '.env.staging', '.envrc']) {
    assert.ok(denies(name), name);
  }
  for (const name of ['.env.example', '.env.sample', '.env.template']) assert.ok(!denies(name), name);
});

function preToolGroupRunning(script) {
  return SETTINGS.hooks.PreToolUse.find(entry => entry.hooks.some(hook => hook.command.includes(script)));
}

test('settings.json runs pre-edit-write.js for NotebookEdit too', () => {
  const group = preToolGroupRunning('pre-edit-write.js');
  assert.ok(group.matcher.split('|').includes('NotebookEdit'), group.matcher);
});

test('settings.json runs pre-read.js for Read, Glob and Grep', () => {
  const group = preToolGroupRunning('pre-read.js');
  assert.ok(group, 'no PreToolUse entry runs pre-read.js');
  assert.deepEqual(group.matcher.split('|').sort(), ['Glob', 'Grep', 'Read']);
});

function preToolScriptsFor(toolName) {
  return SETTINGS.hooks.PreToolUse.filter(entry => matcherMatches(entry.matcher || '', toolName))
    .flatMap(entry => entry.hooks.map(hook => /hooks\/cc\/([\w-]+\.js)/.exec(hook.command)[1]));
}

test('every hook command in settings.json runs a script the tree installs', () => {
  for (const groups of Object.values(SETTINGS.hooks)) {
    for (const hook of groups.flatMap(group => group.hooks)) {
      const script = /<CFG>\/(hooks\/cc\/[\w-]+\.js)"/.exec(hook.command);
      assert.ok(script, `a command that runs <CFG>/hooks/cc/<script>: ${hook.command}`);
      assert.ok(fs.existsSync(path.join(TREE_DIR, ...script[1].split('/'))), script[1]);
    }
  }
});

test('settings.json runs each guard for exactly the tools it guards', () => {
  // Monitor runs tool_input.command in a shell; before Claude Code 2.1.314 a Bash matcher does not cover it
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) assert.ok(preToolScriptsFor(tool).includes('pre-bash.js'), tool);
  for (const tool of ['Edit', 'MultiEdit', 'Write', 'NotebookEdit']) assert.ok(preToolScriptsFor(tool).includes('pre-edit-write.js'), tool);
  // MCP tools (plugin servers too) carry paths and folders as well: pre-read checks each text of their input
  for (const tool of ['Read', 'Glob', 'Grep', 'mcp__docs__update', 'mcp__plugin_playwright_playwright__browser_navigate']) {
    assert.ok(preToolScriptsFor(tool).includes('pre-read.js'), tool);
  }
  for (const tool of ['Bash', 'Edit', 'Agent', 'WebFetch', 'my_mcp__x']) assert.ok(!preToolScriptsFor(tool).includes('pre-read.js'), tool);
});

test('item-pipeline.js asks for no attribution trailer and prescribes rg -uu', () => {
  const text = fs.readFileSync(ITEM_PIPELINE, 'utf8');
  assert.doesNotMatch(text, /TRAILER/);
  assert.match(text, /rg -uu/);
});

// The CLAUDE.md Agents rule: every agent call sets model and effort; whoever reviews or merges into main runs on
// Opus + high at least.
test('every agent() call in item-pipeline.js sets model and effort, review and integrate on Opus + high', () => {
  const text = fs.readFileSync(ITEM_PIPELINE, 'utf8');
  const literal = /const MODELS = (\{[\s\S]*?\n\})/.exec(text);
  assert.ok(literal, 'item-pipeline.js has no MODELS table');
  const models = new Function(`return ${literal[1]}`)();
  for (const [stage, choice] of Object.entries(models)) {
    assert.ok(choice.model && choice.effort, `MODELS.${stage} needs both model and effort`);
  }
  for (const stage of ['review', 'integrate']) assert.deepEqual(models[stage], { model: 'opus', effort: 'high' });
  const calls = text.split('\n').filter(line => /\bagent\(/.test(line) && !line.trimStart().startsWith('//'));
  assert.equal(calls.length, 5, 'expected the impl, resume, review, fix and integrate calls');
  for (const call of calls) {
    const stage = /\.\.\.MODELS\.(\w+)/.exec(call);
    assert.ok(stage && models[stage[1]], `agent() call without a MODELS entry: ${call.trim()}`);
  }
  const reference = fs.readFileSync(path.join(SKILLS_DIR, 'parallel-helpers', 'reference.md'), 'utf8');
  assert.match(reference, /Agent call:[^\n]*both `model` and `effort`/);
});

// Checks hooks/cc/permission-request.js (Bypass and plan mode approve every dialog but the user's own decisions) and the Bypass line of
// user-prompt-submit.js in a scratch render of the claude tree. TEMP/TMP point to a scratch folder, so hooks.log and
// session files stay there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, renderClients } from '../support/rendered-clients.mjs';

const TREE_DIR = renderClients(['claude'])[0].treeDir;
const HOOK_DIR = path.join(TREE_DIR, 'hooks', 'cc');
const PERMISSION_REQUEST = path.join(HOOK_DIR, 'permission-request.js');
const USER_PROMPT_SUBMIT = path.join(HOOK_DIR, 'user-prompt-submit.js');
const HOOK_TIMEOUT_MS = 10000;
const BYPASS_LINE = /^mode bypassPermissions: ask-first items are approved$/m;

let testDir;

before(() => {
  testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(path.join(testDir, 'claude'), { recursive: true });
});

after(() => {
  fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function runHook(hook, inputText) {
  const env = { ...process.env, TEMP: testDir, TMP: testDir, TMPDIR: testDir };
  const result = spawnSync(process.execPath, [hook], { input: inputText, encoding: 'utf8', env, timeout: HOOK_TIMEOUT_MS });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function permissionRequest(mode, toolName) {
  const input = { session_id: 'test', permission_mode: mode, tool_name: toolName, tool_input: { command: 'node --version' } };
  return runHook(PERMISSION_REQUEST, JSON.stringify(input));
}

function assertAllowed(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr}`);
  const output = JSON.parse(result.stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, 'PermissionRequest', label);
  assert.equal(output.decision.behavior, 'allow', label);
}

function assertSilent(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr}`);
  assert.equal(result.stdout, '', label);
}

const APPROVED = [
  ['bypassPermissions', 'Bash'], ['bypassPermissions', 'PowerShell'], ['bypassPermissions', 'Edit'],
  ['bypassPermissions', 'Write'], ['bypassPermissions', 'WebFetch'], ['bypassPermissions', 'mcp__docs__update'],
  ['plan', 'Read'], ['plan', 'Glob'], ['plan', 'Grep'], ['plan', 'WebFetch'], ['plan', 'WebSearch'], ['plan', 'Agent'],
  // plan mode runs without asking (owner, 2026-11-24): shell commands, MCP tools, tools this hook has never heard of
  // and the edit tools too (plan mode's limits are the model's instruction and the refusals of pre-edit-write and
  // pre-bash, not dialogs)
  ['plan', 'Bash'], ['plan', 'PowerShell'], ['plan', 'Monitor'], ['plan', 'mcp__docs__read'], ['plan', 'mcp__docs__update'],
  ['plan', 'SomeNewTool'],
  ['plan', 'Edit'], ['plan', 'MultiEdit'], ['plan', 'Write'], ['plan', 'NotebookEdit'],
];
// the user's own decisions show in every mode; the other modes approve nothing
const SHOWN = [
  ['plan', 'AskUserQuestion'], ['bypassPermissions', 'AskUserQuestion'],
  ['plan', 'ExitPlanMode'], ['bypassPermissions', 'ExitPlanMode'],
  // every client.json questionTools entry is the user's own decision too
  ['plan', 'mcp__ccd_turn__wrap_up'], ['bypassPermissions', 'mcp__ccd_turn__wrap_up'],
  ['default', 'Bash'], ['acceptEdits', 'Bash'], ['auto', 'WebFetch'], ['dontAsk', 'Bash'], [null, 'Bash'],
  ['bypassPermissions', ''], ['bypassPermissions', null],
];

for (const [mode, toolName] of APPROVED) {
  test(`permission-request: ${mode} approves ${toolName}`, () => {
    assertAllowed(permissionRequest(mode, toolName), `${mode} ${toolName}`);
  });
}

for (const [mode, toolName] of SHOWN) {
  test(`permission-request: ${mode} leaves the ${toolName} dialog`, () => {
    assertSilent(permissionRequest(mode, toolName), `${mode} ${toolName}`);
  });
}

test('permission-request: bad or empty input leaves the dialog', () => {
  assertSilent(runHook(PERMISSION_REQUEST, '{not json'), 'bad JSON');
  assertSilent(runHook(PERMISSION_REQUEST, ''), 'empty input');
  assertSilent(runHook(PERMISSION_REQUEST, '[]'), 'array input');
});

test('permission-request: logs the mode and tool, never the tool input', () => {
  permissionRequest('bypassPermissions', 'Bash');
  permissionRequest('plan', 'PowerShell');
  const log = fs.readFileSync(path.join(testDir, 'claude', 'hooks.log'), 'utf8');
  assert.match(log, /permission-request: approved Bash in bypassPermissions mode/);
  assert.match(log, /permission-request: approved PowerShell in plan mode/);
  assert.ok(!log.includes('node --version'), 'the command stays out of the log');
});

test('user-prompt-submit: names Bypass mode, and only Bypass mode', () => {
  const bypass = runHook(USER_PROMPT_SUBMIT, JSON.stringify({ session_id: 'mode-test', permission_mode: 'bypassPermissions' }));
  assert.equal(bypass.status, 0, bypass.stderr);
  assert.match(bypass.stdout, BYPASS_LINE);
  for (const mode of ['default', 'plan', 'acceptEdits']) {
    const other = runHook(USER_PROMPT_SUBMIT, JSON.stringify({ session_id: 'mode-test', permission_mode: mode }));
    assert.equal(other.status, 0, other.stderr);
    assert.doesNotMatch(other.stdout, BYPASS_LINE, mode);
  }
});

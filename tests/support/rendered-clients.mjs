// Scratch renders for the behaviour tests that run the same core/ code (hooks, scripts, skill scripts) against the
// installed tree of every client that has it. describeEachClient(ids, define) renders each client once with
// tools/render.mjs into <scratch>/test-render-<random>/<client>/ (removed after the file's tests) and calls
// define(target) inside describe(<client>), so every test name starts with the client it ran against.
// target = { id, treeDir, tempName, configDirEnv, client } (client = the render's hooks/cc/client.json).
// Scratch folders live in one parent folder per test file, test-run-<pid>-XXXXXX, under $AGENTS_TEST_SCRATCH_DIR when set,
// else under <tmp>/claude; the parent is removed when the file ends, and tools/run-tests.mjs removes those of killed runs.
import { after, describe, test } from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, renderTo } from '../../tools/render.mjs';
import { SCRATCH_PARENT_PREFIX } from '../../tools/run-tests.mjs';

export { REPO_DIR };
export const ALL_CLIENTS = ['claude', 'opencode', 'copilot', 'codex'];
// The clients whose guards read a Bash tool call as POSIX shell (client.json shellDialect tool-name); Copilot and
// Codex read every shell call as PowerShell, and their adapter tests run the PowerShell cases.
export const BASH_CLIENTS = ['claude', 'opencode'];
const SCRATCH_ROOT = process.env.AGENTS_TEST_SCRATCH_DIR || path.join(os.tmpdir(), 'claude');
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
export const SCRATCH_BASE = fs.mkdtempSync(path.join(SCRATCH_ROOT, `${SCRATCH_PARENT_PREFIX}${process.pid}-`));
process.on('exit', () => {
  try {
    fs.rmSync(SCRATCH_BASE, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    // a folder a detached process still holds stays for the next tools/run-tests.mjs run
  }
});
// A suite whose code is the same in every render (only client.json and comments differ) runs all its tests against
// this client's render and, against the others, only the tests of what differs: paths, the temp name and phrases.
export const FULL_RUN_CLIENT = 'claude';

// test for the full-run client's render, a no-op for the others: for the tests of logic every render shares.
export function fullRunTest(target) {
  return target.id === FULL_RUN_CLIENT ? test : () => {};
}

function readClientJson(treeDir) {
  return JSON.parse(fs.readFileSync(path.join(treeDir, 'hooks', 'cc', 'client.json'), 'utf8'));
}

// A new scratch folder to use as the hooks' TEMP, so their logs and state never reach the real %TEMP%\<client>;
// removed when the test file's tests are done.
export function makeScratchTemp(prefix) {
  const folder = fs.mkdtempSync(path.join(SCRATCH_BASE, `${prefix}-`));
  after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));
  return folder;
}

// The test's environment with TEMP and TMP pointed at tempRoot and `changes` applied (a null value unsets the variable).
export function hookEnvironment(tempRoot, changes = {}) {
  // no detached sweep of the real process list from a test: only the tests of that start name AGENT_SWEEP_NO_CHILD themselves
  const environment = { AGENT_SWEEP_NO_CHILD: '1', ...process.env };
  for (const [name, value] of Object.entries({ TEMP: tempRoot, TMP: tempRoot, ...changes })) {
    for (const key of Object.keys(environment)) if (key.toUpperCase() === name.toUpperCase()) delete environment[key];
    if (value !== null) environment[name] = value;
  }
  return environment;
}

// Renders the given clients into one new scratch folder, removed when the test file's tests are done.
export function renderClients(ids) {
  const root = path.join(SCRATCH_BASE, `test-render-${crypto.randomBytes(6).toString('hex')}`);
  after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));
  return ids.map(id => {
    const treeDir = path.join(root, id);
    renderTo(id, treeDir);
    const client = readClientJson(treeDir);
    return { id, treeDir, tempName: client.tempName, configDirEnv: client.configDirEnv, client };
  });
}

export function describeEachClient(ids, define) {
  for (const target of renderClients(ids)) {
    describe(target.id, () => define(target));
  }
}

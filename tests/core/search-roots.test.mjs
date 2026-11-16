// pre-bash's search-root check against a real junction: a glob whose match is a plain folder, with the rest of the
// path passing through a junction below it to the temp root (which holds every other client's temp folder), is
// refused like the plain path. Runs the Claude render's pre-bash.js with a scratch HOME and TEMP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR } from '../../tools/render.mjs';

const SCRIPT_TIMEOUT_MS = 60_000;
let scratch;
let hook;
let env;
let project;

before(() => {
  const base = process.env.AGENTS_TEST_SCRATCH_DIR || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  scratch = fs.mkdtempSync(path.join(base, 'search-roots-'));
  const render = path.join(scratch, 'render');
  const result = spawnSync(process.execPath, [path.join(REPO_DIR, 'tools', 'render.mjs'), 'claude', render], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  hook = path.join(render, 'hooks', 'cc', 'pre-bash.js');
  const home = path.join(scratch, 'home');
  const temp = path.join(scratch, 'temp');
  for (const folder of [home, path.join(temp, 'codex'), path.join(temp, 'claude')]) fs.mkdirSync(folder, { recursive: true });
  project = path.join(scratch, 'project');
  fs.mkdirSync(path.join(project, 'a'), { recursive: true });
  fs.mkdirSync(path.join(project, 'b', 'y'), { recursive: true });
  fs.symlinkSync(temp, path.join(project, 'a', 'x'), 'junction');
  env = { ...process.env, HOME: home, USERPROFILE: home, TEMP: temp, TMP: temp, CLAUDE_CONFIG_DIR: render };
});

after(() => {
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
});

function preBash(command) {
  const payload = { tool_name: 'Bash', tool_input: { command }, cwd: project, permission_mode: 'default', session_id: 'search-roots' };
  return spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: project, timeout: SCRIPT_TIMEOUT_MS });
}

for (const command of ['rg foo a/x', 'rg foo */x', 'fd . */x', 'rg foo ./*/x/codex']) {
  test(`search root through a junction to the temp root is refused: ${command}`, () => {
    const result = preBash(command);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /belongs to another agent client/);
  });
}

for (const command of ['rg foo */y', 'rg foo b/*']) {
  test(`search root glob that reaches no other client's folder is allowed: ${command}`, () => {
    const result = preBash(command);
    assert.equal(result.status, 0, result.stderr);
  });
}

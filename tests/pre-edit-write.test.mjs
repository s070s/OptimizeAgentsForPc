// Checks that claude/hooks/cc/pre-edit-write.js blocks edits that add check-silencing code or skip/focus tests.
// The silencer texts are built from parts, so this file itself contains none of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(REPO_DIR, 'claude', 'hooks', 'cc', 'pre-edit-write.js');
// A code file in the repo that is never created: its current content reads as empty.
const CODE_FILE = path.join(REPO_DIR, 'tests', 'never-created.example.js').replace(/\\/g, '/');
const HOOK_TIMEOUT_MS = 10000;

const SKIP = '.sk' + 'ip(';
const ONLY = '.on' + 'ly(';
const TS_IGNORE = '// @ts-' + 'ignore';
const TS_NOCHECK = '// @ts-' + 'nocheck';
const ESLINT_OFF = '/* eslint-' + 'disable */';
const EXCLUDED_IT = 'x' + 'it(';

// Written content: [text, expected exit code].
const WRITES = [
  [`test${SKIP});`, 2],
  [`it${SKIP}title, fn);`, 2],
  [`it${SKIP}name, async () => {});`, 2],
  [`test${SKIP}true, 'r');`, 2],
  [`test${SKIP}'t', () => {});`, 2],
  [`describe${SKIP}'suite', fn);`, 2],
  [`test${SKIP}browserName === 'webkit', 'r');`, 0],
  [`test${SKIP}isMobile, 'r');`, 0],
  [`test${ONLY}'t', fn);`, 2],
  [`${EXCLUDED_IT}'t', fn);`, 2],
  [`${TS_IGNORE}\nconst x = 1;`, 2],
  [`${ESLINT_OFF}\nconst x = 1;`, 2],
  ['const x = 1;\n', 0],
];

// Edit and MultiEdit inputs: [name, tool_input fields, expected exit code].
const EDITS = [
  ['edit swaps ts-ignore for ts-nocheck', { old_string: TS_IGNORE, new_string: TS_NOCHECK }, 2],
  ['edit keeps an existing ts-ignore', { old_string: `${TS_IGNORE}\nconst a = 1;`, new_string: `${TS_IGNORE}\nconst a = 2;` }, 0],
  ['multiedit with a null edit and a plain edit', { edits: [null, { old_string: 'a', new_string: 'b' }] }, 0],
  ['multiedit with null, a number and an added focus', { edits: [null, 7, { old_string: '', new_string: `test${ONLY}'x', fn)` }] }, 2],
  ['multiedit with edits: null', { edits: null, old_string: 'a', new_string: 'b' }, 0],
];

function runHook(toolInput) {
  const input = { tool_name: 'Edit', tool_input: { file_path: CODE_FILE, ...toolInput }, cwd: REPO_DIR };
  const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
  return { status: result.status, stderr: (result.stderr || '').trim() };
}

for (const [text, expect] of WRITES) {
  test(`write ${JSON.stringify(text)} -> ${expect}`, () => {
    const result = runHook({ content: text });
    assert.equal(result.status, expect, result.stderr || '(no stderr)');
  });
}

for (const [name, toolInput, expect] of EDITS) {
  test(`${name} -> ${expect}`, () => {
    const result = runHook(toolInput);
    assert.equal(result.status, expect, result.stderr || '(no stderr)');
  });
}

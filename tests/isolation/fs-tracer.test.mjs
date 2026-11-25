// tests/isolation/fs-tracer.cjs: the tracer behind the dynamic isolation test logs the folders a hook lists with
// fs.glob, fs.globSync and fs.promises.glob (Node 22 and later), as it does for readdir. A listing it missed would
// let a hook read other clients' folders without the dynamic test seeing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeScratchTemp } from '../support/rendered-clients.mjs';

const TRACER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fs-tracer.cjs');
const TRACE_ENV = 'AGENTS_FS_TRACE_LOG';
const RUN_TIMEOUT_MS = 30000;
const scratch = makeScratchTemp('fs-tracer');
let runCounter = 0;

function traceOf(script) {
  const logFile = path.join(scratch, `trace-${runCounter += 1}.jsonl`);
  const env = { ...process.env, NODE_OPTIONS: `--require "${TRACER.replace(/\\/g, '/')}"`, [TRACE_ENV]: logFile };
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env, cwd: scratch, timeout: RUN_TIMEOUT_MS, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean) : [];
  return lines.map(line => JSON.parse(line));
}

const listed = (records, op, folder) => records.some(record => record.op === op && record.kind === 'read' && record.path.toLowerCase() === folder.toLowerCase());

test('fs.globSync is traced as a read of its cwd option and of an absolute folder in its pattern', () => {
  const other = fs.mkdtempSync(path.join(scratch, 'other-'));
  const records = traceOf(`const fs = require('fs'); fs.globSync('*.x', { cwd: ${JSON.stringify(scratch)} }); fs.globSync(${JSON.stringify(`${other.replace(/\\/g, '/')}/**/*.y`)});`);
  assert.ok(listed(records, 'globSync', scratch), JSON.stringify(records));
  assert.ok(records.some(record => record.op === 'globSync' && record.path.toLowerCase().startsWith(other.toLowerCase())), JSON.stringify(records));
});

test('fs.glob is traced, and a glob without a cwd option reads the process folder', () => {
  const records = traceOf(`const fs = require('fs'); fs.glob('*.x', () => {});`);
  assert.ok(listed(records, 'glob', scratch), JSON.stringify(records));
});

test('fs.promises.glob is traced on its own, with its own cwd option', () => {
  const own = fs.mkdtempSync(path.join(scratch, 'promises-'));
  const records = traceOf(`const fs = require('fs'); (async () => { for await (const name of fs.promises.glob(['*.y'], { cwd: ${JSON.stringify(own)} })) void name; })();`);
  assert.ok(listed(records, 'glob', own), JSON.stringify(records));
});

test('a relative glob pattern that climbs out of its cwd is traced as the folder it reaches', () => {
  const parent = fs.mkdtempSync(path.join(scratch, 'climb-'));
  const inner = path.join(parent, 'inner');
  fs.mkdirSync(inner);
  const records = traceOf(`const fs = require('fs'); fs.globSync('../*.z', { cwd: ${JSON.stringify(inner)} });`);
  assert.ok(listed(records, 'globSync', parent), JSON.stringify(records));
});

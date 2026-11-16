// Golden check: each client rendered by tools/render.mjs into <tmp>/claude/test-<random> must equal, file list and
// bytes, the installed tree of the T0 merge commit (legacy/<client>-pc/<tree>/ at the commit named in
// tests/golden/<client>.json). That file also lists the only allowed differences:
//   accepted        installed path -> { sha256, reason }: the exact new content (SHA-256 of the rendered file) and why
//                   it changed, so any other change, or a further change to a listed file, still fails;
//   addedPaths      installed-path prefixes of new files the golden tree lacks (their own tests cover them);
//   behaviourTested installed-path prefixes left out of the byte comparison because behaviour suites cover them.
// Every differing path is reported at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, RENDERED_MARKER, readManifest, renderTo } from '../tools/render.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;
const CLIENTS = ['claude', 'opencode'];
const GIT_TIMEOUT_MS = 60000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

let scratchDir;

before(() => {
  scratchDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(scratchDir, { recursive: true });
});

after(() => {
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function git(args, input) {
  const run = spawnSync('git', ['-C', REPO_DIR, ...args], { input, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`);
  return run.stdout;
}

// Installed path -> blob id of the golden tree.
function goldenBlobIds(commit, prefix) {
  const listing = git(['ls-tree', '-r', '-z', commit, '--', prefix]).toString('utf8');
  const blobIds = new Map();
  for (const entry of listing.split('\0').filter(Boolean)) {
    const [meta, filePath] = entry.split('\t');
    blobIds.set(filePath.slice(prefix.length), meta.split(' ')[2]);
  }
  return blobIds;
}

// Blob id -> bytes, read with one `git cat-file --batch` (header "<id> blob <size>\n", the bytes, then "\n").
function readBlobs(blobIds) {
  const unique = [...new Set(blobIds)];
  const output = git(['cat-file', '--batch'], `${unique.join('\n')}\n`);
  const blobs = new Map();
  let offset = 0;
  while (offset < output.length) {
    const headerEnd = output.indexOf(0x0a, offset);
    const [blobId, , size] = output.subarray(offset, headerEnd).toString('utf8').split(' ');
    const start = headerEnd + 1;
    blobs.set(blobId, output.subarray(start, start + Number(size)));
    offset = start + Number(size) + 1;
  }
  return blobs;
}

function filesUnder(directory) {
  const files = new Map();
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    // The renderer writes its marker only at the top level; a nested file of that name is compared like any other.
    if (!entry.isFile() || (entry.name === RENDERED_MARKER && entry.parentPath === directory)) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    files.set(path.relative(directory, filePath).split(path.sep).join('/'), fs.readFileSync(filePath));
  }
  return files;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function readGoldenData(client) {
  const data = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'tests', 'golden', `${client}.json`), 'utf8'));
  assert.match(data.commit, FULL_SHA, `tests/golden/${client}.json: commit must be a full 40-character SHA`);
  return data;
}

const startsWithAny = (filePath, prefixes) => prefixes.some(prefix => filePath.startsWith(prefix));

// One line per path whose rendered bytes are not what the golden tree (or an accepted difference) expects.
// data = { accepted, addedPaths, behaviourTested } as in tests/golden/<client>.json.
function compareTree(client, rendered, golden, data) {
  const { accepted, addedPaths, behaviourTested } = data;
  const problems = [];
  for (const [filePath, bytes] of rendered) {
    if (startsWithAny(filePath, behaviourTested)) continue;
    const expected = golden.get(filePath);
    const acceptance = accepted[filePath];
    if (acceptance) {
      if (expected && expected.equals(bytes)) problems.push(`${filePath}: listed as accepted but equals the golden file`);
      else if (sha256(bytes) !== acceptance.sha256) problems.push(`${filePath}: accepted difference changed (sha256 ${sha256(bytes)})`);
    } else if (!expected) {
      if (!startsWithAny(filePath, addedPaths)) problems.push(`${filePath}: not in the golden tree`);
    } else if (!expected.equals(bytes)) {
      problems.push(`${filePath}: bytes differ`);
    }
  }
  for (const filePath of golden.keys()) {
    // A behaviour-tested golden file must still be rendered.
    if (!rendered.has(filePath)) problems.push(`${filePath}: missing from the render`);
  }
  for (const filePath of Object.keys(accepted)) {
    if (!rendered.has(filePath)) problems.push(`${filePath}: listed as accepted but not rendered`);
  }
  return problems.map(problem => `${client}: ${problem}`);
}

for (const client of CLIENTS) {
  test(`golden: the ${client} render equals the T0 tree byte for byte, outside the behaviour-tested hooks`, () => {
    const { tree } = readManifest(client);
    const outputDir = path.join(scratchDir, client);
    renderTo(client, outputDir);
    const rendered = filesUnder(outputDir);
    const data = readGoldenData(client);
    const blobIds = goldenBlobIds(data.commit, `legacy/${client}-pc/${tree}/`);
    assert.ok(blobIds.size > 0, `no golden tree for ${client} at ${data.commit}`);
    const blobs = readBlobs([...blobIds.values()]);
    const golden = new Map([...blobIds].map(([filePath, blobId]) => [filePath, blobs.get(blobId)]));
    const problems = compareTree(client, rendered, golden, data);
    assert.deepEqual(problems, [], `${problems.length} differing paths:\n${problems.join('\n')}`);
  });
}

// The comparison mechanism itself, on small in-memory trees.
const bytesOf = text => Buffer.from(text);
const NO_ALLOWANCES = { accepted: {}, addedPaths: [], behaviourTested: [] };

test('golden mechanism: an added path passes only under an addedPaths prefix', () => {
  const golden = new Map([['a.txt', bytesOf('a')]]);
  const rendered = new Map([['a.txt', bytesOf('a')], ['new/b.txt', bytesOf('b')]]);
  assert.deepEqual(compareTree('x', rendered, golden, { ...NO_ALLOWANCES, addedPaths: ['new/'] }), []);
  assert.deepEqual(compareTree('x', rendered, golden, NO_ALLOWANCES), ['x: new/b.txt: not in the golden tree']);
  assert.deepEqual(compareTree('x', rendered, golden, { ...NO_ALLOWANCES, addedPaths: ['other/'] }), ['x: new/b.txt: not in the golden tree']);
});

test('golden mechanism: an addedPaths prefix does not excuse a changed golden file', () => {
  const golden = new Map([['new/a.txt', bytesOf('a')]]);
  const rendered = new Map([['new/a.txt', bytesOf('changed')]]);
  assert.deepEqual(compareTree('x', rendered, golden, { ...NO_ALLOWANCES, addedPaths: ['new/'] }), ['x: new/a.txt: bytes differ']);
});

test('golden mechanism: behaviourTested files may differ or be new, but a golden one must still be rendered', () => {
  const golden = new Map([['hooks/cc/old.js', bytesOf('old')], ['a.txt', bytesOf('a')]]);
  const rendered = new Map([['hooks/cc/old.js', bytesOf('changed')], ['hooks/cc/new.js', bytesOf('new')], ['a.txt', bytesOf('a')]]);
  const allowances = { ...NO_ALLOWANCES, behaviourTested: ['hooks/cc/'] };
  assert.deepEqual(compareTree('x', rendered, golden, allowances), []);
  assert.equal(compareTree('x', rendered, golden, NO_ALLOWANCES).length, 2);
  rendered.delete('hooks/cc/old.js');
  assert.deepEqual(compareTree('x', rendered, golden, allowances), ['x: hooks/cc/old.js: missing from the render']);
});

test('golden mechanism: an accepted difference needs its exact SHA-256', () => {
  const golden = new Map([['a.txt', bytesOf('a')]]);
  const rendered = new Map([['a.txt', bytesOf('b')]]);
  const accepted = { 'a.txt': { sha256: sha256(bytesOf('b')), reason: 'test' } };
  assert.deepEqual(compareTree('x', rendered, golden, { ...NO_ALLOWANCES, accepted }), []);
  const stale = { 'a.txt': { sha256: sha256(bytesOf('c')), reason: 'test' } };
  assert.equal(compareTree('x', rendered, golden, { ...NO_ALLOWANCES, accepted: stale }).length, 1);
});

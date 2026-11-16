// Golden check: each client rendered by tools/render.mjs into <tmp>/claude/test-<random> must equal, file list and
// bytes, the installed tree of the T0 merge commit (legacy/<client>-pc/<tree>/ at GOLDEN_COMMIT). The only allowed
// differences are listed in ACCEPTED_DIFFERENCES: each names the exact new content (SHA-256 of the rendered file) and
// why it changed, so any other change, or a further change to a listed file, still fails. Every differing path is
// reported at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, readManifest, renderTo } from '../tools/render.mjs';

const GOLDEN_COMMIT = '50166dd';
const CLIENTS = ['claude', 'opencode'];
const GIT_TIMEOUT_MS = 60000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

// Rendered files that intentionally differ from the golden tree: installed path -> { sha256, reason }.
const ACCEPTED_DIFFERENCES = {
  claude: {
    'scripts/heavy.mjs': {
      sha256: '5547faa94b9738dda8e2cb4157a107423cdd70a9a4fa3f58b93c9ded5563cdd2',
      reason: 'one body for both clients: Git Bash is also looked up in OPENCODE_GIT_BASH_PATH (the OpenCode list)',
    },
    'skills/fresh-pc-setup/scripts/inventory.ps1': {
      sha256: '7a789ab614bba784bab6130608206c5bff1473489b997c138317da0df6973be2',
      reason: 'one body for both clients: Get-InventoryItem returns tools, plugins and mcp items, whichever the inventory has',
    },
    'skills/optimize-performance/scripts/plan.mjs': {
      sha256: 'e0bd6a0f7a83c935eb91a5a13f533f596aa9f99ecc6200e74a5be107ef16e65c',
      reason: 'one body for both clients: the inventory lookup reads tools, plugins and mcp, whichever the inventory has',
    },
  },
  opencode: {
    'skills/fresh-pc-setup/scripts/inventory.ps1': {
      sha256: '1d6b70350452ff22471f74cfcc24b0012c79ba240aa2781ad3dc89ba9ef2d415',
      reason: 'one body for both clients: names go through Claude\'s Get-PluginName, which returns an id without "@" unchanged',
    },
    'skills/fresh-pc-setup/scripts/setup.ps1': {
      sha256: 'c2bda01422e347439393493cd4edb7c40ff8a41f6d7c24464bc3750a2a541785',
      reason: 'one body for both clients: the known names go through Get-PluginName, as in the Claude copy',
    },
    'skills/optimize-performance/scripts/plan.mjs': {
      sha256: 'e0bd6a0f7a83c935eb91a5a13f533f596aa9f99ecc6200e74a5be107ef16e65c',
      reason: 'one body for both clients: the inventory lookup reads tools, plugins and mcp, whichever the inventory has',
    },
  },
};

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
function goldenBlobIds(prefix) {
  const listing = git(['ls-tree', '-r', '-z', GOLDEN_COMMIT, '--', prefix]).toString('utf8');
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
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    files.set(path.relative(directory, filePath).split(path.sep).join('/'), fs.readFileSync(filePath));
  }
  return files;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// One line per path whose rendered bytes are not what the golden tree (or an accepted difference) expects.
function compareTree(client, rendered, golden, accepted) {
  const problems = [];
  for (const [filePath, bytes] of rendered) {
    const expected = golden.get(filePath);
    const acceptance = accepted[filePath];
    if (acceptance) {
      if (expected && expected.equals(bytes)) problems.push(`${filePath}: listed as accepted but equals the golden file`);
      else if (sha256(bytes) !== acceptance.sha256) problems.push(`${filePath}: accepted difference changed (sha256 ${sha256(bytes)})`);
    } else if (!expected) {
      problems.push(`${filePath}: not in the golden tree`);
    } else if (!expected.equals(bytes)) {
      problems.push(`${filePath}: bytes differ`);
    }
  }
  for (const filePath of golden.keys()) {
    if (!rendered.has(filePath)) problems.push(`${filePath}: missing from the render`);
  }
  for (const filePath of Object.keys(accepted)) {
    if (!rendered.has(filePath)) problems.push(`${filePath}: listed as accepted but not rendered`);
  }
  return problems.map(problem => `${client}: ${problem}`);
}

for (const client of CLIENTS) {
  test(`golden: the ${client} render equals the T0 tree byte for byte`, () => {
    const { tree } = readManifest(client);
    const outputDir = path.join(scratchDir, client);
    renderTo(client, outputDir);
    const rendered = filesUnder(outputDir);
    const blobIds = goldenBlobIds(`legacy/${client}-pc/${tree}/`);
    assert.ok(blobIds.size > 0, `no golden tree for ${client} at ${GOLDEN_COMMIT}`);
    const blobs = readBlobs([...blobIds.values()]);
    const golden = new Map([...blobIds].map(([filePath, blobId]) => [filePath, blobs.get(blobId)]));
    const problems = compareTree(client, rendered, golden, ACCEPTED_DIFFERENCES[client]);
    assert.deepEqual(problems, [], `${problems.length} differing paths:\n${problems.join('\n')}`);
  });
}

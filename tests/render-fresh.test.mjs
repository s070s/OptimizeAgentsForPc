// Render check: every client's tree is built fresh from core/ and clients/<client>/ by tools/render.mjs, never kept
// in the repo, so each test run checks the render the installer would copy. For each client, one render into
// <scratch>/test-render-<random>/ and a second one in memory are equal byte for byte (the render is deterministic), and a render holds exactly
// the installed paths of tests/render-fresh/<client>.paths.txt (a committed list, changed on purpose), copies only
// git-tracked sources and has every {{agents:<slot>}} marker filled.
// The behaviour suites (tests/hooks, tests/scripts, tests/skills, tests/<client>) run against these renders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_DIR, RENDERED_MARKER, collectFiles, readManifest, renderClient } from '../tools/render.mjs';
import { ALL_CLIENTS, renderClients } from './support/rendered-clients.mjs';

const UNFILLED_MARKER = '{{agents:';
const PATH_LISTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'render-fresh');
const GIT_TIMEOUT_MS = 30000;

// Repo-relative paths (forward slashes) git tracks, read once.
function trackedFiles() {
  const listing = spawnSync('git', ['-C', REPO_DIR, 'ls-files', '-z'], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(listing.status, 0, `git ls-files failed: ${listing.stderr}`);
  return new Set(listing.stdout.split('\0').filter(line => line !== ''));
}
const TRACKED_FILES = trackedFiles();

// Installed path (forward slashes) -> bytes of every file of a render, its marker left out.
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

// One line per path where the two renders differ.
function differences(first, second) {
  const problems = [];
  for (const [filePath, bytes] of first) {
    if (!second.has(filePath)) problems.push(`${filePath}: only in the first render`);
    else if (!second.get(filePath).equals(bytes)) problems.push(`${filePath}: bytes differ`);
  }
  for (const filePath of second.keys()) {
    if (!first.has(filePath)) problems.push(`${filePath}: only in the second render`);
  }
  return problems;
}

const FIRST_RENDERS = renderClients(ALL_CLIENTS);

for (const first of FIRST_RENDERS) {
  const client = first.id;

  // the second render stays in memory (renderClient): the same bytes as the files renderTo wrote, without writing 11 MB again
  test(`render: a second render of the ${client} tree (in memory) equals the first (on disk) byte for byte`, () => {
    const problems = differences(filesUnder(first.treeDir), renderClient(client));
    assert.deepEqual(problems, [], `${problems.length} differing paths:\n${problems.join('\n')}`);
  });

  test(`render: the ${client} render holds exactly the paths of tests/render-fresh/${client}.paths.txt`, () => {
    const listFile = path.join(PATH_LISTS_DIR, `${client}.paths.txt`);
    const expected = fs.readFileSync(listFile, 'utf8').split(/\r?\n/).filter(line => line !== '').sort();
    const actual = [...filesUnder(first.treeDir).keys()].sort();
    const added = actual.filter(filePath => !expected.includes(filePath));
    const missing = expected.filter(filePath => !actual.includes(filePath));
    assert.deepEqual({ added, missing }, { added: [], missing: [] },
      `added to the render: ${added.join(', ') || '(none)'}; missing from the render: ${missing.join(', ') || '(none)'}; `
      + `update tests/render-fresh/${client}.paths.txt on purpose if this change is intended`);
  });

  test(`render: every source file the ${client} render copies is tracked by git`, () => {
    const untracked = [...collectFiles(readManifest(client)).values()]
      .map(sourcePath => path.relative(REPO_DIR, sourcePath).split(path.sep).join('/'))
      .filter(relativePath => !TRACKED_FILES.has(relativePath));
    assert.deepEqual(untracked, [], `untracked sources: ${untracked.join(', ')}`);
  });

  test(`render: the ${client} render has every slot filled`, () => {
    const rendered = filesUnder(first.treeDir);
    const unfilled = [...rendered].filter(([, bytes]) => bytes.includes(UNFILLED_MARKER)).map(([filePath]) => filePath);
    assert.deepEqual(unfilled, [], `files with an unfilled ${UNFILLED_MARKER} marker`);
  });
}

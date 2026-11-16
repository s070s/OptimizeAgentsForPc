// Render check: every client's tree is built fresh from core/ and clients/<client>/ by tools/render.mjs, never kept
// in the repo, so each test run checks the render the installer would copy. For each client, two renders into
// <scratch>/test-render-<random>/ are equal byte for byte (the render is deterministic), and a render holds exactly
// the installed paths its manifest's layers, targets and excludes name, with every {{agents:<slot>}} marker filled.
// The behaviour suites (tests/hooks, tests/scripts, tests/skills, tests/<client>) run against these renders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RENDERED_MARKER, collectFiles, readManifest } from '../tools/render.mjs';
import { ALL_CLIENTS, renderClients } from './support/rendered-clients.mjs';

const UNFILLED_MARKER = '{{agents:';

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
const SECOND_RENDERS = renderClients(ALL_CLIENTS);

for (const [index, first] of FIRST_RENDERS.entries()) {
  const client = first.id;

  test(`render: two renders of the ${client} tree are equal byte for byte`, () => {
    const problems = differences(filesUnder(first.treeDir), filesUnder(SECOND_RENDERS[index].treeDir));
    assert.deepEqual(problems, [], `${problems.length} differing paths:\n${problems.join('\n')}`);
  });

  test(`render: the ${client} render holds exactly the paths of its manifest, every slot filled`, () => {
    const rendered = filesUnder(first.treeDir);
    const planned = [...collectFiles(readManifest(client)).keys()].sort();
    assert.deepEqual([...rendered.keys()].sort(), planned);
    const unfilled = [...rendered].filter(([, bytes]) => bytes.includes(UNFILLED_MARKER)).map(([filePath]) => filePath);
    assert.deepEqual(unfilled, [], `files with an unfilled ${UNFILLED_MARKER} marker`);
  });
}

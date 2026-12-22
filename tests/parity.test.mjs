// docs/PARITY.md holds one matrix row per item of any client's render (tools/parity-inventory.mjs lists them) with a
// cell for each client: present, or what it has instead (equivalent) or why it has none (gap). These checks fail when a
// client gains or loses an item the matrix does not show, in every direction, when a manifest exclusion has no row,
// and when a phrase slot holds text for one client and is empty for another without a row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, renderClient } from '../tools/render.mjs';
import { CLIENTS, inventoryOf, parityProblems } from '../tools/parity-inventory.mjs';

const OTHER_CLIENTS = ['opencode', 'codex', 'copilot'];
const PARITY_TEXT = fs.readFileSync(path.join(REPO_DIR, 'docs', 'PARITY.md'), 'utf8');
const readJson = (relativePath) => JSON.parse(fs.readFileSync(path.join(REPO_DIR, relativePath), 'utf8'));
const slotText = (value) => (Array.isArray(value) ? value.join('\n') : String(value ?? ''));
const RENDERS = Object.fromEntries(CLIENTS.map(client => [client, renderClient(client)]));
const INVENTORIES = Object.fromEntries(CLIENTS.map(client => [client, inventoryOf(RENDERS[client])]));

// The rows of one "## " section of PARITY.md.
function sectionRows(heading) {
  const start = PARITY_TEXT.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `docs/PARITY.md has a "## ${heading}" section`);
  const end = PARITY_TEXT.indexOf('\n## ', start + 1);
  return PARITY_TEXT.slice(start, end < 0 ? undefined : end).split('\n').filter((line) => line.startsWith('| `'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
}

// The inventories with one client's render plus a file it does not have.
function inventoriesWith(client, relativePath) {
  const changed = new Map(RENDERS[client]);
  changed.set(relativePath, Buffer.from('dummy\n'));
  return { ...INVENTORIES, [client]: inventoryOf(changed) };
}

test('the inventory finds every kind of item in the renders', () => {
  const kinds = new Set(CLIENTS.flatMap(client => [...INVENTORIES[client]].map(item => item.split(':')[0])));
  for (const kind of ['skill', 'skill-file', 'rule', 'command', 'agent', 'event', 'mcp', 'plugin', 'env', 'setting', 'guard', 'file']) {
    assert.ok(kinds.has(kind), `no ${kind} item found`);
  }
  for (const client of CLIENTS) {
    for (const item of ['skill:audit', 'skill:skill-authoring', 'skill:source-verified-research', 'skill:prompt-builder',
      'skill:project-docs', 'skill:windows-pc-diagnose', 'skill:git-history-ops', 'skill:orient', 'rule:global',
      'agent:reviewer', 'event:pre-tool-use', 'event:permission-request', 'file:hooks/cc/pre-bash.js', 'file:scripts/heavy.mjs']) {
      assert.ok(INVENTORIES[client].has(item), `${client}: ${item}`);
    }
  }
});

test('docs/PARITY.md has a row for every item of every render, with a cell that matches each client', () => {
  assert.deepEqual(parityProblems(INVENTORIES, PARITY_TEXT), []);
});

test('an item one client gains without a row, or with a blank cell for another client, fails the check', () => {
  // OpenCode gains a command the others neither have nor list
  const commandProblems = parityProblems(inventoriesWith('opencode', 'commands/parity-dummy.md'), PARITY_TEXT);
  assert.deepEqual(commandProblems, ['command:parity-dummy: in the render of opencode but has no row']);
  // the other direction: Claude Code gains a skill
  const skillProblems = parityProblems(inventoriesWith('claude', 'skills/parity-dummy/SKILL.md'), PARITY_TEXT);
  assert.deepEqual(skillProblems, ['skill:parity-dummy: in the render of claude but has no row']);
  // a row that leaves another client's cell without a status still fails; a gap with its reason passes
  const blankRow = `${PARITY_TEXT.replace('## Matrix\n', '## Matrix\n\n| `skill:parity-dummy` | present | | present | present |\n')}`;
  assert.deepEqual(parityProblems(inventoriesWith('claude', 'skills/parity-dummy/SKILL.md'), blankRow), [
    'skill:parity-dummy: opencode lacks it and the cell is neither "equivalent: ..." nor "gap: ..." ("")',
    'skill:parity-dummy: codex lacks it and the cell is neither "equivalent: ..." nor "gap: ..." ("present")',
    'skill:parity-dummy: copilot lacks it and the cell is neither "equivalent: ..." nor "gap: ..." ("present")',
  ]);
  const gapRow = PARITY_TEXT.replace('## Matrix\n',
    '## Matrix\n\n| `skill:parity-dummy` | present | gap: x | equivalent: y | gap: z |\n');
  assert.deepEqual(parityProblems(inventoriesWith('claude', 'skills/parity-dummy/SKILL.md'), gapRow), []);
});

test('a client that loses an item its row calls present fails the check', () => {
  const withoutOrient = new Map(RENDERS.codex);
  withoutOrient.delete('skills/orient/SKILL.md');
  const problems = parityProblems({ ...INVENTORIES, codex: inventoryOf(withoutOrient) }, PARITY_TEXT);
  assert.deepEqual(problems, ['skill:orient: codex lacks it and the cell is neither "equivalent: ..." nor "gap: ..." ("present")']);
});

test('every manifest exclusion of another client has a row naming that client', () => {
  const rows = sectionRows('Files a client leaves out').map((cells) => `${cells[0].replace(/`/g, '')} ${cells[1]}`);
  const clientNames = { opencode: 'OpenCode', codex: 'Codex', copilot: 'Copilot' };
  for (const client of OTHER_CLIENTS) {
    for (const excluded of readJson(`clients/${client}/manifest.json`).exclude) {
      assert.ok(rows.includes(`${excluded} ${clientNames[client]}`), `docs/PARITY.md lists ${excluded} for ${client}`);
    }
  }
});

test('every phrase slot with text for one client that another client leaves empty has a row with a cell for each client', () => {
  const phrases = Object.fromEntries(CLIENTS.map(client => [client, readJson(`clients/${client}/phrases.json`)]));
  const slots = new Set(CLIENTS.flatMap(client => Object.keys(phrases[client])));
  const isEmpty = (client, slot) => Object.hasOwn(phrases[client], slot) && slotText(phrases[client][slot]).trim() === '';
  const hasText = (client, slot) => slotText(phrases[client][slot]).trim() !== '';
  const uneven = [...slots].filter(slot => CLIENTS.some(client => hasText(client, slot)) && CLIENTS.some(client => isEmpty(client, slot)));
  assert.ok(uneven.length > 0);
  const rows = new Map(sectionRows('Client-only wording').map(cells => [cells[0].replace(/`/g, ''), cells.slice(1)]));
  for (const slot of uneven) {
    assert.ok(rows.has(slot), `docs/PARITY.md lists the slot ${slot}`);
    const cells = rows.get(slot);
    assert.equal(cells.length, CLIENTS.length, `${slot}: a cell for each client`);
    CLIENTS.forEach((client, index) => {
      if (isEmpty(client, slot)) assert.ok(cells[index].length > 3 && !cells[index].startsWith('text:'), `${slot}: ${client} says why it is empty`);
    });
  }
});

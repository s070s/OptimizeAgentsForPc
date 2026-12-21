// docs/PARITY.md lists what exists for Claude Code only and what each other client has instead. These checks fail when a
// Claude-only file, a manifest exclusion or a phrase slot with Claude-only text appears without its row there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR } from '../tools/render.mjs';

const OTHER_CLIENTS = ['opencode', 'codex', 'copilot'];
const PARITY_TEXT = fs.readFileSync(path.join(REPO_DIR, 'docs', 'PARITY.md'), 'utf8');
const readJson = (relativePath) => JSON.parse(fs.readFileSync(path.join(REPO_DIR, relativePath), 'utf8'));
const slotText = (value) => (Array.isArray(value) ? value.join('\n') : String(value ?? ''));

// The first cell of every table row, without its backticks.
function firstCells(text) {
  return text.split('\n').filter((line) => line.startsWith('| `'))
    .map((line) => line.split('|')[1].trim().replace(/^`|`$/g, ''));
}

// The rows of one "## " section of PARITY.md.
function sectionRows(heading) {
  const start = PARITY_TEXT.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `docs/PARITY.md has a "## ${heading}" section`);
  const end = PARITY_TEXT.indexOf('\n## ', start + 1);
  return PARITY_TEXT.slice(start, end < 0 ? undefined : end).split('\n').filter((line) => line.startsWith('| `'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
}

test('every Claude-only file has a row in docs/PARITY.md with a status for each other client', () => {
  const listed = spawnSync('git', ['-C', REPO_DIR, 'ls-files', 'clients/claude/files'], { encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  const files = listed.stdout.split('\n').filter(Boolean).map((file) => file.replace('clients/claude/files/', ''));
  assert.ok(files.length > 0);
  const rows = sectionRows('Claude-only files');
  assert.deepEqual(rows.map((cells) => cells[0].replace(/`/g, '')).sort(), [...files].sort());
  for (const cells of rows) {
    assert.equal(cells.length, 4, `${cells[0]}: a cell for OpenCode, Codex and Copilot`);
    for (const cell of cells.slice(1)) assert.ok(cell.length > 3, `${cells[0]}: no empty status`);
  }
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

test('every phrase slot with Claude text that another client leaves empty has a row in docs/PARITY.md', () => {
  const claude = readJson('clients/claude/phrases.json');
  const others = OTHER_CLIENTS.map((client) => readJson(`clients/${client}/phrases.json`));
  const claudeOnly = Object.keys(claude).filter((slot) => slotText(claude[slot]).trim() !== ''
    && others.some((phrases) => Object.hasOwn(phrases, slot) && slotText(phrases[slot]).trim() === ''));
  assert.ok(claudeOnly.length > 0);
  const listed = firstCells(PARITY_TEXT);
  for (const slot of claudeOnly) assert.ok(listed.includes(slot), `docs/PARITY.md lists the slot ${slot}`);
});

// Checks the Claude client.json that the shared hooks read: the background-task patterns of stop.js recognise the
// launch and end texts Claude Code really writes for a Workflow and a Monitor (CLCFG-01), and the installed guard
// files include the three agent files (CLCFG-11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderClients } from '../support/rendered-clients.mjs';

const TREE_DIR = renderClients(['claude'])[0].treeDir;
const CLIENT = JSON.parse(fs.readFileSync(path.join(TREE_DIR, 'hooks', 'cc', 'client.json'), 'utf8'));
const toPatterns = texts => texts.map(text => new RegExp(text, 'g'));
const LAUNCHED = toPatterns(CLIENT.backgroundTasks.launched);
const FINISHED = toPatterns(CLIENT.backgroundTasks.finished);

function idsIn(patterns, text) {
  return patterns.flatMap(pattern => [...text.matchAll(pattern)].map(match => match[1]));
}

test('a Workflow launch text names its task id as launched', () => {
  assert.deepEqual(idsIn(LAUNCHED, 'Workflow launched in background. Task ID: w7z8epyl7\nSummary: item pipeline'), ['w7z8epyl7']);
});

test('a Monitor start text names its task id as launched', () => {
  assert.deepEqual(idsIn(LAUNCHED, 'Monitor started (task bph8be3t1, expires in 21m 40s, persistent)'), ['bph8be3t1']);
});

test('a Workflow finish notice (status after the output file) ends the task', () => {
  const notice = '<task-notification>\n<task-id>w7z8epyl7</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>C:/x/out.txt</output-file>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>';
  assert.deepEqual(idsIn(FINISHED, notice), ['w7z8epyl7']);
});

test('a Monitor event without a status does not end the task, its end notice does', () => {
  const event = '<task-notification>\n<task-id>bph8be3t1</task-id>\n<summary>Monitor event: line</summary>\n</task-notification>';
  const end = '<task-notification>\n<task-id>bph8be3t1</task-id>\n<status>completed</status>\n<summary>Monitor "noop" stream ended</summary>\n</task-notification>';
  assert.deepEqual(idsIn(FINISHED, event), []);
  assert.deepEqual(idsIn(FINISHED, end), ['bph8be3t1']);
});

test('the status of the next notification does not end the task of an earlier status-less one', () => {
  const text = '<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event</summary>\n</task-notification>\n<task-notification>\n<task-id>m2</task-id>\n<status>completed</status>\n</task-notification>';
  assert.deepEqual(idsIn(FINISHED, text), ['m2']);
});

test('the shell launch and stop texts still count', () => {
  assert.deepEqual(idsIn(LAUNCHED, 'Command running in background with ID: bash123'), ['bash123']);
  assert.deepEqual(idsIn(FINISHED, 'Successfully stopped task: bash123'), ['bash123']);
});

test('the three agent files are installed guard files, like settings.json', () => {
  for (const name of ['settings.json', 'agents/implementer.md', 'agents/reviewer.md', 'agents/searcher.md']) {
    assert.ok(CLIENT.guardFiles.includes(name), name);
  }
});

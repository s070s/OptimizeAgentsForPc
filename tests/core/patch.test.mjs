// core/hooks/cc/patch.js: apply_patch texts turned into one edit payload per file (pure functions, no files touched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const patch = createRequire(import.meta.url)(path.join(REPO_DIR, 'core', 'hooks', 'cc', 'patch.js'));

const SAMPLE = [
  '*** Begin Patch', '*** Update File: C:/p/a.txt', '@@', '-old', '+new', ' same',
  '*** Add File: b.txt', '+hello', '*** Delete File: c.txt', '*** Update File: d.txt', '*** Move to: e.txt', '@@', '-x', '+y',
  '*** End of File', '*** End Patch', '',
].join('\n');

test('parsePatch lists each file with its action, move target and changed lines', () => {
  const files = patch.parsePatch(SAMPLE);
  assert.deepEqual(files.map(file => [file.action, file.filePath, file.moveTo]), [
    ['Update', 'C:/p/a.txt', null], ['Add', 'b.txt', null], ['Delete', 'c.txt', null], ['Update', 'd.txt', 'e.txt'],
  ]);
  assert.deepEqual([files[0].removed, files[0].added], [['old'], ['new']]);
  assert.deepEqual(files[1].added, ['hello']);
  assert.deepEqual([files[3].removed, files[3].added], [['x'], ['y']], '*** lines are no changed lines');
  assert.deepEqual(patch.parsePatch('*** Begin Patch\r\n*** Add File: x.txt\r\n+a\r\n*** End Patch\r\n')[0].added, ['a'], 'CRLF');
  assert.deepEqual(patch.parsePatch('*** Begin Patch\n  *** Update File: x.txt  \n\t*** Move to: y.txt\n@@\n-a\n+b\n*** End Patch\n')
    .map(file => [file.filePath, file.moveTo]), [['x.txt', 'y.txt']], 'indented headers still name their files');
  assert.deepEqual(patch.parsePatch(''), []);
  assert.deepEqual(patch.parsePatch(null), []);
});

test('editPayloads gives one Edit per patched file and its move target, relative paths from the session folder', () => {
  const cwd = path.join(REPO_DIR, 'p');
  const edits = patch.editPayloads(SAMPLE, cwd);
  assert.deepEqual(edits.map(edit => edit.tool_input.file_path),
    [path.resolve('C:/p/a.txt'), path.join(cwd, 'b.txt'), path.join(cwd, 'c.txt'), path.join(cwd, 'd.txt'), path.join(cwd, 'e.txt')]);
  assert.ok(edits.every(edit => edit.tool_name === 'Edit'));
  assert.deepEqual(edits[0].tool_input, { file_path: path.resolve('C:/p/a.txt'), old_string: 'old', new_string: 'new' });
  assert.equal(patch.editPayloads(SAMPLE, cwd, { includeDeleted: false }).length, 4, 'the deleted file is left out');
  assert.equal(patch.editPayloads(SAMPLE, '')[1].tool_input.file_path, 'b.txt', 'without a folder the path stays as it is');
});

test('patchTextOf finds the patch in a text or in the command, input, patch or patchText field', () => {
  assert.equal(patch.patchTextOf(SAMPLE), SAMPLE);
  for (const field of ['command', 'input', 'patch', 'patchText']) assert.equal(patch.patchTextOf({ [field]: SAMPLE }), SAMPLE, field);
  assert.equal(patch.patchTextOf({ command: 'git status' }), null);
  assert.equal(patch.patchTextOf('plain text'), null);
  assert.equal(patch.patchTextOf(null), null);
  assert.equal(patch.hasPatch(`apply_patch <<'EOF'\n${SAMPLE}EOF`), true);
});

// Checks scripts/merge-keep-both.mjs: diff3 conflict blocks of append-only files are resolved by keeping both
// sides; anything else is refused and the file stays byte for byte as it was. Files live in a scratch folder.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SCRIPT = path.join(target.treeDir, 'scripts', 'merge-keep-both.mjs');
  const RUN_TIMEOUT_MS = 30000;
  const REFUSED_EXIT_CODE = 1;
  const USAGE_EXIT_CODE = 2;
  const BOM = '﻿';

  let testDir;

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(testDir, { recursive: true });
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  // Writes `content` (a string, written as UTF-8 bytes as given) to a new file and returns its path.
  function writeFile(name, content) {
    const file = path.join(testDir, `${crypto.randomBytes(4).toString('hex')}-${name}`);
    fs.writeFileSync(file, content, 'utf8');
    return file;
  }

  function run(files) {
    return spawnSync(process.execPath, [SCRIPT, ...files], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  }

  // A conflict block as diff3 writes it, with the given line ending.
  function block({ ours, base = [], theirs }, eol = '\n') {
    return ['<<<<<<< HEAD', ...ours, '||||||| merged common ancestors', ...base, '=======', ...theirs, '>>>>>>> feature']
      .map(line => line + eol).join('');
  }

  test('LF: keeps both sides of an empty-base block and separates them with one blank line', () => {
    const file = writeFile('lf.txt', `head\n${block({ ours: ['ours 1'], theirs: ['theirs 1'] })}tail\n`);
    const result = run([file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), 'head\nours 1\n\ntheirs 1\ntail\n');
    assert.match(result.stdout, /1 block/);
    assert.ok(result.stdout.includes(file));
  });

  test('CRLF and BOM: keeps the line endings, the BOM and the inserted blank line in CRLF', () => {
    const content = `${BOM}head\r\n${block({ ours: ['ours 1', 'ours 2'], theirs: ['theirs 1'] }, '\r\n')}tail\r\n`;
    const file = writeFile('crlf.txt', content);
    const result = run([file]);
    assert.equal(result.status, 0, result.stderr);
    const bytes = fs.readFileSync(file);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
    assert.equal(bytes.toString('utf8'), `${BOM}head\r\nours 1\r\nours 2\r\n\r\ntheirs 1\r\ntail\r\n`);
    assert.equal(bytes.toString('utf8').replace(/\r\n/g, '').includes('\n'), false, 'no bare LF was introduced');
  });

  test('several blocks in one file: each is resolved and the count is printed', () => {
    const content = `a\n${block({ ours: ['o1'], theirs: ['t1'] })}b\n${block({ ours: ['o2'], theirs: ['t2'] })}c\n`;
    const file = writeFile('several.txt', content);
    const result = run([file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), 'a\no1\n\nt1\nb\no2\n\nt2\nc\n');
    assert.match(result.stdout, /2 blocks/);
  });

  test('no extra blank line when ours already ends with one', () => {
    const file = writeFile('blank.txt', block({ ours: ['o1', ''], theirs: ['t1'] }));
    assert.equal(run([file]).status, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), 'o1\n\nt1\n');
  });

  test('a base that is a common prefix of both sides is kept once, then ours, then theirs', () => {
    const file = writeFile('prefix.txt', block({ base: ['x', 'y'], ours: ['x', 'y', 'o1'], theirs: ['x', 'y', 't1'] }));
    const result = run([file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), 'x\ny\no1\n\nt1\n');
  });

  test('a block whose base is not a prefix of both sides is refused with the file and line, file unchanged', () => {
    const content = `head\nmore\n${block({ base: ['old'], ours: ['changed'], theirs: ['old', 'added'] })}`;
    const file = writeFile('edit.txt', content);
    const result = run([file]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.ok(result.stderr.includes(file), result.stderr);
    assert.match(result.stderr, /:3\b/, 'names the line of the block start');
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });

  test('two-way markers (no base section) are refused with the diff3 hint, file unchanged', () => {
    const content = 'head\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\n';
    const file = writeFile('twoway.txt', content);
    const result = run([file]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.ok(result.stderr.includes('merge.conflictStyle=diff3'), result.stderr);
    assert.ok(result.stderr.includes('git checkout --conflict=diff3'), result.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });

  test('an unfinished block is refused and the file stays unchanged', () => {
    const content = 'head\n<<<<<<< HEAD\nours\n||||||| base\n=======\ntheirs\n';
    const file = writeFile('open.txt', content);
    const result = run([file]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });

  test('with several files, one refusal leaves every file unchanged', () => {
    const good = `${block({ ours: ['o'], theirs: ['t'] })}`;
    const bad = block({ base: ['old'], ours: ['new'], theirs: ['other'] });
    const goodFile = writeFile('good.txt', good);
    const badFile = writeFile('bad.txt', bad);
    const result = run([goodFile, badFile]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.equal(fs.readFileSync(goodFile, 'utf8'), good);
    assert.equal(fs.readFileSync(badFile, 'utf8'), bad);
  });

  test('a file with no conflict block is refused, not reported as resolved, and stays unchanged', () => {
    const content = 'Title\n=======\nbody\n';
    const file = writeFile('setext.md', content);
    const result = run([file]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.ok(result.stderr.includes(file), result.stderr);
    assert.match(result.stderr, /no conflict block/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });

  test('markers of another size (conflict-marker-size) leave no block: refused, file unchanged', () => {
    const content = '<<<<<<<<<< HEAD\nours\n|||||||||| base\n==========\ntheirs\n>>>>>>>>>> feature\n';
    const file = writeFile('size.txt', content);
    const result = run([file]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });

  test('a stray >>>>>>> or ||||||| line outside a block is refused, file unchanged', () => {
    for (const stray of ['>>>>>>> leftover', '||||||| leftover']) {
      const content = block({ ours: ['o'], theirs: ['t'] }) + stray + '\n';
      const file = writeFile('stray.txt', content);
      const result = run([file]);
      assert.equal(result.status, REFUSED_EXIT_CODE, stray);
      assert.match(result.stderr, /:7\b/, 'names the stray line');
      assert.equal(fs.readFileSync(file, 'utf8'), content);
    }
  });

  test('a theirs line that looks like a closing marker leaves a stray marker: refused, file unchanged', () => {
    const content = block({ ours: ['o'], theirs: ['t', '>>>>>>> quoted', 'more'] });
    const file = writeFile('quoted.txt', content);
    const result = run([file]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  });

  test('a failed write leaves every file unchanged, with a message and no stack trace', () => {
    const content = block({ ours: ['o'], theirs: ['t'] });
    const first = writeFile('first.txt', content);
    const second = writeFile('second.txt', content);
    // a folder where the temp file of the second file belongs makes only that write fail
    fs.mkdirSync(second + '.merge-keep-both.tmp');
    const result = run([first, second]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.match(result.stderr, /no file was changed/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    assert.equal(fs.readFileSync(first, 'utf8'), content);
    assert.equal(fs.readFileSync(second, 'utf8'), content);
    assert.equal(fs.existsSync(first + '.merge-keep-both.tmp'), false, 'no temp file is left behind');
  });

  test('no file argument is a usage error', () => {
    const result = run([]);
    assert.equal(result.status, USAGE_EXIT_CODE);
    assert.match(result.stderr, /usage/);
  });

  test('a missing file is refused by name', () => {
    const missing = path.join(testDir, 'does-not-exist.txt');
    const result = run([missing]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.ok(result.stderr.includes(missing), result.stderr);
  });

  // R234-08
  test('two table rows, two list items or two JSON lines stay contiguous; a paragraph after a list item keeps its blank line', () => {
    const table = writeFile('table.md', block({ ours: ['| A-02 | branch row |'], theirs: ['| A-01 | main row |'] }));
    const list = writeFile('list.md', block({ ours: ['- branch item'], theirs: ['- main item'] }));
    const jsonLines = writeFile('log.jsonl', block({ ours: ['{"id":2}'], theirs: ['{"id":1}'] }));
    const paragraph = writeFile('para.md', block({ ours: ['- branch item'], theirs: ['A paragraph from main.'] }));
    for (const file of [table, list, jsonLines, paragraph]) assert.equal(run([file]).status, 0);
    assert.equal(fs.readFileSync(table, 'utf8'), '| A-02 | branch row |\n| A-01 | main row |\n');
    assert.equal(fs.readFileSync(list, 'utf8'), '- branch item\n- main item\n');
    assert.equal(fs.readFileSync(jsonLines, 'utf8'), '{"id":2}\n{"id":1}\n');
    assert.equal(fs.readFileSync(paragraph, 'utf8'), '- branch item\n\nA paragraph from main.\n');
  });

  // R234-09
  test('--theirs-first puts what theirs added before what ours added after the base', () => {
    const file = writeFile('order.md', block({ base: ['x'], ours: ['x', 'A-02'], theirs: ['x', 'A-01'] }));
    const result = run(['--theirs-first', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(file, 'utf8'), 'x\nA-01\n\nA-02\n');
    const tableFile = writeFile('order-table.md', block({ ours: ['| A-02 |'], theirs: ['| A-01 |'] }));
    assert.equal(run(['--theirs-first', tableFile]).status, 0);
    assert.equal(fs.readFileSync(tableFile, 'utf8'), '| A-01 |\n| A-02 |\n');
  });

  // R234-10
  test('every refused file is named, one line each, and no file is written', () => {
    const bad = block({ base: ['old'], ours: ['new'], theirs: ['other'] });
    const good = block({ ours: ['o'], theirs: ['t'] });
    const firstBad = writeFile('bad-1.txt', bad);
    const goodFile = writeFile('good-2.txt', good);
    const secondBad = writeFile('bad-3.txt', bad);
    const result = run([firstBad, goodFile, secondBad]);
    assert.equal(result.status, REFUSED_EXIT_CODE);
    assert.ok(result.stderr.includes(firstBad) && result.stderr.includes(secondBad), result.stderr);
    assert.equal(result.stderr.includes(goodFile), false, result.stderr);
    assert.equal(fs.readFileSync(goodFile, 'utf8'), good);
  });
});

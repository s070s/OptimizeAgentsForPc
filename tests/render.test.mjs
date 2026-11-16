// tools/render.mjs slot filling: values (strings, line arrays, nested slots) go in byte for byte, and an unknown,
// unused, malformed or cyclic slot stops the render. Source files live in <tmp>/claude/test-<random>.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RenderError, phraseMap, renderFiles } from '../tools/render.mjs';

const BOM = '﻿';
let scratchDir;
let fileNumber = 0;

before(() => {
  scratchDir = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(scratchDir, { recursive: true });
});

after(() => {
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function sourceFile(content) {
  fileNumber += 1;
  const filePath = path.join(scratchDir, `source-${fileNumber}.txt`);
  fs.writeFileSync(filePath, content);
  return filePath;
}

function render(content, values) {
  const sources = new Map([['file.txt', sourceFile(content)]]);
  return renderFiles(sources, phraseMap(values, 'phrases.json'), 'phrases.json').get('file.txt');
}

test('render fills slots, nested slots included, and keeps CRLF and a BOM', () => {
  const bytes = render(`${BOM}a {{agents:dir}}\r\nb\r\n`, { dir: '{{agents:home}}/.claude', home: '$HOME' });
  assert.equal(bytes.toString('utf8'), `${BOM}a $HOME/.claude\r\nb\r\n`);
});

test('render copies a file without slots byte for byte', () => {
  const content = Buffer.from([0xff, 0x00, 0x0d, 0x0a, 0x7b]);
  const sources = new Map([['blob.bin', sourceFile(content)]]);
  assert.ok(renderFiles(sources, new Map(), 'phrases.json').get('blob.bin').equals(content));
});

test('render joins an array value with newlines', () => {
  assert.equal(render('{{agents:block}}\n', { block: ['one', 'two'] }).toString('utf8'), 'one\ntwo\n');
});

test('render stops on an unknown slot', () => {
  assert.throws(() => render('{{agents:missing}}', {}), error => error instanceof RenderError && /unknown slot missing/.test(error.message));
});

test('render stops on a slot no file uses', () => {
  assert.throws(() => render('plain', { spare: 'x' }), error => error instanceof RenderError && /slots no file uses: spare/.test(error.message));
});

test('render stops on a value that is not a string or an array of strings', () => {
  assert.throws(() => render('{{agents:n}}', { n: 3 }), error => error instanceof RenderError && /must be a string/.test(error.message));
});

test('render stops on a malformed marker', () => {
  assert.throws(() => render('{{agents:Bad Name}}', {}), error => error instanceof RenderError && /malformed/.test(error.message));
});

test('render stops on slots that name each other', () => {
  assert.throws(() => render('{{agents:a}}', { a: '{{agents:b}}', b: '{{agents:a}}' }), error => error instanceof RenderError && /nested/.test(error.message));
});

// tools/run-tests.mjs: the file concurrency it picks from the cores and the free RAM, and its override.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickConcurrency } from '../../tools/run-tests.mjs';

const GB = 1024 ** 3;

test('a PC with plenty of RAM runs one file per core less one', () => {
  assert.equal(pickConcurrency(6, 32 * GB, undefined), 5);
});

test('little free RAM lowers the number below the cores', () => {
  assert.equal(pickConcurrency(8, 2.3 * GB, undefined), 2);
});

test('almost no free RAM or a single core still runs one file', () => {
  assert.equal(pickConcurrency(8, 0.1 * GB, undefined), 1);
  assert.equal(pickConcurrency(8, 0, undefined), 1);
  assert.equal(pickConcurrency(1, 32 * GB, undefined), 1);
});

test('an empty override is no override', () => {
  assert.equal(pickConcurrency(6, 32 * GB, ''), 5);
});

test('a positive integer override wins over the PC, as text', () => {
  assert.equal(pickConcurrency(6, 0.1 * GB, '4'), 4);
  assert.equal(pickConcurrency(2, 32 * GB, ' 12 '), 12);
});

test('a bad override throws instead of falling back', () => {
  for (const bad of ['0', '-1', '1.5', 'abc', '2x', '0x4', '1e2']) {
    assert.throws(() => pickConcurrency(6, 32 * GB, bad), /AGENTS_TEST_CONCURRENCY must be a positive integer/, bad);
  }
});

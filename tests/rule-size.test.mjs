// The global rules every client loads in every session: one ceiling per rendered rules file, about 10 % over its size
// when this test was written, so growth shows up as a failure to decide on (raise the ceiling on purpose, or cut text),
// not as a slow creep. Size and headroom print on every run, with a warning above 95 % of the ceiling. Codex's
// AGENTS.md has its own, stricter budget in tests/codex/budget.test.mjs, which counts the PC's machine rules too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderClient } from '../tools/render.mjs';

const WARN_SHARE = 0.95;
const RULE_FILE_CEILINGS = [
  { client: 'claude', file: 'CLAUDE.md', ceilingBytes: 23300 },
  { client: 'opencode', file: 'AGENTS.md', ceilingBytes: 25600 },
  { client: 'copilot', file: 'instructions/optimize-agents.instructions.md', ceilingBytes: 25800 },
];

for (const { client, file, ceilingBytes } of RULE_FILE_CEILINGS) {
  test(`the ${client} global rules (${file}) stay within ${ceilingBytes} bytes`, t => {
    const rendered = renderClient(client).get(file);
    assert.ok(rendered, `the ${client} render has ${file}`);
    const size = Buffer.byteLength(rendered);
    const warning = size > ceilingBytes * WARN_SHARE ? ' WARNING: above 95 % of the ceiling' : '';
    t.diagnostic(`${client} ${file}: ${size} of ${ceilingBytes} B (${ceilingBytes - size} left)${warning}`);
    assert.ok(size <= ceilingBytes, `${client} ${file} is ${size} bytes, ceiling ${ceilingBytes}: cut text, or raise the ceiling on purpose`);
  });
}

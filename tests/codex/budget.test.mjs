// Codex reads at most project_doc_max_bytes (32 KiB by default) of its instruction files, the global AGENTS.md
// included: the managed block install.ps1 writes there (the rendered global rules plus this PC's machine rules) must
// leave room for the PC's own text and a project's AGENTS.md. The rendered size is counted in bytes, as Codex counts;
// tests/install/codex.test.mjs measures the real installed file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderClient } from '../../tools/render.mjs';

const CODEX_INSTRUCTION_LIMIT = 32 * 1024;
// left for the PC's own text and the project's AGENTS.md
const HEADROOM_BYTES = 8 * 1024;
// a long machine rules file (install.ps1's Get-MachineRuleText with many chosen groups and items) and the two markers
const MACHINE_AND_MARKERS_BYTES = 1536;
const WARN_SHARE = 0.95;

test('the global AGENTS.md block with the machine rules stays 8 KiB under Codex\'s 32 KiB instruction limit', t => {
  const rendered = renderClient('codex').get('AGENTS.md');
  assert.ok(rendered, 'the codex render has AGENTS.md');
  const renderedBytes = Buffer.byteLength(rendered);
  const total = renderedBytes + MACHINE_AND_MARKERS_BYTES;
  const allowed = CODEX_INSTRUCTION_LIMIT - HEADROOM_BYTES;
  const warning = total > allowed * WARN_SHARE ? ' WARNING: above 95 % of the allowed size' : '';
  t.diagnostic(`codex AGENTS.md: ${renderedBytes} B rendered + ${MACHINE_AND_MARKERS_BYTES} B = ${total} of ${allowed} B (${allowed - total} left)${warning}`);
  assert.ok(total <= allowed, `${renderedBytes} rendered + ${MACHINE_AND_MARKERS_BYTES} = ${total} bytes`);
});

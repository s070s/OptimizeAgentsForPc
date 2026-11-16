// Codex reads at most project_doc_max_bytes (32 KiB by default) of its instruction files, the global AGENTS.md
// included: the managed block install.ps1 writes there (the rendered global rules plus this PC's machine rules) must
// leave room for the PC's own text and a project's AGENTS.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderClient } from '../../tools/render.mjs';

const CODEX_INSTRUCTION_LIMIT = 32 * 1024;
// left for the PC's own text and the project's AGENTS.md
const HEADROOM_BYTES = 8 * 1024;
// a long machine rules file (install.ps1's Get-MachineRuleText with many chosen groups and items) and the two markers
const MACHINE_AND_MARKERS_BYTES = 1536;

test('the global AGENTS.md block with the machine rules stays 8 KiB under Codex\'s 32 KiB instruction limit', () => {
  const rendered = renderClient('codex').get('AGENTS.md');
  assert.ok(rendered, 'the codex render has AGENTS.md');
  const total = rendered.length + MACHINE_AND_MARKERS_BYTES;
  assert.ok(total <= CODEX_INSTRUCTION_LIMIT - HEADROOM_BYTES, `${rendered.length} rendered + ${MACHINE_AND_MARKERS_BYTES} = ${total} bytes`);
});

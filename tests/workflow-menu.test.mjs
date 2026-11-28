// The workflow skill's "## Menu" paragraph names each client's own question tool: the first questionTools name of
// that client's hooks/cc/client.json, in backticks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, renderClient } from '../tools/render.mjs';
import { ALL_CLIENTS } from './support/rendered-clients.mjs';

function menuParagraph(skillText) {
  const start = skillText.indexOf('## Menu');
  assert.ok(start >= 0, 'the workflow skill has a "## Menu" section');
  const end = skillText.indexOf('\n## ', start + 1);
  return skillText.slice(start, end < 0 ? undefined : end);
}

for (const client of ALL_CLIENTS) {
  test(`${client}: the workflow menu names the client's question tool`, () => {
    const clientJsonPath = path.join(REPO_DIR, 'clients', client, 'files', 'hooks', 'cc', 'client.json');
    const toolName = JSON.parse(fs.readFileSync(clientJsonPath, 'utf8')).questionTools[0].name;
    const skillText = renderClient(client).get('skills/workflow/SKILL.md').toString('utf8');
    assert.ok(menuParagraph(skillText).includes(`\`${toolName}\``), `menu names \`${toolName}\``);
  });
}

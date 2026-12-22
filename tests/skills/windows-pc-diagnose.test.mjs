// Checks the skill windows-pc-diagnose's scripts/collect.ps1. Its code is the same in every render except the temp
// folder, so the run happens only against the claude render and every render is checked for its own temp folder.
// The script must run without elevation, exit 0, write one JSON report with every section (ok or skipped with a
// reason) and change nothing outside the output folder. The tests assert on the report's structure and the exit code,
// never on this PC's event log content. They skip with a reason when pwsh is not on the PC or is the Store alias.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, FULL_RUN_CLIENT, renderClients } from '../support/rendered-clients.mjs';

const TREE_DIR = renderClients([FULL_RUN_CLIENT])[0].treeDir;
const COLLECT = path.join(TREE_DIR, 'skills', 'windows-pc-diagnose', 'scripts', 'collect.ps1');
// The event logs and the reliability records are slow to read on a loaded PC with a large log.
const RUN_TIMEOUT_MS = 240000;
const SECTIONS = ['os', 'systemEvents', 'applicationEvents', 'reliability', 'startupCommands', 'runKeys', 'disks'];

let outDir;
let pwshMissingReason = null;

function runCollect(...argumentList) {
  return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', COLLECT, ...argumentList], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

before(() => {
  outDir = fs.mkdtempSync(path.join(SCRATCH_BASE, 'windows-pc-diagnose-'));
  const probe = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 60000 });
  if (probe.status !== 0) pwshMissingReason = 'pwsh is not available on this PC';
  else if (process.platform !== 'win32') pwshMissingReason = 'collect.ps1 reads Windows event logs and runs only on Windows';
});

test('every render\'s collect.ps1 writes its report to its own client\'s temp folder', () => {
  for (const target of renderClients(ALL_CLIENTS)) {
    const script = fs.readFileSync(path.join(target.treeDir, 'skills', 'windows-pc-diagnose', 'scripts', 'collect.ps1'), 'utf8');
    const tempFolders = [...script.matchAll(/Join-Path \$env:TEMP ['"]([^\\'"]+)\\windows-pc-diagnose['"]/g)].map(match => match[1]);
    assert.deepEqual(tempFolders, [target.tempName], `${target.id}: temp folders ${tempFolders.join(', ')}`);
  }
});

test('collect.ps1 changes nothing: no write command outside its own report', () => {
  const script = fs.readFileSync(COLLECT, 'utf8');
  const writes = script.match(/\b(Set-ItemProperty|New-ItemProperty|Remove-Item|Remove-ItemProperty|Set-Service|Stop-Service|Start-Service|Stop-Process|reg\s+(add|delete|import)|netsh|DISM|sfc)\b/gi);
  assert.equal(writes, null, `write or repair commands in collect.ps1: ${writes}`);
});

test('a days value out of range is refused and writes no report', t => {
  if (pwshMissingReason) return t.skip(pwshMissingReason);
  const run = runCollect('-Days', '0', '-OutDir', outDir);
  assert.notEqual(run.status, 0);
  assert.deepEqual(fs.readdirSync(outDir), []);
});

test('runs without elevation, exits 0 and writes a report with every section ok or skipped with a reason', t => {
  if (pwshMissingReason) return t.skip(pwshMissingReason);
  const run = runCollect('-Days', '1', '-OutDir', outDir);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /report: .*report-\d{8}-\d{6}\.json/);
  const reports = fs.readdirSync(outDir).filter(name => name.endsWith('.json'));
  assert.equal(reports.length, 1);
  const report = JSON.parse(fs.readFileSync(path.join(outDir, reports[0]), 'utf8'));
  assert.equal(typeof report.elevated, 'boolean');
  assert.equal(report.days, 1);
  for (const name of SECTIONS) {
    const section = report[name];
    assert.ok(section, `section ${name} is present`);
    if (section.status === 'ok') assert.ok(Array.isArray(section.data), `${name}.data is a list`);
    else {
      assert.equal(section.status, 'skipped', `${name} status`);
      assert.ok(section.reason, `${name} says why it was skipped`);
    }
  }
});

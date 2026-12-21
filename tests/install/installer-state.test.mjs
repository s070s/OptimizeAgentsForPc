// install.ps1's own bookkeeping against scratch homes: the backups it keeps, the records it reads back (repo-files.json,
// selection.json), the steps it prints and the commands it writes into Claude's settings.json.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { INSTALL, REPO_DIR, SCRIPT_TIMEOUT_MS, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, runPwsh, scratchEnv, writeJson } from './helpers.mjs';

const RULE_FILE = 'rules/tests.md';
const RETIRED_FILE = 'skills/retired-example/SKILL.md';
const RESTART_STEP = /quit Claude Desktop completely/;

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

const installClaude = (layout, extraArgs = []) => runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', ...extraArgs]);
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex').toUpperCase();
const backupsOf = (directory, name) => fs.readdirSync(directory).filter(entry => entry.startsWith(`${name}.bak-`));

test('a repo file the PC changed is backed up once per edit, and every backup of an edit is kept (RR-INST-02)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'backup-newest');
  assert.equal(installClaude(layout).status, 0);
  const ruleFile = path.join(layout.claude, ...RULE_FILE.split('/'));
  const directory = path.dirname(ruleFile);
  for (const round of [1, 2, 3]) {
    fs.writeFileSync(ruleFile, `edited on this PC, round ${round}\n`);
    const result = installClaude(layout);
    assert.equal(result.status, 0, result.output);
    const backups = backupsOf(directory, 'tests.md');
    assert.equal(backups.length, round, `round ${round}: ${backups.join(', ')}`);
  }
  const untouched = installClaude(layout);
  assert.deepEqual(backupsOf(directory, 'tests.md').length, 3, 'a run that changes nothing makes no backup');
  assert.match(untouched.output, /summary \(claude\): 0 created, 0 replaced/);
});

test('a second run asks for no restart; a run that only merges settings.json counts the merge and asks again', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'restart-step');
  const first = installClaude(layout);
  assert.equal(first.status, 0, first.output);
  assert.match(first.output, RESTART_STEP, 'a first run changed files');
  const second = installClaude(layout);
  assert.match(second.output, /summary \(claude\): 0 created, 0 replaced \(backed up as [^)]*\), 0 merged, \d+ unchanged/);
  assert.doesNotMatch(second.output, RESTART_STEP, 'nothing changed, so nothing to restart');
  assert.match(second.output, /sign in: `claude`/, 'the other steps stay');

  const settingsPath = path.join(layout.claude, 'settings.json');
  const settings = readJson(settingsPath);
  delete settings.permissions;
  writeJson(settingsPath, settings);
  const merged = installClaude(layout);
  assert.match(merged.output, /summary \(claude\): 0 created, 0 replaced \(backed up as [^)]*\), 1 merged, /);
  assert.match(merged.output, RESTART_STEP, 'a merge changed the config');
});

test('steps collected before a client\'s install throws still print, and the failure is reported after them', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'steps-on-throw');
  assert.equal(installClaude(layout).status, 0);
  const goneFile = path.join(layout.claude, ...RETIRED_FILE.split('/'));
  fs.mkdirSync(path.dirname(goneFile), { recursive: true });
  fs.writeFileSync(goneFile, 'changed here\n');
  const recordPath = path.join(layout.claude, 'repo-files.json');
  writeJson(recordPath, { ...readJson(recordPath), [RETIRED_FILE.replaceAll('/', '\\')]: sha256('what the repo once had\n') });
  // a settings.json that cannot be read makes the config merge throw after the tree copy added its step
  fs.rmSync(path.join(layout.claude, 'settings.json'));
  fs.mkdirSync(path.join(layout.claude, 'settings.json'));
  const result = installClaude(layout);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: claude: install stopped: /);
  const steps = result.output.slice(result.output.indexOf('--- steps only you can do (claude)'));
  assert.match(steps, /- skills[\\/]retired-example[\\/]SKILL\.md was removed from the repo but changed on this PC, so it stayed/);
});

test('a retired repo file that changed on this PC keeps its record: the step comes back each run', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'retired-changed');
  assert.equal(installClaude(layout).status, 0);
  const goneFile = path.join(layout.claude, ...RETIRED_FILE.split('/'));
  fs.mkdirSync(path.dirname(goneFile), { recursive: true });
  fs.writeFileSync(goneFile, 'changed here\n');
  const recordPath = path.join(layout.claude, 'repo-files.json');
  const recordedKey = RETIRED_FILE.replaceAll('/', '\\');
  const recordedHash = sha256('what the repo once had\n');
  writeJson(recordPath, { ...readJson(recordPath), [recordedKey]: recordedHash });
  for (const run of [1, 2]) {
    const result = installClaude(layout);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /was removed from the repo but changed on this PC, so it stayed/, `run ${run}`);
    assert.equal(readJson(recordPath)[recordedKey], recordedHash, `run ${run}: the record still lists the file`);
    assert.equal(fs.readFileSync(goneFile, 'utf8'), 'changed here\n');
  }
  fs.rmSync(goneFile);
  assert.doesNotMatch(installClaude(layout).output, /was removed from the repo/);
  assert.ok(!(recordedKey in readJson(recordPath)), 'the record drops a file that is gone');
});

test('repo-files.json holds each installed file\'s real SHA-256', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'record-hashes');
  assert.equal(installClaude(layout).status, 0);
  const record = readJson(path.join(layout.claude, 'repo-files.json'));
  const entries = Object.entries(record);
  assert.ok(entries.length > 50, `${entries.length} entries`);
  for (const [relative, hash] of entries) {
    const text = fs.readFileSync(path.join(layout.claude, ...relative.split('\\')));
    assert.equal(hash, crypto.createHash('sha256').update(text).digest('hex').toUpperCase(), relative);
  }
});

test('a broken repo-files.json is reported with its path, set aside, and the run goes on', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'broken-record');
  assert.equal(installClaude(layout).status, 0);
  const recordPath = path.join(layout.claude, 'repo-files.json');
  fs.writeFileSync(recordPath, '{"a": "AB');
  fs.rmSync(path.join(layout.claude, 'pc-profile.json'));
  const result = installClaude(layout);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, new RegExp(`issue: .*repo-files\\.json is not valid JSON .* set aside as .*repo-files\\.json\\.broken-`));
  assert.ok(fs.readdirSync(layout.claude).some(name => name.startsWith('repo-files.json.broken-')));
  assert.ok(fs.existsSync(path.join(layout.claude, 'pc-profile.json')), 'the later steps ran');
  assert.ok(Object.keys(readJson(recordPath)).length > 50, 'a valid record was written anew');
});

test('a broken selection.json is reported with its path, set aside, and the install goes on with the essentials', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'broken-selection');
  assert.equal(installClaude(layout).status, 0);
  fs.writeFileSync(layout.selection, '{"chosen": ["AB');
  const result = runInstall(layout, ['-Clients', 'claude']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: .*selection\.json is not valid JSON .* set aside as .*selection\.json\.broken-/);
  assert.deepEqual(readJson(layout.selection).chosen, [], 'selection.json is written anew');
  assert.match(result.output, /--- summary \(claude\)/);
});

test('-RuntimeVersion is saved in selection.json and pc-profile.json, and a later run without it keeps it', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'runtime-version');
  const first = installClaude(layout);
  assert.equal(first.status, 0, first.output);
  assert.equal(readJson(layout.selection).runtimeVersion, 'Lts', 'LTS is the default');
  const latest = installClaude(layout, ['-RuntimeVersion', 'Latest']);
  assert.equal(latest.status, 0, latest.output);
  assert.match(latest.output, /^--- runtime versions: newest release$/m);
  assert.equal(readJson(layout.selection).runtimeVersion, 'Latest');
  assert.equal(readJson(path.join(layout.claude, 'pc-profile.json')).selection.runtimeVersion, 'Latest');
  const kept = installClaude(layout);
  assert.equal(kept.status, 0, kept.output);
  assert.equal(readJson(layout.selection).runtimeVersion, 'Latest', 'the last choice stays');
  const refused = installClaude(layout, ['-RuntimeVersion', 'Newest']);
  assert.notEqual(refused.status, 0, refused.output);
});

test('the closing steps name every temp folder on one antivirus line', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'one-antivirus-line');
  const result = runInstall(layout, ['-Clients', 'all', '-Set', 'Essentials', '-DryRun']);
  assert.equal(result.status, 0, result.output);
  const lines = result.output.split(/\r?\n/).filter(line => line.includes('optional antivirus exclusion'));
  assert.equal(lines.length, 1, lines.join('\n'));
  for (const client of ['claude', 'opencode', 'copilot', 'codex']) assert.ok(lines[0].includes(path.join(layout.temp, client)), `${client}: ${lines[0]}`);
});

test('the console encoding is set inside the try whose finally restores it, so a refusal restores it too', () => {
  const text = fs.readFileSync(INSTALL, 'utf8');
  const tryStart = text.search(/^try \{/m);
  const setAt = text.indexOf('[Console]::OutputEncoding = [Text.UTF8Encoding]');
  const restoreAt = text.indexOf('[Console]::OutputEncoding = $PreviousOutputEncoding');
  const refusalAt = text.indexOf("$requestedClients = @(Get-RequestedClient $Clients)");
  assert.ok(tryStart > 0 && setAt > tryStart && restoreAt > setAt, 'the encoding is set after the try starts and restored after it');
  assert.ok(refusalAt > tryStart, 'every option refusal happens inside the try');
  const bogus = runPwsh(['-File', INSTALL, '-Clients', 'bogus'], scratchEnv(newHome(scratchRoot, 'bogus-client'), { AGENTS_INSTALL_TEST: '1' }));
  assert.equal(bogus.status, 1);
  assert.match(bogus.output, /unknown client/i);
});

test('with an inventory of its own per client, a server of another client\'s inventory is not Copilot\'s to remove', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'inventory-per-client');
  writeJson(path.join(layout.copilot, 'mcp-config.json'), { mcpServers: { github: { type: 'http', url: 'https://example.invalid/mcp' } } });
  writeJson(path.join(layout.copilot, 'settings.json'), { disabledMcpServers: ['github'] });
  const result = runInstall(layout, ['-Clients', 'opencode,copilot', '-Set', 'Essentials']);
  assert.equal(result.status, 0, result.output);
  assert.ok('github' in readJson(path.join(layout.copilot, 'mcp-config.json')).mcpServers, 'the PC\'s own github server stays');
  assert.ok(readJson(path.join(layout.copilot, 'settings.json')).disabledMcpServers.includes('github'));
});

test('Claude\'s hook commands run in Git Bash even when the config dir holds a dollar sign', { skip: noPwsh }, () => {
  const gitExecPath = (spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout || '').trim();
  const bash = gitExecPath ? path.resolve(gitExecPath, '..', '..', '..', 'bin', 'bash.exe') : '';
  if (!bash || !fs.existsSync(bash)) return;
  const layout = newHome(scratchRoot, 'dollar$home');
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(layout.claude, 'settings.json'));
  const preBash = settings.hooks.PreToolUse.flatMap(entry => entry.hooks).map(handler => handler.command).find(command => command.includes('pre-bash.js'));
  assert.match(preBash, /\\\$home/, `the dollar sign is escaped in ${preBash}`);
  const payload = JSON.stringify({ cwd: layout.home, session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force' } });
  const run = spawnSync(bash, ['-c', preBash], { input: payload, encoding: 'utf8', env: scratchEnv(layout), timeout: SCRIPT_TIMEOUT_MS, cwd: REPO_DIR });
  assert.doesNotMatch(`${run.stdout}${run.stderr}`, /Cannot find module/);
  // the hook ran and asked about the push: with the path unescaped bash fails before node starts (exit 1, no answer)
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /"permissionDecision":"ask"/);
});

// RR-INST-02: a backup that differs from what this installer wrote holds the PC's own edit, so it is never pruned.
test('a backup holding this PC\'s own edit of a repo file survives the next install that replaces the file (RR-INST-02)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'backup-own-edit');
  assert.equal(installClaude(layout).status, 0);
  const ruleFile = path.join(layout.claude, ...RULE_FILE.split('/'));
  const directory = path.dirname(ruleFile);
  const installedText = fs.readFileSync(ruleFile, 'utf8');
  fs.writeFileSync(ruleFile, 'my own edit\n');
  assert.equal(installClaude(layout).status, 0);
  assert.equal(backupsOf(directory, 'tests.md').length, 1, 'the edit is backed up');
  // the record names an older repo text and the file holds it: the next install replaces it and makes no backup of text the installer wrote itself
  const recordPath = path.join(layout.claude, 'repo-files.json');
  writeJson(recordPath, { ...readJson(recordPath), [RULE_FILE.replaceAll('/', '\\')]: sha256('older repo text\n') });
  fs.writeFileSync(ruleFile, 'older repo text\n');
  assert.equal(installClaude(layout).status, 0);
  const backups = backupsOf(directory, 'tests.md').map(name => fs.readFileSync(path.join(directory, name), 'utf8')).sort();
  assert.deepEqual(backups, ['my own edit\n'], 'the own edit stays; the installer\'s own older text gets no backup');
  assert.equal(fs.readFileSync(ruleFile, 'utf8'), installedText);
});

// Range review round 2, item 2: repo text v1..v4 over four installs and no PC edit leaves no pile of backups.
test('four repo changes over four installs with no PC edit leave at most one backup', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'backup-four-versions');
  assert.equal(installClaude(layout).status, 0);
  const ruleFile = path.join(layout.claude, ...RULE_FILE.split('/'));
  const recordPath = path.join(layout.claude, 'repo-files.json');
  for (const version of [1, 2, 3, 4]) {
    // the file holds the installer's own text of an older repo version, as the record says
    const olderText = `repo text v${version}\n`;
    writeJson(recordPath, { ...readJson(recordPath), [RULE_FILE.replaceAll('/', '\\')]: sha256(olderText) });
    fs.writeFileSync(ruleFile, olderText);
    const result = installClaude(layout);
    assert.equal(result.status, 0, result.output);
    assert.ok(backupsOf(path.dirname(ruleFile), 'tests.md').length <= 1, `version ${version}: ${backupsOf(path.dirname(ruleFile), 'tests.md').join(', ')}`);
  }
});

// RR-INST-03: an install that ends with an issue did not apply everything, so no record of the client stays.
test('an install with an issue drops the client\'s sync-state records (RR-INST-03)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'issue-drops-state');
  assert.equal(installClaude(layout).status, 0);
  const statePath = path.join(path.dirname(layout.selection), 'sync-state.json');
  const settingsKey = path.join(REPO_DIR, 'clients', 'claude', 'files', 'settings.json').toLowerCase();
  assert.ok(settingsKey in readJson(statePath), 'a clean install records settings.json');
  fs.writeFileSync(path.join(layout.claude, 'settings.json'), '{\n  // my notes\n  "model": "opus"\n}\n');
  const result = installClaude(layout);
  assert.match(result.output, /issue: settings\.json on this PC is not plain JSON/);
  assert.ok(!(settingsKey in readJson(statePath)), 'the stale record is gone');
});

// RR-INST-04: a hard-linked config is written in place, so the link to the other copy stays.
test('Write-Utf8LfFile writes through a hard link instead of replacing it (RR-INST-04)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'hard-link');
  const linked = path.join(layout.home, 'dotfiles.json');
  const config = path.join(layout.home, 'settings.json');
  fs.writeFileSync(linked, 'old\n');
  fs.linkSync(linked, config);
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `Write-Utf8LfFile '${config}' "new\`r\`nline"`,
  ].join('\n');
  const result = runPwsh(['-Command', script], scratchEnv(layout));
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(linked, 'utf8'), 'new\nline', 'the other name of the file sees the write');
  assert.equal(fs.readFileSync(config, 'utf8'), 'new\nline');
  assert.deepEqual(fs.readdirSync(layout.home).filter(name => name.includes('.tmp-')), [], 'no temp file is left');
});

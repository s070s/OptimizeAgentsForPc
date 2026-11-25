// install.ps1 -Clients claude against scratch homes: the settings.json merge, the own-hook handling, retired files,
// secrets and the plugin step (ported from legacy/claude-pc/tests/bootstrap.test.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PWSH_ARGS, REPO_DIR, SCRIPT_TIMEOUT_MS, fileHashes, installedHashes, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, writeJson,
  writeTree } from './helpers.mjs';

const RETIRED_DENY_RULES = ['Bash(git reset *)', 'Bash(git restore:*)', 'PowerShell(git restore *)',
  'Bash(git stash)', 'Bash(git stash -*)', 'PowerShell(git stash pop *)',
  'Bash(git clean *)', 'Bash(git clean:*)', 'PowerShell(git clean *)', 'Bash(git checkout --:*)'];
const RETIRED_ALLOW_RULES = ['Bash(fd:*)', 'Bash(git diff:*)', 'Bash(rg:*)'];
const CLEAN_DENY_RULE = 'Bash(git clean -*f*)';
const RETIRED_ASK_RULE = 'Bash(git push *)';
const OWN_DENY_RULE = 'Bash(my-own-tool --wipe *)';
const HARD_RESET_RULE = 'Bash(git reset --hard*)';
const RETIRED_ENV_KEY = 'BASH_DEFAULT_TIMEOUT_MS';
const RETIRED_REPO_FILE = 'skills/retired-example/SKILL.md';

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

function installClaude(layout, extraArgs = [], options = {}) {
  return runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', ...extraArgs], options);
}

test('install claude drops retired rules and env values and keeps the PC\'s own rules', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'retired-rules');
  writeJson(path.join(layout.claude, 'settings.json'), {
    permissions: { allow: [...RETIRED_ALLOW_RULES], deny: [...RETIRED_DENY_RULES, OWN_DENY_RULE], ask: [RETIRED_ASK_RULE] },
    env: { [RETIRED_ENV_KEY]: '600000' },
  });
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(layout.claude, 'settings.json'));
  const deny = settings.permissions.deny;
  for (const rule of RETIRED_DENY_RULES) assert.ok(!deny.includes(rule), `${rule} should be gone`);
  for (const rule of RETIRED_ALLOW_RULES) assert.ok(!settings.permissions.allow.includes(rule), `${rule} should be gone`);
  assert.ok(deny.includes(CLEAN_DENY_RULE), `${CLEAN_DENY_RULE} should be present`);
  assert.ok(deny.includes(OWN_DENY_RULE), 'the PC\'s own deny rule should stay');
  assert.ok(deny.includes(HARD_RESET_RULE), `${HARD_RESET_RULE} should be present`);
  assert.ok(!(settings.permissions.ask || []).includes(RETIRED_ASK_RULE), `${RETIRED_ASK_RULE} should be gone`);
  assert.ok(!Object.prototype.hasOwnProperty.call(settings.env || {}, RETIRED_ENV_KEY), `${RETIRED_ENV_KEY} should be gone`);
  const backups = fs.readdirSync(layout.claude).filter(name => name.startsWith('settings.json.bak-'));
  assert.equal(backups.length, 1, 'the PC\'s settings.json is backed up before the merge');
});

test('install claude moves an unchanged file the repo no longer has to a .bak-* copy', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'retired-file');
  // a first run of its own writes repo-files.json, so this test does not depend on another one
  const first = installClaude(layout);
  assert.equal(first.status, 0, first.output);
  const manifestPath = path.join(layout.claude, 'repo-files.json');
  assert.ok(fs.existsSync(manifestPath), 'the first run should have written repo-files.json');
  const retiredPath = path.join(layout.claude, ...RETIRED_REPO_FILE.split('/'));
  const content = '---\nname: retired-example\ndescription: "gone from the repo"\n---\n';
  fs.mkdirSync(path.dirname(retiredPath), { recursive: true });
  fs.writeFileSync(retiredPath, content);
  const manifest = readJson(manifestPath);
  // the manifest is keyed by the Windows relative path and stores Get-FileHash's upper-case SHA256
  manifest[RETIRED_REPO_FILE.split('/').join('\\')] = crypto.createHash('sha256').update(content).digest('hex').toUpperCase();
  writeJson(manifestPath, manifest);
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(retiredPath), 'the retired file should be moved away');
  const backups = fs.readdirSync(path.dirname(retiredPath)).filter(name => name.startsWith('SKILL.md.bak-'));
  assert.equal(backups.length, 1, result.output);
});

function hookCommands(entries) {
  return (entries || []).flatMap(entry => entry.hooks.map(handler => handler.command));
}

test('install claude keeps the PC\'s own keys, env and hooks, drops its own retired hooks, and a second run changes nothing',
  { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, 'merge');
    const ownHookDir = `${layout.claude.replace(/\\/g, '/')}/hooks/cc`;
    const userHook = command => ({ hooks: [{ type: 'command', command }] });
    writeJson(path.join(layout.claude, 'settings.json'), {
      myOwnKey: 'kept',
      env: { MY_OWN_ENV: 'kept' },
      hooks: {
        PreToolUse: [{ matcher: 'MyTool', ...userHook('node "C:/mine/my-hook.js"') }, { matcher: 'Bash', ...userHook(`node "${ownHookDir}/old-pre-bash.js"`) },
          // a hooks/cc/ folder of the PC's own, outside the config dir: not the repo's
          { matcher: 'Write', ...userHook('node "C:/mine/hooks/cc/my-guard.js"') },
          // one entry holding the PC's own handler and a repo one: the PC's handler must stay
          { matcher: 'Edit', hooks: [...userHook('node "C:/mine/mixed.js"').hooks, ...userHook(`node "${ownHookDir}/old-pre-edit.js"`).hooks] }],
        Notification: [userHook('node "C:/mine/notify.js"'), userHook(`node "${ownHookDir}/retired.js"`),
          { hooks: [...userHook('node "C:/mine/notify-mixed.js"').hooks, ...userHook(`node "${ownHookDir}/retired.js"`).hooks] }],
        PreCompact: [userHook(`node "${ownHookDir}/retired.js"`)],
      },
    });
    const first = installClaude(layout);
    assert.equal(first.status, 0, first.output);
    const settings = readJson(path.join(layout.claude, 'settings.json'));
    assert.equal(settings.myOwnKey, 'kept');
    assert.equal(settings.env.MY_OWN_ENV, 'kept');
    const preToolUse = hookCommands(settings.hooks.PreToolUse);
    assert.ok(preToolUse.includes('node "C:/mine/my-hook.js"'), first.output);
    assert.ok(preToolUse.includes('node "C:/mine/hooks/cc/my-guard.js"'), 'a hooks/cc/ handler outside the config dir is the PC\'s own');
    assert.ok(preToolUse.some(command => command.endsWith('/hooks/cc/pre-bash.js"')), 'the repo\'s own pre-bash hook should be there');
    assert.ok(!preToolUse.some(command => command.includes('old-pre-bash.js')), 'the earlier copy of the repo hook should be gone');
    assert.ok(preToolUse.includes('node "C:/mine/mixed.js"'), 'the PC\'s handler in a mixed entry should stay');
    assert.ok(!preToolUse.some(command => command.includes('old-pre-edit.js')), 'the repo handler in a mixed entry should be gone');
    assert.deepEqual(hookCommands(settings.hooks.Notification), ['node "C:/mine/notify.js"', 'node "C:/mine/notify-mixed.js"']);
    assert.ok(!Object.prototype.hasOwnProperty.call(settings.hooks, 'PreCompact'), 'an event left with no hooks should be gone');

    const before = installedHashes(layout);
    const second = installClaude(layout);
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, /unchanged: settings\.json/);
    assert.match(second.output, /summary \(claude\): 0 created, 0 replaced/);
    assert.deepEqual(installedHashes(layout), before, 'a second run must not change or add a file');
  });

// The repo wins each inner key it defines; the PC's other inner keys stay. A marketplace only a plugin nobody chose
// needs is neither added nor kept from an earlier run; a deprecated key an earlier run wrote goes.
test('install claude merges nested settings key by key, adds only the marketplaces chosen plugins need, drops includeCoAuthoredBy',
  { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, 'nested');
    const ownMarketplace = { source: { source: 'github', repo: 'me/my-plugins' } };
    writeJson(path.join(layout.claude, 'settings.json'), {
      extraKnownMarketplaces: { 'my-plugins': ownMarketplace, 'superpowers-dev': { source: { source: 'git', url: 'https://example.invalid/x.git' } } },
      modelSettings: { 'my-model': { autoCompactWindow: 1 }, 'claude-opus-5-5': { myKey: 'kept', autoCompactWindow: 1 } },
      attribution: { myKey: 'kept', commit: 'old' },
      includeCoAuthoredBy: false,
    });
    const result = installClaude(layout);
    assert.equal(result.status, 0, result.output);
    const settings = readJson(path.join(layout.claude, 'settings.json'));
    assert.deepEqual(Object.keys(settings.extraKnownMarketplaces).sort(), ['claude-plugins-official', 'my-plugins']);
    assert.deepEqual(settings.extraKnownMarketplaces['my-plugins'], ownMarketplace);
    assert.deepEqual(settings.modelSettings['my-model'], { autoCompactWindow: 1 });
    assert.deepEqual(settings.modelSettings['claude-opus-5-5'], { myKey: 'kept', autoCompactWindow: 400000 });
    assert.deepEqual(settings.attribution, { myKey: 'kept', commit: '', pr: '', sessionUrl: false });
    assert.ok(!Object.prototype.hasOwnProperty.call(settings, 'includeCoAuthoredBy'), 'the deprecated key should be gone');
  });

// Merge-Setting of clients/claude/install.ps1 run on its own, with an inventory whose dropped plugin is the only one
// from its marketplace: the merge that drops the plugin drops the marketplace too, so a second merge changes nothing.
test('install claude drops the marketplace of a plugin it drops in the same run', { skip: noPwsh }, () => {
  const live = {
    enabledPlugins: { 'dropped@side-market': true, 'kept@main-market': true },
    extraKnownMarketplaces: { 'side-market': { source: { source: 'github', repo: 'x/side' } }, 'main-market': { source: { source: 'github', repo: 'x/main' } } },
  };
  const incoming = { enabledPlugins: { 'kept@main-market': true }, extraKnownMarketplaces: live.extraKnownMarketplaces };
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'claude', 'install.ps1')}'`,
    "$Inventory = [ordered]@{ plugins = @([ordered]@{ id = 'dropped@side-market' }, [ordered]@{ id = 'kept@main-market' }) }",
    "$Selection = [ordered]@{ pluginIds = @('kept@main-market') }",
    `$live = '${JSON.stringify(live)}' | ConvertFrom-Json -AsHashtable`,
    `$incoming = '${JSON.stringify(incoming)}' | ConvertFrom-Json -AsHashtable`,
    '$first = Merge-Setting $live $incoming',
    '$second = Merge-Setting $first $incoming',
    '[ordered]@{ first = $first; second = $second } | ConvertTo-Json -Depth 10 -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  const { first, second } = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(first.extraKnownMarketplaces), ['main-market'], 'the first run drops the marketplace');
  assert.deepEqual(Object.keys(first.enabledPlugins), ['kept@main-market']);
  assert.deepEqual(second, first, 'a second run changes nothing');
});

test('install claude leaves a settings.json with comments alone and reports it', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'jsonc');
  const original = '{\n  // my notes\n  "model": "opus"\n}\n';
  fs.mkdirSync(layout.claude, { recursive: true });
  fs.writeFileSync(path.join(layout.claude, 'settings.json'), original);
  const result = installClaude(layout);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: settings\.json on this PC is not plain JSON/);
  assert.equal(fs.readFileSync(path.join(layout.claude, 'settings.json'), 'utf8'), original);
});

// A rendered tree with only the files the Claude steps read (no plugins.json) and a settings.meta.json naming the
// given secret env keys.
function newMinimalTree(name, secretEnvKeys = []) {
  return writeTree(path.join(scratchRoot, name), {
    'settings.json': '{ "env": { "CI": "true" } }\n',
    'settings.meta.json': `${JSON.stringify({ secretEnvKeys })}\n`,
  });
}

test('install claude runs from a tree without plugins.json', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'no-plugins');
  const result = installClaude(layout, ['-TreeDir', newMinimalTree('no-plugins-tree')]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /summary \(claude\): /);
});

test('install claude keeps a date-like text of the PC\'s settings.json byte for byte', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'date-text');
  // two offsets, so at least one differs from the time zone of the PC that runs the test
  const dates = { lastSeen: '2026-11-17T10:00:00.123456+05:00', lastSeenWest: '2026-11-17T10:00:00.123456-07:00' };
  writeJson(path.join(layout.claude, 'settings.json'), { ...dates, env: { OWN: 'x' } });
  const result = installClaude(layout, ['-TreeDir', newMinimalTree('date-tree')]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /merged: settings\.json/);
  const text = fs.readFileSync(path.join(layout.claude, 'settings.json'), 'utf8');
  for (const [key, value] of Object.entries(dates)) assert.ok(text.includes(`"${key}": "${value}"`), `${key} changed: ${text}`);
});

test('install claude asks only for the secret env values this PC has not set, and never prints a value', { skip: noPwsh }, () => {
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  const setKey = `OCP_TEST_SET_${suffix}`;
  const missingKey = `OCP_TEST_MISSING_${suffix}`;
  const secretValue = `value-${suffix}`;
  const tree = newMinimalTree('secret-tree', [setKey, missingKey]);
  const layout = newHome(scratchRoot, 'secret');
  writeJson(path.join(layout.claude, 'settings.json'), { env: { [setKey]: secretValue } });
  // the second run leaves settings.json unchanged and must still name the missing key
  for (const run of ['first', 'second']) {
    const result = installClaude(layout, ['-TreeDir', tree]);
    assert.equal(result.status, 0, `${run}: ${result.output}`);
    assert.match(result.output, new RegExp(`set the env value "${missingKey}"`), `${run}: ${result.output}`);
    assert.doesNotMatch(result.output, new RegExp(`set the env value "${setKey}"`), `${run}: ${result.output}`);
    assert.ok(!result.output.includes(secretValue), `${run}: a secret value was printed`);
  }
});

test('install claude writes the PC values into settings.json env and only the chosen plugins', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'pc-values');
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  const settings = readJson(path.join(layout.claude, 'settings.json'));
  assert.match(settings.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS, /^\d+$/);
  assert.match(settings.env.CLAUDE_CODE_GIT_BASH_PATH || '', /bash\.exe$/i);
  for (const command of hookCommands(settings.hooks.PreToolUse)) assert.ok(!command.includes('<CFG>'), command);
  const essentialOnly = Object.keys(settings.enabledPlugins || {});
  assert.ok(!essentialOnly.includes('superpowers@claude-plugins-official'), 'an optional plugin nobody chose stays out');
});

function sortedEntries(directory) {
  return fs.existsSync(directory) ? fs.readdirSync(directory).sort() : [];
}

// Isolation the other way round: a Claude-only run touches no OpenCode folder, only Claude's config dir, its temp
// folder, selection.json, clients.json, sync-state.json and its own staging (removed at the end). pwsh keeps its
// start-up cache under LOCALAPPDATA.
test('install claude alone writes only Claude\'s folders, selection.json, clients.json and sync-state.json, nothing of OpenCode', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'claude-only');
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  assert.ok(!fs.existsSync(layout.opencode), 'the OpenCode config dir must not exist');
  assert.deepEqual(sortedEntries(layout.home), ['.claude', 'AppData', 'fake-bin', 'tmp']);
  assert.deepEqual(sortedEntries(layout.localAppData).filter(name => name !== 'Microsoft'), ['OptimizeAgentsForPc']);
  assert.deepEqual(sortedEntries(path.dirname(layout.selection)), ['clients.json', 'selection.json', 'sync-state.json']);
  // the repo's settings.json as installed, so a later sync tells a pull from this PC's own change
  const recorded = readJson(path.join(path.dirname(layout.selection), 'sync-state.json'));
  assert.match(recorded[path.join(REPO_DIR, 'clients', 'claude', 'files', 'settings.json').toLowerCase()] || '', /^[0-9A-F]{64}$/);
  assert.deepEqual(sortedEntries(layout.temp), ['claude'], 'only Claude\'s temp folder; the staging folder is gone');
  assert.deepEqual(sortedEntries(path.join(layout.temp, 'claude')), ['browser-profiles']);
});

// The other clients' folders that already exist (config dirs, the Codex skills folder, temp folders) keep every file
// as it was.
test('install claude leaves the other clients\' existing folders as they were', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'others-present');
  const otherFolders = [layout.opencode, layout.copilot, layout.codex, layout.agentsSkills,
    ...['opencode', 'copilot', 'codex'].map(name => path.join(layout.temp, name))];
  for (const folder of otherFolders) {
    writeTree(folder, { 'settings.json': '{ "mine": true }\n', 'hooks/cc/pre-bash.js': '// theirs\n', 'skills/x/SKILL.md': 'theirs\n' });
  }
  const before = otherFolders.map(folder => fileHashes(folder));
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(otherFolders.map(folder => fileHashes(folder)), before);
});

// A real plugin install would change the user's real Claude Code: the test flag refuses it (the fake claude lists
// no plugins, so the step would install the essential ones).
test('with AGENTS_INSTALL_TEST=1 a real plugin step is refused', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'guard-plugins');
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', '-SkipToolkit', '-SkipApp'], { keepSteps: true });
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /AGENTS_INSTALL_TEST=1: the plugin step installs programs on this PC/);
  assert.doesNotMatch(result.output, /done: install /);
});

// The plugin step (skipped by the other tests) must find its shared helpers. -DryRun writes nothing; the fake
// `claude` first on PATH answers the list calls with empty JSON.
test('install claude: the plugin step runs (dry run, fake claude)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'plugin-dry-run');
  const result = runInstall(layout, ['-Clients', 'claude', '-Set', 'Essentials', '-SkipToolkit', '-DryRun'], { keepSteps: true });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /--- plugins/);
  assert.match(result.output, /dry-run: claude plugin install feature-dev@claude-plugins-official/);
  assert.match(result.output, /dry-run: claude plugin marketplace add anthropics\/claude-plugins-official/);
  assert.doesNotMatch(result.output, /marketplace add \S*superpowers/, 'no chosen plugin comes from superpowers-dev');
  assert.doesNotMatch(result.output, /not recognized/);
  assert.ok(!fs.existsSync(layout.claude), 'a dry run writes nothing');
});

test('install claude shows a kept permissions.ask rule as a note on every run, never as a manual step (I5-04)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'kept-ask-rule');
  const ownAskRule = 'Bash(foo *)';
  writeJson(path.join(layout.claude, 'settings.json'), { permissions: { ask: [ownAskRule] } });
  for (const run of [1, 2]) {
    const result = installClaude(layout);
    assert.equal(result.status, 0, `run ${run}: ${result.output}`);
    assert.match(result.output, /note: settings\.json permissions\.ask still has "Bash\(foo \*\)"/, `run ${run}`);
    assert.ok(!/^- .*permissions\.ask still has/m.test(result.output), `run ${run}: no manual step`);
    assert.ok(readJson(path.join(layout.claude, 'settings.json')).permissions.ask.includes(ownAskRule), 'the rule stays');
  }
});

test('install claude -SkipPlugins records the repo files as installed except plugins.json', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'skip-plugins-record');
  const result = installClaude(layout);
  assert.equal(result.status, 0, result.output);
  const recorded = readJson(path.join(path.dirname(layout.selection), 'sync-state.json'));
  const filesFolder = path.join(REPO_DIR, 'clients', 'claude', 'files');
  assert.ok(recorded[path.join(filesFolder, 'settings.json').toLowerCase()], 'settings.json is recorded');
  assert.ok(!(path.join(filesFolder, 'plugins.json').toLowerCase() in recorded), 'plugins.json was not applied, so it is not recorded');
});

// Install-Plugin run on its own with a fake `claude` function: a marketplace whose address holds a token (named in
// settings.meta.json secretPluginKeys) is a manual step and its plugins wait; the other marketplace is added.
test('install claude names a private marketplace as a manual step and skips its plugins', { skip: noPwsh }, () => {
  const treeDir = writeTree(path.join(scratchRoot, 'private-marketplace-tree'), {
    'plugins.json': JSON.stringify({ marketplaces: [{ name: 'market', source: 'github', repo: 'owner/market' }], plugins: [] }),
    'settings.meta.json': JSON.stringify({ secretPluginKeys: ['marketplaces.private.url'] }),
  });
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'claude', 'install.ps1')}'`,
    'function claude {}',
    'function Invoke-ClaudeJson { @() }',
    '$DryRun = $true',
    `$ClientTree = '${treeDir}'`,
    "$Inventory = [ordered]@{ plugins = @([ordered]@{ id = 'tool@private' }, [ordered]@{ id = 'other@market' }) }",
    "$Selection = [ordered]@{ pluginIds = @('tool@private', 'other@market') }",
    '$ManualSteps = [System.Collections.Generic.List[string]]::new()',
    '$Issues = [System.Collections.Generic.List[string]]::new()',
    '$script:InstalledPluginList = @()',
    '$lines = @(Install-Plugin)',
    '[ordered]@{ lines = $lines; steps = @($ManualSteps) } | ConvertTo-Json -Depth 5 -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  const { lines, steps } = JSON.parse(result.stdout);
  assert.deepEqual(steps.map(step => step.replace(/ \(.*$/, '')), ['add marketplace private by hand']);
  assert.ok(lines.includes('dry-run: claude plugin install other@market --scope user --json'), lines.join('\n'));
  assert.ok(!lines.some(line => line.includes('tool@private')), 'a plugin of the private marketplace waits');
});

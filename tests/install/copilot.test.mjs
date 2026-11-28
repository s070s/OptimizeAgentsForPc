// install.ps1 -Clients copilot against scratch homes (COPILOT_HOME points into the scratch home): the tree, the
// settings.json and mcp-config.json merges, the hook file, a pre-filled Copilot set-up whose own files stay, the
// second-run no-op and the dry run. The real ~/.copilot is never read or written.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PWSH_ARGS, REPO_DIR, SCRIPT_TIMEOUT_MS, fileHashes, installedHashes, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, writeJson, writeTree } from './helpers.mjs';

const ADAPTER_RELATIVE = 'hooks/copilot-adapter.mjs';
// The PC's own Copilot files that the install must leave alone, byte for byte.
const OWN_FILES = {
  'config.json': '// Copilot CLI state\n{ "trustedFolders": ["C:/work"], }\n',
  'copilot-instructions.md': 'my own instructions\n',
  'hooks/my-hooks.json': '{"version":1,"hooks":{"PreToolUse":[{"type":"command","bash":"echo mine"}]}}\n',
  'instructions/mine.instructions.md': '---\napplyTo: "**"\n---\nmine\n',
  'skills/my-own/SKILL.md': 'my own skill\n',
};

let scratchRoot;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

function installCopilot(layout, extraArgs = []) {
  return runInstall(layout, ['-Clients', 'copilot', '-Set', 'Essentials', ...extraArgs]);
}

const sortedEntries = directory => fs.readdirSync(directory).sort();
const copilotFile = (layout, relative) => path.join(layout.copilot, ...relative.split('/'));

test('install copilot installs the tree, the merged settings.json and mcp-config.json, the hook file and the per-PC files', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'fresh');
  const result = installCopilot(layout);
  assert.equal(result.status, 0, result.output);
  // Z12-04: no subagent has a model on a fresh PC, so the steps name all three
  assert.match(result.output, /set a model for the subagents searcher, implementer, reviewer /);
  for (const relative of ['instructions/optimize-agents.instructions.md', 'instructions/tests.instructions.md', 'agents/reviewer.agent.md',
    ADAPTER_RELATIVE, 'hooks/cc/pre-bash.js', 'hooks/cc/client.json', 'hooks/cc/shell-policy.json', 'hooks/optimize-agents.json',
    'skills/finish-checklist/SKILL.md', 'scripts/heavy.mjs', 'scripts/workflow.mjs', 'rules/machine.md', 'pc-profile.json', 'repo-files.json',
    'settings.json', 'mcp-config.json']) {
    assert.ok(fs.existsSync(copilotFile(layout, relative)), relative);
  }
  for (const absent of ['copilot.meta.json', 'optimize-agents.hooks.json', '.rendered', 'config.json', 'copilot-instructions.md']) {
    assert.ok(!fs.existsSync(copilotFile(layout, absent)), absent);
  }
  const hooks = readJson(copilotFile(layout, 'hooks/optimize-agents.json'));
  assert.equal(hooks.version, 1);
  const adapterPath = `${layout.copilot.replace(/\\/g, '/')}/${ADAPTER_RELATIVE}`;
  // the node executable's full path, filled at install time: Copilot does not depend on the PATH it inherits
  const nodePath = hooks.hooks.PreToolUse[0].exec;
  assert.ok(path.isAbsolute(nodePath) && !nodePath.includes('\\') && fs.statSync(nodePath).isFile(), nodePath);
  assert.match(path.basename(nodePath), /^node(\.exe)?$/i);
  for (const [eventName, entries] of Object.entries(hooks.hooks)) {
    assert.deepEqual([entries[0].exec, entries[0].args[0]], [nodePath, adapterPath], eventName);
  }
  assert.deepEqual(Object.keys(hooks.hooks), ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'permissionRequest', 'PostToolUse', 'preCompact', 'Stop', 'sessionEnd']);
  const settings = readJson(copilotFile(layout, 'settings.json'));
  assert.equal(settings.includeCoAuthoredBy, false);
  assert.deepEqual(settings.ignoredSkillsLocations, ['~/.agents/skills']);
  assert.equal(settings.subagents.agents.reviewer.effortLevel, 'high');
  assert.deepEqual(settings.disabledMcpServers, ['playwright'], 'the inventory server starts disabled');
  assert.deepEqual(Object.keys(readJson(copilotFile(layout, 'mcp-config.json')).mcpServers), ['playwright'], 'only the essential MCP server');
  assert.match(result.output, /sign in: `copilot`, then `\/login`/);
  assert.match(fs.readFileSync(copilotFile(layout, 'rules/machine.md'), 'utf8'), /^# This PC$/m);
  // isolation: only Copilot's own folders, its temp folder and selection.json
  assert.deepEqual(sortedEntries(layout.home), ['.copilot', 'AppData', 'fake-bin', 'tmp']);
  assert.deepEqual(sortedEntries(layout.temp), ['copilot'], 'only Copilot\'s temp folder; the staging folder is gone');
  assert.deepEqual(sortedEntries(path.join(layout.temp, 'copilot')), ['browser-profiles']);
});

test('install copilot alone leaves no other client\'s config dir, skills folder or temp folder in the scratch home', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'alone');
  const result = installCopilot(layout);
  assert.equal(result.status, 0, result.output);
  for (const foreign of [layout.claude, layout.opencode, layout.codex, layout.agentsSkills, path.join(layout.home, '.config')]) {
    assert.ok(!fs.existsSync(foreign), `${foreign} must not exist`);
  }
  for (const otherTempName of ['claude', 'opencode', 'codex']) {
    assert.ok(!fs.existsSync(path.join(layout.temp, otherTempName)), `${otherTempName} temp folder must not exist`);
  }
});

// A fake token, built from parts so no file holds a token-shaped literal.
const FAKE_TOKEN = `ghp${'_'}${'c'.repeat(36)}`;

test('install copilot keeps the live headers, env and extra keys of a server the repo also defines, and the repo wins command, args and type', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'server-secrets');
  writeJson(copilotFile(layout, 'mcp-config.json'), {
    mcpServers: {
      playwright: { type: 'stdio', command: 'old-cmd', args: ['old'], tools: ['*'], timeout: 5, env: { MY_API_KEY: FAKE_TOKEN, LEVEL: 'debug' }, headers: { Authorization: `Bearer ${FAKE_TOKEN}` } },
    },
  });
  const result = installCopilot(layout);
  assert.equal(result.status, 0, result.output);
  const server = readJson(copilotFile(layout, 'mcp-config.json')).mcpServers.playwright;
  assert.deepEqual(server.env, { MY_API_KEY: FAKE_TOKEN, LEVEL: 'debug' });
  assert.deepEqual(server.headers, { Authorization: `Bearer ${FAKE_TOKEN}` });
  assert.equal(server.timeout, 5);
  assert.equal(server.type, 'local');
  assert.equal(server.command, 'npx');
  assert.deepEqual(server.args, ['-y', '@playwright/mcp@0.0.84', '--headless', '--isolated']);
});

// A Copilot set-up that already has the PC's own settings, MCP servers, hooks, instructions and CLI state.
function writePrefilledCopilot(layout) {
  writeJson(copilotFile(layout, 'settings.json'), {
    myOwnKey: 'kept',
    model: 'some-model',
    includeCoAuthoredBy: true,
    ignoredSkillsLocations: ['C:/mine/skills'],
    disabledMcpServers: ['my-server'],
    subagents: { maxConcurrency: 2, agents: { reviewer: { model: 'big-model', effortLevel: 'low' } } },
  });
  writeJson(copilotFile(layout, 'mcp-config.json'), {
    mcpServers: {
      'my-server': { type: 'local', command: 'my-server', tools: ['*'] },
      'microsoft-docs': { type: 'http', url: 'https://old.example', tools: ['*'] },
    },
  });
  for (const [relative, text] of Object.entries(OWN_FILES)) {
    fs.mkdirSync(path.dirname(copilotFile(layout, relative)), { recursive: true });
    fs.writeFileSync(copilotFile(layout, relative), text);
  }
}

test('install copilot over an existing set-up: the dry run changes nothing, the real run keeps the PC\'s own keys and files and backs up what it merges, a second run changes nothing',
  { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, 'prefilled');
    writePrefilledCopilot(layout);
    const original = installedHashes(layout);

    const dryRun = installCopilot(layout, ['-DryRun']);
    assert.equal(dryRun.status, 0, dryRun.output);
    assert.match(dryRun.output, /would merge \(live file differs\): settings\.json/);
    assert.match(dryRun.output, /would merge \(live file differs\): mcp-config\.json/);
    assert.match(dryRun.output, /would create: hooks\/optimize-agents\.json/);
    assert.deepEqual(installedHashes(layout), original, 'a dry run changes nothing');

    const first = installCopilot(layout);
    assert.equal(first.status, 0, first.output);
    // the PC's reviewer model is kept, so only the other two subagents are named
    assert.match(first.output, /set a model for the subagents searcher, implementer [(]/);
    const settings = readJson(copilotFile(layout, 'settings.json'));
    assert.equal(settings.myOwnKey, 'kept');
    assert.equal(settings.model, 'some-model', 'the PC\'s model stays');
    assert.equal(settings.includeCoAuthoredBy, false, 'the repo defines includeCoAuthoredBy');
    assert.deepEqual(settings.ignoredSkillsLocations, ['C:/mine/skills', '~/.agents/skills']);
    assert.deepEqual(settings.disabledMcpServers, ['my-server', 'playwright']);
    assert.deepEqual(settings.subagents, { maxConcurrency: 2, agents: {
      reviewer: { model: 'big-model', effortLevel: 'high' }, searcher: { effortLevel: 'low' }, implementer: { effortLevel: 'medium' },
    } });
    const servers = readJson(copilotFile(layout, 'mcp-config.json')).mcpServers;
    assert.deepEqual(Object.keys(servers), ['my-server', 'playwright'], 'the unchosen inventory server goes, the PC\'s own stays');
    assert.deepEqual(servers['my-server'], { type: 'local', command: 'my-server', tools: ['*'] });
    for (const [relative, text] of Object.entries(OWN_FILES)) assert.equal(fs.readFileSync(copilotFile(layout, relative), 'utf8'), text, relative);
    for (const name of ['settings.json', 'mcp-config.json']) {
      assert.equal(fs.readdirSync(layout.copilot).filter(entry => entry.startsWith(`${name}.bak-`)).length, 1, `${name} is backed up before the merge`);
    }

    const afterFirst = installedHashes(layout);
    const second = installCopilot(layout);
    assert.equal(second.status, 0, second.output);
    assert.match(second.output, /unchanged: settings\.json/);
    assert.match(second.output, /unchanged: mcp-config\.json/);
    assert.match(second.output, /summary \(copilot\): 0 created, 0 replaced/);
    assert.deepEqual(installedHashes(layout), afterFirst, 'a second run must not change or add a file');

    // the PC turns playwright on (copilot mcp enable): a later run leaves that choice alone
    writeJson(copilotFile(layout, 'settings.json'), { ...readJson(copilotFile(layout, 'settings.json')), disabledMcpServers: ['my-server'] });
    const third = installCopilot(layout);
    assert.equal(third.status, 0, third.output);
    assert.deepEqual(readJson(copilotFile(layout, 'settings.json')).disabledMcpServers, ['my-server']);
  });

test('install copilot with an optional MCP server chosen adds it disabled; dropping the choice removes it from both files', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'optional-mcp');
  const chosen = runInstall(layout, ['-Clients', 'copilot', '-Set', 'Pick', '-Optional', 'microsoft-docs']);
  assert.equal(chosen.status, 0, chosen.output);
  assert.deepEqual(Object.keys(readJson(copilotFile(layout, 'mcp-config.json')).mcpServers), ['playwright', 'microsoft-docs']);
  assert.deepEqual(readJson(copilotFile(layout, 'settings.json')).disabledMcpServers, ['playwright', 'microsoft-docs']);
  const dropped = installCopilot(layout);
  assert.equal(dropped.status, 0, dropped.output);
  assert.deepEqual(Object.keys(readJson(copilotFile(layout, 'mcp-config.json')).mcpServers), ['playwright']);
  assert.deepEqual(readJson(copilotFile(layout, 'settings.json')).disabledMcpServers, ['playwright']);
});

test('install copilot reports settings that keep Copilot from running the repo\'s hooks and leaves them as they are', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'hooks-disabled');
  writeJson(copilotFile(layout, 'settings.json'), { disableAllHooks: true, disabledHooks: ['sha256:abc'] });
  const result = installCopilot(layout);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: settings\.json has "disableAllHooks": true, so Copilot runs no hook/);
  assert.match(result.output, /note: settings\.json lists 1 hook\(s\) in "disabledHooks"/);
  const settings = readJson(copilotFile(layout, 'settings.json'));
  assert.equal(settings.disableAllHooks, true);
  assert.deepEqual(settings.disabledHooks, ['sha256:abc']);
});

test('install copilot only notes a disabledHooks list (its keys may be the PC\'s own hooks) and still succeeds', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'hooks-some-disabled');
  writeJson(copilotFile(layout, 'settings.json'), { disabledHooks: ['sha256:abc'] });
  const result = installCopilot(layout);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /note: settings\.json lists 1 hook\(s\) in "disabledHooks"/);
  assert.doesNotMatch(result.output, /issue: settings\.json lists/);
});

test('install copilot reports a settings.json that is not plain JSON and leaves it alone', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'jsonc-settings');
  const text = '{\n  // mine\n  "model": "x",\n}\n';
  fs.mkdirSync(layout.copilot, { recursive: true });
  fs.writeFileSync(copilotFile(layout, 'settings.json'), text);
  const result = installCopilot(layout);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /issue: settings\.json on this PC is not plain JSON/);
  assert.equal(fs.readFileSync(copilotFile(layout, 'settings.json'), 'utf8'), text);
  assert.deepEqual(Object.keys(fileHashes(layout.copilot)).filter(name => name.startsWith('settings.json.bak-')), []);
});

function installWithMiseNode(layout, versionedFolder) {
  const pathValue = `${versionedFolder};${layout.bin};${process.env.PATH || process.env.Path || ''}`;
  return runInstall(layout, ['-Clients', 'copilot', '-Set', 'Essentials'], { extraEnv: { PATH: pathValue } });
}

test('install copilot writes the major-version alias of a mise node path into the hooks (I5-01)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'mise-node-alias');
  const nodeFolder = path.join(layout.home, 'mise', 'installs', 'node');
  const versionedFolder = path.join(nodeFolder, '24.22.3');
  fs.mkdirSync(versionedFolder, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(versionedFolder, 'node.exe'));
  fs.symlinkSync(versionedFolder, path.join(nodeFolder, '24'), 'junction');
  const result = installWithMiseNode(layout, versionedFolder);
  assert.equal(result.status, 0, result.output);
  const hooks = readJson(copilotFile(layout, 'hooks/optimize-agents.json'));
  assert.equal(hooks.hooks.PreToolUse[0].exec.toLowerCase(), path.join(nodeFolder, '24', 'node.exe').replace(/\\/g, '/').toLowerCase());
});

test('install copilot keeps the versioned mise node path when no alias folder holds the same node.exe (I5-01)', { skip: noPwsh }, () => {
  const layout = newHome(scratchRoot, 'mise-node-no-alias');
  const versionedFolder = path.join(layout.home, 'mise', 'installs', 'node', '24.22.3');
  fs.mkdirSync(versionedFolder, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(versionedFolder, 'node.exe'));
  const result = installWithMiseNode(layout, versionedFolder);
  assert.equal(result.status, 0, result.output);
  const hooks = readJson(copilotFile(layout, 'hooks/optimize-agents.json'));
  assert.equal(hooks.hooks.PreToolUse[0].exec.toLowerCase(), path.join(versionedFolder, 'node.exe').replace(/\\/g, '/').toLowerCase());
});

// Merge-CopilotServer and Test-ConfigPathSet of clients/copilot/install.ps1 run on their own: an args list sync took
// a key out of (copilot.meta.json lists its positions) stays the PC's own, and a list path counts as set.
test('install copilot keeps the PC\'s args list with its own key, and finds list paths in the secret steps', { skip: noPwsh }, () => {
  const treeDir = writeTree(path.join(scratchRoot, 'args-tree'), {
    'copilot.meta.json': JSON.stringify({ secretConfigKeys: ['mcpServers.ctx.args.2', 'mcpServers.ctx.args.3'] }),
  });
  const own = { type: 'local', command: 'npx', args: ['-y', 'pkg', '--api-key', 'KEYVALUE', '--headless'] };
  const repo = { type: 'local', command: 'npx', args: ['-y', 'pkg', '--headless'] };
  const changedInRepo = { type: 'local', command: 'npx', args: ['-y', 'newer-pkg', '--headless'] };
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    `$ClientTree = '${treeDir}'`,
    `$own = '${JSON.stringify(own)}' | ConvertFrom-Json -AsHashtable`,
    `$repo = '${JSON.stringify(repo)}' | ConvertFrom-Json -AsHashtable`,
    `$changedInRepo = '${JSON.stringify(changedInRepo)}' | ConvertFrom-Json -AsHashtable`,
    '[ordered]@{',
    "  kept = (Merge-CopilotServer 'ctx' $own $repo)['args']",
    "  replaced = (Merge-CopilotServer 'ctx' $own $changedInRepo)['args']",
    "  fresh = (Merge-CopilotServer 'ctx' $null $repo)['args']",
    "  keySet = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = $own } }) 'mcpServers.ctx.args.3'",
    "  keyMissing = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = $repo } }) 'mcpServers.ctx.args.3'",
    '} | ConvertTo-Json -Depth 5 -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  const merged = JSON.parse(result.stdout);
  assert.deepEqual(merged.kept, own.args, 'the PC keeps its key');
  assert.deepEqual(merged.replaced, changedInRepo.args, 'a list the repo changed wins');
  assert.deepEqual(merged.fresh, repo.args);
  assert.equal(merged.keySet, true);
  assert.equal(merged.keyMissing, false);
});

// The meta names the flag of a secret list item (secretListFlags): install finds the PC's key by it, so an index that
// went stale (the repo list changed order since sync recorded it) neither drops the key nor hides the step.
test('install copilot finds the PC\'s key by its recorded flag when the index is stale', { skip: noPwsh }, () => {
  const flagged = writeTree(path.join(scratchRoot, 'flag-tree'), {
    'copilot.meta.json': JSON.stringify({
      secretConfigKeys: ['mcpServers.ctx.args.2', 'mcpServers.ctx.args.3'],
      secretListFlags: { 'mcpServers.ctx.args.2': '--api-key', 'mcpServers.ctx.args.3': '--api-key' },
    }),
  });
  const own = { type: 'local', args: ['-y', 'pkg', '--headless', '--api-key', 'KEYVALUE'] };
  const repo = { type: 'local', args: ['-y', 'pkg', '--headless'] };
  const withoutKey = { type: 'local', args: ['-y', 'pkg', '--headless', '--extra'] };
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    `$ClientTree = '${flagged}'`,
    `$own = '${JSON.stringify(own)}' | ConvertFrom-Json -AsHashtable`,
    `$repo = '${JSON.stringify(repo)}' | ConvertFrom-Json -AsHashtable`,
    `$withoutKey = '${JSON.stringify(withoutKey)}' | ConvertFrom-Json -AsHashtable`,
    "$meta = Read-JsonFile (Join-Path $ClientTree 'copilot.meta.json')",
    "$flag = Get-SecretListFlag $meta 'mcpServers.ctx.args.2'",
    '[ordered]@{',
    "  kept = (Merge-CopilotServer 'ctx' $own $repo)['args']",
    "  flag = $flag",
    "  keySet = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = $own } }) 'mcpServers.ctx.args.2' $flag",
    "  keyMissing = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = $withoutKey } }) 'mcpServers.ctx.args.2' $flag",
    "  oldMetaIndexOnly = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = $withoutKey } }) 'mcpServers.ctx.args.2'",
    '} | ConvertTo-Json -Depth 5 -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  const found = JSON.parse(result.stdout);
  assert.deepEqual(found.kept, own.args, 'the PC keeps its key although the recorded indexes now hold other items');
  assert.equal(found.flag, '--api-key');
  assert.equal(found.keySet, true);
  assert.equal(found.keyMissing, false, 'no key after the flag: the step prints');
  assert.equal(found.oldMetaIndexOnly, true, 'a meta without a flag reads the index alone (as before)');
});

// A reference ({env:}) value counts as the PC's own key only when the repo copy does not hold that same pair.
test('install copilot counts a flag as set only with a real value after it (not a reference, a flag or an empty =)', { skip: noPwsh }, () => {
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    "function Test-Args($Arguments) { Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = [ordered]@{ args = $Arguments } } }) 'mcpServers.ctx.args.5' '--header' }",
    "$both = @('--header', 'Accept:{env:A}', '--header', 'X-Api-Key: SECRET')",
    "$positions = @(Find-SecretFlagPosition $both '--header')",
    '[ordered]@{',
    "  positions = $positions",
    "  referenceOnly = Test-Args @('--header', 'Accept:{env:A}')",
    "  flagThenFlag = Test-Args @('--header', '--verbose')",
    "  emptyValue = Test-Args @('--header=')",
    "  referenceValue = Test-Args @('--header={env:A}')",
    "  referenceSameInRepo = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = [ordered]@{ args = @('--header', 'Accept:{env:A}') } } }) 'mcpServers.ctx.args.5' '--header' ([ordered]@{ mcpServers = [ordered]@{ ctx = [ordered]@{ args = @('--header', 'Accept:{env:A}') } } })",
    "  realEqualsValue = Test-Args @('--header=X-Api-Key: SECRET')",
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    positions: [2, 3], referenceOnly: true, flagThenFlag: false, emptyValue: false, referenceValue: true, referenceSameInRepo: false, realEqualsValue: true,
  });
});

test('install copilot keeps the PC\'s key when a duplicate flag has a kept reference pair', { skip: noPwsh }, () => {
  const treeDir = writeTree(path.join(scratchRoot, 'dup-flag-tree'), {
    'copilot.meta.json': JSON.stringify({
      secretConfigKeys: ['mcpServers.ctx.args.2', 'mcpServers.ctx.args.3'],
      secretListFlags: { 'mcpServers.ctx.args.2': '--header', 'mcpServers.ctx.args.3': '--header' },
    }),
  });
  const own = { type: 'local', args: ['--header', 'Accept:{env:A}', '--header', 'X-Api-Key: SECRET'] };
  const repo = { type: 'local', args: ['--header', 'Accept:{env:A}'] };
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    `$ClientTree = '${treeDir}'`,
    `$own = '${JSON.stringify(own)}' | ConvertFrom-Json -AsHashtable`,
    `$repo = '${JSON.stringify(repo)}' | ConvertFrom-Json -AsHashtable`,
    "(Merge-CopilotServer 'ctx' $own $repo)['args'] | ConvertTo-Json -Compress",
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), own.args, 'the PC keeps its key');
});

test('install copilot finds a --flag=value key by its flag name, not by a longer flag', { skip: noPwsh }, () => {
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    "$set = [ordered]@{ mcpServers = [ordered]@{ ctx = [ordered]@{ args = @('-y', '--token=KEYVALUE', 'pkg') } } }",
    "$notSet = [ordered]@{ mcpServers = [ordered]@{ ctx = [ordered]@{ args = @('-y', '--tokens-per-page', 'pkg') } } }",
    '[ordered]@{',
    "  set = Test-ConfigPathSet $set 'mcpServers.ctx.args.5' '--token'",
    "  notSet = Test-ConfigPathSet $notSet 'mcpServers.ctx.args.5' '--token'",
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { set: true, notSet: false });
});

test('install copilot keeps a PC key held as an {env:} reference and counts it as set', { skip: noPwsh }, () => {
  const treeDir = writeTree(path.join(scratchRoot, 'ref-flag-tree'), {
    'copilot.meta.json': JSON.stringify({
      secretConfigKeys: ['mcpServers.ctx.args.2', 'mcpServers.ctx.args.3'],
      secretListFlags: { 'mcpServers.ctx.args.2': '--api-key', 'mcpServers.ctx.args.3': '--api-key' },
    }),
    'mcp-config.json': JSON.stringify({ mcpServers: { ctx: { type: 'local', args: ['-y', 'pkg'] } } }),
  });
  const own = { type: 'local', args: ['-y', 'pkg', '--api-key', '{env:KEY}'] };
  const repo = { type: 'local', args: ['-y', 'pkg'] };
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    `$ClientTree = '${treeDir}'`,
    `$own = '${JSON.stringify(own)}' | ConvertFrom-Json -AsHashtable`,
    `$repo = '${JSON.stringify(repo)}' | ConvertFrom-Json -AsHashtable`,
    "$repoConfig = Read-JsonFile (Join-Path $ClientTree 'mcp-config.json')",
    '[ordered]@{',
    "  kept = (Merge-CopilotServer 'ctx' $own $repo)['args']",
    "  keySet = Test-ConfigPathSet ([ordered]@{ mcpServers = [ordered]@{ ctx = $own } }) 'mcpServers.ctx.args.2' '--api-key' $repoConfig",
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { kept: own.args, keySet: true });
});

test('install copilot does not read a NAME passthrough word (flag API_KEY, no dashes) as a pair', { skip: noPwsh }, () => {
  const treeDir = writeTree(path.join(scratchRoot, 'name-flag-tree'), {
    'copilot.meta.json': JSON.stringify({
      secretConfigKeys: ['mcpServers.ctx.args.4'],
      secretListFlags: { 'mcpServers.ctx.args.4': 'API_KEY' },
    }),
  });
  const own = { type: 'local', args: ['run', '-e', 'API_KEY', 'image'] };
  const repo = { type: 'local', args: ['run', '-e', 'image'] };
  const script = [
    '$ErrorActionPreference = "Stop"',
    `. '${path.join(REPO_DIR, 'installer', 'common.ps1')}'`,
    `. '${path.join(REPO_DIR, 'clients', 'copilot', 'install.ps1')}'`,
    `$ClientTree = '${treeDir}'`,
    `$own = '${JSON.stringify(own)}' | ConvertFrom-Json -AsHashtable`,
    `$repo = '${JSON.stringify(repo)}' | ConvertFrom-Json -AsHashtable`,
    "(Merge-CopilotServer 'ctx' $own $repo)['args'] | ConvertTo-Json -Compress",
  ].join('\n');
  const result = spawnSync('pwsh', [...PWSH_ARGS, '-Command', script], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), own.args, 'the PC keeps its passthrough');
});

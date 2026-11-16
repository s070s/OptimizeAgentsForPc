// The toolkit skill (skills/fresh-pc-setup) of each client, rendered into a scratch folder: setup.ps1 -DryRun, the
// shared profile and PATH helpers, the menu count, and install.ps1's own PowerShell render of the skill, which must
// match tools/render.mjs byte for byte (ported from the toolkit tests of both legacy bootstrap test sets).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, SCRIPT_TIMEOUT_MS, fileHashes, newHome, newScratchRoot, noPwsh, quotePwsh, readJson, removeScratchRoot, runPwsh, scratchEnv } from './helpers.mjs';

const CLIENTS = ['claude', 'opencode', 'copilot', 'codex'];
const TOOLKIT = path.join('skills', 'fresh-pc-setup');

let scratchRoot;
const renders = {};

before(() => {
  scratchRoot = newScratchRoot();
  for (const client of CLIENTS) {
    const outputDir = path.join(scratchRoot, `render-${client}`);
    const result = spawnSync(process.execPath, [path.join(REPO_DIR, 'tools', 'render.mjs'), client, outputDir], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    renders[client] = path.join(outputDir, TOOLKIT);
  }
});
after(() => removeScratchRoot(scratchRoot));

function listedTools(output) {
  const line = output.split(/\r?\n/).find(text => text.startsWith('tools: '));
  return line ? line.slice('tools: '.length).split(', ') : [];
}

// Each client's config dir in the scratch home, where setup.ps1 reads pc-profile.json.
function configDirOf(layout, client) {
  const configDirs = { claude: layout.claude, opencode: layout.opencode, copilot: layout.copilot, codex: layout.codex };
  return configDirs[client];
}

for (const client of CLIENTS) {
  test(`toolkit ${client}: setup.ps1 -DryRun lists the essentials plus the chosen tools, and installs without upgrading`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `setup-${client}`);
    const configDir = configDirOf(layout, client);
    fs.mkdirSync(configDir, { recursive: true });
    const setup = path.join(renders[client], 'scripts', 'setup.ps1');
    const runSetup = (extraArgs = []) => runPwsh(['-File', setup, '-DryRun', ...extraArgs], scratchEnv(layout));
    const chosen = runSetup(['-Only', 'hyperfine']);
    assert.equal(chosen.status, 0, chosen.output);
    for (const tool of ['git', 'pwsh', 'node', 'psscriptanalyzer', 'hyperfine']) assert.ok(listedTools(chosen.output).includes(tool), chosen.output);
    assert.ok(!listedTools(chosen.output).includes('dotnet-sdk'), chosen.output);
    assert.match(chosen.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* sharkdp\.hyperfine/);
    assert.match(chosen.output, /DRY RUN: winget install -e --no-upgrade [^\r\n]* Git\.Git/);

    // without -Only: the optional tools this PC chose earlier (pc-profile.json), else the essentials only
    const essentialsOnly = runSetup();
    assert.equal(essentialsOnly.status, 0, essentialsOnly.output);
    assert.ok(!listedTools(essentialsOnly.output).includes('hyperfine'), essentialsOnly.output);
    fs.writeFileSync(path.join(configDir, 'pc-profile.json'), JSON.stringify({ selection: { chosen: ['hyperfine'], optional: ['hyperfine'] } }));
    const remembered = runSetup();
    assert.equal(remembered.status, 0, remembered.output);
    assert.ok(listedTools(remembered.output).includes('hyperfine'), remembered.output);
  });

  test(`toolkit ${client}: setup.ps1 profile lines start on a new line and use LF in a POSIX profile`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `profiles-${client}`);
    const profilePath = path.join(layout.home, '.bashrc');
    fs.writeFileSync(profilePath, 'export EXISTING=1');
    const shared = path.join(renders[client], 'scripts', 'shared.ps1');
    const command = `$ErrorActionPreference = 'Stop'; . ${quotePwsh(shared)}; `
      + `Add-FileLine -Path ${quotePwsh(profilePath)} -Line 'eval one' -NewLine "\`n"; `
      + `Add-FileLine -Path ${quotePwsh(profilePath)} -Line 'eval two' -NewLine "\`n"`;
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    assert.equal(fs.readFileSync(profilePath, 'utf8'), 'export EXISTING=1\neval one\neval two\n');
  });

  test(`toolkit ${client}: the menu counts a group's needed runtimes in its install count`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `menu-${client}`);
    const inventoryPath = path.join(renders[client], 'inventory.json');
    const command = `$ErrorActionPreference = 'Stop'; . ${quotePwsh(path.join(renders[client], 'scripts', 'inventory.ps1'))}; `
      + `$inventory = Get-Content -LiteralPath ${quotePwsh(inventoryPath)} -Raw | ConvertFrom-Json -AsHashtable -Depth 20; `
      + "foreach ($entry in (Get-MenuEntry $inventory)) { \"$($entry['name'])|$($entry['text'])\" }";
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    const securityLine = result.output.split(/\r?\n/).find(line => line.startsWith('security|'));
    const { members, total } = groupInstallCount(readJson(inventoryPath), 'security');
    assert.ok(total > members, 'the security group should need runtimes outside the group');
    assert.match(securityLine || '', new RegExp(`\\(${total} to install, ${total - members} of them needed by the group's tools\\)`), result.output);
  });

  test(`toolkit ${client}: the PATH refresh after installs keeps the session's own entries and adds the new registry ones`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `path-${client}`);
    const command = `$ErrorActionPreference = 'Stop'; . ${quotePwsh(path.join(renders[client], 'scripts', 'shared.ps1'))}; `
      + "Join-PathList -SessionPath 'C:\\session-only;C:\\both' -RegistryPath 'c:\\both\\;C:\\new-install;;'";
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    assert.equal(result.output.trim(), 'C:\\session-only;C:\\both;C:\\new-install');
  });

  // install.ps1 renders the toolkit in PowerShell (Node may not be installed yet); it must equal the Node render.
  test(`toolkit ${client}: install.ps1's PowerShell render of the toolkit equals tools/render.mjs byte for byte`, { skip: noPwsh }, () => {
    const layout = newHome(scratchRoot, `expand-${client}`);
    const destination = path.join(layout.home, 'expanded');
    const command = `$ErrorActionPreference = 'Stop'; $RepoDir = ${quotePwsh(REPO_DIR)}; `
      + `. ${quotePwsh(path.join(REPO_DIR, 'installer', 'common.ps1'))}; `
      + `Expand-ToolkitTree ${client} ${quotePwsh(destination)} | Out-Null`;
    const result = runPwsh(['-Command', command], scratchEnv(layout));
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(fileHashes(path.join(destination, TOOLKIT)), fileHashes(renders[client]));
  });
}

// Optional installable items a group brings, with the runtimes and tools its members need, computed here from
// inventory.json on its own, to check the menu count against (plugins are Claude's, MCP servers OpenCode's).
function groupInstallCount(inventory, groupId) {
  const items = [...inventory.tools, ...(inventory.plugins || []), ...(inventory.mcp || [])];
  const nameOf = item => item.id.split('@')[0];
  const byName = new Map(items.map(item => [nameOf(item), item]));
  const pending = items.filter(item => (item.groups || []).includes(groupId)).map(nameOf);
  const chosen = new Set();
  while (pending.length > 0) {
    const name = pending.shift();
    if (chosen.has(name)) continue;
    chosen.add(name);
    const item = byName.get(name);
    pending.push(...[item.needs || []].flat(), ...(item.with ? [item.with] : []));
  }
  const installable = item => item.tier === 'optional' && !['reference', 'included'].includes(item.kind);
  return {
    members: items.filter(item => (item.groups || []).includes(groupId) && installable(item)).length,
    total: [...chosen].filter(name => installable(byName.get(name))).length,
  };
}

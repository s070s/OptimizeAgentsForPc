// sync.ps1 -Client codex from a scratch CODEX_HOME (filled by install.ps1) into a scratch repo: only the managed
// config.toml block comes back, with this PC's paths as tokens and no secret; the real ~/.codex is never read, and
// this repo's clients/ folder only gives the template.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, SCRIPT_TIMEOUT_MS, SYNC, newHome, newScratchRoot, noPwsh, readJson, removeScratchRoot, runInstall, runPwsh, scratchEnv } from './helpers.mjs';

const TEMPLATE_PATH = path.join(REPO_DIR, 'clients', 'codex', 'files', 'config.toml');
const META_PATH = path.join(REPO_DIR, 'clients', 'codex', 'files', 'codex.meta.json');
// Fake secrets, built from parts so no file holds a token-shaped literal.
const FAKE_KEY = `sk${'-'}${'c'.repeat(24)}`;

let scratchRoot;
let caseNumber = 0;

before(() => { scratchRoot = newScratchRoot(); });
after(() => removeScratchRoot(scratchRoot));

// A scratch home with Codex installed and a git repo holding this repo's config.toml template.
function newCase() {
  caseNumber += 1;
  const layout = newHome(scratchRoot, `codex-sync-${caseNumber}`);
  const install = runInstall(layout, ['-Clients', 'codex', '-Set', 'Essentials']);
  assert.equal(install.status, 0, install.output);
  const repoDir = path.join(layout.home, 'repo');
  const repoFiles = path.join(repoDir, 'clients', 'codex', 'files');
  fs.mkdirSync(repoFiles, { recursive: true });
  spawnSync('git', ['init', '-q', repoDir], { timeout: SCRIPT_TIMEOUT_MS });
  fs.copyFileSync(TEMPLATE_PATH, path.join(repoFiles, 'config.toml'));
  const past = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(path.join(repoFiles, 'config.toml'), past, past);
  return { layout, codex: path.join(layout.home, '.codex'), repoDir, repoFiles };
}

const runSync = (scratch, extraArgs = []) => runPwsh(['-File', SYNC, '-Client', 'codex', '-RepoDir', scratch.repoDir, ...extraArgs], scratchEnv(scratch.layout));

test('sync codex after a fresh install gives back the repo template and meta file byte for byte', { skip: noPwsh }, () => {
  const scratch = newCase();
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(path.join(scratch.repoFiles, 'config.toml'), 'utf8'), fs.readFileSync(TEMPLATE_PATH, 'utf8').replace(/\r\n/g, '\n'));
  assert.equal(fs.readFileSync(path.join(scratch.repoFiles, 'codex.meta.json'), 'utf8'), fs.readFileSync(META_PATH, 'utf8').replace(/\r\n/g, '\n'));
});

test('sync codex keeps the PC\'s own keys and secrets out, turns paths into tokens and names the secret keys', { skip: noPwsh }, () => {
  const scratch = newCase();
  const configPath = path.join(scratch.codex, 'config.toml');
  const configDir = scratch.codex.replace(/\\/g, '/');
  // the temp folder as a TOML basic string with \\ and in lower case: still this PC's path
  const escapedTemp = path.join(scratch.layout.temp, 'codex').toLowerCase().replace(/\\/g, '\\\\');
  const live = fs.readFileSync(configPath, 'utf8')
    .replace('"--isolated"]\nenabled = false\n', `"--isolated"]\nenabled = false\nenv = { API_TOKEN = "x" }\nbearer = "${FAKE_KEY}"\nhttp_headers = { X_SVC = "${'a1b2c3d4'.repeat(5)}" }\n`)
    .replace('config_file = "agents/searcher.toml"', `config_file = "${configDir}/agents/searcher.toml"`)
    .replace(/writable_roots = \[[^\]]*\]/, `writable_roots = ["${escapedTemp}"]`);
  fs.writeFileSync(configPath, `model = "my-own-model"\n${live}[profiles.mine]\nmodel = "x"\n`);
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  const exported = fs.readFileSync(path.join(scratch.repoFiles, 'config.toml'), 'utf8');
  assert.ok(!exported.includes(FAKE_KEY) && !exported.includes('API_TOKEN') && !exported.includes('X_SVC'), exported);
  assert.ok(!exported.includes('my-own-model') && !exported.includes('profiles.mine'), 'keys outside the block stay on the PC');
  assert.match(exported, /config_file = "<CFG>\/agents\/searcher\.toml"/);
  assert.match(exported, /writable_roots = \["<TEMP>"\]/);
  assert.ok(!exported.includes(configDir));
  assert.deepEqual(readJson(path.join(scratch.repoFiles, 'codex.meta.json')).secretConfigKeys,
    ['mcp_servers.playwright.bearer', 'mcp_servers.playwright.env', 'mcp_servers.playwright.http_headers']);
  assert.match(result.output, /config\.toml exported \(3 secret value\(s\) left out\)/);
});

test('sync codex without a managed block writes no config.toml', { skip: noPwsh }, () => {
  const scratch = newCase();
  fs.writeFileSync(path.join(scratch.codex, 'config.toml'), 'model = "x"\n');
  const result = runSync(scratch);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /absent: config\.toml or its optimize-agents block/);
  assert.equal(fs.readFileSync(path.join(scratch.repoFiles, 'config.toml'), 'utf8'), fs.readFileSync(TEMPLATE_PATH, 'utf8').replace(/\r\n/g, '\n'));
});

// Static isolation check: no file of a client's render names another client's config dir, temp folder (its temp name
// as a path segment below a temp folder), environment variables or client-only names. Every client with a
// clients/<client>/manifest.json takes part. What is forbidden comes from the other clients' own data, never a list
// written here: their rendered hooks/cc/client.json (configDirDefault, tempName, configDirEnv, gitBashEnv, question
// tool names that are not plain words) and their manifest's clientOnlyNames. Neutral names (AGENT_*) are shared by
// design and never forbidden. tests/isolation/allowed.json lists the only exceptions, each with its reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_DIR, readManifest, renderClient } from '../../tools/render.mjs';

const CLIENT_FILE = 'hooks/cc/client.json';
const NEUTRAL_NAME = /^AGENT_/;
// A question tool named by one plain lower-case word ("question") is too common a word to forbid.
const PLAIN_WORD = /^[a-z]+$/;
// What may stand before a home-relative or temp-relative folder: the folder itself in every spelling the rules,
// scripts and shells use. The text is searched lower-cased with backslashes turned into slashes.
const HOME_SPELLINGS = String.raw`(?:~|\$home|\$\{home\}|\$env:userprofile|\$userprofile|%userprofile%|homedir\(\))`;
const TEMP_SPELLINGS = String.raw`(?:te?mp|tmpdir\(\)|te?mp%|\$\{te?mp\}|\$env:te?mp)`;
// Between the base and the folder: a slash, or the next argument of a path join (tmpdir(), 'x' / $HOME '.x').
const JOINER = String.raw`\s*(?:\/+|,\s*['"\x60]|\s+['"\x60])`;
const END = String.raw`(?![\w-])`;
const ALLOWED = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'tests', 'isolation', 'allowed.json'), 'utf8'));

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function clientNames() {
  return fs.readdirSync(path.join(REPO_DIR, 'clients'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(REPO_DIR, 'clients', entry.name, 'manifest.json')))
    .map(entry => entry.name)
    .sort();
}

// One configDirDefault entry ("~/.x", "$NAME/x") as a pattern for its spellings.
function configDirPattern(entry) {
  const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)\/(.+)$/.exec(entry);
  if (variable) {
    const name = variable[1].toLowerCase();
    return String.raw`(?:\$${name}|\$\{${name}\}|\$env:${name}|%${name}%)${JOINER}${escapeRegex(variable[2].toLowerCase())}${END}`;
  }
  const relative = entry.replace(/^~\//, '').toLowerCase();
  return `${HOME_SPELLINGS}${JOINER}${escapeRegex(relative)}${END}`;
}

// The forbidden patterns of one client: [{ label, regex, lowered }], lowered = searched in the lower-cased text.
function ownedPatterns(client, rendered) {
  const data = JSON.parse(rendered.get(CLIENT_FILE).toString('utf8'));
  const manifest = readManifest(client);
  const patterns = data.configDirDefault.map(entry => ({ label: `${client} config dir ${entry}`, regex: new RegExp(configDirPattern(entry)), lowered: true }));
  patterns.push({ label: `${client} temp folder`, regex: new RegExp(`${TEMP_SPELLINGS}${JOINER}${escapeRegex(data.tempName.toLowerCase())}${END}`), lowered: true });
  const variables = [data.configDirEnv, ...data.gitBashEnv].filter(name => !NEUTRAL_NAME.test(name));
  for (const name of variables) patterns.push({ label: `${client} variable ${name}`, regex: new RegExp(`\\b${escapeRegex(name)}\\b`), lowered: false });
  const toolNames = data.questionTools.map(tool => tool.name).filter(name => !PLAIN_WORD.test(name));
  for (const name of [...toolNames, ...(manifest.clientOnlyNames || [])]) {
    patterns.push({ label: `${client} name ${name}`, regex: new RegExp(escapeRegex(name)), lowered: false });
  }
  return patterns;
}

function allowancesFor(client) {
  return ALLOWED.filter(entry => entry.client === '*' || entry.client === client);
}

// The text of one rendered file, with the JSON fields an allowance names removed.
function scannedText(installedPath, bytes, allowances) {
  const fields = allowances.filter(entry => entry.path === installedPath && entry.jsonField).map(entry => entry.jsonField);
  if (fields.length === 0) return bytes.toString('utf8');
  const data = JSON.parse(bytes.toString('utf8'));
  for (const field of fields) delete data[field];
  return JSON.stringify(data, null, 2);
}

test('allowed.json: every exception names a client, a path and a reason', () => {
  for (const entry of ALLOWED) {
    assert.ok(typeof entry.client === 'string' && typeof entry.path === 'string', JSON.stringify(entry));
    assert.ok(typeof entry.reason === 'string' && entry.reason.length >= 20, `${JSON.stringify(entry)}: needs a reason`);
  }
});

const CLIENTS = clientNames();
const RENDERS = new Map(CLIENTS.map(client => [client, renderClient(client)]));

test('isolation: every client has a client.json in its render and at least one other client to compare with', () => {
  assert.ok(CLIENTS.length >= 2, CLIENTS.join(', '));
  for (const [client, rendered] of RENDERS) assert.ok(rendered.has(CLIENT_FILE), `${client}: no ${CLIENT_FILE}`);
});

for (const client of CLIENTS) {
  test(`isolation: the ${client} render names no other client's folders, variables or tools`, () => {
    const forbidden = CLIENTS.filter(other => other !== client).flatMap(other => ownedPatterns(other, RENDERS.get(other)));
    const allowances = allowancesFor(client);
    const problems = [];
    for (const [installedPath, bytes] of RENDERS.get(client)) {
      const text = scannedText(installedPath, bytes, allowances);
      const lowered = text.toLowerCase().replace(/\\+/g, '/');
      for (const { label, regex, lowered: useLowered } of forbidden) {
        const match = regex.exec(useLowered ? lowered : text);
        if (match) problems.push(`${installedPath}: ${label} (${JSON.stringify(match[0])})`);
      }
    }
    assert.deepEqual(problems, [], `${problems.length} leaks:\n${problems.join('\n')}`);
  });
}

// The patterns themselves, on the spellings the rules and scripts use.
test('isolation patterns: config dir and temp folder spellings', () => {
  const config = new RegExp(configDirPattern('~/.claude'));
  for (const text of ['~/.claude/x', '$home/.claude', '$env:userprofile/.claude', "join-path $home '.claude'", "homedir(), '.claude'"]) {
    assert.match(text, config, text);
  }
  for (const text of ['.claude/launch.json', '~/.claude-old', '~/.claudex']) assert.doesNotMatch(text, config, text);
  const xdg = new RegExp(configDirPattern('$XDG_CONFIG_HOME/opencode'));
  assert.match('$xdg_config_home/opencode/x', xdg);
  const temp = new RegExp(`${TEMP_SPELLINGS}${JOINER}claude${END}`);
  for (const text of ['/tmp/claude/x', '$env:temp/claude', '%temp%/claude', 'appdata/local/temp/claude', "tmpdir(), 'claude'", 'join(tmpdir(), "claude", "x")', "process.env.temp,'claude'"]) {
    assert.match(text, temp, text);
  }
  for (const text of ['/tmp/claude-atomic-x', 'claude/temp', 'legacy/claude-pc/claude/x']) assert.doesNotMatch(text, temp, text);
});

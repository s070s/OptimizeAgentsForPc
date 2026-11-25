// Static isolation check: no file of a client's render names another client's config dir, temp folder (its temp name
// as a path segment below a temp folder), environment variables or client-only names. Every client with a
// clients/<client>/manifest.json takes part. What is forbidden comes from the other clients' own data, never a list
// written here: their rendered hooks/cc/client.json (configDirDefault, tempName, configDirEnv, gitBashEnv, question
// tool names that are not plain words) and their manifest's clientOnlyNames. Neutral names (AGENT_*) are shared by
// design and never forbidden. tests/isolation/allowed.json lists the only exceptions, each with its reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { REPO_DIR, readManifest, renderClient } from '../../tools/render.mjs';

// the spellings and the path-join pattern the guards use (core/hooks/cc/spellings.js)
const spellings = createRequire(import.meta.url)(path.join(REPO_DIR, 'core', 'hooks', 'cc', 'spellings.js'));
const CLIENT_FILE = 'hooks/cc/client.json';
const NEUTRAL_NAME = /^AGENT_/;
// The prefix of a client's own environment variables, taken from its config-dir variable (CLAUDE_CONFIG_DIR -> CLAUDE_).
const VARIABLE_PREFIX = /^([A-Z][A-Z0-9]*_)/;
// A question tool named by one plain lower-case word ("question") is too common a word to forbid.
const PLAIN_WORD = /^[a-z]+$/;
const escapeRegex = spellings.escapeRegExp;
const alternation = texts => texts.map(escapeRegex).join('|');
// What may stand before a home-relative or temp-relative folder: the folder itself in every spelling the rules,
// scripts and shells use (any text ending in temp or tmp counts, so AppData/Local/Temp/x does too). The text is
// searched lower-cased with backslashes turned into slashes.
// This PC's home folder written out (c:/users/<name> and the Git Bash form /c/users/<name>): a rule or script may name
// a folder by its absolute path instead of through a variable.
const HOME_ABSOLUTE = os.homedir().toLowerCase().replace(/\\+/g, '/');
const HOME_ABSOLUTE_SPELLINGS = [HOME_ABSOLUTE, HOME_ABSOLUTE.replace(/^([a-z]):/, '/$1')];
const HOME_SPELLINGS = `(?:${alternation([...spellings.HOME_PREFIXES, ...spellings.HOME_CALLS, ...HOME_ABSOLUTE_SPELLINGS])})`;
const TEMP_SPELLINGS = `(?:${alternation([...spellings.TEMP_PREFIXES, ...spellings.TEMP_CALLS])}|te?mp)`;
// Between the base and the folder: a slash (after a template's }, a call's ) or a +), the next argument of a path
// join, or a whitespace-separated argument (Join-Path $HOME .x).
const JOINER = spellings.JOINER;
const END = String.raw`(?![\w-])`;
// the folder below %USERPROFILE%\AppData that each variable names
const APP_DATA_FOLDERS = { appdata: 'roaming', localappdata: 'local' };
const ALLOWED = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'tests', 'isolation', 'allowed.json'), 'utf8'));

function clientNames() {
  return fs.readdirSync(path.join(REPO_DIR, 'clients'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(REPO_DIR, 'clients', entry.name, 'manifest.json')))
    .map(entry => entry.name)
    .sort();
}

// A folder path "x/y" as names joined by JOINER.
const namesPattern = rest => rest.toLowerCase().split('/').filter(Boolean).map(escapeRegex).join(JOINER);

// One root entry ("~/.x", "<temp>/x", "$NAME/x") as a pattern for its spellings; null for a bare "$NAME", which the
// variable-name patterns cover.
function rootPattern(entry) {
  const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)(?:\/(.+))?$/.exec(entry);
  if (variable) {
    if (!variable[2]) return null;
    const name = variable[1].toLowerCase();
    const bases = [alternation(spellings.variableSpellings(name))];
    // %APPDATA% and %LOCALAPPDATA% are also spelled as the folder below the home folder or below C:/Users/<name>
    const appDataFolder = APP_DATA_FOLDERS[name];
    if (appDataFolder) bases.push(`${HOME_SPELLINGS}/appdata/${appDataFolder}`, `[a-z]:/users/[^/]+/appdata/${appDataFolder}`);
    return `(?:${bases.join('|')})${JOINER}${namesPattern(variable[2])}${END}`;
  }
  const temp = /^<temp>\/(.+)$/.exec(entry);
  if (temp) return `${TEMP_SPELLINGS}${JOINER}${namesPattern(temp[1])}${END}`;
  return `${HOME_SPELLINGS}${JOINER}${namesPattern(entry.replace(/^~\//, ''))}${END}`;
}

// The forbidden patterns of one client: [{ label, regex, lowered }], lowered = searched in the lower-cased text.
function ownedPatterns(client, rendered) {
  const data = JSON.parse(rendered.get(CLIENT_FILE).toString('utf8'));
  const manifest = readManifest(client);
  const entries = [...data.configDirDefault, `<temp>/${data.tempName}`, ...data.ownedPaths];
  const patterns = entries.map(entry => ({ label: `${client} folder ${entry}`, source: rootPattern(entry) }))
    .filter(pattern => pattern.source)
    .map(({ label, source }) => ({ label, regex: new RegExp(source), lowered: true }));
  const variables = [data.configDirEnv, ...data.gitBashEnv].filter(name => !NEUTRAL_NAME.test(name));
  for (const name of variables) patterns.push({ label: `${client} variable ${name}`, regex: new RegExp(`\\b${escapeRegex(name)}\\b`), lowered: false });
  // any other variable of the client's own prefix (CLAUDE_PROJECT_DIR, OPENCODE_CONFIG, ...)
  const prefix = VARIABLE_PREFIX.exec(data.configDirEnv);
  if (prefix && !NEUTRAL_NAME.test(prefix[1])) {
    patterns.push({ label: `${client} variable prefix ${prefix[1]}`, regex: new RegExp(`\\b${prefix[1]}[A-Z0-9_]+`), lowered: false });
  }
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

// Every client's foreignRoots names every other client's folders: its config dir defaults, its config-dir variable,
// its temp folder and its ownedPaths (data, state and cache folders, files beside the config dir).
test('isolation: each client.json foreignRoots lists every other client\'s folders', () => {
  const data = new Map(CLIENTS.map(client => [client, JSON.parse(RENDERS.get(client).get(CLIENT_FILE).toString('utf8'))]));
  const missing = [];
  for (const [client, own] of data) {
    for (const [other, theirs] of data) {
      if (other === client) continue;
      const owned = [...theirs.configDirDefault, `$${theirs.configDirEnv}`, `<temp>/${theirs.tempName}`, ...theirs.ownedPaths];
      for (const entry of owned) if (!own.foreignRoots.includes(entry)) missing.push(`${client} lacks ${other}'s ${entry}`);
    }
  }
  assert.deepEqual(missing, []);
});

// OpenCode also loads ~/.claude/skills (Claude Code's) and ~/.agents/skills (Codex's) and has no switch to stop it; its
// own copy wins on a name clash, so every Claude and Codex skill must have a same-named OpenCode skill or be hidden by
// a skill deny rule of OpenCode's opencode.json, or that client's skill would load into OpenCode
// (docs/OPENCODE-FACTS.md section 9). A skill is skills/<id>/SKILL.md or a Markdown file directly in skills/.
const SKILL_PATH = /^skills\/(?:([^/]+)\/SKILL\.md|([^/]+)\.md)$/;
const skillIds = rendered => new Set([...rendered.keys()].map(key => SKILL_PATH.exec(key)).filter(Boolean).map(match => match[1] || match[2]));

// The effect of the last skill rule of OpenCode's opencode.json that matches the id (`*` any text, case ignored).
function openCodeSkillEffect(id) {
  const rules = JSON.parse(RENDERS.get('opencode').get('opencode.json').toString('utf8')).permissions;
  const matches = rule => new RegExp(`^${rule.resource.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i').test(id);
  return rules.filter(rule => (rule.action === 'skill' || rule.action === '*') && matches(rule)).map(rule => rule.effect).pop() || null;
}

for (const other of ['claude', 'codex']) {
  test(`isolation: every ${other} skill has a same-named OpenCode skill or is hidden from OpenCode`, { skip: !(RENDERS.has(other) && RENDERS.has('opencode')) }, () => {
    const openCodeSkills = skillIds(RENDERS.get('opencode'));
    const loadedIntoOpenCode = [...skillIds(RENDERS.get(other))].filter(id => !openCodeSkills.has(id) && openCodeSkillEffect(id) !== 'deny');
    assert.deepEqual(loadedIntoOpenCode, []);
  });
}

// OpenCode reads a Markdown file directly in skills/ as a skill: the skills index is no skill.
test('isolation: the OpenCode render has no Markdown file directly in skills/', { skip: !RENDERS.has('opencode') }, () => {
  assert.deepEqual([...RENDERS.get('opencode').keys()].filter(key => /^skills\/[^/]+\.md$/.test(key)), []);
});

// The patterns themselves, on the spellings the rules and scripts use (lower-cased, backslashes as slashes).
test('isolation patterns: config dir and temp folder spellings', () => {
  const config = new RegExp(rootPattern('~/.claude'));
  const configTexts = ['~/.claude/x', '$home/.claude', '$env:userprofile/.claude', "join-path $home '.claude'",
    'join-path $home .claude/settings.json', "homedir(), '.claude'", '`${os.homedir()}/.claude`', "homedir() + '/.claude'",
    "path.home() / '.claude'", '$homedrive$homepath/.claude', '${env:userprofile}/.claude'];
  for (const text of configTexts) assert.match(text, config, text);
  for (const text of ['.claude/launch.json', '~/.claude-old', '~/.claudex', 'cd ~ && cat .claude/x']) {
    assert.doesNotMatch(text, config, text);
  }
  const nested = new RegExp(rootPattern('~/.config/opencode'));
  for (const text of ['~/.config/opencode', "join(homedir(), '.config', 'opencode')"]) assert.match(text, nested, text);
  const xdg = new RegExp(rootPattern('$XDG_CONFIG_HOME/opencode'));
  for (const text of ['$xdg_config_home/opencode/x', 'process.env.xdg_config_home + \'/opencode\'']) assert.match(text, xdg, text);
  const appData = new RegExp(rootPattern('$APPDATA/Claude'));
  const appDataTexts = ['$appdata/claude/x', '$env:appdata/claude', '%appdata%/claude', '~/appdata/roaming/claude',
    '$home/appdata/roaming/claude/x', 'c:/users/someone/appdata/roaming/claude', '${env:userprofile}/appdata/roaming/claude'];
  for (const text of appDataTexts) assert.match(text, appData, text);
  for (const text of ['~/appdata/local/claude', '~/appdata/roaming/claude-old', 'c:/users/someone/appdata/roaming/claudex']) {
    assert.doesNotMatch(text, appData, text);
  }
  const localAppData = new RegExp(rootPattern('$LOCALAPPDATA/copilot'));
  for (const text of ['~/appdata/local/copilot/x', 'c:/users/someone/appdata/local/copilot', '$localappdata/copilot']) {
    assert.match(text, localAppData, text);
  }
  const temp = new RegExp(rootPattern('<temp>/claude'));
  const tempTexts = ['/tmp/claude/x', '$env:temp/claude', '%temp%/claude', 'appdata/local/temp/claude', "tmpdir(), 'claude'",
    'join(tmpdir(), "claude", "x")', "process.env.temp,'claude'", '`${os.tmpdir()}/claude`', "tmpdir() + '/claude'",
    'join-path $env:temp claude', "tempfile.gettempdir(), 'claude'", "[io.path]::gettemppath() + 'claude'",
    '${env:temp}/claude'];
  for (const text of tempTexts) assert.match(text, temp, text);
  for (const text of ['/tmp/claude-atomic-x', 'claude/temp', 'tests/claude/x']) assert.doesNotMatch(text, temp, text);
});

test('isolation patterns: another client\'s variable prefix', () => {
  const prefix = new RegExp(`\\b${VARIABLE_PREFIX.exec('CLAUDE_CONFIG_DIR')[1]}[A-Z0-9_]+`);
  for (const text of ['$CLAUDE_PROJECT_DIR', 'process.env.CLAUDE_CODE_X']) assert.match(text, prefix, text);
  for (const text of ['claude_config_dir', 'MY_CLAUDE_X', 'CLAUDE.md']) assert.doesNotMatch(text, prefix, text);
});

// tools/render.mjs slot filling: values (strings, line arrays, nested slots, generated slots) go in byte for byte, and
// an unknown, unused, malformed or cyclic slot, or a generated slot without a generator, stops the render. The manifest
// checks (plain paths, one file per installed path, no case collisions, exclude, targets) and the output folder rules
// (.rendered marker) are tested here too. Source files live in <tmp>/claude/test-<random>.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_DIR, RENDERED_MARKER, RenderError, checkManifestPaths, collectFiles, phraseMap, readManifest, readPhrases, renderClient, renderFiles, renderTo, withConfigDir } from '../tools/render.mjs';
import { SCRATCH_BASE } from './support/rendered-clients.mjs';

const BOM = '﻿';
let scratchDir;
let fileNumber = 0;

before(() => {
  scratchDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(scratchDir, { recursive: true });
});

after(() => {
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
});

function sourceFile(content) {
  fileNumber += 1;
  const filePath = path.join(scratchDir, `source-${fileNumber}.txt`);
  fs.writeFileSync(filePath, content);
  return filePath;
}

function render(content, values) {
  const sources = new Map([['file.txt', sourceFile(content)]]);
  return renderFiles(sources, phraseMap(values, 'phrases.json'), 'phrases.json').get('file.txt');
}

test('render fills slots, nested slots included, and keeps CRLF and a BOM', () => {
  const bytes = render(`${BOM}a {{agents:dir}}\r\nb\r\n`, { dir: '{{agents:home}}/.claude', home: '$HOME' });
  assert.equal(bytes.toString('utf8'), `${BOM}a $HOME/.claude\r\nb\r\n`);
});

test('render copies a file without slots byte for byte', () => {
  const content = Buffer.from([0xff, 0x00, 0x0d, 0x0a, 0x7b]);
  const sources = new Map([['blob.bin', sourceFile(content)]]);
  assert.ok(renderFiles(sources, new Map(), 'phrases.json').get('blob.bin').equals(content));
});

test('render joins an array value with newlines', () => {
  assert.equal(render('{{agents:block}}\n', { block: ['one', 'two'] }).toString('utf8'), 'one\ntwo\n');
});

test('render stops on an unknown slot', () => {
  assert.throws(() => render('{{agents:missing}}', {}), error => error instanceof RenderError && /unknown slot missing/.test(error.message));
});

test('render stops on a slot no file uses', () => {
  assert.throws(() => render('plain', { spare: 'x' }), error => error instanceof RenderError && /slots no file uses: spare/.test(error.message));
});

test('render stops on a value that is not a string or an array of strings', () => {
  assert.throws(() => render('{{agents:n}}', { n: 3 }), error => error instanceof RenderError && /must be a string/.test(error.message));
});

test('render stops on a malformed marker', () => {
  assert.throws(() => render('{{agents:Bad Name}}', {}), error => error instanceof RenderError && /malformed/.test(error.message));
});

test('a generated slot gets its value from tools/generators.mjs', () => {
  const phrases = readPhrases(readManifest('opencode'));
  assert.match(phrases.get('opencode-shell-asks'), /^ {4}\{ "action": "shell", "resource": "git push", "effect": "ask" \},$/m);
});

test('a rule body slot holds the core rule file without its front matter', () => {
  const phrases = readPhrases(readManifest('codex'));
  const source = fs.readFileSync(path.join(REPO_DIR, 'core', 'rules', 'csharp.md'), 'utf8');
  assert.ok(phrases.get('rule-csharp-body').startsWith('- C#: '), phrases.get('rule-csharp-body'));
  assert.ok(source.trimEnd().endsWith(phrases.get('rule-csharp-body')));
  assert.doesNotMatch(phrases.get('rule-justfile-body'), /^---|\{\{agents:/m);
});

test('render stops on a generated slot without a generator', () => {
  const manifest = { client: 'claude', phrases: 'clients/claude/phrases.json', generatedSlots: ['no-such-slot'] };
  assert.throws(() => readPhrases(manifest), error => error instanceof RenderError && /no generator for slot no-such-slot/.test(error.message));
});

test('render stops on slots that name each other', () => {
  assert.throws(() => render('{{agents:a}}', { a: '{{agents:b}}', b: '{{agents:a}}' }), error => error instanceof RenderError && /nested/.test(error.message));
});

// A manifest over layer folders made in the scratch folder: layers maps a layer name to { relative path: content }.
function collect(layers, extra = {}) {
  const rootDir = path.join(scratchDir, `layers-${(fileNumber += 1)}`);
  for (const [layer, files] of Object.entries(layers)) {
    for (const [relativePath, content] of Object.entries(files)) {
      const filePath = path.join(rootDir, layer, ...relativePath.split('/'));
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);
    }
  }
  const manifest = { targets: {}, exclude: [], layers: Object.keys(layers), ...extra };
  return collectFiles(manifest, rootDir);
}

const rejects = pattern => error => error instanceof RenderError && pattern.test(error.message);

test('collect: a later layer replaces the file of an earlier one', () => {
  const sources = collect({ core: { 'a.txt': 'core' }, client: { 'a.txt': 'client' } });
  assert.equal(fs.readFileSync(sources.get('a.txt'), 'utf8'), 'client');
});

test('collect stops when two files of one layer install as one path', () => {
  assert.throws(() => collect({ core: { 'a.txt': '1', 'b.txt': '2' } }, { targets: { 'a.txt': 'out.txt', 'b.txt': 'out.txt' } }), rejects(/both install as out.txt/));
});

test('collect stops when a target names a file no layer has', () => {
  assert.throws(() => collect({ core: { 'a.txt': '1' } }, { targets: { 'missing.txt': 'out.txt' } }), rejects(/no layer has: missing.txt/));
});

test('collect stops on two installed paths that differ only in case', () => {
  assert.throws(() => collect({ core: { 'Skill.md': '1' }, client: { 'skill.md': '2' } }), rejects(/differ only in case/));
});

test('collect skips tool leftovers: __pycache__ folders, .pyc, .log, .tmp and .bak- files', () => {
  const sources = collect({ core: { 's/__pycache__/x.cpython-314.pyc': '1', 's/y.pyc': '1', 'run.log': '1', 't.tmp': '1', 'a.md.bak-1': '1', 'keep.py': '2', 'catalog.txt': '3' } });
  assert.deepEqual([...sources.keys()].sort(), ['catalog.txt', 'keep.py']);
});

test('collect never installs a file under an exclude prefix', () => {
  const sources = collect({ core: { 'project/template.txt': '1', 'projects.txt': '2', 'keep.txt': '3' } }, { exclude: ['project/'] });
  assert.deepEqual([...sources.keys()].sort(), ['keep.txt', 'projects.txt']);
});

test('collect never installs a file an exclude entry names, and keeps its neighbours and longer names', () => {
  const sources = collect({ core: { 'rules/csharp.md': '1', 'rules/csharp.md.bak': '2', 'rules/tests.md': '3' } }, { exclude: ['rules/csharp.md'] });
  assert.deepEqual([...sources.keys()].sort(), ['rules/csharp.md.bak', 'rules/tests.md']);
});

test('collect stops on an exclude entry that matches no file, such as a folder name without its slash', () => {
  assert.throws(() => collect({ core: { 'agents/a.md': '1' } }, { exclude: ['agents'] }), rejects(/exclude entry matches no file: agents/));
});

test('collect refuses a file that would install as the render marker', () => {
  assert.throws(() => collect({ core: { 'a.txt': '1' } }, { targets: { 'a.txt': RENDERED_MARKER } }), rejects(/render marker/));
});

const MANIFEST = { layers: ['core'], targets: { 'a.txt': 'b.txt' }, exclude: ['project/'] };

test('manifest paths: a plain manifest passes', () => {
  assert.doesNotThrow(() => checkManifestPaths(MANIFEST, 'manifest'));
});

test('manifest paths: targets must be a plain object', () => {
  for (const targets of [['a.txt'], null, 'a.txt']) {
    assert.throws(() => checkManifestPaths({ ...MANIFEST, targets }, 'manifest'), rejects(/targets must be an object/));
  }
});

test('manifest paths: layers, target sources, target paths and exclude entries must be plain relative paths', () => {
  const bad = ['../x', 'a/../b', './a', 'a//b', '/abs', 'C:/abs', 'a\b', 'a b', '', 'a/', '.', '..'];
  for (const value of bad) {
    assert.throws(() => checkManifestPaths({ ...MANIFEST, layers: [value] }, 'manifest'), rejects(/a layer is not a plain/), `layer ${value}`);
    assert.throws(() => checkManifestPaths({ ...MANIFEST, targets: { [value]: 'b.txt' } }, 'manifest'), rejects(/target source/), `source ${value}`);
    assert.throws(() => checkManifestPaths({ ...MANIFEST, targets: { 'a.txt': value } }, 'manifest'), rejects(/target path/), `target ${value}`);
  }
  assert.throws(() => checkManifestPaths({ ...MANIFEST, layers: [3] }, 'manifest'), rejects(/a layer/));
  for (const value of ['../x/', '../x', '/', 'a b/', 'a//b']) {
    assert.throws(() => checkManifestPaths({ ...MANIFEST, exclude: [value] }, 'manifest'), rejects(/exclude entry is not a plain/), `exclude ${value}`);
  }
  assert.throws(() => checkManifestPaths({ ...MANIFEST, exclude: [3] }, 'manifest'), rejects(/exclude entry must be a string/));
  assert.doesNotThrow(() => checkManifestPaths({ ...MANIFEST, exclude: ['project/', 'rules/csharp.md'] }, 'manifest'));
});

function scratchFolder() {
  fileNumber += 1;
  return path.join(scratchDir, `out-${fileNumber}`);
}

test('renderTo writes the .rendered marker into a new output folder and can render into an empty one', () => {
  const outputDir = scratchFolder();
  fs.mkdirSync(outputDir);
  assert.ok(renderTo('claude', outputDir) > 0);
  assert.ok(fs.existsSync(path.join(outputDir, RENDERED_MARKER)));
});

test('renderTo refuses to replace a non-empty folder without the marker, and leaves it alone', () => {
  const outputDir = scratchFolder();
  fs.mkdirSync(outputDir);
  fs.writeFileSync(path.join(outputDir, 'mine.txt'), 'keep');
  assert.throws(() => renderTo('claude', outputDir), rejects(/no .rendered marker/));
  assert.equal(fs.readFileSync(path.join(outputDir, 'mine.txt'), 'utf8'), 'keep');
});

test('renderTo refuses to replace a marked folder that is not a git-ignored folder of this repo', () => {
  const outputDir = scratchFolder();
  renderTo('claude', outputDir);
  assert.throws(() => renderTo('claude', outputDir), rejects(/not a git-ignored folder/));
  assert.ok(fs.existsSync(path.join(outputDir, RENDERED_MARKER)));
});

test('renderTo stops when the output path is a file', () => {
  const outputPath = scratchFolder();
  fs.writeFileSync(outputPath, 'a file');
  assert.throws(() => renderTo('claude', outputPath), rejects(/is not a folder/));
  assert.equal(fs.readFileSync(outputPath, 'utf8'), 'a file');
});

// --config-dir: a config dir set by its variable (CLAUDE_CONFIG_DIR, COPILOT_HOME, CODEX_HOME, ...) is the one the
// installed text names.
const CONFIG_PHRASES = { 'config-dir': '~/.client', 'config-dir-home': '$HOME/.client', 'skills-dir': '$HOME/.client/skills' };
const HOME = path.join(path.parse(os.tmpdir()).root, 'scratch-home');

test('withConfigDir names a config dir below the home folder as ~/<path> and $HOME/<path>, skills-dir included', () => {
  const phrases = withConfigDir(phraseMap(CONFIG_PHRASES, 'phrases.json'), path.join(HOME, 'agents', 'client'), HOME);
  assert.equal(phrases.get('config-dir'), '~/agents/client');
  assert.equal(phrases.get('config-dir-home'), '$HOME/agents/client');
  assert.equal(phrases.get('skills-dir'), '$HOME/agents/client/skills');
});

test('withConfigDir names a config dir outside the home folder by its absolute path with forward slashes', () => {
  const configDir = path.join(path.parse(os.tmpdir()).root, 'Agents Config', 'client');
  const slashed = path.resolve(configDir).split(path.sep).join('/');
  const phrases = withConfigDir(phraseMap(CONFIG_PHRASES, 'phrases.json'), configDir, HOME);
  assert.equal(phrases.get('config-dir'), slashed);
  assert.equal(phrases.get('config-dir-home'), slashed);
  assert.equal(phrases.get('skills-dir'), `${slashed}/skills`);
});

test('withConfigDir keeps a skills-dir outside the config dir (Codex ~/.agents/skills) and leaves its input alone', () => {
  const input = phraseMap({ ...CONFIG_PHRASES, 'skills-dir': '$HOME/.agents/skills' }, 'phrases.json');
  const phrases = withConfigDir(input, path.join(HOME, 'codex-home'), HOME);
  assert.equal(phrases.get('skills-dir'), '$HOME/.agents/skills');
  assert.equal(phrases.get('config-dir'), '~/codex-home');
  assert.equal(input.get('config-dir'), '~/.client');
});

test('withConfigDir stops on phrases without the config-dir slots', () => {
  assert.throws(() => withConfigDir(phraseMap({ other: 'x' }, 'phrases.json'), HOME, HOME), rejects(/no config-dir/));
});

test('--config-dir with the default folder renders byte for byte as without it (the codex AGENTS.md does not grow)', () => {
  for (const [client, below] of [['claude', '.claude'], ['copilot', '.copilot'], ['codex', '.codex'], ['opencode', path.join('.config', 'opencode')]]) {
    const plain = renderClient(client);
    const same = renderClient(client, { configDir: path.join(os.homedir(), below) });
    for (const [installedPath, bytes] of plain) assert.ok(bytes.equals(same.get(installedPath)), `${client} ${installedPath}`);
  }
});

test('render.mjs --config-dir writes the folder into the rendered text, and a missing value is a usage error', () => {
  const configDir = path.join(path.parse(os.tmpdir()).root, 'AgentsElsewhere', 'claude');
  const outputDir = scratchFolder();
  const renderScript = path.join(import.meta.dirname, '..', 'tools', 'render.mjs');
  const rendered = spawnSync(process.execPath, [renderScript, 'claude', outputDir, '--config-dir', configDir], { encoding: 'utf8' });
  assert.equal(rendered.status, 0, rendered.stderr);
  const implementer = fs.readFileSync(path.join(outputDir, 'agents', 'implementer.md'), 'utf8');
  assert.ok(implementer.includes(`node ${path.resolve(configDir).split(path.sep).join('/')}/scripts/heavy.mjs`), implementer);
  assert.ok(!implementer.includes('~/.claude'), implementer);
  const usage = spawnSync(process.execPath, [renderScript, 'claude', scratchFolder(), '--config-dir'], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage: .*--config-dir/);
});

test('--config-dir with spaces and an é: OpenCode\'s rules, skills-dir and external_directory allow rule name that folder', () => {
  const configDir = path.join(path.parse(os.tmpdir()).root, 'Agent Configs é', 'opencode');
  const slashed = path.resolve(configDir).split(path.sep).join('/');
  const rendered = renderClient('opencode', { configDir });
  const rules = rendered.get('AGENTS.md').toString('utf8');
  assert.ok(rules.includes(`node ${slashed}/scripts/heavy.mjs`), 'AGENTS.md names the config dir');
  assert.ok(!rules.includes('~/.config/opencode'), 'AGENTS.md names no default config dir');
  const config = JSON.parse(rendered.get('opencode.json').toString('utf8').replace(/^.*\{\{agents:.*$/m, ''));
  const allows = config.permissions.filter(rule => rule.action === 'external_directory').map(rule => rule.resource);
  assert.ok(allows.includes(`${slashed}/*`), JSON.stringify(allows));
  assert.ok(!allows.includes('*/.config/opencode/*'), JSON.stringify(allows));
});

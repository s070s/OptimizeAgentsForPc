// Builds one client's installed tree from its source layers. Usage:
//   node tools/render.mjs <client> <output folder> [--config-dir <dir>]
// clients/<client>/manifest.json names the tree and an ordered list of layers (folders under the repo root); a file in
// a later layer replaces the file at the same path in an earlier one, so clients/<client>/files overrides core/.
// `targets` maps a source path to another installed path (core/rules/tests.md -> skills/rules-tests/SKILL.md).
// `exclude` lists folder prefixes ("project/") and single files ("rules/csharp.md") of layer-relative paths that are
// never installed.
// Layer names, target paths and exclude entries are plain forward-slash relative paths (letters, digits, . _ -).
// Every {{agents:<slot>}} marker is replaced by that slot's value from the client's phrases.json (a string, or an
// array of lines joined with "\n"; slots in the manifest's `generatedSlots` are computed by tools/generators.mjs,
// e.g. OpenCode's shell "ask" rules from core/policy/shell-policy.json); a value may hold markers of its own. An unknown slot, a slot no file uses, a
// malformed marker, two files for one installed path (or two paths differing only in case) stop the render. Files are written byte for byte: line
// endings and a BOM stay as they are in the source.
// --config-dir <dir>: the client's config dir lives elsewhere (install.ps1 passes it when the client's config-dir
// variable is set): the config-dir and config-dir-home slots name that folder (~/<path> and $HOME/<path> below the home
// folder, else its absolute path with forward slashes), and so does skills-dir when it lies inside the config dir; the
// manifest's `configDirGlobFiles` get the folder's permission glob (*/<path>/* or <absolute path>/*) instead of the
// default one's.
// The output folder must be empty or missing, or a git-ignored folder inside this repo that holds the .rendered marker
// a previous render wrote.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATORS } from './generators.mjs';

export const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE_TEXT = 'usage: node tools/render.mjs <client> <output folder> [--config-dir <dir>]';
const CONFIG_DIR_OPTION = '--config-dir';
// the slots that name the config dir: ~/<path> and $HOME/<path>
const CONFIG_DIR_SLOT = 'config-dir';
const CONFIG_DIR_HOME_SLOT = 'config-dir-home';
const SKILLS_DIR_SLOT = 'skills-dir';
const USAGE_EXIT_CODE = 2;
const FAILED_EXIT_CODE = 1;
const MARKER_START = '{{agents:';
const MARKER = /\{\{agents:([a-z0-9]+(?:-[a-z0-9]+)*)\}\}/g;
// A value may name other slots; deeper nesting than this is a mistake (or a cycle).
const MAX_NESTING = 4;
const GIT_TIMEOUT_MS = 30000;
// Written into every output folder: only a folder with it may be replaced.
export const RENDERED_MARKER = '.rendered';
const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export class RenderError extends Error {}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new RenderError(`${path.relative(REPO_DIR, filePath)}: ${error.message}`);
  }
}

// A relative forward-slash path without empty, "." or ".." segments; anything else could leave the folder it names.
function requireSafePath(value, what, manifestLabel) {
  const safe = typeof value === 'string' && SAFE_PATH.test(value) && !value.split('/').some(part => part === '.' || part === '..');
  if (!safe) throw new RenderError(`${manifestLabel}: ${what} is not a plain relative path: ${JSON.stringify(value)}`);
}

export function checkManifestPaths(manifest, manifestLabel) {
  const { targets, exclude } = manifest;
  if (typeof targets !== 'object' || targets === null || Array.isArray(targets)) {
    throw new RenderError(`${manifestLabel}: targets must be an object`);
  }
  if (!Array.isArray(exclude)) throw new RenderError(`${manifestLabel}: exclude must be an array`);
  for (const layer of manifest.layers) requireSafePath(layer, 'a layer', manifestLabel);
  for (const [source, target] of Object.entries(targets)) {
    requireSafePath(source, 'a target source', manifestLabel);
    requireSafePath(target, 'a target path', manifestLabel);
  }
  for (const entry of exclude) {
    if (typeof entry !== 'string') throw new RenderError(`${manifestLabel}: an exclude entry must be a string: ${JSON.stringify(entry)}`);
    const plainPath = entry.endsWith('/') ? entry.slice(0, -1) : entry;
    requireSafePath(plainPath, 'an exclude entry', manifestLabel);
  }
}

// A folder entry ("project/") excludes everything below it; any other entry excludes that one file.
function excludeEntryFor(relativePath, exclude) {
  return exclude.find(entry => (entry.endsWith('/') ? relativePath.startsWith(entry) : relativePath === entry));
}

export function readManifest(client) {
  if (!/^[a-z0-9-]+$/.test(client)) throw new RenderError(`not a client name: ${client}`);
  const manifestPath = path.join(REPO_DIR, 'clients', client, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new RenderError(`no manifest: clients/${client}/manifest.json`);
  const manifest = readJson(manifestPath);
  if (manifest.client !== client) throw new RenderError(`clients/${client}/manifest.json names client ${manifest.client}`);
  if (typeof manifest.tree !== 'string' || !Array.isArray(manifest.layers) || typeof manifest.phrases !== 'string') {
    throw new RenderError(`clients/${client}/manifest.json needs tree, layers and phrases`);
  }
  const complete = { targets: {}, exclude: [], ...manifest };
  checkManifestPaths(complete, `clients/${client}/manifest.json`);
  return complete;
}

// Files a tool leaves in a working tree and git ignores (Python bytecode, logs, temp and backup files): never installed.
const LEFTOVER_FILE = /(^|\/)__pycache__\/|\.(pyc|log|tmp)$|\.bak-[^/]*$/;

// Every file below a folder as forward-slash paths relative to it, sorted, leftovers skipped. A missing folder is an
// empty layer (git keeps no empty folders, so a layer without files yet has no folder).
function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const found = [];
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const relativePath = path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (!LEFTOVER_FILE.test(relativePath)) found.push(relativePath);
  }
  return found.sort();
}

// Installed path -> source file, later layers winning. Two files of one layer for one installed path is an error, and so
// are two installed paths that differ only in case (Windows would treat them as one file).
function requireNoCaseCollisions(installedPaths) {
  const seen = new Map();
  for (const installedPath of installedPaths) {
    const key = installedPath.toLowerCase();
    if (seen.has(key)) throw new RenderError(`${seen.get(key)} and ${installedPath} differ only in case`);
    seen.set(key, installedPath);
  }
}

export function collectFiles(manifest, rootDir = REPO_DIR) {
  const unusedTargets = new Set(Object.keys(manifest.targets));
  const unusedExcludes = new Set(manifest.exclude);
  const sources = new Map();
  for (const layer of manifest.layers) {
    const layerDir = path.join(rootDir, layer);
    const claimed = new Map();
    for (const relativePath of listFiles(layerDir)) {
      const excludeEntry = excludeEntryFor(relativePath, manifest.exclude);
      if (excludeEntry !== undefined) {
        unusedExcludes.delete(excludeEntry);
        continue;
      }
      unusedTargets.delete(relativePath);
      const installedPath = manifest.targets[relativePath] ?? relativePath;
      if (claimed.has(installedPath)) {
        throw new RenderError(`${layer}: ${claimed.get(installedPath)} and ${relativePath} both install as ${installedPath}`);
      }
      // Case-insensitive: on Windows a ".Rendered" target would be overwritten by the marker.
      if (installedPath.toLowerCase() === RENDERED_MARKER) throw new RenderError(`${layer}: ${relativePath} would install as ${RENDERED_MARKER}, the render marker`);
      claimed.set(installedPath, relativePath);
      sources.set(installedPath, path.join(layerDir, relativePath));
    }
  }
  if (unusedTargets.size > 0) throw new RenderError(`targets name files no layer has: ${[...unusedTargets].join(', ')}`);
  // A folder entry that lost its trailing slash would read as a file name and exclude nothing.
  if (unusedExcludes.size > 0) throw new RenderError(`exclude entry matches no file: ${[...unusedExcludes].join(', ')}`);
  requireNoCaseCollisions(sources.keys());
  return sources;
}

function phraseValue(name, value, phrasesPath) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every(line => typeof line === 'string')) return value.join('\n');
  throw new RenderError(`${phrasesPath}: slot ${name} must be a string or an array of strings`);
}

// Slot name -> text, from the parsed phrases.json object.
export function phraseMap(phrases, phrasesLabel) {
  const values = new Map();
  for (const [name, value] of Object.entries(phrases)) values.set(name, phraseValue(name, value, phrasesLabel));
  return values;
}

// The phrases.json slots plus the manifest's `generatedSlots`, whose values tools/generators.mjs computes.
export function readPhrases(manifest) {
  const phrases = phraseMap(readJson(path.join(REPO_DIR, manifest.phrases)), manifest.phrases);
  for (const name of manifest.generatedSlots ?? []) {
    if (!Object.hasOwn(GENERATORS, name)) throw new RenderError(`clients/${manifest.client}/manifest.json: no generator for slot ${name}`);
    if (phrases.has(name)) throw new RenderError(`${manifest.phrases}: slot ${name} is generated, so it cannot be set here`);
    phrases.set(name, GENERATORS[name]());
  }
  return phrases;
}

// The text with every marker replaced; `used` collects the slot names it met, values' own markers included.
function fillSlots(text, phrases, used, where, depth = 0) {
  if (depth > MAX_NESTING) throw new RenderError(`${where}: slots nested deeper than ${MAX_NESTING} (a cycle?)`);
  const markerCount = text.split(MARKER_START).length - 1;
  const wellFormedCount = [...text.matchAll(MARKER)].length;
  if (markerCount !== wellFormedCount) throw new RenderError(`${where}: malformed ${MARKER_START}...}} marker`);
  return text.replace(MARKER, (marker, name) => {
    if (!phrases.has(name)) throw new RenderError(`${where}: unknown slot ${name}`);
    used.add(name);
    return fillSlots(phrases.get(name), phrases, used, `${where} (slot ${name})`, depth + 1);
  });
}

function renderFile(sourcePath, phrases, used, installedPath) {
  const bytes = fs.readFileSync(sourcePath);
  if (!bytes.includes(MARKER_START)) return bytes;
  return Buffer.from(fillSlots(bytes.toString('utf8'), phrases, used, installedPath), 'utf8');
}

// Installed path -> rendered bytes for the given sources (installed path -> source file) and slot values.
export function renderFiles(sources, phrases, phrasesLabel) {
  const used = new Set();
  const rendered = new Map();
  for (const [installedPath, sourcePath] of sources) {
    rendered.set(installedPath, renderFile(sourcePath, phrases, used, installedPath));
  }
  const unused = [...phrases.keys()].filter(name => !used.has(name));
  if (unused.length > 0) throw new RenderError(`${phrasesLabel}: slots no file uses: ${unused.join(', ')}`);
  return rendered;
}

// The config dir as the two slots spell it: ~/<path> and $HOME/<path> when it lies below the home folder, else its
// absolute path (forward slashes) for both.
function configDirSpellings(configDir, homeDir) {
  const absolute = path.resolve(configDir);
  const relative = path.relative(path.resolve(homeDir), absolute);
  if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    const below = relative.split(path.sep).join('/');
    return { tilde: `~/${below}`, home: `$HOME/${below}` };
  }
  const slashed = absolute.split(path.sep).join('/');
  return { tilde: slashed, home: slashed };
}

// The phrases with the config-dir slots (and skills-dir, when it lies inside the config dir) naming `configDir`.
export function withConfigDir(phrases, configDir, homeDir = os.homedir()) {
  if (!phrases.has(CONFIG_DIR_SLOT) || !phrases.has(CONFIG_DIR_HOME_SLOT)) {
    throw new RenderError(`${CONFIG_DIR_OPTION}: the phrases have no ${CONFIG_DIR_SLOT} and ${CONFIG_DIR_HOME_SLOT} slots`);
  }
  const spelled = configDirSpellings(configDir, homeDir);
  const result = new Map(phrases);
  const oldHome = phrases.get(CONFIG_DIR_HOME_SLOT);
  const skillsDir = phrases.get(SKILLS_DIR_SLOT);
  if (skillsDir !== undefined && skillsDir.startsWith(`${oldHome}/`)) {
    result.set(SKILLS_DIR_SLOT, spelled.home + skillsDir.slice(oldHome.length));
  }
  result.set(CONFIG_DIR_SLOT, spelled.tilde);
  result.set(CONFIG_DIR_HOME_SLOT, spelled.home);
  return result;
}

// A permission glob of the config dir (OpenCode's external_directory allow rule): */<path>/* for a ~/<path> spelling,
// else <absolute path>/*.
const configDirGlob = tildeSpelling => (tildeSpelling.startsWith('~/') ? `*/${tildeSpelling.slice(2)}/*` : `${tildeSpelling}/*`);

// The manifest's `configDirGlobFiles` (OpenCode's opencode.json) with the default config dir's glob made the given
// one's; a listed file without that glob stops the render. A native config file holds no slots (sync.ps1 reads it back).
function withConfigDirGlobs(rendered, manifest, oldTilde, newTilde, manifestLabel) {
  const oldGlob = configDirGlob(oldTilde);
  const newGlob = configDirGlob(newTilde);
  for (const installedPath of manifest.configDirGlobFiles ?? []) {
    const bytes = rendered.get(installedPath);
    const text = bytes ? bytes.toString('utf8') : '';
    if (!text.includes(`"${oldGlob}"`)) throw new RenderError(`${manifestLabel}: ${installedPath} has no "${oldGlob}" for ${CONFIG_DIR_OPTION}`);
    rendered.set(installedPath, Buffer.from(text.split(`"${oldGlob}"`).join(JSON.stringify(newGlob)), 'utf8'));
  }
  return rendered;
}

// `options.configDir`: the config dir the slots and the config-dir globs name instead of the client's default.
export function renderClient(client, options = {}) {
  const manifest = readManifest(client);
  const phrases = readPhrases(manifest);
  if (!options.configDir) return renderFiles(collectFiles(manifest), phrases, manifest.phrases);
  const filled = withConfigDir(phrases, options.configDir);
  const rendered = renderFiles(collectFiles(manifest), filled, manifest.phrases);
  return withConfigDirGlobs(rendered, manifest, phrases.get(CONFIG_DIR_SLOT), filled.get(CONFIG_DIR_SLOT), `clients/${client}/manifest.json`);
}

function isIgnoredInRepo(directory) {
  const relative = path.relative(REPO_DIR, directory);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  const check = spawnSync('git', ['-C', REPO_DIR, 'check-ignore', '-q', relative], { timeout: GIT_TIMEOUT_MS });
  return check.status === 0;
}

// An existing, non-empty output folder is replaced only when it holds the marker of a previous render and is a
// git-ignored folder of this repo.
function prepareOutput(outputDir) {
  if (!fs.existsSync(outputDir)) return;
  if (!fs.statSync(outputDir).isDirectory()) throw new RenderError(`${outputDir} exists and is not a folder`);
  if (fs.readdirSync(outputDir).length === 0) return;
  if (!fs.existsSync(path.join(outputDir, RENDERED_MARKER))) {
    throw new RenderError(`${outputDir} is not empty and has no ${RENDERED_MARKER} marker from a previous render: not replacing it (a render made before the marker existed: delete that folder once)`);
  }
  if (!isIgnoredInRepo(outputDir)) {
    throw new RenderError(`${outputDir} is not empty and not a git-ignored folder of this repo: not replacing it`);
  }
  fs.rmSync(outputDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

export function renderTo(client, outputDir, options = {}) {
  const rendered = renderClient(client, options);
  const target = path.resolve(outputDir);
  prepareOutput(target);
  for (const [installedPath, bytes] of rendered) {
    const filePath = path.join(target, ...installedPath.split('/'));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, bytes);
  }
  fs.writeFileSync(path.join(target, RENDERED_MARKER), 'written by tools/render.mjs; the next render may replace this folder\n');
  return rendered.size;
}

// { client, outputDir, configDir } from the command line, or null when it does not fit the usage.
function parseArguments(args) {
  const positional = [];
  let configDir = null;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== CONFIG_DIR_OPTION) {
      positional.push(args[index]);
      continue;
    }
    const value = args[index + 1];
    if (configDir !== null || !value) return null;
    configDir = value;
    index++;
  }
  if (positional.length !== 2) return null;
  return { client: positional[0], outputDir: positional[1], configDir };
}

function main(args) {
  const parsed = parseArguments(args);
  if (!parsed) {
    console.error(USAGE_TEXT);
    return USAGE_EXIT_CODE;
  }
  const { client, outputDir, configDir } = parsed;
  try {
    const count = renderTo(client, outputDir, { configDir });
    console.log(`rendered ${client}: ${count} files into ${path.resolve(outputDir)}`);
    return 0;
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    console.error(`render failed: ${error.message}`);
    return FAILED_EXIT_CODE;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

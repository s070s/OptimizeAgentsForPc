// Builds one client's installed tree from its source layers. Usage:
//   node tools/render.mjs <client> <output folder>
// clients/<client>/manifest.json names the tree and an ordered list of layers (folders under the repo root); a file in
// a later layer replaces the file at the same path in an earlier one, so clients/<client>/files overrides core/.
// `targets` maps a source path to another installed path (core/rules/tests.md -> skills/rules-tests/SKILL.md).
// Every {{agents:<slot>}} marker is replaced by that slot's value from the client's phrases.json (a string, or an
// array of lines joined with "\n"); a value may hold markers of its own. An unknown slot, a slot no file uses, a
// malformed marker or two files for one installed path stop the render. Files are written byte for byte: line
// endings and a BOM stay as they are in the source.
// The output folder must be empty or missing, or a git-ignored folder inside this repo (a previous render).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE_TEXT = 'usage: node tools/render.mjs <client> <output folder>';
const USAGE_EXIT_CODE = 2;
const FAILED_EXIT_CODE = 1;
const MARKER_START = '{{agents:';
const MARKER = /\{\{agents:([a-z0-9]+(?:-[a-z0-9]+)*)\}\}/g;
// A value may name other slots; deeper nesting than this is a mistake (or a cycle).
const MAX_NESTING = 4;
const GIT_TIMEOUT_MS = 30000;

export class RenderError extends Error {}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new RenderError(`${path.relative(REPO_DIR, filePath)}: ${error.message}`);
  }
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
  return { targets: {}, ...manifest };
}

// Every file below a folder as forward-slash paths relative to it, sorted. A missing folder is an empty layer
// (git keeps no empty folders, so a layer without files yet has no folder).
function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const found = [];
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    found.push(path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  }
  return found.sort();
}

// Installed path -> source file, later layers winning. Two files of one layer for one installed path is an error.
export function collectFiles(manifest) {
  const unusedTargets = new Set(Object.keys(manifest.targets));
  const sources = new Map();
  for (const layer of manifest.layers) {
    const layerDir = path.join(REPO_DIR, layer);
    const claimed = new Map();
    for (const relativePath of listFiles(layerDir)) {
      unusedTargets.delete(relativePath);
      const installedPath = manifest.targets[relativePath] ?? relativePath;
      if (claimed.has(installedPath)) {
        throw new RenderError(`${layer}: ${claimed.get(installedPath)} and ${relativePath} both install as ${installedPath}`);
      }
      claimed.set(installedPath, relativePath);
      sources.set(installedPath, path.join(layerDir, relativePath));
    }
  }
  if (unusedTargets.size > 0) throw new RenderError(`targets name files no layer has: ${[...unusedTargets].join(', ')}`);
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

export function readPhrases(manifest) {
  return phraseMap(readJson(path.join(REPO_DIR, manifest.phrases)), manifest.phrases);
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

export function renderClient(client) {
  const manifest = readManifest(client);
  return renderFiles(collectFiles(manifest), readPhrases(manifest), manifest.phrases);
}

function isIgnoredInRepo(directory) {
  const relative = path.relative(REPO_DIR, directory);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  const check = spawnSync('git', ['-C', REPO_DIR, 'check-ignore', '-q', relative], { timeout: GIT_TIMEOUT_MS });
  return check.status === 0;
}

// An existing, non-empty output folder is replaced only when it is a git-ignored folder of this repo.
function prepareOutput(outputDir) {
  if (!fs.existsSync(outputDir)) return;
  if (fs.readdirSync(outputDir).length === 0) return;
  if (!isIgnoredInRepo(outputDir)) {
    throw new RenderError(`${outputDir} is not empty and not a git-ignored folder of this repo: not replacing it`);
  }
  fs.rmSync(outputDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

export function renderTo(client, outputDir) {
  const rendered = renderClient(client);
  const target = path.resolve(outputDir);
  prepareOutput(target);
  for (const [installedPath, bytes] of rendered) {
    const filePath = path.join(target, ...installedPath.split('/'));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, bytes);
  }
  return rendered.size;
}

function main(args) {
  if (args.length !== 2) {
    console.error(USAGE_TEXT);
    return USAGE_EXIT_CODE;
  }
  const [client, outputDir] = args;
  try {
    const count = renderTo(client, outputDir);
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

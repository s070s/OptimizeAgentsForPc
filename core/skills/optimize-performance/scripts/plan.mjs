// Prints the test, analysis and profiling plan for a project, with no reasoning needed: which stacks its files show,
// the guides to read, and per role (tests, coverage, mutation, analyze, security, secrets, sast, outdated, cpu, memory,
// benchmark, load, page) the first tool that is ready here with its command, plus the tools still missing and how to
// install them. Usage:
//   node plan.mjs [project folder] [--roles tests,analyze]
// --roles prints only those roles (names as in stacks.json), anywhere in the arguments; the folder is the first
// argument that is not a flag and defaults to '.'.
// Exit code: 0, or 1 when the folder does not exist or a role is unknown.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.dirname(SCRIPT_DIR);
const SKILLS_DIR = path.dirname(SKILL_DIR);
// The client's config dir (where install.ps1 writes pc-profile.json): its own environment variable, else the defaults in
// order (a leading $NAME is that environment variable, skipped when unset; ~ is the home folder).
// Skills can live apart from the hooks (one client installs its skills outside its config folder), so this file reads the profile itself.
const CONFIG_DIR_ENV = '{{agents:config-dir-env}}';
const CONFIG_DIR_DEFAULTS = '{{agents:config-dir-defaults}}'.split('|');
const STACKS_PATH = path.join(SKILL_DIR, 'stacks.json');
const INVENTORY_PATH = path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json');
const SETUP_PATH = path.join(SKILLS_DIR, 'fresh-pc-setup', 'scripts', 'setup.ps1');
const GUIDES_DIR = path.join(SKILLS_DIR, 'tech-guides');
// Markers deeper than this are a vendored or sample project, not the app.
const MAX_MARKER_DEPTH = 3;
// Dependency, build, cache and generated-report folders: their files never mark a stack.
const SKIPPED_FOLDERS = new Set([
  'node_modules', '.git', '.venv', 'venv', 'bin', 'obj', 'target', 'build', 'dist', 'out', '.next', 'Library', 'Temp',
  '.godot', 'coverage', 'htmlcov', '_build', 'site', '__pycache__', '.tox', '.pytest_cache', '.mypy_cache', 'vendor',
  'third_party', 'packages', '.vs', '.idea',
]);
const LOCAL_BIN_FOLDERS = [path.join('node_modules', '.bin'), path.join('.venv', 'Scripts'), path.join('.venv', 'bin')];
const UNITY_HUB_EDITORS = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Unity', 'Hub', 'Editor');
// <temp> in commands: the perf output folder, with forward slashes so the same path works in pwsh and Git Bash.
const PERF_DIR = path.join(os.tmpdir(), '{{agents:temp-name}}', 'perf').split(path.sep).join('/');
// The Microsoft Store's python.exe and python3.exe aliases point here when no Python is installed.
const PYTHON_STORE_STUB = 'appinstallerpythonredirector.exe';

// One default config dir with its $NAME or ~ start filled in; null when it needs an unset variable.
function expandConfigDir(template) {
  if (template.startsWith('~')) return path.join(os.homedir(), template.slice(1));
  const variable = /^\$(\w+)/.exec(template);
  if (!variable) return template;
  const value = process.env[variable[1]];
  return value ? path.join(value, template.slice(variable[0].length)) : null;
}

// The config dirs to look in: the client's variable, then each default.
function configDirCandidates() {
  return [process.env[CONFIG_DIR_ENV], ...CONFIG_DIR_DEFAULTS.map(expandConfigDir)].filter(Boolean);
}

// The PC profile (hardware, chosen optional tools) of the first config dir that holds a readable one; an empty object
// when none does.
function readPcProfile() {
  for (const configDir of configDirCandidates()) {
    try {
      const profile = readJson(path.join(configDir, 'pc-profile.json'));
      if (profile && typeof profile === 'object') return profile;
    } catch {
      // missing or unreadable here: try the next folder
    }
  }
  return {};
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function fileName(file) {
  return file.slice(file.lastIndexOf('/') + 1);
}

// A name pattern with * wildcards (*.csproj, next.config.*, requirements*.txt), compared case-insensitively.
function nameMatches(pattern, name) {
  const expression = pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${expression}$`, 'i').test(name);
}

// Every file under the project, as paths relative to it with forward slashes, down to MAX_MARKER_DEPTH folders.
// Symbolic links are not followed, so a link loop cannot recurse.
function projectFiles(projectDir) {
  const found = [];
  const visit = (directory, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isFile()) found.push(path.relative(projectDir, fullPath).split(path.sep).join('/'));
      else if (entry.isDirectory() && depth < MAX_MARKER_DEPTH && !SKIPPED_FOLDERS.has(entry.name)) visit(fullPath, depth + 1);
    }
  };
  visit(projectDir, 0);
  return found;
}

// A marker is a name pattern (package.json, *.csproj), a root-only name (/index.html) or a path from a project root
// (ProjectSettings/ProjectVersion.txt); it returns the folder of the shallowest file it matches, or null.
function markerFolder(marker, files) {
  const rootOnly = marker.startsWith('/');
  const isPath = !rootOnly && marker.includes('/');
  const matches = file => {
    if (rootOnly) return !file.includes('/') && nameMatches(marker.slice(1), file);
    if (isPath) return file === marker || file.endsWith(`/${marker}`);
    return nameMatches(marker, fileName(file));
  };
  const depth = file => file.split('/').length;
  const file = files.filter(matches).sort((first, second) => depth(first) - depth(second))[0];
  if (file === undefined) return null;
  if (!isPath) return path.posix.dirname(file);
  return file.slice(0, file.length - marker.length).replace(/\/$/, '') || '.';
}

// One entry per stack found: the shallowest folder any of its markers shows (a root .sln beats src/App/App.csproj).
// A stack flagged "always" (tools every repository gets: secret and vulnerability scanners) is listed at the root.
function detectStacks(stacks, files) {
  const detected = [];
  const depth = folder => (folder === '.' ? 0 : folder.split('/').length);
  for (const stack of stacks) {
    if (stack.always) {
      detected.push({ stack, folder: '.', marker: 'always' });
      continue;
    }
    const found = stack.markers
      .map(marker => ({ stack, folder: markerFolder(marker, files), marker }))
      .filter(entry => entry.folder !== null)
      .sort((first, second) => depth(first.folder) - depth(second.folder));
    if (found.length > 0) detected.push(found[0]);
  }
  return detected;
}

// Package names compare case-insensitively, with - and _ alike (Python normalizes them so).
function normalizeName(name) {
  return name.toLowerCase().replace(/_/g, '-');
}

function withoutComments(text, marker) {
  return text.split('\n').map(line => line.split(marker)[0]).join('\n');
}

// A TOML file as its tables: [{ header: 'project.optional-dependencies', lines: [...] }], comments removed; the
// lines before the first header belong to header ''. Enough for dependency tables, not a full TOML parser.
function tomlTables(text) {
  const tables = [{ header: '', lines: [] }];
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.replace(/\s+#.*$|^#.*$/, '');
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/.exec(line);
    if (header) tables.push({ header: header[1].replace(/["']/g, ''), lines: [] });
    else tables.at(-1).lines.push(line);
  }
  return tables;
}

const TOML_KEY = /^\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*=/;

// The quoted strings of every array value in the lines, keyed by the array's key; a ] inside a quoted string
// (coverage[toml]) does not end the array.
function tomlArrays(lines) {
  const arrays = new Map();
  let key = null;
  for (const line of lines) {
    let rest = line;
    const start = TOML_KEY.exec(line);
    if (key === null && start && /=\s*\[/.test(line)) {
      key = start[1];
      arrays.set(key, []);
      rest = line.slice(line.indexOf('[') + 1);
    }
    if (key === null) continue;
    for (const match of rest.matchAll(/"([^"]*)"|'([^']*)'|(\])/g)) {
      if (match[3]) {
        key = null;
        break;
      }
      arrays.get(key).push(match[1] ?? match[2]);
    }
  }
  return arrays;
}

function requirementName(requirement) {
  return /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(requirement)?.[1];
}

// PEP 621 dependencies, optional dependencies, PEP 735 dependency groups, uv's and PDM's dev dependencies and Poetry
// dependency tables only: keywords, scripts and tool settings are not dependencies.
function pyprojectDependencies(text) {
  const names = [];
  for (const table of tomlTables(text)) {
    const arrays = tomlArrays(table.lines);
    if (table.header === 'project') names.push(...(arrays.get('dependencies') || []).map(requirementName));
    if (table.header === 'tool.uv') names.push(...(arrays.get('dev-dependencies') || []).map(requirementName));
    const groupTables = ['project.optional-dependencies', 'dependency-groups', 'tool.pdm.dev-dependencies'];
    if (groupTables.includes(table.header)) {
      for (const values of arrays.values()) names.push(...values.map(requirementName));
    }
    if (/^tool\.poetry(\.group\.[^.]+)?\.(dev-)?dependencies$/.test(table.header)) {
      for (const line of table.lines) names.push(TOML_KEY.exec(line)?.[1]);
    }
  }
  return names;
}

// Keys of [dependencies], [dev-dependencies], [build-dependencies] (also under target.<cfg>.), and the
// [dependencies.<name>] table form; [package] and [features] keys are not dependencies.
function cargoDependencies(text) {
  const names = [];
  for (const table of tomlTables(text)) {
    const named = /(?:^|\.)(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/.exec(table.header);
    if (named) names.push(named[1]);
    else if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(table.header)) {
      for (const line of table.lines) names.push(TOML_KEY.exec(line)?.[1]);
    }
  }
  return names;
}

// Names a manifest declares as dependencies, read by its format; comments, scripts and other text do not count.
function declaredNames(name, text) {
  const names = [];
  const collect = (pattern, source) => {
    for (const match of source.matchAll(pattern)) names.push(match[1]);
  };
  if (name === 'package.json') {
    try {
      const manifest = JSON.parse(text.replace(/^\uFEFF/, ''));
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        names.push(...Object.keys((manifest && manifest[field]) || {}));
      }
    } catch {
      // a malformed package.json declares nothing
    }
  } else if (/\.(cs|fs)proj$|\.props$/i.test(name)) {
    collect(/<Package(?:Reference|Version)\s+[^>]*?Include="([^"]+)"/gi, text.replace(/<!--[\s\S]*?-->/g, ''));
  } else if (/^requirements.*\.txt$/i.test(name)) {
    collect(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/gm, withoutComments(text, '#'));
  } else if (name === 'pyproject.toml') {
    names.push(...pyprojectDependencies(text));
  } else if (name === 'Cargo.toml') {
    names.push(...cargoDependencies(text));
  } else if (name === 'CMakeLists.txt') {
    const source = withoutComments(text, '#');
    collect(/find_package\s*\(\s*([A-Za-z0-9_-]+)/gi, source);
    collect(/\b([A-Za-z0-9_-]+)::/g, source);
  } else if (name === 'vcpkg.json') {
    try {
      for (const entry of JSON.parse(text).dependencies || []) names.push(typeof entry === 'string' ? entry : entry.name);
    } catch {
      // a malformed vcpkg.json declares nothing
    }
  } else if (name === 'conanfile.txt') {
    collect(/^\s*([A-Za-z0-9_.-]+)\//gm, withoutComments(text, '#'));
  }
  return names.filter(Boolean).map(normalizeName);
}

// The dependencies the stack's own manifests (stacks.json "manifests") declare in its folder or below; a pattern
// with a leading / counts only directly in the stack's folder (a nested package.json is another package).
function declaredDependencies(stack, projectDir, files, folder) {
  const prefix = folder === '.' ? '' : `${folder}/`;
  const declared = new Set();
  const isManifest = file => (stack.manifests || []).some(pattern => {
    const relative = file.slice(prefix.length);
    if (pattern.startsWith('/')) return !relative.includes('/') && nameMatches(pattern.slice(1), relative);
    return nameMatches(pattern, fileName(file));
  });
  for (const file of files) {
    if (!file.startsWith(prefix) || !isManifest(file)) continue;
    for (const dependency of declaredNames(fileName(file), readText(path.join(projectDir, file)))) declared.add(dependency);
  }
  return declared;
}

function executableNames(bin) {
  if (process.platform !== 'win32') return [bin];
  const extensions = (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
  return [bin, ...extensions.map(extension => bin + extension.toLowerCase())];
}

// A real program: a non-empty file, or a Microsoft Store alias (stat fails on those) that points at an installed
// app, not at the Store's "install Python" redirector.
function isProgram(filePath) {
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    try {
      return !fs.readlinkSync(filePath).toLowerCase().endsWith(PYTHON_STORE_STUB);
    } catch {
      return false;
    }
  }
}

// Where a program really lives: the end of its links. realpath fails on a Store alias (stat is denied) and on a
// dangling link, so those give their link target, and anything else the path itself.
function programTarget(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    try {
      return path.resolve(path.dirname(filePath), fs.readlinkSync(filePath));
    } catch {
      return filePath;
    }
  }
}

// The file names of a folder, read once per run (lowercase on Windows, where names ignore case); empty when the
// folder is missing. Testing names against this set replaces a stat call per name and folder.
const folderListings = new Map();
function folderNames(folder) {
  if (!folderListings.has(folder)) {
    let names = [];
    try {
      names = fs.readdirSync(folder);
    } catch {
      names = [];
    }
    folderListings.set(folder, new Set(process.platform === 'win32' ? names.map(name => name.toLowerCase()) : names));
  }
  return folderListings.get(folder);
}

// The first program file for bin in the folders, or null. Only a name the folder lists is stat'ed (isProgram).
function findProgram(bin, folders) {
  const names = executableNames(bin);
  for (const folder of folders) {
    const listed = folderNames(folder);
    const found = names
      .filter(name => listed.has(process.platform === 'win32' ? name.toLowerCase() : name))
      .map(name => path.join(folder, name))
      .find(isProgram);
    if (found) return found;
  }
  return null;
}

function onPath(bin, folders) {
  return findProgram(bin, folders) !== null;
}

// PowerShell module folders: PSModulePath plus the PowerShell 7 defaults, since a PSModulePath inherited from Git Bash
// or Windows PowerShell lacks them: Documents\PowerShell\Modules (Documents may live under OneDrive), $PSHOME\Modules
// and the all-users folder beside $PSHOME (Program Files\PowerShell\Modules), found from the pwsh on PATH.
function moduleFolders(binFolders) {
  const documentsFolders = [os.homedir(), process.env.OneDrive].filter(Boolean).map(base => path.join(base, 'Documents', 'PowerShell', 'Modules'));
  const pwsh = findProgram('pwsh', binFolders);
  const powershellHome = pwsh && path.dirname(programTarget(pwsh));
  const installFolders = powershellHome ? [path.join(powershellHome, 'Modules'), path.join(path.dirname(powershellHome), 'Modules')] : [];
  const fromEnvironment = (process.env.PSModulePath || '').split(path.delimiter).filter(Boolean);
  return [...fromEnvironment, ...documentsFolders, ...installFolders];
}

// A module is installed when one of its version folders (Pester\5.7.1) has at least the required major version.
function hasModule(module, binFolders) {
  return moduleFolders(binFolders).some(folder => {
    try {
      return fs.readdirSync(path.join(folder, module.name)).some(version => Number.parseInt(version, 10) >= module.minimumMajor);
    } catch {
      return false;
    }
  });
}

// Unity.exe is not on PATH: the Hub installs each editor under Editor\<version>, the version the project names.
function unityEditor(stackDir) {
  const text = readText(path.join(stackDir, 'ProjectSettings', 'ProjectVersion.txt'));
  const version = /m_EditorVersion:\s*(\S+)/.exec(text)?.[1];
  const editor = version && path.join(UNITY_HUB_EDITORS, version, 'Editor', 'Unity.exe');
  return editor && fs.existsSync(editor) ? editor : null;
}

// What an option still lacks here; an empty list means it is ready. A missing file means the option does not
// apply to this project (npm audit without package-lock.json), so it is never proposed.
function missingParts(option, context) {
  const missing = [];
  for (const bin of [].concat(option.bin || [])) {
    if (bin === 'Unity') {
      if (!context.unityEditor) missing.push({ kind: 'program', bin, text: 'the Unity editor ProjectVersion.txt names (Unity Hub)' });
    } else if (!onPath(bin, context.binFolders)) {
      missing.push({ kind: 'program', bin, text: `program ${bin}` });
    }
  }
  if (option.module && !hasModule(option.module, context.binFolders)) {
    missing.push({ kind: 'program', text: `PowerShell module ${option.module.name} ${option.module.minimumMajor}+` });
  }
  if (option.dependency && !context.declared.has(normalizeName(option.dependency))) {
    missing.push({ kind: 'dependency', text: `project dependency ${option.dependency}` });
  }
  if (option.path && !fs.existsSync(path.join(context.stackDir, option.path))) missing.push({ kind: 'file', text: `file ${option.path}` });
  return missing;
}

// A fallback (node --test) does not apply when the project declares the tool it stands in for (vitest, "unless");
// a runner's own option applies only when the project declares that runner ("when").
function applies(option, context) {
  const isDeclared = dependency => context.declared.has(normalizeName(dependency));
  if ((option.unless || []).some(isDeclared)) return false;
  return !option.when || option.when.some(isDeclared);
}

// The package an option's program comes from when the project installs it (node_modules/.bin), else null: always
// for projectBin options, and for "package" options (tsc from typescript) once the project declares that package.
function projectPackage(option, context) {
  if (option.projectBin) return option.dependency;
  return option.package && context.declared.has(normalizeName(option.package)) ? option.package : null;
}

// A perf folder with a space (a user name with one) is quoted as a whole argument (-o "C:/A B/x.json",
// "--dir=C:/A B/prof"), which pwsh and Git Bash read alike; an argument already in quotes is left as it is.
function placeholdersFilled(text, context) {
  const withTemp = /\s/.test(PERF_DIR)
    ? text.replace(/(^|\s)([^\s"]*<temp>[^\s"]*)(?=\s|$)/g, (match, space, argument) => `${space}"${argument}"`)
    : text;
  return withTemp.replace(/<temp>/g, PERF_DIR).replace(/<Unity\.exe>/g, context.unityEditor || '<Unity.exe>');
}

function commandText(option, context) {
  const command = placeholdersFilled(option.run, context);
  return option.note ? `${command}  (${placeholdersFilled(option.note, context)})` : command;
}

// The item that a setup run installs for a tool: the tool itself, or its host for an item bundled with another.
function setupItem(item, inventoryById) {
  return item.kind === 'included' ? inventoryById.get(item.with) || item : item;
}

// How a missing program gets here: the setup script for installable items, by hand for the rest. Free to install:
// an essential item, or one this PC chose (pc-profile.json "optional" lists the chosen items with their groups
// expanded, as setup.ps1 reads them).
function recordInstall(toolId, context, installs) {
  const item = context.inventoryById.get(toolId);
  if (!item) return installs.byHand.set(toolId, 'not in inventory.json');
  if (item.kind === 'reference') return installs.byHand.set(toolId, item.reason);
  const host = setupItem(item, context.inventoryById);
  const free = host.tier === 'essential' || context.chosen.has(host.id);
  return (free ? installs.install : installs.ask).add(host.id);
}

function packageScripts(stackDir) {
  try {
    return Object.keys(readJson(path.join(stackDir, 'package.json'))?.scripts || {});
  } catch {
    return [];
  }
}

// The option to propose when none is ready: the first one that applies and lacks only programs, else the
// first one that applies and also lacks a project dependency.
function proposal(options, context) {
  const candidates = options
    .map(option => ({ option, missing: missingParts(option, context) }))
    .filter(candidate => candidate.missing.every(part => part.kind !== 'file'));
  return candidates.find(candidate => candidate.missing.every(part => part.kind === 'program')) || candidates[0] || null;
}

function printRole(role, allOptions, context, installs) {
  const label = role.padEnd(9);
  const options = allOptions.filter(option => applies(option, context));
  // The project's own tool (declared, but not installed yet) wins over any later fallback.
  for (const option of options) {
    const missing = missingParts(option, context);
    if (missing.length === 0) {
      console.log(`  ${label} ready    ${commandText(option, context)}`);
      return;
    }
    // The program comes from the project's own install (node_modules/.bin), not from the setup script.
    const fromPackage = projectPackage(option, context);
    if (fromPackage && missing.every(part => part.kind === 'program')) {
      console.log(`  ${label} missing  ${missing.map(part => part.text).join(', ')} (the project declares ${fromPackage}: install the project's dependencies); then ${commandText(option, context)}`);
      return;
    }
  }
  const proposed = proposal(options, context);
  if (!proposed) {
    console.log(`  ${label} n/a      no option applies to this project`);
    return;
  }
  const { option, missing } = proposed;
  console.log(`  ${label} missing  ${option.tool}: ${missing.map(part => part.text).join(', ')}; then ${commandText(option, context)}`);
  // Each missing program is its own item (python is cpython, not the hyperfine option's tool); a module is the option's.
  // A project bin comes with the project dependency, so the setup script has nothing to install for it.
  const programs = projectPackage(option, context) ? [] : missing.filter(entry => entry.kind === 'program');
  for (const part of programs) {
    recordInstall((part.bin && context.programs[part.bin]) || option.tool, context, installs);
  }
  if (missing.some(part => part.kind === 'dependency')) installs.dependencies.add(`${option.dependency} (${context.folder})`);
}

function printStack(entry, roles, shared, installs) {
  const { stack, folder, marker } = entry;
  // With --roles, a stack that has no tool for them stays out of the output.
  if (!roles.some(role => (stack.options[role] || []).length > 0)) return;
  const stackDir = path.join(shared.projectDir, folder);
  const pathFolders = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const binFolders = [...LOCAL_BIN_FOLDERS.map(local => path.join(stackDir, local)), ...pathFolders];
  const declared = declaredDependencies(stack, shared.projectDir, shared.files, folder);
  const unity = stack.id === 'unity' ? unityEditor(stackDir) : null;
  const context = { ...shared, folder, stackDir, binFolders, declared, unityEditor: unity };
  console.log(`\n${stack.name} in ${folder} (${marker})`);
  if (stack.guides.length > 0) console.log(`  guides: ${stack.guides.map(guide => path.join(GUIDES_DIR, guide)).join(', ')}`);
  const scripts = stack.id === 'node' ? packageScripts(stackDir) : [];
  if (scripts.length > 0) console.log(`  package.json scripts (the project's own come first): ${scripts.join(', ')}`);
  for (const role of roles) {
    const options = stack.options[role] || [];
    if (options.length > 0) printRole(role, options, context, installs);
  }
}

function printInstalls(installs) {
  const setup = `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${SETUP_PATH}"`;
  const anything = installs.install.size + installs.ask.size + installs.dependencies.size + installs.byHand.size;
  if (anything > 0) {
    console.log('\nmeaning: "install now" = run it; "only after the user agrees" = ask first, in one batched question; "by hand" = tell the user.');
  }
  if (installs.install.size > 0) console.log(`install now (essential or chosen; -DryRun first): ${setup} -Only ${[...installs.install].join(',')}`);
  if (installs.ask.size > 0) console.log(`only after the user agrees (optional, not chosen): ${setup} -Only ${[...installs.ask].join(',')}`);
  if (installs.dependencies.size > 0) console.log(`only after the user agrees, add project dependencies: ${[...installs.dependencies].join(', ')}`);
  for (const [tool, reason] of installs.byHand) console.log(`by hand: ${tool}: ${reason}`);
}

// The folder (first non-flag argument) and the --roles list (--roles a,b or --roles=a,b), or null for all roles.
function parseArguments(argv) {
  const parsed = { folder: '.', roles: null };
  let folderGiven = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--roles') parsed.roles = (argv[++index] || '').split(',');
    else if (argument.startsWith('--roles=')) parsed.roles = argument.slice('--roles='.length).split(',');
    else if (!argument.startsWith('--') && !folderGiven) {
      parsed.folder = argument;
      folderGiven = true;
    }
  }
  return parsed;
}

function main() {
  const { folder, roles: requestedRoles } = parseArguments(process.argv.slice(2));
  const projectDir = path.resolve(folder);
  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
    console.log(`plan: no folder ${projectDir}`);
    return 1;
  }
  const { roles: knownRoles, programs, stacks } = readJson(STACKS_PATH);
  const unknownRole = (requestedRoles || []).find(role => !knownRoles.includes(role));
  if (unknownRole !== undefined) {
    console.log(`plan: unknown role ${unknownRole} (roles: ${knownRoles.join(', ')})`);
    return 1;
  }
  const roles = requestedRoles ? knownRoles.filter(role => requestedRoles.includes(role)) : knownRoles;
  const inventory = readJson(INVENTORY_PATH);
  const inventoryById = new Map([...inventory.tools, ...(inventory.plugins ?? []), ...(inventory.mcp ?? [])].map(item => [item.id, item]));
  const selection = readPcProfile().selection || {};
  const chosen = new Set([...(selection.chosen || []), ...(selection.optional || [])]);
  // the commands print <temp> as this folder and write into it, so it must exist before the first one runs
  fs.mkdirSync(PERF_DIR, { recursive: true });
  const files = projectFiles(projectDir);
  const detected = detectStacks(stacks, files);
  // a docs-only or unknown project still gets the repository-wide scanners (secrets, vulnerabilities)
  if (detected.every(entry => entry.stack.always)) {
    console.log(`plan: no known stack in ${projectDir} (markers: stacks.json); repository-wide tools only`);
  }
  const installs = { install: new Set(), ask: new Set(), dependencies: new Set(), byHand: new Map() };
  const shared = { projectDir, files, inventoryById, chosen, programs };
  for (const entry of detected) printStack(entry, roles, shared, installs);
  printInstalls(installs);
  return 0;
}

export { declaredNames, isProgram, nameMatches };

// Run only when started as a script, not when a test imports the helpers above.
function startedDirectly() {
  try {
    const started = fs.realpathSync(process.argv[1] || '');
    const own = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? started.toLowerCase() === own.toLowerCase() : started === own;
  } catch {
    return false;
  }
}

if (startedDirectly()) process.exitCode = main();

// Reads and writes the workflow settings (how lenient the agent is: questions, plan, tests, review, commit, push). Usage:
//   node {{agents:config-dir-home}}/scripts/workflow.mjs show [--json]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs preset <strict|balanced|fast|prototype> [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs set key=value [key=value ...] [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs reset [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs line
//   node {{agents:config-dir-home}}/scripts/workflow.mjs values
// Common options: --config-dir <dir> (else env AGENTS_CONFIG_DIR) holds the user file workflow.json; --project selects the
// project file <root>/.agents/project/workflow.json (root = git top-level of the cwd, or --root <dir>, which must exist).
// Effective values = defaults <- user file <- project file. `line` prints one compact line for session-start hooks; it
// lists ci and flow only when a file sets them (marked "(user)" when the user file does), so a project instruction-file
// `Settings:` line beats a default, and it names ignored settings and an unread project file. `values` prints every key
// with its allowed values and every preset. `set` and `preset` refuse tests=tdd together with test_writing=off.
// Exit: 0 ok, 1 invalid key/value, unreadable state, locked or unwritable file, or no project root, 2 usage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 50;
const RENAME_RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES'];
// About 2 s of waiting: longer than a writer holds the lock (its rename retries included).
const LOCK_ATTEMPTS = 40;
const LOCK_RETRY_DELAY_MS = 50;
// A lock older than this was left by a killed writer and is taken over.
const STALE_LOCK_MS = 10000;
const GIT_TIMEOUT_MS = 30000;
// `line` runs at every session start: a stalled git must not hold the session back.
const LINE_GIT_TIMEOUT_MS = 3000;
// What `line` lists under "ignored" when a whole settings file is skipped.
const WHOLE_FILE_INVALID_JSON = 'whole file (not valid JSON)';
const WHOLE_FILE_NOT_OBJECT = 'whole file (not a JSON object)';
const SETTINGS_FILE_NAME = 'workflow.json';
const PROJECT_SETTINGS_SUBPATH = path.join('.agents', 'project', SETTINGS_FILE_NAME);
const USAGE_TEXT = 'usage: node workflow.mjs show [--json] | preset <name> [--project] | set key=value ... [--project] '
  + '| reset [--project] | line | values   (options: --config-dir <dir>, --root <dir>)';

const ALLOWED_VALUES = {
  clarify: ['off', 'blockers', 'normal', 'thorough'],
  plan: ['off', 'brief', 'full'],
  requirements: ['off', 'light', 'full'],
  tasks: ['off', 'list', 'files'],
  implement: ['on', 'off'],
  tests: ['off', 'scoped', 'full', 'tdd'],
  full_suite: ['auto', 'never', 'end', 'commit', 'push'],
  test_writing: ['on', 'off'],
  review: ['off', 'self', 'agent', 'strict'],
  review_at: ['auto', 'task', 'end', 'push'],
  commit: ['off', 'ask', 'auto'],
  push: ['never', 'ask', 'auto'],
  docs: ['off', 'on'],
  report: ['brief', 'full'],
  ci: ['off', 'github-actions'],
  flow: ['per-task', 'batch'],
};
const KEYS = Object.keys(ALLOWED_VALUES);

const PROJECT_ONLY_KEYS = ['ci', 'flow'];
const DEFAULTS = {
  clarify: 'normal', plan: 'brief', requirements: 'light', tasks: 'list', implement: 'on', tests: 'scoped',
  full_suite: 'auto', test_writing: 'on', review: 'agent', review_at: 'auto', commit: 'auto', push: 'ask', docs: 'on',
  report: 'brief', ci: 'off', flow: 'per-task',
};
// Every preset names all 14 ceremony keys and never ci or flow (those describe the project, not the leniency).
const BALANCED = Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => !PROJECT_ONLY_KEYS.includes(key)));
const PRESETS = {
  strict: {
    clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', implement: 'on', tests: 'tdd',
    full_suite: 'commit', test_writing: 'on', review: 'strict', review_at: 'task', commit: 'ask', push: 'ask',
    docs: 'on', report: 'full',
  },
  balanced: BALANCED,
  fast: {
    clarify: 'blockers', plan: 'off', requirements: 'off', tasks: 'off', implement: 'on', tests: 'scoped',
    full_suite: 'push', test_writing: 'on', review: 'self', review_at: 'end', commit: 'auto', push: 'ask',
    docs: 'off', report: 'brief',
  },
  prototype: {
    clarify: 'off', plan: 'off', requirements: 'off', tasks: 'off', implement: 'on', tests: 'off',
    full_suite: 'never', test_writing: 'off', review: 'off', review_at: 'auto', commit: 'auto', push: 'never',
    docs: 'off', report: 'brief',
  },
};
// Flags each command accepts besides --config-dir and --root.
const COMMAND_FLAGS = { show: ['json'], preset: ['project'], set: ['project'], reset: ['project'], line: [], values: [] };

class UsageError extends Error {}
class FailedError extends Error {}

function parseArguments(argv) {
  const parsed = { positionals: [], project: false, json: false, configDir: null, root: null };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--project') parsed.project = true;
    else if (argument === '--json') parsed.json = true;
    else if (argument === '--config-dir' || argument === '--root') {
      const value = argv[index + 1];
      if (value === undefined) throw new UsageError(`${argument} needs a value`);
      parsed[argument === '--root' ? 'root' : 'configDir'] = value;
      index += 1;
    } else if (argument.startsWith('--')) throw new UsageError(`unknown option ${argument}`);
    else parsed.positionals.push(argument);
  }
  return parsed;
}

// Rejects extra words and flags that the command does not use.
function checkCommandShape(parsed, maxPositionals) {
  const command = parsed.positionals[0];
  if (maxPositionals !== null && parsed.positionals.length > maxPositionals) {
    throw new UsageError(`${command} takes no extra arguments`);
  }
  for (const flag of ['json', 'project']) {
    if (parsed[flag] && !COMMAND_FLAGS[command].includes(flag)) throw new UsageError(`${command} does not take --${flag}`);
  }
}

function allowedListText() {
  return KEYS.map((key) => `${key}: ${ALLOWED_VALUES[key].join('|')}`).join('; ');
}

// Returns an error text for a bad key/value pair, or null when it is allowed.
function pairProblem(key, value) {
  if (!Object.hasOwn(ALLOWED_VALUES, key)) return `unknown key "${key}"`;
  if (!ALLOWED_VALUES[key].includes(value)) return `invalid value "${value}" for ${key}`;
  return null;
}

function userFilePath(parsed) {
  const configDir = parsed.configDir ?? process.env.AGENTS_CONFIG_DIR;
  if (!configDir) throw new UsageError('no config dir: pass --config-dir <dir> or set AGENTS_CONFIG_DIR');
  // A quoted "~/..." is not expanded by the shell, so expand it here.
  const expanded = /^~(?=$|[\\/])/.test(configDir) ? os.homedir() + configDir.slice(1) : configDir;
  if (!path.isAbsolute(expanded)) throw new FailedError(`config dir must be an absolute path: ${configDir}`);
  return path.join(expanded, SETTINGS_FILE_NAME);
}

// Returns { root, problem }: root is null outside a git repository (problem null) or when git itself failed (problem
// names why). An explicit --root must be an existing folder; this script never creates the project folder.
function findProjectRoot(parsed, gitTimeoutMs) {
  if (parsed.root) {
    const rootPath = path.resolve(parsed.root);
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) throw new FailedError(`no such folder: ${parsed.root}`);
    return { root: rootPath, problem: null };
  }
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: gitTimeoutMs });
  if (result.error) {
    const problem = { ENOENT: 'git not found', ETIMEDOUT: 'git timed out' }[result.error.code] ?? `git failed (${result.error.code})`;
    return { root: null, problem };
  }
  if (result.status !== 0) return { root: null, problem: null };
  return { root: path.resolve(result.stdout.trim()), problem: null };
}

// Returns { filePath, problem }; filePath is null when there is no project root (an error when `required`).
function projectFileLookup(parsed, required, gitTimeoutMs = GIT_TIMEOUT_MS) {
  const { root, problem } = findProjectRoot(parsed, gitTimeoutMs);
  if (!root && required) {
    const reason = problem ?? 'run inside a git repository';
    throw new FailedError(`no project root: ${reason} or pass --root <dir>`);
  }
  return { filePath: root ? path.join(root, PROJECT_SETTINGS_SUBPATH) : null, problem };
}

// Reads one settings file; keeps only valid pairs and warns on stderr about the rest (unless quiet), adding the keys it
// ignored to ignoredKeys. Missing file = empty.
function readSettingsFile(filePath, { ignoredKeys = [], quiet = false } = {}) {
  const warn = (text) => { if (!quiet) process.stderr.write(text); };
  if (!filePath || !fs.existsSync(filePath)) return {};
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    warn(`workflow: ignoring unreadable ${filePath} (${error.message})\n`);
    ignoredKeys.push(WHOLE_FILE_INVALID_JSON);
    return {};
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    warn(`workflow: ignoring ${filePath} (not a JSON object)\n`);
    ignoredKeys.push(WHOLE_FILE_NOT_OBJECT);
    return {};
  }
  const valid = {};
  for (const [key, value] of Object.entries(data)) {
    const problem = pairProblem(key, value);
    if (problem) {
      warn(`workflow: ignoring ${key} in ${filePath} (${problem})\n`);
      ignoredKeys.push(key);
    } else valid[key] = value;
  }
  return valid;
}

// Reads the file a write will extend. Unlike the lenient reader it refuses a file it cannot parse, so a write never
// destroys it. Invalid or unknown entries are returned as they are and written back unchanged.
function readSettingsFileStrict(filePath) {
  if (!fs.existsSync(filePath)) return {};
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new FailedError(`${filePath} is not valid JSON (${error.message}); fix or reset ${filePath}`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new FailedError(`${filePath} is not a JSON object; fix or reset ${filePath}`);
  }
  return data;
}

function sleepMilliseconds(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// Antivirus or an editor can hold the target for a moment on Windows, so retry the rename a few times.
function renameWithRetry(fromPath, toPath) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(fromPath, toPath);
      return;
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.includes(error.code)) throw error;
      sleepMilliseconds(RENAME_RETRY_DELAY_MS);
    }
  }
}

// Plain assignment of a "__proto__" key would change the prototype and drop the entry; define it as an own property.
function setOwnProperty(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

// Temp file in the same folder, then rename, so a reader never sees half a file. Known keys first in key order,
// then any other entries unchanged.
function writeSettingsFile(filePath, settings) {
  const ordered = {};
  for (const key of KEYS) if (Object.hasOwn(settings, key)) setOwnProperty(ordered, key, settings[key]);
  for (const [key, value] of Object.entries(settings)) if (!Object.hasOwn(ordered, key)) setOwnProperty(ordered, key, value);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(ordered, null, 2)}\n`, 'utf8');
    renameWithRetry(temporaryPath, filePath);
  } catch (error) {
    fs.rmSync(temporaryPath, { force: true });
    throw error;
  }
}

// defaults <- user layer <- project layer, with the layer each value came from.
function mergeLayers(user, project) {
  const values = {};
  const sources = {};
  for (const key of KEYS) {
    if (Object.hasOwn(project, key)) [values[key], sources[key]] = [project[key], 'project'];
    else if (Object.hasOwn(user, key)) [values[key], sources[key]] = [user[key], 'user'];
    else [values[key], sources[key]] = [DEFAULTS[key], 'default'];
  }
  return { values, sources };
}

// Also returns the ignored keys per file (labelled "user file" / "project file") and why the project file was not
// looked up (git trouble), for `line`.
function effectiveSettings(parsed, gitTimeoutMs = GIT_TIMEOUT_MS) {
  const ignoredUser = [];
  const ignoredProject = [];
  const user = readSettingsFile(userFilePath(parsed), { ignoredKeys: ignoredUser });
  const projectLookup = projectFileLookup(parsed, false, gitTimeoutMs);
  const project = readSettingsFile(projectLookup.filePath, { ignoredKeys: ignoredProject });
  const ignored = [['user file', ignoredUser], ['project file', ignoredProject]].filter(([, keys]) => keys.length > 0);
  return { ...mergeLayers(user, project), ignored, projectProblem: projectLookup.problem };
}

// The file a write goes to: the project file with --project, else the user file.
function targetFilePath(parsed) {
  return parsed.project ? projectFileLookup(parsed, true).filePath : userFilePath(parsed);
}

// Only the valid pairs of a settings object, as the lenient reader would keep them.
function validPairs(settings) {
  return Object.fromEntries(Object.entries(settings).filter(([key, value]) => pairProblem(key, value) === null));
}

// Refuses a write of tests or test_writing whose merged result would be tests=tdd with test_writing=off: tdd needs
// tests to be written. A write of other keys is never refused for a pair it does not touch. newTarget is the target
// file's content after the write, read under the lock, so two concurrent writers cannot both pass.
function checkCombination(parsed, changes, newTarget) {
  if (!Object.hasOwn(changes, 'tests') && !Object.hasOwn(changes, 'test_writing')) return;
  const quiet = { quiet: true };
  const target = validPairs(newTarget);
  const user = parsed.project ? readSettingsFile(userFilePath(parsed), quiet) : target;
  const project = parsed.project ? target : readSettingsFile(projectFileLookup(parsed, false).filePath, quiet);
  const { values } = mergeLayers(user, project);
  if (values.tests === 'tdd' && values.test_writing === 'off') {
    throw new FailedError('refused: tests=tdd needs test_writing=on (the merged settings would have tests=tdd and test_writing=off); nothing written');
  }
}

// Exclusive lock file next to the settings file, so two concurrent writes cannot lose each other's change.
function acquireLock(lockPath) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.closeSync(fs.openSync(lockPath, 'wx'));
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const lockStat = fs.statSync(lockPath, { throwIfNoEntry: false });
      if (lockStat && Date.now() - lockStat.mtimeMs > STALE_LOCK_MS) {
        fs.rmSync(lockPath, { force: true });
        continue;
      }
      if (attempt >= LOCK_ATTEMPTS) throw new FailedError(`settings file is locked (${lockPath}); remove it if no workflow command is running`);
      sleepMilliseconds(LOCK_RETRY_DELAY_MS);
    }
  }
}

// Runs a file operation; a filesystem error (permission, full disk, ...) becomes one line without a stack.
function failureOnFileError(filePath, operation) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof FailedError) throw error;
    const firstLine = String(error.message).split('\n')[0];
    throw new FailedError(`cannot write ${filePath} (${error.code ?? firstLine})`);
  }
}

// A symlinked settings file keeps its link: writes go to the file it points at, even when that file does not exist yet.
function linkTargetPath(filePath) {
  const linkStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!linkStat?.isSymbolicLink()) return filePath;
  if (fs.existsSync(filePath)) return fs.realpathSync(filePath);
  return path.resolve(path.dirname(filePath), fs.readlinkSync(filePath));
}

function applyChanges(parsed, changes) {
  const filePath = targetFilePath(parsed);
  return failureOnFileError(filePath, () => {
    const realPath = linkTargetPath(filePath);
    fs.mkdirSync(path.dirname(realPath), { recursive: true });
    const lockPath = `${realPath}.lock`;
    acquireLock(lockPath);
    try {
      const newSettings = { ...readSettingsFileStrict(realPath), ...changes };
      checkCombination(parsed, changes, newSettings);
      writeSettingsFile(realPath, newSettings);
    } finally {
      fs.rmSync(lockPath, { force: true });
    }
    return filePath;
  });
}

function showCommand(parsed) {
  checkCommandShape(parsed, 1);
  const { values, sources } = effectiveSettings(parsed);
  if (parsed.json) {
    const output = {};
    for (const key of KEYS) output[key] = { value: values[key], source: sources[key] };
    return `${JSON.stringify(output, null, 2)}\n`;
  }
  return `${KEYS.map((key) => `${key}=${values[key]} (${sources[key]})`).join('\n')}\n`;
}

function lineCommand(parsed) {
  checkCommandShape(parsed, 1);
  const { values, sources, ignored, projectProblem } = effectiveSettings(parsed, LINE_GIT_TIMEOUT_MS);
  // ci and flow appear only when a file sets them: a default must not beat the project's own instruction-file
  // Settings line, and a hook can tell by their absence. From the user file they carry "(user)": the project's own
  // Settings line may still override those.
  const shownKeys = KEYS.filter((key) => !PROJECT_ONLY_KEYS.includes(key) || sources[key] !== 'default');
  const pairText = (key) => {
    const userMarker = PROJECT_ONLY_KEYS.includes(key) && sources[key] === 'user' ? '(user)' : '';
    return `${key}=${values[key]}${userMarker}`;
  };
  const overridden = KEYS.filter((key) => sources[key] === 'project');
  let suffix = overridden.length > 0 ? ` (project overrides: ${overridden.join(', ')})` : '';
  if (ignored.length > 0) suffix += ` (ignored: ${ignored.map(([label, keys]) => `${label}: ${keys.join(', ')}`).join('; ')})`;
  if (projectProblem) suffix += ` (project file not read: ${projectProblem})`;
  return `workflow: ${shownKeys.map(pairText).join(' ')}${suffix}\n`;
}

function valuesCommand(parsed) {
  checkCommandShape(parsed, 1);
  const keyLines = KEYS.map((key) => `${key}: ${ALLOWED_VALUES[key].join('|')} (default ${DEFAULTS[key]})`);
  const presetLines = Object.entries(PRESETS).map(([name, preset]) => {
    return `preset ${name}: ${Object.entries(preset).map(([key, value]) => `${key}=${value}`).join(' ')}`;
  });
  return `${[...keyLines, ...presetLines].join('\n')}\n`;
}

function presetCommand(parsed) {
  checkCommandShape(parsed, null);
  const name = parsed.positionals[1];
  if (!name || parsed.positionals.length > 2) throw new UsageError('preset needs exactly one name');
  if (!Object.hasOwn(PRESETS, name)) {
    throw new FailedError(`unknown preset "${name}"; allowed: ${Object.keys(PRESETS).join(', ')}`);
  }
  const filePath = applyChanges(parsed, PRESETS[name]);
  return `preset ${name} written to ${filePath}\n`;
}

function setCommand(parsed) {
  checkCommandShape(parsed, null);
  const pairs = parsed.positionals.slice(1);
  if (pairs.length === 0) throw new UsageError('set needs at least one key=value');
  const changes = {};
  const problems = [];
  for (const rawPair of pairs) {
    // Keys and values are case-insensitive: "Tests=TDD" means tests=tdd.
    const pair = rawPair.toLowerCase();
    const separatorIndex = pair.indexOf('=');
    const [key, value] = separatorIndex < 0 ? [pair, ''] : [pair.slice(0, separatorIndex), pair.slice(separatorIndex + 1)];
    const problem = separatorIndex < 0 ? `"${pair}" is not key=value` : pairProblem(key, value);
    if (problem) problems.push(problem);
    else if (Object.hasOwn(changes, key)) problems.push(`key "${key}" given twice`);
    else changes[key] = value;
  }
  if (problems.length > 0) throw new FailedError(`${problems.join('; ')}. Allowed: ${allowedListText()}`);
  const filePath = applyChanges(parsed, changes);
  return `${Object.keys(changes).length} setting(s) written to ${filePath}\n`;
}

function resetCommand(parsed) {
  checkCommandShape(parsed, 1);
  const filePath = targetFilePath(parsed);
  const existed = fs.existsSync(filePath);
  failureOnFileError(filePath, () => fs.rmSync(filePath, { force: true }));
  return existed ? `removed ${filePath}\n` : `nothing to reset (${filePath} does not exist)\n`;
}

const COMMANDS = { show: showCommand, preset: presetCommand, set: setCommand, reset: resetCommand, line: lineCommand, values: valuesCommand };

function main() {
  try {
    const parsed = parseArguments(process.argv.slice(2));
    const command = COMMANDS[parsed.positionals[0]];
    if (!command) throw new UsageError('unknown or missing command');
    process.stdout.write(command(parsed));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`workflow: ${error.message}\n${USAGE_TEXT}\n`);
      process.exit(USAGE_EXIT_CODE);
    }
    if (error instanceof FailedError) {
      process.stderr.write(`workflow: ${error.message}\n`);
      process.exit(FAILED_EXIT_CODE);
    }
    throw error;
  }
}

main();

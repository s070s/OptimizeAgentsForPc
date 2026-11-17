// Reads and writes the workflow settings (how lenient the agent is: questions, plan, tests, review, commit, push). Usage:
//   node {{agents:config-dir-home}}/scripts/workflow.mjs show [--json]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs preset <strict|balanced|fast|prototype> [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs set key=value [key=value ...] [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs reset [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs line
// Common options: --config-dir <dir> (else env AGENTS_CONFIG_DIR) holds the user file workflow.json; --project selects the
// project file <root>/.agents/project/workflow.json (root = git top-level of the cwd, or --root <dir>).
// Effective values = defaults <- user file <- project file. `line` prints one compact line for session-start hooks; it
// lists ci and flow only when a file sets them, so a project instruction-file `Settings:` line beats a default.
// Exit: 0 ok, 1 invalid key/value, unreadable state or no project root, 2 usage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FAILED_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 50;
const RENAME_RETRY_CODES = ['EPERM', 'EBUSY'];
const GIT_TIMEOUT_MS = 30000;
const SETTINGS_FILE_NAME = 'workflow.json';
const PROJECT_SETTINGS_SUBPATH = path.join('.agents', 'project', SETTINGS_FILE_NAME);
const USAGE_TEXT = 'usage: node workflow.mjs show [--json] | preset <name> [--project] | set key=value ... [--project] '
  + '| reset [--project] | line   (options: --config-dir <dir>, --root <dir>)';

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
const COMMAND_FLAGS = { show: ['json'], preset: ['project'], set: ['project'], reset: ['project'], line: [] };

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

function projectRoot(parsed) {
  if (parsed.root) return path.resolve(parsed.root);
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  if (result.status !== 0) return null;
  return path.resolve(result.stdout.trim());
}

function projectFilePath(parsed, required) {
  const root = projectRoot(parsed);
  if (!root) {
    if (required) throw new FailedError('no project root: run inside a git repository or pass --root <dir>');
    return null;
  }
  return path.join(root, PROJECT_SETTINGS_SUBPATH);
}

// Reads one settings file; keeps only valid pairs and warns on stderr about the rest. Missing file = empty.
function readSettingsFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    process.stderr.write(`workflow: ignoring unreadable ${filePath} (${error.message})\n`);
    return {};
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    process.stderr.write(`workflow: ignoring ${filePath} (not a JSON object)\n`);
    return {};
  }
  const valid = {};
  for (const [key, value] of Object.entries(data)) {
    const problem = pairProblem(key, value);
    if (problem) process.stderr.write(`workflow: ignoring ${key} in ${filePath} (${problem})\n`);
    else valid[key] = value;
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

// Temp file in the same folder, then rename, so a reader never sees half a file. Known keys first in key order,
// then any other entries unchanged.
function writeSettingsFile(filePath, settings) {
  const ordered = {};
  for (const key of KEYS) if (Object.hasOwn(settings, key)) ordered[key] = settings[key];
  for (const [key, value] of Object.entries(settings)) if (!Object.hasOwn(ordered, key)) ordered[key] = value;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(ordered, null, 2)}\n`, 'utf8');
    renameWithRetry(temporaryPath, filePath);
  } catch (error) {
    fs.rmSync(temporaryPath, { force: true });
    throw error;
  }
}

function effectiveSettings(parsed) {
  const user = readSettingsFile(userFilePath(parsed));
  const project = readSettingsFile(projectFilePath(parsed, false));
  const values = {};
  const sources = {};
  for (const key of KEYS) {
    if (Object.hasOwn(project, key)) [values[key], sources[key]] = [project[key], 'project'];
    else if (Object.hasOwn(user, key)) [values[key], sources[key]] = [user[key], 'user'];
    else [values[key], sources[key]] = [DEFAULTS[key], 'default'];
  }
  return { values, sources };
}

// The file a write goes to: the project file with --project, else the user file.
function targetFilePath(parsed) {
  return parsed.project ? projectFilePath(parsed, true) : userFilePath(parsed);
}

function applyChanges(parsed, changes) {
  const filePath = targetFilePath(parsed);
  writeSettingsFile(filePath, { ...readSettingsFileStrict(filePath), ...changes });
  return filePath;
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
  const { values, sources } = effectiveSettings(parsed);
  // ci and flow appear only when a file sets them: a default must not beat the project's own instruction-file
  // Settings line, and a hook can tell by their absence.
  const shownKeys = KEYS.filter((key) => !PROJECT_ONLY_KEYS.includes(key) || sources[key] !== 'default');
  const pairs = shownKeys.map((key) => `${key}=${values[key]}`).join(' ');
  const overridden = KEYS.filter((key) => sources[key] === 'project');
  const suffix = overridden.length > 0 ? ` (project overrides: ${overridden.join(', ')})` : '';
  return `workflow: ${pairs}${suffix}\n`;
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
  for (const pair of pairs) {
    const separatorIndex = pair.indexOf('=');
    const [key, value] = separatorIndex < 0 ? [pair, ''] : [pair.slice(0, separatorIndex), pair.slice(separatorIndex + 1)];
    const problem = separatorIndex < 0 ? `"${pair}" is not key=value` : pairProblem(key, value);
    if (problem) problems.push(problem);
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
  fs.rmSync(filePath, { force: true });
  return existed ? `removed ${filePath}\n` : `nothing to reset (${filePath} does not exist)\n`;
}

const COMMANDS = { show: showCommand, preset: presetCommand, set: setCommand, reset: resetCommand, line: lineCommand };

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

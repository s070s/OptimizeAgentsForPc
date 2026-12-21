// Reads and writes the workflow settings (how lenient the agent is: questions, plan, tests, review, commit, push). Usage:
//   node {{agents:config-dir-home}}/scripts/workflow.mjs show [--json]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs preset <effective|balanced|efficient|prototype> [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs area <planning|tests|review|git>=<effective|balanced|efficient|prototype> ... [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs set key=value [key=value ...] [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs reset [--project]
//   node {{agents:config-dir-home}}/scripts/workflow.mjs line
//   node {{agents:config-dir-home}}/scripts/workflow.mjs values
//   node {{agents:config-dir-home}}/scripts/workflow.mjs review-kind [--base <ref>] [--range <a>..<b>] [--json]
// Common options: --config-dir <dir> (else env AGENTS_CONFIG_DIR) holds the user file workflow.json; --project selects the
// project file <root>/.agents/project/workflow.json (root = git top-level of the cwd, or the main worktree's when a linked
// worktree has no .agents/project of its own, or --root <dir>, which must exist).
// Effective values = defaults <- user file <- project file. `line` prints one compact line for session-start hooks; it
// lists only the keys a file sets (`workflow: defaults` when none; ci and flow marked "(user)" when the user file sets
// them), so a project instruction-file `Settings:` line beats a default, and it names ignored settings and an unread project file. `values` prints every key
// with its allowed values, every area level and the presets. A preset is one level (effective, balanced, efficient,
// prototype) in all four areas; `area` writes one level for single areas and leaves every other key as it is.
// A file that still holds the old test keys (tests=scoped|full|end|related, full_suite, test_writing) is read as its new-key
// equivalent (migrateOldTestKeys); `show` and every write rewrite such a file with the new keys, `line` only reads.
// review_always is a list of globs, read only from the project file (set it with `set review_always=<glob>,<glob> --project`;
// an empty value removes it); it is not in `line`. `review-kind` is read-only: it prints which review (none, off, self, agent)
// the effective settings ask for, for the working tree against HEAD (or --base <ref>), or for each commit of --range <a>..<b>.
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
const RESET_REMOVE_RETRIES = 5;
// A lock older than this was left by a killed writer and is taken over.
const STALE_LOCK_MS = 10000;
const GIT_TIMEOUT_MS = 30000;
const GIT_MAX_BUFFER_BYTES = 256 * 1024 * 1024;
// `line` runs at every session start: a stalled git must not hold the session back.
const LINE_GIT_TIMEOUT_MS = 3000;
// What `line` lists under "ignored" when a whole settings file is skipped.
const WHOLE_FILE_INVALID_JSON = 'whole file (not valid JSON)';
const WHOLE_FILE_NOT_OBJECT = 'whole file (not a JSON object)';
const SETTINGS_FILE_NAME = 'workflow.json';
const PROJECT_SETTINGS_SUBPATH = path.join('.agents', 'project', SETTINGS_FILE_NAME);
const USAGE_TEXT = 'usage: node workflow.mjs show [--json] | preset <name> [--project] | area <area>=<level> ... [--project] '
  + '| set key=value ... [--project] '
  + '| reset [--project] | line | values | review-kind [--base <ref> | --range <a>..<b>] [--json]   '
  + '(options: --config-dir <dir>, --root <dir>)';

// Each key's values most detailed, safest and most time-consuming first (the order `values`, the menus and the skill's
// tables use). Where these differ the safest comes first: push=never does the least but can publish nothing.
const ALLOWED_VALUES = {
  clarify: ['thorough', 'normal', 'blockers', 'off'],
  plan: ['full', 'brief', 'off'],
  requirements: ['full', 'light', 'off'],
  tasks: ['files', 'list', 'off'],
  deadline: ['ask', 'off'],
  implement: ['on', 'off'],
  tests: ['tdd', 'first', 'after', 'off'],
  test_each_task: ['on', 'off'],
  test_end: ['on', 'off'],
  test_scope: ['all', 'related'],
  test_gate: ['commit', 'push', 'off'],
  review: ['strict', 'agent', 'sized', 'self', 'off'],
  review_small: ['40', '80', '150'],
  review_at: ['task', 'auto', 'end', 'push'],
  review_push: ['agent', 'off'],
  commit: ['ask', 'auto', 'off'],
  push: ['never', 'ask', 'auto'],
  docs: ['on', 'off'],
  report: ['full', 'brief'],
  ci: ['github-actions', 'off'],
  flow: ['per-task', 'batch'],
};
const KEYS = Object.keys(ALLOWED_VALUES);

const PROJECT_ONLY_KEYS = ['ci', 'flow'];
// Changed only with `set`: no preset or area writes it.
const SET_ONLY_KEYS = ['deadline'];
// A list of globs instead of a fixed value set: read from the project file only, so it is not in ALLOWED_VALUES.
const REVIEW_ALWAYS_KEY = 'review_always';
const GLOB_LIST_MAX_ENTRIES = 50;
const GLOB_MAX_LENGTH = 200;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const DEFAULTS = {
  clarify: 'normal', plan: 'brief', requirements: 'light', tasks: 'list', deadline: 'off', implement: 'on', tests: 'after',
  test_each_task: 'on', test_end: 'off', test_scope: 'all', test_gate: 'off', review: 'sized', review_small: '80', review_at: 'auto',
  review_push: 'agent', commit: 'auto', push: 'ask', docs: 'on', report: 'brief', ci: 'off', flow: 'per-task',
};
// The one table behind every ready-made choice. Each area has the same five levels: strict = the most thorough value of
// every key, effective = most checks without stopping at each commit, balanced = the defaults, efficient = least usage
// that still ends tested and reviewed once, prototype = almost none.
const LEVEL_NAMES = ['strict', 'effective', 'balanced', 'efficient', 'prototype'];
const AREA_LEVELS = {
  planning: {
    strict: { clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', docs: 'on', report: 'full' },
    effective: { clarify: 'thorough', plan: 'full', requirements: 'full', tasks: 'files', docs: 'on', report: 'full' },
    balanced: { clarify: 'normal', plan: 'brief', requirements: 'light', tasks: 'list', docs: 'on', report: 'brief' },
    efficient: { clarify: 'blockers', plan: 'brief', requirements: 'off', tasks: 'list', docs: 'on', report: 'brief' },
    prototype: { clarify: 'off', plan: 'off', requirements: 'off', tasks: 'off', docs: 'off', report: 'brief' },
  },
  tests: {
    strict: { tests: 'tdd', test_each_task: 'on', test_end: 'on', test_scope: 'all', test_gate: 'commit' },
    effective: { tests: 'tdd', test_each_task: 'on', test_end: 'on', test_scope: 'all', test_gate: 'push' },
    balanced: { tests: 'after', test_each_task: 'on', test_end: 'off', test_scope: 'all', test_gate: 'off' },
    // Tests written first, none run while working, the whole suite once after the last task.
    efficient: { tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'all', test_gate: 'off' },
    prototype: { tests: 'off', test_each_task: 'off', test_end: 'off', test_scope: 'related', test_gate: 'off' },
  },
  review: {
    strict: { review: 'strict', review_small: '40', review_at: 'task', review_push: 'agent' },
    effective: { review: 'agent', review_small: '80', review_at: 'task', review_push: 'agent' },
    balanced: { review: 'sized', review_small: '80', review_at: 'auto', review_push: 'agent' },
    // One review over the whole diff after the last task, none added before a push.
    efficient: { review: 'sized', review_small: '80', review_at: 'end', review_push: 'off' },
    prototype: { review: 'off', review_small: '80', review_at: 'auto', review_push: 'off' },
  },
  git: {
    strict: { commit: 'ask', push: 'ask' },
    effective: { commit: 'auto', push: 'ask' },
    balanced: { commit: 'auto', push: 'ask' },
    efficient: { commit: 'auto', push: 'ask' },
    prototype: { commit: 'auto', push: 'never' },
  },
};
const AREA_NAMES = Object.keys(AREA_LEVELS);
// A preset is its level in every area plus implement=on: all 18 ceremony keys in key order, never ci or flow (those
// describe the project, not the leniency) nor deadline (the owner's own choice).
function presetOfLevel(levelName) {
  const merged = Object.assign({ implement: 'on' }, ...AREA_NAMES.map((areaName) => AREA_LEVELS[areaName][levelName]));
  const ceremonyKeys = KEYS.filter((key) => !PROJECT_ONLY_KEYS.includes(key) && !SET_ONLY_KEYS.includes(key));
  return Object.fromEntries(ceremonyKeys.map((key) => [key, merged[key]]));
}
// Two strategies that are no area level: balanced with a few keys changed.
const VARIANT_CHANGES = {
  tdd: { tests: 'tdd', test_end: 'on' },
  autonomous: { clarify: 'blockers' },
};
// Every strategy, most thorough first.
const PRESET_NAMES = ['strict', 'effective', 'tdd', 'balanced', 'autonomous', 'efficient', 'prototype'];
const PRESETS = Object.fromEntries(PRESET_NAMES.map((name) => [name,
  LEVEL_NAMES.includes(name) ? presetOfLevel(name) : { ...presetOfLevel('balanced'), ...VARIANT_CHANGES[name] }]));
// The old test keys (tests=scoped|full|end|related, full_suite, test_writing) and the new keys they become.
const OLD_TESTS_VALUES = ['scoped', 'full', 'end', 'related'];
// A mapping without "tests" drops the key, so writing falls back to its default.
const OLD_TESTS_MAPPING = {
  scoped: { test_each_task: 'on', test_end: 'off' },
  full: { test_each_task: 'on', test_end: 'on', test_scope: 'all' },
  tdd: { tests: 'tdd', test_each_task: 'on', test_end: 'on', test_scope: 'all' },
  end: { tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'all' },
  related: { tests: 'first', test_each_task: 'off', test_end: 'on', test_scope: 'related' },
  off: { test_each_task: 'off', test_end: 'off' },
};
const OLD_FULL_SUITE_VALUES = ['commit', 'push', 'end', 'auto', 'never'];
const OLD_TEST_WRITING_VALUES = ['on', 'off'];
// Flags each command accepts besides --config-dir and --root.
const COMMAND_FLAGS = {
  show: ['json'], preset: ['project'], area: ['project'], set: ['project'], reset: ['project'], line: [], values: [],
  'review-kind': ['json', 'base', 'range'],
};
const VALUE_OPTIONS = { '--config-dir': 'configDir', '--root': 'root', '--base': 'base', '--range': 'range' };

// review-kind: each risky label with the path patterns (forward slashes, case-insensitive) that make a diff need the
// agent review whatever its size. The project's review_always globs add the label PROJECT_LIST_LABEL.
const PROJECT_LIST_LABEL = 'project list';
// The words of a file name: camelCase and every non-alphanumeric character split it ("TokenStore.cs" -> token, store, cs).
function fileNameWords(filePath) {
  const baseName = filePath.slice(filePath.lastIndexOf('/') + 1);
  return baseName.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
// A path test by whole words, not substrings: "authors.md" and "tokenizer.js" are no auth and token files, while
// "auth.js", "token-store.ts" and "security.md" are. A name that runs the word into another one ("tokenstore.ts") is missed.
function fileNameHasWord(wordList) {
  const words = new Set(wordList);
  return { test: (filePath) => fileNameWords(filePath).some((word) => words.has(word)) };
}
const SECURITY_NAME_WORDS = [
  'guard', 'guards', 'permission', 'permissions', 'auth', 'authn', 'authz', 'oauth', 'oauth2', 'authentication', 'authorization',
  'authorize', 'authorized', 'authorizer', 'authorizes', 'authenticate', 'authenticated', 'authenticator', 'authorizations',
  'unauthorized', 'unauthenticated', 'jwt', 'csrf', 'xsrf',
  'secret', 'secrets', 'credential', 'credentials', 'token', 'tokens', 'password', 'passwords', 'crypto', 'cryptography', 'security',
];
// deploy.sh, release.config.js: a file whose name starts with the word; notes and docs about a release are no release step.
const DEPLOY_NAME_WORDS = new Set(['deploy', 'deploys', 'deployment', 'deployments', 'release', 'releases', 'deployer', 'releaser']);
const DOCUMENT_EXTENSION = /\.(md|mdx|txt|rst)$/i;
const deployScriptName = { test: (filePath) => DEPLOY_NAME_WORDS.has(fileNameWords(filePath)[0]) && !DOCUMENT_EXTENSION.test(filePath) };
const RISKY_PATHS = [
  {
    label: 'guard and hook code',
    patterns: [
      /(^|\/)hooks\//i,
      /(^|\/)policy\//i,
      /(^|\/)(auth|security|secrets?|permissions?|guards?|\.husky|\.githooks)\//i,
      fileNameHasWord(SECURITY_NAME_WORDS),
      /(^|\/)[^/]*hooks?[^/]*\.(json|ya?ml|toml)$/i,
    ],
  },
  {
    label: 'agent and permission config',
    patterns: [
      /(^|\/)(settings(\.local)?\.json|opencode\.jsonc?)$/i,
      /(^|\/)(\.claude|\.codex|\.copilot|clients\/[^/]+\/files)\/(.*\/)?config\.toml$/i,
    ],
  },
  {
    // What an agent reads as its rules: a wrong sentence here reaches every session, whatever the diff size.
    label: 'agent instructions',
    patterns: [
      /(^|\/)(CLAUDE|AGENTS|GEMINI)(\.local)?\.md$/,
      /(^|\/)\.(claude|codex|copilot|opencode)\//i,
      /(^|\/)\.github\/(copilot-instructions\.md|instructions\/)/i,
      /(^|\/)skills\/[^/]+\/SKILL\.md$/i,
    ],
  },
  { label: 'installer', patterns: [/(^|\/)(install|uninstall|setup|bootstrap)[^/]*\.(ps1|sh|cmd|bat|mjs|js|py)$/i, /(^|\/)installer\//i] },
  { label: 'migration', patterns: [/(^|\/)migrations?\//i, /\.sql$/i] },
  {
    label: 'deploy and CI',
    patterns: [/(^|\/)\.github\/workflows\//i, deployScriptName, /(^|\/)dockerfile[^/]*$/i, /(^|\/)docker-compose[^/]*$/i, /\.tf$/i,
      /(^|\/)(\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile)$/i],
  },
  {
    label: 'dependency lock',
    patterns: [/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|Cargo\.lock|packages\.lock\.json|Directory\.Packages\.props|go\.sum)$/i],
  },
  {
    label: 'dependency manifest',
    patterns: [
      /(^|\/)(package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|go\.mod|Cargo\.toml|Directory\.Build\.props|Gemfile|composer\.json)$/i,
      /\.(csproj|fsproj|vbproj)$/i,
    ],
  },
];
const BINARY_SNIFF_BYTES = 8000;
const NEWLINE_BYTE = 10;
const SHORT_SHA_LENGTH = 7;
const READ_CHUNK_BYTES = 64 * 1024;
const GLOB_MAX_DOUBLE_STARS = 4;

class UsageError extends Error {}
class FailedError extends Error {}

function parseArguments(argv) {
  const parsed = { positionals: [], project: false, json: false, configDir: null, root: null, base: null, range: null };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--project') parsed.project = true;
    else if (argument === '--json') parsed.json = true;
    else if (Object.hasOwn(VALUE_OPTIONS, argument)) {
      const value = argv[index + 1];
      if (value === undefined) throw new UsageError(`${argument} needs a value`);
      parsed[VALUE_OPTIONS[argument]] = value;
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
  for (const flag of ['json', 'project', 'base', 'range']) {
    // An empty value ("--base ''") is still given.
    const isGiven = parsed[flag] !== null && parsed[flag] !== false;
    if (isGiven && !COMMAND_FLAGS[command].includes(flag)) throw new UsageError(`${command} does not take --${flag}`);
  }
}

function allowedListText() {
  const fixedValues = KEYS.map((key) => `${key}: ${ALLOWED_VALUES[key].join('|')}`);
  return [...fixedValues, `${REVIEW_ALWAYS_KEY}: comma-separated globs, only with --project`].join('; ');
}

// Returns an error text for a bad key/value pair, or null when it is allowed.
function pairProblem(key, value) {
  if (!Object.hasOwn(ALLOWED_VALUES, key)) return `unknown key "${key}"`;
  if (!ALLOWED_VALUES[key].includes(value)) return `invalid value "${value}" for ${key}`;
  return null;
}

// Returns an error text for a bad review_always list (1 to 50 globs), or null when it is valid.
function globListProblem(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > GLOB_LIST_MAX_ENTRIES) {
    return `${REVIEW_ALWAYS_KEY} must be a list of 1 to ${GLOB_LIST_MAX_ENTRIES} globs`;
  }
  const badGlob = value.find((glob) => {
    if (typeof glob !== 'string' || glob === '' || glob.length > GLOB_MAX_LENGTH) return true;
    return CONTROL_CHARACTERS.test(glob) || glob.includes('\\') || (glob.match(/\*\*/g) ?? []).length > GLOB_MAX_DOUBLE_STARS;
  });
  if (badGlob === undefined) return null;
  return `invalid glob ${JSON.stringify(badGlob)} in ${REVIEW_ALWAYS_KEY} (non-empty text, at most ${GLOB_MAX_LENGTH} characters, `
    + `forward slashes, at most ${GLOB_MAX_DOUBLE_STARS} "**")`;
}

// Problem text for one settings-file entry; the list key is valid only in the project file (allowList).
function entryProblem(key, value, allowList) {
  if (key !== REVIEW_ALWAYS_KEY) return pairProblem(key, value);
  if (!allowList) return `${REVIEW_ALWAYS_KEY} is read only from the project file`;
  return globListProblem(value);
}

function userFilePath(parsed) {
  const configDir = parsed.configDir ?? process.env.AGENTS_CONFIG_DIR;
  if (!configDir) throw new UsageError('no config dir: pass --config-dir <dir> or set AGENTS_CONFIG_DIR');
  // A quoted "~/..." is not expanded by the shell, so expand it here.
  const expanded = /^~(?=$|[\\/])/.test(configDir) ? os.homedir() + configDir.slice(1) : configDir;
  if (!path.isAbsolute(expanded)) throw new FailedError(`config dir must be an absolute path: ${configDir}`);
  return path.join(expanded, SETTINGS_FILE_NAME);
}

function gitErrorReason(error) {
  return { ENOENT: 'git not found', ETIMEDOUT: 'git timed out' }[error.code] ?? `git failed (${error.code})`;
}

// Returns { root, problem }: root is null outside a git repository (problem null) or when git itself failed (problem
// names why). An explicit --root must be an existing folder; this script never creates the project folder.
function findProjectRoot(parsed, gitTimeoutMs) {
  if (parsed.root) {
    const rootPath = path.resolve(parsed.root);
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) throw new FailedError(`no such folder: ${parsed.root}`);
    return { root: rootPath, problem: null };
  }
  // One call gives the top level and the common git dir (git 2.31 and later).
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', timeout: gitTimeoutMs });
  if (result.error) return { root: null, problem: gitErrorReason(result.error) };
  if (result.status !== 0) return { root: null, problem: null };
  const [top, commonDir = null] = result.stdout.trim().split('\n').map((line) => line.trim());
  return { root: path.resolve(top), commonDir: commonDir && path.resolve(commonDir), problem: null };
}

// A linked worktree has no copy of an uncommitted, ignored or local .agents/project, so when its own folder is missing
// the main worktree's folder is used (the parent of the common git dir). The worktree's own folder wins when it exists.
function projectFolderRoot(top, commonDir) {
  if (fs.existsSync(path.join(top, '.agents', 'project'))) return top;
  if (!commonDir || path.basename(commonDir) !== '.git') return top;
  const mainTop = path.dirname(commonDir);
  return fs.existsSync(path.join(mainTop, '.agents', 'project')) ? mainTop : top;
}

// Returns { filePath, problem }; filePath is null when there is no project root (an error when `required`).
function projectFileLookup(parsed, required, gitTimeoutMs = GIT_TIMEOUT_MS) {
  const { root, commonDir, problem } = findProjectRoot(parsed, gitTimeoutMs);
  if (!root && required) {
    const reason = problem ?? 'run inside a git repository';
    throw new FailedError(`no project root: ${reason} or pass --root <dir>`);
  }
  // An explicit --root is used as given; git's top level may be a linked worktree without the folder.
  const folderRoot = root && !parsed.root ? projectFolderRoot(root, commonDir) : root;
  return { filePath: folderRoot ? path.join(folderRoot, PROJECT_SETTINGS_SUBPATH) : null, problem, root };
}

// True when the file was written for the old test keys: it has full_suite or test_writing, or a tests value only the old
// keys had. tests=tdd or tests=off alone is read as the new meaning, so a value just set is never converted again.
function isOldTestFile(settings) {
  if (Object.hasOwn(settings, 'full_suite') || Object.hasOwn(settings, 'test_writing')) return true;
  return OLD_TESTS_VALUES.includes(settings.tests);
}

// The new keys the old full_suite value stands for; scope is the test_scope the file ends up with.
function derivedFromFullSuite(fullSuite, scope) {
  if (fullSuite === 'never') return scope === 'related' ? {} : { test_end: 'off' };
  if (fullSuite === 'end') return { test_end: 'on', test_scope: 'all' };
  if (fullSuite === 'commit' || fullSuite === 'push') return { test_gate: fullSuite };
  return {};
}

function isSameSettings(first, second) {
  const firstKeys = Object.keys(first);
  const hasSameKeys = firstKeys.length === Object.keys(second).length && firstKeys.every((key) => Object.hasOwn(second, key));
  return hasSameKeys && firstKeys.every((key) => JSON.stringify(first[key]) === JSON.stringify(second[key]));
}

// Maps the old test keys of ONE settings file to the new ones: { settings: new object, changed }. A file in the new style,
// and any entry that is unknown or invalid, stays as it is; new keys the file already has win over derived ones.
function migrateOldTestKeys(settings) {
  if (!isOldTestFile(settings)) return { settings, changed: false };
  const result = { ...settings };
  let derived = {};
  const hasOldTestsValue = typeof settings.tests === 'string' && Object.hasOwn(OLD_TESTS_MAPPING, settings.tests);
  if (hasOldTestsValue) {
    derived = { ...OLD_TESTS_MAPPING[settings.tests] };
    if (!Object.hasOwn(derived, 'tests')) delete result.tests;
  }
  const fullSuiteIsOld = OLD_FULL_SUITE_VALUES.includes(settings.full_suite);
  if (fullSuiteIsOld) {
    const scope = settings.test_scope ?? derived.test_scope;
    derived = { ...derived, ...derivedFromFullSuite(settings.full_suite, scope) };
    delete result.full_suite;
  }
  if (OLD_TEST_WRITING_VALUES.includes(settings.test_writing)) {
    if (settings.test_writing === 'off') derived.tests = 'off';
    delete result.test_writing;
  }
  for (const [key, value] of Object.entries(derived)) {
    const isWinningNewKey = key !== 'tests' && Object.hasOwn(settings, key);
    if (!isWinningNewKey) result[key] = value;
  }
  return { settings: result, changed: !isSameSettings(settings, result) };
}

// Reads one settings file; keeps only valid pairs and warns on stderr about the rest (unless quiet), adding the keys it
// ignored to ignoredKeys. Missing file = empty. allowList: the file may hold review_always (the project file).
function readSettingsFile(filePath, { ignoredKeys = [], quiet = false, allowList = false } = {}) {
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
  for (const [key, value] of Object.entries(migrateOldTestKeys(data).settings)) {
    const problem = entryProblem(key, value, allowList);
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
  for (const key of [...KEYS, REVIEW_ALWAYS_KEY]) if (Object.hasOwn(settings, key)) setOwnProperty(ordered, key, settings[key]);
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

// Also returns the project root (null outside git; found once and reused by review-kind), the project's review_always list (null when unset), the ignored keys per file (labelled "user file" /
// "project file") and why the project file was not looked up (git trouble), for `line`.
function effectiveSettings(parsed, gitTimeoutMs = GIT_TIMEOUT_MS) {
  const ignoredUser = [];
  const ignoredProject = [];
  const user = readSettingsFile(userFilePath(parsed), { ignoredKeys: ignoredUser });
  const projectLookup = projectFileLookup(parsed, false, gitTimeoutMs);
  const project = readSettingsFile(projectLookup.filePath, { ignoredKeys: ignoredProject, allowList: true });
  const ignored = [['user file', ignoredUser], ['project file', ignoredProject]].filter(([, keys]) => keys.length > 0);
  const reviewAlways = project[REVIEW_ALWAYS_KEY] ?? null;
  return { ...mergeLayers(user, project), reviewAlways, ignored, projectProblem: projectLookup.problem, projectRoot: projectLookup.root };
}

// The file a write goes to: the project file with --project, else the user file.
function targetFilePath(parsed) {
  return parsed.project ? projectFileLookup(parsed, true).filePath : userFilePath(parsed);
}

// Takes over a stale lock only while it is still the one that was seen: a waiter that lost the race finds a fresh lock
// (another mtime) and leaves it alone.
function removeLockIfUnchanged(lockPath, seenMtimeMs) {
  const currentStat = fs.statSync(lockPath, { throwIfNoEntry: false });
  if (currentStat && currentStat.mtimeMs === seenMtimeMs) fs.rmSync(lockPath, { force: true });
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
        removeLockIfUnchanged(lockPath, lockStat.mtimeMs);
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

// Runs the operation while holding the settings file's lock.
function withLock(realPath, operation) {
  const lockPath = `${realPath}.lock`;
  acquireLock(lockPath);
  try {
    return operation();
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
}

function applyChanges(parsed, changes) {
  const filePath = targetFilePath(parsed);
  return failureOnFileError(filePath, () => {
    const realPath = linkTargetPath(filePath);
    fs.mkdirSync(path.dirname(realPath), { recursive: true });
    return withLock(realPath, () => {
      const newSettings = { ...migrateOldTestKeys(readSettingsFileStrict(realPath)).settings, ...changes };
      // An undefined change removes the key.
      for (const key of Object.keys(changes)) if (changes[key] === undefined) delete newSettings[key];
      writeSettingsFile(realPath, newSettings);
      return filePath;
    });
  });
}

// Rewrites a settings file that still holds the old test keys, under the lock of a normal write. A file that is missing,
// unreadable or already new is left alone; a failed rewrite only warns, because the migrated values are still shown.
function rewriteMigratedFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return;
  try {
    failureOnFileError(filePath, () => {
      const realPath = linkTargetPath(filePath);
      withLock(realPath, () => {
        const { settings, changed } = migrateOldTestKeys(readSettingsFileStrict(realPath));
        if (changed) writeSettingsFile(realPath, settings);
      });
    });
  } catch (error) {
    if (!(error instanceof FailedError)) throw error;
    process.stderr.write(`workflow: not rewriting ${filePath} (${error.message})\n`);
  }
}

function showCommand(parsed) {
  checkCommandShape(parsed, 1);
  rewriteMigratedFile(userFilePath(parsed));
  rewriteMigratedFile(projectFileLookup(parsed, false).filePath);
  const { values, sources, reviewAlways } = effectiveSettings(parsed);
  if (parsed.json) {
    const output = {};
    for (const key of KEYS) output[key] = { value: values[key], source: sources[key] };
    if (reviewAlways) output[REVIEW_ALWAYS_KEY] = { value: reviewAlways, source: 'project' };
    return `${JSON.stringify(output, null, 2)}\n`;
  }
  const lines = KEYS.map((key) => `${key}=${values[key]} (${sources[key]})`);
  if (reviewAlways) lines.push(`${REVIEW_ALWAYS_KEY} = ${reviewAlways.length} globs (project)`);
  return `${lines.join('\n')}\n`;
}

function lineCommand(parsed) {
  checkCommandShape(parsed, 1);
  const { values, sources, ignored, projectProblem } = effectiveSettings(parsed, LINE_GIT_TIMEOUT_MS);
  // Only the keys a file sets appear; every other key is at its default, which the rules and the workflow skill state.
  // For ci and flow this also keeps a default from beating the project's own instruction-file Settings line, and a hook
  // can tell by their absence. From the user file they carry "(user)": the project's own Settings line may still override those.
  const shownKeys = KEYS.filter((key) => sources[key] !== 'default');
  const pairText = (key) => {
    const userMarker = PROJECT_ONLY_KEYS.includes(key) && sources[key] === 'user' ? '(user)' : '';
    return `${key}=${values[key]}${userMarker}`;
  };
  const overridden = KEYS.filter((key) => sources[key] === 'project');
  let suffix = overridden.length > 0 ? ` (project overrides: ${overridden.join(', ')})` : '';
  if (ignored.length > 0) suffix += ` (ignored: ${ignored.map(([label, keys]) => `${label}: ${keys.join(', ')}`).join('; ')})`;
  if (projectProblem) suffix += ` (project file not read: ${projectProblem})`;
  const pairs = shownKeys.length > 0 ? shownKeys.map(pairText).join(' ') : 'defaults';
  return `workflow: ${pairs}${suffix}\n`;
}

function valuesCommand(parsed) {
  checkCommandShape(parsed, 1);
  const keyLines = KEYS.map((key) => `${key}: ${ALLOWED_VALUES[key].join('|')} (default ${DEFAULTS[key]})`);
  const areaLines = AREA_NAMES.flatMap((areaName) => LEVEL_NAMES.map((levelName) => {
    const pairs = Object.entries(AREA_LEVELS[areaName][levelName]).map(([key, value]) => `${key}=${value}`);
    return `area ${areaName} ${levelName}: ${pairs.join(' ')}`;
  }));
  const variantText = Object.entries(VARIANT_CHANGES)
    .map(([name, changes]) => `${name}: balanced with ${Object.entries(changes).map(([key, value]) => `${key}=${value}`).join(' ')}`);
  const presetLine = `presets: ${PRESET_NAMES.join('|')} (a level name: that level in every area, plus implement=on; ${variantText.join('; ')})`;
  const listLine = `${REVIEW_ALWAYS_KEY}: list of globs, project file only (set review_always=<glob>,<glob> --project; `
    + '* within a path segment, ** across segments, ? one character; an empty value removes it; no default)';
  return `${[...keyLines, listLine, ...areaLines, presetLine].join('\n')}\n`;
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

// Problem text for one "area=level" word, or null when it names a known area and level.
function areaPairProblem(pair, areaName, levelName) {
  if (!pair.includes('=')) return `"${pair}" is not area=level`;
  if (!Object.hasOwn(AREA_LEVELS, areaName)) return `unknown area "${areaName}"`;
  if (!LEVEL_NAMES.includes(levelName)) return `unknown level "${levelName}" for area ${areaName}`;
  return null;
}

// Writes one level for each named area; keys of other areas, implement, ci and flow stay as they are.
function areaCommand(parsed) {
  checkCommandShape(parsed, null);
  const pairs = parsed.positionals.slice(1);
  if (pairs.length === 0) throw new UsageError('area needs at least one area=level');
  const changes = {};
  const seenAreas = [];
  const problems = [];
  for (const rawPair of pairs) {
    // Like `set`, case-insensitive: "Review=EFFICIENT" means review=efficient.
    const pair = rawPair.toLowerCase();
    const separatorIndex = pair.indexOf('=');
    const [areaName, levelName] = [pair.slice(0, separatorIndex), pair.slice(separatorIndex + 1)];
    const problem = areaPairProblem(pair, areaName, levelName);
    if (problem) problems.push(problem);
    else if (seenAreas.includes(areaName)) problems.push(`area "${areaName}" given twice`);
    else {
      seenAreas.push(areaName);
      Object.assign(changes, AREA_LEVELS[areaName][levelName]);
    }
  }
  if (problems.length > 0) {
    throw new FailedError(`${problems.join('; ')}. Areas: ${AREA_NAMES.join(', ')}; levels: ${LEVEL_NAMES.join(', ')}`);
  }
  const filePath = applyChanges(parsed, changes);
  return `${seenAreas.length} area(s) written to ${filePath}\n`;
}

// The list from "glob,glob"; an empty text gives undefined, which removes the key.
function globListFromText(text) {
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed.split(',').map((glob) => glob.trim());
}

function setPairProblem(parsed, key, value, rawValue) {
  if (key !== REVIEW_ALWAYS_KEY) return pairProblem(key, value);
  if (!parsed.project) return `${REVIEW_ALWAYS_KEY} is a project setting: add --project`;
  const globs = globListFromText(rawValue);
  return globs === undefined ? null : globListProblem(globs);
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
    // Globs keep their case, so the list key reads its value from the raw pair.
    const rawValue = rawPair.slice(separatorIndex + 1);
    const problem = separatorIndex < 0 ? `"${pair}" is not key=value` : setPairProblem(parsed, key, value, rawValue);
    if (problem) problems.push(problem);
    else if (Object.hasOwn(changes, key)) problems.push(`key "${key}" given twice`);
    else changes[key] = key === REVIEW_ALWAYS_KEY ? globListFromText(rawValue) : value;
  }
  if (problems.length > 0) throw new FailedError(`${problems.join('; ')}. Allowed: ${allowedListText()}`);
  const filePath = applyChanges(parsed, changes);
  return `${Object.keys(changes).length} setting(s) written to ${filePath}\n`;
}

function resetCommand(parsed) {
  checkCommandShape(parsed, 1);
  const filePath = targetFilePath(parsed);
  // Like a write, a reset follows a symlink to its target and holds the lock, so it cannot race a `set`.
  const existed = fs.existsSync(filePath);
  failureOnFileError(filePath, () => {
    const realPath = linkTargetPath(filePath);
    if (!fs.existsSync(path.dirname(realPath))) return;
    withLock(realPath, () => fs.rmSync(realPath, { force: true, maxRetries: RESET_REMOVE_RETRIES, retryDelay: LOCK_RETRY_DELAY_MS }));
  });
  return existed ? `removed ${filePath}\n` : `nothing to reset (${filePath} does not exist)\n`;
}

function runGit(workingDir, args, input = undefined) {
  const result = spawnSync('git', args, { cwd: workingDir, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER_BYTES, input });
  if (result.error) throw new FailedError(gitErrorReason(result.error));
  if (result.status !== 0) throw new FailedError(`git ${args[0]} failed: ${result.stderr.trim().split('\n')[0]}`);
  return result.stdout;
}

// * stays inside a path segment, ** crosses segments ("**/" also matches no folder), ? is one character; case-insensitive.
function globToRegExp(rawGlob) {
  // Repeated "**/" and longer star runs mean the same as one, and would only make the regex slower.
  const glob = rawGlob.replace(/(\*\*\/)+/g, '**/').replace(/\*{3,}/g, '**');
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    if (glob.startsWith('**/', index)) {
      source += '(?:.*/)?';
      index += 2;
    } else if (glob.startsWith('**', index)) {
      source += '.*';
      index += 1;
    } else if (glob[index] === '*') source += '[^/]*';
    else if (glob[index] === '?') source += '[^/]';
    else source += glob[index].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'i');
}

// The label of the first risky group the path falls in, or null.
function riskLabel(filePath, projectMatchers) {
  const group = RISKY_PATHS.find(({ patterns }) => patterns.some((pattern) => pattern.test(filePath)));
  if (group) return group.label;
  return projectMatchers.some((matcher) => matcher.test(filePath)) ? PROJECT_LIST_LABEL : null;
}

// `git diff --numstat -z -M` records: "added<TAB>deleted<TAB>path<NUL>"; a binary file has "-" for both counts; a
// rename has an empty path, then "old<NUL>new<NUL>" (a pure move counts 0 lines).
function parseNumstat(output) {
  const tokens = output.split('\0');
  const changes = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] === '') continue;
    const [added, deleted, ...pathParts] = tokens[index].split('\t');
    const binary = added === '-';
    const change = { path: pathParts.join('\t'), oldPath: null, added: binary ? 0 : Number(added), deleted: binary ? 0 : Number(deleted), binary };
    if (change.path === '') {
      [change.oldPath, change.path] = [tokens[index + 1], tokens[index + 2]];
      index += 2;
    }
    changes.push(change);
  }
  return changes;
}

// Counts the lines of an open file in chunks. Returns null for a binary file (a NUL in the first bytes).
function countLinesOfFile(descriptor) {
  const buffer = Buffer.alloc(READ_CHUNK_BYTES);
  let newlines = 0;
  let lastByte = null;
  let isFirstRead = true;
  for (;;) {
    const bytesRead = fs.readSync(descriptor, buffer, 0, isFirstRead ? BINARY_SNIFF_BYTES : buffer.length, null);
    if (bytesRead === 0) break;
    const chunk = buffer.subarray(0, bytesRead);
    if (isFirstRead && chunk.includes(0)) return null;
    isFirstRead = false;
    for (const byte of chunk) if (byte === NEWLINE_BYTE) newlines += 1;
    lastByte = chunk[bytesRead - 1];
  }
  return newlines + (lastByte !== null && lastByte !== NEWLINE_BYTE ? 1 : 0);
}

// An untracked file counts all its lines as added. A folder (a nested repository) or a link is not read: it counts as a
// changed file with 0 lines and is named in the reason. A file that cannot be read stops the command.
function untrackedChange(top, name) {
  const change = { path: name, oldPath: null, added: 0, deleted: 0, binary: false, unread: false };
  const fullPath = path.join(top, name);
  if (!fs.lstatSync(fullPath, { throwIfNoEntry: false })?.isFile()) return { ...change, unread: true };
  try {
    const descriptor = fs.openSync(fullPath, 'r');
    try {
      const lineCount = countLinesOfFile(descriptor);
      return lineCount === null ? { ...change, binary: true } : { ...change, added: lineCount };
    } finally {
      fs.closeSync(descriptor);
    }
  } catch (error) {
    throw new FailedError(`cannot read ${name} (${error.code ?? String(error.message).split('\n')[0]})`);
  }
}

function emptyTreeSha(top) {
  return runGit(top, ['hash-object', '-t', 'tree', '--stdin'], '').trim();
}

function hasHead(top) {
  return spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: top, timeout: GIT_TIMEOUT_MS, stdio: 'ignore' }).status === 0;
}

// The tracked files' changes against HEAD, or against the empty tree in a repository with no commit yet. HEAD is tried
// first and the no-commit case is looked up only when that fails, so the usual run spends no extra git call on it.
function trackedChangesAgainstHead(top) {
  const args = ['diff', '--numstat', '-z', '-M', 'HEAD', '--'];
  const result = spawnSync('git', args, { cwd: top, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER_BYTES });
  if (!result.error && result.status === 0) return parseNumstat(result.stdout);
  if (hasHead(top)) return parseNumstat(runGit(top, args));
  return parseNumstat(runGit(top, ['diff', '--numstat', '-z', '-M', emptyTreeSha(top), '--']));
}

// The working tree (staged, unstaged and untracked files that are not ignored) against a ref; without a ref, against
// HEAD, or against the empty tree in a repository with no commit yet.
function workingTreeChanges(top, ref) {
  const tracked = ref ? parseNumstat(runGit(top, ['diff', '--numstat', '-z', '-M', ref, '--'])) : trackedChangesAgainstHead(top);
  const untracked = runGit(top, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  return [...tracked, ...untracked.map((name) => untrackedChange(top, name))];
}

// Every commit of a range, oldest first, in one git call: [{ sha, changes }]. Each commit is shown against its first
// parent (a root commit against the empty tree); git log shows no files for a merge, so those get mergeChanges.
// Output: SOH, "<sha> <parents>", NUL, then the numstat records of that commit.
function commitsOfRange(top, range) {
  const output = runGit(top, ['log', '--reverse', '--root', '-z', '-M', '--numstat', '--format=%x01%H %P', range, '--']);
  return output.split('\x01').filter(Boolean).map((chunk) => {
    const headerEnd = chunk.indexOf('\0');
    const [sha, ...parents] = chunk.slice(0, headerEnd).split(' ').filter(Boolean);
    const changes = parents.length > 1 ? mergeChanges(top, sha, parents) : parseNumstat(chunk.slice(headerEnd + 1).replace(/^\n/, ''));
    return { sha, changes };
  });
}

// A merge counts only the files that differ from every parent (a conflict resolution, or a change made in the merge
// itself): a file taken whole from one side was reviewed with that side's commits and is not read again.
function mergeChanges(top, sha, parents) {
  const [first, ...others] = parents.map((parent) => parseNumstat(runGit(top, ['diff', '--numstat', '-z', '-M', parent, sha, '--'])));
  const otherPaths = others.map((changes) => new Set(changes.map((change) => change.path)));
  return first.filter((change) => otherPaths.every((paths) => paths.has(change.path)));
}

function kindAndReason(review, facts) {
  const { lines, files, limit, risky, binaryPaths, unreadPaths, docsOnly } = facts;
  if (files === 0) return ['none', 'no changes'];
  if (review === 'off' || review === 'self') return [review, `review=${review}`];
  if (review !== 'sized') return ['agent', `review=${review}`];
  const binaryNote = binaryPaths.length > 0 ? `, binary (0 lines): ${binaryPaths.join(', ')}` : '';
  const unreadNote = unreadPaths.length > 0 ? `, not read (folder or link): ${unreadPaths.join(', ')}` : '';
  const notes = `${binaryNote}${unreadNote}`;
  if (risky.length > 0) {
    const more = risky.length > 1 ? ` +${risky.length - 1} more` : '';
    return ['agent', `risky path ${risky[0].path} (${risky[0].label})${more}${notes}`];
  }
  const size = `${lines} changed lines in ${files} file${files === 1 ? '' : 's'} (limit ${limit})`;
  // The owner's rule: a docs-only change gets a self-review whatever its size.
  if (docsOnly) return ['self', `docs only, ${size}`];
  return lines > limit ? ['agent', `${size}${notes}`] : ['self', `${size}, no risky path${notes}`];
}

// Documentation: a markdown or reStructuredText file (not .txt: requirements.txt and data files are no prose; code under
// docs/ is no prose either), but not what an agent reads as its rules (rules, skills, agents, commands, instructions and prompts
// folders), which the risky list and a reviewer pass cover.
const DOCS_PATH = /\.(md|mdx|rst)$/i;
const AGENT_STEERING_FOLDER = /(^|\/)(\.agents\/project|rules|skills|agents|commands|instructions|prompts)\//i;
function isDocsPath(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  return DOCS_PATH.test(normalized) && !AGENT_STEERING_FOLDER.test(normalized);
}

// True when every changed file (a rename: old and new path) is documentation, none is binary or unread, and none is risky.
function isDocsOnly(changes, risky) {
  if (changes.length === 0 || risky.length > 0) return false;
  return changes.every((change) => !change.binary && !change.unread
    && isDocsPath(change.path) && (change.oldPath === null || isDocsPath(change.oldPath)));
}

// A rename is risky when its old or its new path is; the entry names the path that matched.
function riskyEntry(change, projectMatchers) {
  for (const candidate of [change.path, change.oldPath]) {
    const label = candidate === null ? null : riskLabel(candidate.replaceAll('\\', '/'), projectMatchers);
    if (label !== null) return { path: candidate, label };
  }
  return null;
}

// The review one diff gets: { kind, reason, lines, files, limit, risky }.
function decideReview(values, reviewAlways, changes) {
  const projectMatchers = (reviewAlways ?? []).map(globToRegExp);
  const risky = changes.map((change) => riskyEntry(change, projectMatchers)).filter((entry) => entry !== null);
  const facts = {
    lines: changes.reduce((sum, change) => sum + change.added + change.deleted, 0),
    files: changes.length,
    limit: values.review === 'sized' ? Number(values.review_small) : null,
    risky,
    docsOnly: isDocsOnly(changes, risky),
    binaryPaths: changes.filter((change) => change.binary).map((change) => change.path),
    unreadPaths: changes.filter((change) => change.unread).map((change) => change.path),
  };
  const [kind, reason] = kindAndReason(values.review, facts);
  return { kind, reason, lines: facts.lines, files: facts.files, limit: facts.limit, risky: facts.risky };
}

function pushReviewSummary(commitCount, shortShas) {
  if (shortShas === null) return 'off (review_push=off)';
  if (shortShas.length === 0) return 'nothing to review';
  return `${shortShas.length} of ${commitCount} commits had only a self-review: ${shortShas.join(' ')}`;
}

function rangeResult(values, reviewAlways, top, range) {
  const commits = commitsOfRange(top, range).map(({ sha, changes }) => ({ sha: sha.slice(0, SHORT_SHA_LENGTH), ...decideReview(values, reviewAlways, changes) }));
  const selfShas = commits.filter((commit) => commit.kind === 'self').map((commit) => commit.sha);
  const pushReview = values.review_push === 'off' ? null : selfShas;
  const summary = pushReviewSummary(commits.length, pushReview);
  return {
    kind: pushReview?.length > 0 ? 'agent' : 'none',
    reason: summary,
    lines: commits.reduce((sum, commit) => sum + commit.lines, 0),
    files: commits.reduce((sum, commit) => sum + commit.files, 0),
    limit: values.review === 'sized' ? Number(values.review_small) : null,
    risky: commits.flatMap((commit) => commit.risky),
    commits,
    push_review: pushReview,
  };
}

// A ref or range typed by the user must not look like a git option.
function checkRefText(text, option) {
  if (text === '' || text.startsWith('-') || /\s/.test(text)) throw new UsageError(`${option} needs a git ref, not "${text}"`);
}

// <a>..<b>, or one ref for every commit reachable from it (a first push with no upstream).
function checkRange(range) {
  checkRefText(range, '--range');
  if (!range.includes('..')) return;
  const parts = range.split('..');
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '' || parts[1].startsWith('.')) {
    throw new UsageError(`--range needs <a>..<b> or one ref, not "${range}"`);
  }
}

function reviewKindCommand(parsed) {
  checkCommandShape(parsed, 1);
  if (parsed.base !== null && parsed.range !== null) throw new UsageError('review-kind takes --base or --range, not both');
  if (parsed.base !== null) checkRefText(parsed.base, '--base');
  if (parsed.range !== null) checkRange(parsed.range);
  const { values, reviewAlways, projectRoot, projectProblem } = effectiveSettings(parsed);
  if (!projectRoot) throw new FailedError(projectProblem ?? 'not inside a git repository (pass --root <dir>)');
  // Without --root the root found is already the top level; --root may name a folder inside the repository.
  const top = parsed.root ? path.resolve(runGit(projectRoot, ['rev-parse', '--show-toplevel']).trim()) : projectRoot;
  if (parsed.range === null) {
    const result = decideReview(values, reviewAlways, workingTreeChanges(top, parsed.base));
    return parsed.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.kind}: ${result.reason}\n`;
  }
  const result = rangeResult(values, reviewAlways, top, parsed.range);
  if (parsed.json) return `${JSON.stringify(result, null, 2)}\n`;
  const commitLines = result.commits.map((commit) => `${commit.sha} ${commit.kind}: ${commit.reason}`);
  return `${[...commitLines, `push review: ${result.reason}`].join('\n')}\n`;
}

const COMMANDS = {
  show: showCommand, preset: presetCommand, area: areaCommand, set: setCommand, reset: resetCommand, line: lineCommand, values: valuesCommand,
  'review-kind': reviewKindCommand,
};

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

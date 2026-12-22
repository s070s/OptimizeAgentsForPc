// The pre-bash cases (tests/core/pre-bash.cases.json, one file for every client) and their @@NAME@@ placeholders,
// filled in for one rendered client tree from its hooks/cc/client.json and this machine:
//   @@TEMP_NAME@@          the client's temp folder name (client.json tempName)
//   @@CONFIG_REL@@         its config dir below the home folder (the configDirDefault entry ~/<path>)
//   @@FOREIGN_TEMP_NAME@@  the temp folder name of another client (the first foreignRoots entry <temp>/<name>)
//   @@FOREIGN_CONFIG_REL@@ another client's config dir below the home folder (the first foreignRoots entry ~/<path>)
//   @@FOREIGN_CONFIG_PARENT@@, @@FOREIGN_CONFIG_LEAF@@  that path's parent below the home folder ('' for one name)
//                          and its last name
//   @@FOREIGN_CONFIG_GLOB@@, @@FOREIGN_CONFIG_CLASS@@   that path with its last letter as * and as [x]
//   @@FOREIGN_CONFIG_FIRST_GLOB@@  that path with its first name as * (bash's * skips the dot-name, PowerShell's not)
//   @@FOREIGN_CONFIG_SHORT@@  that path with its first name as an 8.3 short name (.config -> CONFIG~1)
//   @@TEMP_WIN@@, @@TEMP_GITBASH@@, @@TEMP_HOME@@  the client's temp folder under the hook's TEMP (tempRoot), in each spelling the hook accepts
//   @@HOME_WIN@@, @@HOME_USER@@  the home folder with forward slashes, and its last name (for ~user)
//   @@HOME_DRIVE@@, @@HOME_NO_DRIVE@@  the home folder's drive letter (lower case) and its path below the drive root
//   @@COMPUTER_NAME@@      this PC's name (\\<name>\c$ is the local drive)
//   @@FOREIGN_APPDATA@@    the folder below %APPDATA% of the first foreignRoots entry $APPDATA/<folder>
//   @@REPO_GITBASH@@      the given repo folder in Git Bash form
//   @@CONFIG@@            the client's config dir as the hook finds it (its configDirEnv, else configDirDefault), forward slashes
//   @@GUARD_FILE@@        the client's first guardFiles entry (none for a client without guardFiles: the case is skipped)
//   @@GUARD_SWITCH@@      the client's first guardSwitches entry (likewise), @@SETTINGS_FOLDER@@ the project folder of its
//                         switch settings (switchSettingsFolder, else its config dir's name)
//   @@CREDENTIAL_FILE@@   the client's first credentialPaths entry below the home folder, as an absolute path with
//                         forward slashes (none for a client without one: the case is skipped); the hook only reads
//                         its text, never the file
// foreignRootCases() adds generated cases for every foreignRoots entry of the client, guardFileCases() for every
// installed guard, credentialPathCases() for every credential store against a scratch home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CASES_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pre-bash.cases.json');
const PLACEHOLDER = /@@[A-Z_]+@@/g;

const toForwardSlashes = text => text.replace(/\\/g, '/');
// C:/x -> /c/x, the Git Bash spelling
export const toGitBashPath = text => toForwardSlashes(text).replace(/^([A-Za-z]):/, (match, drive) => `/${drive.toLowerCase()}`);

export function loadCases() {
  return JSON.parse(fs.readFileSync(CASES_FILE, 'utf8'));
}

export function readClient(treeDir) {
  return JSON.parse(fs.readFileSync(path.join(treeDir, 'hooks', 'cc', 'client.json'), 'utf8'));
}

function homeRelative(entries) {
  const entry = entries.find(candidate => candidate.startsWith('~/'));
  return entry ? entry.slice(2) : undefined;
}

function foreignTempName(foreignRoots) {
  const entry = foreignRoots.find(candidate => candidate.startsWith('<temp>/'));
  return entry ? entry.slice('<temp>/'.length) : undefined;
}

// .config -> CONFIG~1: the 8.3 short name Windows gives a folder (dots dropped, the first six letters, ~1).
const shortName = name => `${name.replace(/^\.+/, '').replace(/[.\s]/g, '').slice(0, 6).toUpperCase()}~1`;

// The placeholders made from the first foreign config path below the home folder.
function foreignConfigValues(relative) {
  if (!relative) return {};
  const names = relative.split('/');
  const leaf = names[names.length - 1];
  const parent = names.slice(0, -1).join('/');
  const withLastLetter = replacement => `${relative.slice(0, -1)}${replacement}`;
  return {
    '@@FOREIGN_CONFIG_PARENT@@': parent,
    '@@FOREIGN_CONFIG_LEAF@@': leaf,
    '@@FOREIGN_CONFIG_GLOB@@': withLastLetter('*'),
    '@@FOREIGN_CONFIG_CLASS@@': withLastLetter(`[${relative.slice(-1)}]`),
    '@@FOREIGN_CONFIG_FIRST_GLOB@@': ['*', ...names.slice(1)].join('/'),
    '@@FOREIGN_CONFIG_SHORT@@': [shortName(names[0]), ...names.slice(1)].join('/'),
  };
}

// Placeholder -> value for the client rendered in treeDir; a placeholder without a value on this machine is left out.
// tempRoot = the TEMP folder the hook runs with (default: this process's).
export function placeholderValues(treeDir, repoDir, tempRoot = os.tmpdir()) {
  const client = readClient(treeDir);
  const tempDir = path.join(tempRoot, client.tempName);
  const foreignConfig = homeRelative(client.foreignRoots);
  const foreignAppDataEntry = client.foreignRoots.find(candidate => candidate.startsWith('$APPDATA/'));
  const foreignAppData = foreignAppDataEntry ? foreignAppDataEntry.slice('$APPDATA/'.length) : undefined;
  const values = {
    '@@TEMP_NAME@@': client.tempName,
    '@@CONFIG_REL@@': homeRelative(client.configDirDefault),
    '@@FOREIGN_TEMP_NAME@@': foreignTempName(client.foreignRoots),
    '@@FOREIGN_CONFIG_REL@@': foreignConfig,
    ...foreignConfigValues(foreignConfig),
    '@@TEMP_WIN@@': toForwardSlashes(tempDir),
    '@@TEMP_GITBASH@@': toGitBashPath(tempDir),
    '@@HOME_WIN@@': toForwardSlashes(os.homedir()),
    '@@HOME_USER@@': path.basename(os.homedir()),
    '@@HOME_DRIVE@@': toForwardSlashes(os.homedir())[0].toLowerCase(),
    '@@HOME_NO_DRIVE@@': toForwardSlashes(os.homedir()).slice(3),
    '@@COMPUTER_NAME@@': os.hostname(),
    '@@FOREIGN_APPDATA@@': foreignAppData,
    '@@REPO_GITBASH@@': toGitBashPath(repoDir),
    '@@CONFIG@@': configDirOf(client),
    '@@GUARD_FILE@@': (client.guardFiles || [])[0],
    '@@GUARD_SWITCH@@': (client.guardSwitches || [])[0],
    '@@SETTINGS_FOLDER@@': client.switchSettingsFolder || foreignConfigValues(homeRelative(client.configDirDefault))['@@FOREIGN_CONFIG_LEAF@@'],
    '@@CREDENTIAL_FILE@@': homeCredentialFile(client),
  };
  // ~/... only works when the temp folder lies under the home folder in the same spelling (not an 8.3 short name)
  const relativeToHome = path.relative(os.homedir(), tempDir);
  if (!relativeToHome.startsWith('..') && !path.isAbsolute(relativeToHome)) values['@@TEMP_HOME@@'] = `~/${toForwardSlashes(relativeToHome)}`;
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

const REFUSAL = 'belongs to another agent client';
// the special folder [Environment]::GetFolderPath gives for an app-data variable
const SPECIAL_FOLDERS = { APPDATA: 'ApplicationData', LOCALAPPDATA: 'LocalApplicationData' };
// a folder the $NAME entries are pointed at: it need not exist
const SCRATCH_VALUE_DIR = path.join(os.tmpdir(), 'agents-foreign-cases');

// Cases for every foreignRoots entry of the client in treeDir: { name, tool, command, env, expect, reason }. env holds
// the variables to set (a null value unsets one). Each entry is refused in its shell spellings; a $NAME entry also
// while unset (its spelling) and while set (its folder); a bare $NAME pointed at the client's own config dir is no
// foreign root (the rule that leaves out roots holding the client's own folders).
export function foreignRootCases(treeDir) {
  const client = readClient(treeDir);
  const home = toForwardSlashes(os.homedir());
  const cases = [];
  const add = (tool, command, expect, env = {}) => cases.push({ name: `${tool} ${command} ${JSON.stringify(env)}`, tool, command, env, expect,
    ...(expect === 2 ? { reason: REFUSAL } : {}) });
  // the folders below home that hold an entry (~/.config for ~/.config/opencode), each once
  const parents = new Set();
  for (const entry of client.foreignRoots) {
    const homeEntry = /^~\/(.+)$/.exec(entry);
    const tempEntry = /^<temp>\/(.+)$/.exec(entry);
    const variableEntry = /^\$([A-Za-z_][A-Za-z0-9_]*)(?:\/(.+))?$/.exec(entry);
    if (homeEntry) {
      const rest = homeEntry[1];
      add('Bash', `cat ~/${rest}/x`, 2);
      add('Bash', `cat ${toGitBashPath(home)}/${rest}/x`, 2);
      add('PowerShell', `Get-Content $HOME\\${rest.replace(/\//g, '\\')}\\x`, 2);
      add('Bash', `cat ~/${rest}-old/x`, 0);
      // code reads the home folder from its variable: os.environ['USERPROFILE'] (Python)
      const parts = rest.split('/').map(part => `'${part}'`).join(', ');
      add('Bash', `python -c "open(os.path.join(os.environ['USERPROFILE'], ${parts}, 'x'))"`, 2);
      // moving, copying or archiving the folder that holds it takes it along
      const parent = rest.includes('/') ? rest.slice(0, rest.lastIndexOf('/')) : null;
      if (parent && !parents.has(parent)) {
        parents.add(parent);
        add('Bash', `mv ~/${parent} ~/${parent}-old`, 2);
        add('Bash', `cp -r ~/${parent} /tmp/${client.tempName}/x`, 2);
        add('PowerShell', `Copy-Item $HOME\\${parent.replace(/\//g, '\\')} $env:TEMP\\${client.tempName}\\x -Recurse`, 2);
      }
    } else if (tempEntry) {
      const name = tempEntry[1];
      add('Bash', `cat /tmp/${name}/x`, 2);
      add('PowerShell', `Get-Content $env:TEMP\\${name}\\x`, 2);
      add('Bash', `cat /tmp/${name}-old/x`, 0);
      add('Bash', `python -c "open(os.environ['TEMP'] + '/${name}/x')"`, 2);
    } else if (variableEntry) {
      const [, name, rest] = variableEntry;
      const suffix = rest ? `/${rest}` : '';
      add('Bash', `cat $${name}${suffix}/x`, 2, { [name]: null });
      const value = toForwardSlashes(path.join(SCRATCH_VALUE_DIR, name.toLowerCase()));
      add('Bash', `cat ${value}${suffix}/x`, 2, { [name]: value });
      // [Environment]::GetFolderPath names the app-data folders by their special-folder name
      const specialFolder = SPECIAL_FOLDERS[name.toUpperCase()];
      if (specialFolder && rest) {
        add('PowerShell', `Get-Content ([Environment]::GetFolderPath('${specialFolder}') + '\\${rest.replace(/\//g, '\\')}\\x')`, 2);
      }
      if (!rest) {
        const own = toForwardSlashes(path.join(SCRATCH_VALUE_DIR, 'own-config'));
        add('Bash', `cat $${name}/x`, 0, { [name]: own, [client.configDirEnv]: own });
        add('Bash', `cat ${own}/x`, 0, { [name]: own, [client.configDirEnv]: own });
      }
    }
  }
  return cases;
}

// The config dir the hooks find for a client (paths.js configDir): its variable when set, else the first ~/ default.
function configDirOf(client) {
  const fromVariable = process.env[client.configDirEnv];
  const relative = homeRelative(client.configDirDefault);
  if (fromVariable) return toForwardSlashes(path.resolve(fromVariable));
  return relative === undefined ? undefined : toForwardSlashes(path.join(os.homedir(), relative));
}

// The first credentialPaths entry below the home folder (~/<path>) as an absolute path, forward slashes.
function homeCredentialFile(client) {
  const relative = homeRelative((client.credentialPaths || []).map(entry => entry.path));
  return relative === undefined ? undefined : toForwardSlashes(path.join(os.homedir(), relative));
}

const SECRET_REFUSAL = 'never read secrets from the shell';

// Cases for every credentialPaths entry of the client in treeDir, with the home folder, the config dir and each $NAME
// pointed into `scratchRoot` (env), so no real credential file is named: { name, tool, command, env, expect, reason,
// file }. A store is refused by its whole path, written out, from its folder by its name and in PowerShell; the
// refusal names the entry's `use` when it has one. `file` is the store's scratch path (the caller may create it).
export function credentialPathCases(treeDir, scratchRoot) {
  const client = readClient(treeDir);
  const home = path.join(scratchRoot, 'home');
  const configDir = path.join(scratchRoot, 'config');
  const cases = [];
  for (const entry of client.credentialPaths || []) {
    const env = { USERPROFILE: home, HOME: home, [client.configDirEnv]: configDir };
    const config = /^<config>\/(.+)$/.exec(entry.path);
    const homeEntry = /^~\/(.+)$/.exec(entry.path);
    const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)\/(.+)$/.exec(entry.path);
    let file;
    if (config) file = path.join(configDir, config[1]);
    else if (homeEntry) file = path.join(home, homeEntry[1]);
    else {
      env[variable[1]] = path.join(scratchRoot, variable[1].toLowerCase());
      file = path.join(env[variable[1]], variable[2]);
    }
    const forward = toForwardSlashes(file);
    const reason = entry.use || SECRET_REFUSAL;
    const add = (tool, command) => cases.push({ name: `${tool} ${command} (${entry.path})`, tool, command, env, expect: 2, reason, file });
    add('Bash', `cat "${forward}"`);
    add('Bash', `cd "${toForwardSlashes(path.dirname(file))}" && cat ${path.basename(file)}`);
    add('PowerShell', `Get-Content '${file}'`);
    // a cd the hook cannot follow to one folder (no &&, a newline, a subshell, pushd, Set-Location) still names it
    const folder = toForwardSlashes(path.dirname(file));
    const base = path.basename(file);
    add('Bash', `cd "${folder}" ; cat ${base}`);
    add('Bash', `cd "${folder}"\ncat ${base}`);
    add('Bash', `(cd "${folder}" && cat ${base})`);
    add('Bash', `pushd "${folder}" && cat ${base}`);
    add('PowerShell', `Set-Location '${path.dirname(file)}'; Get-Content ${base}`);
    // the other read checks (names handed on, interpreter code, sed r, .NET reads) resolve the name against that folder too
    add('Bash', `cd "${folder}" && ls ${base} | xargs cat`);
    add('Bash', `cd "${folder}" && ls ${base} > /tmp/${client.tempName}/names.txt`);
    add('Bash', `cd "${folder}" && node -e "require('fs').readFileSync('${base}','utf8')"`);
    add('Bash', `cd "${folder}" && sed -n 'r ${base}' /dev/null`);
    add('PowerShell', `Set-Location '${path.dirname(file)}'; [IO.File]::ReadAllText('${base}')`);
    if (homeEntry) add('Bash', `cat ~/${homeEntry[1]}`);
    if (variable) add('Bash', `cat $${variable[1]}/${variable[2]}`);
  }
  return cases;
}

const GUARD_REFUSAL = 'is an installed guard';

// Cases for every installed guard of the client in treeDir (<config dir>/hooks/ and each guardFiles entry; a folder
// entry by a file in it): written, deleted and copied over is refused, read and copied from passes.
export function guardFileCases(treeDir) {
  const client = readClient(treeDir);
  const configDir = configDirOf(client);
  if (configDir === undefined) return [];
  const names = ['hooks/cc/pre-bash.js', ...(client.guardFiles || []).map(name => (name.endsWith('/') ? `${name}x` : name))];
  const backup = `/tmp/${client.tempName}/guard-backup`;
  const cases = [];
  const add = (tool, command, expect) => cases.push({ name: `${tool} ${command}`, tool, command, expect,
    ...(expect === 2 ? { reason: GUARD_REFUSAL } : {}) });
  for (const name of names) {
    const guard = `${configDir}/${name}`;
    add('Bash', `rm ${guard}`, 2);
    add('Bash', `cp x ${guard}`, 2);
    add('Bash', `mv ${guard} ${backup}`, 2);
    add('Bash', `cat ${guard}`, 0);
    add('Bash', `cp ${guard} ${backup}`, 0);
    add('PowerShell', `Remove-Item '${guard}'`, 2);
    add('PowerShell', `Copy-Item x '${guard}'`, 2);
    add('PowerShell', `Get-Content '${guard}'`, 0);
    add('PowerShell', `Copy-Item '${guard}' "$env:TEMP\\${client.tempName}\\guard-backup"`, 0);
  }
  return cases;
}

// The text with its placeholders filled in; null when one has no value.
export function fillPlaceholders(text, values) {
  let filled = text;
  for (const token of text.match(PLACEHOLDER) || []) {
    if (!(token in values)) return null;
    filled = filled.split(token).join(values[token]);
  }
  return filled;
}

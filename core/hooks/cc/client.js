'use strict';
// The client this tree is installed for: client.json next to this file (clients/<client>/files/hooks/cc/client.json
// in the repo). It holds every way the clients differ (config dir, temp folder name, tool names, attribution
// patterns, ...), so the hooks are one body for all of them. A missing or invalid file throws at load time, and each
// hook's first line (boot.js) turns that into a refusal or a note.
const fs = require('fs');
const path = require('path');

const CLIENT_FILE = path.join(__dirname, 'client.json');
const STRING_FIELDS = ['id', 'configDirEnv', 'tempName', 'instructionFile', 'localInstructionFile', 'shellDialect',
  'compactNote', 'waitHint'];
const LIST_FIELDS = ['configDirDefault', 'questionTools', 'attributionPatterns', 'gitBashEnv', 'foreignRoots',
  'ownedPaths'];
const OBJECT_FIELDS = ['hookBudgetsMs', 'toolNames', 'devServerHint', 'backgroundTasks'];
// backgroundTasks lists: regular expression texts whose first group is a background task's id (empty lists: the client's
// transcript shows no background tasks)
const BACKGROUND_TASK_LISTS = ['launched', 'finished'];
const SHELL_DIALECTS = new Set(['tool-name', 'posix', 'powershell']);
const STRING_LIST_FIELDS = ['configDirDefault', 'attributionPatterns', 'gitBashEnv', 'foreignRoots', 'ownedPaths'];
// foreignRoots entries (the other clients' folders and files) and ownedPaths entries (this client's folders and files
// besides its config dir and temp folder, which every other client lists in its foreignRoots): ~/<path>,
// <temp>/<path> or $NAME[/<path>] (foreign.js resolves them)
const ROOT_ENTRY = /^(~\/.+|<temp>\/.+|\$[A-Za-z_][A-Za-z0-9_]*(\/.+)?)$/;
const ROOT_ENTRY_FIELDS = ['foreignRoots', 'ownedPaths'];
// object field -> the string fields it must hold
const OBJECT_STRING_FIELDS = { toolNames: ['edit', 'read'], devServerHint: ['rule', 'use'] };
// guardFiles (optional): the native config files that wire this client's hooks and permissions, relative to the config
// dir with forward slashes (a folder ends in /); pre-edit-write refuses an edit of them as of <config dir>/hooks/
const GUARD_FILE_ENTRY = /^(?!\/)(?![A-Za-z]:)(?!.*(^|\/)\.\.?(\/|$))[^\\]+$/;
// guardSwitches (optional): settings keys that switch every hook off when true (Claude Code's disableAllHooks); a
// project's settings file wins over the user's, so pre-edit-write and pre-bash refuse turning one on there
const GUARD_SWITCH_ENTRY = /^[A-Za-z_][A-Za-z0-9_]*$/;
// switchSettingsFolder (optional): the project folder whose settings.json and settings.local.json can set a guard
// switch, relative with forward slashes (Copilot's .github/copilot); without it, the config dir's own folder name
const SWITCH_SETTINGS_FOLDER = /^(?!\/)(?![A-Za-z]:)(?!.*(^|\/)\.\.?(\/|$))(?!.*\/$)[^\\]+$/;
// readOnlyModes (optional): permission modes (the hook input's permission_mode) in which pre-edit-write refuses every
// edit outside the client's own config dir and temp folder (Claude Code's plan mode, whose dialogs are all approved)
const READ_ONLY_MODE_ENTRY = /^[A-Za-z]+$/;
// quickSweepInPreBash (optional, true or false): pre-bash.js starts the quick sweep (quick-sweep.js) itself; the clients
// with an adapter or plugin of their own start it there instead
// agentWaitLoopForms (optional): case-blind regular expression texts for the PowerShell wait loops an agent's shell tool
// starts, which sweep.js may stop when orphaned; each must compile and must not match a blank command line (a form
// matching every loop would stop the user's own)
// nativeGitStatus (optional): the client's own context already carries the git status and the newest commits, unless
// one of the environment variables offWhenEnv is on, or the settings key offWhenSetting (GUARD_SWITCH_ENTRY form) is
// false in the config dir's settings.json or in a project settings file (projectSettingsFiles, relative to the repo
// top, GUARD_FILE_ENTRY form, later ones win)
const ENVIRONMENT_NAME_ENTRY = /^[A-Za-z_][A-Za-z0-9_]*$/;
// clientProcessNames and shellToolForms (optional, the stop-stale-processes skill): the program names of this client's
// own session processes, and case-blind regular expression texts (isWaitLoopForm rules) for the command line its shell
// tool starts under them. A background job of an open session is a shell-tool process under a live client process;
// without both fields the skill judges only orphans.
const PROCESS_NAME_ENTRY = /^[\w.-]+$/;

// credentialPaths (optional): this client's own credential stores, which the guards refuse to read by their whole path
// (secrets.js), as { path, use? }: path is <config>/<path> (the config dir), ~/<path> or $NAME/<path>, with no . or ..
// part; use, when given, is what to run instead (the refusal's Use: text)
const CREDENTIAL_PATH_ENTRY = /^(<config>|~|\$[A-Za-z_][A-Za-z0-9_]*)(\/(?!\.\.?(\/|$))[^\\/]+)+$/;

// tempName becomes a folder name under the OS temp folder: no path separators, no . or ..
const TEMP_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

const isText = value => typeof value === 'string' && value !== '';
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function readClientFile() {
  const text = fs.readFileSync(CLIENT_FILE, 'utf8').replace(/^﻿/, '');
  return JSON.parse(text);
}

// A regular expression text that compiles and does not match the empty string, which would flag every commit (stop.js
// joins the attribution patterns into one expression).
function isPattern(text) {
  try {
    return !new RegExp(text).test('');
  } catch {
    return false;
  }
}

// The number of capture groups of a pattern that compiles: matching `(?:pattern)|` against '' takes the empty branch
// and returns one slot per group.
function captureGroupCount(text) {
  return new RegExp(`(?:${text})|`).exec('').length - 1;
}

function isQuestionTool(tool) {
  return isPlainObject(tool) && isText(tool.name) && (tool.inputField === undefined || isText(tool.inputField));
}

// The names of the inner fields that are missing or of the wrong type, as field.inner (lists: field[index]).
function invalidInnerFields(client) {
  const invalid = [];
  // configDir() needs at least one default that is not an environment variable reference.
  const usableDefault = entry => isText(entry) && !entry.startsWith('$');
  if (Array.isArray(client.configDirDefault) && !client.configDirDefault.some(usableDefault)) invalid.push('configDirDefault');
  for (const name of STRING_LIST_FIELDS) {
    if (!Array.isArray(client[name])) continue;
    client[name].forEach((item, index) => { if (!isText(item)) invalid.push(`${name}[${index}]`); });
  }
  if (Array.isArray(client.attributionPatterns)) {
    client.attributionPatterns.forEach((item, index) => {
      if (isText(item) && !isPattern(item)) invalid.push(`attributionPatterns[${index}]`);
    });
  }
  for (const name of ROOT_ENTRY_FIELDS) {
    if (!Array.isArray(client[name])) continue;
    client[name].forEach((item, index) => {
      if (isText(item) && !ROOT_ENTRY.test(item)) invalid.push(`${name}[${index}]`);
    });
  }
  // an empty list would switch the foreign-root refusal off without a word
  if (Array.isArray(client.foreignRoots) && client.foreignRoots.length === 0) invalid.push('foreignRoots');
  // likewise: no pattern would let every attributed commit through
  if (Array.isArray(client.attributionPatterns) && client.attributionPatterns.length === 0) invalid.push('attributionPatterns');
  if (Array.isArray(client.questionTools)) {
    client.questionTools.forEach((tool, index) => {
      if (!isQuestionTool(tool)) invalid.push(`questionTools[${index}]`);
    });
  }
  for (const [name, innerNames] of Object.entries(OBJECT_STRING_FIELDS)) {
    if (!isPlainObject(client[name])) continue;
    for (const inner of innerNames) if (!isText(client[name][inner])) invalid.push(`${name}.${inner}`);
  }
  if (isPlainObject(client.backgroundTasks)) {
    for (const name of BACKGROUND_TASK_LISTS) {
      const list = client.backgroundTasks[name];
      if (!Array.isArray(list)) {
        invalid.push(`backgroundTasks.${name}`);
        continue;
      }
      list.forEach((item, index) => {
        if (!isText(item) || !isPattern(item) || captureGroupCount(item) < 1) invalid.push(`backgroundTasks.${name}[${index}]`);
      });
    }
  }
  if (isPlainObject(client.hookBudgetsMs)) {
    for (const [key, value] of Object.entries(client.hookBudgetsMs)) {
      if (!Number.isFinite(value) || value <= 0) invalid.push(`hookBudgetsMs.${key}`);
    }
  }
  if (client.guardFiles !== undefined && !Array.isArray(client.guardFiles)) invalid.push('guardFiles');
  if (Array.isArray(client.guardFiles)) {
    client.guardFiles.forEach((item, index) => {
      if (!isText(item) || !GUARD_FILE_ENTRY.test(item)) invalid.push(`guardFiles[${index}]`);
    });
  }
  if (client.guardSwitches !== undefined && !Array.isArray(client.guardSwitches)) invalid.push('guardSwitches');
  if (Array.isArray(client.guardSwitches)) {
    client.guardSwitches.forEach((item, index) => {
      if (!isText(item) || !GUARD_SWITCH_ENTRY.test(item)) invalid.push(`guardSwitches[${index}]`);
    });
  }
  if (client.switchSettingsFolder !== undefined && !(isText(client.switchSettingsFolder) && SWITCH_SETTINGS_FOLDER.test(client.switchSettingsFolder))) {
    invalid.push('switchSettingsFolder');
  }
  if (client.readOnlyModes !== undefined && !Array.isArray(client.readOnlyModes)) invalid.push('readOnlyModes');
  if (Array.isArray(client.readOnlyModes)) {
    client.readOnlyModes.forEach((item, index) => {
      if (!isText(item) || !READ_ONLY_MODE_ENTRY.test(item)) invalid.push(`readOnlyModes[${index}]`);
    });
  }
  if (client.quickSweepInPreBash !== undefined && typeof client.quickSweepInPreBash !== 'boolean') invalid.push('quickSweepInPreBash');
  if (client.agentWaitLoopForms !== undefined && !Array.isArray(client.agentWaitLoopForms)) invalid.push('agentWaitLoopForms');
  if (Array.isArray(client.agentWaitLoopForms)) {
    client.agentWaitLoopForms.forEach((item, index) => {
      if (!isText(item) || !isWaitLoopForm(item)) invalid.push(`agentWaitLoopForms[${index}]`);
    });
  }
  invalid.push(...invalidOptionalList(client, 'shellToolForms', isWaitLoopForm));
  invalid.push(...invalidOptionalList(client, 'clientProcessNames', item => PROCESS_NAME_ENTRY.test(item)));
  invalid.push(...invalidNativeGitStatus(client.nativeGitStatus));
  invalid.push(...invalidCredentialPaths(client.credentialPaths));
  return invalid;
}

// The invalid parts of an optional list field of texts that each pass isEntry, as name or name[index].
function invalidOptionalList(client, name, isEntry) {
  const list = client[name];
  if (list === undefined) return [];
  if (!Array.isArray(list)) return [name];
  return list.flatMap((item, index) => (isText(item) && isEntry(item) ? [] : [`${name}[${index}]`]));
}

// The invalid parts of the optional credentialPaths field, as credentialPaths or credentialPaths[index].
function invalidCredentialPaths(entries) {
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) return ['credentialPaths'];
  const isEntry = entry => isPlainObject(entry) && isText(entry.path) && CREDENTIAL_PATH_ENTRY.test(entry.path)
    && (entry.use === undefined || isText(entry.use));
  return entries.flatMap((entry, index) => (isEntry(entry) ? [] : [`credentialPaths[${index}]`]));
}

// A regular expression text that compiles (case-blind) and does not match a blank command line.
function isWaitLoopForm(text) {
  try {
    return !new RegExp(text, 'i').test(' ');
  } catch {
    return false;
  }
}

// The invalid parts of the optional nativeGitStatus field, as nativeGitStatus or nativeGitStatus.<part>.
function invalidNativeGitStatus(native) {
  if (native === undefined) return [];
  if (!isPlainObject(native)) return ['nativeGitStatus'];
  const invalid = [];
  const checkList = (name, entryPattern) => {
    const list = native[name];
    if (list === undefined) return;
    if (!Array.isArray(list)) {
      invalid.push(`nativeGitStatus.${name}`);
      return;
    }
    list.forEach((item, index) => {
      if (!isText(item) || !entryPattern.test(item)) invalid.push(`nativeGitStatus.${name}[${index}]`);
    });
  };
  checkList('offWhenEnv', ENVIRONMENT_NAME_ENTRY);
  checkList('projectSettingsFiles', GUARD_FILE_ENTRY);
  if (native.offWhenSetting !== undefined && !(isText(native.offWhenSetting) && GUARD_SWITCH_ENTRY.test(native.offWhenSetting))) {
    invalid.push('nativeGitStatus.offWhenSetting');
  }
  return invalid;
}

// The names of the fields that are missing or of the wrong type.
function invalidFields(client) {
  const invalid = [];
  for (const name of STRING_FIELDS) if (!isText(client[name])) invalid.push(name);
  for (const name of LIST_FIELDS) if (!Array.isArray(client[name])) invalid.push(name);
  for (const name of OBJECT_FIELDS) if (!isPlainObject(client[name])) invalid.push(name);
  if (isText(client.tempName) && !TEMP_NAME.test(client.tempName)) invalid.push('tempName');
  if (isText(client.shellDialect) && !SHELL_DIALECTS.has(client.shellDialect)) invalid.push('shellDialect');
  return [...invalid, ...invalidInnerFields(client)];
}

function loadClient() {
  const client = readClientFile();
  if (!isPlainObject(client)) throw new Error(`${CLIENT_FILE}: not a JSON object`);
  const invalid = invalidFields(client);
  if (invalid.length > 0) throw new Error(`${CLIENT_FILE}: missing or invalid ${invalid.join(', ')}`);
  return Object.freeze(client);
}

module.exports = loadClient();

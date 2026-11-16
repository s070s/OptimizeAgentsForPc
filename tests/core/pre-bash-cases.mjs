// The pre-bash cases (tests/core/pre-bash.cases.json, one file for every client) and their @@NAME@@ placeholders,
// filled in for one rendered client tree from its hooks/cc/client.json and this machine:
//   @@TEMP_NAME@@          the client's temp folder name (client.json tempName)
//   @@CONFIG_REL@@         its config dir below the home folder (the configDirDefault entry ~/<path>)
//   @@FOREIGN_TEMP_NAME@@  the temp folder name of another client (the first foreignRoots entry <temp>/<name>)
//   @@FOREIGN_CONFIG_REL@@ another client's config dir below the home folder (the first foreignRoots entry ~/<path>)
//   @@TEMP_WIN@@, @@TEMP_GITBASH@@, @@TEMP_HOME@@  the real temp folder of the client in each spelling the hook accepts
//   @@REPO_GITBASH@@       the given repo folder in Git Bash form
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

// Placeholder -> value for the client rendered in treeDir; a placeholder without a value on this machine is left out.
export function placeholderValues(treeDir, repoDir) {
  const client = readClient(treeDir);
  const tempDir = path.join(os.tmpdir(), client.tempName);
  const values = {
    '@@TEMP_NAME@@': client.tempName,
    '@@CONFIG_REL@@': homeRelative(client.configDirDefault),
    '@@FOREIGN_TEMP_NAME@@': foreignTempName(client.foreignRoots),
    '@@FOREIGN_CONFIG_REL@@': homeRelative(client.foreignRoots),
    '@@TEMP_WIN@@': toForwardSlashes(tempDir),
    '@@TEMP_GITBASH@@': toGitBashPath(tempDir),
    '@@REPO_GITBASH@@': toGitBashPath(repoDir),
  };
  // ~/... only works when the temp folder lies under the home folder in the same spelling (not an 8.3 short name)
  const relativeToHome = path.relative(os.homedir(), tempDir);
  if (!relativeToHome.startsWith('..') && !path.isAbsolute(relativeToHome)) values['@@TEMP_HOME@@'] = `~/${toForwardSlashes(relativeToHome)}`;
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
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

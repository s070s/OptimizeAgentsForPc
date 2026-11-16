'use strict';
// The other agent clients' folders (client.json foreignRoots): their config dirs and temp folders. pre-bash and
// pre-edit-write refuse a command or an edit that names one, so a client never reads or writes another client's copy.
// An entry is "~/<path>" (home folder), "<temp>/<path>" (the temp folder) or "$NAME[/<path>]" (an environment
// variable; skipped while it is unset). A root that holds this client's own config dir or temp folder is left out.
const os = require('os');
const path = require('path');
const client = require('./client');
const paths = require('./paths');

const HOME_ENTRY = /^~\/(.+)$/;
const TEMP_ENTRY = /^<temp>\/(.+)$/;
const VARIABLE_ENTRY = /^\$([A-Za-z_][A-Za-z0-9_]*)(?:\/(.+))?$/;
// How shells, scripts and rules spell the home folder and the temp folder (compared lower-cased, with slashes).
const HOME_SPELLINGS = ['~', '$home', '${home}', '$env:userprofile', '$userprofile', '%userprofile%'];
const TEMP_SPELLINGS = ['/tmp', '$temp', '${temp}', '$tmp', '${tmp}', '$tmpdir', '${tmpdir}', '$env:temp', '$env:tmp',
  '%temp%', '%tmp%'];
// A spelling counts only as a whole path start: not inside a longer name (x~/..., my$temp/...) ...
const BEFORE_BOUNDARY = /[\w.$%~-]/;
// ... and not as the start of a longer name (~/.client-old, ~/.client.json).
const AFTER_BOUNDARY = /[\w.-]/;

// Lower case, forward slashes, no doubled slashes: the form every spelling and text is compared in.
function comparable(text) {
  return String(text).toLowerCase().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

// An absolute path in its Windows (c:/x) and Git Bash (/c/x) spellings.
function absoluteSpellings(absolute) {
  const windows = comparable(absolute).replace(/\/$/, '');
  const gitBash = windows.replace(/^([a-z]):/, (match, drive) => `/${drive}`);
  return windows === gitBash ? [windows] : [windows, gitBash];
}

const joined = (bases, rest) => bases.map(base => (rest ? `${base}/${comparable(rest)}` : base));

// { entry, absolute, spellings } for one foreignRoots entry; null for a variable that is unset.
function resolveEntry(entry) {
  const home = HOME_ENTRY.exec(entry);
  if (home) {
    const absolute = path.join(os.homedir(), home[1]);
    return { entry, absolute, spellings: [...joined(HOME_SPELLINGS, home[1]), ...absoluteSpellings(absolute)] };
  }
  const temp = TEMP_ENTRY.exec(entry);
  if (temp) {
    const absolute = path.join(os.tmpdir(), temp[1]);
    return { entry, absolute, spellings: [...joined(TEMP_SPELLINGS, temp[1]), ...absoluteSpellings(absolute)] };
  }
  const variable = VARIABLE_ENTRY.exec(entry);
  const name = variable[1].toLowerCase();
  const named = joined([`$${name}`, `\${${name}}`, `$env:${name}`, `%${name}%`], variable[2]);
  const value = process.env[variable[1]];
  if (!value) return { entry, absolute: null, spellings: named };
  const absolute = variable[2] ? path.join(value, variable[2]) : value;
  return { entry, absolute, spellings: [...named, ...absoluteSpellings(absolute)] };
}

// True when `inner` is `outer` or lies below it (compared lower-cased, with slashes).
function isWithin(inner, outer) {
  const innerPath = comparable(path.resolve(inner)).replace(/\/$/, '');
  const outerPath = comparable(path.resolve(outer)).replace(/\/$/, '');
  return innerPath === outerPath || innerPath.startsWith(`${outerPath}/`);
}

function ownConfigDir() {
  try {
    return paths.configDir();
  } catch {
    return null;
  }
}

function ownFolders() {
  return [ownConfigDir(), paths.TEMP_DIR].filter(Boolean);
}

let cachedRoots = null;

// The resolved foreign roots, without the ones that hold this client's own folders.
function foreignRoots() {
  if (cachedRoots) return cachedRoots;
  const own = ownFolders();
  cachedRoots = client.foreignRoots.map(resolveEntry)
    .filter(root => !root.absolute || !own.some(folder => isWithin(folder, root.absolute)))
    .map(root => ({ ...root, tail: commonEnding(root.spellings) }));
  return cachedRoots;
}

// The text every spelling of a root ends with (".config/opencode", "/codex"): a text without it names no spelling,
// so most words of a long command are passed over with one search per root.
function commonEnding(spellings) {
  let ending = spellings[0];
  for (const spelling of spellings) {
    while (!spelling.endsWith(ending)) ending = ending.slice(1);
  }
  return ending;
}

function startsPathAt(text, index, length) {
  const before = index === 0 ? '' : text[index - 1];
  const after = text[index + length] || '';
  return !BEFORE_BOUNDARY.test(before) && !AFTER_BOUNDARY.test(after);
}

// The foreignRoots entry a text names (a path, a word, a code string), else null.
function foreignRootIn(text) {
  const searched = comparable(text);
  for (const root of foreignRoots()) {
    if (!searched.includes(root.tail)) continue;
    for (const spelling of root.spellings) {
      let index = searched.indexOf(spelling);
      while (index >= 0) {
        if (startsPathAt(searched, index, spelling.length)) return root.entry;
        index = searched.indexOf(spelling, index + 1);
      }
    }
  }
  return null;
}

// The foreignRoots entry an absolute path lies in, else null (pre-edit-write: the file an edit writes).
function foreignRootOf(absolutePath) {
  const root = foreignRoots().find(candidate => candidate.absolute && isWithin(absolutePath, candidate.absolute));
  return root ? root.entry : null;
}

// The replacement a refusal names: this client's own config dir and temp folder.
function ownCopyHint() {
  return `this client's own config dir (${ownConfigDir()}) or temp folder (${paths.TEMP_DIR})`;
}

module.exports = { foreignRootIn, foreignRootOf, ownCopyHint };

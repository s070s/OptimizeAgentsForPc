'use strict';
// The git guard for reverse-engineering targets (pre-bash, through checkGit): in a repo that has .agents/project/re/,
// git add, git stage, git update-index --add, git mv and git commit -a refuse a path that matches a pattern of
// .agents/project/re/targets.json ({"targets":[{"name","sha256","patterns":["glob",...]}]}) or the built-in list
// below (disc and ROM images, firmware images, app packages and binaries, Ghidra projects). A repo without that
// folder is never touched: it costs one existence check per folder level up to the repo root. Kept apart from
// secrets.js so targets.json stays readable. Node built-ins only; the caller passes the function that runs git.
// Names are compared in lower case: Windows file names ignore case.

const fs = require('fs');
const path = require('path');

const RE_FOLDER = ['.agents', 'project', 're'];
const TARGETS_FILE = 'targets.json';
const LISTING_TIMEOUT_MS = 8000;
const ARTIFACT_HINT = 'keep targets in <temp>/re/<target>/ and ignored, never in a commit';

// .md (Mega Drive) is left out of the built-in list: every Markdown file would match. Name such ROMs in targets.json.
const BUILT_IN_EXTENSIONS = new Set([
  // disc and ROM images
  '.iso', '.cue', '.bin', '.img', '.chd', '.cso', '.nes', '.sfc', '.smc', '.gb', '.gbc', '.gba', '.n64', '.z64', '.v64',
  '.nds', '.3ds', '.gen', '.sms', '.pce', '.pbp',
  // firmware images
  '.fw', '.rom', '.uf2', '.trx', '.squashfs', '.ubi', '.jffs2',
  // app packages and binaries
  '.apk', '.xapk', '.aab', '.ipa', '.appx', '.msix', '.exe', '.dll', '.so', '.dylib',
  // Ghidra projects and databases (.rep is a folder)
  '.gpr', '.gzf',
]);
const GHIDRA_FOLDER_EXTENSION = '.rep';

function toPosix(text) {
  return text.replace(/\\/g, '/');
}

// A gitignore-style glob as a regular expression: ** any depth, * and ? inside one name; with no / it matches a name
// at any depth. A path under a matching folder matches too (the caller tests every leading folder).
function globToRegExp(glob) {
  const normalized = toPosix(glob.trim()).replace(/\/+$/, '');
  const anchored = normalized.includes('/');
  const body = normalized.replace(/^\//, '');
  let source = '';
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char === '*' && body[index + 1] === '*') {
      // **/ is any folders (or none); a ** that ends the glob or stands in a name is any run
      const folders = body[index + 2] === '/' && (index === 0 || body[index - 1] === '/');
      source += folders ? '(?:.*/)?' : '.*';
      index += folders ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[' && body.indexOf(']', index + 2) > 0) {
      // a [...] class: [!x] is [^x]
      const end = body.indexOf(']', index + 2);
      const inside = body.slice(index + 1, end);
      const negated = inside.startsWith('!') || inside.startsWith('^');
      source += `[${negated ? '^' : ''}${(negated ? inside.slice(1) : inside).replace(/[\\^[]/g, '\\$&')}]`;
      index = end;
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(anchored ? `^${source}$` : `(^|/)${source}$`, 'i');
}

// The top of the repo that holds `folder` (the nearest folder up with a .git entry) when it has .agents/project/re/;
// null otherwise. git prints its paths relative to this top.
function findReRepoTop(folder) {
  let current = path.resolve(folder);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) return isDirectory(path.join(current, ...RE_FOLDER)) ? current : null;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

// { targets: [{ name, matchers }] } from targets.json (none when the file is absent); { error } when it cannot be read.
function readTargets(root) {
  const file = path.join(root, ...RE_FOLDER, TARGETS_FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return error.code === 'ENOENT' ? { targets: [] } : { error: `${file} cannot be read (${error.code || error.message})` };
  }
  try {
    const parsed = JSON.parse(text.replace(/^﻿/, ''));
    if (!parsed || !Array.isArray(parsed.targets)) throw new Error('"targets" is not a list');
    const targets = parsed.targets.map(target => {
      if (!target || typeof target !== 'object') throw new Error('a target is not an object');
      const patterns = target.patterns === undefined ? [] : target.patterns;
      if (!Array.isArray(patterns) || patterns.some(pattern => typeof pattern !== 'string')) throw new Error('"patterns" is not a list of text');
      return { name: typeof target.name === 'string' ? target.name : '(unnamed)', matchers: patterns.filter(Boolean).map(globToRegExp) };
    });
    return { targets };
  } catch (error) {
    return { error: `${file} is not valid (${error.message})` };
  }
}

// What a repo-relative path is: the target's name (targets.json), 'built-in' for the built-in list, or null.
function matchedBy(relativePath, targets) {
  const segments = toPosix(relativePath).split('/').filter(Boolean);
  const lowerName = segments[segments.length - 1].toLowerCase();
  const extension = path.posix.extname(lowerName);
  if (BUILT_IN_EXTENSIONS.has(extension) && lowerName !== extension) return 'a disc, firmware, app or Ghidra file type';
  if (segments.some(segment => segment.toLowerCase().endsWith(GHIDRA_FOLDER_EXTENSION) && segment.length > GHIDRA_FOLDER_EXTENSION.length)) {
    return 'a Ghidra project folder (.rep)';
  }
  // every leading folder counts too: a pattern naming a folder covers what is inside it
  const prefixes = segments.map((segment, index) => segments.slice(0, index + 1).join('/'));
  for (const target of targets) {
    if (target.matchers.some(matcher => prefixes.some(prefix => matcher.test(prefix)))) return `target "${target.name}"`;
  }
  return null;
}

// The folder the git command works in: the folder the hook follows, moved by each -C of the global flags.
function workingFolder(startFolder, globalArgs, toPath) {
  let folder = startFolder;
  for (let index = 0; index < globalArgs.length; index++) {
    if (globalArgs[index] === '-C' && globalArgs[index + 1] !== undefined) folder = path.resolve(folder, toPath(globalArgs[index + 1]));
  }
  return path.resolve(folder);
}

// The git dir and work tree the command names: --git-dir / --work-tree (glued or separate; a relative value is
// relative to the folder after the -C before it), else the GIT_DIR= / GIT_WORK_TREE= words in front of git.
function explicitPlaces(call, toPath) {
  let folder = call.folder;
  const places = { gitDir: null, workTree: null };
  const args = call.globalArgs;
  for (let index = 0; index < args.length; index++) {
    const glued = /^--(git-dir|work-tree)=(.*)$/.exec(args[index]);
    const separate = (args[index] === '--git-dir' || args[index] === '--work-tree') && args[index + 1] !== undefined;
    if (args[index] === '-C' && args[index + 1] !== undefined) folder = path.resolve(folder, toPath(args[++index]));
    else if (glued) places[glued[1] === 'git-dir' ? 'gitDir' : 'workTree'] = path.resolve(folder, toPath(glued[2]));
    else if (separate) {
      places[args[index] === '--git-dir' ? 'gitDir' : 'workTree'] = path.resolve(folder, toPath(args[index + 1]));
      index++;
    }
  }
  const env = {};
  for (const word of call.prefixWords || []) {
    const assignment = /^GIT_(DIR|WORK_TREE)=(.*)$/.exec(word);
    if (!assignment) continue;
    const key = assignment[1] === 'DIR' ? 'gitDir' : 'workTree';
    env[`GIT_${assignment[1]}`] = path.resolve(call.folder, toPath(assignment[2]));
    if (places[key] === null) places[key] = env[`GIT_${assignment[1]}`];
  }
  return { ...places, env };
}

// The top of the repo the command works on when it has .agents/project/re/, else null. A --work-tree is the top;
// with only a --git-dir the folder is the top (git's rule), tried with the folder above the git dir too.
function reTopOf(places, folder) {
  const hasReFolder = candidate => isDirectory(path.join(candidate, ...RE_FOLDER));
  if (places.workTree) return hasReFolder(places.workTree) ? places.workTree : null;
  if (places.gitDir) return [folder, path.dirname(places.gitDir)].find(hasReFolder) || null;
  return findReRepoTop(folder);
}

function listingFailure(what) {
  return { rule: `${what} could not be checked for reverse-engineering targets`, hint: 'split the command, or name the files one by one' };
}

// True when the word is the flag or an abbreviation git accepts (at least minimumLength characters), with or without =value.
function isFlag(word, longFlag, minimumLength) {
  const name = word.split('=')[0];
  return name.startsWith('--') && name.length >= minimumLength && longFlag.startsWith(name);
}

// The global flags the listing run keeps: where git works (-C, --git-dir, --work-tree) and how it reads pathspecs.
// Never -c, --config-env or --exec-path: a one-off config such as core.fsmonitor would run code inside the hook.
const PATHSPEC_GLOBAL_FLAGS = new Set(['--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs']);
const PLACE_FLAGS = new Set(['-C', '--git-dir', '--work-tree']);
const VALUE_GLOBAL_FLAGS = new Set(['-c', '--config-env', '--namespace', '--super-prefix']);
function safeGlobalArgs(globalArgs, toPath) {
  const kept = [];
  for (let index = 0; index < globalArgs.length; index++) {
    const word = globalArgs[index];
    const glued = /^(--git-dir|--work-tree)=(.*)$/.exec(word);
    if (PLACE_FLAGS.has(word) && globalArgs[index + 1] !== undefined) {
      kept.push(word, toPath(globalArgs[index + 1]));
      index++;
    } else if (glued) {
      kept.push(`${glued[1]}=${toPath(glued[2])}`);
    } else if (PATHSPEC_GLOBAL_FLAGS.has(word)) {
      kept.push(word);
    } else if (VALUE_GLOBAL_FLAGS.has(word)) {
      index++;
    }
  }
  return kept;
}

// The text lines of a git run; null when git did not run (time out, no git).
function gitLines(call, args) {
  const config = ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false'];
  const result = call.run('git', [...safeGlobalArgs(call.globalArgs, call.toPath), ...config, ...args],
    { cwd: call.folder, timeout: LISTING_TIMEOUT_MS, env: call.gitEnv && Object.keys(call.gitEnv).length > 0 ? { ...process.env, ...call.gitEnv } : undefined });
  if (result.status === null || result.status < 0) return null;
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

function unquoted(line) {
  return line.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
}

// The pathspec-from-file flag of the words: { present, readsInput } (the value - is standard input, which the listing
// run cannot feed).
function pathspecFile(words) {
  const at = words.findIndex(word => isFlag(word, '--pathspec-from-file', 13));
  if (at < 0) return { present: false, readsInput: false };
  const value = words[at].includes('=') ? words[at].slice(words[at].indexOf('=') + 1) : words[at + 1];
  return { present: true, readsInput: value === '-' };
}

const INTERACTIVE_LONG_FLAGS = [['--patch', 6], ['--interactive', 5], ['--edit', 4]];
function isInteractiveFlag(word) {
  return /^-[A-Za-z]*[pie][A-Za-z]*$/.test(word) || INTERACTIVE_LONG_FLAGS.some(([flag, length]) => isFlag(word, flag, length));
}

// The interactive flags of the words dropped: -p -i -e, even inside a cluster (-Ap is -A).
function withoutInteractiveFlags(words) {
  return words.flatMap(word => {
    if (/^-[A-Za-z]+$/.test(word)) {
      const letters = word.slice(1).replace(/[pie]/g, '');
      return letters === '' ? [] : [`-${letters}`];
    }
    return isInteractiveFlag(word) ? [] : [word];
  });
}

// The paths git add would take, relative to the repo top: git add --dry-run with the same flags and pathspecs (it
// honors .gitignore, -A, -u, -f). An interactive add (-p, -i, -e) may stage any tracked change: listed as -u.
function pathsOfAdd(call) {
  const interactive = call.rest.some(isInteractiveFlag);
  const flags = interactive ? ['-u', ...withoutInteractiveFlags(call.rest)] : call.rest;
  const lines = gitLines(call, ['add', '--dry-run', ...flags]);
  if (lines === null) return null;
  // a "remove" line is a deletion: it takes nothing new into the repo
  return { fromGit: lines.map(line => /^add (.*)$/.exec(line)).filter(Boolean).map(match => unquoted(match[1])), fromWords: [] };
}

// git mv: the words (relative to the folder) and each possible destination of a "Renaming <a> to <b>" line, which
// are tried against the repo top and the folder both.
function pathsOfMove(call) {
  const words = call.rest.filter(word => !word.startsWith('-'));
  const lines = gitLines(call, ['mv', '--dry-run', ...call.rest]);
  if (lines === null) return null;
  const destinations = [];
  for (const line of lines) {
    const match = /^Renaming (.*)$/.exec(line);
    if (!match) continue;
    for (let at = match[1].indexOf(' to '); at >= 0; at = match[1].indexOf(' to ', at + 1)) destinations.push(match[1].slice(at + 4));
  }
  return { fromGit: destinations, fromWords: [...words, ...destinations] };
}

// update-index --add (or --index-info, which adds without it): the names it would put in the index; null when it
// reads them from standard input.
function pathsOfUpdateIndex(call) {
  if (call.rest.some(word => isFlag(word, '--stdin', 5) || isFlag(word, '--index-info', 9))) return null;
  const words = call.rest.filter(word => !word.startsWith('-'));
  // --cacheinfo <mode>,<object>,<path> or <mode> <object> <path>: the path is the last part
  return { fromGit: [], fromWords: words.flatMap(word => [word, word.slice(word.lastIndexOf(',') + 1)]) };
}

// The tracked files commit -a (or commit <paths>) would stage: the changed ones, not the deleted, from the repo top.
function pathsOfCommit(call, pathspecs) {
  const lines = gitLines(call, ['diff', '--name-only', '--no-relative', '--diff-filter=d', '--', ...pathspecs]);
  return lines === null ? null : { fromGit: lines, fromWords: [] };
}

// A C-quoted pathspec line ("a\tb", "caf\303\251") as the name it stands for.
function unquoteC(line) {
  if (!/^".*"$/.test(line)) return line;
  const bytes = [];
  const escapes = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 };
  const body = line.slice(1, -1);
  for (let index = 0; index < body.length; index++) {
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(index + 1, index + 4));
    if (body[index] !== '\\') bytes.push(...Buffer.from(body[index]));
    else if (octal) {
      bytes.push(parseInt(octal[0], 8));
      index += 3;
    } else {
      const next = body[++index];
      bytes.push(next in escapes ? escapes[next] : next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

// The pathspecs the --pathspec-from-file of a commit names, read here (relative to the git command's folder) instead
// of by a git dry run, which would hash the listed files into .git/objects and lock the index. null when unreadable.
function pathspecsFromFile(call) {
  const at = call.rest.findIndex(word => isFlag(word, '--pathspec-from-file', 13));
  const value = call.rest[at].includes('=') ? call.rest[at].slice(call.rest[at].indexOf('=') + 1) : call.rest[at + 1];
  const nulSeparated = call.rest.some(word => isFlag(word, '--pathspec-file-nul', 13));
  let text;
  try {
    text = fs.readFileSync(path.resolve(workingFolder(call.folder, call.globalArgs, call.toPath), call.toPath(value)), 'utf8');
  } catch {
    return null;
  }
  const lines = nulSeparated ? text.split('\0') : text.split('\n').map(line => unquoteC(line.replace(/\r$/, '')));
  return lines.filter(Boolean);
}

// commit --pathspec-from-file=<f>: the tracked changes under the pathspecs of the file and of the command line.
function pathsOfCommitFromFile(call) {
  const filePathspecs = pathspecsFromFile(call);
  if (filePathspecs === null) return null;
  const separateValue = call.rest.findIndex(word => isFlag(word, '--pathspec-from-file', 13) && !word.includes('='));
  const pathspecs = call.commitPathspecs.filter(word => separateValue < 0 || word !== call.rest[separateValue + 1]);
  // no pathspec at all: git commit has nothing to take (and an empty diff pathspec would list every change)
  if (pathspecs.length + filePathspecs.length === 0) return { fromGit: [], fromWords: [] };
  return pathsOfCommit(call, [...pathspecs, ...filePathspecs]);
}

// The paths the git call would stage or name, or null when they could not be listed.
function pathsOf(call) {
  if (call.subcommand === 'add' || call.subcommand === 'stage') return pathsOfAdd(call);
  if (call.subcommand === 'mv') return pathsOfMove(call);
  if (call.subcommand === 'update-index') return pathsOfUpdateIndex(call);
  // commit: -a stages every changed tracked file; commit <paths> takes those paths as they are
  if (call.commitAll) return pathsOfCommit(call, []);
  if (pathspecFile(call.rest).present) return pathsOfCommitFromFile(call);
  return pathsOfCommit(call, call.commitPathspecs);
}

const GUARDED_SUBCOMMANDS = new Set(['add', 'stage', 'mv', 'update-index', 'commit']);

// Whether the call stages anything: a dry run, a commit of what is staged already, or an update-index that adds
// nothing, does not.
function stages(call) {
  const beforeDashes = call.rest.slice(0, call.rest.indexOf('--') < 0 ? call.rest.length : call.rest.indexOf('--'));
  if (call.subcommand === 'commit') {
    // flagWords: the message values of -m and the like are no flags; the word after a short group that ends in a
    // value letter (-am "--dry-run") is such a value too
    const words = call.flagWords || call.rest;
    if (words.some((word, index) => isFlag(word, '--dry-run', 5) && !/^-[A-Za-z]*[mFCcutS]$/.test(words[index - 1] || ''))) return false;
    return call.commitAll || call.commitPathspecs.length > 0 || pathspecFile(call.rest).present;
  }
  if (call.subcommand === 'add' || call.subcommand === 'stage' || call.subcommand === 'mv') {
    if (beforeDashes.some(word => isFlag(word, '--dry-run', 5) || /^-[A-Za-z]*n[A-Za-z]*$/.test(word))) return false;
  }
  if (call.subcommand === 'update-index') return call.rest.some(word => isFlag(word, '--add', 4) || isFlag(word, '--index-info', 9));
  return true;
}

// Returns { rule, hint } when the git call would stage a reverse-engineering target, else null. `call`:
//   { globalArgs, prefixWords, subcommand, rest, flagWords, folder, run, toPath, inputUnknown, commitAll, commitPathspecs }
// prefixWords = the words before git (GIT_DIR=x git add ...); flagWords = rest without the values of -m and the like.
// folder = where the hook thinks the command runs (a Windows path); toPath = Git Bash path -> Windows path;
// inputUnknown = the command's paths come from somewhere the hook cannot read (xargs, {}, a variable);
// commitAll = commit -a/--all/-am; commitPathspecs = commit's path words.
function check(call) {
  if (!GUARDED_SUBCOMMANDS.has(call.subcommand) || !stages(call)) return null;
  const toPath = call.toPath || (text => text);
  const folder = workingFolder(call.folder, call.globalArgs, toPath);
  const places = explicitPlaces(call, toPath);
  const top = reTopOf(places, folder);
  if (top === null) return null;
  const { targets, error } = readTargets(top);
  if (error) {
    return { rule: `git ${call.subcommand} is refused while ${error}`, hint: 'fix the file, then retry' };
  }
  const what = `git ${call.subcommand}`;
  const fileFlags = call.subcommand === 'add' || call.subcommand === 'stage' || call.subcommand === 'commit' ? pathspecFile(call.rest) : null;
  if (call.inputUnknown || (fileFlags && fileFlags.readsInput)) return listingFailure(what);
  const listed = pathsOf({ ...call, toPath, gitEnv: places.env });
  if (listed === null) return listingFailure(what);
  // git prints names from the repo top; the words of the command are relative to its folder
  const absolutes = [...listed.fromGit.map(name => path.resolve(top, name)), ...listed.fromWords.map(name => path.resolve(folder, name))];
  for (const absolute of absolutes) {
    const relative = toPosix(path.relative(top, absolute));
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    const reason = matchedBy(relative, targets);
    if (reason) return { rule: `${what} would stage ${relative}, ${reason} of .agents/project/re/`, hint: ARTIFACT_HINT };
  }
  return null;
}

module.exports = { check, globToRegExp, matchedBy };

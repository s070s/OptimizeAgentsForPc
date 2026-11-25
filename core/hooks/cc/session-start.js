'use strict';
// SessionStart: time, workflow settings, project resume task, git state and task list into context; records the session start time. (A client without hook
// events runs it from its plugin on the first prompt of a primary agent and adds its output to the system prompt.)
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('./boot').loadLib('session-start', 'context');
// lib.js does not re-export the per-repo snapshot path
const git = require('./git');
const wip = require('./wip');

// Lines per section (its `$ command` header included), so a long git status or task list cannot push out the git log:
// the four context lines above the sections plus these stay within 60 lines.
const STATUS_MAX_LINES = 20;
const LOG_MAX_LINES = 11;
const TASK_LIST_MAX_LINES = 12;
const RESUME_LINE_MAX_CHARS = 240;
// A commit subject or status line can run to paragraph length; the head of it shows the repo's message style.
const GIT_LINE_MAX_CHARS = 120;
// The commits Claude Code's own gitStatus block already lists (the 5 newest) when client.json nativeGitStatus is set.
const NATIVE_LOG_COMMITS = 5;
const LOG_COMMITS = 10;
const RESUME_INDEX_MAX_BYTES = 1024 * 1024;
// workflow.mjs runs before the git commands; a stall must not use up the time they need
const WORKFLOW_TIMEOUT_MS = 5000;
const COMPACT_NOTE = lib.client.compactNote;
const JUSTFILE_NAMES = ['justfile', 'Justfile', '.justfile'];
const MISE_FILE_NAMES = ['mise.toml', '.mise.toml'];
const BYTES_PER_GB = 1024 ** 3;
// install.ps1 rounds the RAM it reads; allow for that rounding
const RAM_TOLERANCE_GB = 1;

function outputLines(result) {
  if (result.status !== 0) return [];
  return result.stdout.replace(/\s+$/, '').split(/\r?\n/).filter(line => line !== '');
}

function hasAnyFile(directory, names) {
  return names.some(name => fs.existsSync(path.join(directory, name)));
}

// True when one of the names exists in cwd or in a folder above it up to the repo top (just and mise search upward too).
function hasFileUpToRoot(cwd, root, names) {
  const top = path.resolve(root);
  for (let directory = path.resolve(cwd); ; directory = path.dirname(directory)) {
    if (hasAnyFile(directory, names)) return true;
    if (directory.toLowerCase() === top.toLowerCase() || path.dirname(directory) === directory) return false;
  }
}

function shortLine(line) {
  return line.length <= GIT_LINE_MAX_CHARS ? line : `${line.slice(0, GIT_LINE_MAX_CHARS - 3)}...`;
}

// A truthy environment value: set, and not "0" or "false".
function envIsOn(name) {
  const value = (process.env[name] || '').trim().toLowerCase();
  return value !== '' && value !== '0' && value !== 'false';
}

// The value of a settings key in a JSON settings file; undefined when the file or the key is missing or unreadable.
function settingValue(file, key) {
  try {
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    return settings && typeof settings === 'object' ? settings[key] : undefined;
  } catch {
    return undefined;
  }
}

// True when the client's own context already carries the git status and the 5 newest commits (Claude Code's gitStatus
// block): client.json nativeGitStatus lists the environment variables that switch that block off, and the settings key
// (includeGitInstructions) that does the same when false. The client merges its settings files (docs/CLIENT-FACTS.md),
// so the key is read in the config dir's settings.json and then in the project's files (root = the repo top), and the
// last file that sets it wins.
function nativeGitStatusShown(root) {
  const native = lib.client.nativeGitStatus;
  if (!native) return false;
  if ((native.offWhenEnv || []).some(envIsOn)) return false;
  const settingsFiles = [
    path.join(lib.configDir(), 'settings.json'),
    ...(native.projectSettingsFiles || []).map(relativeFile => path.join(root, relativeFile)),
  ];
  const values = settingsFiles.map(file => settingValue(file, native.offWhenSetting)).filter(value => typeof value === 'boolean');
  return values.length === 0 || values[values.length - 1] !== false;
}

// The branch line of `git status -sb` and the later commits: what the native block lacks (its ahead/behind and older log).
function gitSections(cwd, nativeShown) {
  const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  const statusResult = lib.run('git', ['-C', cwd, '-c', 'color.ui=never', 'status', '-sb'], { env: gitEnv });
  let statusLines = outputLines(statusResult);
  const logArguments = nativeShown ? ['--skip', String(NATIVE_LOG_COMMITS), '-n', String(LOG_COMMITS - NATIVE_LOG_COMMITS)] : ['-n', String(LOG_COMMITS)];
  const statusHeader = nativeShown ? '$ git status -sb (branch line; the files are in the gitStatus block above)' : '$ git status -sb';
  const logHeader = `$ git log --oneline ${logArguments.join(' ')}`;
  if (nativeShown) statusLines = statusLines.slice(0, 1);
  const logLines = outputLines(lib.run('git', ['-C', cwd, 'log', '--oneline', ...logArguments]));
  return [
    ...cappedSection([statusHeader, ...statusLines].map(shortLine), STATUS_MAX_LINES),
    ...cappedSection([logHeader, ...logLines].map(shortLine), LOG_MAX_LINES),
  ];
}

// One line when the CPU threads or RAM differ from what install.ps1 recorded, so its limits get refreshed.
function hardwareNotice() {
  const profile = lib.readPcProfile();
  if (!profile) return `no pc-profile.json: run install.ps1 -Clients ${lib.client.id} so limits fit this PC`;
  const threads = os.cpus().length;
  const ramGb = Math.round(os.totalmem() / BYTES_PER_GB);
  const threadsChanged = Number.isInteger(profile.threads) && profile.threads !== threads;
  const ramChanged = typeof profile.ramGb === 'number' && Math.abs(profile.ramGb - ramGb) > RAM_TOLERANCE_GB;
  if (!threadsChanged && !ramChanged) return null;
  return `hardware changed since the last install (${profile.threads} -> ${threads} threads, ${profile.ramGb} -> ${ramGb} GB): `
    + `run install.ps1 -Clients ${lib.client.id} -SkipToolkit -SkipPlugins`;
}

// The active workflow settings as one line (scripts/workflow.mjs line, which reads the project file from cwd); null when
// the script is missing or fails, so a broken settings file never breaks the session start.
function workflowLine(cwd) {
  const configDir = lib.configDir();
  const script = path.join(configDir, 'scripts', 'workflow.mjs');
  if (!fs.existsSync(script) || !fs.existsSync(cwd)) return null;
  const result = lib.run(process.execPath, [script, 'line', '--config-dir', configDir], { cwd, timeout: WORKFLOW_TIMEOUT_MS });
  const line = result.status === 0 ? result.stdout.trim() : '';
  return line === '' ? null : line;
}

// One line with the project's resume task, from the index that scripts/tasks.mjs build writes (resume_task_id and
// resume_label are already decided there); null when there is no index or it is not the expected shape.
function oneLine(text) {
  return text.replace(/[\r\n]/g, ' ');
}

// A linked worktree has no copy of an uncommitted, ignored or local .agents/project: when its own folder is missing,
// the main worktree's folder (the parent of the common git dir) is used; the worktree's own folder wins when it exists.
function projectFolderRoot(top, commonDir) {
  if (fs.existsSync(path.join(top, '.agents', 'project'))) return top;
  if (!commonDir || path.basename(commonDir) !== '.git') return top;
  const mainTop = path.dirname(commonDir);
  return fs.existsSync(path.join(mainTop, '.agents', 'project')) ? mainTop : top;
}

function resumeTaskLine(projectRoot) {
  const indexFile = path.join(projectRoot, '.agents', 'project', 'tasks', 'index.json');
  try {
    if (fs.statSync(indexFile).size > RESUME_INDEX_MAX_BYTES) return null;
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    if (index === null || typeof index !== 'object' || typeof index.resume_label !== 'string') return null;
    const label = oneLine(index.resume_label);
    if (index.resume_task_id === null) return `project tasks: ${label}`.slice(0, RESUME_LINE_MAX_CHARS);
    if (typeof index.resume_task_id !== 'string') return null;
    const task = Array.isArray(index.tasks) ? index.tasks.find(entry => entry && entry.task_id === index.resume_task_id) : null;
    const title = task && typeof task.title === 'string' ? ` ${oneLine(task.title)}` : '';
    return `project tasks, resume (${label}): ${oneLine(index.resume_task_id)}${title}`.slice(0, RESUME_LINE_MAX_CHARS);
  } catch (error) {
    return null;
  }
}

// One line naming the project memory index when it holds entries (a "- " line each), so a fact an agent recorded
// there is found in the next session; null when the file is missing, unreadable, over 1 MB or has no entry.
function projectMemoryLine(projectRoot) {
  const memoryFile = path.join(projectRoot, '.agents', 'project', 'memory', 'MEMORY.md');
  try {
    if (fs.statSync(memoryFile).size > RESUME_INDEX_MAX_BYTES) return null;
    const entries = fs.readFileSync(memoryFile, 'utf8').split(/\r?\n/).filter(line => line.startsWith('- ')).length;
    return entries === 0 ? null : `project memory: ${entries} ${entries === 1 ? 'entry' : 'entries'} in .agents/project/memory/MEMORY.md`;
  } catch (error) {
    return null;
  }
}

// The section's lines, cut to maxLines with a marker saying how many were left out.
function cappedSection(lines, maxLines) {
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), `... (+${lines.length - maxLines + 1} more)`];
}

lib.main('session-start', input => {
  const source = lib.field(input, 'source');
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const now = new Date();
  const lines = [`now ${lib.localIso(now)} local | ${now.toISOString().slice(0, 19)}Z UTC`];

  // kept when it exists, so a resumed session keeps its original start; touched, so the sweep keeps it
  const sessionId = lib.field(input, 'session_id');
  const startFile = lib.startFilePath(sessionId);
  lib.touchSessionFiles(sessionId); // the start, attributed and per-repo snapshot files
  if (startFile && !fs.existsSync(startFile)) lib.writeFileAtomic(startFile, String(Math.floor(now.getTime() / 1000)));
  // one call gives the top level and the common git dir (git 2.31 and later); older git answers with the top level only
  let topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (topLevel.status !== 0) topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  const [top = null, commonDirText = null] = topLevel.status === 0 ? topLevel.stdout.trim().split('\n').map(line => line.trim()) : [];
  const commonDir = commonDirText ? path.resolve(commonDirText) : null;
  if (source === 'compact') {
    // only when there is a wip memory to read, and with its path
    const wipFile = wip.findWipFile(lib.field(input, 'transcript_path'), top ? [cwd, top] : [cwd], sessionId);
    if (wipFile) lines.push(`${COMPACT_NOTE} The file: ${wipFile}`);
  }
  const notice = hardwareNotice();
  if (notice) lines.push(notice);
  const workflow = workflowLine(cwd);
  if (workflow) lines.push(workflow);
  // the task index sits under the repo top (scripts/tasks.mjs), whatever folder the session was launched in
  const projectRoot = top ? projectFolderRoot(top, commonDir) : cwd;
  const resumeLine = resumeTaskLine(projectRoot);
  if (resumeLine) lines.push(resumeLine);
  const memoryLine = projectMemoryLine(projectRoot);
  if (memoryLine) lines.push(memoryLine);

  if (top) {
    // what is already uncommitted in this repo now, so the Stop hook only blocks for changes made later; one file per
    // repo (a stop in another repo finds none and goes by the session start time instead)
    const snapshotFile = git.repoSnapshotFilePath(sessionId, top);
    if (source !== 'compact' && snapshotFile && !fs.existsSync(snapshotFile)) {
      // no snapshot when git failed: a wrong one would count the user's own dirty files as the session's
      const signatures = lib.dirtySignatures(cwd, top);
      if (signatures) lib.writeFileAtomic(snapshotFile, JSON.stringify(signatures));
    }
    lines.push(...gitSections(cwd, nativeGitStatusShown(top)));
    // the cheap file check first: the PATH walk of resolveCommand costs tens of ms
    if (hasFileUpToRoot(cwd, top, JUSTFILE_NAMES)) {
      const just = lib.resolveCommand('just');
      if (just) lines.push(...cappedSection(['$ just --list', ...outputLines(lib.run(just, ['--list'], { cwd }))], TASK_LIST_MAX_LINES));
    }
    if (hasFileUpToRoot(cwd, top, MISE_FILE_NAMES)) {
      const mise = lib.resolveCommand('mise');
      if (mise) lines.push(...cappedSection(['$ mise tasks', ...outputLines(lib.run(mise, ['tasks'], { cwd }))], TASK_LIST_MAX_LINES));
    }
  }

  lib.writeOut(lines.join('\n') + '\n');
});

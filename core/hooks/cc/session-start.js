'use strict';
// SessionStart: time, workflow settings, project resume task, git state and task list into context; records the session start time. (A client without hook
// events runs it from its plugin on the first prompt of a primary agent and adds its output to the system prompt.)
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('./boot').loadLib('session-start', 'context');
// loaded by lib.js already (boot.js reports a missing one); lib.js does not re-export the per-repo snapshot path
const git = require('./git');

// Lines per section (its `$ command` header included), so a long git status or task list cannot push out the git log:
// the four context lines above the sections plus these stay within 60 lines.
const STATUS_MAX_LINES = 20;
const LOG_MAX_LINES = 11;
const TASK_LIST_MAX_LINES = 12;
const RESUME_LINE_MAX_CHARS = 240;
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

function resumeTaskLine(cwd) {
  const indexFile = path.join(cwd, '.agents', 'project', 'tasks', 'index.json');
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
  lib.touchSessionFiles(sessionId);
  if (startFile && !fs.existsSync(startFile)) lib.writeFileAtomic(startFile, String(Math.floor(now.getTime() / 1000)));
  if (source === 'compact') lines.push(COMPACT_NOTE);
  const notice = hardwareNotice();
  if (notice) lines.push(notice);
  const workflow = workflowLine(cwd);
  if (workflow) lines.push(workflow);
  const resumeLine = resumeTaskLine(cwd);
  if (resumeLine) lines.push(resumeLine);

  const topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  if (topLevel.status === 0) {
    // what is already uncommitted in this repo now, so the Stop hook only blocks for changes made later; one file per
    // repo (a stop in another repo finds none and goes by the session start time instead)
    const root = topLevel.stdout.trim();
    const snapshotFile = git.repoSnapshotFilePath(sessionId, root);
    if (source !== 'compact' && snapshotFile && !fs.existsSync(snapshotFile)) {
      // no snapshot when git failed: a wrong one would count the user's own dirty files as the session's
      const signatures = lib.dirtySignatures(cwd, root);
      if (signatures) lib.writeFileAtomic(snapshotFile, JSON.stringify(signatures));
    }
    const statusLines = ['$ git status -sb', ...outputLines(lib.run('git', ['-C', cwd, '-c', 'color.ui=never', 'status', '-sb']))];
    lines.push(...cappedSection(statusLines, STATUS_MAX_LINES));
    lines.push(...cappedSection(['$ git log --oneline -n 10', ...outputLines(lib.run('git', ['-C', cwd, 'log', '--oneline', '-n', '10']))], LOG_MAX_LINES));
    const just = lib.resolveCommand('just');
    if (just && hasAnyFile(cwd, JUSTFILE_NAMES)) {
      lines.push(...cappedSection(['$ just --list', ...outputLines(lib.run(just, ['--list'], { cwd }))], TASK_LIST_MAX_LINES));
    }
    const mise = lib.resolveCommand('mise');
    if (mise && hasAnyFile(cwd, MISE_FILE_NAMES)) {
      lines.push(...cappedSection(['$ mise tasks', ...outputLines(lib.run(mise, ['tasks'], { cwd }))], TASK_LIST_MAX_LINES));
    }
  }

  lib.writeOut(lines.join('\n') + '\n');
});

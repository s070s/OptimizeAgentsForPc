'use strict';
// Stop: blocks the stop once while a wip memory exists, files are uncommitted or HEAD carries AI attribution.
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

const HOOK = 'stop';
const ATTRIBUTION = /Co-Authored-By:.*(Claude|Anthropic|anthropic\.com)|Generated with \[Claude Code\]|Claude-Session:|claude\.ai\/code\/session/i;

// Claude's project memory folder name: the Windows path with every non-alphanumeric character as '-'.
function projectSlug(directory) {
  return directory.replace(/\//g, '\\').replace(/[^A-Za-z0-9]/g, '-');
}

function wipExists(directories) {
  const projectsDir = path.join(lib.configDir(), 'projects');
  return directories.some(directory => fs.existsSync(path.join(projectsDir, projectSlug(directory), 'memory', 'wip.md')));
}

function headIsAttributedSessionCommit(cwd, startFile) {
  const startSeconds = lib.readStartSeconds(startFile);
  if (startSeconds === null) return false;
  const userEmail = lib.run('git', ['-C', cwd, 'config', 'user.email']).stdout.trim().toLowerCase();
  const head = lib.run('git', ['-C', cwd, 'log', '-1', '--format=%ae%n%ct']);
  if (head.status !== 0 || userEmail === '') return false;
  const [authorEmail, committerTime] = head.stdout.trim().split(/\r?\n/);
  if ((authorEmail || '').toLowerCase() !== userEmail) return false;
  if (Number(committerTime) < startSeconds) return false;
  const message = lib.run('git', ['-C', cwd, 'log', '-1', '--format=%B']).stdout;
  return ATTRIBUTION.test(message);
}

lib.main(HOOK, input => {
  if (lib.field(input, 'stop_hook_active') === true) return;
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  if (topLevel.status !== 0) return;

  if (wipExists([cwd, topLevel.stdout.trim()])) {
    lib.block(HOOK, 'wip memory exists', 'continue the work; if you are waiting for my answer or stopped at the deadline, say so in one line and stop again, this check runs once');
  }

  const status = lib.run('git', ['-C', cwd, 'status', '--porcelain', '--', '.']);
  if (status.status === 0 && status.stdout.trim() !== '') {
    lib.block(HOOK, 'uncommitted changes', 'commit the task\'s files, or state in the report that they predate this session or that you are waiting for my answer; this check runs once');
  }

  const startFile = lib.startFilePath(lib.field(input, 'session_id'));
  if (!startFile || !fs.existsSync(startFile)) return;
  if (headIsAttributedSessionCommit(cwd, startFile)) {
    lib.block(HOOK, 'HEAD carries AI attribution', 'unpushed → git commit --amend without the trailer; pushed → report it');
  }
});

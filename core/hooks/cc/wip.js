'use strict';
// The session's wip memory file (<config dir>/projects/<project>/memory/wip.md), which stop.js checks and session-start.js
// names after a compaction.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

// enough of a wip memory to hold its frontmatter
const WIP_HEAD_BYTES = 2048;

// The project memory folder name: the Windows path with every non-alphanumeric character as '-'
// (<config dir>/projects/<slug>/memory/wip.md: the client's memory folder, which its rules name).
function projectSlug(directory) {
  return directory.replace(/\//g, '\\').replace(/[^A-Za-z0-9]/g, '-');
}

function samePath(first, second) {
  const normalize = value => (process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));
  return normalize(first) === normalize(second);
}

// The session's project folder when the transcript is the client's own, <config dir>/projects/<project>/<id>.jsonl
// (Claude Code keeps the project's memory folder beside it, named after the folder the session was launched in);
// null for a transcript elsewhere, such as an adapter's stand-in written to the temp folder at each stop.
function nativeProjectDir(transcriptPath) {
  if (typeof transcriptPath !== 'string' || transcriptPath === '') return null;
  const projectDir = path.dirname(path.resolve(transcriptPath));
  return samePath(path.dirname(projectDir), path.join(paths.configDir(), 'projects')) ? projectDir : null;
}

// True when the wip memory's frontmatter names another session as the one that wrote it (originSessionId, where the
// client records one): a session that moved into another project's folder finds that project's own sessions' wip there.
function isOtherSessionsWip(wipFile, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return false;
  let head = '';
  try {
    const descriptor = fs.openSync(wipFile, 'r');
    try {
      const buffer = Buffer.alloc(WIP_HEAD_BYTES);
      head = buffer.toString('utf8', 0, fs.readSync(descriptor, buffer, 0, WIP_HEAD_BYTES, 0));
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    return false;
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head.replace(/^﻿/, ''));
  const origin = frontmatter && /^\s*originSessionId:\s*["']?([^\s"'#]+)/m.exec(frontmatter[1]);
  return Boolean(origin) && origin[1] !== sessionId;
}

// The transcript's own project folder first (it holds the launch folder's memory even when cwd is a repo below it or
// no repo at all), then the folders derived from the given directories, unless another session wrote their wip.
// Returns the wip memory's path, or null when there is none.
function findWipFile(transcriptPath, directories, sessionId) {
  const projectDir = nativeProjectDir(transcriptPath);
  const nativeWipFile = projectDir ? path.join(projectDir, 'memory', 'wip.md') : null;
  if (nativeWipFile && fs.existsSync(nativeWipFile)) return nativeWipFile;
  const projectsDir = path.join(paths.configDir(), 'projects');
  const wipFiles = directories.map(directory => path.join(projectsDir, projectSlug(directory), 'memory', 'wip.md'));
  return wipFiles.find(wipFile => fs.existsSync(wipFile) && !isOtherSessionsWip(wipFile, sessionId)) || null;
}

module.exports = {
  findWipFile,
  nativeProjectDir,
};

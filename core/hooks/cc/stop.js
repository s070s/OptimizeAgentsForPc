'use strict';
// Stop: blocks the stop once while a wip memory exists, files are uncommitted or HEAD carries AI attribution.
// (OpenCode: the plugin runs it when a turn finishes; a block becomes a follow-up prompt to the session.)
const fs = require('fs');
const path = require('path');
require('./paths').ensureTempDir();
const lib = require('./lib');

const HOOK = 'stop';
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
// Markdown and brackets that may follow the final '?' of a closing question.
const TRAILING_MARKUP = /[\s*_)\]"'`>]+$/;
// ASCII, Greek (U+037E) and fullwidth (U+FF1F) question marks, as code points so the file stays plain ASCII.
const QUESTION_MARKS = [0x3f, 0x37e, 0xff1f].map(code => String.fromCharCode(code));
// client.json attributionPatterns: regular expression texts, any of which marks a commit message as AI-attributed
const ATTRIBUTION = new RegExp(lib.client.attributionPatterns.join('|'), 'i');
// client.json questionTools: { name, inputField? }; with inputField the call asks only when that input is set
const QUESTION_TOOLS = lib.client.questionTools;

// The project memory folder name: the Windows path with every non-alphanumeric character as '-'
// (<config dir>/projects/<slug>/memory/wip.md: Claude Code's memory folder; the OpenCode rules name the same one).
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

// Last TRANSCRIPT_TAIL_BYTES of the file as text; when cut mid-file the first (partial) line is dropped.
function readTranscriptTail(transcriptPath) {
  const descriptor = fs.openSync(transcriptPath, 'r');
  try {
    const size = fs.fstatSync(descriptor).size;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(descriptor, buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    if (start === 0) return text;
    const firstNewline = text.indexOf('\n');
    return firstNewline === -1 ? '' : text.slice(firstNewline + 1);
  } finally {
    fs.closeSync(descriptor);
  }
}

// Entries of the transcript tail that are JSON objects; blank, partial and non-object lines are ignored.
function readTranscript(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !fs.existsSync(transcriptPath)) return [];
  const entries = [];
  for (const line of readTranscriptTail(transcriptPath).split(/\r?\n/)) {
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) entries.push(entry);
    } catch {
      // blank or partial line
    }
  }
  return entries;
}

// Content blocks that are objects; null and other non-object blocks are ignored.
function contentBlocks(entry) {
  const content = entry && entry.message ? entry.message.content : null;
  if (!Array.isArray(content)) return [];
  return content.filter(block => block && typeof block === 'object');
}

function isToolResultOnly(entry) {
  const blocks = contentBlocks(entry);
  return blocks.length > 0 && blocks.every(block => block && block.type === 'tool_result');
}

// A tool call to one of the client's question tools (with its inputField set, when the tool names one).
function isQuestionCall(block) {
  return QUESTION_TOOLS.some(tool => block.name === tool.name
    && (!tool.inputField || Boolean(block.input && block.input[tool.inputField])));
}

// True when the last assistant turn asks the user something: a question tool, or a closing paragraph with '?'.
function isWaitingForAnswer(transcriptPath) {
  const entries = readTranscript(transcriptPath);
  let turnStart = entries.length - 1;
  while (turnStart >= 0 && !(entries[turnStart].type === 'user' && !isToolResultOnly(entries[turnStart]))) turnStart--;
  const blocks = entries.slice(turnStart + 1).filter(entry => entry.type === 'assistant').flatMap(contentBlocks);
  const askedByTool = blocks.some(block => block && block.type === 'tool_use' && isQuestionCall(block));
  if (askedByTool) return true;
  const texts = blocks.filter(block => block && block.type === 'text' && String(block.text || '').trim() !== '');
  if (texts.length === 0) return false;
  const paragraphs = String(texts[texts.length - 1].text).trim().split(/\r?\n\s*\r?\n/);
  const closing = paragraphs[paragraphs.length - 1].replace(TRAILING_MARKUP, '');
  return QUESTION_MARKS.some(mark => closing.endsWith(mark));
}

// Without a snapshot (older session) every dirty path counts as new.
function hasChangesSinceSnapshot(cwd, root, sessionId) {
  const current = lib.dirtySignatures(cwd, root);
  const snapshotFile = lib.snapshotFilePath(sessionId);
  let before = {};
  try {
    before = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  } catch {
    // no readable snapshot
  }
  return Object.keys(current).some(changedPath => before[changedPath] !== current[changedPath]);
}

lib.main(HOOK, input => {
  if (lib.field(input, 'stop_hook_active') === true) return;
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  if (topLevel.status !== 0) return;

  const sessionId = lib.field(input, 'session_id');
  const waitingForAnswer = isWaitingForAnswer(lib.field(input, 'transcript_path'));
  if (!waitingForAnswer && wipExists([cwd, topLevel.stdout.trim()])) {
    lib.block(HOOK, 'wip memory exists', 'continue the work; if you stopped at the deadline, say so in one line and stop again, this check runs once');
  }

  // a closing question waits for the user: wip and uncommitted files are expected then, attribution is not
  if (!waitingForAnswer && hasChangesSinceSnapshot(cwd, topLevel.stdout.trim(), sessionId)) {
    lib.block(HOOK, 'uncommitted changes', 'commit the task\'s files, or state in the report that you are waiting for my answer; this check runs once');
  }

  const startFile = lib.startFilePath(sessionId);
  if (!startFile || !fs.existsSync(startFile)) return;
  if (headIsAttributedSessionCommit(cwd, startFile)) {
    lib.block(HOOK, 'HEAD carries AI attribution', 'unpushed → git commit --amend without the trailer; pushed → report it');
  }
});

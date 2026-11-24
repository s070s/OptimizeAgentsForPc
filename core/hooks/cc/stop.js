'use strict';
// Stop: blocks the stop once while a wip memory exists, files are uncommitted or a session commit carries AI attribution;
// none of that while background tasks still run. SubagentStop: blocks once while the agent's background tasks run.
// (A client without hook events runs it from its plugin when a turn finishes; a block becomes a follow-up prompt.)
const fs = require('fs');
const path = require('path');

const HOOK = 'stop';
const lib = require('./boot').loadLib(HOOK, 'note');
// loaded by lib.js already (boot.js reports a missing one); lib.js does not re-export the per-repo snapshot path
const git = require('./git');
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const MS_PER_SECOND = 1000;
// workflow.mjs is a quick local read, but a node start on a busy PC took over 3 s (a missed read falls back to
// commit=auto, a wrong block); 8 s stays well inside every client's stop budget (20 s or more)
const WORKFLOW_TIMEOUT_MS = 8000;
const COMMIT_ADVICE = 'commit the task\'s files, or state in the report that you are waiting for my answer; this check runs once';
const ASK_BEFORE_COMMIT_ADVICE = 'ask me before committing the task\'s files, or state in the report that you are waiting for my answer; this check runs once';
// Markdown and brackets that may follow the final '?' of a closing question.
const TRAILING_MARKUP = /[\s*_)\]"'`>]+$/;
// A numbered or lettered item ("1. a", "a)") or a checkbox ("[ ] a") offers an answer at any length.
const NUMBERED_ITEM_LINE = /^\s*(?:\d+[.)]|[A-Za-z][.)]|\[[ xX]?\])\s+\S/;
// A bullet ("- a", "* a", "+ a"); its text is captured.
const BULLET_LINE = /^\s*[-*+]\s+(.*)$/;
// A bullet offers an answer only when it is short and has no "x: y" explanation (a report's bullets do).
const MAX_OPTION_TEXT_LENGTH = 40;
// "(y/n)" on a line of its own.
const YES_NO_LINE = /^\s*\(?(?:y\/n|yes\/no)\)?\s*$/i;
// A single word, optionally bold or backticked, counts as an option only when it is a usual answer.
const SINGLE_WORD_LINE = /^\s*(?:\*\*|`)?([\p{L}\p{N}_/-]+)(?:\*\*|`)?\s*$/u;
const ANSWER_WORDS = new Set(['yes', 'no', 'y', 'n', 'ok', 'okay', 'skip', 'later', 'now', 'both', 'neither', 'continue', 'stop', 'cancel']);
// Options on the question's own line: "Commit? (y/n)", "Push now or later? (now/later)".
const INLINE_OPTIONS = /\s*\((?:y\/n|yes\/no|[\w ]{1,20}(?:\/[\w ]{1,20})+)\)\s*$/i;
// A markdown heading or a wholly bold line.
const HEADING_OR_BOLD_LINE = /^\s*(?:#{1,6}\s|\*\*.*\*\*\s*$)/;
const MAX_OPTION_LINES = 30;
const MAX_SESSION_COMMITS = 200;
// The HEAD reflog entries read to tell this worktree's commits from other worktrees' (twice the commit cap: amends,
// resets and checkouts add entries too).
const MAX_REFLOG_ENTRIES = 400;
// enough of a wip memory to hold its frontmatter
const WIP_HEAD_BYTES = 2048;
// Fields of one commit record; records end with NUL (git log -z), which a commit message cannot contain.
const FIELD_SEPARATOR = '\x1f';
// ASCII, Greek (U+037E) and fullwidth (U+FF1F) question marks, as code points so the file stays plain ASCII.
const QUESTION_MARKS = [0x3f, 0x37e, 0xff1f].map(code => String.fromCharCode(code));
// client.json attributionPatterns: regular expression texts, any of which marks a commit message as AI-attributed
const ATTRIBUTION = new RegExp(lib.client.attributionPatterns.join('|'), 'i');
// client.json questionTools: { name, inputField? }; with inputField the call asks only when that input is set
const QUESTION_TOOLS = lib.client.questionTools;
// client.json backgroundTasks: patterns whose first group is the id of a background task (shell or agent) that was
// launched or that finished, matched in the transcript's user entries (tool results and completion notices)
const toPatterns = texts => texts.map(text => new RegExp(text, 'g'));
const BACKGROUND_LAUNCHED = toPatterns(lib.client.backgroundTasks.launched);
const BACKGROUND_FINISHED = toPatterns(lib.client.backgroundTasks.finished);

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
  return samePath(path.dirname(projectDir), path.join(lib.configDir(), 'projects')) ? projectDir : null;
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
  const projectsDir = path.join(lib.configDir(), 'projects');
  const wipFiles = directories.map(directory => path.join(projectsDir, projectSlug(directory), 'memory', 'wip.md'));
  return wipFiles.find(wipFile => fs.existsSync(wipFile) && !isOtherSessionsWip(wipFile, sessionId)) || null;
}

// Shas of the user's commits made since the session started whose message carries AI attribution. Only commits this
// worktree's HEAD has pointed at count: a parallel session's commit in another worktree is not this session's to fix.
// The messages are tested first: almost no commit matches, and the user's email and the reflog (two more git runs) are
// read only for the few that do.
function attributedSessionCommits(cwd, startFile) {
  const startSeconds = lib.readStartSeconds(startFile);
  if (startSeconds === null) return [];
  const log = lib.run('git', ['-C', cwd, 'log', '-z', '--branches', 'HEAD', `-n${MAX_SESSION_COMMITS}`, `--format=%H${FIELD_SEPARATOR}%ae${FIELD_SEPARATOR}%ct${FIELD_SEPARATOR}%B`]);
  if (log.status !== 0) return [];
  const candidates = [];
  for (const record of log.stdout.split('\0')) {
    const [sha, authorEmail, committerTime, ...messageParts] = record.trim().split(FIELD_SEPARATOR);
    if (!sha || Number(committerTime) < startSeconds) continue;
    if (ATTRIBUTION.test(messageParts.join(FIELD_SEPARATOR))) candidates.push({ sha, authorEmail: (authorEmail || '').toLowerCase() });
  }
  if (candidates.length === 0) return [];
  const userEmail = lib.run('git', ['-C', cwd, 'config', 'user.email']).stdout.trim().toLowerCase();
  if (userEmail === '') return [];
  const ownShas = headReflogShas(cwd);
  return candidates.filter(({ sha, authorEmail }) => ownShas.has(sha) && authorEmail === userEmail).map(({ sha }) => sha);
}

function headReflogShas(cwd) {
  const reflog = lib.run('git', ['-C', cwd, 'log', '-g', 'HEAD', `-n${MAX_REFLOG_ENTRIES}`, '--format=%H']);
  return new Set(reflog.status === 0 ? reflog.stdout.split(/\r?\n/).filter(Boolean) : []);
}

// Shas already reported live in a small file beside the session's start file, so each commit blocks at most once.
function reportedFilePath(startFile) {
  return startFile.replace(/\.start$/, '.attributed');
}

function readReportedShas(reportedFile) {
  try {
    return fs.readFileSync(reportedFile, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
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

function isOptionLine(line) {
  if (NUMBERED_ITEM_LINE.test(line)) return true;
  const bullet = BULLET_LINE.exec(line);
  if (bullet) return bullet[1].length <= MAX_OPTION_TEXT_LENGTH && !bullet[1].includes(':');
  const word = SINGLE_WORD_LINE.exec(line);
  if (word) return ANSWER_WORDS.has(word[1].toLowerCase());
  return YES_NO_LINE.test(line);
}

// True when the text ends with a question, optionally followed only by answer options (a list, "(y/n)", single words).
function endsWithQuestion(text) {
  const lines = text.split(/\r?\n/).map(line => line.trimEnd()).filter(line => line.trim() !== '');
  let index = lines.length - 1;
  let optionCount = 0;
  while (index > 0 && optionCount < MAX_OPTION_LINES && isOptionLine(lines[index]) && !endsWithQuestionMark(lines[index])) {
    index--;
    optionCount++;
  }
  if (index < 0 || !endsWithQuestionMark(lines[index])) return false;
  // a heading or a wholly bold line above options is a title of a report, not a question to the user
  return !(optionCount > 0 && HEADING_OR_BOLD_LINE.test(lines[index]));
}

function endsWithQuestionMark(line) {
  const closing = line.replace(INLINE_OPTIONS, '').replace(TRAILING_MARKUP, '');
  return QUESTION_MARKS.some(mark => closing.endsWith(mark));
}

// The text of a user entry: plain text, text blocks and the text of tool results.
function userEntryText(entry) {
  const content = entry && entry.message ? entry.message.content : null;
  if (typeof content === 'string') return content;
  const texts = [];
  for (const block of contentBlocks(entry)) {
    if (typeof block.text === 'string') texts.push(block.text);
    if (typeof block.content === 'string') texts.push(block.content);
    if (Array.isArray(block.content)) {
      for (const inner of block.content) if (inner && typeof inner.text === 'string') texts.push(inner.text);
    }
  }
  return texts.join('\n');
}

function matchedIds(patterns, text, ids) {
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) ids.add(match[1]);
  }
}

// The ids of the background tasks launched in the transcript tail that have no completion notice yet.
function runningBackgroundTasks(entries) {
  if (BACKGROUND_LAUNCHED.length === 0) return [];
  const launched = new Set();
  const finished = new Set();
  for (const entry of entries) {
    if (entry.type !== 'user') continue;
    const text = userEntryText(entry);
    matchedIds(BACKGROUND_LAUNCHED, text, launched);
    matchedIds(BACKGROUND_FINISHED, text, finished);
  }
  return [...launched].filter(id => !finished.has(id));
}

// A subagent's transcript: the payload's agent_transcript_path, else <session transcript without .jsonl>/subagents/
// agent-<agent_id>.jsonl (where Claude Code keeps it).
function agentTranscriptPath(input) {
  const given = lib.field(input, 'agent_transcript_path');
  if (typeof given === 'string' && given !== '') return given;
  const sessionTranscript = lib.field(input, 'transcript_path');
  const agentId = lib.field(input, 'agent_id');
  if (typeof sessionTranscript !== 'string' || typeof agentId !== 'string' || !/^[\w-]+$/.test(agentId)) return null;
  return path.join(sessionTranscript.replace(/\.jsonl$/i, ''), 'subagents', `agent-${agentId}.jsonl`);
}

// SubagentStop: an agent that ends with its background commands still running leaves them to fire late notices (or
// run on for good), so its stop is refused once with their ids. Nothing else is checked: the session's own stop does.
function checkSubagentBackgroundTasks(input) {
  if (lib.field(input, 'stop_hook_active') === true) return;
  const running = runningBackgroundTasks(readTranscript(agentTranscriptPath(input)));
  if (running.length === 0) return;
  lib.block(HOOK, `background tasks still running: ${running.join(', ')}`, 'wait for each completion notice, or stop each task and then its leftover child processes by PID, before you report; this check runs once');
}

// True when the last assistant turn asks the user something: its last block is a question tool call nobody answered
// yet (an answered one is followed by its tool_result), or its closing text ends with '?' (and maybe answer options).
function isWaitingForAnswer(entries) {
  let turnStart = entries.length - 1;
  while (turnStart >= 0 && !(entries[turnStart].type === 'user' && !isToolResultOnly(entries[turnStart]))) turnStart--;
  const turnEntries = entries.slice(turnStart + 1);
  const turnBlocks = turnEntries.flatMap(contentBlocks);
  const lastBlock = turnBlocks[turnBlocks.length - 1];
  if (lastBlock && lastBlock.type === 'tool_use' && isQuestionCall(lastBlock)) return true;
  const blocks = turnEntries.filter(entry => entry.type === 'assistant').flatMap(contentBlocks);
  const texts = blocks.filter(block => block && block.type === 'text' && String(block.text || '').trim() !== '');
  if (texts.length === 0) return false;
  return endsWithQuestion(String(texts[texts.length - 1].text).trim());
}

// The session's start in epoch ms: its start file, else the birth of the client's own transcript (made when the session
// began; an adapter's stand-in is made at each stop, so it says nothing); null when neither is known. The start file
// holds whole seconds: its whole second counts as before the start, so a file the user saved just before is not the
// session's (the session's first edit comes seconds after its start).
function sessionStartMs(sessionId, transcriptPath) {
  try {
    const startSeconds = lib.readStartSeconds(lib.startFilePath(sessionId));
    if (startSeconds !== null) return (startSeconds + 1) * MS_PER_SECOND;
  } catch {
    // no start file
  }
  if (!nativeProjectDir(transcriptPath)) return null;
  try {
    return fs.statSync(transcriptPath).birthtimeMs || null;
  } catch {
    return null;
  }
}

// The mtime of the folder, or of its nearest ancestor below the repo top that still exists.
function folderMtimeMs(top, folder) {
  for (let current = folder; ; current = path.dirname(current)) {
    try {
      return fs.statSync(current).mtimeMs;
    } catch {
      // removed too: a folder above it recorded the removal
    }
    if (current.length <= top.length) return Number.POSITIVE_INFINITY;
  }
}

// True when a dirty path changed at or after startMs. Birthtime counts too, so a file copied or unpacked with an old
// mtime is new; a rename keeps the file's times and a deletion leaves none, so the folder that holds the entry decides.
function changedSince(root, filePath, state, startMs) {
  const top = path.resolve(root);
  const fullPath = path.join(top, filePath.replace(/\/$/, ''));
  try {
    const stats = fs.statSync(fullPath);
    if (Math.max(stats.mtimeMs, stats.birthtimeMs) >= startMs) return true;
    if (!/[RC]/.test(state)) return false;
  } catch {
    // deleted: only its folder shows when
  }
  return folderMtimeMs(top, path.dirname(fullPath)) >= startMs;
}

// touchSessionFiles knows only the session-wide names; the sweep deletes a session file after 7 days untouched
function keepFromSweep(file) {
  try {
    const now = new Date();
    fs.utimesSync(file, now, now);
  } catch {
    // gone meanwhile: the next stop goes by the start time again
  }
}

function readSnapshot(snapshotFile) {
  try {
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot : null;
  } catch {
    return null;
  }
}

// True when a dirty path of the repo differs from the session's snapshot of it. Without a snapshot of this repo (the
// session started outside it, or before snapshots were kept per repo) a dirty path counts only when it changed after
// the session started: the rest was the user's own before, and becomes this repo's snapshot for later stops. With no
// known start time every dirty path counts.
function hasChangesSinceSnapshot(cwd, root, sessionId, transcriptPath) {
  const current = lib.dirtySignatures(cwd, root);
  const snapshotFile = git.repoSnapshotFilePath(sessionId, root);
  const before = snapshotFile ? readSnapshot(snapshotFile) : null;
  if (before) {
    keepFromSweep(snapshotFile);
    return Object.keys(current).some(changedPath => before[changedPath] !== current[changedPath]);
  }
  const startMs = sessionStartMs(sessionId, transcriptPath);
  if (startMs === null) return Object.keys(current).length > 0;
  const userOwn = {};
  let changed = false;
  for (const [filePath, signature] of Object.entries(current)) {
    if (changedSince(root, filePath, signature.slice(0, 2), startMs)) changed = true;
    else userOwn[filePath] = signature;
  }
  if (snapshotFile) lib.writeFileAtomic(snapshotFile, JSON.stringify(userOwn));
  return changed;
}

// The effective workflow `commit` value (scripts/workflow.mjs show --json, project file read from cwd); null when the
// script is missing or fails, so the hook then behaves as if commit=auto.
function workflowCommitValue(cwd) {
  const configDir = lib.configDir();
  const script = path.join(configDir, 'scripts', 'workflow.mjs');
  if (!fs.existsSync(script) || !fs.existsSync(cwd)) return null;
  const result = lib.run(process.execPath, [script, 'show', '--json', '--config-dir', configDir], { cwd, timeout: WORKFLOW_TIMEOUT_MS });
  if (result.status !== 0) return null;
  try {
    const value = JSON.parse(result.stdout).commit.value;
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

// What to do about the wip memory at wipFile; the stop is refused once, so the way out is named too.
function wipAdvice(wipFile, uncommitted) {
  const advice = `${wipFile}: task finished and every finish check done → delete it; otherwise continue the work, `
    + 'or if I asked you to stop, you answered a question or you stopped at the deadline, say so in one line and stop again';
  const uncommittedAdvice = uncommitted
    ? '; uncommitted files: commit them as the workflow\'s commit setting says once the task\'s checks and review are done, or report them'
    : '';
  return `${advice}${uncommittedAdvice}; this check runs once`;
}

// Blocks once per attributed session commit; a stop_hook_active run reports only commits not reported before.
function checkAttribution(cwd, sessionId) {
  const startFile = lib.startFilePath(sessionId);
  if (!startFile || !fs.existsSync(startFile)) return;
  const reportedFile = reportedFilePath(startFile);
  const reported = readReportedShas(reportedFile);
  const fresh = attributedSessionCommits(cwd, startFile).filter(sha => !reported.includes(sha));
  if (fresh.length === 0) return;
  lib.writeFileAtomic(reportedFile, [...reported, ...fresh].join('\n'));
  lib.block(HOOK, 'a session commit carries AI attribution', `${fresh.map(sha => sha.slice(0, 8)).join(', ')}: unpushed → git commit --amend (or rebase) without the trailer; pushed → report it`);
}

lib.main(HOOK, input => {
  if (lib.field(input, 'hook_event_name') === 'SubagentStop') {
    checkSubagentBackgroundTasks(input);
    return;
  }
  const cwdField = lib.field(input, 'cwd');
  const cwd = typeof cwdField === 'string' && cwdField !== '' ? cwdField : process.cwd();
  const topLevel = lib.run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
  const root = topLevel.status === 0 ? topLevel.stdout.trim() : null;

  const sessionId = lib.field(input, 'session_id');
  // a second run of the stop (stop_hook_active) skips the wip and uncommitted checks: they run once
  if (lib.field(input, 'stop_hook_active') === true) {
    if (root) checkAttribution(cwd, sessionId);
    return;
  }
  const transcriptPath = lib.field(input, 'transcript_path');
  const entries = readTranscript(transcriptPath);
  // a closing question waits for the user, running background tasks wake the session again: either way the work is
  // not over, so the wip and uncommitted checks wait
  const waitingForAnswer = isWaitingForAnswer(entries) || runningBackgroundTasks(entries).length > 0;
  // outside git too: a session launched in a plain folder keeps its wip memory all the same
  const wipFile = waitingForAnswer ? null : findWipFile(transcriptPath, root ? [cwd, root] : [cwd], sessionId);
  if (wipFile) {
    // one block for both: the block exits, so the uncommitted files would stay hidden until the wip memory is gone
    const uncommitted = Boolean(root) && hasChangesSinceSnapshot(cwd, root, sessionId, transcriptPath);
    lib.block(HOOK, uncommitted ? 'wip memory exists; uncommitted changes' : 'wip memory exists', wipAdvice(wipFile, uncommitted));
  }
  if (!root) return;

  // a closing question waits for the user: wip and uncommitted files are expected then, attribution is not
  // workflow commit=off: the user commits themselves, so uncommitted files are expected; commit=ask: the agent asks first
  // The setting is read only when there is something to commit, so a clean stop starts no extra process.
  if (!waitingForAnswer && hasChangesSinceSnapshot(cwd, root, sessionId, transcriptPath)) {
    const commitSetting = workflowCommitValue(cwd);
    if (commitSetting !== 'off') {
      lib.block(HOOK, 'uncommitted changes', commitSetting === 'ask' ? ASK_BEFORE_COMMIT_ADVICE : COMMIT_ADVICE);
    }
  }

  checkAttribution(cwd, sessionId);
});

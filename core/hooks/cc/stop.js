'use strict';
// Stop: blocks the stop once while a wip memory exists, files are uncommitted or a session commit carries AI attribution;
// none of that while background tasks still run. SubagentStop: blocks once while the agent's background tasks run.
// (A client without hook events runs it from its plugin when a turn finishes; a block becomes a follow-up prompt.)
const fs = require('fs');
const path = require('path');

const HOOK = 'stop';
const lib = require('./boot').loadLib(HOOK, 'note');
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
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
const MAX_OPTION_LINES = 10;
const MAX_SESSION_COMMITS = 200;
// The HEAD reflog entries read to tell this worktree's commits from other worktrees' (twice the commit cap: amends,
// resets and checkouts add entries too).
const MAX_REFLOG_ENTRIES = 400;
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

function wipExists(directories) {
  const projectsDir = path.join(lib.configDir(), 'projects');
  return directories.some(directory => fs.existsSync(path.join(projectsDir, projectSlug(directory), 'memory', 'wip.md')));
}

// Shas of the user's commits made since the session started whose message carries AI attribution. Only commits this
// worktree's HEAD has pointed at count: a parallel session's commit in another worktree is not this session's to fix.
function attributedSessionCommits(cwd, startFile) {
  const startSeconds = lib.readStartSeconds(startFile);
  if (startSeconds === null) return [];
  const userEmail = lib.run('git', ['-C', cwd, 'config', 'user.email']).stdout.trim().toLowerCase();
  const log = lib.run('git', ['-C', cwd, 'log', '-z', '--branches', 'HEAD', `-n${MAX_SESSION_COMMITS}`, `--format=%H${FIELD_SEPARATOR}%ae${FIELD_SEPARATOR}%ct${FIELD_SEPARATOR}%B`]);
  if (log.status !== 0 || userEmail === '') return [];
  const ownShas = headReflogShas(cwd);
  const shas = [];
  for (const record of log.stdout.split('\0')) {
    const [sha, authorEmail, committerTime, ...messageParts] = record.trim().split(FIELD_SEPARATOR);
    if (!sha || !ownShas.has(sha) || (authorEmail || '').toLowerCase() !== userEmail) continue;
    if (Number(committerTime) < startSeconds) continue;
    if (ATTRIBUTION.test(messageParts.join(FIELD_SEPARATOR))) shas.push(sha);
  }
  return shas;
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
  if (topLevel.status !== 0) return;

  const sessionId = lib.field(input, 'session_id');
  // a second run of the stop (stop_hook_active) skips the wip and uncommitted checks: they run once
  if (lib.field(input, 'stop_hook_active') === true) {
    checkAttribution(cwd, sessionId);
    return;
  }
  const entries = readTranscript(lib.field(input, 'transcript_path'));
  // a closing question waits for the user, running background tasks wake the session again: either way the work is
  // not over, so the wip and uncommitted checks wait
  const waitingForAnswer = isWaitingForAnswer(entries) || runningBackgroundTasks(entries).length > 0;
  if (!waitingForAnswer && wipExists([cwd, topLevel.stdout.trim()])) {
    lib.block(HOOK, 'wip memory exists', 'continue the work; if you stopped at the deadline, say so in one line and stop again, this check runs once');
  }

  // a closing question waits for the user: wip and uncommitted files are expected then, attribution is not
  // workflow commit=off: the user commits themselves, so uncommitted files are expected; commit=ask: the agent asks first
  // The setting is read only when there is something to commit, so a clean stop starts no extra process.
  if (!waitingForAnswer && hasChangesSinceSnapshot(cwd, topLevel.stdout.trim(), sessionId)) {
    const commitSetting = workflowCommitValue(cwd);
    if (commitSetting !== 'off') {
      lib.block(HOOK, 'uncommitted changes', commitSetting === 'ask' ? ASK_BEFORE_COMMIT_ADVICE : COMMIT_ADVICE);
    }
  }

  checkAttribution(cwd, sessionId);
});

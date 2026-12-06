// tools/replay-pre-bash.mjs: which commands it collects from a transcript (each with the folder it ran in), where a
// replayed command runs, how a verdict change is labelled and which exit code it gives, and one run over a scratch
// transcript folder.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_DIR, SCRATCH_BASE, hookEnvironment, makeScratchTemp } from '../support/rendered-clients.mjs';
import { classifyChange, collectFromTranscript, exitCodeFor, replayFolder, runHook, verdict } from '../../tools/replay-pre-bash.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'replay-pre-bash.mjs');
const RUN_TIMEOUT_MS = 120000;
const scratch = fs.mkdtempSync(path.join(SCRATCH_BASE, 'replay-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }));

const workFolder = path.join(scratch, 'work');
fs.mkdirSync(workFolder);

function transcriptLine(command, cwd, name = 'Bash') {
  const entry = { message: { content: [{ type: 'tool_use', name, input: { command } }] } };
  if (cwd) entry.cwd = cwd;
  return JSON.stringify(entry);
}

function writeTranscript(name, lines) {
  const filePath = path.join(scratch, name);
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`);
  return filePath;
}

const allowed = { code: 0, timedOut: false, asks: false, reason: '' };
const blocked = reason => ({ code: 2, timedOut: false, asks: false, reason });
const current = { tool: 'Bash', command: 'git   reset --hard', cwd: null };

test('a command is collected with its folder, and the same command in two folders is two entries', () => {
  const seen = new Map();
  const file = writeTranscript('folders.jsonl', [
    transcriptLine('echo x > out.txt', workFolder),
    transcriptLine('echo x > out.txt', REPO_DIR),
    transcriptLine('echo x > out.txt', workFolder),
    transcriptLine('echo y'),
    transcriptLine('echo z', workFolder, 'Read'),
  ]);
  collectFromTranscript(file, 1, seen);
  const entries = [...seen.values()].map(({ command, cwd }) => `${command} @ ${cwd}`).sort();
  // Sorted on both sides: whether the repo or the temp folder sorts first depends on where this PC keeps them.
  const expected = [`echo x > out.txt @ ${REPO_DIR}`, `echo x > out.txt @ ${workFolder}`, 'echo y @ null'].sort();
  assert.deepEqual(entries, expected);
});

test('a replayed command runs in its recorded folder while it exists, else in the repo', () => {
  assert.equal(replayFolder(workFolder), workFolder);
  assert.equal(replayFolder(path.join(scratch, 'gone')), REPO_DIR);
  assert.equal(replayFolder(null), REPO_DIR);
  assert.equal(replayFolder(path.join(scratch, 'folders.jsonl')), REPO_DIR, 'a file is no folder');
});

test('verdicts: allow, ask, block, timeout and error', () => {
  assert.equal(verdict(allowed), 'allow');
  assert.equal(verdict({ ...allowed, asks: true }), 'ask');
  assert.equal(verdict(blocked('x')), 'block');
  assert.equal(verdict({ ...allowed, timedOut: true, code: null }), 'timeout');
  assert.equal(verdict({ ...allowed, code: 1 }), 'error');
});

test('a changed verdict gets its label; an equal one gets none', () => {
  assert.equal(classifyChange(current, allowed, allowed), null);
  assert.equal(classifyChange(current, blocked('rule A'), blocked('rule A')), null);
  assert.equal(classifyChange(current, allowed, blocked('rule A'))[0], 'new blocks');
  assert.equal(classifyChange(current, blocked('rule A'), allowed)[0], 'new allows');
  assert.equal(classifyChange(current, allowed, { ...allowed, asks: true })[0], 'new asks');
  assert.equal(classifyChange(current, allowed, { ...allowed, code: 1 })[0], 'new errors');
});

test('a command blocked by both hooks with another rule text is a changed rule', () => {
  const [label, text] = classifyChange(current, blocked('rule A'), blocked('rule B'));
  assert.equal(label, 'changed rules');
  assert.match(text, /was: rule A\n\s+now: rule B/);
});

test('exit codes: new blocks 1, a failing base 2, new allows 3 only with --strict', () => {
  const none = { 'new blocks': [], 'new timeouts': [], 'new errors': [], 'new allows': [], 'changed rules': [] };
  assert.equal(exitCodeFor(none, 0, true), 0);
  assert.equal(exitCodeFor({ ...none, 'new allows': ['x'] }, 0, false), 0);
  assert.equal(exitCodeFor({ ...none, 'new allows': ['x'] }, 0, true), 3);
  assert.equal(exitCodeFor({ ...none, 'changed rules': ['x'] }, 0, true), 0);
  assert.equal(exitCodeFor({ ...none, 'new blocks': ['x'], 'new allows': ['y'] }, 0, true), 1);
  assert.equal(exitCodeFor({ ...none, 'new errors': ['x'] }, 0, false), 1);
  assert.equal(exitCodeFor({ ...none, 'new blocks': ['x'] }, 2, false), 2);
});

test('a run over a scratch transcript folder replays the commands in the chosen mode and ends with the allow count', () => {
  const configDir = path.join(scratch, 'config');
  const projectDir = path.join(configDir, 'projects', 'p');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 't.jsonl'), `${transcriptLine('echo hello', workFolder)}\n${transcriptLine('git status', path.join(scratch, 'gone'))}\n`);
  const result = spawnSync(process.execPath, [TOOL, '--mode', 'plan', '--strict'], {
    cwd: REPO_DIR, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: { ...hookEnvironment(makeScratchTemp('replay-temp')), CLAUDE_CONFIG_DIR: configDir },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^replayed 2 unique commands \(mode plan\)/);
  assert.match(result.stdout.trimEnd().split('\n').pop(), /^0 new allows \(weakened rules; exit 3\), 0 new blocks, 0 changed rules$/);
});

test('runHook starts the hook in the recorded folder, sends that folder and the mode in the payload, else the repo', async () => {
  const stub = path.join(scratch, 'stub-hook.mjs');
  // one line: the stub reads the payload and reports its folder, its payload folder and its mode on stderr
  const stubSource = 'const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk); const payload = JSON.parse(Buffer.concat(chunks).toString()); process.stderr.write(`${process.cwd()}|${payload.cwd}|${payload.permission_mode}`); process.exit(2);';
  fs.writeFileSync(stub, stubSource);
  const inFolder = await runHook(stub, { tool: 'Bash', command: 'x', cwd: workFolder }, 'plan');
  assert.equal(inFolder.reason, `${workFolder}|${workFolder}|plan`);
  const withoutFolder = await runHook(stub, { tool: 'Bash', command: 'x', cwd: null }, 'bypassPermissions');
  assert.equal(withoutFolder.reason, `${REPO_DIR}|${REPO_DIR}|bypassPermissions`);
});

test('an unknown option exits 2', () => {
  const result = spawnSync(process.execPath, [TOOL, '--nonsense'], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--strict/);
});

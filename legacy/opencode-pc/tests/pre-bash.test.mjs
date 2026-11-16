// Runs every case in pre-bash.cases.json through opencode/hooks/cc/pre-bash.js and checks its exit code and output.
// expect: 0 = allowed, 2 = blocked, "ask" = allowed with a confirmation request, "deny" = refused by a permission
// decision (plan mode), "silent" = allowed with no output.
// Optional: reason = text the block message (or the confirmation reason) must contain, so the case proves which rule
// fired; cwd = the directory the hook is started in (placeholders allowed), mode = the permission mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(REPO_DIR, 'opencode', 'hooks', 'cc', 'pre-bash.js');
const CASES = JSON.parse(fs.readFileSync(path.join(REPO_DIR, '..', '..', 'tests', 'core', 'pre-bash.cases.json'), 'utf8'));
const DEFAULT_CWD = REPO_DIR.replace(/\\/g, '/');
const HOOK_TIMEOUT_MS = 10000;
const TIMING_RUNS = 5;
// whole node start-up is timed
const TIMING_LIMIT_MS = 200;
const TIMING_COMMAND_BYTES = 5000;

const toForwardSlashes = text => text.replace(/\\/g, '/');
// C:/x -> /c/x, the Git Bash spelling
const toGitBashPath = text => toForwardSlashes(text).replace(/^([A-Za-z]):/, (match, drive) => `/${drive.toLowerCase()}`);

// Machine-specific paths: the real temp folder in each spelling the hook accepts, and the repo in Git Bash form.
function placeholderValues() {
  const tempDir = path.join(os.tmpdir(), 'claude');
  const values = {
    '@@TEMP_WIN@@': toForwardSlashes(tempDir),
    '@@TEMP_GITBASH@@': toGitBashPath(tempDir),
    '@@REPO_GITBASH@@': toGitBashPath(REPO_DIR),
  };
  // ~/... only works when the temp folder lies under the home folder in the same spelling (not an 8.3 short name)
  const relativeToHome = path.relative(os.homedir(), tempDir);
  if (!relativeToHome.startsWith('..') && !path.isAbsolute(relativeToHome)) values['@@TEMP_HOME@@'] = `~/${toForwardSlashes(relativeToHome)}`;
  return values;
}

const PLACEHOLDERS = placeholderValues();

// The command with its @@NAME@@ placeholders filled in; null when one has no value on this machine.
function resolveCommand(command) {
  let resolved = command;
  for (const token of command.match(/@@[A-Z_]+@@/g) || []) {
    if (!(token in PLACEHOLDERS)) return null;
    resolved = resolved.split(token).join(PLACEHOLDERS[token]);
  }
  return resolved;
}

function runHook(command, options = {}) {
  const input = {
    tool_name: options.tool || 'Bash',
    tool_input: { command },
    cwd: options.cwd || DEFAULT_CWD,
    permission_mode: options.mode || 'default',
  };
  const result = spawnSync(process.execPath, [options.hook || HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
  return { status: result.status, stdout: result.stdout || '', stderr: (result.stderr || '').trim() };
}

function hookOutput(stdout) {
  return stdout.trim() === '' ? null : JSON.parse(stdout).hookSpecificOutput;
}

function permissionDecision(stdout) {
  const output = hookOutput(stdout);
  return output ? output.permissionDecision : null;
}

function checkResult(result, expect, reason) {
  const details = `stderr: ${result.stderr || '(none)'}; stdout: ${result.stdout || '(none)'}`;
  if (reason !== undefined) {
    const decided = expect === 'ask' || expect === 'deny';
    const message = decided ? hookOutput(result.stdout).permissionDecisionReason : result.stderr;
    assert.ok(message.includes(reason), `expected the message to name "${reason}"; ${details}`);
  }
  if (expect === 'ask' || expect === 'deny') {
    assert.equal(result.status, 0, details);
    assert.equal(permissionDecision(result.stdout), expect, details);
  } else if (expect === 'silent') {
    assert.equal(result.status, 0, details);
    assert.equal(result.stdout, '', details);
    assert.equal(result.stderr, '', details);
  } else {
    assert.equal(result.status, expect, details);
    if (expect === 0) assert.notEqual(permissionDecision(result.stdout), 'ask', details);
  }
}

for (const testCase of CASES) {
  const command = resolveCommand(testCase.command);
  const cwd = testCase.cwd === undefined ? undefined : resolveCommand(testCase.cwd);
  const mode = testCase.mode ? ` [${testCase.mode}]` : '';
  const where = testCase.cwd ? ` (in ${testCase.cwd})` : '';
  const name = `${testCase.tool} ${JSON.stringify(testCase.command)}${mode}${where} -> ${testCase.expect}`;
  const skip = command === null || cwd === null ? 'a placeholder has no value on this machine' : false;
  test(name, { skip }, () => {
    checkResult(runHook(command, { ...testCase, cwd }), testCase.expect, testCase.reason);
  });
}

// A duplicate adds run time and no coverage, and hides which of two copies a later edit was meant for.
test('pre-bash.cases.json holds no case twice', () => {
  const seen = new Map();
  const duplicates = [];
  CASES.forEach((testCase, index) => {
    const key = JSON.stringify([testCase.tool, testCase.command, testCase.mode || null, testCase.cwd || null]);
    if (seen.has(key)) duplicates.push(`case ${index + 1} repeats case ${seen.get(key) + 1}: ${key}`);
    else seen.set(key, index);
  });
  assert.deepEqual(duplicates, []);
});

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// True when a bash permission pattern of opencode.json covers the command: `*` stands for any text, and a pattern
// ending in ` *` also covers the bare command.
function patternMatches(pattern, command) {
  const parts = pattern.endsWith(' *') ? pattern.slice(0, -2) : pattern;
  const source = parts.split('*').map(escapeRegex).join('.*');
  return new RegExp('^' + source + (pattern.endsWith(' *') ? '( .*)?' : '') + '$').test(command);
}

test('opencode.json shell deny rules leave the read-only git stash list and show to the hook', () => {
  const config = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'opencode', 'opencode.json'), 'utf8'));
  const denyPatterns = config.permissions.filter(rule => rule.action === 'shell' && rule.effect === 'deny').map(rule => rule.resource);
  assert.ok(denyPatterns.length > 0, 'the config denies the destructive git forms');
  for (const command of ['git stash list', 'git stash show -p']) {
    assert.deepEqual(denyPatterns.filter(pattern => patternMatches(pattern, command)), [], command);
  }
});

// A realistic multi-line command of about 5 KB: cd chains, pipes, heredocs into temp, git and search calls.
function timingCommand() {
  const lines = [];
  for (let index = 0; lines.join('\n').length < TIMING_COMMAND_BYTES; index++) {
    lines.push(`cd /tmp/claude/build-${index} && npm run build -- --mode production 2>&1 | head -n 40`);
    lines.push(`rg -n --glob '*.ts' "export function step${index}" src/ | head -n 20`);
    lines.push(`cat > /tmp/claude/notes-${index}.md <<'EOF'\n# Step ${index}\nconst value = a > b ? "x" : 'y';\nEOF`);
    lines.push(`git -C "${DEFAULT_CWD}" log --oneline -n 5 -- src/step${index}.ts`);
    lines.push(`node scripts/check.js --input "data/${index}.json" > /tmp/claude/check-${index}.txt 2>&1 || echo "failed ${index}"`);
  }
  return lines.join('\n');
}

test(`a ~${TIMING_COMMAND_BYTES / 1000} KB command takes under ${TIMING_LIMIT_MS} ms (median of ${TIMING_RUNS})`, () => {
  const command = timingCommand();
  const durations = [];
  for (let run = 0; run < TIMING_RUNS; run++) {
    const start = process.hrtime.bigint();
    const result = runHook(command);
    durations.push(Number(process.hrtime.bigint() - start) / 1e6);
    assert.equal(result.status, 0, result.stderr);
  }
  durations.sort((left, right) => left - right);
  const median = durations[Math.floor(TIMING_RUNS / 2)];
  assert.ok(median < TIMING_LIMIT_MS, `median ${median.toFixed(0)} ms over ${command.length} bytes`);
});

// A ~10 KB pipeline is the shape that was quadratic (feedsShell rescanned the rest per command);
// the ;-chain and &&-chain are the other long shapes. Each must stay well under the hook timeout.
const LONG_CHAIN_BYTES = 10000;
function longChain(joiner) {
  const parts = [];
  while (parts.join(joiner).length < LONG_CHAIN_BYTES) parts.push('echo x');
  return parts.join(joiner);
}

for (const [label, joiner] of [['|', ' | '], [';', ' ; '], ['&&', ' && ']]) {
  test(`a ~${LONG_CHAIN_BYTES / 1000} KB ${label}-chain takes under ${TIMING_LIMIT_MS} ms (median of ${TIMING_RUNS})`, () => {
    const command = longChain(joiner);
    const durations = [];
    for (let run = 0; run < TIMING_RUNS; run++) {
      const start = process.hrtime.bigint();
      const result = runHook(command);
      durations.push(Number(process.hrtime.bigint() - start) / 1e6);
      assert.equal(result.status, 0, result.stderr);
    }
    durations.sort((left, right) => left - right);
    const median = durations[Math.floor(TIMING_RUNS / 2)];
    assert.ok(median < TIMING_LIMIT_MS, `median ${median.toFixed(0)} ms over ${command.length} bytes`);
  });
}

test('a command over the size cap is blocked rather than risk a timeout', () => {
  // harmless commands only, so the block can come from the cap alone
  const command = 'echo x; '.repeat(9000);
  assert.ok(command.length > 64 * 1024);
  const result = runHook(command);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /too large to check/);
});

// Inputs that once hung the hook (a timed-out hook lets the command run): each must end quickly, blocked or not.
const HANG_INPUTS = [
  ['PowerShell', "$a = @'\ntext\n'@\n$b = @'"],
  ['PowerShell', '"@ #"\n@"'],
  ['Bash', `cat ${'*'.repeat(30)}b`],
  ['Bash', Array.from({ length: 2000 }, () => `${'*'.repeat(30)}b`).join(' ').replace(/^/, 'cat ')],
  ['PowerShell', '{'.repeat(65000)],
  ['PowerShell', '{\n'.repeat(32000)],
  ['Bash', '{ '.repeat(32000)],
];
for (const [tool, command] of HANG_INPUTS) {
  test(`ends within 2 s: ${tool} ${JSON.stringify(command.slice(0, 40))}`, () => {
    const started = performance.now();
    const result = runHook(command, { tool });
    assert.ok(performance.now() - started < 2000, `took ${(performance.now() - started).toFixed(0)} ms`);
    assert.notEqual(result.status, null, 'the hook was killed');
  });
}

test('a bracket nest deeper than the cap is blocked', () => {
  const result = runHook(`echo ${'('.repeat(150)}`);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /too deep to check/);
});

// A copy of the hooks folder in <tmp>/claude/test-<random> whose shell-policy.json `edit` rewrites (null deletes it).
function hooksWithPolicy(edit) {
  const folder = path.join(os.tmpdir(), 'claude', `test-${crypto.randomBytes(6).toString('hex')}`);
  fs.cpSync(path.dirname(HOOK), folder, { recursive: true });
  const policyFile = path.join(folder, 'shell-policy.json');
  const content = edit(fs.readFileSync(policyFile, 'utf8'));
  if (content === null) fs.rmSync(policyFile);
  else fs.writeFileSync(policyFile, content);
  return folder;
}

function withPolicy(edit, check) {
  const folder = hooksWithPolicy(edit);
  try {
    check(path.join(folder, 'pre-bash.js'));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  }
}

const POLICY_UNREADABLE = 'every command (shell-policy.json is unreadable)';
// A broken ask list once crashed the hook on its first ask check, which let every later block of the line through.
const BROKEN_POLICIES = [
  ['missing', () => null],
  ['truncated', text => text.slice(0, Math.floor(text.length / 2))],
  ['malformed (words is not a list of lists)', text => {
    const policy = JSON.parse(text);
    policy.ask[0].words = 'push';
    return JSON.stringify(policy);
  }],
];
for (const [label, edit] of BROKEN_POLICIES) {
  test(`a ${label} shell-policy.json: every block still runs and every command needs confirmation`, () => {
    withPolicy(edit, hook => {
      checkResult(runHook('cd x && find .', { hook }), 2, 'find is blocked');
      checkResult(runHook('ls; git reset --hard', { hook }), 2, 'never discard changes');
      checkResult(runHook('echo x', { hook }), 'ask', POLICY_UNREADABLE);
      checkResult(runHook('echo x', { hook, mode: 'plan' }), 'deny', POLICY_UNREADABLE);
      checkResult(runHook('echo x', { hook, mode: 'bypassPermissions' }), 'silent');
    });
  });
}

test('a shell-policy.json with a BOM is read as usual', () => {
  withPolicy(text => `\uFEFF${text}`, hook => {
    checkResult(runHook('cd x && find .', { hook }), 2, 'find is blocked');
    checkResult(runHook('echo x', { hook }), 'silent');
    checkResult(runHook('git push', { hook }), 'ask', 'git push');
  });
});

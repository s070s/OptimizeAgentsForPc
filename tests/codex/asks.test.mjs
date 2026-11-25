// clients/codex/files/hooks/codex-asks.mjs: which commands Codex's own prompt rules cover, and the rules file
// tools/generators.mjs writes for them (pure functions, no Codex run). The splitter must never call a script covered
// that Codex would treat as one opaque command (no rule matches it, so it would run without a question).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseOnlyMatch, isCovered, promptPrefixes, scriptCommands, startsLikeRule } from '../../clients/codex/files/hooks/codex-asks.mjs';
import { codexPromptPrefixes, codexShellRules, expandArgv, readShellPolicy } from '../../tools/generators.mjs';

const PREFIXES = promptPrefixes(codexShellRules());

test('scriptCommands splits a chain of plain words at ;, the one separator probed in Codex\'s PowerShell runs', () => {
  assert.deepEqual(scriptCommands('git status; git push origin main'), [['git', 'status'], ['git', 'push', 'origin', 'main']]);
  assert.deepEqual(scriptCommands('git status;git push'), [['git', 'status'], ['git', 'push']], 'a separator glued to a word');
  assert.deepEqual(scriptCommands('git push origin HEAD:main --force-with-lease=main'), [['git', 'push', 'origin', 'HEAD:main', '--force-with-lease=main']]);
  assert.deepEqual(scriptCommands('  rm -r build/out  '), [['rm', '-r', 'build/out']]);
});

// Ported from the OpenCode splitter's unmodelled syntax (60e3bf0 tests/guard-core.test.mjs) plus PowerShell forms:
// none of these is a chain of plain words, so Codex matches no rule and the adapter must refuse an ask among them.
const OPAQUE_SCRIPTS = [
  'echo $(git push) done', 'echo `git push` ok', '"git" push', "'git' push", '(git push)', '{ git push; }', '& git push', '. git push',
  'if ($true) { git push }', 'foreach ($x in 1) { npm install }', 'git push > log.txt', 'git push 2>&1', 'git push *', 'rm *.tmp',
  'rm x?', '$env:X=1; git push', 'X=1 git push', '$x = git push', 'git push\nrm x', 'git push\r\nrm x', 'git push &', '&& git push',
  'git push ;', 'git push | | rm', 'Remove-Item C:\\x', 'git push # comment', 'git push @args', 'iex "git push"', '-git push',
  'git -C ${D} push', 'git push %x%', 'if', 'for x', 'try { rm x }', '',
  // pipeline chains and pipes: Codex's PowerShell split is unverified for these, so they count as opaque
  'git add -A && git commit -m x && git push', 'git status||git push', 'a | b || c', 'ls | rm',
];

test('scriptCommands gives null for every script Codex keeps as one opaque command', () => {
  for (const script of OPAQUE_SCRIPTS) assert.equal(scriptCommands(script), null, JSON.stringify(script));
});

test('isCovered: a plain chain is covered when one command starts with a prompt prefix, in the exact letters', () => {
  for (const script of ['git push', 'git push origin main', 'git status; git push', 'git branch -D old', 'npm install', 'npm i lodash',
    'rm -r build', 'Remove-Item x', 'del x', 'python -m pip install x', 'py -m pip install x', 'uv pip install x', 'gh pr merge 3 --squash', 'mise use -g node']) {
    assert.ok(isCovered(script, PREFIXES), script);
  }
  for (const script of ['git status', 'git push2', 'remove-item x', 'Git push', 'git.exe push', 'yarn', 'npm --prefix x install',
    'git -C . push', 'cmd /c git push', 'pwsh -Command git push',
    // @ is no plain-word letter here: whether Codex's PowerShell parsing keeps node@22 one plain word is unverified
    'mise use -g node@22', ...OPAQUE_SCRIPTS]) {
    assert.ok(!isCovered(script, PREFIXES), script);
  }
  assert.ok(!isCovered('git push', []), 'without an installed rules file nothing is covered');
});

test('caseOnlyMatch names the spelling Codex compares for a command that differs only in letter case', () => {
  assert.equal(caseOnlyMatch('remove-item x', PREFIXES), 'Remove-Item');
  assert.equal(caseOnlyMatch('GIT PUSH', PREFIXES), 'git push');
  assert.equal(caseOnlyMatch('git status', PREFIXES), null);
  assert.equal(caseOnlyMatch('"git" push', PREFIXES), null);
});

test('promptPrefixes reads only well-formed prompt rules of the generated form', () => {
  const text = [
    '# comment', 'prefix_rule(pattern = ["git","push"], decision = "prompt", justification = "x")',
    'prefix_rule(pattern = ["rm"], decision = "forbidden")', 'prefix_rule(pattern = [], decision = "prompt")',
    'prefix_rule(pattern = ["a", 1], decision = "prompt")', 'prefix_rule(pattern = ["broken", decision = "prompt")',
  ].join('\r\n');
  assert.deepEqual(promptPrefixes(text), [['git', 'push']]);
  assert.deepEqual(promptPrefixes(''), []);
});

// The words-only entries (pre-bash asks for their command and words, nothing else) get a prompt rule for every spelling
// the matcher knows, so Codex asks for pnpm i and python3 -m pip install instead of the adapter refusing them.
test('every commands x words spelling of a words-only entry is a prompt rule (G3X2-03)', () => {
  const policy = readShellPolicy();
  const wordsOnly = policy.ask.filter(entry => entry.words && !['options', 'module', 'argPattern', 'noArgs', 'unless', 'argNotLast']
    .some(key => entry[key] !== undefined) && entry.native.some(item => Array.isArray(item.argv)));
  assert.ok(wordsOnly.length > 10);
  for (const entry of wordsOnly) {
    for (const words of expandArgv([entry.commands, ...entry.words])) {
      assert.ok(PREFIXES.some(prefix => JSON.stringify(prefix) === JSON.stringify(words)), `${entry.id}: ${words.join(' ')}`);
    }
  }
  for (const command of ['pnpm i', 'pnpm i react', 'bun i', 'bun a x', 'npm it', 'npm ic', 'npm cit', 'npm clean-install', 'npm install-test',
    'npm install-ci-test', 'python3 -m pip install x', 'py -m pip install x', 'unlink x', 'npm update', 'uv sync']) {
    assert.ok(isCovered(command, PREFIXES), command);
  }
});

test('startsLikeRule: the first word, and the second where the rule has one, must match', () => {
  const prefixes = [['git', 'push'], ['rm'], ['yarn', 'add']];
  assert.equal(startsLikeRule('git push --force', prefixes), true);
  assert.equal(startsLikeRule('echo a; rm x', prefixes), true);
  assert.equal(startsLikeRule('git diff --output x', prefixes), false);
  assert.equal(startsLikeRule('yarn', prefixes), false);
  assert.equal(startsLikeRule('rsync --delete a b', prefixes), false);
  assert.equal(startsLikeRule('git "push"', prefixes), false, 'not plain words');
});

test('the generated rules hold every argv prefix of the shell policy, except a one-word ask that asks only bare', () => {
  const policy = readShellPolicy();
  const expected = policy.ask.flatMap(entry => entry.native.filter(item => Array.isArray(item.argv))
    .flatMap(item => expandArgv(item.argv).filter(words => !(item.withArgs === false && words.length === 1))));
  assert.deepEqual(PREFIXES, codexPromptPrefixes(policy));
  for (const words of expected) assert.ok(PREFIXES.some(prefix => JSON.stringify(prefix) === JSON.stringify(words)), words.join(' '));
  assert.ok(!PREFIXES.some(prefix => prefix.length === 1 && prefix[0] === 'yarn'), 'a rule for yarn would prompt for every yarn script');
  for (const line of codexShellRules().split('\n')) {
    assert.match(line, /^prefix_rule\(pattern = \[("[^"\\]+",?)+\], decision = "prompt", justification = "[^"\\]+"\)$/, line);
  }
});

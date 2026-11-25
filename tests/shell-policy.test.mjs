// core/policy/shell-policy.json, the ask list hooks/cc/pre-bash.js reads and tools/generators.mjs turns into OpenCode's
// shell "ask" rules: every entry has the fields pre-bash.js and the generator rely on, and the native patterns expand
// as documented. What each entry asks for is checked by the pre-bash ask cases against every render.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandArgv, nativePatterns, openCodeShellAsks, readShellPolicy } from '../tools/generators.mjs';

const ENTRY_KEYS = new Set(['id', 'commands', 'words', 'options', 'noArgs', 'module', 'argPattern', 'argNotLast', 'unless', 'skipBefore', 'reason', 'native']);
const OPTION_KEYS = new Set(['exact', 'withValue', 'prefixOf', 'shortLetters', 'shortValueLetters']);
const PLACEHOLDERS = /\{(\w+)\}/g;
const KNOWN_PLACEHOLDERS = new Set(['command', 'word']);

function isStringList(value) {
  return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item !== '');
}

function isRegExpText(value) {
  if (typeof value !== 'string' || value === '') return false;
  try {
    new RegExp(value, 'i');
    return true;
  } catch {
    return false;
  }
}

function isArgvPosition(position) {
  return (typeof position === 'string' && position !== '') || isStringList(position);
}

// One line per problem of an entry.
function entryProblems(entry) {
  const problems = [];
  const where = entry.id || JSON.stringify(entry).slice(0, 40);
  for (const key of Object.keys(entry)) if (!ENTRY_KEYS.has(key)) problems.push(`${where}: unknown key ${key}`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.id || '')) problems.push(`${where}: id must be lower-case words with dashes`);
  if (!isStringList(entry.commands) || entry.commands.some(name => name !== name.toLowerCase())) {
    problems.push(`${where}: commands must be lower-case names (pre-bash compares lower-cased command names)`);
  }
  if (entry.words !== undefined && !(Array.isArray(entry.words) && entry.words.length > 0 && entry.words.every(isStringList))) {
    problems.push(`${where}: words must be a list of word choices`);
  }
  if (entry.options !== undefined) {
    for (const key of Object.keys(entry.options)) if (!OPTION_KEYS.has(key)) problems.push(`${where}: unknown option key ${key}`);
  }
  if (entry.module !== undefined && !(isStringList(entry.module.names) && typeof entry.module.then === 'string')) {
    problems.push(`${where}: module needs names and then`);
  }
  if (entry.argPattern !== undefined && !isRegExpText(entry.argPattern)) problems.push(`${where}: argPattern must be a regular expression`);
  if (entry.argNotLast !== undefined && typeof entry.argNotLast !== 'boolean') problems.push(`${where}: argNotLast must be true or false`);
  if (entry.unless !== undefined && !isStringList(entry.unless)) problems.push(`${where}: unless must list arguments`);
  if (entry.skipBefore !== undefined && !(isStringList(entry.skipBefore) && entry.argPattern !== undefined)) {
    problems.push(`${where}: skipBefore must list arguments and needs an argPattern`);
  }
  if (typeof entry.reason !== 'string' || entry.reason === '') problems.push(`${where}: reason missing`);
  for (const [, name] of String(entry.reason).matchAll(PLACEHOLDERS)) {
    if (!KNOWN_PLACEHOLDERS.has(name)) problems.push(`${where}: unknown placeholder {${name}}`);
    if (name === 'word' && !entry.words) problems.push(`${where}: {word} needs words`);
  }
  const nativeIsValid = Array.isArray(entry.native) && entry.native.length > 0
    && entry.native.every(item => typeof item.glob === 'string' || (Array.isArray(item.argv) && item.argv.every(isArgvPosition)));
  if (!nativeIsValid) problems.push(`${where}: native must list globs or argv prefixes`);
  return problems;
}

test('shell-policy.json: every ask entry is well formed and its id unique', () => {
  const policy = readShellPolicy();
  assert.ok(Array.isArray(policy.ask) && policy.ask.length > 0, 'an ask list');
  const problems = policy.ask.flatMap(entryProblems);
  const ids = policy.ask.map(entry => entry.id);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (duplicates.length > 0) problems.push(`duplicate ids: ${duplicates.join(', ')}`);
  assert.deepEqual(problems, []);
});

test('an argv prefix expands every choice, in order', () => {
  assert.deepEqual(expandArgv([['pip', 'pip3'], 'install']), [['pip', 'install'], ['pip3', 'install']]);
  assert.deepEqual(nativePatterns({ argv: ['git', 'push'], bare: true }), ['git push', 'git push *']);
  assert.deepEqual(nativePatterns({ argv: ['yarn'], bare: true, withArgs: false }), ['yarn']);
  assert.deepEqual(nativePatterns({ argv: ['rm'] }), ['rm *']);
  assert.deepEqual(nativePatterns({ glob: 'fd *-x*' }), ['fd *-x*']);
});

test('the OpenCode rules are one JSON object per line, comma-separated', () => {
  const lines = openCodeShellAsks({ ask: [{ native: [{ argv: ['a', ['b', 'c"']] }] }] }).split('\n');
  assert.deepEqual(lines, [
    '    { "action": "shell", "resource": "a b *", "effect": "ask" },',
    '    { "action": "shell", "resource": "a c\\" *", "effect": "ask" }',
  ]);
});

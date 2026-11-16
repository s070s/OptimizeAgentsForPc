// Slot values tools/render.mjs computes instead of reading them from phrases.json: a client manifest names them in
// `generatedSlots`, and GENERATORS maps each slot name to the function that returns its text.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHELL_POLICY_PATH = path.join(REPO_DIR, 'core', 'policy', 'shell-policy.json');
// the indent of a rule line inside opencode.json's "permissions" list
const OPENCODE_RULE_INDENT = '    ';

export function readShellPolicy() {
  return JSON.parse(fs.readFileSync(SHELL_POLICY_PATH, 'utf8'));
}

// Every word list an argv prefix stands for: ["pip", ["pip", "pip3"]] is ["pip", "pip"] and ["pip", "pip3"].
export function expandArgv(argv) {
  let prefixes = [[]];
  for (const position of argv) {
    const choices = Array.isArray(position) ? position : [position];
    prefixes = prefixes.flatMap(prefix => choices.map(choice => [...prefix, choice]));
  }
  return prefixes;
}

// The shell patterns of one native item: a glob as it is; an argv prefix as "prefix" (with `bare`) and
// "prefix *" (unless `withArgs` is false), for each word list it stands for.
export function nativePatterns(item) {
  if (typeof item.glob === 'string') return [item.glob];
  const patterns = [];
  for (const words of expandArgv(item.argv)) {
    const prefix = words.join(' ');
    if (item.bare) patterns.push(prefix);
    if (item.withArgs !== false) patterns.push(`${prefix} *`);
  }
  return patterns;
}

// OpenCode's "ask" rules for the shell tool, one line each, in policy order.
export function openCodeShellAsks(policy = readShellPolicy()) {
  const patterns = policy.ask.flatMap(entry => entry.native.flatMap(nativePatterns));
  return patterns
    .map(pattern => `${OPENCODE_RULE_INDENT}{ "action": "shell", "resource": ${JSON.stringify(pattern)}, "effect": "ask" }`)
    .join(',\n');
}

export const GENERATORS = {
  'opencode-shell-asks': () => openCodeShellAsks(),
};

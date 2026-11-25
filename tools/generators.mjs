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

// Entries pre-bash matches by command and words alone (no option, module, argument pattern, no-words or unless
// condition) and that have an argv prefix: every spelling of them (pnpm i, bun a, npm it, python3 -m pip ...) is an
// argv form too, built from the matcher's own data, so a hand-kept native list cannot fall behind it.
function hasWordsOnlyMatch(entry) {
  const hasCondition = ['options', 'module', 'argPattern', 'noArgs', 'unless', 'argNotLast'].some(key => entry[key] !== undefined);
  return Array.isArray(entry.commands) && Array.isArray(entry.words) && !hasCondition
    && entry.native.some(item => Array.isArray(item.argv));
}

// The native items of an entry: its own, then (for a words-only entry) one argv item per commands x words choice.
export function nativeItems(entry) {
  if (!hasWordsOnlyMatch(entry)) return entry.native;
  return [...entry.native, { argv: [entry.commands, ...entry.words], bare: true }];
}

// OpenCode's "ask" rules for the shell tool, one line each, in policy order, each pattern once.
export function openCodeShellAsks(policy = readShellPolicy()) {
  const patterns = [...new Set(policy.ask.flatMap(entry => nativeItems(entry).flatMap(nativePatterns)))];
  return patterns
    .map(pattern => `${OPENCODE_RULE_INDENT}{ "action": "shell", "resource": ${JSON.stringify(pattern)}, "effect": "ask" }`)
    .join(',\n');
}

// The argv prefixes Codex prompts for, one word list each, in policy order: every word list of every argv item (a
// glob has no argv form). Codex's prefix rule matches the prefix alone and with more words, so a one-word item that
// asks only bare (`withArgs: false`, such as `yarn`) is left out: its rule would prompt for every `yarn <script>`;
// pre-bash still asks for it and the Codex adapter refuses it with a hint, since no rule covers it.
export function codexPromptPrefixes(policy = readShellPolicy()) {
  const prefixes = [];
  const seen = new Set();
  for (const entry of policy.ask) {
    for (const item of nativeItems(entry)) {
      if (!Array.isArray(item.argv)) continue;
      for (const words of expandArgv(item.argv)) {
        if (item.withArgs === false && words.length === 1) continue;
        const id = JSON.stringify(words);
        if (seen.has(id)) continue;
        seen.add(id);
        prefixes.push(words);
      }
    }
  }
  return prefixes;
}

// Codex's rules file lines (Starlark): one prefix_rule with decision "prompt" per prefix. Each rule stays on one line
// in this exact form, because the Codex adapter reads the installed file back to tell which commands Codex asks about.
export function codexShellRules(policy = readShellPolicy()) {
  return codexPromptPrefixes(policy)
    .map(words => {
      const justification = `${words.join(' ')} is an ask-first command: it runs only after you confirm it.`;
      return `prefix_rule(pattern = ${JSON.stringify(words)}, decision = "prompt", justification = ${JSON.stringify(justification)})`;
    })
    .join('\n');
}

const AGENTS_DIR = path.join(REPO_DIR, 'core', 'agents');
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;
const TOML_LITERAL_END = "'''";

// The body of core/agents/<name>.md without its front matter, for a Codex role file's developer_instructions
// ('''...''', a TOML literal string: the body may hold any text but three single quotes).
export function codexAgentInstructions(name) {
  const text = fs.readFileSync(path.join(AGENTS_DIR, `${name}.md`), 'utf8');
  const body = text.replace(FRONT_MATTER, '').trim();
  if (body.includes(TOML_LITERAL_END)) throw new Error(`core/agents/${name}.md holds ${TOML_LITERAL_END}, which ends a TOML literal string`);
  return body;
}

const RULES_DIR = path.join(REPO_DIR, 'core', 'rules');

// The body of core/rules/<name>.md without its front matter, for a client that inlines a short file-type rule into its
// rules file instead of installing it as a skill whose description would cost as much as the rule.
export function ruleBody(name) {
  const text = fs.readFileSync(path.join(RULES_DIR, `${name}.md`), 'utf8');
  return text.replace(FRONT_MATTER, '').trim();
}

export const GENERATORS = {
  'opencode-shell-asks': () => openCodeShellAsks(),
  'codex-shell-rules': () => codexShellRules(),
  'codex-agent-implementer-instructions': () => codexAgentInstructions('implementer'),
  'codex-agent-reviewer-instructions': () => codexAgentInstructions('reviewer'),
  'codex-agent-searcher-instructions': () => codexAgentInstructions('searcher'),
  'rule-csharp-body': () => ruleBody('csharp'),
  'rule-justfile-body': () => ruleBody('justfile'),
};

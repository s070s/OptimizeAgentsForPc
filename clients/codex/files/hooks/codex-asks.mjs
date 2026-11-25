// Which ask-first commands Codex itself prompts for. Codex has no "ask" answer for hooks (it fails open), so an
// ask-first command must hit one of the prompt rules in rules/optimize-agents.rules (generated from
// hooks/cc/shell-policy.json) or be refused by the adapter: never run without a question.
// Codex compares a rule's words with the exact start of a command's argument list, and splits a shell script into its
// commands only when the script is a linear chain of plain words joined by &&, ||, ; or | (docs: /codex/rules, "Shell
// wrappers and compound commands"); any other script is one opaque command no rule matches. This splitter accepts a
// stricter subset (unquoted words of letters, digits and _ . / - : =, no line breaks, commands joined only by `;`,
// the one separator probed in Codex's PowerShell runs, docs/CLIENT-FACTS.md), so whatever it calls covered Codex
// splits the same way; a covered command it cannot read is refused with a hint (fail closed), never let through.
import fs from 'node:fs';
import path from 'node:path';

export const RULES_FILE = path.join('rules', 'optimize-agents.rules');
// A word Codex keeps as a plain word in any shell; a first word starts with a letter, digit or _ (not `.` or `-`, which
// PowerShell reads as operators) and holds no "=" (an assignment) or ":".
const PLAIN_WORD = /^[A-Za-z0-9_./:=-]+$/;
const PLAIN_FIRST_WORD = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
// &&, || and | are cut out of words too (below), but a script that uses them is not counted as split: Codex's
// PowerShell split was probed for `;` only.
const SEPARATORS = new Set([';']);
// A line of the generated rules file: prefix_rule(pattern = [...], decision = "prompt", ...)
const PROMPT_RULE = /^prefix_rule\(pattern = (\[[^\]]*\]), decision = "prompt"/;
// Words like `if` start control flow, which Codex does not split.
const CONTROL_WORDS = new Set(['if', 'elseif', 'else', 'for', 'foreach', 'while', 'do', 'until', 'switch', 'function', 'filter', 'try', 'trap', 'begin', 'process', 'end']);

// The commands of a script as word lists, or null when it is not a chain of plain words (Codex would not split it).
export function scriptCommands(script) {
  const text = String(script || '').trim();
  if (text === '' || /[\r\n]/.test(text)) return null;
  const tokens = text.split(/[ \t]+/).flatMap(splitSeparators);
  const commands = [];
  let words = [];
  for (const token of tokens) {
    if (SEPARATORS.has(token)) {
      if (words.length === 0) return null;
      commands.push(words);
      words = [];
      continue;
    }
    if (!(words.length === 0 ? PLAIN_FIRST_WORD : PLAIN_WORD).test(token)) return null;
    if (words.length === 0 && CONTROL_WORDS.has(token.toLowerCase())) return null;
    words.push(token);
  }
  if (words.length === 0) return null;
  commands.push(words);
  return commands;
}

// "a&&b" -> ["a", "&&", "b"]; a separator glued to a word is still a separator.
function splitSeparators(token) {
  return token.split(/(&&|\|\||;|\|)/).filter(part => part !== '');
}

// The prompt prefixes of a rules text: [["git", "push"], ...]; lines in another form are ignored.
export function promptPrefixes(rulesText) {
  const prefixes = [];
  for (const line of String(rulesText || '').split(/\r?\n/)) {
    const match = PROMPT_RULE.exec(line.trim());
    if (!match) continue;
    try {
      const words = JSON.parse(match[1]);
      if (Array.isArray(words) && words.length > 0 && words.every(word => typeof word === 'string')) prefixes.push(words);
    } catch {
      // a hand-edited line Codex may read differently: not counted as covered
    }
  }
  return prefixes;
}

// The prompt prefixes of the installed rules file; [] when it is missing or unreadable (nothing counts as covered).
export function installedPrefixes(configDir) {
  try {
    return promptPrefixes(fs.readFileSync(path.join(configDir, RULES_FILE), 'utf8'));
  } catch {
    return [];
  }
}

const startsWith = (words, prefix, compare) => prefix.length <= words.length && prefix.every((word, index) => compare(words[index], word));
const exactly = (left, right) => left === right;
const ignoringCase = (left, right) => left.toLowerCase() === right.toLowerCase();

// True when Codex prompts before the script runs: it splits into plain commands and one of them starts with a prompt
// prefix (Codex applies the strictest decision of all the commands to the whole script).
export function isCovered(script, prefixes) {
  const commands = scriptCommands(script);
  if (!commands) return false;
  return commands.some(words => prefixes.some(prefix => startsWith(words, prefix, exactly)));
}

// The prefix a command of the script matches only in another letter case (Codex compares exact text), for the hint;
// null when there is none.
export function caseOnlyMatch(script, prefixes) {
  const commands = scriptCommands(script) || [];
  for (const words of commands) {
    const prefix = prefixes.find(candidate => startsWith(words, candidate, ignoringCase));
    if (prefix) return prefix.join(' ');
  }
  return null;
}

// True when a command of the plain script starts like a prompt rule in its first word and, where the rule has a second
// word, in that word too (git worktree remove x --force and the rule git worktree remove --force): the plain form of
// the command may then reach a rule. False for a script that is no chain of plain words, and for a command no rule starts.
export function startsLikeRule(script, prefixes) {
  const commands = scriptCommands(script) || [];
  return commands.some(words => prefixes.some(prefix => prefix[0] === words[0] && (prefix.length < 2 || prefix[1] === words[1])));
}

// Claude Code's matcher rule (hooks docs, 2026-11-18): only letters, digits, _, -, spaces, commas and | is a list of
// exact names; any other character makes it an unanchored JavaScript regular expression.
export function matcherMatches(matcher, toolName) {
  if (/^[\w\s,|-]*$/.test(matcher)) return matcher.split(/[|,]/).map(name => name.trim()).includes(toolName);
  return new RegExp(matcher).test(toolName);
}

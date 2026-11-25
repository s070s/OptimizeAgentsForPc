'use strict';
// The one list of secret file names, for every hook that guards a read or an edit (pre-bash, pre-read,
// pre-edit-write, and through them every client's adapter): .env and .env.* (not the templates), .envrc,
// mise.local.toml, *.pem, *.key, the key containers *.pfx, *.p12 and *.ppk, the SSH private keys id_rsa, id_dsa,
// id_ecdsa, id_ed25519 (their -sk and suffixed forms; the .pub halves are public) and the credential stores
// .git-credentials, .credentials.json and mcp-auth.json. Names are compared in lower case: Windows file names ignore
// case.
// Node built-ins and foreign.js (brace groups) only.

const fs = require('fs');
const path = require('path');
const foreign = require('./foreign');

// A file name that holds secrets; in .env* a glob character may follow .env (cat .env*).
// An id_rsa name with a code or text extension (id_rsa.go, id_rsa_test.go) is a source file about keys, not a key.
const SECRET_NAME = /^(\.env([.*?].*)?|\.envrc|mise\.local\.toml|.+\.pem|.+\.key|.+\.pfx|.+\.p12|.+\.ppk|\.git-credentials|\.credentials\.json|mcp-auth\.json|id_(rsa|dsa|ecdsa|ed25519)(?!.*\.(pub|go|js|ts|py|rs|cs|md|txt)$).*)$/;
// .env templates hold no secrets and stay readable and editable
const ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist']);
// Sample secret and everyday names: a glob that matches a secret but no everyday file is read as a secret path.
const SECRET_NAME_SAMPLES = ['.env', '.env.local', '.env.production', '.envrc', 'mise.local.toml', 'cert.pem',
  'server.key', 'cert.pfx', 'cert.p12', 'putty.ppk', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.git-credentials',
  '.credentials.json', 'mcp-auth.json'];
// The decoys only exempt catch-alls (*, *.*): a glob such as *.toml or .*rc can reach mise.local.toml or .envrc,
// so it stays a secret read; name the files instead.
const NON_SECRET_NAME_SAMPLES = ['readme.md', 'index.js', 'main.py', 'package.json', 'notes.txt', 'config.yaml',
  'styles.css', 'app.ts'];
// * and ?, a [...] class ([.]env) and a {a,b} group (*.{env,local})
const GLOB_CHARACTER = /[*?[{]/;
// the separators, dots and spaces that end a path, which Windows drops (.env\. opens .env)
const TRAILING_SEPARATORS_DOTS_SPACES = /[\\/. ]+$/;
// an 8.3 short name somewhere in a path (ENV~1, MISELO~1.TOM)
const SHORT_NAME_PART = /~\d/;

// The [...] class of a glob at `index`: { end, negated, body }, or null when no ] closes it (then [ is a character).
function classAt(pattern, index) {
  const end = pattern.indexOf(']', index + 2);
  if (end < 0) return null;
  const body = pattern.slice(index + 1, end);
  const negated = body.startsWith('!') || body.startsWith('^');
  return { end, negated, body: negated ? body.slice(1) : body };
}

// True when the class holds the character (a-z ranges included), or does not when it is negated ([!x], [^x]).
function classMatches(glyphClass, char) {
  const body = glyphClass.body;
  let found = false;
  for (let index = 0; index < body.length; index++) {
    const isRange = body[index + 1] === '-' && index + 2 < body.length;
    if (isRange ? char >= body[index] && char <= body[index + 2] : body[index] === char) found = true;
    if (isRange) index += 2;
  }
  return found !== glyphClass.negated;
}

// Shell glob match (* any run, ? one character, [...] one of a class), case-insensitive, over the whole name. A
// two-pointer match that backtracks only to the last *, so a word of many stars stays linear instead of the
// exponential cost of a regex.
function globMatches(glob, name) {
  const pattern = glob.toLowerCase();
  const text = name.toLowerCase();
  let patternIndex = 0;
  let textIndex = 0;
  let starIndex = -1;
  let starTextIndex = 0;
  while (textIndex < text.length) {
    const char = pattern[patternIndex];
    const glyphClass = char === '[' ? classAt(pattern, patternIndex) : null;
    if (glyphClass && classMatches(glyphClass, text[textIndex])) {
      patternIndex = glyphClass.end + 1;
      textIndex++;
    } else if (!glyphClass && (char === '?' || (char !== undefined && char !== '*' && char === text[textIndex]))) {
      patternIndex++;
      textIndex++;
    } else if (char === '*') {
      starIndex = patternIndex++;
      starTextIndex = textIndex;
    } else if (starIndex >= 0) {
      patternIndex = starIndex + 1;
      textIndex = ++starTextIndex;
    } else {
      return false;
    }
  }
  while (pattern[patternIndex] === '*') patternIndex++;
  return patternIndex === pattern.length;
}

// The last part of a path, in lower case, as Windows opens it: C:\Users\x\.ssh\ID_RSA gives id_rsa; . and ..
// segments, trailing separators (.env\, .env\.), an NTFS stream (.env::$DATA, .env:) and trailing dots and spaces
// (".env ", ".env.") are dropped. path.basename would give . for .env\. instead.
function baseNameOf(filePath) {
  const trimmed = path.win32.normalize(String(filePath)).replace(TRAILING_SEPARATORS_DOTS_SPACES, '');
  // C:.env is .env in drive C's current folder: the drive goes before the stream part
  return trimmed.split(/[\\/]/).pop().toLowerCase().replace(/^[a-z]:/, '').replace(/:.*$/, '')
    .replace(/[. ]+$/, '');
}

// The long name of an existing file a path names by an 8.3 short name (ENV~1 for .env, MISELO~1.TOM for
// mise.local.toml), in lower case; null when the path has no short name or does not exist. A relative path is
// resolved against `directory` (else the hook's own folder); ~ and set variables are expanded as a shell would.
function longBaseNameOf(filePath, directory) {
  const text = String(filePath);
  if (!SHORT_NAME_PART.test(text)) return null;
  const expanded = foreign.expandWord(text.replace(TRAILING_SEPARATORS_DOTS_SPACES, '')) || text;
  try {
    return baseNameOf(fs.realpathSync.native(path.resolve(directory || '.', expanded)));
  } catch {
    return null;
  }
}

// The names a path's file is opened by: its own name and, for an 8.3 short name, the long one.
function namesOf(filePath, directory) {
  const longName = longBaseNameOf(filePath, directory);
  return longName ? [baseNameOf(filePath), longName] : [baseNameOf(filePath)];
}

// True when a glob name (.e*, id_*, *.pem, [.]env, *.{env,local}) could match a secret name but no everyday file, so
// a catch-all such as * or .* is not taken for a secret. Each {a,b} alternative is checked; too many count as a
// secret.
function globCouldMatchSecret(name) {
  if (!GLOB_CHARACTER.test(name)) return false;
  // a number range stands as a * for every name it makes (log{1..100}.txt as log*.txt, id_ed{1..30000} as id_ed*)
  const alternatives = name.includes('{') ? foreign.braceAlternatives(foreign.numberRangeGlob(name)) : [name];
  if (alternatives.truncated) return true;
  const matchesSecret = glob => SECRET_NAME.test(glob) && !ENV_TEMPLATES.has(glob);
  return alternatives.some(glob => matchesSecret(glob) || (SECRET_NAME_SAMPLES.some(sample => globMatches(glob, sample))
    && !NON_SECRET_NAME_SAMPLES.some(sample => globMatches(glob, sample))));
}

const isSecretName = name => !ENV_TEMPLATES.has(name) && SECRET_NAME.test(name);

// True when the path's file name is a secret one (a template is not), by its own or its long name.
function isSecretPath(filePath, directory) {
  return namesOf(filePath, directory).some(isSecretName);
}

// True when the path's file name is a secret one, or a glob that could match one.
function mayNameSecret(filePath, directory) {
  const name = baseNameOf(filePath);
  return isSecretPath(filePath, directory) || (!ENV_TEMPLATES.has(name) && globCouldMatchSecret(name));
}

module.exports = { globMatches, isSecretPath, mayNameSecret };

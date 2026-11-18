'use strict';
// The one list of secret file names, for every hook that guards a read or an edit (pre-bash, pre-read,
// pre-edit-write, and through them every client's adapter): .env and .env.* (not the templates), .envrc,
// mise.local.toml, *.pem, *.key and the SSH private keys id_rsa, id_dsa, id_ecdsa, id_ed25519 (their -sk and
// suffixed forms; the .pub halves are public). Names are compared in lower case: Windows file names ignore case.
// Node built-ins only.

// A file name that holds secrets; in .env* a glob character may follow .env (cat .env*).
const SECRET_NAME = /^(\.env([.*?].*)?|\.envrc|mise\.local\.toml|.+\.pem|.+\.key|id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*)$/;
// .env templates hold no secrets and stay readable and editable
const ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist']);
// Sample secret and everyday names: a glob that matches a secret but no everyday file is read as a secret path.
const SECRET_NAME_SAMPLES = ['.env', '.env.local', '.env.production', '.envrc', 'mise.local.toml', 'cert.pem',
  'server.key', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'];
// The decoys only exempt catch-alls (*, *.*): a glob such as *.toml or .*rc can reach mise.local.toml or .envrc,
// so it stays a secret read; name the files instead.
const NON_SECRET_NAME_SAMPLES = ['readme.md', 'index.js', 'main.py', 'package.json', 'notes.txt', 'config.yaml',
  'styles.css', 'app.ts'];
const GLOB_CHARACTER = /[*?]/;

// Shell glob match (* any run, ? one character), case-insensitive, over the whole name. A two-pointer match that
// backtracks only to the last *, so a word of many stars stays linear instead of the exponential cost of a regex.
function globMatches(glob, name) {
  const pattern = glob.toLowerCase();
  const text = name.toLowerCase();
  let patternIndex = 0;
  let textIndex = 0;
  let starIndex = -1;
  let starTextIndex = 0;
  while (textIndex < text.length) {
    const char = pattern[patternIndex];
    if (char === '?' || (char !== undefined && char !== '*' && char === text[textIndex])) {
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

// The last part of a path, in lower case: C:\Users\x\.ssh\ID_RSA gives id_rsa.
function baseNameOf(filePath) {
  return String(filePath).split(/[\\/]/).pop().toLowerCase();
}

// True when a glob name (.e*, id_*, *.pem) could match a secret name but no everyday file, so a catch-all such as *
// or .* is not taken for a secret.
function globCouldMatchSecret(name) {
  if (!GLOB_CHARACTER.test(name)) return false;
  return SECRET_NAME_SAMPLES.some(sample => globMatches(name, sample))
    && !NON_SECRET_NAME_SAMPLES.some(sample => globMatches(name, sample));
}

// True when the path's file name is a secret one (a template is not).
function isSecretPath(filePath) {
  const name = baseNameOf(filePath);
  return !ENV_TEMPLATES.has(name) && SECRET_NAME.test(name);
}

// True when the path's file name is a secret one, or a glob that could match one.
function mayNameSecret(filePath) {
  const name = baseNameOf(filePath);
  return !ENV_TEMPLATES.has(name) && (SECRET_NAME.test(name) || globCouldMatchSecret(name));
}

module.exports = { globMatches, isSecretPath, mayNameSecret };

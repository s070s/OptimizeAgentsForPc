'use strict';
// The client this tree is installed for: client.json next to this file (clients/<client>/files/hooks/cc/client.json
// in the repo). It holds every way the clients differ (config dir, temp folder name, tool names, attribution
// patterns, ...), so the hooks are one body for all of them. A missing or incomplete file stops the hook at load time.
const fs = require('fs');
const path = require('path');

const CLIENT_FILE = path.join(__dirname, 'client.json');
const STRING_FIELDS = ['id', 'configDirEnv', 'tempName', 'instructionFile', 'localInstructionFile', 'shellDialect',
  'compactNote'];
const LIST_FIELDS = ['configDirDefault', 'questionTools', 'attributionPatterns', 'gitBashEnv', 'foreignRoots'];
const OBJECT_FIELDS = ['hookBudgetsMs', 'toolNames', 'devServerHint'];
const SHELL_DIALECTS = new Set(['tool-name', 'posix', 'powershell']);

function readClientFile() {
  const text = fs.readFileSync(CLIENT_FILE, 'utf8').replace(/^﻿/, '');
  return JSON.parse(text);
}

// The names of the fields that are missing or of the wrong type.
function invalidFields(client) {
  const invalid = [];
  for (const name of STRING_FIELDS) if (typeof client[name] !== 'string' || client[name] === '') invalid.push(name);
  for (const name of LIST_FIELDS) if (!Array.isArray(client[name])) invalid.push(name);
  for (const name of OBJECT_FIELDS) {
    if (!client[name] || typeof client[name] !== 'object' || Array.isArray(client[name])) invalid.push(name);
  }
  if (!SHELL_DIALECTS.has(client.shellDialect)) invalid.push('shellDialect');
  return invalid;
}

function loadClient() {
  const client = readClientFile();
  if (!client || typeof client !== 'object') throw new Error(`${CLIENT_FILE}: not a JSON object`);
  const invalid = invalidFields(client);
  if (invalid.length > 0) throw new Error(`${CLIENT_FILE}: missing or invalid ${invalid.join(', ')}`);
  return Object.freeze(client);
}

module.exports = loadClient();

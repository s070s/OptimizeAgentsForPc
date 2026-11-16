// File helpers for the static checks of a rendered tree (tests/repo.test.mjs and the per-client config tests).
import fs from 'node:fs';
import path from 'node:path';

const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);

// Every file below the folder whose name ends in the extension ('' = every file).
export function filesUnder(directory, extension) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) found.push(...filesUnder(fullPath, extension));
    else if (entry.isFile() && entry.name.endsWith(extension)) found.push(fullPath);
  }
  return found;
}

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^﻿/, ''));
}

// name and description from the YAML frontmatter; a quoted value is unquoted, a block value (>, |) joined.
export function readFrontmatter(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text);
  if (!match) return null;
  const fields = {};
  const lines = match[1].split('\n');
  for (let index = 0; index < lines.length; index++) {
    const field = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[index]);
    if (!field) continue;
    let value = field[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const blockLines = [];
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) blockLines.push(lines[++index].trim());
      value = blockLines.join(' ');
    } else if (value.startsWith('"')) {
      value = JSON.parse(value);
    } else if (value.startsWith("'")) {
      value = value.slice(1, -1).replace(/''/g, "'");
    }
    fields[field[1]] = value;
  }
  return fields;
}

// The SKILL.md of every skill folder of a tree's skills/ folder.
export function skillFiles(skillsDir) {
  return fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(skillsDir, entry.name, 'SKILL.md'))
    .filter(filePath => fs.existsSync(filePath));
}

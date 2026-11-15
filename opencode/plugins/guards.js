// OpenCode loads every file in plugins/ and calls each export as a plugin. This one only wires OpenCode's events to
// hooks/guard-core.mjs, which runs the guard scripts of hooks/cc/ (pre-bash, pre-edit-write, post-edit-write,
// session-start, user-prompt-submit, stop, sweep). It needs no npm package, so nothing is installed for it.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGuards } from '../hooks/guard-core.mjs';

// plugins/ sits directly in the config dir
const CONFIG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export default async function guards({ client, directory }) {
  return createGuards({ configDir: CONFIG_DIR, directory, client });
}

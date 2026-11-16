// OpenCode 2 loads every .js file in plugins/ as a plugin: its default export must be { id, setup }. This one only
// wires OpenCode's hooks to hooks/guard-core.mjs, which runs the guard scripts of hooks/cc/ (pre-bash, pre-edit-write,
// pre-read, post-edit-write, session-start, user-prompt-submit, stop, sweep). It needs no npm package, so nothing is installed for it.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGuards } from '../hooks/guard-core.mjs';

// plugins/ sits directly in the config dir
const CONFIG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export default {
  id: 'opencode-guards',
  setup: ctx => createGuards({ configDir: CONFIG_DIR, ctx }),
};

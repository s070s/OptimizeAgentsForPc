// Renders each client into its old legacy location (legacy/<client>-pc/<tree>/, git-ignored), so the legacy tests,
// bootstrap.ps1 and sync.ps1 find the tree where they always did, then runs `node --test` once per glob, one run after
// the other (both legacy suites at once overload a small PC). Usage:
//   node tools/test.mjs [<test glob>...]
// Without globs: the Claude legacy suite, then the OpenCode legacy suite. Exit code 0 only when every run passed.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { REPO_DIR, readManifest, renderTo } from './render.mjs';

const LEGACY_CLIENTS = ['claude', 'opencode'];
const DEFAULT_GLOBS = ['legacy/claude-pc/tests/*.test.mjs', 'legacy/opencode-pc/tests/*.test.mjs'];
const RUN_TIMEOUT_MS = 30 * 60 * 1000;

function renderLegacyTrees() {
  for (const client of LEGACY_CLIENTS) {
    const { tree } = readManifest(client);
    const outputDir = path.join(REPO_DIR, 'legacy', `${client}-pc`, tree);
    const count = renderTo(client, outputDir);
    console.log(`rendered ${client}: ${count} files into ${path.relative(REPO_DIR, outputDir)}`);
  }
}

// One `node --test <glob>` run in the repo root; node expands the glob itself. Returns true when it passed.
function runTests(glob) {
  console.log(`--- node --test ${glob}`);
  const run = spawnSync(process.execPath, ['--test', glob], { cwd: REPO_DIR, stdio: 'inherit', timeout: RUN_TIMEOUT_MS });
  if (run.error) console.error(`node --test ${glob}: ${run.error.message}`);
  return run.status === 0;
}

function main(args) {
  renderLegacyTrees();
  const globs = args.length > 0 ? args : DEFAULT_GLOBS;
  const failed = globs.filter(glob => !runTests(glob));
  if (failed.length > 0) {
    console.error(`failed: ${failed.join(', ')}`);
    return 1;
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));

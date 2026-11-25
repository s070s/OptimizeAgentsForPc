// Runs the test suite with a file concurrency that fits this PC's free RAM. Usage:
//   node tools/run-tests.mjs [test files or globs...]      (default: tests/**/*.test.mjs)
// `node --test` runs availableParallelism() - 1 test files at once whatever the RAM; every file spawns its own pwsh
// installs and hook processes, so a PC with little free RAM pages, and the hooks' time budgets (pre-read's rg listing,
// for one) run out. This picks min(cores - 1, free RAM / PER_FILE_RAM_BYTES), at least 1, prints it on stderr and runs
// `node --test --test-concurrency=<n> <files>`, exiting with its code. AGENTS_TEST_CONCURRENCY (a positive integer)
// sets the number instead. The default files are the repo's own, whatever the cwd; every argument is expanded here and
// one that matches no file exits 2 (node --test would report "tests 0" and exit 0, a false green). A test that runs
// longer than AGENTS_TEST_TIMEOUT_MS (default 10 minutes) fails with its name instead of hanging the run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BYTES_PER_GB = 1024 ** 3;
// The most RAM one test file needs. Measured on a 6-core desktop: the peak sum of working sets of the process tree
// (node, pwsh installs, hooks, git) of a file run alone is 437 MB (isolation/dynamic), 473 MB (install/install) and
// 663 MB (hooks/pre-bash); 1 GB leaves room for the file's peaks, a browser or pwsh start-up and the OS beside it.
const PER_FILE_RAM_BYTES = 1 * BYTES_PER_GB;
const OVERRIDE_VARIABLE = 'AGENTS_TEST_CONCURRENCY';
export const DEFAULT_TEST_GLOB = 'tests/**/*.test.mjs';
const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_VARIABLE = 'AGENTS_TEST_TIMEOUT_MS';
// above the slowest single test (an install test takes about a minute), below the Bash tool's longest timeout
const DEFAULT_TEST_TIMEOUT_MS = 10 * 60 * 1000;

// The number of test files to run at once: `override` (the text of AGENTS_TEST_CONCURRENCY, undefined when unset) when
// it is a positive integer, else the smaller of the cores less one and what the free RAM holds, never below 1.
// A bad override throws, so a typo does not silently run with the automatic number.
export function pickConcurrency(cores, freeBytes, override) {
  if (override !== undefined && override !== '') {
    if (!/^[1-9]\d*$/.test(String(override).trim())) throw new Error(`${OVERRIDE_VARIABLE} must be a positive integer, got "${override}"`);
    return Number(String(override).trim());
  }
  const byCores = cores - 1;
  const byRam = Math.floor(freeBytes / PER_FILE_RAM_BYTES);
  return Math.max(1, Math.min(byCores, byRam));
}

// The milliseconds one test may run: `override` (the text of AGENTS_TEST_TIMEOUT_MS) when it is a positive integer,
// else the default. A bad override throws, like the concurrency one.
export function pickTestTimeout(override) {
  if (override === undefined || override === '') return DEFAULT_TEST_TIMEOUT_MS;
  if (!/^[1-9]\d*$/.test(String(override).trim())) throw new Error(`${TIMEOUT_VARIABLE} must be a positive integer, got "${override}"`);
  return Number(String(override).trim());
}

// The files the arguments name (a path or a glob, relative to `cwd`) as absolute paths, in order, and the arguments
// that matched nothing.
export function expandTestFiles(patterns, cwd) {
  const files = [];
  const unmatched = [];
  for (const pattern of patterns) {
    const direct = path.resolve(cwd, pattern);
    const matches = fs.existsSync(direct) ? [direct] : fs.globSync(pattern, { cwd }).map(match => path.resolve(cwd, match));
    if (matches.length === 0) unmatched.push(pattern);
    files.push(...matches);
  }
  return { files: [...new Set(files)], unmatched };
}

function main(args) {
  const cores = os.availableParallelism();
  const freeBytes = os.freemem();
  let concurrency;
  let testTimeoutMs;
  try {
    concurrency = pickConcurrency(cores, freeBytes, process.env[OVERRIDE_VARIABLE]);
    testTimeoutMs = pickTestTimeout(process.env[TIMEOUT_VARIABLE]);
  } catch (error) {
    process.stderr.write(`run-tests: ${error.message}\n`);
    return 2;
  }
  process.stderr.write(`run-tests: ${concurrency} files at once (${cores} cores, ${(freeBytes / BYTES_PER_GB).toFixed(1)} GB free)\n`);
  // options for node --test pass through; the rest are files or globs
  const flags = args.filter(arg => arg.startsWith('-'));
  const patterns = args.filter(arg => !arg.startsWith('-'));
  const { files, unmatched } = patterns.length > 0
    ? expandTestFiles(patterns, process.cwd())
    : expandTestFiles([DEFAULT_TEST_GLOB], REPO_ROOT);
  if (unmatched.length > 0 || files.length === 0) {
    process.stderr.write(`run-tests: no test files match ${unmatched.length > 0 ? unmatched.join(', ') : DEFAULT_TEST_GLOB}\n`);
    return 2;
  }
  const nodeArgs = ['--test', `--test-concurrency=${concurrency}`, `--test-timeout=${testTimeoutMs}`, ...flags, ...files];
  const result = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit' });
  if (result.error) process.stderr.write(`run-tests: ${result.error.message}\n`);
  return result.status ?? 1;
}

// Importing the file (for pickConcurrency, in tests) must not run the suite; a junction or symlink to the repo still runs it.
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)).toLowerCase() === fs.realpathSync(process.argv[1]).toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) process.exitCode = main(process.argv.slice(2));

#!/usr/bin/env node
// Splits the staged changes of a git repo into several commits without git add -p / -i.
//   node split-staged.mjs plan [--cwd <repo>]
//     makes the backup branch backup/<date>-split, writes the staged diff as one patch file per hunk
//     (binary files, renames-as-delete+add and mode changes are one unit each) and lists them.
//   node split-staged.mjs commit --ids 1,3-4 --message "<text>" [--cwd <repo>]
//     stages exactly those hunks (git apply --cached) and commits them; the rest stay in the working tree, unstaged.
// It only adds commits: it never rewrites, resets or pushes anything. Exit 0 = done, 1 = refused (one line says why).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STATE_FOLDER = 'git-history-ops';
const GIT_TIMEOUT_MS = 60000;
const MAX_BUFFER = 1024 * 1024 * 1024;
const HUNK_START = /^@@ /m;

function fail(message) {
  console.error(`split-staged: ${message}`);
  process.exit(1);
}

function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index];
    if (!name.startsWith('--') || rest[index + 1] === undefined) fail(`bad argument ${name}`);
    options[name.slice(2)] = rest[index + 1];
  }
  return { command, options };
}

// Runs git and returns its output as a latin1 string, so patch bytes survive a round trip unchanged.
function git(cwd, args, input) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd, input, encoding: 'latin1', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER,
  });
  if (result.error) fail(`git did not run: ${result.error.message}`);
  return { status: result.status, out: result.stdout, err: result.stderr.trim() };
}

function gitOrFail(cwd, args, input) {
  const result = git(cwd, args, input);
  if (result.status !== 0) fail(`git ${args[0]} failed: ${result.err.split('\n')[0]}`);
  return result.out;
}

function readableName(latin1Text) {
  return Buffer.from(latin1Text, 'latin1').toString('utf8');
}

// One unit per hunk: the file's header lines plus that hunk. A file without a hunk is one unit.
function splitIntoUnits(patchText) {
  const units = [];
  const fileSections = patchText.split(/^(?=diff --git )/m).filter(section => section.length > 0);
  for (const section of fileSections) {
    const firstHunk = section.search(HUNK_START);
    const fileName = readableName(section.split('\n')[0].replace(/^diff --git a\/.* b\//, ''));
    if (firstHunk === -1) {
      units.push({ file: fileName, summary: 'whole file (binary, mode or empty)', patch: section });
      continue;
    }
    const header = section.slice(0, firstHunk);
    const hunks = section.slice(firstHunk).split(/^(?=@@ )/m);
    for (const hunk of hunks) {
      units.push({ file: fileName, summary: hunk.split('\n')[0], patch: header + hunk });
    }
  }
  return units;
}

function parseIds(text, count) {
  const ids = new Set();
  for (const part of text.split(',')) {
    const range = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!range) fail(`bad id list "${text}"`);
    const from = Number(range[1]);
    const to = Number(range[2] ?? range[1]);
    for (let id = from; id <= to; id += 1) {
      if (id < 1 || id > count) fail(`no hunk ${id} (1-${count})`);
      ids.add(id);
    }
  }
  return [...ids];
}

function stateFolder(cwd) {
  const gitDir = gitOrFail(cwd, ['rev-parse', '--absolute-git-dir']).trim();
  return path.join(gitDir, STATE_FOLDER);
}

function refuseUnsafeRepoState(cwd) {
  const inside = git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.out.trim() !== 'true') fail('not inside a git work tree');
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    const markerPath = gitOrFail(cwd, ['rev-parse', '--git-path', marker]).trim();
    if (fs.existsSync(path.resolve(cwd, markerPath))) fail(`a ${marker} is in progress: finish or abort it first`);
  }
  if (git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']).status !== 0) fail('the repo has no commit yet');
  if (git(cwd, ['symbolic-ref', '-q', 'HEAD']).status !== 0) fail('HEAD is detached: check out a branch first');
}

function stagedPatch(cwd) {
  return gitOrFail(cwd, ['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', '--no-renames']);
}

function makeBackupBranch(cwd) {
  const date = new Date().toISOString().slice(0, 10);
  let name = `backup/${date}-split`;
  for (let attempt = 2; git(cwd, ['rev-parse', '--verify', '-q', `refs/heads/${name}`]).status === 0; attempt += 1) {
    name = `backup/${date}-split-${attempt}`;
  }
  gitOrFail(cwd, ['branch', name, 'HEAD']);
  return name;
}

function plan(cwd) {
  const patchText = stagedPatch(cwd);
  if (patchText.length === 0) fail('nothing is staged');
  const units = splitIntoUnits(patchText);
  const folder = stateFolder(cwd);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const backup = makeBackupBranch(cwd);
  fs.writeFileSync(path.join(folder, 'all.patch'), patchText, 'latin1');
  units.forEach((unit, index) => {
    fs.writeFileSync(path.join(folder, `hunk-${index + 1}.patch`), unit.patch, 'latin1');
  });
  const state = {
    unitCount: units.length, committed: [], phase: 'planned',
    unitSummaries: units.map(unit => `${unit.file}  ${unit.summary}`),
  };
  fs.writeFileSync(path.join(folder, 'state.json'), JSON.stringify(state, null, 1));
  console.log(`backup branch ${backup} (return to it only after asking: git reset --hard ${backup}; staged diff saved in ${folder})`);
  state.unitSummaries.forEach((line, index) => console.log(`${index + 1}\t${line}`));
}

function commit(cwd, options) {
  if (!options.ids || !options.message) fail('commit needs --ids and --message');
  const folder = stateFolder(cwd);
  const statePath = path.join(folder, 'state.json');
  if (!fs.existsSync(statePath)) fail('no plan: run plan first');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const ids = parseIds(options.ids, state.unitCount);
  const already = ids.filter(id => state.committed.includes(id));
  if (already.length > 0) fail(`hunk ${already.join(',')} is already committed`);

  const stagedNow = stagedPatch(cwd);
  if (state.phase === 'planned') {
    const planned = fs.readFileSync(path.join(folder, 'all.patch'), 'latin1');
    if (stagedNow !== planned) fail('the staged changes differ from the plan: run plan again');
    // Unstage everything; the working tree keeps every change, so nothing is lost.
    gitOrFail(cwd, ['apply', '--cached', '-R', path.join(folder, 'all.patch')]);
  } else if (stagedNow.length > 0) {
    fail('something is staged that this split did not stage: commit or unstage it first');
  }

  for (const id of ids) {
    const applied = git(cwd, ['apply', '--cached', path.join(folder, `hunk-${id}.patch`)]);
    if (applied.status !== 0) fail(`hunk ${id} does not apply: ${applied.err.split('\n')[0]}`);
  }
  gitOrFail(cwd, ['commit', '-q', '-m', options.message]);
  state.phase = 'splitting';
  state.committed.push(...ids);
  fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
  const remaining = state.unitSummaries
    .map((line, index) => ({ id: index + 1, line }))
    .filter(item => !state.committed.includes(item.id));
  const head = gitOrFail(cwd, ['rev-parse', '--short', 'HEAD']).trim();
  console.log(`committed ${ids.join(',')} as ${head}; ${remaining.length === 0 ? 'all hunks committed' : `left: ${remaining.map(item => item.id).join(',')}`}`);
}

const { command, options } = parseArguments(process.argv.slice(2));
const cwd = path.resolve(options.cwd ?? process.cwd());
if (!['plan', 'commit'].includes(command)) fail('usage: split-staged.mjs plan | commit --ids <list> --message <text> [--cwd <repo>]');
if (!fs.existsSync(cwd)) fail(`no folder ${cwd}`);
refuseUnsafeRepoState(cwd);
if (command === 'plan') plan(cwd);
else commit(cwd, options);

// Checks the tech-guides of every client's scratch render (skills/tech-guides) for the audit findings S6-02 to S6-09: no link that leaves the
// skills folder, git.md commands the guard allows, a rebase command that opens no editor, no imperative project-setting
// bullets, no package-manager command without its condition, one Unity docs version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const GUIDES_DIR = path.join(target.treeDir, 'skills', 'tech-guides');
  const GIT_TIMEOUT_MS = 30000;

  function guideFiles(dir = GUIDES_DIR) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) return guideFiles(fullPath);
      return entry.name.endsWith('.md') ? [fullPath] : [];
    });
  }

  function readGuide(relativePath) {
    return fs.readFileSync(path.join(GUIDES_DIR, relativePath), 'utf8');
  }

  test('tech-guides: no relative link leaves the tech-guides folder (Codex installs skills away from hooks/)', () => {
    const leaving = [];
    for (const filePath of guideFiles()) {
      const text = fs.readFileSync(filePath, 'utf8');
      for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:|^#/i.test(match[1])) continue;
        const resolved = path.resolve(path.dirname(filePath), match[1].split('#')[0]);
        if (path.relative(GUIDES_DIR, resolved).startsWith('..')) leaving.push(`${path.relative(GUIDES_DIR, filePath)} -> ${match[1]}`);
      }
    }
    assert.deepEqual(leaving, []);
  });

  test('tech-guides: git.md names no command the guard refuses (reset --hard ORIG_HEAD, stash)', () => {
    const text = readGuide(path.join('software', 'git.md'));
    assert.doesNotMatch(text, /reset --hard ORIG_HEAD/);
    assert.match(text, /reset --keep ORIG_HEAD/);
    assert.doesNotMatch(text, /stash/i);
  });

  test('tech-guides: the rebase command of git.md finishes without a todo editor', () => {
    const text = readGuide(path.join('software', 'git.md'));
    assert.ok(text.includes('git -c sequence.editor=: rebase -i --autosquash <base>'), 'git.md must name the non-interactive form');
    fs.mkdirSync(SCRATCH_BASE, { recursive: true });
    const scratchDir = fs.mkdtempSync(path.join(SCRATCH_BASE, 'tech-guides-git-'));
    const repoDir = path.join(scratchDir, 'repo');
    const homeDir = path.join(scratchDir, 'home');
    fs.mkdirSync(repoDir);
    fs.mkdirSync(homeDir);
    try {
      const git = (...args) => {
        const run = spawnSync('git', args, {
          cwd: repoDir,
          encoding: 'utf8',
          timeout: GIT_TIMEOUT_MS,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, GIT_EDITOR: 'false', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', HOME: homeDir, USERPROFILE: homeDir },
        });
        assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
        return run.stdout.trim();
      };
      const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
      git('init', '-q');
      fs.writeFileSync(path.join(repoDir, 'a.txt'), 'one\n');
      git('add', 'a.txt');
      git(...identity, 'commit', '-q', '-m', 'base');
      fs.writeFileSync(path.join(repoDir, 'b.txt'), 'two\n');
      git('add', 'b.txt');
      git(...identity, 'commit', '-q', '-m', 'second');
      fs.writeFileSync(path.join(repoDir, 'b.txt'), 'two fixed\n');
      git(...identity, 'commit', '-q', '-a', '--fixup', 'HEAD');
      git(...identity, '-c', 'sequence.editor=:', 'rebase', '-i', '--autosquash', 'HEAD~2');
      assert.equal(git('rev-list', '--count', 'HEAD'), '2');
    } finally {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  });

  test('tech-guides: C# and TypeScript project settings are conditions, not imperatives (existing builds stay unchanged)', () => {
    const imperative = /^- (Enable|Build with|Add|Run code-style)\b/m;
    for (const relativePath of [path.join('software', 'csharp-dotnet.md'), path.join('software', 'typescript-javascript.md')]) {
      assert.doesNotMatch(readGuide(relativePath), imperative, relativePath);
    }
    assert.match(readGuide(path.join('software', 'csharp-dotnet.md')), /new project or when the owner asks/);
  });

  test('tech-guides: package-manager commands carry the lockfile condition', () => {
    assert.match(readGuide(path.join('software', 'python.md')), /uv\.lock/);
    const node = readGuide(path.join('full-stack', 'node.md'));
    assert.doesNotMatch(node, /Update the lockfile with `npm install`/);
    assert.match(node, /pnpm-lock\.yaml/);
  });

  test('tech-guides: bash.md warns that MSYS_NO_PATHCONV=1 breaks $HOME and says winpty is for human terminals', () => {
    const text = readGuide(path.join('command-line', 'bash.md'));
    assert.match(text, /\$HOME`\/`~` arguments reach a native program as `\/c\/Users/);
    assert.match(text, /agent shell has no tty/);
  });

  test('tech-guides: Unity docs links use one version, the one the Applies-to line names (6000.0)', () => {
    for (const relativePath of [path.join('games', 'unity.md'), path.join('games', 'game-dev.md')]) {
      assert.doesNotMatch(readGuide(relativePath), /engine\/current/, relativePath);
    }
  });

  test('tech-guides: SKILL.md says cross-cutting guides are read for the touched topic only', () => {
    const text = fs.readFileSync(path.join(GUIDES_DIR, 'SKILL.md'), 'utf8');
    assert.match(text, /open a cross-cutting guide only for the topic the task touches/);
  });
});

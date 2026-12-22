---
name: git-history-ops
description: Use to split staged changes, collapse branches, trial-merge or merge repos.
---

# Git history ops

Reshape history without prompts: split a big staged change into feature commits, collapse branches and worktrees into one branch, trial-merge to see conflicts first, merge another repo. Needs git 2.38 or later (`git --version`; `merge-tree --write-tree` is new there).

Not for: everyday low-output commands (skill git-gh); parallel item merges with review and a merge lock (skill worktree-item-pipeline).

## Rules for every mode
1. Backup first: `git branch backup/<yyyy-mm-dd>-<what> HEAD` (a tag does for a detached HEAD), then print `return: git reset --hard backup/<yyyy-mm-dd>-<what>` (using it is ask-first). Check with `git rev-parse --verify backup/<...>`; keep it until the owner says it can go.
2. Clean state: `git status -sb` shows no unrelated changes, no merge or rebase in progress. Never stash, reset, `checkout --` or clean changes this session did not make.
3. Ask first (global rules): force push, reset, branch delete, rewriting pushed commits (`git branch -r --contains <sha>` lists remotes that have it), merging into main, a shared or another person's branch. Say what and why, wait for the answer. The modes below only add commits or merges on the branch the owner named.
4. Non-interactive only: no `git add -p`, `-i`, `rebase -i`, no editor (`-m`, `--no-edit`). Names with spaces or non-ASCII letters: quote every path, use `-c core.quotePath=false` to read them. Never `git archive | tar` on Windows.

## Split staged changes into commits
1. Stage everything that belongs to the job (`git add <paths>`), then `node "{{agents:skills-dir}}/git-history-ops/scripts/split-staged.mjs" plan`. It refuses outside a repo, with nothing staged, in a merge or rebase, or on a detached HEAD; it makes `backup/<date>-split`, saves the staged diff, and prints one numbered line per hunk (file and hunk header; a binary file or mode change is one line).
2. Group the numbers by feature or reason (read the hunks with `git diff --cached` before the plan, or `git diff` after it). A rename is a delete and an add: put both in one group.
3. For each group, in a sensible order (foundations first): `node "{{agents:skills-dir}}/git-history-ops/scripts/split-staged.mjs" commit --ids 1,3-4 --message "<one sentence in the repo's style>"`. Take the style from `git log --oneline -n 10`. Check each time: it prints the new sha and what is left.
4. When it prints `all hunks committed`: `git status -sb` is clean and `git diff <backup>` shows the whole change, nothing missing. Run the project's build or tests once if the order could break the middle commits.
Without the script, for whole files only: unstage with `git restore --staged .` (index only, the files stay), then `git add <paths>` and `git commit -m` per group.

## Collapse branches and worktrees into one branch
1. Ask for the target branch and the merge order (default: oldest first). Target is main or shared: ask first. Back it up (rule 1).
2. `git worktree list`; a worktree with changes is reported, not merged.
3. For each branch in order: `git merge --no-ff --no-edit <branch>`; on a conflict resolve file by file keeping both sides' intent (as in "Merge another repo"), `git add`, `git commit --no-edit`; run the tests between merges when the project has them.
4. A merged worktree: `git worktree remove <path>` (never `--force`; a refusal means changes inside: report it). Then `git worktree prune`.
5. List the branches that could go: `git branch --merged <target>`. Deleting any is ask-first: give the list and wait.

## Trial merge (no change to files or index)
- A branch: `git merge-tree --write-tree --name-only <target> <branch>`. Exit 0 = clean (first line is the result tree), exit 1 = conflicts: the lines after the tree id, up to the blank line, are the conflicted files. Report them; nothing in the work tree moved.
- Another repo: `git remote add trial-<name> <path-or-url>`, `git fetch --no-tags trial-<name>`, `git merge-tree --write-tree --name-only --allow-unrelated-histories HEAD trial-<name>/<branch>`, then `git remote remove trial-<name>`. If the repo will go under a subfolder, the only clash is an existing folder of that name: `git ls-tree -d HEAD <folder>`.

## Merge another repo (with its history)
1. Back up (rule 1), clean state, run the trial merge above and read its file list.
2. Add the remote and fetch as in the trial (name it after the repo, not `trial-`).
3. At the repo root:
   - Same folder level: `git merge --no-commit --no-ff --allow-unrelated-histories <remote>/<branch>`.
   - Under a subfolder: `git merge -s ours --no-commit --allow-unrelated-histories <remote>/<branch>`, then `git read-tree --prefix=<folder>/ -u <remote>/<branch>` (stops if the folder exists). Later merges from that remote use `-X subtree=<folder>`.
4. Conflicts: `git diff --name-only --diff-filter=U`; per file, read both sides (`git show :2:<file>`, `git show :3:<file>`), write the merged file keeping both intents, `git add <file>`. Append-only files: skill git-gh. Generated files and lockfiles: regenerate.
5. Build and test while the merge is open (`git merge --abort` returns to the backup state if it cannot be fixed). Only then `git commit -m "<one sentence>"`. `git remote remove <remote>` when the owner does not want it kept.

## Gotchas
- `git add -p` and `git rebase -i` wait for a person and hang an agent: use the script or whole-file staging.
- A trial merge with plain `git merge --no-commit` changes the work tree: use `merge-tree`.
- `git worktree remove --force` deletes uncommitted work.
- Pushed commits reshaped locally need a force push: ask first, name the branch.
- A backup branch made after the merge started is useless: make it before.

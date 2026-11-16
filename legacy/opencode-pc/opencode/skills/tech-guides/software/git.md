# Git

Applies to: Git 2.5x on Windows (rules checked against the git-scm.com manual pages and the vendor docs linked per rule). Related: [security](../cross-cutting/security.md), [testing](../cross-cutting/testing.md), [reliability and observability](../cross-cutting/reliability-observability.md), [PowerShell](../command-line/powershell.md), [Bash](../command-line/bash.md)

## Correctness
- `git reset --hard` overwrites tracked files and discards uncommitted changes; those changes are not in the reflog and generally cannot be recovered. Use `--soft` or `--mixed` to keep them. [git-reset](https://git-scm.com/docs/git-reset)
- After a reset, the previous tip is in `ORIG_HEAD` and the reflog (`git reset --hard ORIG_HEAD`); this recovers commits, not uncommitted work. [git-reset](https://git-scm.com/docs/git-reset)
- Do not reset, rebase or amend commits already shared; collaborators' copies diverge. [git-reset](https://git-scm.com/docs/git-reset)
- `git clean` deletes untracked files; run `git clean -n` (dry run) first. `-f` is required by default (`clean.requireForce`), `-d` includes directories, `-x` also removes ignored files, `-X` only ignored ones. [git-clean](https://git-scm.com/docs/git-clean)
- `git clean` skips nested repositories unless `-f` is given twice; do not use `-ff` casually. [git-clean](https://git-scm.com/docs/git-clean)
- `git restore <path>` replaces the working-tree file from the index, losing uncommitted edits to it; `--staged` only unstages. [git-restore](https://git-scm.com/docs/git-restore)
- Use `git push --force-with-lease` instead of `--force`; plain `--force` skips the check and can erase others' commits, and applies to every pushed ref. [git-push](https://git-scm.com/docs/git-push)
- A background `git fetch` updates remote-tracking refs and weakens `--force-with-lease`; add `--force-if-includes` or give the expected value (`--force-with-lease=<ref>:<sha>`). [git-push](https://git-scm.com/docs/git-push)
- Delete a remote branch with `git push origin --delete <branch>`; `--prune` also deletes remote branches with no local counterpart, so check before using it. [git-push](https://git-scm.com/docs/git-push)
- Server settings (`receive.denyNonFastForwards`, `receive.denyDeletes`) override `--force`. [git-push](https://git-scm.com/docs/git-push)
- Rebase replays commits as new commits with new IDs; the old tip stays reachable through `ORIG_HEAD` (until a later reset, merge or rebase overwrites it) and the branch reflog (`<branch>@{1}`). [git-rebase](https://git-scm.com/docs/git-rebase)
- Rebase drops merge commits by default and linearizes history; use `--rebase-merges` to keep topology. [git-rebase](https://git-scm.com/docs/git-rebase)
- If someone rebased a branch you build on, `git rebase --onto <new-base> <old-base>` moves your commits; a merge duplicates them, and so does a plain rebase when the upstream rewrite changed those commits. [git-rebase](https://git-scm.com/docs/git-rebase)
- `git rebase -i --autosquash` folds `fixup!`/`squash!` commits created by `git commit --fixup`. [git-rebase](https://git-scm.com/docs/git-rebase)
- `git merge --ff-only` refuses to create a merge commit; `--no-ff` always creates one; `--squash` stages the merged changes without committing; the commit you then make has one parent and no link to the merged branch. [git-merge](https://git-scm.com/docs/git-merge)
- `git merge --abort` restores the pre-merge state but cannot always restore uncommitted changes that existed before the merge. [git-merge](https://git-scm.com/docs/git-merge)
- `.gitignore` does not affect files already tracked; remove them from the index with `git rm --cached <file>`, then ignore them. [gitignore](https://git-scm.com/docs/gitignore)
- A `!pattern` cannot re-include a file whose parent directory is excluded, because Git does not descend into excluded directories. [gitignore](https://git-scm.com/docs/gitignore)
- `foo/` matches only directories; `/foo` is anchored to the `.gitignore` location; a pattern with a middle slash is anchored too. [gitignore](https://git-scm.com/docs/gitignore)
- Precedence: command line, then `.gitignore` (deeper wins), then `.git/info/exclude`, then `core.excludesFile`; the last matching pattern at a level wins. [gitignore](https://git-scm.com/docs/gitignore)
- Line endings: commit a `.gitattributes` with `* text=auto` (Git detects text and normalizes to LF in the repository); add `eol=crlf` for files that must be CRLF (such as `.bat`) and `-text`/`binary` for binary files. [gitattributes](https://git-scm.com/docs/gitattributes)
- `core.autocrlf` applies only when `text` is unspecified; the `text`/`eol` attributes in `.gitattributes` win and travel with the repository, unlike per-machine config. [gitattributes](https://git-scm.com/docs/gitattributes)
- `core.autocrlf=true` equals `text=auto` plus `core.eol=crlf`; `input` converts only on commit. `core.safecrlf` warns or aborts on irreversible conversions. [git-config](https://git-scm.com/docs/git-config)
- To introduce normalization to an existing repository: add `.gitattributes`, run `git add --renormalize .`, review `git status`, commit the change on its own. [gitattributes](https://git-scm.com/docs/gitattributes)
- `core.ignoreCase` makes Git work around case-insensitive file systems (NTFS, APFS, FAT); `git init`/`git clone` set it by probing, so do not hand-edit it. [git-config](https://git-scm.com/docs/git-config)
- `core.protectNTFS` (default true on all platforms since Git 2.24.1) blocks checkout of paths that conflict with 8.3 short names or NTFS special names. [git-config](https://git-scm.com/docs/git-config)
- Windows API paths are limited to 260 characters (`MAX_PATH`); Git for Windows handles longer paths only with `git config --global core.longpaths true` (its own `git help config`, not upstream; Git Bash tools and Explorer still fail on them), so also keep clone paths short. [Windows path limit](https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation)
- Hooks live in `$GIT_DIR/hooks` (or `core.hooksPath`), are not part of the tracked project, and on POSIX must have the executable bit set, or Git ignores them with a hint. [githooks](https://git-scm.com/docs/githooks)
- `pre-commit` and `commit-msg` can be skipped with `--no-verify`; enforce rules that must hold in a server-side `pre-receive`/`update` hook or in CI. [githooks](https://git-scm.com/docs/githooks)
- `prepare-commit-msg` is not suppressed by `--no-verify`; `post-*` hooks cannot change the result of the command. [githooks](https://git-scm.com/docs/githooks)
- A submodule records one commit of another repository (mode 160000); a plain `git clone` leaves its directory empty. Use `git clone --recurse-submodules` or `git submodule update --init --recursive`. [Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- Submodules are checked out detached; commits made there can be lost on the next `git submodule update` unless you check out a branch first. [Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- Push submodule commits before the superproject: `git push --recurse-submodules=check` fails if they are unpublished, `=on-demand` pushes them first. [Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- `git pull` does not update submodule working trees; run `git submodule update --init --recursive` or `git pull --recurse-submodules`. [Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- Sign commits with `git commit -S` or `commit.gpgsign=true`; `gpg.format` can be `openpgp`, `x509` or `ssh`. Verify with `git log --show-signature` or `git merge --verify-signatures`. [Signing your work](https://git-scm.com/book/en/v2/Git-Tools-Signing-Your-Work)

## Performance
- Store large files (audio, video, datasets, graphics) with Git LFS, which keeps text pointers in Git and the content on a server. [Git LFS](https://git-lfs.com/)
- Define LFS patterns (`git lfs track "*.psd"`, stored in `.gitattributes`) before adding the files; tracking does not rewrite existing history, `git lfs migrate` does. [Git LFS](https://git-lfs.com/)
- `git filter-branch` has serious performance and safety problems; its manual recommends `git filter-repo`. [git-filter-branch](https://git-scm.com/docs/git-filter-branch)
- After a history rewrite, shrinking the repository needs removal of `refs/original`, `git reflog expire --expire=now --all` and `git gc --prune=now`; back up first. [git-filter-branch](https://git-scm.com/docs/git-filter-branch)
- `fetch.prune=true` makes every fetch delete remote-tracking branches removed on the remote. [git-config](https://git-scm.com/docs/git-config)

## Security
- A committed secret is compromised: rotate or revoke it first; removing it from history may then be unnecessary. [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- To purge it from history use `git filter-repo` locally, force-push the rewritten refs, and ask the host to clear cached views and pull-request refs. [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- Clones and forks keep the old data; collaborators must re-clone or rebase (not merge), or a pull and push can reintroduce the secret. [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- History rewriting changes hashes of affected and later commits and removes commit and tag signatures. [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- Prevent recurrence: ignore secret files, load secrets from environment or a manager, use a secret-scanning pre-commit hook and push protection. [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- A valid signature proves the commit was made with a particular key; it identifies the author only if you trust that key. [Signing your work](https://git-scm.com/book/en/v2/Git-Tools-Signing-Your-Work)
- Rewrites by `filter-branch`/`filter-repo` do not update commit messages that cite old hashes, and `refs/original` still holds the old history until removed. [git-filter-branch](https://git-scm.com/docs/git-filter-branch)
- Do not rely on client hooks for security; clients can bypass them with `--no-verify`. [githooks](https://git-scm.com/docs/githooks)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Uncommitted work gone after `reset --hard`, `restore`, `checkout -- <path>` | Critical | Command overwrites the working tree; not in the reflog | Commit or stash first; use `--soft`/`--mixed`; ask before running |
| Untracked files deleted by `git clean -fdx` | Critical | `-x` also removes ignored files (build outputs, local config) | Run `git clean -n` first; avoid `-x` |
| Colleagues' commits missing after a push | Critical | `git push --force` overwrote the remote | `--force-with-lease`, protect shared branches |
| `! [rejected] ... (non-fast-forward)` | Medium | Remote has commits you lack | Fetch and rebase or merge; force only on your own branch with lease |
| Secret found in history | Critical | Secret committed | Rotate, then rewrite history with `git filter-repo`, force-push, notify |
| `warning: in the working copy of 'x', LF will be replaced by CRLF` | Low | Line-ending conversion active | Fix with `.gitattributes`; understand `core.safecrlf` |
| Whole files show as changed | Medium | Mixed line endings, no `.gitattributes` | `* text=auto`, then `git add --renormalize .` |
| `fatal: ... Filename too long` / `unable to create file` on Windows | Medium | Path over 260 characters | `core.longpaths true` (Git for Windows), shorten the clone path |
| Submodule folder empty after clone | Medium | Cloned without `--recurse-submodules` | `git submodule update --init --recursive` |
| `modified: <sub> (new commits)` | Low | Checked-out submodule commit differs from the recorded one | Commit the new pointer or `git submodule update` |
| Ignored file still appears in `git status` | Low | File already tracked | `git rm --cached <file>` |
| Hook does nothing | Medium | Not executable, wrong folder, or `core.hooksPath` set elsewhere | Fix mode/path; check `git config core.hooksPath` |
| Rebased branch brings duplicate commits | Medium | Upstream was rebased | `git rebase --onto <new> <old>` |
| Commit/tag signatures gone after a history rewrite | Low | Rewritten commits are new objects | Re-sign if signatures are required |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `git push --force` | `git push --force-with-lease` (+ `--force-if-includes`) | Fails when the remote has moved |
| `git reset --hard` to "undo" | `git reset --soft`/`--mixed`, or `git revert` for shared commits | Hard discards uncommitted work; reset rewrites shared history |
| `git clean -fdx` without a dry run | `git clean -nd`, then `-fd` | Removes ignored/build files |
| `core.autocrlf` as the team's only line-ending rule | `.gitattributes` in the repo | Attributes are versioned, config is per machine |
| Committing build outputs, `node_modules`, `bin/obj` | `.gitignore` them from the start | Bloat and conflicts; ignoring later does not untrack |
| Large or often-changed binaries in plain Git | Git LFS | Every version stays in every clone |
| Deleting a secret in a new commit | Rotate it, then rewrite history if needed | Old commits still contain it |
| `git filter-branch` | `git filter-repo` | Documented safety and speed problems |
| Rebasing a published branch | Merge, or coordinate and use `--force-with-lease` | Rewrites others' base |
| Relying on `pre-commit` for policy | Server-side hook or CI | `--no-verify` skips it |
| `--no-verify` to get a commit through | Fix the failing hook | Defeats the check |
| `git add -A` blindly | Stage by path and review `git diff --cached` | Avoids committing stray files and secrets |

## Edge cases
- Functional: on case-insensitive file systems two paths differing only in case collide in one working tree; `core.ignoreCase` is set by probing at `init`/`clone`. [git-config](https://git-scm.com/docs/git-config)
- Functional: `git mv` renames in the index but the change still needs a commit. [git-mv](https://git-scm.com/docs/git-mv)
- Functional: `text=auto` does not convert a file that already has CRLF in the repository; `text` (set) normalizes on every check-in. [gitattributes](https://git-scm.com/docs/gitattributes)
- Functional: the `binary` macro unsets `text`, `diff` and `merge`; macros can be set but not unset. [gitattributes](https://git-scm.com/docs/gitattributes)
- Non-functional: submodule state is not carried when switching branches; use `git checkout --recurse-submodules` (Git 2.13+) or `submodule.recurse`. [Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)
- Non-functional: a force push cannot bypass server-side rules; branch protection and `receive.deny*` win. [git-push](https://git-scm.com/docs/git-push)
- Non-functional: only positive refs named on the command line are rewritten by `filter-branch`; use `-- --all` and tag filters for all refs. [git-filter-branch](https://git-scm.com/docs/git-filter-branch)
- Architecture: with `git commit --fixup` + `rebase --autosquash` history can be tidied before sharing; do not do it after sharing. [git-rebase](https://git-scm.com/docs/git-rebase)
- Architecture: path-based `.gitignore` rules belong in the repository; personal rules go in `core.excludesFile` or `.git/info/exclude`. [gitignore](https://git-scm.com/docs/gitignore)
- Security: `pre-push` hooks receive the remote name and URL and the refs on stdin; they can abort a push but are client-side only. [githooks](https://git-scm.com/docs/githooks)

## Verify
- Dry runs before destructive commands: `git clean -n`, `git diff --cached`, `git status`. [git-clean](https://git-scm.com/docs/git-clean)
- `git add --renormalize .` then `git status` shows exactly which files line-ending normalization changes. [gitattributes](https://git-scm.com/docs/gitattributes)
- `git log --show-signature -1` and `git merge --verify-signatures <branch>` check signatures. [Signing your work](https://git-scm.com/book/en/v2/Git-Tools-Signing-Your-Work)
- `git reflog` and `ORIG_HEAD` locate the pre-rewrite state for recovery. [git-reset](https://git-scm.com/docs/git-reset)
- Pre-commit secret scanners (such as gitleaks) and push protection check content before it is shared. [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
- `git push --recurse-submodules=check` verifies submodule commits are published. [Submodules](https://git-scm.com/book/en/v2/Git-Tools-Submodules)

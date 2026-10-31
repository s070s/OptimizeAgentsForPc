# Recovery recipes

| Symptom | Cause | Recovery |
|---|---|---|
| Workflow returns `[null]` / "git could not be run to resolve it" / "Refusing to use ... as an isolation worktree" | worktree created on a stale commit and left `locked` | read the run's `journal.jsonl` first; then `git worktree unlock <p>; git worktree remove --force <p>; rm -rf "<literal path>"; git worktree prune; git branch -D <br>`; relaunch the same item with "update to current main first" in its notes (2026-10-07) |
| Agent says done, branch has no commits, edits sit in its worktree | agent never committed | integrate from the working tree: `git -C <wt> diff -- <files> > p.patch; git apply --check p.patch` then apply/commit; never `git diff main <branch>` (empty) |
| Worktree vanished mid-task | isolated worktrees with no changes are auto-removed | relaunch; commit early in long items |
| Agent "finished" but nothing ran | it backgrounded a long command and ended its turn; subagents get no completion notifications | rerun in the foreground; brief: foreground only, end with clean `git status` |
| Suites hang or a class "is not declared" after a merge | stale cache (new classes arrived) | rebuild caches; if paths moved a lot, delete the cache dir once and rebuild |
| A global class or module is "hidden" / duplicated | orphan worktree copies inside the repo tree are scanned by the engine/LSP | remove the orphan dirs (`git worktree list` vs the folder), add an ignore file for the worktrees dir |
| Branch gone after a failed merge chain | `merge && branch -D` ran the delete anyway | `git fsck --lost-found` (or `--dangling`), find the tip by subject, `git branch <name> <sha>` |
| Stopped workflow, test processes keep spawning | stopping a task kills the wrapper, not its child loop | kill the loop's shell, then the test processes by exact PID until the process list stays empty; rebuild caches; run one sanity test before the next sweep |
| Integrator's tests ran in the main checkout | a `cd` applied to only part of a command | runner refuses the main checkout; every command starts `cd <wt> &&` |
| Workflow killed by a usage limit | agents errored mid-run | `Workflow({scriptPath, resumeFromRunId})` replays finished agents from cache; errored agents' verdicts are unverified |
| Need a stuck item's reviews | results live in the run journal | parse `{"type":"result"}` lines of `journal.jsonl` (count result lines to poll; there is no label field: a wait loop keyed on one spun 40 min); workflow output is `{..., result:[...]}` -> `json.load(f)['result']` |
| Held, approved, unmerged work at a stop | time ran out | push nothing; park on `wip/<id>`, record tip SHA and "rebase on main, rerun NEW tests, merge" in the RESUME line |
| Shared checkout with sibling sessions | another session's edits in your tree | stage explicit paths only; never `git add -A`, stash everything, or revert files you did not touch; run `git status` yourself before any commit or "nothing to commit" claim |

# Integrator protocol (one approved item)

Inputs: branch `<br>`, worktree `<wt>`, main checkout `<MAIN>`, implementer's tests-to-rerun list, adapter (cache rebuild, test discovery, modes), gate adapter (test command, verdict rule).

1. `cd <wt> && git status --short` must be empty, else report `failed`.
2. `git rebase main`. On conflicts:
   - read both sides: `git diff --diff-filter=U`, `git log main -5 -- <file>` for the other side's intent;
   - keep BOTH intents; if both implement the same behaviour (two sounds for one event, two registrations), keep one and remove the other with its tests and docs, and say so;
   - docs: keep both paragraphs, renumber duplicate section numbers, fix references; counts are re-derived once at the end;
   - test expectations (child order, row counts, class lists): merge so both additions are present;
   - generated or binary files (translation binaries, lockfiles, import caches): take either side, then regenerate with the project's tool and verify both sides' keys are present;
   - genuine design collision you cannot judge: `git rebase --abort`, return `needs_owner` with the question.
3. Rebuild caches in `<wt>` (adapter command). Tolerated exit codes per adapter.
4. Choose tests:
   - NEW = tests added by the branch: `git diff --name-only --diff-filter=A main...HEAD -- <test dirs>` -> every mode;
   - TOUCHED = tests that mention any changed source file's basename or class/module name: `git diff --name-only main...HEAD -- <src dirs>`, then `rg -uu -l -F -e <basename> -e <class or module name> <test dirs>` -> strict/debug mode (or the default mode if the project has one);
   - plus the implementer's list.
   Run them with the parallel runner pointed at `<wt>`; judge each with the verdict rule.
5. Red test: rerun alone once. Green -> record as a load flake (suite + mode). Red again -> `git worktree add --detach <tmp>/base-<ID> main`, rebuild caches there, run it: red on main = pre-existing (record, do not fix), green on main = regression of this branch (fix at the root in a new commit, rerun the failing and NEW tests). Remove the base worktree. Never weaken an assertion, add a sleep or skip a check to get green.
6. Run `"{{agents:skills-dir}}/worktree-item-pipeline/scripts/merge_item.sh" <br>` with `MAIN=<MAIN>` set. {{agents:posix-script}} Its exit code:
   - 0 `MERGED <tip>` -> step 7;
   - 12 `MAIN_MOVED` -> `git rebase main` again (conflicts as in 2), rebuild caches, rerun NEW tests plus any test mentioning a file the new main commits changed (`git diff --name-only <old-main>..main`), retry;
   - 11 `MISSING_REF <name>` / `MERGE_BASE_FAILED` -> the branch or base does not exist (typo, deleted, wrong `BASE`): do not rebase or retry; report `failed` with the printed line;
   - 10 -> read the printed git error; MERGE_RACE = the merge commit is on main but main had moved: do not retry, report needs_owner with the printed line;
   - 14 `LOCK_TIMEOUT` -> the merge lock stayed held (the line names its holder): check that holder, wait, retry; never delete the lock by hand while its pid lives;
   - 13 -> merged, but a machine-local hunk did not re-apply (the file was reset to the committed version): continue with step 7 and report the printed patch path so the owner can restore it.
   Never merge another way; never push; never stage machine-local files.
7. Verify `git -C <MAIN> log --oneline -1` is the reported tip, then: `git -C <MAIN> worktree remove <wt>` (without `--force`: a refusal means uncommitted files are left; report them instead of discarding); `git -C <MAIN> worktree prune`; `git -C <MAIN> branch -d <br>` (lowercase `-d` refuses unmerged branches: that is the safety net).
8. Report (keep it compact; details stay in the run journal):

```json
{"merged": true, "status": "merged|needs_owner|failed", "main_tip": "abc1234",
 "conflicts_resolved": ["file: how both intents were kept"], "flakes": ["suite [mode]: green alone"],
 "preexisting_failures": ["suite: also red on main"], "regressions_fixed": ["sha: what"],
 "tests_run": 42, "summary": "<= 600 chars for the ledger"}
```

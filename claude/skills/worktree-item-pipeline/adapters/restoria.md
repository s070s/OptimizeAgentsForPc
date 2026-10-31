# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Repos, branches, worktree command, node_modules, max helpers, commit trailer: profile "Workspace and repos", "Git policy", "Worktrees and parallel helpers".
- Merge style **no-ff** (`MERGE_STYLE=no-ff`): history uses `Merge feat/p<plan>-<id>: <summary> (plan NN)`. merge_item.sh still requires the branch to contain `main` first (rebase or `git merge main` INTO the feature branch, retest, then merge), so a merge commit never hides an untested combination. Never rebase or force-push `main`.
- Bootstrap a worktree: `git merge --ff-only main`, then node_modules by robocopy copy (to build/run) or junction (quick chain only) exactly as the profile says. **Agents never run `npm install` / `npm ci`**: if `package.json`/lock changed, stop and give the Owner the one `cd` command (profile "Forbidden"). Set `TEMP`/`TMP` to `C:\Users\GS\restoria-tmp-<id>\`.
- Tests: NEW = added `*.test.ts`; TOUCHED = tests importing a changed module; item gate = the profile's quick chain (junction) or check chain (copy); integrate gate = full check chain; before any push of `main`: e2e `--runs 2`. Parallel runner: `par_run.sh <wt> 3 <out> 'npx tsx --test {}' <files>` with `VERDICT_ERROR_RE='^not ok '`.
- Machine-local files: none tracked (`LOCAL_FILES=""`).
- Hot spots (serialize): `content/*.json` schemas, `src/lib/content*.ts`, `scripts/build-client.mjs`, `next.config.ts`, `package.json` / `package-lock.json` (lock changes go to the Owner, never hand-merged), the docs CLAUDE.md "Keep the docs up to date" names.
- Brief must include the profile's "Forbidden" list verbatim and "update the affected docs in the same change".
- For a one-off split of a job into helpers merged in a fixed order, the profile's own flow is the parallel-helpers skill.

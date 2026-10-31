# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Commands: the profile's **check chain**, **quick chain** and **end-to-end** lines ("Checks"). Judge each step with `verdict.sh`; unit tests (`npm test` = node test runner) also need `-p '^# fail 0$'` (a glob matching no file can still exit 0) and `-e '^not ok |Error \[ERR_|UnhandledPromiseRejection'`; build errors: `Failed to compile|Type error`.
- e2e: `node scripts/e2e-editor.mjs --runs 2` before **every** push of Restoria `main` (Owner standing rule); CI's own e2e job runs once.
- No `npm install` / `npm ci` by agents (profile "Forbidden"); worktrees get node_modules by robocopy copy (to build) or junction (quick chain only). Never run two builds in one checkout, nor a build where a dev server or the editor runs.
- CI: `s070s/Restoria`. Find the run for the pushed SHA with one call (`gh api "repos/s070s/Restoria/actions/runs?head_sha=<sha>"`), then watch it once: `gh run watch <id> --exit-status`; never poll (profile "CI"), so prefer this over `ci_watch.sh` here. Known flake: rerun failed jobs once. `CI_SUMMARY_RE='# (pass|fail) [0-9]+'`.
- Push itself follows the gated-ship skill; dr-karafotias `main` is a production deploy (visual-safe-deploy skill).
- Never run `gh auth token`.

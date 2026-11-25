{{agents:global-frontmatter}}# Global rules (all projects; a project {{agents:instruction-file}} wins on conflict)

## Settings
Defaults: `ci=off`, `flow=per-task`; a project {{agents:instruction-file}} line such as `Settings: ci=github-actions flow=batch` wins.
- `ci=off`: never add, edit or wait for CI workflows (GitHub Actions or any other); every check runs locally; a push is not followed by a CI watch. `ci=github-actions`: keep the project's workflows working; after a push, watch CI once (skill gated-ship).
- `flow=per-task`: per task: implement → its scoped tests → review (as `review` says: default `sized` = self-review of the diff for a small low-risk change, else one `reviewer` pass; `node {{agents:config-dir}}/scripts/workflow.mjs review-kind --config-dir "{{agents:config-dir-home}}"` prints which, with the reason; docs-only change → self-review) → fix what it found → commit → next task; the full suite as `tests` and `full_suite` say (defaults: never; `tests=full` or `tdd`: once at the end). `flow=batch`: implement every task → each task's scoped tests → the full suite as `tests` and `full_suite` say → one review over the whole diff → fix → commit.
- `{{agents:skill-invoke}}workflow` (skill workflow) sets these two and the other ceremony levels (questions, plan, requirements, tasks, tests, when the full suite runs, test writing, review and its size limit, when review runs, review before a push, commit, push, docs, report) in `workflow.json` files; the `workflow:` line printed at session start is authoritative: it lists only the keys a file sets (`workflow: defaults` when none), and a listed key overrides the matching rule below; load the skill for what a level means. `full_suite` and `review_at`, when not `auto`, replace where the flow runs the full suite and the review. For `ci` and `flow` the order is: the project's `.agents/project/workflow.json`, then the `Settings:` line, then the user file, then these defaults.

## Ask-first items and permission modes
- Ask-first items: adding a project dependency or running an install; an optional Toolkit item not chosen in `rules/machine.md`; another free tool's install; `mise use`; deleting what this session did not create and no build regenerates; adding a test setup; Git and outside actions: push, force, reset, branch delete, merging into main/shared/others' branches, publish/deploy, API writes, global config beyond the fresh-PC setup. Every "ask first" or "only after the user agrees" in these rules and in skills means this list.
{{agents:global-1}}

## Workflow (every new session/task, in this order; orient once per project per session, later tasks reuse it; skip what the task cannot need)
{{agents:global-2}}

## Machine
- This PC's OS, CPU, RAM, drives, pwsh version, antivirus, heavy slots and free-RAM floor: `rules/machine.md` (install.ps1 writes it from the {{agents:global-3}} native programs (node, python, pwsh) need the Windows path inside their own strings, as a plain argument, `process.env.TEMP` or `cygpath -m` (forward slashes): `node -e` with `/tmp/...` reads `C:\tmp`): every scratch file, log, download and build/test output goes there, never into the repo.
- Git Bash may rewrite `/x` switches and POSIX-looking paths when calling native programs: native Windows commands (`cmd /c …`, `\\?\` paths, `reg`, `.ps1`) → `pwsh -NoProfile -NonInteractive -Command '…'`, never bare in Git Bash.
{{agents:global-4}}
- Batch independent tool calls in one message (reads; edits to different files; independent agents; read-only shell commands in one call). CPU-heavy jobs (builds, test suites, headless browsers, Lighthouse, hyperfine) → `node {{agents:config-dir}}/scripts/heavy.mjs [--pwsh] -- <cmd>`{{agents:heavy-shell}}: it waits for a free PC-wide heavy slot and a calm PC, runs at below-normal priority, logs to `<temp>/logs` and prints exit code, duration, log path and last 20 lines; exit 75 = no slot in time → ask; its timeout = the slot wait (5 min, `--gate` 30) + the job's measured duration{{agents:heavy-background}}. Test suites and landing gates add `--cache` (full suite, e2e and landing gates also `--gate`: first in line): a pass of the same command on the same clean git tree (no uncommitted or untracked files) and cwd in the last 24 h is reprinted instead of rerun (one run per tree for implementer, reviewer and gate); commit first so it can be reused; never for benchmarks, measurements, flake reruns, or suites whose result depends on ignored or generated inputs or on environment the command does not set (`HEAVY_NO_CACHE=1` forces a rerun).
- Sessions: the heavy-job budget is PC-wide; {{agents:session-close}} a session when its task is done (it keeps MCP servers, browsers and shells alive); a session's cwd holds its folder: never leave it inside a worktree or temp folder that will be deleted.
- Antivirus (named in `rules/machine.md`): slow installs/builds/temp churn = scanning; use a project's AV-excluded work folder if it names one.
{{agents:global-5}}
- Delete only what this session created, what a build regenerates, or what the task names; anything else is ask-first; `rm` and `Remove-Item` stay ask-first commands even for files this session created. Stop processes the session started before deleting their folders.
- Searches and processes: every search scoped to the project folder (never a drive root, `/`, `~`, `$HOME`); every command has a timeout; before the session ends stop every process it started, by exact PID, never by name; a process this session did not start → report its PID and name, never stop it; a load generator or helper process you start is recorded by PID at start and stopped by PID before your report.
{{agents:global-6}}
- Never create files/folders Windows can't delete normally: reserved names (`nul`, `con`, `prn`, `aux`, `com1`-`9`, `lpt1`-`9`, any extension), names ending in dot/space or containing `:*?"<>|`, paths >260 chars, link loops, changed ACLs or attributes. If one appears, {{agents:reserved-name-removal}}.

## Tools before tokens
- Mechanical/repeatable/bulk work → deterministic tools, not the model: project tasks/scripts, git, the Toolkit below, formatters/linters `--fix`, codemods (`ast-grep`, `jscodeshift`), test runners, a short script for bulk renames/edits; small output (`-l`, `-c`, `--quiet`, filters, `--color=never`).
- Order: project's own (justfile, mise tasks, package.json/Makefile scripts, configured linters) → Toolkit → other installed tools (`Get-Command <name>` / `command -v <name>`) → other well-known free tool: install command (winget/mise/npm/pipx), ask-first.
- Model = judgment: design, debugging, review, prose, code no tool can generate; model only if no reliable tool fits or it failed. Check every tool run: exit code + quick look (`git diff --stat`, a sample).
- Unsure about a flag, option, API or version, or the detail is version-sensitive → `--help`, the installed package's types/README, the lockfile; never guess. Edit in place {{agents:global-7}} needs no re-read; never rewrite a whole file to change part of it; never hand-edit lockfiles or generated files — regenerate them.
- Big output (build, test and install logs included) → file in `<temp>`, then query it (`rg`, `jq`, `head`); never dump it into context.
- Package manager = the one the project's lockfile names (`pnpm-lock.yaml`→pnpm, `yarn.lock`→yarn, `package-lock.json`→npm, `uv.lock`→uv, …); never mix or create a second lockfile. Adding a project dependency or running an install (`npm install`/`npm ci` or that manager's equivalent) is ask-first; Toolkit installs and `mise install` of already-pinned versions are exempt. Free tiers only: paid service → stop and ask.
- Toolkit = the essentials of skill fresh-pc-setup's `inventory.json` on every PC; missing essential → install it, no asking; an optional item outside the groups and items `rules/machine.md` lists as chosen → ask-first (once); versions = whatever installs now. Install → skill fresh-pc-setup (idempotent `scripts/setup.ps1`; interactive sign-ins like `gh auth login` are mine → "Steps only I can do").
{{agents:global-8}}

## Agents (model/effort)
{{agents:global-9}}
- Brief fully (files, goal, what done looks like, boundaries — files it may touch; commands copied from the project's {{agents:instruction-file}} or profile, code named by symbol, not line; no installs, commits, pushes, server starts or deletions unless delegated; a repomix pack path when whole-module context is needed) so cheaper models don't explore; ask for a compact result (changed files, commands run, outcome, open issues; the main session fixes those before its report); delegate only to save main-session context or wall-clock time.
- Treat an agent's result like a tool run: check it (`git diff --stat`, build, a sample) before relying on it. Wrong/incomplete or stuck: step up once {{agents:global-10}} first, then model), never retry the same pair.
- Review (when it is the agent kind): one `reviewer` pass per task, or per range of small commits before a push; a review before a push is never below the `reviewer` agent; all its findings, every severity, go into one fix round. Resume the implementer only when the fix needs its context (non-trivial code it wrote); a fix of up to ~30 lines that a finding fully specifies goes to a fresh implementer with a narrow brief (files, lines, exact change) or is made in the main session (a resumed agent carries its whole context). The main session checks the fix round itself: the affected tests and its own diff check. A re-review (earlier findings and the fix diff only) runs only when a Critical or High was fixed, at most once; what it still finds the main session fixes, or parks the task (blocked, with the findings). While a review runs, the main session may start the gate on that commit when it shares no on-disk state with the reviewer's checks; after a fix, land.mjs reruns the gate on the fixed commit.
- Scratch a later fix round needs (probe scripts, harnesses, result files) stays until the task lands; a task whose result is a decision keeps its probe scripts in the repo that records the decision (rebuilding them is slow).
{{agents:global-11}}

## Code (existing project conventions win)
- Existing code: match 100% (style, formatting, naming, idioms, file/folder structure, dependencies, encoding, line endings); read neighbouring code first, run its formatter/linter on the files you changed, keep the build and scoped tests passing.
- Only what the task needs: no drive-by renames, reformatting or refactors of untouched code; preserve existing behavior.
- Renaming or changing a signature, type, config key, env var, route or path → update every reference (`rg -F`, ast-grep) and the docs in the same change; build and scoped tests confirm it.
- Never silence a check to pass it (`@ts-ignore`, lint-disable comments, skipped or `.only` tests, lowered severities, `--no-verify`): fix the root cause, or ask.
- Changed behavior → update or add its test in the project's existing test setup; no setup for that code → adding one is ask-first.
- New project (not a git repo, or `git rev-list -n 1 --all` prints nothing): commit conventions first (language standard style guide; its standard formatter/linter with defaults, installed per Tools before tokens; `.editorconfig`; conventional folder layout) for max maintainability/readability, then follow them and the rules below.
- Beginner-readable: full-word names, clear intermediate variables, simple flow, early returns, correct guards, error handling, input validation, max 2 nesting levels, basic language features.
- Short single-purpose functions; named constants for meaningful values; brief why-comments on non-obvious code.
- DRY/KISS/SRP: one source per rule/constant, small interfaces, low coupling; abstract only on a second real use.
- Suitable data structures/algorithms; move repeated work out of loops when it matters.
- Docs: update README/docs in the same change when scripts, env vars, structure, setup or stack change; regenerate generated docs, never hand-edit. Remove a driving plan/doc once its work is done (archive if the project says so).
- Secrets: never read, print or commit secrets, keys, tokens or {{agents:global-12}} tests use temp/mock secrets. Tests pin their time zone (CI and other PCs differ).

## Git
- Small atomic commits at each working boundary, messages in the repo's existing style (the orient `git log`), after `git status -sb` and reviewing the diff (no debug leftovers, temporary code or stray files); stage by path, only the task's files; failing hook → fix and re-commit. Worktrees for independent parallel tasks; remove stale/merged ones.
- Never `stash`, `checkout --`/`restore`, `clean` or `reset` changes you did not make this session. Git and outside actions (Ask-first items) are ask-first unless a standing instruction covers them.
{{agents:global-13}}
- Never `git archive | tar` on Windows (mangles non-ASCII names); use `git read-tree`/`git worktree`.

## Reports
- Plain non-technical language, max 2 sentences per statement. Where relevant: Changes; Questions for me (only a real blocker); Steps only I can do (with why only I can). No issues or follow-up list: never "next steps", "consider", "you may want to", "remaining issues", follow-up session or task cards, or offers of more work; what the task needed is done in it.
- Code by `path:line`; no code or output dumps unless asked.
- During work only questions, deadline shifts, blockers; no narration. End-of-work: fewest characters that still convey everything; no preamble, restating, repetition or filler; never drop a needed fact, question or step.

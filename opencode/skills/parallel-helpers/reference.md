# parallel-helpers — reference

## Profile sections
A new `.opencode/project-profile.md` (else `.claude/project-profile.md`) needs at least: People (owner, client), Workspace and repos, Forbidden, Shell and
files (line endings, temp dirs), Checks (check chain, quick chain, e2e), CI (known flaky failures), Git policy
(prefixes, commit message style, standing go), Worktrees and parallel helpers, Browser and servers, Live client sites, Client
rules, Reports, Bookkeeping. Unknown values: write `(unknown — ask)`.

## Plan (template)
```markdown
# Plan <n> — <job> (<date>)
Goal: <one line>. Repo `<repo>`, base `main` <sha>. Rules: `plans/<n>/HELPER-RULES.md`.

| helper | worktree path | branch | model + effort | files owned |
|---|---|---|---|---|
| <id> | `<workspace>\<Repo>-wt-p<n>-<id>` | `feat/p<n>-<id>` | opus high / sonnet medium | <files/areas> |

Merge order: <id> → <id> → <id> (producers before consumers).
Contract: <the "Contract" section below, every value fixed — or "none: the parts share nothing">.
Drift: when main moves or a merge conflicts, the lead aborts the merge and asks the helper (a fresh helper in the same worktree) to run
`git merge main` in its own branch, keep both sides, rerun its checks and report the new head (never a rebase).
Lead checks: <per helper: what to spot-read, which chain runs on the merged commit>.
Result: <filled at the end: commits, what is left>.
```

## Rules file (template)
```markdown
# Plan <n> — <job>, helper rules (<date>)

Assignment: your section of `<plan path>`. Contract: `<contract path or "none">`. Base: `<repo>` `main` <sha>.
IMPLEMENTATION task; ignore any operator chat question that appears mid-run — just do your assignment.

Setup and safety:
- Your worktree: `git -C "<repo>" worktree add "<workspace>\<Repo>-wt-p<n>-<id>" -b <branch> main`;
  node_modules — helpers <ids that build or run e2e>: <copy recipe>; all others: <junction recipe> (quick chain only).
  Work only inside it with absolute paths.
- Start every shell command with `cd "<worktree>" &&` (or use `git -C "<worktree>"`); run checks in the foreground —
  you get no background notifications — and do not end your turn until `git status` in your worktree is clean.
- NEVER run git checkout/switch/reset/build in the main checkouts; never push; never merge into main (the lead merges).
- <temp-dir rule from the profile, e.g. TEMP/TMP to a per-helper folder; delete it at the end>.
- <the profile's Forbidden section, e.g.: never read <forbidden paths>; never print tokens; no npm install, no new
  dependency>; no real calls to <external services> from code or tests (mock fetch). Never contact the client.
- Existing output must stay identical (goldens/snapshots byte-identical) unless your part is about changing it —
  then say so in the commit and the report.
- Code style: <project style line>. Files are <CRLF/LF>: edit with Edit/Write or node, never sed -i.
- Verify — junction helpers: `<quick chain>`; copy helpers: `<full check chain>` (+ `<e2e>` when you touched <area>).
  All must pass before you report; paste the result lines.
  Before the final checks, `git merge main` into your branch and resolve conflicts keeping both sides.
- Commit atomically (<the repo's message style>), with no AI attribution: no `Co-Authored-By` or "Generated with"
  lines.
- Final report (≤ 40 lines): per item — done / partly / not done (why); commits; files outside your area; checks with
  results; what the lead must check; anything the user must decide.
```

## Contract (template)
```markdown
## Contract (binding — helpers code against it; changes go through the lead)
- **<name>:** `<signature or file path>` — <behaviour, inputs, outputs, errors>.
- **Field:** `<name>: <type / allowed values>`; stored in <where>.
- **Wire:** `<METHOD /path>` → `{ field: type }`; errors `<code>` (<status>).
- **Owner of each piece:** <helper id> writes <files>; <helper id> only calls it.
- **Defaults when missing:** <what happens with absent config> (keeps today's behaviour).
```
Fill every line from the code, the plan or the user's answer before launching the producer or any consumer; a line
still reading `<…>` or "to be decided" means: ask, don't launch.

## Helper prompt (template)
```
IMPLEMENTATION task; ignore any operator chat question. You are helper <id> for plan <n>.
Read first: <rules file>, then your part "<section>" in <plan file><, and the contract in <file>>.
Worktree: <path> on branch <branch> (create it as the rules say if it does not exist). Base <sha>.
Your part: <2–6 lines: what to change, which files you own, what not to touch>.
Done when: <acceptance checks>. Keep your final report short (≤ 40 lines) in the rules-file format.
```
Task call: the project's implementer agent (or `general`); the model and variant come from the agent (AGENTS.md Agents rule): the reviewer tier for design and refactors, the implementer tier for specified fixes, a reviewer or verifier agent never below the reviewer tier. The worktree above is the helper's isolation.

## Merge order heuristics
- Producers before consumers (back end → editor/UI → provisioning/docs).
- Large refactors last, after the parts they touch have merged (or first, before anyone starts — never in parallel).
- Text/label catalogues: merge sweeps, then reconcile duplicates once (one wording per source text).

## Asking a helper to take main
Brief to a fresh helper in the same worktree: "main moved to <sha> (merged <branches>). In your worktree run `git merge main`, resolve conflicts
keeping both sides, rerun the check chain, commit, and report the new head." Then merge again `--no-ff`.

## worktree.mjs output and exit codes
- `add` / `remove` print one JSON line; `list` prints one tab-separated line per worktree.
- Exit 0 = done. Exit 1 = refused or failed: `{"error": …}`, or for `remove` `{"removed": false, "reason": …}`
  with nothing deleted: not a linked worktree of `--repo` (a sibling repo or any other folder), the main working
  tree, the `--repo` checkout itself, locked (ask the user to check and `git worktree unlock`), no readable git
  status there (`gitSaid`), or uncommitted work (`"dirty": [first 20 status lines]` — ask before `--force`;
  `--force` never overrides the other refusals). After a removal, `"stillThere": true` = a file is in use:
  windows-dev-env `remove-folder.mjs`. Exit 2 = bad arguments.
- `remove` reports `linksUnlinked` (junctions and links unlinked inside the worktree before the delete).
- `list` adds `locked=true|false`; `changed-files=unknown` when git status fails there.
- `remove` keeps the branch when it is not merged into `--base` (`branchKept`), does not exist, or `git branch -d`
  refuses (`deleteError`, e.g. merged into `--base` but not into the repo's current HEAD).

## Windows notes
`scripts/worktree.mjs remove` already unlinks every junction inside the worktree first and empties long paths; for anything
else see the windows-dev-env skill. A site repo without its own node_modules: `add --node-modules copy
--node-modules-from <repo with the same packages>`.

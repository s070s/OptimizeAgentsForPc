# Engineering skills index (built 2026-10-10 from the CyberJank sessions)

User-level engineering skills, project-agnostic (the table below lists them; other skill folders here are not part of this index). Each has `SKILL.md` (generic), `adapters/cyberjank.md` + `adapters/restoria.md` (example web/CMS adapter), `evals/evals.json`, and scripts/references where useful. Project facts are discovered from `adapters/<repo-folder-name>.md`, then the repo's {{agents:project-profile}}, then at run time. Test commands and the verdict rule live once, in `gate-and-ci-verdict/adapters/`; other skills point there.

| Skill | Triggers on | Prevents (evidence) | Adapter needs |
|---|---|---|---|
| program-ledger | multi-session programs; "resume", "progress?", "stop at a clean boundary", hand-off | trusting stale snapshots; lost state across compactions/accounts; asking delegated forks; guessed ledger clocks (drift 3.5-4 h, 2026-10-07); board undercounts (140 vs 43, 2026-09-08) | plans dir, ID scheme, spec locator, board count command, timezone |
| usage-pacing-and-stable-stop | before any agent batch; budgets/deadlines; "stop for now", "wrap up" | burning the owner's day-job usage (hard stop 2026-10-07); half-landed work at limits; self-scheduled resumes; unverified CI at stop | gates, stop rules, wrap-up wording, item/CI durations, CPU size |
| worktree-item-pipeline | parallel items in worktrees, review, merge as approved; colliding branches; broken worktrees | stale-start worktrees; semantic conflicts after merge (APX-I10/I11, 2026-10-07); tests in the main checkout; branches lost to chained deletion; agents ending with 38 uncommitted files | main checkout, merge style, bootstrap/cache rebuild, test discovery, hot spots, local files |
| audit-swarm-to-fix-batches | "find everything wrong", pre-release audits, triaging many findings | acting on raw auditor output; dead verifiers counted as refutations; batches sharing files; no second audit (360 -> 249 rows, 2026-10-07) | domains, lenses, baseline commands, registry location, later packages |
| flake-triage | intermittent/CI-only/load-only failures; "just add retries / raise the timeout" | "passed on rerun" fixes; hangs treated as slowness; Linux-only order bugs (BC-41, 2026-09-29); real bugs hidden as 1-in-6 flakes (2026-08-17) | load injector, waits/pins, isolation rules |
| wired-one-end-hunter | green tests but nothing happens; dead signals/keys/data; arming dormant systems | the dominant defect class (179/180 effects unread; 47/153 signals unconnected); tests that call the consumer directly; printers and phantom ids when arming | channel types, scan presets, existing auditors/allowlists |
| gate-and-ci-verdict | before claiming green/verified; red or suspiciously fast CI; editing runners/CI | exit-code-only verdicts; stale `gh run list` rows; CI loops aborted by `bash -e` (6 min red runs, 2026-09-28); docs claiming "verified" over 12 red days (2026-09-21) | test commands, error markers, modes, CI repo/summary regex |
| licensed-asset-sourcing | replacing placeholders with third-party art/audio/fonts/photos; itch/Drive/Freesound | wrong licenses; downloads without approval; credentials typed by the agent; native Save dialogs; HTML interstitials saved as assets | license policy, standards, staging/target folders, manifest |
| windows-agent-traps | any scripted edit/shell/process work on Windows | heredoc backslash collapse (2026-09-03); CRLF no-op edits; cp1252 mojibake; Grep blind in `.claude/`; kill-by-name; fake exit codes | optional: executables, LF/CRLF files, machine-local files |
| workflow | `/workflow`; show or change how many questions, plans, tests, reviews, commits and pushes the agent does | one fixed ceremony level for every task; a setting that differs between user and project files going unnoticed (no adapters/evals) | none (settings files: user `workflow.json`, project `.agents/project/workflow.json`) |

Related skills from the parallel Restoria session (installed 2026-10-09, cross-linked, not edited): parallel-helpers (vs worktree-item-pipeline), session-closeout (vs usage-pacing-and-stable-stop), gated-ship (vs gate-and-ci-verdict), windows-dev-env (vs windows-agent-traps), owner-report (status wording for non-technical readers), client-content-guard, visual-safe-deploy, web-quality-audit.

## Changelog: what each skill supersedes

Applied 2026-10-10 at the owner's request: the 7 "whole" files were deleted and the "part" files trimmed to a "See skill X" line; CyberJank-only facts moved into the skills' `adapters/cyberjank.md` first; every removed text is verbatim in `memory\archive\superseded-memories-2026-10-10.txt`.

Memory dir = `{{agents:config-dir}}/projects/<project-folder-slug>/memory/`{{agents:skills-index-1}}. Keep a one-line pointer where a program prompt cites the file name (master prompt step 0.2).

| Skill | Supersedes (whole) | Supersedes (part) |
|---|---|---|
| program-ledger | - | `project_cyberjank_program_state.md` (resume order, where state lives), `feedback_owner_request_phrasings.md` (generic phrases), `user_cyberjank_owner.md` (hand-off block rule), `feedback_board_and_docs_truth.md` (re-derive counts, prose-only work) |
| usage-pacing-and-stable-stop | `feedback_weekly_usage_reserved_for_work.md` | `feedback_big_programs_ask_recommended_first_and_pace_usage.md` (pacing, stable stop, wrap-up, background-task reporting) |
| worktree-item-pipeline | `reference_cyberjank_workflow_machinery.md` | `feedback_commit_message_conventions.md` (shared-checkout staging), `reference_cyberjank_godot_mcp_pro.md` (project.godot hunk at merge) |
| audit-swarm-to-fix-batches | - | `project_cyberjank_critical_high_audit_2026-09-24.md` (method), `feedback_board_and_docs_truth.md` (subagent findings are data) |
| flake-triage | `feedback_diraccess_order_is_platform_dependent.md`, `feedback_tests_that_depend_on_the_bug.md` | `reference_cyberjank_headless_tests.md` (flake know-how), `reference_cyberjank_debugging_catalog_map.md` ("method not in the docs"), `feedback_los_self_occlusion.md` (why it reads as flaky) |
| wired-one-end-hunter | `feedback_arming_dead_systems_checklist.md` | keep `project_cyberjank_enemy_hacking.md`, `project_cyberjank_interactables.md`, `project_cyberjank_identity_loadout_2026-09-04.md` as worked examples |
| gate-and-ci-verdict | - | `reference_cyberjank_headless_tests.md` (verdict + CI traps), `reference_cyberjank_windows_traps.md` (gh api bullet), `project_cyberjank_gd_skills_merge_2026-09-28.md` (inverted-verdict trap) |
| licensed-asset-sourcing | - | `project_cyberjank_program_state.md` (CC0 owner decisions); `~/.claude/plans/cyberjank-f7-sourcing.md` stays as the CyberJank research record |
| windows-agent-traps | `reference_cyberjank_windows_traps.md`, `feedback_gitignored_dirs_need_plain_grep.md` | - |

Repo docs stay authoritative for CyberJank specifics and are referenced by the adapters, not copied: `docs/engineering_debugging.md` (section 1.14, BC catalog, section 7), `docs/engineering_things-to-avoid.md`, `docs/project_setup.md` (gate G1-G6). gd-test-flakiness remains the CJ_STALL recipe skill; flake-triage calls it.

## Evaluation (2026-10-10)

24 scenarios (`<skill>/evals/evals.json`, at least one non-CyberJank per skill), each run by a fresh Sonnet subagent that could read only that skill's folder; graded by an independent Opus grader against 99 assertions.

| Run | Passed |
|---|---|
| Baseline, no skills | 44/99 (44%) |
| With skills, iteration 1 | 95/99 (96%) |
| Iteration 2 (4 skills fixed and rerun) | 48/50 on the rerun skills |
| Iteration 3 (program-ledger setup scenario) | 6/6 |

Fixes made from the evals: stop time is not a spend-freely signal; land units only through rebase + tests, push only when authorized; PAUSED instead of offering "one small item"; reviewers re-run tests; setup message states the ledger/resume rules; JSON `\uXXXX` escapes; `git worktree remove` without `--force`; read existing tests before hunting one-ended wiring.

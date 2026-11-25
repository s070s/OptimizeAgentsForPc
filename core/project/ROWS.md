# Cutting tasks and row fields

Read by the skills `project-task-list`, `project-tasks` and `task-decompose`; the commands are in `README.md`.

## Cutting tasks
The one rule for the size of a task (skills `project-task-list`, `project-tasks` and `task-decompose` point here): a task is one reviewable change that a fresh agent can do from its file alone and that leaves the build and tests green. Too big for that (several components, open design choices, more than about a day) → split it with `split` (skill `task-decompose`). Order by real dependencies only: a task never depends on a later-ordered one, and `check` reports a cycle or such a dependency. Every owner-only step (sign-in, device test, approval, purchase) is its own `blocked_owner` task.

## Row fields
The one list of what a row (`import`, `split`) may hold; `id`, `title` and `objective` are required. A key outside this list is refused (nothing is written), because it would otherwise be dropped silently.
- Tracking: `order`, `status`, `depends_on`, `owner_required`, `human` (`reason`, `action_required`, `resume_condition`), `blocked_by`, `resume_note`, `base_commit`, `branch`, `created_at`, `completed_at`, `done_date`, `done_commit`. `split` sets `parent_id` itself.
- Requirements: `fr` and `br` (texts, which get task-local IDs `FR-L001`, `BR-L001` that `coverage` ignores, or `{id, description}` to keep the IDs of `REQUIREMENTS.md`), `nfr` (`id`, `category`, `description`, `target`, `verification_method`).
- Acceptance: `ac` (`description`, `verification_method`, `requirement_ids` naming the task's own requirement IDs; cite a guarded `EC-###` in the description), or `done_when` and `verify` for one criterion.
- Context: `files` (`path`, `purpose`), `components`, `commands` (`command`, `purpose`, `required`), `guidance`, `in_scope`, `out_of_scope`, `technical`, `additional`, `background`, `stack`, `runtime_versions`, `target_projects`, `source_type`, `source_ref`.
- Constraints: `allow_new_dependencies`, `allowed_packages`, `forbidden_packages`, `restricted_paths`, `allow_deletion`.

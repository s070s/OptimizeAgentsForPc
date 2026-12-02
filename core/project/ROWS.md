# Cutting tasks and row fields

Read by the skills `project-task-list`, `project-tasks` and `task-decompose`; the commands are in `README.md`.

## Cutting tasks
The one set of task rules (skills `project-task-list`, `project-tasks` and `task-decompose`, the workflow `tasks` levels and the global rules point here). They hold for every coding task: a task file, a subtask, an item of a session's task list and an agent's brief.
1. **Atomic scope**: one clearly defined job, said in one sentence with no "and"; a fresh agent can do it from its file or brief alone.
2. **Size limit**: at most about 300 changed lines (aim for 100 to 300); a subtask for a cheaper model about 150. Bigger, several components or open design choices → split it with `split` (skill `task-decompose`).
3. **Independent testing**: its result is checkable on its own, without a later task, and it leaves the build and tests green.
4. **No assumptions**: a missing or ambiguous requirement is never guessed or filled with invented behaviour.
5. **Clarification first**: such a gap is a specific question to the owner before implementation, as the workflow `clarify` level allows (`normal` and `thorough` ask; `blockers` asks when no safe default exists; `off` decides and names the choice in the report). A gap that waits for the owner keeps the task unstarted (`blocked_owner`).
6. **Scope control**: no unrelated changes, refactoring or extra functionality; `out_of_scope` names what is left out where the line is not obvious.
7. **Explicit completion criteria**: every task has its expected behaviour and acceptance criteria, each with how it is checked (rows: `ac` with `verification_method`, or `done_when` and `verify`; a row without either gets only its objective as a criterion, which is not enough).

Order by real dependencies only: a task never depends on a later-ordered one, and `check` reports a cycle or such a dependency. Every owner-only step (sign-in, device test, approval, purchase) is its own `blocked_owner` task.

## Row fields
The one list of what a row (`import`, `split`) may hold; `id`, `title` and `objective` are required. A key outside this list is refused (nothing is written), because it would otherwise be dropped silently.
- Tracking: `order`, `status`, `depends_on`, `owner_required`, `human` (`reason`, `action_required`, `resume_condition`), `blocked_by`, `resume_note`, `base_commit`, `branch`, `created_at`, `completed_at`, `done_date`, `done_commit`. `split` sets `parent_id` itself.
- Requirements: `fr` and `br` (texts, which get task-local IDs `FR-L001`, `BR-L001` that `coverage` ignores, or `{id, description}` to keep the IDs of `REQUIREMENTS.md`), `nfr` (`id`, `category`, `description`, `target`, `verification_method`).
- Acceptance: `ac` (`description`, `verification_method`, `requirement_ids` naming the task's own requirement IDs; cite a guarded `EC-###` in the description), or `done_when` and `verify` for one criterion.
- Context: `files` (`path`, `purpose`), `components`, `commands` (`command`, `purpose`, `required`), `guidance`, `in_scope`, `out_of_scope`, `technical`, `additional`, `background`, `stack`, `runtime_versions`, `target_projects`, `source_type`, `source_ref`.
- Constraints: `allow_new_dependencies`, `allowed_packages`, `forbidden_packages`, `restricted_paths`, `allow_deletion`.

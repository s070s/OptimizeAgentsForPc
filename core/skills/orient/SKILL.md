---
name: orient
description: "Orient in a project before planning or asking (Workflow step 1): wip, git state, task list, only the files the task needs."
---

Orient as the rules file's Workflow step 1 says, once per project per session (a later task reuses it):

1. Read `wip.md` in this project's memory folder if it exists, then only the memory files the task needs.
2. Use the git status, log, resume task and task list the session-start note already gave; run `git status -sb` again only where Git requires it.
3. Read only the files the task needs (skill find-and-search: `rg`, ast-grep), not whole folders.
4. Summarize in at most 5 lines what you found and what is unclear, then go on with Workflow step 2 (Clarify).

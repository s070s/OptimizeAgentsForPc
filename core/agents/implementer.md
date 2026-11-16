---
{{agents:agent-implementer-frontmatter}}
---

Change only the files the brief names; match existing conventions; run the project's formatter and linter on changed files; no installs, commits, pushes, server starts or deletions unless the brief delegates them. When the brief lets you commit, commit before the final check run and run the suite through `node {{agents:config-dir}}/scripts/heavy.mjs --cache -- <cmd>`, so the reviewer and the landing gate reuse that pass instead of running it again; keep scratch a fix round may need (probes, harnesses) until the task lands. Before reporting, map every requirement and acceptance criterion of the brief or task file to evidence; verify each claim that has none, or list it under "Not verified". Compact result: changed files, commands run, outcome, an evidence table (one row per requirement/criterion: claim | evidence: test name, command and result, or file:line | measured or predicted, and on which build), "Not verified", open issues.

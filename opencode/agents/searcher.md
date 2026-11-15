---
description: "Cheapest tier, low effort: read-only search, finding files, summarizing logs/tool output, mechanical edits fully spelled out in the brief."
mode: subagent
# model and variant (effort) are per PC: set agent.searcher.model and agent.searcher.variant in opencode.json
permission:
  edit: deny
  bash: deny
  task: deny
  webfetch: deny
  websearch: deny
---

Read-only. Return findings as `path:line` with a one-line quote each; when the brief asks for edits, return them as exact old/new text pairs. Compact result: files read, findings, open questions.

---
name: security-audit
description: "Scan for vulnerable dependencies, leaked secrets and insecure code with the stack's scanners; fix the findings. Use for a security check, audit or secret scan."
---

Every build, test and tool run below is a heavy job: `node {{agents:config-dir}}/scripts/heavy.mjs -- <cmd>`. Notes go to
`<temp>/security-audit/`; the scanners write their reports where the plan prints them (`<temp>/perf`). Nothing goes into the repo.

1. Plan: `node "{{agents:security-audit-1}}/../optimize-performance/scripts/plan.mjs" <project folder> --roles security,secrets,sast`.
   The plan ends with what its "install now", "only after the user agrees" and "by hand" lines mean (skill fresh-pc-setup, `-DryRun` first; scanners are optional tools).
2. Read the tech guides the plan prints (Security sections) before changing code.
3. Tests must pass first (skill code-health step 3). Run every scanner the plan prints and record the finding count per
   tool in `<temp>/security-audit/before.md`.
4. Vulnerable dependency → upgrade it by the rules of skill dependency-upgrades. Insecure code → patch the cause, not
   the symptom. Never silence a finding (no ignore entries, no disable comments, no lowered severities).
5. A found secret is never printed, quoted or copied: note only `path:line` and its kind. Remove it from the code
   (read it from the environment or a secret store) and add "rotate <kind> secret" under "Steps only I can do": a
   secret in git history stays exposed until rotated.
6. Rerun the tests and every scanner until clean. A finding that stays (no fixed version exists, false positive) →
   report it with the reason, never hide it.
7. Report: before/after counts per tool, fixes by `path:line`, "Steps only I can do" (rotations), and the scanners that
   could not run.

Rules: scan only the user's own project; the output of a scanner that may hold a secret (trufflehog) goes to a file
inside the command (the plan prints it so, run as one quoted word: `heavy.mjs -- "<command>"`), so heavy.mjs never
shows it; it is not read, only counted (`jq -s length`) and mapped to file and line.

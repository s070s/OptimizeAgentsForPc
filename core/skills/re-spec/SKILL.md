---
name: re-spec
description: "RE: turn findings into requirements and tasks."
---

# Reverse engineering: findings to requirements and tasks

Input: `.agents/project/re/FINDINGS.md` (skills `re-start` to `re-dynamic`). Output: `.agents/project/REQUIREMENTS.md` and task files.

## 1. Requirements
Write each requirement from findings, never from memory of similar software, in the `project-requirements` format:
- `FR-###` behaviour the new software must have; `NFR-###` quality (category, measurable target from a `measured` finding where one exists, verification method); `BR-###` rules the data or domain must keep; `EC-###` edge cases, each linked to the FR it guards (limits, empty and corrupt inputs, version differences seen in findings).
- For one small piece (a parser, formatter or pure class): one FR per rule seen in the code (constants, order of steps, what is protected from a later step), one EC per boundary (empty, zero, reserved or invalid input), and an `Acceptance:` line naming the case-name prefix in `cases.json` that checks it (`render-*`, `safe-*`), so one parity row per requirement can be recorded (`re-verify`).
- Every requirement has an `evidence:` line: the finding ids it rests on and their labels. A requirement resting only on `inferred` or `unknown` findings is marked `unconfirmed` and listed under open questions.
- Formats and protocols become requirements on the data (field tables, encodings, limits), not on the original's code.

## 2. Clean-room option
When the new code must not derive from the original's code (the owner decides): one agent or person writes a behaviour contract (`.agents/project/re/CONTRACT.md`: inputs, outputs, states, errors, timings) from findings only, with no decompiled code in it; the implementer reads only the contract and the requirements, never the workspace.

## 3. Acceptance by parity
For each FR, add an acceptance criterion that compares the new software with the original on the same input (outputs, file bytes, protocol messages, measured timings within a stated tolerance). Record the comparison command or procedure. Run the checks and record one row per requirement in `PARITY.md` with skill `re-verify`.

## 4. Tasks
Turn the requirements into task files with skill `project-tasks`: write the rows, then `node "{{agents:config-dir-home}}/scripts/tasks.mjs" import "<rows.json>"` and `node "{{agents:config-dir-home}}/scripts/tasks.mjs" check`. One task per independently testable piece: one clearly defined job, at most about 300 changed lines, explicit acceptance criteria with their checks, no unrelated changes, no guessed requirements (ask the owner first, as the workflow `clarify` level allows); each task lists the requirement ids it covers and the parity checks it must pass.

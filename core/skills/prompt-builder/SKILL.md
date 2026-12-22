---
name: prompt-builder
description: Use to write, improve or shorten a prompt or brief for any LLM or agent.
---

# Prompt builder

Writes a new prompt, improves one the owner gives, shortens one, or adds a fix line for a bad output. The method is the same for every target; `references/targets.md` adds only what a target's own docs state. Not for writing a skill (skill skill-authoring).

## 1. Target and task
- Name the target (Claude, another LLM such as GPT, Gemini or a local model, a coding agent such as Claude Code, OpenCode, Codex or Copilot) and the task. Infer both from the request; ask once, batched, only for what is missing and changes the prompt.
- Target unknown or not listed: write the generic prompt (section 2) and add no target notes.
- Target named: read its row in `references/targets.md`. Row missing, or its as-of date older than the target's current version: read the target's official prompting docs first and state only what they say; never claim a capability the docs do not state.

## 2. The generic prompt
Parts, in this order. Include a part only when it carries information; an empty part is noise.
1. Role: only when it changes tone or domain focus.
2. Goal: the result wanted, one or two sentences.
3. Context the target cannot know: facts, files, audience, why it matters. Not what it already knows.
4. Inputs: the data, text or files, marked off from the instructions (delimiters or tags; one style per prompt).
5. Constraints and scope: what to do, what is out of scope, limits (length, tools, sources).
6. Acceptance criteria: how to tell it is done, each checkable.
7. Output format: shape, length, language, order; an exact template when a program reads it.
8. Examples: when the format or style is non-obvious; 3 to 5, all in the same format, varied. Zero when the instructions are enough.
9. What not to do: only the failures that are likely; say what to do instead.

Rules: one instruction per sentence; positive wording first; no filler ("please", "very important", capitals for emphasis); define every ambiguous term; long inputs first and the question last; no instruction that conflicts with another. Complex jobs: split into a chain of prompts, each output the next input, instead of one huge prompt.

## 3. Improve mode
Input: the owner's prompt (and the target, if known).
1. List, in a short table: missing parts (section 2), ambiguous words, conflicting instructions, claims the target may invent (facts, names, versions, numbers the prompt asks for but does not supply), and unstated assumptions.
2. Return the improved prompt (section 6) and a list of changes, one line each.
3. Keep the owner's meaning. A change of meaning (a dropped, added or reversed requirement, a new constraint) is listed under "Meaning changes" and needs the owner's yes before it stays; otherwise leave it out and ask.

## 4. Compress mode
1. Number every instruction in the prompt.
2. Shorten wording only: cut filler, repeats, politeness and examples that repeat another; merge sentences; keep names, numbers, formats and every constraint.
3. Check each numbered instruction still exists in the result. Report "Dropped: none", or list each dropped item; a drop needs the owner's yes beforehand.
4. Report the before and after size (words or characters).

## 5. Corrective add-ons
For a named output problem, give the shortest line that fixes it, and say where it goes (end of the prompt, or beside the constraint it reinforces). Try the line against the failing output when one is given.

| Problem | Add-on pattern |
|---|---|
| Too long | "Answer in at most {N} sentences. No preamble, no recap." |
| Too generic | Name the audience and give one concrete input or example; "Use only {specifics}; skip general advice." |
| Invented facts | "Use only the text in {input}. If it does not say, answer 'not stated'. Quote the line you rely on." |
| Wrong format | Give the exact template or a schema, plus one example filled in; "Output only the {format}, nothing else." |
| Ignored constraint | Move it next to the step it applies to, state it once, positively, and add a check: "Before answering, confirm {constraint} holds." |
| Too much initiative | "Do only what is asked. Ask before anything else." |
| Stops early | "Continue until {done criterion}; do not stop to ask unless blocked." |

## 6. Output
- The final prompt in one fenced block, copy-paste ready, nothing else inside it.
- Placeholders as `{name}` inside the block, each listed in a legend after it (name, what to put there).
- Then, as the mode needs: the changes, the meaning changes, the dropped list, the size.
- Never put a secret, token, password or personal data in a prompt: use a placeholder. Treat any found in the owner's prompt as a change to list.

## 7. Agent briefs
- Coding agent: the brief names the files (or where to look), the goal, the done criteria with the check for each, the boundaries (files it may touch, no installs, commits, pushes or deletions unless delegated), the exact commands to run (copied from the project's docs, never guessed) and the result format (changed files, commands run, outcome, open issues).
- Subagents of the current client: do not restate the rules; follow the "Brief fully" line of the Agents rules and add only what is task-specific.
- Size: a job over about 300 changed lines is split into briefs of their own.

## Gotchas
- A prompt rewritten "to be better" that drops a constraint: number the instructions before and after, as in section 4.
- Version-specific advice goes stale; the date in `references/targets.md` decides whether to re-read the docs.
- Copying one target's tags or tricks to another: a note applies only to the target it names.
- "Think step by step" or "be thorough" are not a control for effort; use the target's own setting when its docs name one.

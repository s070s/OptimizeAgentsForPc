# Per-target notes

Short notes, each only what the target's own docs state, with the page it comes from and the date it was read (as-of). Docs change: when a row is older than the target's current version, or the target is not listed, read the official docs again and update the row. A note applies only to its target.

## Claude (any surface)
- Source: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices (read 2026-12-22). The page lists one prompting page per model (Fable, Opus, Sonnet, Haiku); read the one for the model in use, then the general techniques.
- Be clear and direct; the page's test: show the prompt to a colleague with no context; if they would be confused, Claude will be too. State the output format and constraints. Ask explicitly for more than the minimum when more is wanted.
- XML tags with consistent, descriptive names separate instructions, context, examples and inputs (for example `<instructions>`, `<context>`, `<input>`); nest them for hierarchy.
- Examples: 3 to 5, relevant, diverse, wrapped in `<example>` inside `<examples>`.
- A role of one sentence in the system prompt focuses behaviour and tone.
- Long documents go at the top, above the query and instructions.
- Over-engineering: the page gives a "minimal changes only" system-prompt text for models that add unrequested files or abstractions.

## OpenAI GPT
- Source: https://developers.openai.com/api/docs/guides/prompt-engineering (read 2026-12-22); the page links a prompting guide for the current model: read it for the model in use.
- A developer message is Markdown plus XML tags in sections, usually in this order: Identity, Instructions, Examples, Context; the page says the best content and order vary by model.
- Few-shot: examples go in an Examples section with input and desired output.
- For the current model the page says: describe the result needed, how to verify it, and which decisions the model may make alone. For coding: define the agent's role, how to use tools, which tests to run.

## Gemini
- Source: https://ai.google.dev/gemini-api/docs/prompting-strategies (read 2026-12-22).
- Gemini 3: direct, precise prompts; avoid persuasive language; one delimiter style (XML-style tags or Markdown headings) per prompt; define ambiguous terms.
- Put critical constraints, role and output format in the system instruction or at the very start; with large context, give the context first and the question at the end, after a bridge such as "Based on the information above...".
- Default answers are short; ask explicitly for a conversational or detailed one.
- Few-shot: too many examples can make the model overfit to them; keep their format identical (tags, whitespace, separators).

## Local and open models (Qwen, Llama, Mistral, others)
- No shared official guide: the source is the model card of the exact model and version (as-of: read it when the task starts; nothing is recorded here).
- Use the generic prompt. Before relying on a system role, tools or a thinking mode, check the model card's chat template and recommended settings; do not assume them.
- Small models: shorter prompts, one task each, an exact output template and one filled example.

## Coding agents
- Claude Code. Source: https://code.claude.com/docs/en/best-practices (read 2026-12-22). A specific prompt names the file, the symptom and what "fixed" looks like; hand over files, screenshots or command output instead of describing them; say which of two reasonable approaches to take; give a check that returns pass or fail so the agent can verify its own work; say "be ambitious" when the fuller version is wanted. "Think step by step" and "be thorough" are ordinary text; effort is set with the effort level.
- Codex. Source: https://developers.openai.com/codex/learn/best-practices (read 2026-12-22). A good default is four parts: Goal, Context (files, folders, docs, errors), Constraints (standards, architecture, safety), Done when (tests passing, behaviour changed). Durable guidance goes in `AGENTS.md`; plan first for difficult tasks.
- OpenCode, Copilot, other agents: not recorded. Read the agent's docs, then use the generic prompt in the Codex four-part shape (goal, context, constraints, done when) plus the commands to run.

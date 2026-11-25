---
name: project-conventions
description: "Derive a repo's conventions and architecture from code. Use before coding in a new repo."
---

# Project conventions

Writes `.agents/project/CONVENTIONS.md` and `ARCHITECTURE.md` from evidence, so every agent writes code the way this repo already does. Run project-init first when `.agents/project/` does not exist.

## Read
- Formatter, linter and analyzer configs (`.editorconfig`, Prettier, ESLint, Ruff or `pyproject.toml`, `.clang-format`, `Directory.Build.props`, analyzer rule sets) and the build and test configs.
- 3-5 typical files per kind (entry point, module, component, service, test), starting with the neighbours of where work will happen.
- `git log --format=%s -n 30` for the commit message style.

## CONVENTIONS.md
Sections: naming; formatting (tool and its config file); file and folder layout; imports and dependencies; error handling; logging; tests (framework, location, naming, how to run one file); commits. Every rule names its evidence: `path:line` or the config file.

## ARCHITECTURE.md
Modules or layers and what each owns; entry points; data flow; external services and storage; the patterns in use, each with one example file; boundaries (what must not depend on what).

## Rules
- Record only what the code shows or the owner states. Never add a rule because it is common elsewhere.
- Mixed usage: record each form with its count (`rg -c`) and mark it as an open question instead of picking one.
- End each file with **Open questions**. With `clarify=off` ask nothing: record each as an assumption with your default and state it in the report; with `clarify=blockers` ask only when blocked. Otherwise ask the owner once, batched, only those whose answer changes how code gets written; record each answer with its date.
- Existing files: update in place and keep what the owner wrote.
- `AGENTS.md` points to `CONVENTIONS.md`; add that one line if it is missing.

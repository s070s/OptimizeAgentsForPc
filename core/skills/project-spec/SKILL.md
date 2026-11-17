---
name: project-spec
description: "Write a development spec: flows, data, interfaces, edge cases. Use before a build."
---

# Project specification

Turns a request into `.agents/project/SPEC.md`: what is built and how it behaves, complete enough that the task list (skill project-task-list) needs no further questions. The numbered requirements live in `REQUIREMENTS.md` (skill project-requirements); the spec points at their IDs and never repeats them.

## Gather
1. Read the request, `STACK.md`, `CONVENTIONS.md`, `ARCHITECTURE.md`, the existing docs and the code the feature touches. No `.agents/project/` yet → skill project-init first.
2. Ask once, in one batch, only what changes the spec (users, scope limits, data that must be kept, platforms, integrations, targets). Everything else becomes an assumption `A-###` with your chosen default.

## SPEC.md
1. **Goal** - the problem in two sentences, who has it, what success looks like (measurable where possible).
2. **Scope** - in scope, out of scope (explicitly), later.
3. **Users and roles** - each role and what it may do.
4. **Flows** - one numbered list per user flow: trigger, steps, result, and each alternative or failure path ("if the file is locked: …").
5. **Data** - each entity: fields with type, required or not, limits, defaults; relations; where it is stored; what is migrated; retention.
6. **Interfaces** - every surface the feature adds or changes: screens (states: empty, loading, error, full), commands and flags, API endpoints (method, path, request, response, error codes), files and formats, events. Inputs name their validation.
7. **Behaviour rules** - states and transitions, ordering, concurrency, idempotency, time zones, units, rounding.
8. **Errors** - each failure the user or a caller can meet: what they see, what is logged, what is retried or rolled back.
9. **Constraints** - stack, versions, dependencies allowed, performance and security targets (as `NFR-###`), compatibility, offline, accessibility.
10. **Requirements** - write or update `REQUIREMENTS.md` with skill project-requirements (FR, NFR, BR, EC with verification methods); here list only the ID ranges per flow.
11. **Acceptance** - per flow, the checks that prove it works, each naming its requirement IDs and verification method.
12. **Risks and open questions** - risk, impact, mitigation; `Q-###` with who answers.

## Edge-case pass
Walk every flow and interface through: empty, missing and null input; 0, 1, max, max + 1; invalid and hostile input; duplicates; interrupted and repeated actions; concurrency; clock changes and time zones; slow, offline and timeout; permissions; very large data; non-ASCII text and paths with spaces; upgrade from the previous version. Each found case becomes an `EC-###` row that names the requirement it guards.

## Rules
- Concrete over vague: numbers with units, named states, exact messages where they matter. No "fast", "simple", "user-friendly" without a target.
- One fact in one place: requirements in `REQUIREMENTS.md`, design choices in `ARCHITECTURE.md`, conventions in `CONVENTIONS.md`; the spec links to them.
- Done when every flow has its alternatives and errors, every interface its inputs and states, every requirement an acceptance check, and no open question blocks the first task.
- Next: skill project-task-list.

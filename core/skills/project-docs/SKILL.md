---
name: project-docs
description: Use to plan a project's docs set from a description. Not for specs (project-spec).
---

# Project docs

Builds the documentation system of a product or project from a description, rough or not: which documents it needs across its lifecycle, a template for each, how they link, and who keeps them current. Output goes into the target project's `docs/` folder, never into TailorAgents' own docs. Other homes, linked and never repeated: agent set-up files (`AGENTS.md`, `CLAUDE.md`, `STACK.md`) belong to skill project-init, the development spec to skill project-spec, numbered requirements to skill project-requirements.

## 1. Factors
1. Read the description, the README, the existing `docs/` and the manifests. Derive the product factors: users and roles, platform, data kept (personal data?), regulation, distribution (store, installer, internal, open source), team size, lifespan. The document types each factor triggers are in `references/catalog.md`.
2. Ask only for the factors that change which documents are needed, once, in one batch (the `clarify` key of the workflow line decides whether to ask). An unknown factor is `TBD` plus the assumption you used, never an invented fact.

## 2. Master table of contents
1. Read the existing docs first. Each one is kept, extended, or listed as a conflict for the owner; never overwritten silently.
2. Write `docs/index.md`: documents grouped by lifecycle phase (catalog order), one row each: title, relative link, class, one-line reason, owner, status.
3. Class: **Mandatory** (the product cannot be built, shipped or run safely without it), **Recommended** (a clear gain for this product's factors), **Optional** (useful only if the owner wants it). Include a document type only when a factor of this product needs it; a type that exists but does not apply is left out, not marked Optional.

## 3. Templates
1. One file per included document, `docs/<phase>/<name>.md`, already holding the template, not a description of one: purpose, audience, owner, status, last reviewed, the real section headings with a one-line instruction each, a "Related documents" list of relative links.
2. Placeholders use one notation: `[NAME]` in capitals with underscores. Write each in the register `docs/placeholders.md` once: placeholder, meaning, source (owner, code, config, another document), the documents using it. A value that depends on another placeholder names it.
3. A value you cannot derive is `TBD`, never invented; the register lists each `TBD` with who answers.

## 4. Links and traceability
1. Documents link by relative path (`../design/architecture.md`), never absolute paths or URLs to a local checkout.
2. `docs/traceability.md`: a matrix from each requirement ID (skill project-requirements) to its design document, test document and release document, with a gap marked `TBD`. No requirement file yet → rows hold the requirement title and the need is noted for skill project-requirements.

## 5. Governance
`docs/governance.md`: per document its owner (a role), the triggers that force an update (a release, a new flow, a changed dependency, an incident), the review cadence, how a change is recorded (the document's change log), and how documents are retired or versioned with the product.

## 6. Completeness check
Write the result at the end of `docs/index.md`: every lifecycle phase and every factor without a document, every document without an owner, every `TBD` still open, every broken relative link (check each), every conflict with an existing doc. Fix what you can; report the rest.

## Order and rules
- Generate in this order: index, placeholders, then documents from the foundations out (vision and scope, requirements pointer, design, operation, release), then traceability and governance, then the check.
- A diagram is a text description or a Mermaid block in the document; no images.
- Plain and short: a template is a skeleton, not prose for the owner to delete.
- Done when `docs/index.md` lists every document with its class, owner and link, each file exists with its template, and the completeness check shows no gap that is not named as `TBD` with an owner.

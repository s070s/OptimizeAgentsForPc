# Guide format

Every guide under this folder has these parts, in this order, with these exact headings:

```markdown
# <Tech>

Applies to: <versions the rules were checked against>. Related: [<guide>](<relative path>), ...

## Correctness
## Performance
## Security
## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
## Bad practices
| Instead of | Do | Why |
|---|---|---|
## Edge cases
## Verify
```

Rules for the content:
- Objective only: what a spec, the official documentation or a measurement settles. No taste (naming style, formatting,
  library preference), no trade-off verdicts ("prefer X over Y" where both are valid for different goals), no
  hardware-specific limits or numbers. A rule that holds only under a condition states the condition.
- One rule per bullet, at most two lines: the rule, then what breaks without it. End with the source as a markdown link
  to official documentation or the spec (vendor docs, standards, the project's own docs); no blogs, no forums.
- A URL used twice or more in a guide is written once, reference-style: `[about_Parsing][pwsh-parsing]` in the rule and
  `[pwsh-parsing]: https://...` as a line at the end of the file; a URL used once stays inline. The link must be an
  `https` link; a bullet with no source of its own may only point to the guide that holds the rule (a relative `.md` link).
- The `Related:` links are optional pointers, not a reading list: open one only for the topic the task touches.
- Version-sensitive rules name the version they changed in.
- Errors and causes: real error texts or symptoms people search for, each with its severity (Critical, High, Medium,
  Low, defined in SKILL.md) and the root-cause fix, never a workaround that hides it.
- Edge cases: grouped by area where they apply: functional, non-functional (performance, reliability, security),
  UX/UI, architecture.
- Verify: the analyzers, compiler flags, linters, profilers or commands that check these rules mechanically.
- Nothing already in a cross-cutting guide is repeated: link it instead. Links are relative paths that exist.
- At most 250 lines; dense, no introductions or summaries, no padding to reach a length.

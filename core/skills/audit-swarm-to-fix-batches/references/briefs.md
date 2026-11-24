# Briefs, scale and formats

## Auditor brief (fill the brackets)

```
You are a READ-ONLY auditor for <project>, lens: <domain or cross-cutting lens>. Scope: <dirs/files>.
Baseline evidence (already measured, do not re-derive): <gate results, warnings, harness/boot results, static audit output>.
Seed hypotheses for your lens (verify each: confirmed / narrowed / stale / wrong, with evidence): <list>.
Find defects of these kinds: correctness; crashes, hangs, softlocks; data/save loss or corruption; progression or flow
blockers; exploits (repeatable rewards, economy printers); wired on one end (producers nobody consumes, consumers nobody
feeds, keys written never read, unreachable content); lifetime bugs (freed objects, leaks, handler leaks, captured
references); timing/determinism (frame-count or wall-clock waits, unseeded randomness, platform-dependent ordering);
physics/collision masks; performance (spikes, per-frame allocation, unbounded spawns, sync loads); UI/UX; accessibility;
localization; data integrity (invalid or orphaned resources, wrong ids); build/export (dev content shipped); test health
(false-green tests, tests that depend on the bug, flaky suites, missing coverage of risky code); security; docs vs code
drift; design inconsistencies; licensing.
Verify every finding against the CURRENT code. Return ONLY compact findings, no file dumps:
{id, kind, severity (C/H/M/L), title, evidence: ["file:line", ...], repro_or_failing_test, verified_live: true|false}
Search gitignored folders with `rg -uu` (the {{agents:tool-grep}} tool and plain `rg` skip them; recursive `grep` is blocked).
```

## Verifier brief

```
You are an ADVERSARIAL VERIFIER for auditor <lens>. For each finding below, try to REFUTE it against the current code:
is it stale (already fixed: git log -S), wrong (code does not do that), already guarded by a test, outside scope, or
severity-inflated? Read the cited lines and their callers. Verdict per finding: confirmed | severity_changed (new sev +
why) | refuted (evidence) | unverified (could not check: why). Read-only. Compact output only.
Findings: <json>
```

## Severity scale

| Sev | Meaning |
|---|---|
| Critical | crash, hang, softlock, save/data corruption or loss, progression blocker, broken build/export/CI, a core system dead, reproducible exploit breaking economy/progression |
| High | feature broken, unreachable or wired on one end; wrong user-visible behaviour; measurable perf problem on target hardware; leak over a normal session; accessibility blocker; false-green or flaky test guarding important behaviour; docs misstating user-facing rules |
| Medium | partial functionality; minor visible defects; inconsistent numbers or terminology; dead code; duplicated knowledge about to diverge; magic numbers for shared facts; missing tests for risky code; minor perf waste; stale docs/counts; UX friction |
| Low | cosmetic, nits: log; fix when trivial inside a touched file |

## Registry row

`| ISS-nnn | H | wired-one-end | Shop never restocks [ECON; UI; 2 merged] | shop.gd:120, restock.gd:44 | now | F07 |`

Route values: `now`, `now (folds board task X)`, `<later package> (phase)` with a "must also" line under "Routed to later owners":
`- ISS-056 (H) -> <package item> -> must also: <exact extra requirement>`.

## Fix item block

```
#### F07 <title>
Severity H, size M, agent <type>. Covers ISS-031, ISS-077.
Defects: <id: title, file:line>.
Fix at the root: <approach>.
Red test (real producer -> real consumer): <test>.
Files: <list> (hot: <file>).
Conflicts/waits: after F03 merges (both edit <file>).
Acceptance: <lines>.
```

## Tallies to keep (ledger + registry summary)

raw findings -> confirmed / severity changed / refuted / unverified -> rows after dedupe (by severity) -> routed now / later / log-only -> fix items -> batches. Seeds not filed, with reasons.

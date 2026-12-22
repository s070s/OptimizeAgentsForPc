# Briefs, registry and fix items

## Auditor brief (fill the brackets)

```
You are a READ-ONLY auditor for <project>, areas: <ids and names from areas.md>. Scope: <files, folders or the changed files>;
read beyond it only what you need to judge it (callers, tests, config).
Baseline evidence (already measured, do not re-derive): <test, lint, type-check, scanner and live-check results>.
Seed hypotheses (verify each: confirmed / narrowed / stale / wrong, with evidence): <list or none>.
Find defects in your areas. Use the area's tools first (areas.md "Checked by"); judge what they cannot.
Common kinds across areas: correctness; crashes, hangs, softlocks; data loss or corruption; flow blockers; exploits and
abuse (repeatable rewards, actions that publish, bill or mail repeatedly); wired on one end (producers nobody consumes,
keys written never read, unreachable code or content); lifetime and leaks; timing and determinism; performance;
UI/UX; accessibility; localization; data integrity; build and release; test health (false-green, flaky, missing tests
for risky code); security; docs vs code drift; licensing.
Areas whose evidence is "running app": check them live if you can, else mark each "not checked live: <why>".
Areas whose evidence is "owner data": use only the supplied files <list or none>; else report "needs input: <what>".
Verify every finding against the CURRENT code. Return ONLY compact findings, no file dumps:
{id, area, severity, reason, location: ["path:line" or "screen/flow"], evidence, root_cause, fix, fix_skill, verified_live: true|false}
Search ignored folders with `rg -uu` when the scope includes them (the {{agents:tool-grep}} tool and plain `rg` skip them).
```

## Verifier brief

```
You are an ADVERSARIAL VERIFIER for auditor <areas>. For each finding below, try to REFUTE it against the current code:
is it stale (already fixed: git log -S), wrong (the code does not do that), already guarded by a test, outside the scope,
or severity-inflated (references/severity.md)? Read the cited lines and their callers. Verdict per finding:
confirmed | severity_changed (new severity + why) | refuted (evidence) | unverified (could not check: why).
Read-only. Compact output only.
Findings: <json>
```

## Registry row

`| AUD-nnn | high | 1.3 Security | Order form trusts client price [2 merged] | src/api/order.ts:88 "total = req.body.total" | trusts the client total | compute server-side | security-audit | now | F07 |`

Columns: id, severity, area, title [merged count], location + evidence, root cause, fix, fixing skill, route, fix item. Route: `now`, or `<later owner>` with a "must also" line under "Routed to later owners": `- AUD-056 (high) -> <owner item> -> must also: <exact extra requirement>`.

## Fix item block

```
#### F07 <title>
Severity high, size M, agent <type>. Covers AUD-031, AUD-077.
Defects: <id: title, path:line>.
Fix at the root: <approach>.
Red test (real producer -> real consumer): <test>.
Files: <list> (hot: <file>).
Conflicts/waits: after F03 merges (both edit <file>).
Acceptance: <lines>.
```

## Tallies to keep (registry summary)

raw findings -> confirmed / severity changed / refuted / unverified -> rows after dedupe (by severity) -> shown / filtered out by the severity filter -> routed now / later -> fix items -> batches. Areas not checked live and areas that need input, each with the reason. Seeds not filed, with reasons.

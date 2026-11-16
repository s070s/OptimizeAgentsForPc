# <Program name> - plan

_Spec, not status: live state is in `<ledger file>`. Find an item with `grep -n "^#### <ID> " <this file>` and read only that block._

## 0. How to read this file
## 1. Supersessions

| Older rule | Superseded by | Where |
|---|---|---|

## 2. Decisions

| # | Decision | Effect (IDs touched) |
|---|---|---|
| D1 | (owner or delegated, date) ... | ... |

## 3. Reconciliation map
Every open unit of work -> package/phase, merged into ID, dropped (D-row), or owner-only (reason). Counts re-derived on <date> with `<command>`.

| Source | ID / text | Disposition |
|---|---|---|

## 4. Packages / phases
Per package, written at package start: architecture map, reuse list, risks, budgets, then item blocks.

#### <ID> <title>
Severity / size / agent. Covers: <finding IDs>.
Defect or goal: <what, file:line>.
Fix at the root: <approach>.
Red test (real producer -> real consumer): <test>.
Files: <list; hot spots flagged>.
Conflicts/waits: <items whose merge this must rebase on>.
Acceptance: <lines>.

## 5. Findings / registry (if audit-driven)
## 6. Traceability checklists
Per package: every requirement line -> item(s) + test(s) + evidence (SHA, test, result). Done only when every line is ticked.

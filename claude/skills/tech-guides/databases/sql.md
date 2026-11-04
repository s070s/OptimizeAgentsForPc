# SQL

Applies to: ANSI/ISO SQL semantics as documented for PostgreSQL 18 and SQL Server 2022+; engine-specific behavior is in the linked guides. Related: [SQL Server](sql-server.md), [PostgreSQL](postgresql.md), [SQLite](sqlite.md), [EF Core](ef-core.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [concurrency](../cross-cutting/concurrency.md), [testing](../cross-cutting/testing.md).

## Correctness
- Test NULL with `IS NULL` / `IS NOT NULL` or `IS [NOT] DISTINCT FROM`; `= NULL` and `<> NULL` yield NULL (unknown), so the row never matches. [PG row
  comparisons](https://www.postgresql.org/docs/current/functions-comparisons.html)
- `x NOT IN (list)` is NULL, not true, when the list contains a NULL, so it returns no rows; use `NOT EXISTS` or filter NULLs out of the list. [PG IN/NOT
  IN](https://www.postgresql.org/docs/current/functions-comparisons.html)
- `count(*)` counts rows; `count(col)` counts non-NULL values; both return 0 on empty input. Most other aggregates skip NULLs; `array_agg`, `json_agg` and similar keep them. [PG
  aggregates](https://www.postgresql.org/docs/current/functions-aggregate.html)
- `sum`, `avg`, `min`, `max` over zero rows return NULL, not 0; wrap with `COALESCE` where a number is required. [PG
  aggregates](https://www.postgresql.org/docs/current/functions-aggregate.html)
- Every selected column in a grouped query must be in `GROUP BY`, inside an aggregate, or functionally dependent on the grouped primary key (PostgreSQL only; SQL Server requires every non-aggregated column in `GROUP BY`, error 8120); otherwise it is an error
  (or, in lenient engines, an arbitrary value). [PG SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- In a `LEFT JOIN`, put conditions on the right table in `ON`; in `WHERE` they discard the NULL-extended rows and turn the join into an inner join. [PG
  SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- A join on a non-unique key multiplies rows; aggregate after joining two one-to-many tables inflates sums. Aggregate each side first, or join on unique keys. [PG
  SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- Row order is undefined without `ORDER BY`; add one whenever order, `LIMIT`, `TOP` or paging matters, and make it unique (add the primary key as tie-breaker). [PG
  LIMIT/OFFSET](https://www.postgresql.org/docs/current/queries-limit.html)
- NULL sorts as larger than any value in PostgreSQL (`NULLS LAST` for ASC); other engines differ, so where order is observable state `NULLS FIRST/LAST` (PostgreSQL, SQLite 3.30+); on SQL Server, where NULLs sort first in ASC, use `ORDER BY CASE WHEN col IS NULL THEN 1 ELSE 0 END, col`. [PG SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- Keyset (seek) paging: `WHERE (k1, k2) > (:last_k1, :last_k2) ORDER BY k1, k2 LIMIT n` with a unique key; row-wise comparison is NULL when a compared pair is NULL,
  so keys must be NOT NULL. SQL Server has no row-value comparison; write `WHERE k1 > @a OR (k1 = @a AND k2 > @b)`. [PG row comparisons](https://www.postgresql.org/docs/current/functions-comparisons.html)
- Avoid `OFFSET` for deep paging when users page sequentially: skipped rows are still computed, and concurrent inserts or deletes shift pages (duplicates or gaps). [PG
  LIMIT/OFFSET](https://www.postgresql.org/docs/current/queries-limit.html)
- Read-then-write logic needs a guard against lost updates: an atomic `UPDATE ... SET x = x + 1`, a row lock (`SELECT ... FOR UPDATE`), a version column in the
  `WHERE`, or Serializable with retry. [SQL Server concurrency
  effects](https://learn.microsoft.com/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-ver17#locking-and-row-versioning-basics)
- Isolation anomalies by level (standard): Read Committed permits non-repeatable and phantom reads; Repeatable Read still permits serialization anomalies (write
  skew) on snapshot engines; only Serializable removes them. [PG isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Under Repeatable Read and Serializable, handle serialization failures (SQLSTATE `40001`) by retrying the whole transaction, not the failed statement. [PG
  isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Check-then-insert races (`SELECT` exists, then `INSERT`) are not safe below Serializable (and under Serializable only if every inserter checks first); rely on the constraint and handle the violation. [PG
  isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Enforce integrity in the schema: `PRIMARY KEY`, `UNIQUE`, `NOT NULL`, `CHECK`, `FOREIGN KEY`. Application checks alone fail under concurrency and other writers.
  [PG CREATE TABLE](https://www.postgresql.org/docs/current/sql-createtable.html)
- Identity/sequence values are not gap-free and not unique by themselves; add a `PRIMARY KEY` or `UNIQUE` constraint, never rely on "no gaps". [PG CREATE
  TABLE](https://www.postgresql.org/docs/current/sql-createtable.html)

## Performance
- Keep indexed columns bare in predicates: `WHERE lower(col) = 'x'` or `WHERE col + 0 = 5` cannot use a plain index on `col`; index the expression or rewrite as a
  range. [PG expression indexes](https://www.postgresql.org/docs/current/indexes-expressional.html)
- Compare columns to values of the same type; a type mismatch makes the engine convert the column side (by type precedence), which defeats the index. [SQL Server
  type conversion](https://learn.microsoft.com/sql/t-sql/data-types/data-type-conversion-database-engine?view=sql-server-ver17#implicit-and-explicit-conversion)
- Composite index `(a, b, c)`: equality columns first, then at most one range column; conditions on later columns filter inside the index but do not narrow the
  scanned range. [PG multicolumn](https://www.postgresql.org/docs/current/indexes-multicolumn.html)
- An index on `(a, b)` serves `WHERE a = ?` but generally not `WHERE b = ?` alone (PostgreSQL 18 can skip-scan when `a` has few distinct values). [PG
  multicolumn](https://www.postgresql.org/docs/current/indexes-multicolumn.html)
- A B-tree serves `LIKE 'abc%'` only with C collation or a `text_pattern_ops` index (PostgreSQL); never `LIKE '%abc'`. [PG index types](https://www.postgresql.org/docs/current/indexes-types.html)
- Select only needed columns and rows; fetch related rows with one set-based query or join, not one query per row (N+1). [EF Core efficient
  querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#load-related-entities-eagerly-when-possible)
- Batch writes (multi-row `INSERT`, one transaction per batch) instead of one autocommit statement per row. [SQLite FAQ](https://sqlite.org/faq.html)
- Do large deletes/updates in bounded batches to limit lock count, lock escalation and log growth. [SQL Server locking
  guide](https://learn.microsoft.com/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-ver17#lock-escalation-with-optimized-locking)
- Read the plan before and after changing a query or index (`EXPLAIN`); estimated vs actual row counts show stale statistics or bad predicates. [PG
  EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)

## Security
- Pass every value as a bound parameter; never concatenate or interpolate user input into SQL text. Parameters are treated as literals, not code. [SQL
  injection](https://learn.microsoft.com/en-us/sql/relational-databases/security/sql-injection)
- Identifiers (table, column, sort direction) cannot be parameters: map them from an allow-list, or quote with the engine's quoting function (SQL Server
  `QUOTENAME`). [SQL injection](https://learn.microsoft.com/en-us/sql/relational-databases/security/sql-injection)
- Escape `LIKE` wildcards (`%`, `_`, and `[` on SQL Server) in user-supplied search text, or users can force full scans or broaden matches. [SQL
  injection](https://learn.microsoft.com/en-us/sql/relational-databases/security/sql-injection)
- Dynamic SQL inside a stored procedure is injectable unless parameterized (SQL Server `sp_executesql` with parameters); data stored earlier can inject when later
  concatenated. [SQL injection](https://learn.microsoft.com/en-us/sql/relational-databases/security/sql-injection)
- Application accounts get only the privileges they need (no DDL, no superuser); see [security](../cross-cutting/security.md) for credentials and secrets.

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Query returns no rows with `NOT IN (subquery)` | High | Subquery returns a NULL, so every comparison is unknown | `NOT EXISTS`, or `WHERE col IS NOT NULL` in the subquery. [PG](https://www.postgresql.org/docs/current/functions-comparisons.html) |
| Sums or counts too large after a join | High | Join fan-out on a one-to-many relation | Aggregate each side in a subquery, then join. [PG](https://www.postgresql.org/docs/current/sql-select.html) |
| `column "x" must appear in the GROUP BY clause or be used in an aggregate function` | Medium | Non-grouped column in select list | Add to `GROUP BY` or aggregate it. [PG](https://www.postgresql.org/docs/current/sql-select.html) |
| Page 2 repeats or skips rows | High | `LIMIT/OFFSET` without a unique `ORDER BY`, or concurrent changes | Unique `ORDER BY`; use keyset paging. [PG](https://www.postgresql.org/docs/current/queries-limit.html) |
| `could not serialize access due to concurrent update` / SQLSTATE 40001 | Medium | Snapshot or Serializable conflict | Retry the whole transaction. [PG](https://www.postgresql.org/docs/current/transaction-iso.html) |
| Deadlock victim (SQL Server error 1205) | Medium | Transactions lock rows in different orders | Same access order, short transactions, retry. [SQL Server deadlocks guide](https://learn.microsoft.com/sql/relational-databases/sql-server-deadlocks-guide) |
| Duplicate rows despite an existence check | High | Check-then-insert race | Unique constraint plus handling of the violation. [PG](https://www.postgresql.org/docs/current/transaction-iso.html) |
| `LEFT JOIN` returns only matched rows | High | Right-table filter in `WHERE` | Move the filter to `ON`. [PG](https://www.postgresql.org/docs/current/sql-select.html) |
| Full scan on an indexed column | Medium | Function or implicit conversion on the column | Sargable predicate or expression index. [PG](https://www.postgresql.org/docs/current/indexes-expressional.html) |
| Data altered or dropped via user input | Critical | String-built SQL | Bound parameters. [MS](https://learn.microsoft.com/en-us/sql/relational-databases/security/sql-injection) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `SELECT *` in application code | Name the columns | Schema changes break callers; extra I/O defeats covering indexes. [EF Core](https://learn.microsoft.com/ef/core/performance/efficient-querying) |
| `OFFSET n` paging on large tables | Keyset paging on a unique key | Skipped rows are still computed. [PG](https://www.postgresql.org/docs/current/queries-limit.html) |
| `col = NULL` | `col IS NULL` | Comparison with NULL is never true. [PG](https://www.postgresql.org/docs/current/functions-comparisons.html) |
| Reading a value, computing in code, writing it back | Single `UPDATE` expression or row lock | Lost update under concurrency. [MS](https://learn.microsoft.com/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-ver17#locking-and-row-versioning-basics) |
| Relying on insertion order or a clustered key as sort order | Explicit `ORDER BY` | No ordering guarantee without it. [PG](https://www.postgresql.org/docs/current/queries-limit.html) |
| Wide transactions held open over user input or network calls | Short transactions | Locks held, vacuum/log growth, deadlocks. [PG](https://www.postgresql.org/docs/current/explicit-locking.html) |
| Integrity only in application code | Constraints in the schema | Concurrent writers bypass checks. [PG](https://www.postgresql.org/docs/current/sql-createtable.html) |

## Edge cases
- Functional: `ANY` over an empty array is false and `ALL` is true; guard code that builds the array from user input.
  [PG](https://www.postgresql.org/docs/current/functions-comparisons.html)
- Functional: string comparison and `UNIQUE` depend on collation (case, accent, trailing spaces); `char(n)` pads and ignores trailing spaces. [PG character
  types](https://www.postgresql.org/docs/current/datatype-character.html)
- Functional: in SQL Server a failed statement rolls back only itself unless `XACT_ABORT` is ON, so the transaction can continue half-applied; set it ON. [SQL Server
  XACT_ABORT](https://learn.microsoft.com/sql/t-sql/statements/set-xact-abort-transact-sql?view=sql-server-ver17#remarks)
- Non-functional (reliability): every transaction needs a retry path for deadlock and serialization errors, and an upper bound on its duration. [PG
  locks](https://www.postgresql.org/docs/current/explicit-locking.html)
- Non-functional (migrations): add a column as nullable, backfill in batches, then add `NOT NULL`/constraints; drop or rename in a later release after code stops
  using the old name. [EF Core migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code)
- Non-functional (migrations): a rename implemented as drop+add loses data; use the engine's rename operation. [EF Core
  migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code)
- Non-functional (migrations): add constraints on existing data in two steps (create unchecked, then validate) where the engine supports it, to avoid long exclusive
  locks. [PG ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)
- Architecture: one place owns each table's writes; other services read through that owner or a replica, since cross-service transactions are not atomic. See
  [concurrency](../cross-cutting/concurrency.md).
- Architecture: test queries against the production engine; a different engine changes NULL ordering, collation and isolation. See
  [testing](../cross-cutting/testing.md).

## Verify
- `EXPLAIN` (PostgreSQL) and the SQL Server actual execution plan: confirm index seeks, estimated vs actual rows. [PG
  EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- Run migrations against a copy of production-size data and time the locks they take. [PG ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)
- Search the code base for `EXEC (`, `EXECUTE (` and string-built SQL, as the injection guide describes. [SQL
  injection](https://learn.microsoft.com/en-us/sql/relational-databases/security/sql-injection#review-code-for-sql-injection)
- Tests for NULL, empty-set, duplicate-key and concurrent-writer cases on the real engine. See [testing](../cross-cutting/testing.md).

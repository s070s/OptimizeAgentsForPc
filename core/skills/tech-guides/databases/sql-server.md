# SQL Server

Applies to: SQL Server 2022 (16.x) and later, compatibility level 160+, T-SQL. Related: [SQL](sql.md), [EF Core](ef-core.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md).

## Correctness
- Set `SET XACT_ABORT ON` in procedures and batches with transactions; by default a run-time error rolls back only the failing statement and the transaction
  continues. [SET XACT_ABORT][set-xact-abort]
- Use `THROW` (not `RAISERROR`) to raise errors: `THROW` honors `XACT_ABORT`; end the preceding statement with `;`.
  [THROW][throw]
- `TRY...CATCH` does not catch compile errors or object-name-resolution errors at the same level, severity 20+ connection-ending errors, or attentions (client
  disconnect, `KILL`).
  [TRY...CATCH](https://learn.microsoft.com/sql/t-sql/language-elements/try-catch-transact-sql?view=sql-server-ver17#errors-unaffected-by-a-trycatch-construct)
- In a `CATCH` block check `XACT_STATE()` before commit or rollback; with `XACT_ABORT ON` the transaction may be uncommittable.
  [TRY...CATCH](https://learn.microsoft.com/sql/t-sql/language-elements/try-catch-transact-sql?view=sql-server-ver17#examples)
- Use `datetime2` (or `date`, `time`, `datetimeoffset`) for new columns; `datetime` rounds to 1/300 s (about 3.33 ms) and starts at 1753-01-01.
  [datetime][datetime]
- Get UTC time with `SYSUTCDATETIME()` (`datetime2`, up to 7 digits); `GETDATE()` returns local server time with less precision.
  [SYSUTCDATETIME](https://learn.microsoft.com/sql/t-sql/functions/sysutcdatetime-transact-sql?view=sql-server-ver17)
- Prefix Unicode string literals with `N'...'`; without it the text goes through the database code page and characters can be lost. [nchar and
  nvarchar](https://learn.microsoft.com/sql/t-sql/data-types/nchar-and-nvarchar-transact-sql?view=sql-server-ver17#remarks)
- When types differ, the lower-precedence type converts to the higher: `int` beats `varchar`, so `@int + 'text'` fails with Msg 245 (`Conversion failed when
  converting the varchar value ...`). [Data type
  conversion][data-type-conversion]
- String comparison depends on collation: `_CI`/`_CS` (case) and `_AI`/`_AS` (accent) suffixes decide equality, `UNIQUE` and sort order; state `COLLATE` explicitly
  for case-sensitive lookups. [Collation
  terms][collation-terms]
- Comparing columns of different collations (for example a user table against a `#temp` table in `tempdb`) can fail with a collation conflict; specify the `COLLATE`
  clause in the query. [Database-level
  collations][collation-terms]
- `IDENTITY` guarantees neither uniqueness, consecutive values, nor no gaps (restarts, rollbacks, cache); put `PRIMARY KEY`/`UNIQUE` on the column.
  [IDENTITY][identity]
- A `SEQUENCE` is consumed even when the transaction rolls back; `NO CACHE` limits gaps to uncommitted transactions but they still occur. [CREATE
  SEQUENCE](https://learn.microsoft.com/sql/t-sql/statements/create-sequence-transact-sql?view=sql-server-ver17#remarks)
- Avoid `MERGE` for upserts under concurrency unless tested: add `HOLDLOCK` (SERIALIZABLE) to prevent unique-key violations between the match check and the insert.
  [MERGE concurrency][merge-concurrency]
- `MERGE` must end with `;` (error 10713 otherwise); `ON` should hold only match columns; filter rows in `WHEN ... AND` clauses; `NOLOCK`/`READUNCOMMITTED` hints are
  not allowed on its target. [MERGE][merge]
- `READPAST` with `WHEN NOT MATCHED THEN INSERT` can violate `UNIQUE` constraints; `IGNORE_DUP_KEY` is ignored by `MERGE`. [MERGE
  arguments][merge-arguments]
- `AFTER` triggers on a `MERGE` target fire once per action type, but `@@ROWCOUNT` inside the trigger is the total rows of the whole `MERGE`. [MERGE
  triggers](https://learn.microsoft.com/sql/t-sql/statements/merge-transact-sql?view=sql-server-ver17#trigger-implementation)
- Use the `OUTPUT` clause (with `$action` for `MERGE`) to read affected rows and generated keys instead of querying afterwards. [MERGE
  OUTPUT][merge-arguments]
- Handle deadlock victim error 1205 by retrying the whole transaction after a short randomized pause. [Deadlocks
  guide][deadlocks-guide]

## Performance
- Parameter sniffing: the plan is compiled for the first parameter values and reused; for skewed data it can be slow for other values. SQL Server 2022 Parameter
  Sensitive Plan optimization (compat 160+) addresses much of this automatically. [Parameter Sensitive
  Plan][parameter-sensitive-plan]
- Fix a proven sniffing regression per query with `OPTION (RECOMPILE)` (compiles every run, can be costly), `OPTIMIZE FOR`, `OPTIMIZE FOR UNKNOWN` or a Query Store
  hint; measure the whole workload first. [Parameter
  sensitivity](https://learn.microsoft.com/sql/relational-databases/query-processing-architecture-guide?view=sql-server-ver17#parameter-sensitivity)
- Copying a parameter into a local variable makes the optimizer use the average density instead of the actual value; it gives one plan for all values, good or bad.
  [Post-migration
  guide](https://learn.microsoft.com/sql/relational-databases/post-migration-validation-and-optimization-guide?view=sql-server-ver17#sensitivity-to-parameter-sniffing)
- Match parameter and variable types to column types (`varchar` column ↔ `varchar` parameter, `nvarchar` ↔ `nvarchar`); a conversion on the column side prevents an
  index seek. [Data type
  precedence][data-type-conversion]
- Comparing `varchar` with `nvarchar` converts the `varchar` side to `nvarchar` (type precedence); if the `varchar` is the column, the conversion applies to every
  row; with a SQL_ collation the column-side conversion forces a scan, with a Windows collation SQL Server can still seek via a computed range but estimates degrade.
  [Data type precedence][data-type-conversion]
- Under `READ_COMMITTED_SNAPSHOT` (RCSI), readers see the last committed version and do not block writers; code that relies on read locks for correctness must switch to
  `UPDLOCK`/`SERIALIZABLE` first. It needs `tempdb` space and is OFF by default (ON in Azure SQL Database). [Row
  versioning][row-versioning]
- Keep `AUTO_UPDATE_STATISTICS` ON; turning it off leaves plans on stale statistics. Check `sys.dm_db_stats_properties` for modification counts.
  [Statistics][statistics]
- Synchronous auto-update (default) waits for new statistics before compiling; `AUTO_UPDATE_STATISTICS_ASYNC` compiles with stale ones. Choose based on whether
  compile waits or stale plans hurt more. [Statistics
  options](https://learn.microsoft.com/sql/relational-databases/statistics/statistics?view=sql-server-ver17#statistics-options)
- Query Store is on by default for databases created on SQL Server 2022+; use it to find regressed queries and force a previous plan. [Query
  Store](https://learn.microsoft.com/sql/relational-databases/performance/monitoring-performance-by-using-the-query-store?view=sql-server-ver17#information-in-the-query-store)
- Delete or update big sets in batches (for example `DELETE TOP (n)` in a loop) to avoid lock escalation to a table lock. [Lock
  escalation](https://learn.microsoft.com/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-ver17#lock-escalation-with-optimized-locking)
- `MERGE` is not simple-parameterized: literals in its `ON`/`WHEN` clauses compile a new plan per value; pass parameters. [MERGE
  parameterization][merge-concurrency]
- Index the join columns of both `MERGE` source and target (unique if possible); avoid columnstore tables as `MERGE` targets. [MERGE
  indexes](https://learn.microsoft.com/sql/t-sql/statements/merge-transact-sql?view=sql-server-ver17)
- Scalar UDF inlining and table-variable deferred compilation need compat level 150+; keep compat at the version tested.
  [IQP](https://learn.microsoft.com/sql/relational-databases/performance/intelligent-query-processing-details?view=sql-server-ver17)

## Security
- Parameterize every statement (`SqlParameter` with explicit type and length, or `sp_executesql` with parameters); never concatenate input into T-SQL. [SQL
  injection][sql-injection]
- In dynamic SQL wrap object names in `QUOTENAME(@name)`; `QUOTENAME`/`REPLACE` output is silently truncated in too-small variables, which enables injection, so size
  buffers to fit or call them inside the `EXEC` string. [SQL injection][sql-injection]
- Stored procedures are not injection-safe if they concatenate their parameters into `EXEC (...)`. [SQL
  injection][sql-injection]
- `NEWSEQUENTIALID()` values are guessable; do not use them where the id must be unpredictable.
  [NEWSEQUENTIALID](https://learn.microsoft.com/sql/t-sql/functions/newsequentialid-transact-sql?view=sql-server-ver17)
- For secrets, connection strings and least privilege see [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Msg 1205 `Transaction ... was deadlocked ... chosen as the deadlock victim` | Medium | Conflicting lock order, long transactions, blocking reads | Same object order, short transactions, RCSI, retry. [Deadlocks](https://learn.microsoft.com/sql/relational-databases/sql-server-deadlocks-guide?view=sql-server-ver17#minimize-deadlocks) |
| Msg 245 `Conversion failed when converting the varchar value ...` | High | Implicit conversion by type precedence | Explicit `CAST`/matching types. [Conversion][data-type-conversion] |
| Error 10713 (`MERGE` not terminated by a semicolon) | Low | Missing terminator | Add `;`. [MERGE][merge] |
| Duplicate-key error from concurrent `MERGE` upserts | High | Match check and insert are not atomic | `WITH (HOLDLOCK)` on the target, or unique index and retry. [MERGE][merge-concurrency] |
| Query fast for some values, slow for others | Medium | Parameter-sensitive cached plan | PSP (compat 160), `RECOMPILE`, Query Store hint. [PSP][parameter-sensitive-plan] |
| Index scan instead of seek, implicit-conversion warning in the plan | Medium | Column converted due to parameter type | Align parameter type to the column. [Conversion][data-type-conversion] |
| Collation conflict error in a comparison or join | Medium | Different collations compared (often against `tempdb`) | `COLLATE` clause in the query. [Collation][collation-terms] |
| Rows missing or counted twice in a `NOLOCK` report | High | Dirty/inconsistent reads while pages move | Use RCSI or `SNAPSHOT`, remove hint. [Table hints][table-hints] |
| Snapshot transaction rolled back on commit | Medium | Update conflict with a concurrent change | Retry; `UPDLOCK` on the read. [Snapshot isolation][snapshot-isolation] |
| Gaps or jumps in identity values | Low | Rollbacks, failed inserts, restarts, caching | Accept gaps; do not use identity as a gap-free counter. [IDENTITY][identity] |
| Transaction half-applied after an error | High | `XACT_ABORT` OFF | `SET XACT_ABORT ON`. [XACT_ABORT][set-xact-abort] |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `WITH (NOLOCK)` / `READ UNCOMMITTED` for speed | RCSI or `SNAPSHOT` | Reads uncommitted data, duplicates or skips rows; still takes `Sch-S` locks. [Table hints][table-hints] |
| `datetime` for new columns | `datetime2` / `datetimeoffset` | Larger range, precision, standard-aligned. [datetime][datetime] |
| `RAISERROR` for new code | `THROW` | Honors `XACT_ABORT`, rethrows original error. [THROW][throw] |
| `WITH RECOMPILE` on every procedure | Target the single sniffed statement with `OPTION (RECOMPILE)` | Whole-procedure recompiles cost CPU. [Recompile a procedure](https://learn.microsoft.com/sql/relational-databases/stored-procedures/recompile-a-stored-procedure?view=sql-server-ver17#recommendations) |
| `EXEC('...' + @input)` | `sp_executesql` with parameters | Injection. [SQL injection][sql-injection] |
| `MERGE` everywhere | Discrete `INSERT`/`UPDATE`/`DELETE` when concurrency is heavy or the logic is simple | `MERGE` can add complex concurrency problems. [MERGE][merge-concurrency] |
| `AUTO_UPDATE_STATISTICS OFF` | Keep ON; add targeted manual updates | Stale statistics, bad plans. [Statistics][statistics] |
| Trace flags 1204/1222 for deadlock capture | `system_health` `xml_deadlock_report` event | Flags can cost performance. [Deadlock tools](https://learn.microsoft.com/sql/relational-databases/sql-server-deadlocks-guide?view=sql-server-ver17#deadlock-information-tools) |

## Edge cases
- Functional: `MERGE ... TOP` applies actions to unordered joined rows; batches can insert duplicates unless each batch targets only new rows. [MERGE
  TOP][merge-concurrency]
- Functional: `MERGE` with no source rows cannot reference source columns in `WHEN NOT MATCHED BY SOURCE` actions (error 207). [MERGE
  arguments][merge-arguments]
- Functional: changing a database's collation later can clash with `tempdb`; changing the server collation requires rebuilding `master`.
  [Collation][collation-terms]
- Functional: `datetimeoffset` ↔ string conversion needs two-digit `HH:mm` offsets (`-08:00`). [CAST and
  CONVERT](https://learn.microsoft.com/sql/t-sql/functions/cast-and-convert-transact-sql?view=sql-server-ver17#implicit-conversions)
- Non-functional: RCSI statement-level snapshots can return data committed after the statement started when a UDF is used inside it. [Row
  versioning][row-versioning]
- Non-functional: `SERIALIZABLE`/`HOLDLOCK` holds range locks to transaction end; use only on the narrow statement that needs it. [MERGE
  concurrency][merge-concurrency]
- Non-functional: after a deadlock the whole transaction is rolled back; retry the entire unit of work, not the last statement. [Deadlocks
  guide][deadlocks-guide]
- Architecture: upgrade the engine first, keep the old compat level while Query Store records a baseline, then raise compat and force plans for regressions. [Query
  Store upgrade](https://learn.microsoft.com/sql/relational-databases/performance/query-store-usage-scenarios?view=sql-server-ver17#a-b-testing)
- Architecture: replication-published tables, queued updating subscriptions and `MERGE` do not mix.
  [MERGE][merge]

## Verify
- Actual execution plan: look for implicit-conversion warnings, scans where seeks are expected, estimated vs actual rows, spills. [Statistics
  info](https://learn.microsoft.com/sql/relational-databases/statistics/statistics?view=sql-server-ver17#determine-which-statistics-the-query-optimizer-used)
- Query Store reports (Regressed Queries, Plan Summary) and `sys.dm_db_stats_properties` for statistics age. [Query
  Store](https://learn.microsoft.com/sql/relational-databases/performance/monitoring-performance-by-using-the-query-store?view=sql-server-ver17#use-the-regressed-queries-feature)
- Read deadlock graphs from the default `system_health` session (`xml_deadlock_report`).
  [system_health](https://learn.microsoft.com/sql/relational-databases/extended-events/use-the-system-health-session?view=sql-server-ver17)
- Review code for `NOLOCK`, `READUNCOMMITTED`, `EXEC (`, `RAISERROR`, `datetime` columns and `MERGE` without `HOLDLOCK`. [Snapshot
  isolation][snapshot-isolation]
- Test concurrent upserts and deadlock retries against a real SQL Server instance. See [testing](../cross-cutting/testing.md).

[set-xact-abort]: https://learn.microsoft.com/sql/t-sql/statements/set-xact-abort-transact-sql?view=sql-server-ver17#remarks
[throw]: https://learn.microsoft.com/sql/t-sql/language-elements/throw-transact-sql?view=sql-server-ver17#differences-between-raiserror-and-throw
[datetime]: https://learn.microsoft.com/sql/t-sql/data-types/datetime-transact-sql?view=sql-server-ver17
[data-type-conversion]: https://learn.microsoft.com/sql/t-sql/data-types/data-type-conversion-database-engine?view=sql-server-ver17#implicit-and-explicit-conversion
[collation-terms]: https://learn.microsoft.com/sql/relational-databases/collations/collation-and-unicode-support?view=sql-server-ver17#collation-terms
[identity]: https://learn.microsoft.com/sql/t-sql/statements/create-table-transact-sql-identity-property?view=sql-server-ver17#remarks
[merge-concurrency]: https://learn.microsoft.com/sql/t-sql/statements/merge-transact-sql?view=sql-server-ver17#concurrency-considerations-for-merge
[merge]: https://learn.microsoft.com/sql/t-sql/statements/merge-transact-sql?view=sql-server-ver17#remarks
[merge-arguments]: https://learn.microsoft.com/sql/t-sql/statements/merge-transact-sql?view=sql-server-ver17#arguments
[deadlocks-guide]: https://learn.microsoft.com/sql/relational-databases/sql-server-deadlocks-guide?view=sql-server-ver17#handle-deadlocks
[parameter-sensitive-plan]: https://learn.microsoft.com/sql/relational-databases/performance/parameter-sensitive-plan-optimization?view=sql-server-ver17#considerations
[row-versioning]: https://learn.microsoft.com/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-ver17#locking-and-row-versioning-basics
[statistics]: https://learn.microsoft.com/sql/relational-databases/statistics/statistics?view=sql-server-ver17#when-to-update-statistics
[sql-injection]: https://learn.microsoft.com/sql/relational-databases/security/sql-injection
[table-hints]: https://learn.microsoft.com/sql/t-sql/queries/hints-transact-sql-table?view=sql-server-ver17#arguments
[snapshot-isolation]: https://learn.microsoft.com/sql/connect/ado-net/sql/snapshot-isolation-sql-server?view=sql-server-ver17

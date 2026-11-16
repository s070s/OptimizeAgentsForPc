# PostgreSQL

Applies to: PostgreSQL 17 and 18 (rules marked 18 changed or were documented in 18). Related: [SQL](sql.md), [EF Core](ef-core.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md).

## Correctness
- Each statement sees a snapshot taken at its start in Read Committed (default); a transaction in Repeatable Read sees one snapshot from its first statement. Readers
  never block writers. [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Read Uncommitted behaves as Read Committed; Repeatable Read is snapshot isolation and still permits serialization anomalies (write skew); Serializable (SSI) does
  not. [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Repeatable Read and Serializable can fail with `could not serialize access ...` (SQLSTATE `40001`); retry the entire transaction.
  [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Under Read Committed, `INSERT ... ON CONFLICT` and `MERGE` have their own concurrency outcomes; `MERGE` raises a unique violation on a duplicate-key race instead
  of re-evaluating `MATCHED`. [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Unique violations can still occur from overlapping inserts even after a `SELECT` existence check; this is not safe below Serializable (and under Serializable only if every inserter checks first); rely on the unique constraint and handle the violation.
  [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- Use `timestamptz` for real-world instants (stored as UTC, displayed in the session `TimeZone`); `timestamp` stores the literal wall-clock value and ignores any
  offset in the input. [Date/time types](https://www.postgresql.org/docs/current/datatype-datetime.html)
- `TIMESTAMP '2004-10-19 10:23:54+02'` silently drops the `+02`; write `TIMESTAMP WITH TIME ZONE '...'` or use `timestamptz` literals. [Date/time
  types](https://www.postgresql.org/docs/current/datatype-datetime.html)
- Zone abbreviations are fixed offsets (`EST` is always UTC-5); use full names (`America/New_York`) for DST-aware conversion. Avoid `time with time zone`. [Date/time
  types](https://www.postgresql.org/docs/current/datatype-datetime.html)
- `varchar(n)`, `text` keep trailing spaces; `char(n)` pads and ignores trailing spaces in comparison. Overlong values error, but an explicit cast `::varchar(5)`
  truncates silently. [Character types](https://www.postgresql.org/docs/current/datatype-character.html)
- Strings cannot contain the NUL character (code 0) in any text type. [Character types](https://www.postgresql.org/docs/current/datatype-character.html)
- `GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY` is the SQL-standard form; `serial` is shorthand for `integer NOT NULL DEFAULT nextval(...)`; it accepts explicit values and its sequence is only loosely tied to the column. [CREATE
  TABLE](https://www.postgresql.org/docs/current/sql-createtable.html)
- Neither identity nor serial is unique or gap-free (rollbacks, crashes, caching); add `PRIMARY KEY`/`UNIQUE`. `ALWAYS` rejects explicit values unless `OVERRIDING
  SYSTEM VALUE`. [CREATE TABLE](https://www.postgresql.org/docs/current/sql-createtable.html)
- Identity is not inherited through `INHERITS`; `LIKE ... INCLUDING IDENTITY` creates a new sequence, not a shared one. [CREATE
  TABLE](https://www.postgresql.org/docs/current/sql-createtable.html)
- Job queues: `SELECT ... FOR UPDATE SKIP LOCKED` lets workers claim different rows; the result is an intentionally inconsistent view, so use it only for queue-like
  tables. [SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- A prepared statement lives for the session only and is not shared between clients; it must be re-prepared on a new connection.
  [PREPARE](https://www.postgresql.org/docs/current/sql-prepare.html)

## Performance
- MVCC leaves dead row versions after `UPDATE`/`DELETE`; `VACUUM` reclaims them, updates the visibility map (index-only scans) and prevents transaction ID
  wraparound. Keep autovacuum enabled. [Routine vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)
- Standard `VACUUM` runs alongside reads and writes; `VACUUM FULL` rewrites the table under `ACCESS EXCLUSIVE` and needs extra disk space. [Routine
  vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)
- Long-open transactions (including `idle in transaction`) stop vacuum removing recently dead rows and cause bloat; set `idle_in_transaction_session_timeout`.
  [Client config](https://www.postgresql.org/docs/current/runtime-config-client.html)
- Autovacuum triggers on dead-row thresholds (`autovacuum_vacuum_threshold + scale_factor × reltuples`) and does not analyze partitioned tables; per-table storage
  parameters override the globals. [Routine vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)
- Index types: B-tree (default; `< <= = >= >`, `BETWEEN`, `IS NULL`, sorted output, `LIKE 'prefix%'` only with C collation or a `text_pattern_ops` index), Hash (`=` only), GiST/SP-GiST (geometry, nearest-neighbor),
  GIN (arrays, multi-valued), BRIN (large tables whose values correlate with physical order). [Index
  types](https://www.postgresql.org/docs/current/indexes-types.html)
- Multicolumn B-tree: equality on leading columns (plus one range) bounds the scan; later columns only filter. PostgreSQL 18 adds skip scan, used when the leading
  column has few distinct values. [Multicolumn indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html)
- `WHERE lower(col) = ...` needs an index on `lower(col)`; the expression is evaluated on writes, not on lookups. [Expression
  indexes](https://www.postgresql.org/docs/current/indexes-expressional.html)
- `INCLUDE` columns enable index-only scans but cannot be used in search conditions and bloat the index. [CREATE
  INDEX](https://www.postgresql.org/docs/current/sql-createindex.html)
- Use `EXPLAIN (ANALYZE, BUFFERS)`; `ANALYZE` executes the statement, so wrap writes in `BEGIN; ... ROLLBACK;`. The PG 18 docs state `ANALYZE` enables `BUFFERS`
  implicitly. [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- In `EXPLAIN ANALYZE`, actual time is a per-loop average (multiply by `loops`); estimates differ from actuals legitimately under `LIMIT`, merge joins and bitmap
  nodes. [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- Prepared statements parse once; the plan is custom for the first 5 executions, then generic if its estimated cost is not much higher (`plan_cache_mode = auto`).
  Skewed data can need `force_custom_plan`. [PREPARE](https://www.postgresql.org/docs/current/sql-prepare.html)
- `text` and `varchar(n)` perform the same; `char(n)` is usually the slowest because of padding. [Character
  types](https://www.postgresql.org/docs/current/datatype-character.html)
- Each connection is a backend process sized into shared resources by `max_connections` (default usually 100, set at server start); cap application pools below it
  and leave the superuser-reserved slots. [Connection settings](https://www.postgresql.org/docs/current/runtime-config-connection.html)
- Serializable performance: declare read-only transactions `READ ONLY`, keep transactions small, limit concurrent connections.
  [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)

## Security
- Use bound parameters (extended protocol / driver parameters, or `PREPARE`/`EXECUTE`); never build SQL text from input. See [security](../cross-cutting/security.md)
  and [SQL](sql.md).
- Roles used by applications should lack superuser and DDL rights; `max_connections` reserves slots (`superuser_reserved_connections`, default 3) so administrators
  can still log in when it is exhausted. [Connection settings](https://www.postgresql.org/docs/current/runtime-config-connection.html)
- Set `statement_timeout` and `lock_timeout` per role or session (not globally in `postgresql.conf`) to bound runaway or blocked statements. [Client
  config](https://www.postgresql.org/docs/current/runtime-config-client.html)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `database is not accepting commands that assign new transaction IDs to avoid wraparound data loss` | Critical | Autovacuum could not freeze old rows in time | End old prepared transactions/long transactions, drop stale replication slots, run database-wide `VACUUM`. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html) |
| `WARNING: database "x" must be vacuumed within N transactions` | High | Within 40M XIDs of wraparound | Same remedies; check autovacuum config. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html) |
| `could not serialize access due to concurrent update` / `... read/write dependencies among transactions` | Medium | Snapshot conflict at Repeatable Read / Serializable | Retry the whole transaction. [Isolation](https://www.postgresql.org/docs/current/transaction-iso.html) |
| DDL hangs and then everything queues behind it | High | `ACCESS EXCLUSIVE` request waits for a long transaction; later queries wait behind it | `SET lock_timeout`, retry in a quiet window, end long transactions. [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html) |
| `CREATE INDEX CONCURRENTLY` leaves an `INVALID` index | Medium | Build failed (deadlock, uniqueness violation) | Drop it and re-run, or `REINDEX INDEX CONCURRENTLY`. [CREATE INDEX](https://www.postgresql.org/docs/current/sql-createindex.html) |
| `CREATE INDEX CONCURRENTLY cannot run inside a transaction block` | Low | Run within `BEGIN` or a migration wrapper transaction | Run outside a transaction. [CREATE INDEX](https://www.postgresql.org/docs/current/sql-createindex.html) |
| `value too long for type character varying(n)` | Medium | Length exceeds `n` | Validate length; widen the column. [Character types](https://www.postgresql.org/docs/current/datatype-character.html) |
| Times shifted by hours | High | `timestamp` vs `timestamptz` mix-up or session `TimeZone` | Use `timestamptz`; set `TimeZone` explicitly. [Date/time](https://www.postgresql.org/docs/current/datatype-datetime.html) |
| Bloated tables, slow scans | Medium | Dead rows not vacuumed (long transactions, disabled autovacuum) | Fix blockers, tune per-table autovacuum. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html) |
| New connections refused (only superuser slots left) | High | `max_connections` minus reserved slots reached | Pool connections; lower per-app pool size. [Connections](https://www.postgresql.org/docs/current/runtime-config-connection.html) |
| Duplicate key from identity column after data load | Medium | Explicit values inserted without advancing the sequence | Advance the sequence past `max(id)`; use `ALWAYS`. [CREATE TABLE](https://www.postgresql.org/docs/current/sql-createtable.html) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `CREATE INDEX` on a busy table | `CREATE INDEX CONCURRENTLY` | Plain build takes `SHARE`, blocking writes. [Locking](https://www.postgresql.org/docs/current/explicit-locking.html) |
| `ALTER TABLE ... ADD CONSTRAINT` validated in one step | `ADD ... NOT VALID`, then `VALIDATE CONSTRAINT` | Validation then takes only `SHARE UPDATE EXCLUSIVE`. [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html) |
| `SET NOT NULL` on a big table directly | Add and validate a `CHECK (col IS NOT NULL)` first | `SET NOT NULL` scans unless a valid check proves it. [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html) |
| `serial` in new schemas | `GENERATED ... AS IDENTITY` | Standard, sequence tied to the column. [CREATE TABLE](https://www.postgresql.org/docs/current/sql-createtable.html) |
| `char(n)` | `text` or `varchar` | Padding, surprising comparisons, slower. [Character types](https://www.postgresql.org/docs/current/datatype-character.html) |
| `time with time zone` | `timestamptz` | An offset without a date cannot track DST. [Date/time](https://www.postgresql.org/docs/current/datatype-datetime.html) |
| `VACUUM FULL` as routine maintenance | Regular `VACUUM` / autovacuum | `FULL` locks the table exclusively. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html) |
| Disabling autovacuum | Tune thresholds per table | Wraparound and bloat. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html) |
| `statement_timeout` in `postgresql.conf` | Set per role/session | Affects every session. [Client config](https://www.postgresql.org/docs/current/runtime-config-client.html) |

## Edge cases
- Functional: `ADD COLUMN` with a non-volatile `DEFAULT` is metadata-only; a volatile default, stored generated column, identity column or constrained domain
  rewrites the table. [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)
- Functional: `ALTER COLUMN TYPE` usually rewrites table and indexes; `text` ↔ `varchar` avoids index rebuilds; rewrites are not MVCC-safe for older snapshots.
  [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)
- Functional: `CREATE INDEX CONCURRENTLY` is unsupported on partitioned tables (build per partition, then a metadata-only parent index) and only one concurrent build
  per table runs. [CREATE INDEX](https://www.postgresql.org/docs/current/sql-createindex.html)
- Functional: a failed concurrent unique index build keeps enforcing uniqueness while invalid. [CREATE
  INDEX](https://www.postgresql.org/docs/current/sql-createindex.html)
- Functional: `sum`/`array_agg` over zero rows return NULL; `array_agg` keeps NULL elements.
  [Aggregates](https://www.postgresql.org/docs/current/functions-aggregate.html)
- Non-functional: wraparound protection is per table via `relfrozenxid`; `autovacuum_freeze_max_age` (default 200M) forces anti-wraparound autovacuum even when
  autovacuum is disabled. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)
- Non-functional: prepared transactions and replication slots can hold back freezing and cleanup indefinitely; monitor `pg_prepared_xacts` and
  `pg_replication_slots`. [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)
- Non-functional: poolers that give a client a different server connection per transaction can lose session-scoped prepared statements, because they live per
  session. [PREPARE](https://www.postgresql.org/docs/current/sql-prepare.html)
- Non-functional: deadlocks abort one transaction unpredictably; lock objects in a consistent order and retry. [Explicit
  locking](https://www.postgresql.org/docs/current/explicit-locking.html)
- Architecture: standby `max_connections` must be at least the primary's, or queries on the standby are refused.
  [Connections](https://www.postgresql.org/docs/current/runtime-config-connection.html)

## Verify
- `EXPLAIN (ANALYZE, BUFFERS)` inside a rolled-back transaction for writes. [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- Inspect `pg_stat_activity` for `idle in transaction`, anti-wraparound autovacuum workers, and blockers; `pg_locks` for lock waits.
  [Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)
- `\d table` shows `INVALID` indexes and constraints marked `NOT VALID`. [CREATE INDEX](https://www.postgresql.org/docs/current/sql-createindex.html)
- Rehearse each DDL migration on a production-size copy with `lock_timeout` set, noting which lock level it takes. [ALTER
  TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)
- `pg_test_timing` when `EXPLAIN ANALYZE` timing overhead looks large. [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
- Test against real PostgreSQL, not SQLite or an in-memory fake. See [testing](../cross-cutting/testing.md).

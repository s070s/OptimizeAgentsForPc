# SQLite

Applies to: SQLite 3.37+ (STRICT tables; the guide targets 3.4x releases, EF Core's SQLite provider requires 3.46.1+). Related: [SQL](sql.md), [EF Core](ef-core.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [concurrency](../cross-cutting/concurrency.md), [testing](../cross-cutting/testing.md).

## Correctness
- `PRAGMA foreign_keys = ON` must be run on every new connection; it is OFF by default, is per-connection, and is a silent no-op inside an open transaction. [Foreign
  keys](https://sqlite.org/foreignkeys.html)
- The parent key of a foreign key must be the primary key or covered by a `UNIQUE` constraint/index (not the rowid); otherwise DML fails with "foreign key mismatch".
  [Foreign keys](https://sqlite.org/foreignkeys.html)
- Deferred constraints (`DEFERRABLE INITIALLY DEFERRED`) are checked at `COMMIT`; in autocommit mode they behave as immediate. [Foreign
  keys](https://sqlite.org/foreignkeys.html)
- Types are flexible: the value carries its storage class and column affinity is only a preference, so any column except `INTEGER PRIMARY KEY` can hold any type.
  [Datatypes](https://sqlite.org/datatype3.html)
- Declare tables `STRICT` (3.37.0+) to enforce `INT`, `INTEGER`, `REAL`, `TEXT`, `BLOB`, `ANY`; a value that cannot be converted losslessly fails with
  `SQLITE_CONSTRAINT_DATATYPE`. [STRICT tables](https://sqlite.org/stricttables.html)
- In STRICT tables every column needs a declared type, and `PRIMARY KEY` columns are implicitly `NOT NULL`; `ANY` stores values unchanged. [STRICT
  tables](https://sqlite.org/stricttables.html)
- Affinity is derived from the declared type text: contains `INT` → INTEGER; `CHAR`/`CLOB`/`TEXT` → TEXT (so `VARCHAR(10)` does not limit length); `BLOB` or none →
  BLOB; `REAL`/`FLOA`/`DOUB` → REAL; otherwise NUMERIC. [Datatypes](https://sqlite.org/datatype3.html)
- `INTEGER PRIMARY KEY` is an alias of the rowid; `INT PRIMARY KEY` is not. [STRICT tables](https://sqlite.org/stricttables.html)
- Sort order across storage classes: NULL < numbers < TEXT < BLOB; comparisons may apply affinity to one side first, so compare like types.
  [Datatypes](https://sqlite.org/datatype3.html)
- Without `AUTOINCREMENT`, new rowids come from the current maximum, so ids of deleted rows can be reused; `AUTOINCREMENT` never reuses but adds cost per insert.
  [AUTOINCREMENT](https://sqlite.org/autoinc.html)
- `INSERT OR REPLACE` deletes the conflicting row and inserts a new one (delete triggers fire only with recursive triggers enabled); use a plain `UPDATE` when the
  row must be kept. [Conflict resolution](https://sqlite.org/lang_conflict.html)
- Division by zero returns NULL rather than an error. [Datatypes](https://sqlite.org/datatype3.html)
- `BEGIN` does not nest; use `SAVEPOINT`/`RELEASE` for nested units of work. [Transactions](https://sqlite.org/lang_transaction.html)
- A write transaction that started as a read (`DEFERRED`, the default) fails with `SQLITE_BUSY` when upgrading if another connection wrote meanwhile; use `BEGIN
  IMMEDIATE` for transactions that will write. [Isolation](https://sqlite.org/isolation.html)
- Schema changes beyond rename, add column and (restricted) drop column use the 12-step rebuild: `foreign_keys=OFF`, transaction, create new table, copy, drop old,
  rename new, recreate indexes/views/triggers, `foreign_key_check`, commit. [ALTER TABLE](https://sqlite.org/lang_altertable.html)
- `ADD COLUMN` cannot add `PRIMARY KEY`/`UNIQUE`, a non-constant default, or `NOT NULL` without a non-NULL default; `DROP COLUMN` fails for indexed, keyed, or
  referenced columns. [ALTER TABLE](https://sqlite.org/lang_altertable.html)

## Performance
- Each statement outside a transaction is its own transaction and syncs to disk; wrap bulk writes in one `BEGIN ... COMMIT` so the commit cost is paid once per
  batch. [FAQ](https://sqlite.org/faq.html)
- Use WAL (`PRAGMA journal_mode=WAL`) when readers and a writer run concurrently: readers do not block the writer or vice versa; it persists in the file.
  [WAL](https://sqlite.org/wal.html)
- Automatic checkpoints run at about 1000 pages (`wal_autocheckpoint`) and are PASSIVE; a long-running read transaction can stop the WAL from being reset and it
  keeps growing. Keep read transactions short. [WAL](https://sqlite.org/wal.html)
- The WAL file is reused, not shrunk, after a checkpoint unless `journal_size_limit` is set; run explicit `RESTART`/`TRUNCATE` checkpoints at quiet times.
  [WAL](https://sqlite.org/wal.html)
- `PRAGMA synchronous=NORMAL` in WAL mode never corrupts but a committed transaction can be lost on power loss; `FULL` makes commits durable; `OFF` can corrupt on
  power loss. [PRAGMA](https://sqlite.org/pragma.html)
- Run `PRAGMA optimize` before closing short-lived connections (and periodically on long-lived ones) to keep planner statistics fresh.
  [PRAGMA](https://sqlite.org/pragma.html)
- Avoid `AUTOINCREMENT` unless ids must never be reused; it makes each insert do more work. [AUTOINCREMENT](https://sqlite.org/autoinc.html)

## Security
- Bind values with `sqlite3_bind_*` / driver parameters; never concatenate input into SQL. See [security](../cross-cutting/security.md).
- The `-wal` and `-shm` files hold committed data and must be protected like the database file; a read-only WAL database also needs a writable directory or existing
  `-shm`/`-wal` files. [WAL](https://sqlite.org/wal.html)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `SQLITE_BUSY` (`database is locked`) | High | Another connection holds a conflicting lock; second writer; read→write upgrade | Set a busy timeout, `BEGIN IMMEDIATE` for writes, short transactions, one writer connection. [Locking](https://sqlite.org/lockingv3.html) |
| `SQLITE_BUSY_SNAPSHOT` | High | Read transaction tried to write after another connection committed | Roll back and restart; start with `BEGIN IMMEDIATE`. [Isolation](https://sqlite.org/isolation.html) |
| `SQLITE_CONSTRAINT_DATATYPE` | Medium | Value not convertible to a STRICT column type | Validate and convert before insert. [STRICT tables](https://sqlite.org/stricttables.html) |
| `foreign key mismatch` | Medium | Parent key not unique/primary | Add `UNIQUE`/primary key on parent columns. [Foreign keys](https://sqlite.org/foreignkeys.html) |
| Orphan rows despite `FOREIGN KEY` declarations | High | `foreign_keys` pragma off on that connection | Enable per connection; verify with `PRAGMA foreign_key_check`. [Foreign keys](https://sqlite.org/foreignkeys.html) |
| Database corrupt or committed rows missing after copying/moving the file | Critical | `-wal` file separated from the database file | Copy/move with the `-wal` file, or checkpoint and close first. [WAL](https://sqlite.org/wal.html) |
| Corruption or "locked" errors on a network share | Critical | Network file systems have unreliable locking and sync | Keep the file on local disk; use a client/server DB for shared access. [Network use](https://sqlite.org/useovernet.html) |
| WAL file keeps growing | Medium | Overlapping readers prevent checkpoint reset, or checkpoints disabled | Close idle read transactions; checkpoint. [WAL](https://sqlite.org/wal.html) |
| `SQLITE_FULL` on insert with `AUTOINCREMENT` | Medium | Maximum rowid reached | Use a different key scheme. [AUTOINCREMENT](https://sqlite.org/autoinc.html) |
| Ids reused after deletes | Medium | No `AUTOINCREMENT`; rowid from current max | Use `AUTOINCREMENT` or a separate non-reused key. [AUTOINCREMENT](https://sqlite.org/autoinc.html) |
| Crash or corruption when sharing one connection across threads | Critical | Library compiled/opened in single-thread or multi-thread mode | Use serialized mode or one connection per thread. [Threads](https://sqlite.org/threadsafe.html) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Relying on `FOREIGN KEY` clauses without the pragma | `PRAGMA foreign_keys=ON` on every connection | Enforcement is off by default. [Foreign keys](https://sqlite.org/foreignkeys.html) |
| One autocommit insert per row | One transaction per batch | Commit cost per statement. [FAQ](https://sqlite.org/faq.html) |
| `INSERT OR REPLACE` to "update" | `UPDATE` | REPLACE deletes the old row. [Conflict](https://sqlite.org/lang_conflict.html) |
| Untyped columns and `VARCHAR(n)` for validation | `STRICT` tables with `CHECK` constraints | Affinity does not enforce types or lengths. [Datatypes](https://sqlite.org/datatype3.html) |
| `PRAGMA synchronous=OFF` for durable data | `NORMAL` (WAL) or `FULL` | Power loss can corrupt or lose commits. [PRAGMA](https://sqlite.org/pragma.html) |
| Renaming a table first when rebuilding | Create new, copy, drop old, rename new | Renaming the old table first can corrupt references. [ALTER TABLE](https://sqlite.org/lang_altertable.html) |
| Deleting the `-wal` file by hand | Open and cleanly close the database | The WAL is part of the database state. [WAL](https://sqlite.org/wal.html) |
| Sharing a database file over SMB/NFS between machines | Local file, or a client/server database | Locking bugs and unreliable sync. [Network use](https://sqlite.org/useovernet.html) |

## Edge cases
- Functional: `PRAGMA busy_timeout` (milliseconds) installs a per-connection busy handler that replaces any previous handler; after the time passes, `SQLITE_BUSY` is
  returned. A value of 0 or less disables it. [busy_timeout](https://sqlite.org/c3ref/busy_timeout.html)
- Functional: in rollback-journal mode, `COMMIT` can return `SQLITE_BUSY` while other connections hold read locks; the transaction stays open and can be retried.
  [Transactions](https://sqlite.org/lang_transaction.html)
- Functional: in rollback-journal mode two connections that both hold `SHARED` and want to write block each other: one gets `RESERVED`, cannot reach `EXCLUSIVE`
  while the other holds `SHARED`, and the other's write fails with `SQLITE_BUSY`. [Locking](https://sqlite.org/lockingv3.html)
- Functional: within one connection earlier uncommitted writes are visible to later reads; changing a table while a `SELECT` on it is running is undefined.
  [Isolation](https://sqlite.org/isolation.html)
- Functional: a statement is only finished when reset or finalized; unreset statements keep implicit transactions open.
  [Transactions](https://sqlite.org/lang_transaction.html)
- Non-functional: serialized mode is the default build (`SQLITE_THREADSAFE=1`); in multi-thread mode no connection or prepared statement may be used by two threads
  at the same time. Check with `sqlite3_threadsafe()`. [Threads](https://sqlite.org/threadsafe.html)
- Non-functional: do not carry an open connection across `fork()`. [FAQ](https://sqlite.org/faq.html)
- Non-functional: WAL needs all processes on the same host (shared wal-index in memory); a read-only WAL database needs existing `-shm`/`-wal` files or a writable
  directory. [WAL](https://sqlite.org/wal.html)
- Non-functional: switch to `DELETE` journal mode before placing a database on read-only media. [WAL](https://sqlite.org/wal.html)
- Architecture: one writer at a time is inherent; design write paths as short transactions or funnel them through one writer.
  [Isolation](https://sqlite.org/isolation.html)
- Architecture: SQLite before 3.37.0 cannot read a database with STRICT tables; if forced via `writable_schema`, run `PRAGMA integrity_check` in 3.37+ to find bad types.
  [STRICT tables](https://sqlite.org/stricttables.html)

## Verify
- `PRAGMA foreign_keys;` returns 1 on each connection; `PRAGMA foreign_key_check;` lists violations. [Foreign keys](https://sqlite.org/foreignkeys.html)
- `PRAGMA integrity_check;` returns `ok` and does not check foreign keys; `quick_check` is faster but skips `UNIQUE` and index-content checks; both verify STRICT
  column types. [PRAGMA](https://sqlite.org/pragma.html)
- `PRAGMA journal_mode;` returns `wal`; `PRAGMA wal_checkpoint(...)` and the `-wal` file size show checkpoint health. [WAL](https://sqlite.org/wal.html)
- `sqlite3_threadsafe()` reports the compile-time threading mode. [Threads](https://sqlite.org/threadsafe.html)
- Stress-test writers with the real concurrency pattern and a realistic busy timeout. See [testing](../cross-cutting/testing.md).

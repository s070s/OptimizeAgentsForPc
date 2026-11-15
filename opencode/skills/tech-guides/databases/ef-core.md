# Entity Framework Core

Applies to: EF Core 10 (.NET 10); version-specific rules name the version. Related: [SQL](sql.md), [SQL Server](sql-server.md), [PostgreSQL](postgresql.md), [SQLite](sqlite.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [concurrency](../cross-cutting/concurrency.md), [testing](../cross-cutting/testing.md).

## Correctness
- A `DbContext` is a short unit of work: create, query/track, change, `SaveChanges`, dispose. Register with `AddDbContext` (scoped, one per request). [DbContext
  lifetime](https://learn.microsoft.com/ef/core/dbcontext-configuration/#the-dbcontext-lifetime)
- A `DbContext` is not thread-safe and does not support parallel operations: `await` every async call immediately and use one context per parallel task
  (`IDbContextFactory` or a new scope). [Threading](https://learn.microsoft.com/ef/core/dbcontext-configuration/#avoiding-dbcontext-threading-issues)
- An `InvalidOperationException` thrown by EF Core code can leave the context unrecoverable; discard that context. [DbContext
  lifetime](https://learn.microsoft.com/ef/core/dbcontext-configuration/#the-dbcontext-lifetime)
- Queries returning entities are tracking by default: changes are saved by `SaveChanges`, and an already-tracked entity is returned as-is, so newer database values
  are not applied (use `Reload()` or a new context). [Tracking](https://learn.microsoft.com/ef/core/querying/tracking) · [Identity
  resolution](https://learn.microsoft.com/ef/core/change-tracking/identity-resolution#identity-resolution-and-queries)
- No-tracking queries do not do identity resolution: the same row referenced many times becomes many instances; use `AsNoTrackingWithIdentityResolution()` if one
  instance is needed. [Tracking](https://learn.microsoft.com/ef/core/querying/tracking#identity-resolution)
- Entities from a no-tracking query are not saved by `SaveChanges` unless attached; do not routinely query no-tracking and then attach to the same context. [Identity
  resolution](https://learn.microsoft.com/ef/core/change-tracking/identity-resolution#identity-resolution-and-queries)
- Expressions that cannot be translated to SQL throw (`The LINQ expression '...' could not be translated`); only the top-level `Select` projection may run on the
  client. Rewrite the query, or switch explicitly with `AsEnumerable()`/`AsAsyncEnumerable()` after filtering. [Client
  evaluation](https://learn.microsoft.com/ef/core/querying/client-eval)
- Query results from `FromSql*` follow normal tracking rules; the SQL must return all mapped columns with matching names, cannot include related data (compose
  `Include` on top) and cannot be composed over stored procedures (call `AsEnumerable()` right after). [SQL
  queries](https://learn.microsoft.com/ef/core/querying/sql-queries#limitations)
- Relational databases apply no default ordering; use `OrderBy` with a unique tie-breaker before `Skip`/`Take`. [Single vs
  split](https://learn.microsoft.com/ef/core/querying/single-split-queries#split-queries)
- Optimistic concurrency: configure a concurrency token (`[Timestamp]`/`IsRowVersion()` on SQL Server); a conflict throws `DbUpdateConcurrencyException`, which must
  be caught and resolved (reload, merge or retry). [Concurrency](https://learn.microsoft.com/ef/core/saving/concurrency#resolving-concurrency-conflicts)
- `DbUpdateConcurrencyException` is for updates and deletes; duplicate-key inserts raise a provider-specific exception instead.
  [Concurrency](https://learn.microsoft.com/ef/core/saving/concurrency#optimistic-concurrency)
- `[ConcurrencyCheck]` on individual properties compares only those columns; a database-generated token protects the whole row (SQL Server `rowversion`, PostgreSQL `xmin` via Npgsql `IsRowVersion()` on `uint`); SQLite has none. [Concurrency tokens](https://learn.microsoft.com/ef/core/saving/concurrency#native-database-generated-concurrency-tokens)
- `ExecuteUpdate`/`ExecuteDelete` run immediately, bypass the change tracker and concurrency tokens; add the token to the `Where` and check the returned row count.
  [ExecuteUpdate](https://learn.microsoft.com/ef/core/saving/execute-insert-update-delete#concurrency-control-and-rows-affected)
- After `ExecuteUpdate`/`ExecuteDelete`, tracked instances are stale and a later `SaveChanges` can overwrite the bulk change; do not mix the two on the same
  entities. [ExecuteUpdate](https://learn.microsoft.com/ef/core/saving/execute-insert-update-delete#change-tracking)
- `ExecuteUpdate`/`ExecuteDelete` do not batch (one round trip each), update one table, cannot insert, and need a relational provider. [ExecuteUpdate
  limits](https://learn.microsoft.com/ef/core/saving/execute-insert-update-delete#concurrency-control-and-rows-affected)
- Renaming a property makes the scaffolded migration drop and add the column (data lost); replace with `RenameColumn`. [Managing
  migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code)
- In migrations use `InsertData`/`UpdateData`/`DeleteData` for fixed values and `Sql` for computed data; do not use the current `DbContext` or entity CLR types,
  since they change over time. [Data operations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code)
- To change a column's data, add a nullable destination, populate it, make it required, then drop the source. [Transform
  data](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code)
- Do not call `EnsureCreatedAsync()` before `MigrateAsync()`; it creates the schema outside migrations and makes `MigrateAsync` fail. [Applying
  migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#apply-migrations-at-runtime)
- Never delete a migration that reached a shared or production database; add a corrective migration instead. [Remove a
  migration](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#remove-a-migration)

## Performance
- Use `AsNoTracking()` for read-only queries: it skips the change-tracker dictionary and snapshots; `AsTracking()` opts back in per query.
  [Efficient querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#tracking,-no-tracking-and-identity-resolution)
- Load related data with `Include` or a projection in the same query; touching a lazy or unloaded navigation inside a loop causes N+1 queries. Lazy loading is off by
  default and best avoided in web apps. [Efficient
  querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#load-related-entities-eagerly-when-possible)
- Project only the needed columns with `Select`; big columns on the principal table are duplicated per related row in a join. [Single vs
  split](https://learn.microsoft.com/ef/core/querying/single-split-queries#performance-issues-with-single-queries)
- Two sibling collection `Include`s in a single query multiply rows (cartesian explosion); nested `ThenInclude` does not. Use `AsSplitQuery()` or restructure.
  [Single vs split](https://learn.microsoft.com/ef/core/querying/single-split-queries#performance-issues-with-single-queries)
- Split queries cost extra round trips, buffer earlier results, are not snapshot-consistent unless wrapped in a serializable/snapshot transaction, and EF warns when
  multiple collections load without a chosen mode. [Split
  queries](https://learn.microsoft.com/ef/core/querying/single-split-queries#characteristics-of-split-queries)
- Before EF Core 10, split queries with `Skip`/`Take` could return wrong data unless the ordering was fully unique; EF 10 makes ordering consistent across the split
  queries. [What's new EF10](https://learn.microsoft.com/ef/core/what-is-new/ef-core-10.0/whatsnew#linq-and-sql-translation)
- Stream large results (`AsAsyncEnumerable()`) instead of buffering them with `ToList`; buffering memory grows with row count, streaming stays constant. [Efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- Use `ExecuteUpdate`/`ExecuteDelete` for set-based changes instead of loading, modifying and saving thousands of tracked entities. [Saving
  data](https://learn.microsoft.com/ef/core/saving/#approach-2-executeupdate-and-executedelete-bulk-update)
- In client-evaluated projections avoid instance methods and `this` constants; they get captured in the cached query and can keep objects (even a `DbContext`) alive,
  leaking memory. [Client evaluation](https://learn.microsoft.com/ef/core/querying/client-eval#potential-memory-leak-in-client-evaluation)
- Keep contexts short-lived (one unit of work): a tracking context holds a snapshot of every entity it loads. [DbContext
  lifetime](https://learn.microsoft.com/ef/core/dbcontext-configuration/#the-dbcontext-lifetime) · [Efficient
  querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#tracking,-no-tracking-and-identity-resolution)

## Security
- `FromSql` and `ExecuteSql` take an interpolated string and turn each `{value}` into a `DbParameter`: safe. `FromSqlInterpolated`/`ExecuteSqlInterpolated` do the
  same. [SQL queries](https://learn.microsoft.com/ef/core/querying/sql-queries#passing-parameters)
- `FromSqlRaw`/`ExecuteSqlRaw` insert the string as written: never pass concatenated or interpolated (`$""`) text containing user input. Values go in as
  `DbParameter` arguments; identifiers must be validated against an allow-list.
  [FromSqlRaw](https://learn.microsoft.com/dotnet/api/microsoft.entityframeworkcore.relationalqueryableextensions.fromsqlraw?view=efcore-10.0)
- Since EF Core 10 an analyzer warns about concatenation in raw SQL methods; do not suppress it without proving the fragments are trusted. [What's new
  EF10](https://learn.microsoft.com/ef/core/what-is-new/ef-core-10.0/whatsnew#security-related-improvements)
- Do not leave connection strings with credentials in `OnConfiguring` code; use secure configuration (rules in [security](../cross-cutting/security.md)). [EF7
  breaking changes](https://learn.microsoft.com/ef/core/what-is-new/ef-core-7.0/breaking-changes#low-impact-changes)
- Applying migrations from the app at startup needs schema-altering database rights; prefer a reviewed idempotent script or a migration bundle run by a deployment
  job with its own credentials. [Applying migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#apply-migrations-at-runtime)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `InvalidOperationException: A second operation was started on this context instance before a previous operation completed` | High | Shared `DbContext` across threads or un-awaited async call | `await` immediately; one context per parallel operation. [Threading](https://learn.microsoft.com/ef/core/dbcontext-configuration/#avoiding-dbcontext-threading-issues) |
| `The LINQ expression '...' could not be translated` | Medium | Predicate/ordering not translatable to SQL | Rewrite the query; use `AsEnumerable()` only after filtering. [Client eval](https://learn.microsoft.com/ef/core/querying/client-eval) |
| `DbUpdateConcurrencyException` | Medium | Row changed since it was read (concurrency token mismatch) | Reload/merge and retry, or tell the user. [Concurrency](https://learn.microsoft.com/ef/core/saving/concurrency#resolving-concurrency-conflicts) |
| Renamed property loses its data after migration | Critical | Scaffold generated drop+add column | Edit migration to `RenameColumn`. [Migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code) |
| Migration scaffolding warns of possible data loss | High | Drop/alter column in the migration | Review and rewrite the migration; back up first. [Migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code) |
| Many near-identical queries per request in logs | Medium | N+1 from lazy or per-item loading | `Include`/projection. [Efficient querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#load-related-entities-eagerly-when-possible) |
| Huge result sets / slow query with multiple `Include`s | Medium | Cartesian explosion | `AsSplitQuery()` or separate queries. [Single vs split](https://learn.microsoft.com/ef/core/querying/single-split-queries) |
| Bulk `ExecuteUpdate` change reverted after `SaveChanges` | High | Tracked stale instances overwrite it | Do not mix; use a new context. [ExecuteUpdate](https://learn.microsoft.com/ef/core/saving/execute-insert-update-delete#change-tracking) |
| `ef database update` fails on SQLite after dropping/altering a column | Medium | Unsupported or non-rebuildable operation | Hand-written table rebuild in the migration. [SQLite limits](https://learn.microsoft.com/ef/core/providers/sqlite/limitations#migrations-limitations) |
| Query returns stale values in the same context | Medium | Identity resolution returns the tracked instance | New context per unit of work, or `Reload()`. [Identity resolution](https://learn.microsoft.com/ef/core/change-tracking/identity-resolution#identity-resolution-and-queries) |
| Data corruption or wrong output from `AsNoTrackingWithIdentityResolution` over JSON collections | High | EF 9 now throws for unsafe patterns | Use tracking queries there. [EF9 breaking changes](https://learn.microsoft.com/ef/core/what-is-new/ef-core-9.0/breaking-changes#low-impact-changes) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `FromSqlRaw($"... {input}")` | `FromSql($"... {input}")` | Interpolation into Raw is injectable. [SQL queries](https://learn.microsoft.com/ef/core/querying/sql-queries#passing-parameters) |
| Singleton or static `DbContext` | Scoped per request, or `IDbContextFactory` | Not thread-safe, unbounded tracking. [DbContext](https://learn.microsoft.com/ef/core/dbcontext-configuration/#avoiding-dbcontext-threading-issues) |
| In-memory provider for tests | The real database, or SQLite in-memory with known differences | No transactions or raw SQL, different case sensitivity. [Testing strategy](https://learn.microsoft.com/ef/core/testing/choosing-a-testing-strategy#inmemory-as-a-database-fake) |
| Mocking `DbSet` for queries | Real database or repository layer | LINQ runs in memory with different semantics. [Testing strategy](https://learn.microsoft.com/ef/core/testing/choosing-a-testing-strategy#different-types-of-test-doubles) |
| Auto-applying migrations in every app instance at startup | Reviewed idempotent script or bundle as one deployment job | Elevated rights, no review, no easy rollback. [Applying](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#apply-migrations-at-runtime) |
| Editing the model snapshot or deleting middle migrations by hand | Remove last migration with the tools, add corrective migrations | Breaks the migration chain. [Managing](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#remove-a-migration) |
| `ToList()` then `.Where(...)` | Filter before materializing | Loads the whole table into memory. [Client eval](https://learn.microsoft.com/ef/core/querying/client-eval#unsupported-client-evaluation) |
| Lazy loading in web apps | Eager loading or projection | Hidden N+1 round trips. [Efficient querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#load-related-entities-eagerly-when-possible) |

## Edge cases
- Functional: a retrying execution strategy buffers results internally even if you stream, so memory is used twice with `ToList`. [Efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- Functional: `Skip`/`Take` without a unique ordering returns unstable pages, worse on EF < 10 with split queries. [Single vs
  split](https://learn.microsoft.com/ef/core/querying/single-split-queries#split-queries)
- Functional: the SQLite provider cannot translate comparison or ordering of `DateTimeOffset`, `TimeSpan` or `ulong` (evaluated on the client); `decimal` ordering
  uses registered functions; use `DateTime` in UTC, or `double` via a value converter. [SQLite
  limits](https://learn.microsoft.com/ef/core/providers/sqlite/limitations#query-limitations)
- Functional: SQLite provider does not support schemas, sequences or database-generated concurrency tokens, and cannot generate idempotent migration scripts. [SQLite
  limits](https://learn.microsoft.com/ef/core/providers/sqlite/limitations)
- Functional: SQL Server is case-insensitive by default and SQLite is case-sensitive, so the same LINQ query can return different rows across providers. [Testing
  strategy](https://learn.microsoft.com/ef/core/testing/choosing-a-testing-strategy#different-types-of-test-doubles)
- Non-functional: EF Core 9+ takes a database-wide lock while migrating at runtime; earlier versions can corrupt data if several instances migrate concurrently.
  [Applying migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#apply-migrations-at-runtime)
- Non-functional: a rollback script or bundle target runs `Down` and cannot restore data a forward migration dropped; test it on a copy.
  [Teams](https://learn.microsoft.com/ef/core/managing-schemas/migrations/teams#review-and-gate-migration-scripts)
- Non-functional: idempotent scripts are provider-dependent; deploy the exact reviewed script rather than regenerating at deploy time.
  [Teams](https://learn.microsoft.com/ef/core/managing-schemas/migrations/teams#review-and-gate-migration-scripts)
- UX/architecture: a bundle reads config files from its execution directory and must not carry production secrets; pass the connection with `--connection`.
  [Bundles](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#bundles)
- Architecture: provider packages are tied to EF major versions; a provider for EF 8 does not work with EF 10.
  [Providers](https://learn.microsoft.com/ef/core/providers/)

## Verify
- Log SQL (`LogTo`, `ToQueryString()`) and count statements per request to find N+1 and cartesian queries. [Efficient
  querying](https://learn.microsoft.com/ef/core/performance/efficient-querying#load-related-entities-eagerly-when-possible)
- `dotnet ef migrations script --idempotent --output <file>` in CI and review the SQL before deploying.
  [Applying](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#sql-scripts)
- Keep the EF 10 raw-SQL concatenation analyzer enabled and treat its warnings as errors. [What's new
  EF10](https://learn.microsoft.com/ef/core/what-is-new/ef-core-10.0/whatsnew#security-related-improvements)
- Run integration tests against the production database engine (container), including concurrency and migration tests. See [testing](../cross-cutting/testing.md) and
  [Testing EF Core](https://learn.microsoft.com/ef/core/testing/).
- Check generated migrations for `DropColumn` / data-loss warnings before committing. [Managing
  migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/managing#customize-migration-code)

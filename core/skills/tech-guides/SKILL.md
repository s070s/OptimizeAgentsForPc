---
name: tech-guides
description: "Rules per tech (databases, data science, .NET, Python, web, low level, shell, games): correctness, security, edge cases. Use before writing or reviewing code in one."
---

Read only the guides for the techs the task touches. In a tech guide read Correctness, Errors and causes, Bad practices
and Edge cases, plus Performance for speed work and Security for input, auth, network or data handling; a guide's
"Related" links are optional: open a cross-cutting guide only for the topic the task touches (security for input or
auth, concurrency for shared state, and so on). The build, compiler and analyzer settings of an existing project are
never changed because a guide names them. Each rule is objective
(a spec, official documentation or a measurable effect, with its source); taste, trade-off choices and hardware limits
are left to the task. A rule that conflicts with the project's own conventions or pinned versions: the project wins,
say so in the report. Severity in the error tables: Critical = data loss, security breach or crash; High = wrong
results or outage; Medium = degraded performance, UX or maintainability; Low = cosmetic or noise.

## Cross-cutting
| Guide | Covers |
|---|---|
| [performance](cross-cutting/performance.md) | measuring, algorithmic cost, I/O, caching, memory |
| [concurrency](cross-cutting/concurrency.md) | races, deadlocks, async, cancellation, idempotency |
| [reliability and observability](cross-cutting/reliability-observability.md) | error handling, retries, timeouts, logging, time and time zones |
| [testing](cross-cutting/testing.md) | deterministic tests, isolation, flakiness, coverage of edge cases |
| [security](cross-cutting/security.md) | input handling, injection, secrets, authn/authz, dependencies |
| [architecture and APIs](cross-cutting/architecture-api.md) | contracts, versioning, HTTP semantics, data formats, encoding |
| [UX, UI and accessibility](cross-cutting/ux-ui-accessibility.md) | WCAG 2.2, forms, feedback, localization, responsive layout |

## Databases
| Guide | Covers |
|---|---|
| [SQL](databases/sql.md) | NULL logic, joins, transactions, isolation, indexing, query plans |
| [SQL Server](databases/sql-server.md) | T-SQL specifics, plan cache, locking, collation |
| [PostgreSQL](databases/postgresql.md) | MVCC, VACUUM, indexes, locks, types |
| [SQLite](databases/sqlite.md) | WAL, locking, type affinity, pragmas |
| [Entity Framework Core](databases/ef-core.md) | tracking, N+1, migrations, concurrency tokens |

## Data science
| Guide | Covers |
|---|---|
| [Python data stack](data-science/python-data.md) | NumPy, pandas: dtypes, vectorization, copies, missing values |
| [ML evaluation](data-science/ml-evaluation.md) | leakage, splits, metrics, reproducibility |

## Software development
| Guide | Covers |
|---|---|
| [Python](software/python.md) | language traps, packaging, typing, async |
| [PySide6 / Qt](software/pyside6-qt.md) | GUI thread, signals, object lifetime |
| [C# and .NET](software/csharp-dotnet.md) | nullability, async, disposal, collections, globalization |
| [TypeScript and JavaScript](software/typescript-javascript.md) | type soundness, equality, numbers, promises, modules |
| [Git](software/git.md) | history safety, line endings, large files, hooks |

## Full stack
| Guide | Covers |
|---|---|
| [ASP.NET Core](full-stack/aspnet-core.md) | middleware order, DI lifetimes, auth, configuration |
| [Node.js](full-stack/node.md) | event loop, streams, errors, process lifetime |
| [React](full-stack/react.md) | rendering rules, hooks, keys, effects, state |
| [Next.js](full-stack/nextjs.md) | server and client components, caching, routing, data fetching |
| [HTML and CSS](full-stack/html-css.md) | semantics, forms, layout, loading, Core Web Vitals |

## Low level
| Guide | Covers |
|---|---|
| [C and C++](low-level/c-cpp.md) | undefined behavior, memory, integer rules, sanitizers |
| [Rust](low-level/rust.md) | ownership traps, unsafe, panics, async |

## Command line
| Guide | Covers |
|---|---|
| [Bash](command-line/bash.md) | quoting, error handling, pipelines, Git Bash on Windows |
| [PowerShell](command-line/powershell.md) | pipeline objects, errors, encoding, native commands |

## Video games
| Guide | Covers |
|---|---|
| [Game development](games/game-dev.md) | game loop, timing, frame budget, input, saves, web canvas games |
| [Godot](games/godot.md) | Godot 4 nodes, signals, physics, resources, GDScript |
| [Unity](games/unity.md) | lifecycle, allocation, physics, assets, serialization |

Authors: every guide follows [guide-format.md](guide-format.md).

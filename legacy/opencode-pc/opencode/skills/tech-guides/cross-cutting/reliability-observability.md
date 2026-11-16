# Reliability and observability

Applies to: tech-neutral; rules name the tech where specific (Python 3.12+, .NET 8+, Node.js, JavaScript, RFC 3339, W3C Trace Context). Related: [performance](performance.md), [concurrency](concurrency.md), [testing](testing.md), [security](security.md), [architecture and APIs](architecture-api.md), [SQL](../databases/sql.md)

## Correctness
- Never swallow an error: an exception caught and ignored hides the failure and lets the program continue in a wrong state. [CWE-390](https://cwe.mitre.org/data/definitions/390.html)
- Handle an error or let it propagate; when you log it, include the stack trace (`logger.exception` or `exc_info`). [Python logging](https://docs.python.org/3/library/logging.html)
- Call `logger.exception` only inside an exception handler; it records the active exception. [Python logging](https://docs.python.org/3/library/logging.html)
- After an unhandled exception the process is in an undefined state; clean up and exit, and restart from an external monitor, do not resume. [Node.js process](https://nodejs.org/api/process.html)
- Unhandled promise rejections terminate Node.js by default; do not add a listener that hides them. [Node.js process](https://nodejs.org/api/process.html)
- A task whose exception nobody retrieves only logs "Task exception was never retrieved"; await tasks so failures reach the caller. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Set a timeout on every remote call, connection and request; without one a hung dependency holds your threads forever. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Use `AbortSignal.timeout()` for `fetch` deadlines; a timeout raises `TimeoutError`, a manual abort `AbortError`. [MDN AbortSignal.timeout](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static)
- Retry only idempotent operations (GET, PUT, DELETE, or calls protected by an idempotency key); retrying POST can repeat its side effect. [MDN Idempotent](https://developer.mozilla.org/en-US/docs/Glossary/Idempotent)
- Retry with capped exponential backoff and jitter; immediate retries from many clients arrive together and keep the dependency down. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Cap the number of retries and retry at one layer only; retries at every layer multiply load. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Set timeouts from the downstream latency distribution; too low causes extra retries, too high wastes resources while callers wait. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Release resources in `finally`/`with`/`using`; `with lock:` releases on exceptions, a manual `acquire()` without `finally` does not. [Python threading](https://docs.python.org/3/library/threading.html)
- Dispose of objects that own unmanaged resources, such as `CancellationTokenSource`, when finished. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- Re-raise cancellation after cleanup instead of swallowing it. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- Store and transmit instants in UTC (or with an explicit offset); an offset is local time minus UTC, and `Z` means UTC. [RFC 3339](https://www.rfc-editor.org/rfc/rfc3339)
- Use RFC 3339 timestamps for interchange. Per RFC 9557 (updates RFC 3339): `Z` = UTC with the local offset unknown; `+00:00` = local time is UTC; `-00:00` is deprecated, same meaning as `Z`. [RFC 9557](https://www.rfc-editor.org/rfc/rfc9557)
- Use timezone-aware datetimes; a naive datetime has no zone, ordering (`<`) or subtracting naive with aware raises `TypeError`, while `==` silently returns False. [Python datetime](https://docs.python.org/3/library/datetime.html)
- Do not use `datetime.utcnow()` or `utcfromtimestamp()` (deprecated in Python 3.12): they return naive objects; use `datetime.datetime.now(datetime.UTC)` (or `from datetime import datetime, UTC` then `datetime.now(UTC)`). [Python datetime](https://docs.python.org/3/library/datetime.html)
- `replace(tzinfo=...)` only attaches a zone and keeps the clock fields; `astimezone()` converts the instant. [Python datetime](https://docs.python.org/3/library/datetime.html)
- A repeated local time at a DST end is ambiguous; Python resolves it with `fold` (0 = first, 1 = second occurrence). [Python zoneinfo](https://docs.python.org/3/library/zoneinfo.html)
- Declare the `tzdata` package where the platform lacks an IANA database (Windows); otherwise every `ZoneInfo` call raises `ZoneInfoNotFoundError`. [Python zoneinfo](https://docs.python.org/3/library/zoneinfo.html)
- Measure durations and timeouts with a monotonic clock (`time.monotonic`, `Stopwatch`, `performance.now`); wall-clock time can go backwards when the system clock is set. [Python time](https://docs.python.org/3/library/time.html)
- Use only differences between monotonic readings; the reference point is undefined, so a single value is not a timestamp. [Python time](https://docs.python.org/3/library/time.html)
- Take "now" from an injectable clock so time logic is testable; see [testing](testing.md). [.NET TimeProvider](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- RFC 3339 allows second 60 at a leap second (`23:59:60Z`); do not generate leap seconds before they are announced, and expect them when parsing. [RFC 3339](https://www.rfc-editor.org/rfc/rfc3339)
- Do not use binary floating point for money or exact decimal values; `0.1 + 0.1 + 0.1 - 0.3` is not zero, and errors accumulate and break equality. [Python decimal](https://docs.python.org/3/library/decimal.html)
- Build `Decimal` from strings or integers, never floats; `Decimal(3.14)` carries the float's binary error. [Python decimal](https://docs.python.org/3/library/decimal.html)
- JavaScript numbers are IEEE 754 doubles with exact integers only up to 2^53 - 1; carry large ids and money as strings or `BigInt`. [MDN Number](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number)

## Performance
- Pass logging arguments lazily (`logger.info("x=%s", x)`); the message is formatted only when a record is processed, an f-string is built even if filtered out. [Python logging](https://docs.python.org/3/library/logging.html)
- Keep log handlers off the hot path and non-blocking; network logging inside an event loop stalls every task. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Limit the size of user input included in log messages. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Timeouts that are too low cause extra retries and load; measure the downstream latency before choosing one. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)

## Security
- Never log passwords, access tokens, session ids, encryption keys, connection strings, card or bank data, or sensitive personal data; remove, mask, hash or encrypt them. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Writing sensitive information to a log file is a weakness in its own right. [CWE-532](https://cwe.mitre.org/data/definitions/532.html)
- Strip or encode carriage returns, line feeds and delimiters from logged event data to prevent log injection. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Prefer structured formats such as JSON for logs, and encode data for the output format. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Do not log data users opted out of or that is restricted by law in the relevant jurisdiction. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Cookie containers shared across pooled HTTP handlers: [concurrency](concurrency.md).
- Use `secrets` for tokens, not `random`. [Python random](https://docs.python.org/3/library/random.html)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Failure with no log line, data silently wrong | High | Empty `catch`/`except`, error ignored | Handle, or propagate and log with stack trace |
| `Task exception was never retrieved` | High | Failed task never awaited | Await tasks, use a task group |
| Service stays down after dependency recovers | High | Retries without backoff or jitter, retry storms | Capped exponential backoff with jitter, single retry layer |
| Duplicate orders or charges after a timeout | High | Retry of a non-idempotent call | Idempotency key, retry only idempotent calls |
| Requests hang, thread pool exhausted | High | No timeout on a remote call | Connect and request timeouts everywhere |
| Secrets or personal data in log files | Critical | Logging request bodies, headers or full objects | Allow-list fields, mask, scrub (CWE-532) |
| Forged log lines | Medium | Unsanitized CR/LF in logged values | Encode or strip, use structured logs |
| `TypeError: can't compare offset-naive and offset-aware datetimes` | Medium | Mixing naive and aware datetimes | Aware UTC everywhere inside the system |
| `DeprecationWarning: datetime.datetime.utcnow() is deprecated` | Low | Python 3.12+ deprecation | `datetime.datetime.now(datetime.UTC)` |
| Event times off by one hour twice a year | High | Local time stored or DST ambiguity | UTC storage, zone names, `fold` handling |
| Negative or absurd duration | Medium | Wall clock stepped during measurement | Monotonic clock |
| `ZoneInfoNotFoundError` | Medium | No IANA data on the system (Windows) | Add `tzdata` dependency |
| Totals off by a cent, equality fails | High | Binary float for money | Decimal or integer minor units |
| Large id changes after JSON round trip in JavaScript | High | Integer above 2^53 - 1 parsed as double | Send ids as strings |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `catch (Exception) {}` / `except: pass` | Handle specific errors, otherwise propagate | Hidden failures |
| Log and rethrow at every layer | Log once where handled | Duplicate noise |
| Retry in a tight loop | Backoff with jitter and a cap | Retry storms |
| Retry any failed call | Retry idempotent calls only | Duplicate side effects |
| No timeout (default infinite) | Explicit timeouts | Hung resources |
| `print` or free-text logs | Structured logs with level, time, correlation id | Searchable, safe to encode |
| `datetime.now()` stored as local time | `datetime.now(UTC)` stored with offset | Unambiguous instants |
| `utcnow()` | `now(UTC)` | Naive result misread as local |
| `float` for currency | `Decimal` from strings or integer cents | Rounding error |
| `Date.now()` for elapsed time | `performance.now()` | Clock changes |

## Edge cases
- Functional: ambiguous (repeated) and nonexistent (skipped) local times occur at DST changes; decide and test the rule for both. [Python zoneinfo](https://docs.python.org/3/library/zoneinfo.html)
- Functional: offsets cover whole minutes only; some historical zones cannot be represented as an offset. [RFC 3339](https://www.rfc-editor.org/rfc/rfc3339)
- Functional: server and client clocks differ; record event time separately from logging time and synchronize clocks. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Functional: pickled `ZoneInfo` objects depend on the same tzdata key on both sides and may differ across tzdata versions. [Python zoneinfo](https://docs.python.org/3/library/zoneinfo.html)
- Non-functional: `performance.now()` is coarsened (100 microseconds, 5 when isolated) and may not tick during sleep outside Windows; use `Date.now()` for very long spans. [MDN performance.now](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now)
- Non-functional: `AbortSignal.timeout()` counts active time, pausing in suspended workers and the back-forward cache, and cannot be cancelled early. [MDN AbortSignal.timeout](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static)
- Non-functional: logging from signal handlers may not be safe; keep handlers minimal. [Python logging](https://docs.python.org/3/library/logging.html)
- Non-functional: daemon threads stop abruptly at shutdown and may leave files or transactions unreleased. [Python threading](https://docs.python.org/3/library/threading.html)
- Observability: propagate a trace context (`traceparent` with a 16-byte trace id) across services so one transaction can be followed end to end. [W3C Trace Context](https://www.w3.org/TR/trace-context/)
- Observability: log when, where, who and what: times, application and host, source and user, event type and severity. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Architecture: a retry layer belongs in one place (client or gateway); stale-if-error can serve bounded stale data during outages. [RFC 5861](https://www.rfc-editor.org/rfc/rfc5861)

## Verify
- Search code for empty catch blocks and bare `except` (linters: Ruff `E722`/`BLE001`, ESLint `no-empty`, Roslyn/CA analyzers for swallowed exceptions).
- Python: run with `-W error::DeprecationWarning` to catch `utcnow()`; `asyncio.run(main(), debug=True)` for unretrieved task exceptions. [Python datetime](https://docs.python.org/3/library/datetime.html)
- Fault tests: inject timeouts, 5xx and slow responses and assert bounded retries, backoff and no duplicate side effects.
- Time tests: run the suite with `TZ=UTC` and again in a DST-observing zone; add cases for DST start and end, leap day and year end. See [testing](testing.md).
- Log review: grep a test run's logs for tokens, passwords and personal fixtures; fail the test if found. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Money tests: assert exact sums of many small amounts and rounding at boundaries. [Python decimal](https://docs.python.org/3/library/decimal.html)

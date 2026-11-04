# Testing

Applies to: tech-neutral; rules name the tech where specific (Python 3.12+ with `unittest.mock` and pytest, Jest, xUnit.net, .NET 8+ `TimeProvider`, Playwright). Related: [performance](performance.md), [concurrency](concurrency.md), [reliability and observability](reliability-observability.md), [security](security.md), [Python](../software/python.md), [C# and .NET](../software/csharp-dotnet.md), [TypeScript and JavaScript](../software/typescript-javascript.md)

## Correctness
- Give every test its own state; a test must pass alone, in any order and in parallel, so it cannot depend on another test's data. [Playwright best practices](https://playwright.dev/docs/best-practices)
- xUnit.net creates a new test-class instance per test: put per-test setup in the constructor and cleanup in `Dispose`; share expensive state only through class or collection fixtures. [xUnit shared context](https://xunit.net/docs/shared-context)
- A shared fixture is shared mutable state across tests; treat it as read-only or reset it, or tests influence each other. [xUnit shared context](https://xunit.net/docs/shared-context)
- Use a unique temporary directory per test (`tmp_path` in pytest) and never write to fixed paths; parallel runs and reruns collide otherwise. [pytest tmp_path](https://docs.pytest.org/en/stable/how-to/tmp_path.html)
- Do not point `--basetemp` at a folder you need; pytest clears it before each run. [pytest tmp_path](https://docs.pytest.org/en/stable/how-to/tmp_path.html)
- Inject the clock instead of reading the system clock: .NET `TimeProvider` (`FakeTimeProvider` for tests), or an injected function in other stacks. [.NET TimeProvider](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- Use fake timers for timer-driven code (Jest `useFakeTimers`, `advanceTimersByTime`) instead of sleeping real time; restore with `useRealTimers()` afterwards. [Jest timer mocks](https://jestjs.io/docs/timer-mocks)
- `runAllTimers()` throws after 100,000 timers with recursive timers; use `runOnlyPendingTimers()` or `advanceTimersByTime()` for those. [Jest timer mocks](https://jestjs.io/docs/timer-mocks)
- Seed random generators for reproducibility and log the seed on failure; the same seed reproduces `random()` across Python versions, but other methods (`randrange`, `shuffle`, `gauss`) may change between versions; not reliable with threads. [Python random](https://docs.python.org/3/library/random.html)
- Use your own `random.Random(seed)` instance per test, not the module-level functions, which share one hidden generator. [Python random](https://docs.python.org/3/library/random.html)
- Do not use a seeded generator to produce secrets in code under test; `random` is not for security. [Python random](https://docs.python.org/3/library/random.html)
- Patch a name where the code under test looks it up (`b.SomeClass` when `b` does `from a import SomeClass`), not where it is defined; otherwise the real object is used. [unittest.mock](https://docs.python.org/3/library/unittest.mock.html)
- Create test doubles with `autospec`/`spec`: a call with the wrong arguments raises `TypeError` and a missing attribute `AttributeError`, so a double cannot drift from the real API. [unittest.mock](https://docs.python.org/3/library/unittest.mock.html)
- Isolate the unit from the network: serve canned responses (Playwright `route`/network API) rather than calling third-party sites. [Playwright best practices](https://playwright.dev/docs/best-practices)
- Test only what you control; a test that depends on an external service fails when that service does. [Playwright best practices](https://playwright.dev/docs/best-practices)
- Wait on conditions, never on fixed sleeps: use auto-waiting locators and web-first assertions that retry until the condition holds. [Playwright best practices](https://playwright.dev/docs/best-practices)
- Do not assert on a one-time snapshot of an async state (`expect(await locator.isVisible())`); it checks once and does not wait. [Playwright best practices](https://playwright.dev/docs/best-practices)
- Locate UI elements by user-facing attributes (role, text, label), not CSS or XPath structure that breaks on DOM changes. [Playwright best practices](https://playwright.dev/docs/best-practices)
- Await every coroutine in async tests; an un-awaited coroutine never runs and the test passes without testing anything. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Use `patch.object(SomeClass, "attr")` instead of a dotted string when you hold the class; it accepts the same `autospec`/`spec` arguments as `patch()`. [unittest.mock](https://docs.python.org/3/library/unittest.mock.html)
- Make deadlines injectable (a timeout parameter or a fake clock or loop time) so tests do not wait for real deadlines. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- Fake `CancellationTokenSource(TimeSpan, TimeProvider)` and `Task.Delay(TimeSpan, TimeProvider)` with a fake provider to test timeouts quickly. [.NET TimeProvider](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)

## Performance
- Keep unit tests free of real sleeps, network and disk where a fake does the job; fake timers advance instantly. [Jest timer mocks](https://jestjs.io/docs/timer-mocks)
- Use `FakeTimeProvider` to advance `Task.Delay`, `WaitAsync` and timers without waiting. [.NET TimeProvider](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)
- Share expensive setup through fixtures with a defined scope (class or collection) rather than rebuilding it in every test. [xUnit shared context](https://xunit.net/docs/shared-context)
- Run independent tests in parallel only when each has its own state and temp directory; with pytest-xdist each worker gets its own `basetemp`. [pytest tmp_path](https://docs.pytest.org/en/stable/how-to/tmp_path.html)
- Time-based assertions (`elapsed < 100 ms`) are flaky under load; assert counts of calls, queries or allocations instead, and benchmark separately, see [performance](performance.md).
- Use `timeit.repeat` and take the minimum when a test must compare timings. [timeit](https://docs.python.org/3/library/timeit.html)

## Security
- Tests use temporary or mock secrets only; real keys, tokens or personal data in fixtures or snapshots end up in logs and history (CWE-532). [CWE-532](https://cwe.mitre.org/data/definitions/532.html)
- Test authorization failure paths, not only the allowed path: another user's data, expired token, missing permission. See [security](security.md).
- Check that logs from a failing test contain no secrets or personal data (CWE-532). [CWE-532](https://cwe.mitre.org/data/definitions/532.html)
- Do not disable TLS or certificate validation in code just to make tests pass; use a test certificate or fake the client. See [security](security.md).
- Keep test-only switches (fake clock, seeded random) out of production configuration paths. See [security](security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Test passes alone, fails in the full run (or reverse) | High | Shared mutable state, order dependence, leaked fixture | Per-test state, reset or isolate fixtures |
| Fails only in CI | High | Time zone, locale, path, CPU load, parallelism differ | Pin `TZ=UTC` and locale, no fixed paths, fake time |
| Fails only around midnight, month end or twice a year | High | Reads the real clock; DST or UTC/local day boundary | Injected clock, cases for DST and boundaries |
| Intermittent failure, retry makes it pass | High | Race, fixed sleep, unordered results, shared resource | Wait on a condition, remove the race, see [concurrency](concurrency.md) |
| `RuntimeWarning: coroutine ... was never awaited` in a test | High | Missing `await`; test asserts nothing | Await it; treat warnings as errors |
| Patch has no effect, real service called | High | Patched where defined, not where used | Patch the importing module's name |
| Mock accepts a wrong call, production fails | High | Mock without `spec`/`autospec` | `autospec=True` |
| `Aborting after running 100000 timers, assuming an infinite loop!` | Medium | `runAllTimers()` with recursive timers | `advanceTimersByTime` / `runOnlyPendingTimers` |
| Test leaves files behind, parallel runs collide | Medium | Fixed temp path | `tmp_path` / unique directory per test |
| Tests pass yet defects ship | High | Assertions too weak, branches untested | Mutation testing, failure-path cases |
| Different random failures each run | Medium | Unseeded randomness | Seed per test, print the seed |
| Test passes but covers nothing | Medium | Assertion inside an unreached branch, no assertion at all | Assert unconditionally, check a failing mutation |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `sleep(2)` before asserting | Wait for the condition / fake timers | Slow and still flaky |
| Calling the real clock, random, network | Inject and fake them | Deterministic, fast |
| Tests that depend on run order | Independent tests with own state | Parallel and random order safe |
| Shared global fixture mutated by tests | Fresh state or read-only shared fixture | Cross-test leaks |
| `Mock()` without spec | `create_autospec` / `autospec=True` | Catches API drift |
| Rerun-until-green or retries to hide flakes | Find and fix the cause | Hides real races |
| Asserting only the happy path | Add error, boundary and empty cases | Failure paths break in production |
| Skipping or deleting a failing test | Fix the cause or the expectation | Silences the regression check |
| Hardcoded dates like `2025-01-01` as "now" | Fixed clock value set by the test | Tests rot as real time moves |
| Asserting on the order of unordered data | Sort or compare as sets | Unspecified order changes |
| Running on developer time zone | `TZ=UTC` plus an explicit second zone case | Same result everywhere |

## Edge cases
- Functional: test DST start (a skipped hour) and end (a repeated hour), leap day, year and month end, and midnight in both UTC and local days. [Python zoneinfo](https://docs.python.org/3/library/zoneinfo.html)
- Functional: aware versus naive datetimes behave differently in comparison; test code with both inputs if it accepts either. [Python datetime](https://docs.python.org/3/library/datetime.html)
- Functional: run time-zone-sensitive tests in at least UTC and one zone with DST; Windows needs the `tzdata` package for `ZoneInfo`. [Python zoneinfo](https://docs.python.org/3/library/zoneinfo.html)
- Functional: test money with exact decimals (`Decimal('0.1') * 3`), not floats, and assert exact equality. [Python decimal](https://docs.python.org/3/library/decimal.html)
- Functional: JavaScript integers above 2^53 - 1 lose precision; include one in id tests. [MDN Number](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number)
- Functional: test idempotency by delivering the same message or request twice and asserting a single side effect. [Amazon SQS standard queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html)
- Functional: test cancellation and timeout paths: cancel mid-operation, assert cleanup ran and `TimeoutError`/`OperationCanceledException` is surfaced correctly. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- Non-functional: CI runs on UTC in many environments; code that works in a local zone can fail there, so pin time zones in tests.
- Non-functional: a surviving mutant (a code change no test catches) shows a missing or weak test; use mutation testing to check test strength rather than line coverage alone. [Stryker](https://stryker-mutator.io/docs/)
- Non-functional: browser tests need isolated storage, cookies and data per test. [Playwright best practices](https://playwright.dev/docs/best-practices)
- UX/UI: user-facing locators (role, text) test what users perceive and survive DOM restructuring. [Playwright best practices](https://playwright.dev/docs/best-practices)
- Architecture: design for testability: pass the clock, random source, HTTP client and file system in as dependencies, so tests can replace them. [.NET TimeProvider](https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview)

## Verify
- Run the suite repeatedly, in random order and in parallel, to expose order dependence and races; a failure only then is a real defect in the test or code.
- Run the suite with `TZ=UTC` and with a DST zone set in the environment; compare results.
- Python: pytest `-W error` (it reports finalizer warnings as `PytestUnraisableExceptionWarning`) turns never-awaited coroutines and deprecated calls into failures; `asyncio.run(..., debug=True)` for async code. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Mutation testing: Stryker (JavaScript/TypeScript, .NET) and the language's equivalent; investigate survivors. [Stryker](https://stryker-mutator.io/docs/)
- Coverage tools report which lines ran, not whether assertions are meaningful; pair with mutation testing.
- Search tests for `sleep(`, `Thread.Sleep`, `waitForTimeout`, skipped or focused tests (`.only`, `skip`) and fixed dates before merging.

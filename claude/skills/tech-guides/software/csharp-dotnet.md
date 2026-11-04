# C# and .NET

Applies to: C# 14 / .NET 10 (analyzer and API facts checked against Microsoft Learn in this session; version notes inline). Related: [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md), [testing](../cross-cutting/testing.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [Entity Framework Core](../databases/ef-core.md), [ASP.NET Core](../full-stack/aspnet-core.md)

## Correctness
- Enable `<Nullable>enable</Nullable>`; without it the compiler does not warn when a possibly-null value is dereferenced. [Nullable reference types](https://learn.microsoft.com/en-us/dotnet/csharp/nullable-references)
- Nullable annotations are compile-time only; they do not stop `null` at run time, so validate public inputs (`ArgumentNullException.ThrowIfNull`). [Nullable reference types](https://learn.microsoft.com/en-us/dotnet/csharp/nullable-references)
- Avoid the null-forgiving `!`; each use removes compiler protection and a wrong guess is a `NullReferenceException`. Use a null check or `[NotNullWhen]` attributes. [Nullable reference types](https://learn.microsoft.com/en-us/dotnet/csharp/nullable-references)
- `default` structs, `new string[3]` and fields of uninitialized structs hold `null` in non-nullable references without a warning; initialize every element or use `required` members. [Nullable reference types](https://learn.microsoft.com/en-us/dotnet/csharp/nullable-references)
- Return `async void` only from event handlers; exceptions in other `async void` methods cannot be caught by the caller and cannot be awaited or tested. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- Do not block on tasks with `.Result`, `.Wait()` or `GetAwaiter().GetResult()` where a synchronization context exists; the continuation waits for the blocked thread and the call never completes. Use `await`. [Common async bugs](https://learn.microsoft.com/dotnet/standard/asynchronous-programming-patterns/common-async-bugs)
- `.Result`/`.Wait()` also wrap failures in `AggregateException`; if blocking is unavoidable, `GetAwaiter().GetResult()` keeps the original exception. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- Library code that does not need the caller's context: `ConfigureAwait(false)` on every await (rule CA2007); in ASP.NET Core and in app code that must resume on the UI thread it is not needed. [CA2007](https://learn.microsoft.com/dotnet/fundamentals/code-analysis/quality-rules/ca2007)
- A `ValueTask` must be awaited once and only once; awaiting it twice, reading `.Result` before completion, or ignoring it can throw or corrupt state. Use `AsTask()` to await more than once. [CA2012](https://learn.microsoft.com/dotnet/fundamentals/code-analysis/quality-rules/reliability-warnings)
- Accept a `CancellationToken` as the last parameter and forward it to every call that takes one (CA2016); otherwise cancellation stops at your method. [CA2016](https://learn.microsoft.com/dotnet/fundamentals/code-analysis/quality-rules/ca2016)
- Catch `OperationCanceledException` (not only `TaskCanceledException`) when cancellation is possible; async methods signal it with the former. [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- In an `async` method every exception, including argument checks before the first `await`, is stored in the returned task; to throw at the call, validate in a non-`async` method that returns the task of an `async` local function. [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- LINQ queries over `IEnumerable<T>` are deferred: they run on each enumeration and see the source as it is then; call `ToList()`/`ToArray()` once to enumerate once. [LINQ queries](https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/introduction-to-linq-queries)
- `Select(id => SomeAsync(id))` is lazy: each enumeration starts new tasks; materialize with `ToArray()` when the sequence is used again after `Task.WhenAll`. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- Pass an explicit `StringComparison` to `Equals`, `StartsWith`, `IndexOf`, `Compare`; overload defaults differ (string search is culture-sensitive, char search is ordinal). [Comparing strings](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings)
- Use `Ordinal`/`OrdinalIgnoreCase` for identifiers, paths, URLs, protocol and security-relevant text; culture rules (Turkish `i`) change results by machine. [Comparing strings](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings)
- Persist and parse numbers and dates in text with the invariant culture; use the current culture only to display them to a user. [Comparing strings](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings)
- Store and exchange points in time as `DateTimeOffset` or UTC `DateTime` (`Kind = Utc`); an `Unspecified` or `Local` `DateTime` is ambiguous across machines. [DateTime types](https://learn.microsoft.com/en-us/dotnet/standard/datetime/choosing-between-datetime)
- Use `DateOnly`/`TimeOnly` for date-only/time-of-day values instead of `DateTime` with an ignored part, which can shift a day through a time-zone offset. [DateTime types](https://learn.microsoft.com/en-us/dotnet/standard/datetime/choosing-between-datetime)
- Use `decimal` for money and values defined by decimal digits; `double`/`float` cannot represent 0.1 exactly. `decimal` cannot be mixed with `double` without a cast. [Floating-point types](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types)
- Rethrow with `throw;`; `throw ex;` restarts the stack trace at the current method (CA2200). Outside the catch block use `ExceptionDispatchInfo.Capture(ex).Throw()`. [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- Do not throw from `finally`, `Equals`, `GetHashCode`, `ToString`, static constructors or equality operators. [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- Do not throw reserved types (`NullReferenceException`, `IndexOutOfRangeException`, `AccessViolationException`); throw `ArgumentException` types or `InvalidOperationException`. [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- Do not use exceptions for frequent, expected conditions; use `TryParse`, `TryGetValue` or a check (a check can still race with the operation). [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)

## Performance
- Reuse `HttpClient`: a static/singleton instance with `PooledConnectionLifetime` set, or clients from `IHttpClientFactory`; one per request exhausts ports. [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- `HttpClient` resolves DNS only when it opens a connection; a long-lived client without `PooledConnectionLifetime` never sees DNS changes. [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- Do not use `IHttpClientFactory` when the app depends on cookies; pooled handlers share one `CookieContainer` and lose it on recycle. [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- Use `Task.Run` only for CPU-bound work; I/O-bound code awaits the async API directly and gains nothing from a thread hop. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- Blocking a thread to wait for a task reduces scalability and risks thread-pool starvation; make the call chain async. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- An `async` method with no `await` still builds a state machine; return the task directly or drop `async`. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- `ValueTask` avoids a heap allocation only when results are often cached or synchronous; it adds the single-await restriction above. [Async scenarios](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- Use ordinal comparisons for speed when linguistic rules are not needed. [Comparing strings](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings)
- Log with `[LoggerMessage]` source generation or message templates, never string interpolation; interpolation builds the string even when the level is off (CA2254 flags non-constant templates; CA1848 suggests `LoggerMessage`). [High-performance logging](https://learn.microsoft.com/dotnet/core/extensions/logging/high-performance-logging)
- Measure before changing; see [performance](../cross-cutting/performance.md).

## Security
- Never compare identifiers, schemes or file-type checks with culture-sensitive methods; the result differs per culture (`"FILE:"` check fails under Turkish culture). [Comparing strings](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings)
- Dispose objects that wrap native or sensitive resources deterministically (`using`), not by waiting for the finalizer (CA2000). [CA2000](https://learn.microsoft.com/dotnet/fundamentals/code-analysis/quality-rules/ca2000)

- Use the framework throw helpers (`ArgumentNullException.ThrowIfNull`, `ArgumentOutOfRangeException.ThrowIf*`) to validate public inputs consistently (CA1510-CA1513). [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- Do not mark an analyzer as `none` to pass a build; set severities deliberately and keep CA rules as warnings-as-errors in CI. [Code analysis](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Request or UI hangs forever after `.Result`/`.Wait()` | High | Blocked context thread; the continuation needs it | `await` all the way; `ConfigureAwait(false)` in libraries |
| Exception in `async void` crashes the process | Critical | Nobody can observe the exception | Return `Task`; keep `async void` for event handlers only |
| `InvalidOperationException: Collection was modified; enumeration operation may not execute.` | High | Adding/removing during `foreach` on a `List<T>`/`Dictionary` | Enumerate a copy, collect changes then apply, or use a concurrent collection |
| Corrupt or inconsistent `Dictionary`/`List` under load | Critical | Generic collections have no thread synchronization | `ConcurrentDictionary`/lock; see [concurrency](../cross-cutting/concurrency.md) |
| `SocketException`, "Only one usage of each socket address" | High | `new HttpClient()` per request | Shared client with `PooledConnectionLifetime` or the factory |
| Stack trace starts in the catch block | Medium | `throw ex;` | `throw;` (CA2200) |
| `NullReferenceException` despite nullable enabled | High | `!` operator, default struct, uninitialized array element | Remove `!`, initialize, add checks |
| Work done many times or at unexpected moment | Medium | Deferred LINQ enumerated repeatedly | Materialize once |
| Wrong match or sort on some machines | High | Culture-sensitive comparison or parse | `StringComparison.Ordinal`, `CultureInfo.InvariantCulture` |
| Times off by hours or a day | High | `DateTime` with `Local`/`Unspecified` kind crossing zones | `DateTimeOffset` or UTC |
| Cents lost or sums off by 0.01 | High | `double`/`float` for money | `decimal` |
| `InvalidOperationException` / corrupted state from a `ValueTask` | High | Awaited twice or result read early | Await once or `AsTask()` |
| Operation keeps running after caller cancelled | Medium | Token not forwarded (CA2016) | Pass the token to every callee |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `.Result` / `.Wait()` | `await` | Deadlocks and `AggregateException` wrapping |
| `async void` (non-handler) | `async Task` | Exceptions are unobservable |
| `new HttpClient()` in a method | Injected/shared client or factory | Port exhaustion, no DNS refresh |
| `throw ex;` | `throw;` | Keeps the original stack trace |
| `catch (Exception) { }` that swallows | Catch the specific type you can handle, or let it propagate | Hidden failures |
| `"a" == b.ToLower()` / `ToUpper()` | `string.Equals(a, b, StringComparison.OrdinalIgnoreCase)` | Culture bugs and allocation |
| `DateTime.Now` stored or sent | `DateTimeOffset.UtcNow` | Ambiguous local time |
| `double` for money | `decimal` | Binary rounding error |
| Enumerating an `IEnumerable<T>` several times | `ToList()` once | Repeated work, changing results |
| `$"..."` in `logger.LogX` | Message template / `[LoggerMessage]` | Cost when disabled; loses structure |
| Stacked `await using` of objects created before the block | Nested or sequential `await using` | A throwing constructor skips disposal of the earlier object |
| Disabling an analyzer to get a clean build | Fix the code | The rule marks a real defect |

## Edge cases
- Functional: a class implementing `IAsyncDisposable` without `IDisposable` leaks when a caller only calls `Dispose`; implement both when unsure. [Implement DisposeAsync](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-disposeasync)
- Functional: a non-sealed class implementing the async dispose pattern needs `protected virtual ValueTask DisposeAsyncCore()`. [Implement DisposeAsync](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-disposeasync)
- Functional: `DateTimeOffset` keeps an offset, not a time zone, so adding days across a DST change needs `TimeZoneInfo`. [DateTime types](https://learn.microsoft.com/en-us/dotnet/standard/datetime/choosing-between-datetime)
- Functional: `ordinal` search treats precomposed and decomposed accented text as different (`"é"` vs `"é"`); use linguistic comparison for user-entered text. [Comparing strings](https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings)
- Functional: `decimal` has no NaN or infinity and a fixed range (about 7.9e28); check overflow in large sums. [Floating-point types](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types)
- Non-functional: `System.Collections.Generic` types allow concurrent reads only when nobody writes; any concurrent write needs synchronization by the caller. [Thread-safe collections](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/)
- Non-functional: `ConfigureAwait(false)` changes scheduling, not `ExecutionContext` flow (AsyncLocal values still flow). [Consuming TAP](https://learn.microsoft.com/dotnet/standard/asynchronous-programming-patterns/consuming-the-task-based-asynchronous-pattern)
- Reliability: constructors that throw after creating a disposable leave it undisposed unless the constructor cleans up. [Implement DisposeAsync](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-disposeasync)
- Reliability: roll back or restore state when an exception interrupts a multi-step update; callers assume no side effects. [Exception best practices](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- Architecture: do not use the `IHttpClientFactory` pooled handler for per-user cookie sessions; create a dedicated client. [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- Architecture: `TreatWarningsAsErrors` affects only the C# compiler; `-warnaserror` on the command line also affects other MSBuild tasks. [Compiler options](https://learn.microsoft.com/dotnet/csharp/language-reference/compiler-options/errors-warnings)

## Verify
- Build with `<Nullable>enable</Nullable>` and `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`; use `<WarningsAsErrors>nullable</WarningsAsErrors>` to make only nullability warnings errors. [Compiler options](https://learn.microsoft.com/dotnet/csharp/language-reference/compiler-options/errors-warnings)
- .NET analyzers ship in the SDK for .NET 5+; raise coverage with `<AnalysisLevel>latest-Recommended</AnalysisLevel>` (or `AnalysisMode`) and set severities in `.editorconfig` (`dotnet_diagnostic.CAxxxx.severity`). [Code analysis](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)
- Run code-style (IDE) rules in `dotnet build` with `<EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>` plus severities in `.editorconfig`. [Code analysis](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)
- Rules that check this guide: CA2007, CA2012, CA2016, CA2000, CA2200, CA1848; third-party analyzers such as Roslynator can be added as packages. [Code analysis](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)
- Lock the rule set with `AnalysisLevel` to a number when you need no new warnings on SDK upgrade. [Code analysis](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/overview)
- Tests and flakiness checks: see [testing](../cross-cutting/testing.md).

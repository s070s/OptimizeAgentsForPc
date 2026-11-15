# Performance

Applies to: tech-neutral; rules name the tech where they are specific (.NET 8+, EF Core, Python 3.13, browsers, HTTP caching per RFC 9111). Related: [concurrency](concurrency.md), [reliability and observability](reliability-observability.md), [testing](testing.md), [SQL](../databases/sql.md), [Entity Framework Core](../databases/ef-core.md), [architecture and APIs](architecture-api.md)

## Correctness
- Measure before changing and again after, with the same input, build and environment; an unmeasured "optimization" can be slower or change nothing. [hyperfine](https://github.com/sharkdp/hyperfine)
- Benchmark an optimized (Release) build; a Debug build can be 10-100 times slower and gives results that do not carry over. [BenchmarkDotNet](https://benchmarkdotnet.org/articles/guides/good-practices.html)
- Do not attach a debugger while benchmarking; run from the command line. [BenchmarkDotNet](https://benchmarkdotnet.org/articles/guides/good-practices.html)
- Consume or return the computed result in a benchmark; the compiler or JIT can remove work whose result is unused, so the measurement times nothing. [BenchmarkDotNet](https://benchmarkdotnet.org/articles/guides/good-practices.html)
- Benchmark results hold only for the framework version, JIT, bitness and OS measured; re-measure in each environment you ship to. [BenchmarkDotNet](https://benchmarkdotnet.org/articles/guides/good-practices.html)
- Warm up before timing when steady-state is what matters, and clear caches before each run (`--prepare`) when cold start is what matters; mixing the two gives a number that is neither. [hyperfine](https://github.com/sharkdp/hyperfine)
- Run a benchmark many times and check for outliers; one run cannot separate your change from interference by other programs or caches. [hyperfine](https://github.com/sharkdp/hyperfine)
- For Python micro-timings use `timeit.repeat` and read the minimum; higher values come from other processes, not from the code. [timeit](https://docs.python.org/3/library/timeit.html)
- `timeit` disables garbage collection while timing; if collection matters to the real code, re-enable it in setup (`gc.enable()`) or the result is optimistic. [timeit](https://docs.python.org/3/library/timeit.html)
- Time durations with a monotonic clock, not the wall clock: [reliability and observability](reliability-observability.md).
- In browsers `performance.now()` is monotonic but coarsened (about 100 microseconds, 5 microseconds when cross-origin isolated); do not draw conclusions from sub-resolution differences. [MDN performance.now](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now)
- Test with production-sized data; small test databases hide queries that return or scan far too much. [EF Core efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)

## Performance
- Profile to find the hot spot before optimizing; use call counts to find avoidable calls, internal time for hot loops, cumulative time for algorithm-level problems. [Python profilers](https://docs.python.org/3/library/profile.html)
- Know the profiler's own cost: Python's pure-Python `profile` adds significant overhead, the C-based `cProfile` has reasonable overhead; deterministic profilers distort functions called very many times. [Python profilers](https://docs.python.org/3/library/profile.html)
- In a browser flame chart, wider bars took longer and stacked events were caused by the one above; start with long tasks on the main thread. [Chrome DevTools](https://developer.chrome.com/docs/devtools/performance)
- Profile browser pages under CPU throttling when target devices are slower than the development machine. [Chrome DevTools](https://developer.chrome.com/docs/devtools/performance)
- N+1, projection, pagination, indexes, split queries, tracking and streaming: [EF Core](../databases/ef-core.md) and [SQL](../databases/sql.md).
- Reuse HTTP clients and their connection pools; creating one per request opens new connections and can exhaust the operating system's ports (.NET `HttpClient`). [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- Long-lived HTTP clients resolve DNS only when a connection is made; bound connection lifetime (`PooledConnectionLifetime`) so DNS changes are picked up. [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- Use asynchronous I/O APIs on server code paths; synchronous calls hold a thread for the whole I/O wait and raise thread and context-switch counts. [EF Core efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- A cache key must include everything the cached value depends on; HTTP caches key on method and target URI plus request headers named in `Vary`. [RFC 9111 section 2, 4.1](https://www.rfc-editor.org/rfc/rfc9111)
- A cache must be invalidated when the underlying data changes; HTTP caches invalidate the target URI after a successful unsafe method (POST, PUT, DELETE). [RFC 9111 section 4.4](https://www.rfc-editor.org/rfc/rfc9111)
- To avoid every client waiting on revalidation at expiry, serve stale content for a bounded window while refreshing in the background (`stale-while-revalidate`). [RFC 5861](https://www.rfc-editor.org/rfc/rfc5861)
- To survive origin failures, allow bounded stale responses on errors (`stale-if-error`); the bound must exist or stale data is served forever. [RFC 5861](https://www.rfc-editor.org/rfc/rfc5861)
- Do not log or profile with network I/O on the hot path of an event loop; a blocking log handler stalls every task. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Offload CPU-bound work from an event-loop thread to an executor or process pool; the loop cannot serve other tasks meanwhile. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)

## Security
- Bound work done per request (page size, result limits, timeouts); unbounded queries and loops let one caller exhaust memory or CPU. [EF Core efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- Never use a performance shortcut that skips validation or authorization (cached per-user data served to another user); key caches by every identity-dependent input, including `Vary`. [RFC 9111 section 4.1](https://www.rfc-editor.org/rfc/rfc9111)
- Do not pick a faster non-cryptographic random generator for tokens or keys; Python's `random` is unsuitable for security, use `secrets`. [Python random](https://docs.python.org/3/library/random.html)
- High-resolution timers are deliberately coarsened in browsers to limit timing attacks; do not work around it. [MDN performance.now](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Page or endpoint fine in tests, slow with real data | High | Test data small; unbounded query, missing index, table scan | Test with production-sized data, add limits and indexes, read the query plan |
| One request issues hundreds of identical queries | High | N+1 from lazy loading or a query inside a loop | Eager load or project in one query, log executed SQL in tests |
| Port exhaustion, `SocketException`, "Only one usage of each socket address" | High | New HTTP client per request | Reuse a long-lived client or the factory |
| Benchmark shows 0 ns or implausibly fast result | Medium | Result unused so the compiler removed the work | Return or consume the result |
| Benchmark results change between runs | Medium | Debug build, background load, no warmup, caches | Release build, quiet machine, warmup or `--prepare`, repeat runs |
| Stale data shown after update | High | Cache not invalidated, key missing an input | Invalidate on write, include all inputs in the key |
| Microservice calls get slower under failure | High | Retries amplify load | See [reliability and observability](reliability-observability.md) |
| `Task exception was never retrieved` after offloading work | High | Fire-and-forget task failed unobserved | Keep task references and await them, see [concurrency](concurrency.md) |
| Event loop or UI freezes during work | High | CPU-bound or blocking call on the event loop thread | Run it in an executor or worker, see [concurrency](concurrency.md) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Optimizing from intuition | Profile, then change the measured hot spot | Intuition misses the real cost |
| One measurement | Repeated runs with outlier detection | Single runs include interference |
| `new HttpClient()` per request | One shared client with bounded connection lifetime | Port exhaustion, no DNS refresh otherwise |
| Per-row query in a loop | One set-based query | Latency multiplied by N |
| `SELECT *` into entities for read-only lists | Project the needed columns | Transfers unused data |
| `ToList()` then more LINQ | Keep the sequence lazy until the end | Needless buffering |
| `OFFSET` paging over large tables | Keyset pagination | Cost grows with offset |
| Caching without an invalidation rule | Define key inputs and invalidation with the cache | Stale or wrong data |
| `time.time()` for durations | A monotonic clock | Wall clock can jump |
| `datetime`-based timing in benchmarks | `timeit`/benchmark harness | GC, warmup and noise handled |

## Edge cases
- Functional: `Vary: *` never matches a stored response, so such responses are effectively uncacheable. [RFC 9111 section 4.1](https://www.rfc-editor.org/rfc/rfc9111)
- Performance: `stale-while-revalidate` only helps within its window; after it passes, the next request waits for full validation. [RFC 5861](https://www.rfc-editor.org/rfc/rfc5861)
- Performance: profiler timing is limited by clock tick (about 1 ms in the Python profilers); a function called many times accumulates error. [Python profilers](https://docs.python.org/3/library/profile.html)
- Security: a shared cache holding per-user responses leaks them if `Vary` or the key omits the identity input. [RFC 9111 section 4.1](https://www.rfc-editor.org/rfc/rfc9111)
- UX/UI: long main-thread tasks block input; split or move work off the main thread and verify in the browser profile. [Chrome DevTools](https://developer.chrome.com/docs/devtools/performance)

## Verify
- Benchmarks: BenchmarkDotNet (.NET), `timeit` (Python), `hyperfine` (command line); keep the harness output with the change. [hyperfine](https://github.com/sharkdp/hyperfine)
- Profilers: `python -m cProfile`, Chrome DevTools Performance panel, the runtime's own sampler; capture before and after.
- Query checks: log executed SQL and read the plan for every changed query. [EF Core efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- Cache checks: a test that writes, reads and asserts the new value, plus one with differing `Vary` inputs. [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111)
- Async checks: Python `asyncio.run(main(), debug=True)` logs callbacks slower than 100 ms. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)

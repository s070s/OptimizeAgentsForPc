# Concurrency

Applies to: tech-neutral; rules name the tech where specific (Java Memory Model per JLS 21, Python 3.12+ threading and asyncio, .NET 8+ tasks and cancellation, Node.js, HTTP per RFC 9110). Related: [performance](performance.md), [reliability and observability](reliability-observability.md), [testing](testing.md), [C# and .NET](../software/csharp-dotnet.md), [Python](../software/python.md), [Node.js](../full-stack/node.md), [Rust](../low-level/rust.md)

## Correctness
- A data race is two accesses to the same variable, at least one a write, not ordered by happens-before; the result can be values that look impossible. [JLS 17.4.5](https://docs.oracle.com/javase/specs/jls/se21/html/jls-17.html)
- Order accesses to shared state with a lock, a volatile/atomic variable or another synchronization action; plain reads and writes give no visibility guarantee. [JLS 17.4.4](https://docs.oracle.com/javase/specs/jls/se21/html/jls-17.html)
- In the Java Memory Model an unlock happens-before every later lock of the same monitor; read and write the shared state under the same lock. [JLS 17.4.5](https://docs.oracle.com/javase/specs/jls/se21/html/jls-17.html)
- Publish an object to other threads only after construction is complete; non-final fields can be seen with default values otherwise, final fields are guaranteed. [JLS 17.5](https://docs.oracle.com/javase/specs/jls/se21/html/jls-17.html)
- Protect compound operations (`counter += 1`, check-then-act) with a lock even in Python; the GIL does not make them atomic. [Python threading](https://docs.python.org/3/library/threading.html)
- Acquire locks with `with` (or the language's scoped form) so they are released on exceptions; a missed release leaves every waiter blocked. [Python threading](https://docs.python.org/3/library/threading.html)
- Match every `RLock.acquire()` with a `release()`; only the outermost release frees it for other threads. [Python threading](https://docs.python.org/3/library/threading.html)
- Acquire multiple locks in one global order; two threads taking the same two locks in opposite order block each other forever. [Java deadlock tutorial](https://docs.oracle.com/javase/tutorial/essential/concurrency/deadlock.html)
- Do not call foreign or user code (callbacks, other objects' synchronized methods) while holding a lock; it creates lock-order cycles you cannot see. [Java deadlock tutorial](https://docs.oracle.com/javase/tutorial/essential/concurrency/deadlock.html)
- `join()` on the current thread raises `RuntimeError` because it would deadlock. [Python threading](https://docs.python.org/3/library/threading.html)
- Signal threads to stop (an `Event`, a cancellation token) and use non-daemon threads when cleanup matters; daemon threads are stopped abruptly and can leave files or transactions open. [Python threading](https://docs.python.org/3/library/threading.html)
- Thread-pool threads are reused; thread-local or `ThreadStatic` data can hold values from an earlier work item. [.NET ThreadPool](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool)
- Thread-pool threads are background threads; they do not keep the process alive, so work can be lost if the main thread exits first. [.NET ThreadPool](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool)
- Almost all asyncio objects are not thread-safe; from another thread use `loop.call_soon_threadsafe` or `asyncio.run_coroutine_threadsafe`. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Await every coroutine; calling an async function without `await` or scheduling emits `RuntimeWarning: coroutine ... was never awaited` and the work never runs. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Keep a strong reference to every task you create with `create_task`; the event loop holds only weak references and an unreferenced task can be collected mid-run. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- Prefer a structured scope (`asyncio.TaskGroup`) so tasks are awaited, exceptions propagate and one failure cancels the rest. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- Cancellation is cooperative: pass the token to every cancelable operation and check or throw on it; code that ignores the token cannot be cancelled. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- A canceled `CancellationToken` cannot be reset; create a new source for a new operation. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- Treat `OperationCanceledException` from your own token as cancellation, not failure, and rethrow it; do not log it as an error. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- In asyncio, re-raise `CancelledError` after cleanup (use `try/finally`); swallowing it breaks `TaskGroup` and `timeout()`. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- Use `asyncio.timeout()` for deadlines; it converts the cancellation into `TimeoutError`, which is catchable only outside the `async with` block. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- `shield()` does not stop the outer await from raising `CancelledError`; keep a reference to the shielded task. [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html)
- JavaScript fetch deadlines (`AbortSignal.timeout()`): [reliability and observability](reliability-observability.md).
- Dispose a `CancellationTokenSource` (and linked sources) when done to free its resources. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- A thread's `start()` happens-before everything in the started thread and everything in a thread happens-before a successful `join()`; use them to hand over data. [JLS 17.4.5](https://docs.oracle.com/javase/specs/jls/se21/html/jls-17.html)
- `Condition.wait()` needs the lock held or it raises `RuntimeError`. [Python threading](https://docs.python.org/3/library/threading.html)

## Performance
- Do not run blocking or CPU-bound code on an event-loop thread; one second of blocking delays every task and I/O callback by one second. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Offload blocking work to an executor (thread or process pool) from async code. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Do not block threads on asynchronous work (`.Result`, `.Wait()`); synchronous waits hold a thread for the whole I/O and raise thread counts. [EF Core efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- Do not mix sync and async calls on the same code path; it is a source of subtle thread-pool starvation. [EF Core efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- Do not raise the pool minimum thread count to hide starvation; too many simultaneous tasks all become slow, the pool's own algorithm usually does better. [.NET ThreadPool](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool)
- Keep cancellation callbacks fast; `Cancel()` does not return until registered callbacks finish. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- Bound concurrency (queue length, worker count, semaphore); retries and unbounded fan-out increase load on an already struggling dependency. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Do not share one random generator across free-threaded Python threads; contention hurts, use one instance per thread. [Python random](https://docs.python.org/3/library/random.html)
- The two threads calling `random.gauss()` at once may get the same value; use separate generator instances per thread. [Python random](https://docs.python.org/3/library/random.html)

## Security
- Treat a race between a check and its use (authorization, balance, file existence) as a vulnerability: do the check and the action under one lock or one atomic statement. [CWE-367](https://cwe.mitre.org/data/definitions/367.html)
- Do not share cookie or credential containers between unrelated callers; pooled .NET handlers share one `CookieContainer` and can leak cookies. [HttpClient guidelines](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines)
- Use `secrets`, not seeded or shared generators, for tokens; shared hidden state in `random` is predictable. [Python random](https://docs.python.org/3/library/random.html)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Wrong totals, lost updates, values "impossible" in a single thread | Critical | Data race, unsynchronized compound operation | Guard with one lock or use an atomic operation |
| Process hangs, two threads each wait on the other | High | Lock-order inversion | Fixed global lock order, no foreign calls under lock |
| `RuntimeWarning: coroutine 'x' was never awaited` | High | Async call not awaited | `await` it or schedule it and keep the task |
| `Task exception was never retrieved` | High | Task failed and nobody awaited it | Await it, or use a `TaskGroup` |
| Background task stops mid-run | High | Task garbage collected (no reference) | Keep a reference until done |
| Whole async service stalls, latency spikes | High | Blocking call or CPU work on the event loop, or `.Result` on pool threads | Executor/async API; never block on async code |
| `RuntimeError: cannot join current thread` | Medium | `join()` on itself | Join from another thread |
| Cancellation never takes effect | Medium | Token not passed down or never checked | Pass the token to every operation, check in loops |
| `TimeoutError` not caught | Medium | Caught inside `async with asyncio.timeout()` block | Catch outside the block |
| Duplicate side effects (double charge, duplicate email) | High | At-least-once delivery or client retry on a non-idempotent operation | Idempotency key and dedupe, see Edge cases |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Fire-and-forget `create_task` with no reference | `TaskGroup` or a stored task set | Task can be collected, exceptions lost |
| `.Result`/`.Wait()` on async calls | `await` all the way | Holds threads during I/O, risks thread-pool starvation |
| `except CancelledError: pass` | Cleanup in `finally`, then re-raise | Breaks structured concurrency and timeouts |
| Retrying a non-idempotent call | Add an idempotency key first | Duplicates side effects |
| Locks taken in varying order | One documented order | Deadlock |
| Daemon threads that own resources | Non-daemon thread plus stop `Event` | Abrupt stop leaks resources |
| Raising pool minimums | Fix blocking code | Hides starvation, slows everything |
| Sharing mutable state, then locking everywhere | Pass immutable data or messages | Fewer shared accesses to get wrong |

## Edge cases
- Functional: standard queues deliver at least once, may deliver duplicates and out of order; consumers must be idempotent and order-tolerant. [Amazon SQS standard queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html)
- Functional: HTTP PUT and DELETE are idempotent, POST and PATCH are not guaranteed; idempotency means the same intended effect, not the same response (a repeated DELETE may return 404). [MDN Idempotent](https://developer.mozilla.org/en-US/docs/Glossary/Idempotent)
- Functional: APIs with side effects are not safe to retry unless they provide idempotency; read-only APIs usually are. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Functional: a client that retries after a timeout cannot know whether the first attempt succeeded; the server must dedupe by a client-supplied key. [MDN Idempotent](https://developer.mozilla.org/en-US/docs/Glossary/Idempotent)
- Functional: once a work item is queued to the .NET thread pool it cannot be cancelled; check the token inside the item. [.NET ThreadPool](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool)
- Functional: `Dispose` of a cancellation registration while holding a lock that its callback waits on can deadlock. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- Non-functional: retries at every layer multiply (five layers retrying three times can multiply load 243x); retry at one point in the stack. [AWS Builders Library](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- Non-functional: Node.js unhandled rejections and `uncaughtException`: [reliability and observability](reliability-observability.md).
- Non-functional: signal handlers need the asyncio loop in the main thread. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- UX/UI: blocking work on an event-loop thread delays every other task, which users see as a frozen interface or stalled responses. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- Architecture: use a linked cancellation token to combine a caller's token with an internal timeout, and tell them apart in the handler. [.NET cancellation](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)

## Verify
- Python: `asyncio.run(main(), debug=True)` reports never-awaited coroutines, unretrieved exceptions and callbacks over 100 ms. [asyncio development](https://docs.python.org/3/library/asyncio-dev.html)
- C/C++/Rust/Go: run tests under ThreadSanitizer; Java and .NET: stress tests that repeat the concurrent path many times with varied timing.
- .NET: analyzers for async misuse (blocking calls, missing `await`, undisposed `CancellationTokenSource`); see [C# and .NET](../software/csharp-dotnet.md).
- Idempotency: a test that delivers the same message or request twice and asserts one side effect.
- Cancellation: a test that cancels mid-operation and asserts cleanup ran and no work continued.
- Lock order: review any code path that holds two locks; a deadlock shows as a hung test with all threads waiting.

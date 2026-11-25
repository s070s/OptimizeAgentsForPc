# Rust

Applies to: Rust stable, 2024 edition; Cargo reference, Rust Reference, Tokio tutorial and docs.rs `tokio` as fetched; Cargo 1.97 for `build.warnings`. Related: [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md), [performance](../cross-cutting/performance.md), [security](../cross-cutting/security.md), [testing](../cross-cutting/testing.md), [C and C++](c-cpp.md)

## Correctness
- `unwrap()` panics on `None`/`Err`; the docs discourage it because panics are for unrecoverable errors. Match, use `unwrap_or*`, or propagate with `?`. [Option::unwrap][option-unwrap]
- `expect(msg)` also panics; write the message as the reason you expect success ("slice should not be empty"). [Option::expect][option-unwrap]
- Library code returns errors instead of panicking on input it does not control; a panic takes the caller's whole program (or thread) down. [Option::unwrap][option-unwrap]
- A panic reaching a plain `extern "C"` boundary aborts the process (Rust 1.81+; UB before); if unwinding must cross FFI, declare the boundary `"C-unwind"` on both sides. [Nomicon FFI][nomicon-ffi]
- Unwinding through a frame whose ABI does not allow it (a `"C-unwind"` function called via a `"C"` declaration) is UB. [Reference: UB][reference-ub]
- A foreign (C++) exception entering Rust through a non-`-unwind` boundary is UB; the result of `catch_unwind` on a foreign exception is unspecified: the process aborts or `Err` is returned. [catch_unwind](https://doc.rust-lang.org/std/panic/fn.catch_unwind.html)
- To stop a panic at an FFI boundary, wrap the body in `std::panic::catch_unwind` and return an error code. [Nomicon FFI][nomicon-ffi]
- With `panic = "abort"`, `panic!` aborts whatever the ABI; `catch_unwind` cannot catch it. [Nomicon FFI][nomicon-ffi]
- Represent a nullable C function pointer as `Option<extern "C" fn(...)>`; `&T`, `&mut T`, `Box<T>` and `fn` pointers are never null, and making one null is UB. [Nomicon FFI][nomicon-ffi]
- In the 2024 edition `unsafe_op_in_unsafe_fn` warns by default: wrap each unsafe operation inside an `unsafe fn` in its own `unsafe {}` block. [Edition guide][edition-guide]
- `unsafe` does not relax any rule; it moves the proof obligation to you. The UB list: data races, dangling or misaligned dereference, invalid `bool`/enum values, uninitialized integers/floats/pointers, broken aliasing rules. [Reference: UB][reference-ub]
- Aliasing: a `&mut T` must not be read or written through a pointer not derived from it while live; a `&T` target must not be mutated (except in `UnsafeCell`). [Reference: UB][reference-ub]
- Dereferencing a misaligned pointer is UB; use `read_unaligned`. [Reference: UB][reference-ub]
- Debug builds panic on integer overflow; release builds wrap in two's complement. Relying on wrapping is an error; use `wrapping_*`, `checked_*`, `overflowing_*` or `saturating_*` to say what you mean. [Rust Book ch. 3.2][rust-book-ch-3-2]
- `overflow-checks` is off in the default release profile, so a bug that panics in tests can silently wrap in production. [Cargo profiles][cargo-profiles]
- `Send` means a value can move to another thread, `Sync` means `&T` can be shared; both are derived automatically and implementing them by hand is `unsafe`. [Send][send]
- `Rc<T>`, raw pointers and `NonNull<T>` are not `Send`; use `Arc<T>` (needs `T: Send + Sync`) across threads. [Send][send]
- `unsafe impl Send` is a promise the compiler cannot check; a wrong one allows data races. [Send][send]
- A `std::sync::Mutex` is poisoned when a holder panics; later `lock()` calls return `Err`. `PoisonError::into_inner` recovers the guard. [Mutex][mutex]
- Locking a `Mutex` already held by the current thread may deadlock or panic; the behavior is unspecified. [Mutex][mutex]
- Do not hold a `std::sync::MutexGuard` across `.await`: the guard is not `Send`, so spawning the future fails to compile; a guard that is `Send` can deadlock. [Tokio shared state][tokio-shared-state]
- Fix a guard held across `.await` by locking in a scope or non-async method that ends before the `.await`; `drop(guard)` alone does not satisfy the compiler. [Tokio shared state][tokio-shared-state]
- `tokio::sync::Mutex` allows holding the lock across `.await`, at higher cost; a task that owns the state and receives messages is the other option. [Tokio shared state][tokio-shared-state]
- Features must be additive: enabling a feature must not remove functionality, because Cargo builds a dependency with the union of all requested features. [Cargo features][cargo-features]
- Offer `std` as a feature that enables std, not a `no_std` feature (a "negative" feature breaks additivity). [Cargo features][cargo-features]
- If two features cannot coexist, avoid it; otherwise add `compile_error!` for the combination. [Cargo features][cargo-features]
- Dependencies enable default features unless `default-features = false`; every crate in the chain must set it for the defaults to stay off. [Cargo features][cargo-features]
- `cargo new` tracks `Cargo.lock` in version control for every package; committing it gives reproducible builds and `git bisect`, and whether a library commits it depends on its needs. [Cargo FAQ][cargo-faq]
- `cargo install` ignores the lockfile unless `--locked` is passed. [Cargo FAQ][cargo-faq]

## Performance
- Default release profile: `opt-level = 3`, `debug = false`, `lto = false`, `codegen-units = 16`, `panic = "unwind"`, `strip = "none"`, but since Rust 1.77 a profile without debuginfo strips it (`strip = "debuginfo"`): set `debug = true` in `[profile.release]` for profiler symbols. [Cargo profiles][cargo-profiles], [Rust 1.77](https://blog.rust-lang.org/2024/03/21/Rust-1.77.0/)
- `lto = "thin"` or `"fat"` optimizes across crates (fat is slowest to link); `codegen-units = 1` can give faster code at the cost of build time. [Cargo profiles][cargo-profiles]
- `panic = "abort"` removes unwinding and terminates on panic; it is ignored for tests, benchmarks, build scripts and proc macros. [Cargo profiles][cargo-profiles]
- To profile a release build, enable symbols: `[profile.release] debug = true` (or `"line-tables-only"` for smaller backtrace-only info). [Cargo profiles][cargo-profiles]
- Benchmark and profile the `--release` build; debug builds check overflow and skip optimization, so their timings do not transfer. [Cargo profiles][cargo-profiles]
- Run blocking or CPU-bound work with `tokio::task::spawn_blocking`, not on an async worker thread; blocking a worker stalls other tasks. [spawn_blocking][spawn-blocking]
- `spawn_blocking` tasks cannot be aborted once started, and runtime shutdown waits for started ones; use a dedicated thread for long-lived workers. [spawn_blocking][spawn-blocking]
- `spawn_blocking` has a large thread limit: bound CPU-bound parallelism yourself (or use rayon). [spawn_blocking][spawn-blocking]
- A short critical section with a `std::sync::Mutex` that never spans an `.await` is fine in async code. [Tokio shared state][tokio-shared-state]
- Measurement method: see [performance](../cross-cutting/performance.md).

## Security
- Memory safety holds only in safe code; every `unsafe` block needs a stated invariant, and Miri should run over it. [Miri][miri]
- Wrapping integer arithmetic in release can turn a size computation into a short allocation; use `checked_*` for sizes and indexes from input. [Rust Book ch. 3.2][rust-book-ch-3-2]
- Do not trust `unsafe impl Send`/`Sync` written for convenience; a wrong marker is a data race (UB). [Send][send]
- Treat panics reachable from untrusted input as denial of service; return errors instead. [Option::unwrap][option-unwrap]
- `cargo install` without `--locked` resolves newer dependencies than you tested. [Cargo FAQ][cargo-faq]
- Dependency, secret and input rules: see [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Panic message: called Option::unwrap() on a None value | High | `unwrap` on absent value | Handle the case or propagate with `?` ([Option][option-unwrap]) |
| `attempt to add with overflow` (debug) but silent wrong value in release | High | Overflow panics only with overflow checks | Use `checked_*`/`wrapping_*` explicitly ([Book][rust-book-ch-3-2]) |
| error[E0277]: future cannot be sent between threads safely (MutexGuard held across await) | Medium | `std` guard held across `.await` | End the lock scope before `.await` ([Tokio][tokio-shared-state]) |
| Async server freezes under load | High | Blocking call or heavy CPU on a worker thread | `spawn_blocking` ([docs][spawn-blocking]) |
| Process aborts when a callback panics | High | Panic reached a plain `extern "C"` boundary | `catch_unwind` at the boundary, or `"C-unwind"` on both sides ([Nomicon][nomicon-ffi]) |
| error[E0277]: Rc cannot be sent between threads safely | Medium | Non-atomic refcount moved across threads | Use `Arc` ([Send][send]) |
| `PoisonError` on `lock().unwrap()` | High | A previous holder panicked | Fix the original panic; recover with `into_inner` only if the data is still valid ([Mutex][mutex]) |
| Miri: `Undefined Behavior: ...` (out of bounds, dangling, invalid value, data race) | Critical | Unsound `unsafe` | Repair the invariant; do not allow the lint ([Miri][miri]) |
| Build works alone, fails in the workspace (or the reverse) | Medium | Feature unification: another crate enables a feature | Make features additive; test with `--no-default-features` and `--all-features` ([Features][cargo-features]) |
| CI gets different dependency versions than local | Medium | `Cargo.lock` not committed for a binary | Commit it; build with `--locked` ([FAQ][cargo-faq]) |
| Warning `unsafe_op_in_unsafe_fn` after moving to 2024 | Low | Unsafe operation in `unsafe fn` without a block | Add `unsafe { }` around it ([Edition guide][edition-guide]) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `.unwrap()` in library or request-handling code | `?`, `match`, `unwrap_or*`; `expect` only for true invariants with a reason | Panics are for unrecoverable errors ([Option][option-unwrap]) |
| Relying on release-mode wrapping | `wrapping_*` where intended, `checked_*` elsewhere | Debug and release differ ([Book][rust-book-ch-3-2]) |
| `std::sync::Mutex` guard across `.await` | Narrow lock scope, or message-passing task | Compile error or deadlock ([Tokio][tokio-shared-state]) |
| Blocking I/O in `async fn` | `spawn_blocking` or async API | Stalls the runtime ([docs][spawn-blocking]) |
| `unsafe impl Send for T {}` to silence the compiler | Make the type actually thread-safe or keep it single-threaded | Data races ([Send][send]) |
| Features that remove behavior or exclude each other | Additive features | Union of features across the graph ([Features][cargo-features]) |
| `transmute` an integer to a reference or `bool` | `Option<&T>`, `u8 != 0` | Invalid values are UB ([Reference][reference-ub]) |

## Edge cases
- Functional: `Option<extern "C" fn>` and `Option<&T>`/`Option<Box<T>>` use null as `None` with no extra byte; this layout is guaranteed. [Nomicon FFI][nomicon-ffi]
- Functional: `Rc` clones on two threads race on a non-atomic count, which is UB; the compiler stops it only through `Send`. [Send][send]
- Functional: `MutexGuard` is not `Send` because a lock must be released on the thread that took it. [Send][send]
- Functional: with resolver `"2"` or later (edition 2021 defaults to `"2"`, 2024 to `"3"`), build-dependencies and proc-macros do not share features with normal dependencies, and dev-dependency features apply only to targets that need them. [Cargo features][cargo-features]
- Functional: `--features` and `--no-default-features` apply to all selected workspace members only with resolver `"2"` or later. [Cargo features][cargo-features]
- Non-functional (reliability): `catch_unwind` does not catch aborts. [Nomicon FFI][nomicon-ffi]
- Non-functional (tooling): Miri checks one execution per run, supports little FFI, and is slow; finding no UB does not prove soundness. [Miri][miri]
- Non-functional (tooling): Miri runs on nightly (`cargo +nightly miri test`); keep that separate from the stable toolchain used to ship. [Miri][miri]
- Architecture: `spawn_blocking` shutdown waits for started tasks, so a stuck blocking call can hang process exit. [spawn_blocking][spawn-blocking]
- Architecture: removing a feature from `default` can be a SemVer-incompatible change. [Cargo features][cargo-features]

## Verify
- `cargo clippy` runs the default `clippy::all` group; `pedantic` and `restriction` are allow-by-default and opt-in per lint. [Clippy usage][clippy-usage]
- Fail CI on warnings: `CARGO_BUILD_WARNINGS=deny cargo clippy` (Cargo 1.97+) or `[build] warnings = "deny"`; older Cargo: `cargo clippy -- -Dwarnings`. [Clippy usage][clippy-usage]
- `cargo clippy --fix` applies suggested fixes; review the diff. [Clippy usage][clippy-usage]
- Unsafe code: `cargo +nightly miri test` (installed with `rustup +nightly component add miri`); `MIRIFLAGS=-Zmiri-many-seeds` explores more interleavings. [Miri][miri]
- Edition migration: `cargo fix --edition`. [Edition guide][edition-guide]
- Feature combinations: build with `--no-default-features` and with `--all-features`. [Cargo features][cargo-features]
- Run tests in release at least once if the code uses wrapping or overflow-sensitive arithmetic; see [testing](../cross-cutting/testing.md).

[option-unwrap]: https://doc.rust-lang.org/std/option/enum.Option.html
[nomicon-ffi]: https://doc.rust-lang.org/nomicon/ffi.html
[reference-ub]: https://doc.rust-lang.org/reference/behavior-considered-undefined.html
[edition-guide]: https://doc.rust-lang.org/edition-guide/rust-2024/unsafe-op-in-unsafe-fn.html
[rust-book-ch-3-2]: https://doc.rust-lang.org/book/ch03-02-data-types.html
[cargo-profiles]: https://doc.rust-lang.org/cargo/reference/profiles.html
[send]: https://doc.rust-lang.org/std/marker/trait.Send.html
[mutex]: https://doc.rust-lang.org/std/sync/struct.Mutex.html
[tokio-shared-state]: https://tokio.rs/tokio/tutorial/shared-state
[cargo-features]: https://doc.rust-lang.org/cargo/reference/features.html
[cargo-faq]: https://doc.rust-lang.org/cargo/faq.html
[spawn-blocking]: https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html
[miri]: https://github.com/rust-lang/miri
[clippy-usage]: https://doc.rust-lang.org/clippy/usage.html

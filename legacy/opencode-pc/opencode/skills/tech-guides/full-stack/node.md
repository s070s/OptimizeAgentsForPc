# Node.js

Applies to: Node 24 (docs v24.x), npm 11 docs. Related: [TypeScript and JavaScript](../software/typescript-javascript.md), [security](../cross-cutting/security.md), [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md), [performance](../cross-cutting/performance.md), [testing](../cross-cutting/testing.md)

## Correctness
- Handle every `'error'` event on an `EventEmitter` (streams included); an emitted `'error'` with no listener is thrown and crashes the process. [Node errors](https://nodejs.org/docs/latest-v24.x/api/errors.html)
- Errors from callback and event APIs cannot be caught with `try...catch` around the call, because they are thrown after the caller has exited; use `await` in `try...catch` with the promise API. [Node errors](https://nodejs.org/docs/latest-v24.x/api/errors.html)
- In error-first callbacks, check the first argument before using the data, and `return` after handling it; a non-null `Error` there means the operation failed. [Node errors](https://nodejs.org/docs/latest-v24.x/api/errors.html)
- A rejection with no handler attached within a turn of the event loop raises `'unhandledRejection'`; unhandled, it is raised as an uncaught exception (default `--unhandled-rejections=throw`). [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- `'uncaughtException'` is a last resort: use it only for synchronous cleanup before exiting; resuming normal work afterwards is not safe. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- By default an uncaught exception prints the stack to stderr and exits with code 1, overriding `process.exitCode`. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Set `process.exitCode` and let the loop drain instead of calling `process.exit()`; `exit()` terminates at once, dropping pending async work including unflushed `stdout`/`stderr` writes. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Adding a listener for `SIGTERM`/`SIGINT` removes the default exit behavior (on non-Windows, exit with 128 + signal number), so the handler must itself end the process after cleanup. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- `SIGKILL` cannot be listened to and terminates unconditionally; do all graceful work on `SIGTERM`/`SIGINT`. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Signal events are delivered asynchronously, so Node may exit before the listener runs if the loop is otherwise empty. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- On Windows there are no real signals: `SIGINT`, `SIGTERM` and `SIGKILL` sent with `process.kill()` terminate the target unconditionally, so graceful shutdown by signal cannot be relied on there. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- `'beforeExit'` fires when the loop empties and may schedule more work, but not on `process.exit()` or an uncaught exception; do not use it as a replacement for `'exit'`. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Graceful HTTP shutdown: call `server.close()` (stops new connections, closes idle ones), let active requests finish, and use `server.closeAllConnections()` after `close()` only as a forced deadline step. [Node http](https://nodejs.org/docs/latest-v24.x/api/http.html)
- `closeAllConnections()` does not destroy upgraded sockets (WebSocket, HTTP/2); track and close those yourself. [Node http](https://nodejs.org/docs/latest-v24.x/api/http.html)
- Wait for `stream.pipeline()` / `stream/promises` `pipeline()` instead of chaining `.pipe()`; `pipe()` does not close the other streams when one errors, which leaks them. [Node stream](https://nodejs.org/docs/latest-v24.x/api/stream.html)
- When writing manually, stop after `write()` returns `false` and resume on `'drain'`; otherwise chunks buffer in memory until the process aborts. [Node stream](https://nodejs.org/docs/latest-v24.x/api/stream.html)
- `highWaterMark` is a threshold, not a limit; it sets when `write()` starts returning `false`, it does not cap buffering. [Node stream](https://nodejs.org/docs/latest-v24.x/api/stream.html)
- In an async generator used as a pipeline stage, honor the `signal` argument, or the pipeline never completes when aborted. [Node stream](https://nodejs.org/docs/latest-v24.x/api/stream.html)
- `process.env` values are strings: assigning `undefined` or `null` stores the text `"undefined"`/`"null"` (deprecated implicit conversion); use `delete process.env.X` to unset. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- On Windows environment variable names are case-insensitive on the main thread (`env.TEST` equals `env.test`). [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- `node --env-file=.env` loads variables without a package; variables already in the environment take precedence over the file, and a missing file is an error (use `--env-file-if-exists` to allow it). [Node CLI](https://nodejs.org/docs/latest-v24.x/api/cli.html)
- `node:path` follows the host OS rules, so `path.basename('C:\\temp\\f.html')` differs on POSIX; use `path.win32` or `path.posix` explicitly when handling paths of a known foreign format. [Node path](https://nodejs.org/docs/latest-v24.x/api/path.html)
- Build paths with `path.join`/`path.resolve`, not string concatenation; on Windows `path.sep` is `\`, and `path.resolve('C:')` (drive-relative) differs from `path.resolve('C:\\')`. [Node path](https://nodejs.org/docs/latest-v24.x/api/path.html)
- `path.join` never consults the working directory; `path.resolve` falls back to it, so the result of `resolve` depends on where the process was started. [Node path](https://nodejs.org/docs/latest-v24.x/api/path.html)
- Windows accepts `/` and `\` as input, but `node:path` methods only output `\`; compare normalized paths, not raw strings. [Node path](https://nodejs.org/docs/latest-v24.x/api/path.html)
- Windows `.bat`/`.cmd` files cannot be launched with `execFile` directly; run them through `exec`, or spawn `cmd.exe` with `/c`, and quote a script path that contains spaces. [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- `maxBuffer` defaults to 1 MiB for `exec`/`execFile`/sync variants; larger output kills the child and truncates it. Use `spawn` and stream big output. [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- A child that handles `SIGTERM` and does not exit keeps the parent waiting after `timeout`; follow with a hard kill if that matters. [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- Worker threads emit `'error'` on an uncaught exception and are then terminated, and `'exit'` is always the last event; handle both. [Node worker_threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)
- Transferring an `ArrayBuffer` moves it and the sender can no longer use it; a `SharedArrayBuffer` is shared by both threads, and non-listed `ArrayBuffer`s are copied. [Node worker_threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)
- Since Node 24, `node:test` waits for `t.test()` subtests without `await`; on Node 22 and earlier, unawaited subtests still running when the parent ends are cancelled and fail. [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)

## Performance
- Do not use synchronous APIs on a server path: `fs.*Sync`, `crypto.pbkdf2Sync`, `crypto.randomFillSync`, `zlib.*Sync`, `child_process.execSync`/`spawnSync`; each blocks every client for its duration. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- `JSON.parse`/`JSON.stringify` are O(n) and block the thread for the whole payload; stream, chunk or bound client-supplied sizes. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Keep per-request work small: split long loops with `setImmediate` (partitioning) or move CPU-heavy work to a worker; partitioning still uses one core. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Do not spawn a child process per client request; that is a fork-bomb risk. Use a bounded pool. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Use worker threads for CPU-bound JavaScript only; they do not help I/O, which Node's async I/O already handles better. [Node worker_threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)
- Reuse a pool of workers; creating a worker per task usually costs more than the work saves. [Node worker_threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)
- Share large binary data by transfer or `SharedArrayBuffer`, not by copy through `postMessage`. [Node worker_threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)
- Long tasks reduce the worker pool for everything else: partition huge `fs.readFile` and large `crypto.randomBytes` jobs (use streams / chunks). [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Use `stream.pipeline` for large files rather than reading them whole; backpressure keeps memory bounded. [Node stream](https://nodejs.org/docs/latest-v24.x/api/stream.html)
- Broader rules: [performance](../cross-cutting/performance.md).

## Security
- Never pass unsanitized input to `exec()` (it runs a shell; metacharacters execute arbitrary commands); prefer `execFile`/`spawn` with an argument array and no `shell` option. [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- If `shell: true` is set on `spawn`/`execFile`, the same injection warning applies; passing `args` together with `shell: true` is deprecated (v23.11.0, v22.15.0). [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- `path.isAbsolute()` only checks the string and is not a path-traversal defense; resolve, then verify the result stays inside the allowed base directory. [Node path](https://nodejs.org/docs/latest-v24.x/api/path.html)
- Regexes with nested quantifiers on request data allow denial of service on the event loop; bound length and avoid `(a+)*`, `(a|a)*`, backreferences. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Set `requestTimeout` and `headersTimeout` (defaults 300000 ms and min(`requestTimeout`, 60000)) when no reverse proxy enforces them; they bound slow-request attacks (408 on expiry). [Node http](https://nodejs.org/docs/latest-v24.x/api/http.html)
- Variables already present in the environment win over `--env-file` values, so production secrets injected by the platform cannot be overridden by a stray file; keep `.env` out of the repo (see [security](../cross-cutting/security.md)). [Node CLI](https://nodejs.org/docs/latest-v24.x/api/cli.html)
- `--disable-proto=throw` (or `delete`) removes the `__proto__` accessor as one prototype-pollution entry point; it does not stop `constructor.prototype` paths. [Node CLI](https://nodejs.org/docs/latest-v24.x/api/cli.html)
- Reproducible, tamper-evident installs: `npm ci` installs exactly the lockfile and errors on mismatch instead of rewriting it. [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci)
- Input handling, secrets, authn/authz and dependency rules: [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Process exits with code 1 and an "unhandled rejection" stack | High | Promise rejected with no handler (default mode `throw`) | Await/return every promise; add a `.catch` at the top of the chain |
| `Unhandled 'error' event` | High | `EventEmitter` or stream emitted `'error'` with no listener | Add `emitter.on('error', ...)` or use `pipeline` |
| Output lost when exiting after `console.log` / large write | Medium | `process.exit()` dropped pending `stdout`/`stderr` writes | Set `process.exitCode`, let the loop drain |
| Process lingers after `SIGTERM` or is force-killed by its supervisor | Medium | Listener installed that never ends the process, or open server never closed | Handle `SIGTERM`: `server.close()`, then exit |
| Server never finishes `close()` | Medium | Keep-alive or upgraded sockets still open | `closeIdleConnections()`, then `closeAllConnections()` after a deadline, close WebSockets manually |
| Memory grows while copying a large file or response | High | `write()` return value ignored, no backpressure | `pipeline()`, or wait for `'drain'` |
| `ERR_PACKAGE_PATH_NOT_EXPORTED` | Medium | Subpath import blocked by the package `"exports"` field | Import a listed entry point |
| `ERR_MODULE_NOT_FOUND` for a relative import | High | ESM requires the full file extension | Add the extension |
| `ERR_ACCESS_DENIED` | Medium | Operation blocked by the permission model | Add the specific `--allow-*` flag, or remove `--permission` |
| `.bat`/`.cmd` script does not start on Windows | Medium | Batch script launched via `execFile` (not executable without a terminal) | Run via `exec`, or `cmd.exe /c script.cmd` |
| `stdout maxBuffer length exceeded` | Medium | Output above `maxBuffer` (1 MiB default) | `spawn` and stream, or raise `maxBuffer` knowingly |
| Latency spikes for all clients from one request | High | Sync call, huge `JSON.parse`, or backtracking regex on the loop | Async API, chunking, worker, safe regex |
| `npm ci` fails: lockfile and `package.json` out of sync | Medium | Dependencies edited without updating `package-lock.json` | Update the lockfile with `npm install` locally and commit it |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `fs.readFileSync` in a request handler | `fs.promises.readFile` or a stream | Blocks every client |
| `process.exit(1)` after logging | `process.exitCode = 1` and return | Avoids truncated output |
| `process.on('uncaughtException', log)` and continuing | Log, clean up synchronously, exit; restart under a supervisor | State is undefined after an uncaught exception |
| `a.pipe(b).pipe(c)` | `await pipeline(a, b, c)` | Cleanup and error propagation |
| `exec(\`git log ${userInput}\`)` | `execFile('git', ['log', userInput])` | No shell, no injection |
| `dir + '/' + name` | `path.join(dir, name)` plus a base-directory check | Separators and traversal |
| `process.env.PORT = undefined` | `delete process.env.PORT` | Stores the string `"undefined"` |
| `execSync` in startup of a server under load | Async variant, or do it once before listening | Blocks the loop |
| A worker per task | A small worker pool | Creation cost exceeds the gain |
| `npm install` in CI | `npm ci` | Reproducible installs, fails on drift |
| Reading `.env` by hand into `process.env` | `node --env-file=.env` | Built in, precedence defined |

## Edge cases
- Functional: `--env-file` supports multiple files (later files override earlier ones), quoted and multi-line values (since v21.7.0, v20.12.0), and ignores a leading `export`. [Node CLI](https://nodejs.org/docs/latest-v24.x/api/cli.html)
- Functional: an ES module whose top-level `await` never resolves makes the process exit with status 13. [Node ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html)
- Functional: `node --test` runs files matching `**/*.test.{cjs,mjs,js}`, `**/*-test.*`, `**/*_test.*`, `**/test-*.*`, `**/test.*` and anything under `**/test/`; a test file name outside these patterns is silently not run. [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)
- Functional: each test file runs in its own child process by default; module state is not shared between files. [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)
- Functional: test timers and dates can be mocked with `mock.timers.enable({ apis: [...] })`, so tests need no real sleeps. [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)
- Non-functional (performance): `npm ci` deletes `node_modules` first and never writes `package.json` or the lockfile; it cannot add one package. [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci)
- Non-functional (reliability): the `timeout` option sends `SIGTERM` by default (`killSignal`); a child that traps it can outlive the timeout. [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- Non-functional (reliability): coverage and watch mode in `node:test` are experimental (Stability 1); test runner core is stable since v20.0.0. [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)
- Non-functional (security): the worker `resourceLimits` cap only the JS engine heap, not `ArrayBuffer`s or other external memory. [Node worker_threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)
- UX/UI: a CLI that sets `process.exitCode` instead of calling `exit()` still prints all of its output; users see complete error messages. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Architecture: `windowsHide: true` stops a console window flashing when a Windows service or GUI app spawns children. [Node child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- Architecture: a Windows `Worker` thread's `process.env` copy is case-sensitive, unlike the main thread's. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)

## Verify
- Tests: `node --test` (add `--experimental-test-coverage` for coverage); the exit code is `1` if any test fails. [Node test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)
- Strictness: run tests with `--unhandled-rejections=strict` so stray rejections fail the run. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Event loop: profile with `node --cpu-prof` or `--inspect` and look for long synchronous frames; measure p99 latency under concurrent load.
- Shutdown: send `SIGTERM` to the running process (non-Windows) and confirm exit code 0, no dropped requests and no leftover handles.
- Install: `npm ci` in CI, then `npm audit`; commit the lockfile. [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci)
- Lint: ESLint with `n/no-sync` (eslint-plugin-n) or the project's equivalent and a no-floating-promises rule on server code.

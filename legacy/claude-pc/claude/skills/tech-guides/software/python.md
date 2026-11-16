# Python

Applies to: Python 3.14 (3.14.7); rules marked 3.15 or 3.12 name the version they changed in. Related: [concurrency](../cross-cutting/concurrency.md), [security](../cross-cutting/security.md), [reliability and observability](../cross-cutting/reliability-observability.md), [testing](../cross-cutting/testing.md), [performance](../cross-cutting/performance.md), [PySide6 / Qt](pyside6-qt.md), [Python data stack](../data-science/python-data.md)

## Correctness
- Never use a mutable object (list, dict, set) as a default argument: it is created once at definition and shared by all calls. Use `None` and create it inside. [FAQ](https://docs.python.org/3/faq/programming.html#why-are-default-values-shared-between-objects)
- Closures and lambdas in a loop read the loop variable when called, not when defined: all see the last value. Bind it as a default (`lambda n=x: ...`). [FAQ](https://docs.python.org/3/faq/programming.html#why-do-lambdas-defined-in-a-loop-with-different-values-all-return-the-same-result)
- Use `is` only for `None` and other guaranteed singletons; use `==` for ints, strs and values. `is` on equal ints or strs may be `False`. [FAQ](https://docs.python.org/3/faq/programming.html#when-can-i-rely-on-identity-tests-with-the-is-operator)
- Never compare floats with `==` (`0.1 + 0.1 + 0.1 == 0.3` is `False`); use `math.isclose()`. Rounding first does not fix it. [floating point](https://docs.python.org/3/tutorial/floatingpoint.html)
- `round()` on floats rounds ties to even and is affected by representation (`round(2.675, 2)` is `2.67`); it is not decimal rounding. [round](https://docs.python.org/3/library/functions.html#round)
- Python ints never overflow; NumPy and pandas fixed-width ints wrap silently. Keep arbitrary-size math in Python ints or object dtype. [pandas gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#integer-overflow)
- Money and exact decimal fractions: `Decimal` built from `str` or `int`, never from a float (`Decimal(3.14)` keeps the binary error). [decimal](https://docs.python.org/3/library/decimal.html#decimal.Decimal)
- `Decimal` precision applies to results, not to constructed values; after `*` or `/` call `quantize()` to fixed places and set `rounding=` explicitly. [decimal FAQ](https://docs.python.org/3/library/decimal.html#decimal-faq)
- Trap `decimal.FloatOperation` to catch accidental float mixing in money code. [FloatOperation](https://docs.python.org/3/library/decimal.html#decimal.FloatOperation)
- `open()` without `encoding` in text mode uses the locale encoding on 3.14 (UTF-8 by default only from 3.15, PEP 686). Always pass `encoding="utf-8"`. [open](https://docs.python.org/3/library/functions.html#open)
- UTF-8 mode (`-X utf8`, `PYTHONUTF8=1`) makes `open()`, filesystem and stdio use UTF-8, but only at interpreter start; do not rely on it for libraries. [UTF-8 mode](https://docs.python.org/3/library/os.html#python-utf-8-mode)
- `subprocess` text mode without `encoding=` uses the locale encoding and the child's output may differ; set `encoding` and `errors`. [subprocess](https://docs.python.org/3/library/subprocess.html#frequently-used-arguments)
- `newline=None` translates `\n` to `os.linesep` on write; pass `newline="\n"` (or `""` for csv) when exact line endings matter. [open](https://docs.python.org/3/library/functions.html#open)
- `pathlib`: `base / user_part` discards `base` when `user_part` is absolute; for user input `resolve()` both sides and check `is_relative_to`. [pathlib](https://docs.python.org/3/library/pathlib.html#pathlib.PurePath.is_relative_to)
- `PureWindowsPath` compares case-insensitively and `str()` uses backslashes; use `as_posix()` for forward-slash output. [pathlib](https://docs.python.org/3/library/pathlib.html#general-properties)
- Re-raise with `raise NewError(...) from exc` to keep the cause; `from None` hides it. Raising inside `except` without `from` chains implicitly. [exception chaining](https://docs.python.org/3/tutorial/errors.html#exception-chaining)
- Catch specific exceptions; `except Exception` at most at a boundary, and log then re-raise. A bare `except:` also catches `KeyboardInterrupt` and `SystemExit`. [handling exceptions](https://docs.python.org/3/tutorial/errors.html#handling-exceptions)
- Do not `return`, `break` or `continue` out of `finally`: it swallows the in-flight exception; 3.14 emits a `SyntaxWarning` (PEP 765). [finally](https://docs.python.org/3/tutorial/errors.html#defining-clean-up-actions)
- Use `with` for files, locks, sockets and processes so cleanup runs on every path. [clean-up actions](https://docs.python.org/3/tutorial/errors.html#predefined-clean-up-actions)
- Several unrelated failures (task groups) arrive as `ExceptionGroup`; handle them with `except*`, which sees only the matching subset. [exception groups](https://docs.python.org/3/tutorial/errors.html#raising-and-handling-multiple-unrelated-exceptions)
- Annotations are not enforced at runtime; only a type checker (mypy, pyright) catches mismatches. Treat `Any` as unchecked and prefer `object` for "any value". [typing](https://docs.python.org/3/library/typing.html)
- 3.14 evaluates annotations lazily (PEP 649/749): forward references need no quotes; read them with `annotationlib.get_annotations()`. [what's new 3.14](https://docs.python.org/3.14/whatsnew/3.14.html#pep-649-pep-749-deferred-evaluation-of-annotations)
- Packaging: put build and metadata in `pyproject.toml`: `[build-system]` always present, `[project]` with `name`, `version` (or `dynamic`), `requires-python`, `dependencies`. [pyproject.toml](https://packaging.python.org/en/latest/guides/writing-pyproject-toml/)
- One virtual environment per project via `python -m venv`; never copy or move one, recreate it. Run tools as `.venv\Scripts\python -m ...` without activation. [venv](https://docs.python.org/3/library/venv.html)
- Applications and deploys: pin exact versions (`==`) with `--hash=sha256:` in a requirements or lock file; a library's `[project] dependencies` declare compatible ranges. [repeatable installs](https://pip.pypa.io/en/stable/topics/repeatable-installs/)

## Performance
- Blocking or CPU-bound calls inside a coroutine stall every task for their whole duration; move them to `asyncio.to_thread()` or `run_in_executor()`. [asyncio dev](https://docs.python.org/3/library/asyncio-dev.html#running-blocking-code)
- `asyncio.to_thread()` helps I/O-bound work (and C code that releases the GIL), not pure-Python CPU work on the default build. [to_thread](https://docs.python.org/3/library/asyncio-task.html#asyncio.to_thread)
- CPU-bound pure Python needs processes (or a free-threaded build): threads share one GIL on the default build. [free threading](https://docs.python.org/3/howto/free-threading-python.html)
- Free-threaded build (PEP 779, officially supported in 3.14): importing an extension not marked free-threading-safe re-enables the GIL with a warning. [free threading](https://docs.python.org/3/howto/free-threading-python.html#the-global-interpreter-lock-in-free-threaded-python)
- Check the build with `sysconfig.get_config_var("Py_GIL_DISABLED")` and the live state with `sys._is_gil_enabled()`. [identifying](https://docs.python.org/3/howto/free-threading-python.html#identifying-free-threaded-python)
- Free-threaded builds: built-in containers have internal locks but iterators are not safe to share; guard shared state with `threading.Lock`. [thread safety](https://docs.python.org/3/howto/free-threading-python.html#thread-safety)
- `Popen.communicate()` and `capture_output` buffer all output in memory; stream to a file for large or unbounded output. [communicate](https://docs.python.org/3/library/subprocess.html#subprocess.Popen.communicate)
- Process pools pickle every argument and result; send small, picklable data and define workers at module level. [multiprocessing](https://docs.python.org/3/library/multiprocessing.html#exchanging-objects-between-processes)

## Security
- Never build a shell command string from input: pass a list of arguments with `shell=False` (default). `shell=True` makes input parseable as shell syntax. [subprocess security](https://docs.python.org/3/library/subprocess.html#security-considerations)
- If a shell is unavoidable, quote every untrusted part with `shlex.quote()`; `getoutput()` and `getstatusoutput()` always use the shell. [subprocess](https://docs.python.org/3/library/subprocess.html#security-considerations)
- Resolve executables with `shutil.which()` or a full path; relaunch Python with `sys.executable`. [Popen](https://docs.python.org/3/library/subprocess.html#subprocess.Popen)
- Windows `.bat` / `.cmd` files run through `cmd` regardless of `shell`, so untrusted arguments are parsed by cmd rules. [subprocess](https://docs.python.org/3/library/subprocess.html#security-considerations)
- Never unpickle data from an untrusted or tamperable source: it executes arbitrary code. Use `json` for untrusted input. [pickle](https://docs.python.org/3/library/pickle.html)
- If pickle must cross a trust boundary, restrict `Unpickler.find_class()` to an allow-list and sign payloads with `hmac`. [restricting globals](https://docs.python.org/3/library/pickle.html#restricting-globals)
- `multiprocessing` `Connection.recv()` unpickles; use it only with trusted peers or authenticated connections. [multiprocessing](https://docs.python.org/3/library/multiprocessing.html#exchanging-objects-between-processes)
- Path traversal: `Path.is_relative_to()` is purely lexical and ignores `..`; call `resolve()` on base and target first. [pathlib](https://docs.python.org/3/library/pathlib.html#pathlib.PurePath.is_relative_to)
- Other input, secrets and dependency rules: [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Function remembers values between calls | High | Mutable default argument | `None` default, create inside [FAQ](https://docs.python.org/3/faq/programming.html#why-are-default-values-shared-between-objects) |
| `RuntimeWarning: coroutine '...' was never awaited` | High | Coroutine called without `await` or `create_task` | `await` it or schedule a task [asyncio dev](https://docs.python.org/3/library/asyncio-dev.html#detect-never-awaited-coroutines) |
| `Task exception was never retrieved` | High | Fire-and-forget task failed unobserved | Use `TaskGroup` or await/inspect the task [asyncio dev](https://docs.python.org/3/library/asyncio-dev.html#detect-never-retrieved-exceptions) |
| Background task silently stops | High | Only a weak reference to the task; it was garbage collected | Keep a strong reference (set + `add_done_callback(discard)`) [create_task](https://docs.python.org/3/library/asyncio-task.html#asyncio.create_task) |
| Timeout or `TaskGroup` misbehaves after catching cancel | High | `CancelledError` swallowed | Re-raise after cleanup [cancellation](https://docs.python.org/3/library/asyncio-task.html#asyncio.Task.cancel) |
| Child processes spawn recursively / `RuntimeError` about bootstrapping | Critical | No `if __name__ == "__main__":` guard with `spawn` (Windows default) | Guard the entry point [safe importing](https://docs.python.org/3/library/multiprocessing.html#multiprocessing-programming-spawn) |
| `AttributeError: Can't get attribute ... on <module '__main__'>` / `PicklingError` | High | Worker or argument not picklable (lambda, nested function, REPL-defined) | Module-level function, picklable args [multiprocessing](https://docs.python.org/3/library/multiprocessing.html#the-process-class) |
| `UnicodeDecodeError: 'charmap' codec can't decode byte` | High | Locale encoding (cp1252) used on a UTF-8 file | `encoding="utf-8"` [open](https://docs.python.org/3/library/functions.html#open) |
| `subprocess.TimeoutExpired`, or hang at `wait()` with PIPE | High | No timeout; pipe buffer full while using `wait()` | `run(timeout=)`; `communicate()` [subprocess](https://docs.python.org/3/library/subprocess.html#subprocess.Popen.communicate) |
| Failed command goes unnoticed | High | `run()` without `check=True` | `check=True`, handle `CalledProcessError` [run](https://docs.python.org/3/library/subprocess.html#subprocess.run) |
| `_pickle.UnpicklingError: global '...' is forbidden` | Medium | Restricted unpickler blocked a class | Add the needed class to the allow-list only if trusted [restricting globals](https://docs.python.org/3/library/pickle.html#restricting-globals) |
| `decimal.InvalidOperation` / unexpected digits | High | Float passed to `Decimal`, or context precision exceeded | Build from `str`; `quantize` [decimal](https://docs.python.org/3/library/decimal.html) |
| Original error missing from traceback | Medium | `raise ... from None` or new exception without `from exc` | `from exc` [chaining](https://docs.python.org/3/tutorial/errors.html#exception-chaining) |
| `SyntaxWarning: 'return' in a 'finally' block` | Medium | Control flow leaves `finally` (3.14) | Move the exit out of `finally` [what's new](https://docs.python.org/3.14/whatsnew/3.14.html#pep-765-control-flow-in-finally-blocks) |
| Code that forked now fails on Linux with 3.14 | High | Default start method is `forkserver` since 3.14 | Use `get_context("fork")` only if needed, else make state picklable [multiprocessing](https://docs.python.org/3.14/whatsnew/3.14.html#multiprocessing) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `def f(x, items=[])` | `items=None`, create inside | Default is shared across calls |
| `subprocess.run(f"cmd {arg}", shell=True)` | `subprocess.run(["cmd", arg], check=True, timeout=...)` | Shell injection; silent failure; hang |
| `open(path)` / `read_text()` in text mode | `open(path, encoding="utf-8")` | Locale-dependent on 3.14 |
| `except:` / `except Exception: pass` | Specific exception, log and re-raise | Hides `KeyboardInterrupt` and real faults |
| `asyncio.create_task(coro())` with no reference | `TaskGroup` or a kept set of tasks | Task may be garbage collected; errors lost |
| `time.sleep()` / `requests.get()` in `async def` | `asyncio.sleep()`, `to_thread()`, async client | Blocks the event loop |
| `x == None`, `x is 5` | `x is None`, `x == 5` | Identity vs equality |
| `Decimal(0.1)` | `Decimal("0.1")` | Float binary error is copied |
| `pickle.load` on files from users or network | `json`, or a restricted unpickler | Arbitrary code execution |
| Unpinned `pip install pkg` in deploys | Pinned versions with hashes | Non-repeatable, tamperable installs |
| Moving or copying a `.venv` | Recreate it from the pinned requirements | Environments are not portable |

## Edge cases
- Functional: `float` accepts `"nan"` and `"inf"` strings and `nan != nan`; test with `math.isnan`, not `==`. [float()](https://docs.python.org/3/library/functions.html#float)
- Functional: `sum()` of floats is more accurate than a manual loop and `math.fsum()` more still when large values cancel. [floating point](https://docs.python.org/3/tutorial/floatingpoint.html)
- Functional: `Path.resolve(strict=False)` resolves what exists and appends the rest; `strict=True` raises `OSError` for a missing path. [resolve](https://docs.python.org/3/library/pathlib.html#pathlib.Path.resolve)
- Functional: with `asyncio.timeout()` the `TimeoutError` can only be caught outside the `async with` block. [timeout](https://docs.python.org/3/library/asyncio-task.html#asyncio.timeout)
- Functional: `asyncio.shield()` keeps the inner task running but the awaiting caller still gets `CancelledError`. [shield](https://docs.python.org/3/library/asyncio-task.html#asyncio.shield)
- Functional: `TaskGroup` raises failures as `ExceptionGroup`; `KeyboardInterrupt` and `SystemExit` are re-raised unwrapped. [TaskGroup](https://docs.python.org/3/library/asyncio-task.html#asyncio.TaskGroup)
- Non-functional: `Popen.communicate(timeout=)` does not kill the child; call `kill()` then `communicate()` again. [communicate](https://docs.python.org/3/library/subprocess.html#subprocess.Popen.communicate)
- Non-functional: `shell=True` on Windows (3.12+) uses `%COMSPEC%`, not the current directory or `PATH`; it is only needed for shell built-ins. [run](https://docs.python.org/3/library/subprocess.html#subprocess.run)
- Non-functional: on Windows a custom `env` for `Popen` must include `SystemRoot`. [Popen](https://docs.python.org/3/library/subprocess.html#subprocess.Popen)
- Non-functional: frozen executables (PyInstaller) generally do not work with `spawn`/`forkserver` on POSIX. [start methods](https://docs.python.org/3/library/multiprocessing.html#contexts-and-start-methods)
- Non-functional: free-threaded `frame.f_locals` access across threads can crash; free-threaded memory use is higher. [limitations](https://docs.python.org/3/howto/free-threading-python.html#known-limitations)
- Architecture: `multiprocessing` objects from one start-method context cannot be passed to processes of another; use one `get_context()` per component instead of global `set_start_method()`. [contexts](https://docs.python.org/3/library/multiprocessing.html#contexts-and-start-methods)
- Architecture: `asyncio` objects are not thread-safe; from another thread use `call_soon_threadsafe()` or `run_coroutine_threadsafe()`. [concurrency](https://docs.python.org/3/library/asyncio-dev.html#concurrency-and-multithreading)
- Architecture: dependency metadata is `pyproject.toml`; declare a floor in `requires-python` and avoid unneeded upper bounds. [requires-python](https://packaging.python.org/en/latest/guides/writing-pyproject-toml/#python-requires)
- UX/UI: stdin/stdout encoding follows the locale unless UTF-8 mode or `PYTHONIOENCODING` is set; test non-ASCII input and output explicitly. [UTF-8 mode](https://docs.python.org/3/library/os.html#python-utf-8-mode)

## Verify
- Type check in CI with `mypy` or `pyright` (strict on new code); annotations alone prove nothing at runtime. [typing](https://docs.python.org/3/library/typing.html)
- Run `python -X dev -W error -m pytest` to surface `ResourceWarning` and never-awaited coroutines. [asyncio debug mode](https://docs.python.org/3/library/asyncio-dev.html#debug-mode)
- Run asyncio code with `asyncio.run(main(), debug=True)` to log slow callbacks (>100 ms) and wrong-thread calls. [debug mode](https://docs.python.org/3/library/asyncio-dev.html#debug-mode)
- Lint with `ruff` and `bandit` for bare `except`, mutable defaults, `shell=True` and `open` without encoding; confirm the rule names in the installed version.
- Install from a pinned requirements file with `--hash=` entries so a changed package fails the install. [hash-checking](https://pip.pypa.io/en/stable/topics/repeatable-installs/#hash-checking)
- `python -m venv` then `python -c "import sys; print(sys.prefix != sys.base_prefix)"` confirms you run inside the venv. [venv](https://docs.python.org/3/library/venv.html)

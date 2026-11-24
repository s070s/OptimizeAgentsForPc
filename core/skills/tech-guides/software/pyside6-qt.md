# PySide6 / Qt

Applies to: PySide6 6.12 (Qt 6, Python 3.10 to 3.15 per PyPI); the Qt rules below come from the Qt 6 C++ documentation, which PySide6 wraps. Related: [Python](python.md), [concurrency](../cross-cutting/concurrency.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md), [testing](../cross-cutting/testing.md), [performance](../cross-cutting/performance.md), [reliability and observability](../cross-cutting/reliability-observability.md)

## Correctness
- Create and use widgets, windows and painting on the GUI (main) thread only; painting onto a QWidget from another thread is unsupported. [threads and modules][threads-and-modules]
- `QImage` (and `QPainter` on a `QImage`) may be used in worker threads; hand the finished image to the GUI thread for display. [threads and modules][threads-and-modules]
- A QObject lives in the thread that created it; its events are delivered by that thread's event loop, and without a running loop no events arrive. [per-thread event loop][per-thread-event-loop]
- QObject and its subclasses are not thread-safe: do not call their methods from another thread unless documented; communicate with signals. [thread access][thread-access]
- Update the UI from a worker only by emitting a signal connected to a GUI-thread slot; the default (auto) connection queues when the threads differ. [signals across threads][signals-across-threads]
- Do not force a direct connection across threads when the receiver's thread runs an event loop: the slot runs in the emitter's thread. [signals across threads][signals-across-threads]
- A blocking queued connection between objects in the same thread deadlocks. [signals across threads][signals-across-threads]
- Worker-object pattern: subclass `QObject`, create it without a parent, `moveToThread(thread)`, start the thread, and drive the worker through queued signals. [threading technologies](https://doc.qt.io/qt-6/threads-technologies.html#example-use-cases)
- Call `moveToThread()` before starting work; connections can be made before or after the move; an object with a parent cannot be moved. [per-thread event loop][per-thread-event-loop]
- `QThread::run()` defaults to `exec()` (an event loop); overriding `run()` without `exec()` means slots on objects living in that thread never run. [QThread::run][qthread-run]
- Stop a thread with `quit()` then `wait()`; `requestInterruption()` is advisory and the worker must poll `isInterruptionRequested()`. [QThread](https://doc.qt.io/qt-6/qthread.html#requestInterruption)
- `finished` is emitted after the thread's event loop has stopped; connect worker/thread `deleteLater` to it for cleanup. [QThread::finished](https://doc.qt.io/qt-6/qthread.html#finished)
- A QTimer needs an event loop in its own thread and cannot be started from another thread. [QTimer][qtimer]
- `QTimer.singleShot(ms, context, callable)` runs only if the context object still exists, in the context's thread. [singleShot](https://doc.qt.io/qt-6/qtimer.html#singleShot-2)
- Model/view: call `beginInsertRows()`/`endInsertRows()` (and remove/move variants) around every structural change, `beginResetModel()` for a full reset. [beginInsertRows][begininsertrows]
- A custom model overriding `setData()` must emit `dataChanged` itself and add the editable flag in `flags()`. [dataChanged][datachanged]
- A `QAbstractItemModel` subclass needs at least `index()`, `parent()`, `rowCount()`, `columnCount()` and `data()` (`QAbstractTableModel`/`QAbstractListModel` already supply `index()` and `parent()`); table models return 0 from `columnCount()` for a valid parent. [subclassing](https://doc.qt.io/qt-6/qabstractitemmodel.html#subclassing)
- Keep long-lived references to rows as `QPersistentModelIndex`; after a reset previously fetched data and indexes are invalid. [beginResetModel](https://doc.qt.io/qt-6/qabstractitemmodel.html#beginResetModel)
- A child QObject must be created in the thread of its parent; do not make a `QThread` the parent of objects created in its own `run()`. [reentrancy][reentrancy]
- Event-driven objects (timers, sockets) may be used in a single thread only; create them in the thread that will use them. [reentrancy][reentrancy]
- A widget without a parent is an independent top-level window; a child widget is shown inside and clipped by its parent. [QWidget][qwidget]
- `closeEvent()` runs when the user closes the window or `close()` is called; put save/confirm logic there, not in destructors. [QWidget][qwidget]
- Objects created in C++ and handed to virtual methods can be destroyed without notice; do not cache references to them. [virtual methods](https://doc.qt.io/qtforpython-6/shiboken2/typesystem_ownership.html#objects-with-virtual-methods)
- Event loop: `QCoreApplication.exec()` starts event handling; create the application object as early as possible in `main`. [event loop](https://doc.qt.io/qt-6/qcoreapplication.html#the-event-loop-and-event-handling)

## Performance
- A long operation in the GUI thread freezes painting and input; move it to a worker thread (`QThread`, `QThreadPool`/`QRunnable`). [choosing an approach][choosing-an-approach]
- Use a `QThreadPool` for many short tasks: creating and destroying threads is expensive. [QThreadPool](https://doc.qt.io/qt-6/threads-technologies.html#qthreadpool-and-qrunnable-reusing-threads)
- PySide6's `QtConcurrent` does not expose `run`/`map`/`filter`; use `QThreadPool`/`QRunnable` or `concurrent.futures` with a stop flag. [PySide6.QtConcurrent](https://doc.qt.io/qtforpython-6/PySide6/QtConcurrent/index.html)
- Avoid `processEvents()` to keep the UI alive: it is discouraged and creates nested event loops; use a background thread. [processEvents](https://doc.qt.io/qt-6/qcoreapplication.html#processEvents)
- A zero-interval `QTimer` fires whenever the event queue is empty; keeping the loop busy this way makes the UI erratic. [QTimer interval](https://doc.qt.io/qt-6/qtimer.html#interval-prop)
- Choose the technology by need: `QThread` for a long-lived thread you control (optionally with an event loop), a pool for many short tasks. [choosing an approach][choosing-an-approach]
- Emit `dataChanged` for the smallest changed range and use insert/remove calls rather than resetting a large model. [QAbstractItemModel][datachanged]
- `postEvent()` and signal emission are the thread-safe ways to hand results to the GUI thread; see [concurrency](../cross-cutting/concurrency.md) for cancellation and idempotency. [thread access][thread-access]
- Connection types: auto (default) queues across threads, direct runs in the emitter's thread, queued runs in the receiver's thread once its loop is free. [signals across threads][signals-across-threads]

## Security
- Never pass untrusted data to `pickle` for inter-process messages or settings; see [Python](python.md) and [security](../cross-cutting/security.md). [pickle](https://docs.python.org/3/library/pickle.html)
- Do not set `QT_ENABLE_HIGHDPI_SCALING=0` in shipped launchers; the docs mark it as intended for testing only. [high DPI variables][high-dpi-variables]

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `RuntimeError: Internal C++ object (...) already deleted` | High | The C++ object was destroyed (parent deleted, `deleteLater`, window closed) while the Python wrapper lives on | Do not touch it after destruction; manage lifetime through the parent or keep it owned by one place [ownership](https://doc.qt.io/qtforpython-6/shiboken2/typesystem_ownership.html#invalidating-objects) |
| Widget or dialog disappears right after creation | High | Parentless widget with no Python reference is garbage collected | Give it a parent or keep a reference on `self` [ownership basics](https://doc.qt.io/qtforpython-6/shiboken2/typesystem_ownership.html#ownership-basics) |
| Object passed to a Qt method vanishes or crashes later | High | Qt does not take ownership of the argument and Python freed it | Keep a Python reference for unowned arguments [unowned references][unowned-references] |
| Crash on exit or when closing a window with a thread running | Critical | Deleting a running `QThread` | `quit()`, `wait()`, then delete [QThread](https://doc.qt.io/qt-6/qthread.html#dtor.QThread) |
| `moveToThread` has no effect or warns about a parent | High | Worker created with a parent | Create the worker with no parent [per-thread event loop][per-thread-event-loop] |
| Timer never fires or warns when started from another thread | Medium | Timer used outside a thread with an event loop | Create and start it in the owning thread [QTimer][qtimer] |
| Warning or crash about children created for a parent in another thread | High | Child created in a different thread from its parent | Create children in the parent's thread [reentrancy][reentrancy] |
| Worker slot never runs | High | Worker not moved to a thread running an event loop, or `run()` overridden without `exec()` | `moveToThread` + `thread.start()`; keep default `run()` [QThread::run][qthread-run] |
| UI freezes during work | Medium | Slow work or nested `processEvents()` on the GUI thread | Move work to a worker [threading][choosing-an-approach] |
| Views show stale rows or crash after data change | High | Structural change without `begin*/end*` calls | Wrap changes in the begin/end pair [beginInsertRows][begininsertrows] |
| Blurry icons or wrong sizes on scaled displays | Low | 1x-only pixmaps, device vs logical pixel mix-up | Supply `@2x` assets in a `QIcon`; use logical pixels [high DPI](https://doc.qt.io/qt-6/highdpi.html#image-assets) |
| pytest-qt test hangs or flaky timing | Medium | Simulated input and unsynchronised asynchronous signals | Wait on signals with `qtbot.waitSignal` [signals][signals] |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Updating a widget from a `threading.Thread` | Emit a signal to a GUI-thread slot | Widgets are GUI-thread only |
| Subclass `QThread` and put work plus slots in it | Worker `QObject` moved to a `QThread` | The documented worker-object pattern |
| Deleting a running thread | `requestInterruption()`/`quit()` then `wait()` | Deleting a running `QThread` crashes the program |
| `processEvents()` loops to keep UI responsive | Background thread, progress signal | Discouraged; re-entrancy bugs |
| Keeping a pointer to an object after its parent closed | Connect `destroyed`, or drop the reference | Wrapped C++ object already deleted |
| Parentless widget kept in a local variable | Parent it or store on `self` | Garbage collected |
| `QueuedConnection` assumed for same-thread objects | Let auto connection choose | A blocking queued connection in one thread deadlocks |
| Hard-coded pixel sizes | Layouts and logical sizes | Per-monitor scaling changes the ratio |
## Edge cases
- Functional: `deleteLater()` posts deletion to the object's own thread loop; never `delete` an object from another thread. [per-thread event loop][per-thread-event-loop]
- Functional: delete every object created in a thread before deleting the `QThread`. [reentrancy][reentrancy]
- Functional: deleting a child is safe: it removes itself from its parent; a parent's destruction deletes its children. [object trees](https://doc.qt.io/qt-6/objecttrees.html#overview)
- Functional: once an object has a parent, the parent owns the C++ object and deletes it with itself. [parent-child][parent-child]
- Functional: removing the parent relationship returns ownership to Python. [parent-child][parent-child]
- Functional: `QCoreApplication.quit()` is a request that can be ignored, for example when a window refuses to close. [quit](https://doc.qt.io/qt-6/qcoreapplication.html#quit)
- Non-functional: `QCoreApplication.postEvent()` is thread-safe; most other QObject calls are not. [postEvent](https://doc.qt.io/qt-6/qcoreapplication.html#postEvent)
- Non-functional: `connect()` itself is thread-safe; emitting a signal from any thread is safe. [thread access][thread-access]
- Non-functional: shared data touched from several threads needs a mutex even when only signals cross the boundary for control. [thread access][thread-access]
- UX/UI: Qt 6 on Windows is Per-Monitor DPI Aware V2 by default; widgets work in device-independent pixels. [high DPI](https://doc.qt.io/qt-6/highdpi.html#configuring-windows)
- UX/UI: `QT_SCALE_FACTOR_ROUNDING_POLICY` defaults to `PassThrough` (fractional scales kept); `Round` snaps to integers; `QT_SCALE_FACTOR` bypasses the policy. [high DPI][high-dpi-variables]
- UX/UI: use `devicePixelRatio()` for raster or OpenGL work that needs device pixels. [drawing](https://doc.qt.io/qt-6/highdpi.html#drawing)
- Architecture: a model's `index()` ids must be unique per item; stable persistent indexes need begin/end calls to be remapped. [createIndex](https://doc.qt.io/qt-6/qabstractitemmodel.html#createIndex)
- Architecture: any Python object Qt uses without owning must be referenced from Python for as long as Qt uses it. [ownership][unowned-references]

## Verify
- pytest-qt: register widgets with `qtbot.addWidget()` so they are closed after each test; `qapp` gives the application object. [tutorial][tutorial]
- Prefer widget methods (`setCurrentText`, `click()`) to simulated mouse and key events, which depend on the event loop and can be flaky. [tutorial][tutorial]
- Synchronise on asynchronous work with `qtbot.waitSignal(signal, timeout=...)` / `waitSignals`; assert quiet with `assertNotEmitted(..., wait=ms)`. [signals][signals]
- `waitSignal(timeout=None)` waits forever and `timeout=0` expects the signal inside the `with` block; always set a finite timeout in CI. [signals][signals]
- `waitSignals([...], order="strict")` requires exact order, `"simple"` allows other signals in between; use `check_params_cb` to match arguments. [signals][signals]
- The `qt_default_raising` ini option changes the default of `raising`; an explicit `raising` argument overrides it. [signals][signals]
- By default a `waitSignal` timeout raises `qtbot.TimeoutError`; with `raising=False` check `blocker.signal_triggered`. [signals][signals]
- Run tests with a finite `waitSignal` timeout so a missing signal fails fast instead of hanging. [signals][signals]
- Check the pinned PySide6 version and supported Python range before upgrading. [PyPI](https://pypi.org/project/PySide6/)

[threads-and-modules]: https://doc.qt.io/qt-6/threads-modules.html#painting-in-threads
[per-thread-event-loop]: https://doc.qt.io/qt-6/threads-qobject.html#per-thread-event-loop
[thread-access]: https://doc.qt.io/qt-6/threads-qobject.html#accessing-qobject-subclasses-from-other-threads
[signals-across-threads]: https://doc.qt.io/qt-6/threads-qobject.html#signals-and-slots-across-threads
[qthread-run]: https://doc.qt.io/qt-6/qthread.html#run
[qtimer]: https://doc.qt.io/qt-6/qtimer.html#details
[begininsertrows]: https://doc.qt.io/qt-6/qabstractitemmodel.html#beginInsertRows
[datachanged]: https://doc.qt.io/qt-6/qabstractitemmodel.html#dataChanged
[reentrancy]: https://doc.qt.io/qt-6/threads-qobject.html#qobject-reentrancy
[qwidget]: https://doc.qt.io/qt-6/qwidget.html
[choosing-an-approach]: https://doc.qt.io/qt-6/threads-technologies.html#choosing-an-appropriate-approach
[high-dpi-variables]: https://doc.qt.io/qt-6/highdpi.html#environment-variable-reference
[unowned-references]: https://doc.qt.io/qtforpython-6/shiboken2/typesystem_ownership.html#not-saving-unowned-objects-references
[signals]: https://pytest-qt.readthedocs.io/en/latest/signals.html
[parent-child]: https://doc.qt.io/qtforpython-6/shiboken2/typesystem_ownership.html#parent-child-relationship
[tutorial]: https://pytest-qt.readthedocs.io/en/latest/tutorial.html

# Unity

Applies to: Unity 6 (6000.x) manual and script reference; Input System package 1.17 to 1.20; Addressables 2.3; Memory Profiler 1.1. Related: [game development](game-dev.md), [Godot](godot.md), [C# and .NET](../software/csharp-dotnet.md), [performance](../cross-cutting/performance.md), [concurrency](../cross-cutting/concurrency.md), [testing](../cross-cutting/testing.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md)

## Correctness
- Event function summaries: `Awake` runs when a script instance loads; `OnEnable` when the component of an active GameObject is enabled; `Start` on the frame the script is enabled, just before its first `Update`. [MonoBehaviour][monobehaviour]
- `FixedUpdate` runs at regular intervals as part of the physics update; `Update` and `LateUpdate` run every frame only while the behaviour is enabled. [MonoBehaviour][monobehaviour]
- Do not rely on the order of the same event function across different GameObjects or instances of one script; order between different scripts is set in Script Execution Order. [Order of execution for event functions][order-of-execution-for-event-functions]
- `sceneLoaded` is raised after `OnEnable` and before `Start` for all objects in the scene. [Order of execution for event functions][order-of-execution-for-event-functions]
- Move physics bodies and apply forces in `FixedUpdate`; the fixed interval is `Time.fixedDeltaTime` of in-game time and is affected by `Time.timeScale`. [Time.fixedDeltaTime][time-fixeddeltatime]
- `Time.fixedDeltaTime` is quantized when set; the value read back can differ by one unit of least precision. [Time.fixedDeltaTime][time-fixeddeltatime]
- A destroyed `UnityEngine.Object` still exists as a C# object but `== null` returns true, because Unity's `==` checks the native object as well as the managed reference. [Object equality operator](https://docs.unity.com/en-us/engine/6000.0/script-reference/unityengine/object/op-equality)
- A destroyed MonoBehaviour does not support the null-conditional (`?.`) or null-coalescing (`??`) operators; test with `== null`, `!= null` or the implicit bool conversion instead. [MonoBehaviour][monobehaviour]
- Static analysers flag `?.`, `??`, `is null` and `ReferenceEquals` on Unity objects as bypassing the lifetime check; write an explicit `== null` when the lifetime is meant. [Rider/ReSharper: unintended bypass of lifetime check][rider-resharper-unintended-bypass-of-lifetime-check]
- `Destroy` takes effect after the current `Update` loop and before rendering, so the object is still usable for the rest of the frame; it is safe on null or already destroyed objects. [Object.Destroy][object-destroy]
- `Destroy(obj, t)` is scheduled even if the calling script is later disabled or destroyed, and `t` is scaled by `Time.timeScale` (0 delays it until time resumes). [Object.Destroy][object-destroy]
- Destroying a GameObject destroys its components and transform children; destroying a component removes only that component. [Object.Destroy][object-destroy]
- A field serializes only if it is public, or private/protected with `[SerializeField]`, and is not `static`, `const` or `readonly`, and has a serializable type. [Script serialization rules][script-serialization-rules]
- Properties are not serialized; serialize the backing field with `[SerializeField]` (and `[field: NonSerialized]` on auto-properties that must be excluded). [Script serialization rules][script-serialization-rules]
- Dictionaries, multidimensional arrays, jagged arrays and nested containers do not serialize; wrap in a `[Serializable]` class or struct, or implement `ISerializationCallbackReceiver`. [Script serialization rules][script-serialization-rules]
- Custom classes serialize inline by value and need `[Serializable]`; inline serialization cannot hold `null` (an object with default fields appears instead) and drops derived-type data. [Script serialization rules][script-serialization-rules]
- Use `[SerializeReference]` for null, polymorphism or shared references; it keeps the derived type, but inline serialization is more efficient when you do not need those. [Script serialization rules][script-serialization-rules]
- A ScriptableObject is shared by all references; a runtime change affects every user of that asset. In the Editor, changes made in Play mode can persist into Edit mode. [ScriptableObject][scriptableobject]
- In a built Player, ScriptableObject assets are read-only data; keep runtime state in non-serialized fields or plain C# objects, and reset it in `OnEnable`. [ScriptableObject][scriptableobject]
- Script edits to a ScriptableObject in Edit mode need `EditorUtility.SetDirty` or they may not persist. [ScriptableObject][scriptableobject]
- With Domain Reload disabled, static fields and static event subscriptions survive between Play sessions; reset them in a `[RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]` method (runtime code) or `[InitializeOnEnterPlayMode]` (editor code). [Domain reloading][domain-reloading]
- With Scene Reload disabled, scene objects keep their prior state; do not assume freshly loaded scene values. [Enter Play Mode settings][enter-play-mode-settings]
- Asset database refreshes that detect script changes still trigger a domain reload even when reload on entering Play mode is disabled. [Domain reloading][domain-reloading]
- Coroutines and tasks: regular .NET `Task` and async methods resume in the `Update` phase; the order relative to resumed coroutines is not guaranteed. [Order of execution for event functions][order-of-execution-for-event-functions]
- An `Awaitable` is pooled once awaited: never await the same instance twice (undefined behaviour, exception or deadlock); convert to `Task` to await several times. [Awaitable introduction][awaitable-introduction]
- After `Awaitable.BackgroundThreadAsync()` code is off the main thread; return with `Awaitable.MainThreadAsync()` before using Unity APIs. [Awaitable introduction][awaitable-introduction]
- Awaitable continuations resume on the caller's thread (main thread if called from it); use `Application.exitCancellationToken` to stop background work when leaving Play mode. [Awaitable continuations][awaitable-continuations]
- `MonoBehaviour.destroyCancellationToken` is cancelled when the MonoBehaviour is destroyed; pass it to long-running async work. [MonoBehaviour][monobehaviour]
- Unity APIs are not thread-safe and can be called only from the main thread (the pool APIs state this explicitly); copy values like `Time.deltaTime` before handing work to a thread or job. [Pooling and reusing objects][pooling-and-reusing-objects]
- Input System: with the PlayerInput component, read input from its copy of the actions; reading `InputSystem.actions` directly disables automatic device assignment. [PlayerInput workflow][playerinput-workflow]
- PlayerInput handlers (Unity Events) receive an `InputAction.CallbackContext`; read the value from it on each call. [PlayerInput workflow][playerinput-workflow]
- Dispose every `RebindingOperation` (`Dispose()`), or it leaks unmanaged memory; the API example disposes in `OnDisable`. [Interactive rebinding](https://docs.unity3d.com/Packages/com.unity.inputsystem@1.20/manual/interactive-rebinding.html)
- Addressables keep a reference count per loaded item: mirror every load with a release, using the asset or the returned handle. [Addressables memory management][addressables-memory-management]
- A released asset stays in memory until its whole AssetBundle unloads; a bundle's contents cannot be unloaded partly. [Addressables memory management][addressables-memory-management]
- Object pools: reset state on get or release and deactivate GameObjects on release so they stop receiving `Update` while idle; `Clear()` between levels. [Pooling and reusing objects][pooling-and-reusing-objects]

## Performance
- Avoid temporary strings: build text only when the value changes, keep static labels separate, reuse one `StringBuilder`, or use `TMP_Text.SetText(char[])`. [Reference types][reference-types]
- Avoid boxing: passing `int`, `float` or other value types to `object` parameters allocates; the compiler does not warn, so find it in CPU traces (`Box(...)`) or IL (`box`). [Reference types][reference-types]
- Avoid closures in code that runs often: a lambda that captures a local allocates a closure object; method references are reference types and allocate too. [Reference types][reference-types]
- `params` methods allocate an array on each call; use an overload without `params` when one exists. [Reference types][reference-types]
- Use `ObjectPool<T>` where profiling shows create/destroy churn; the collection check (throws on double release) works only in the Editor, and pools are main-thread only. [Pooling and reusing objects][pooling-and-reusing-objects]
- Awaitable coroutines are usually more efficient than iterator coroutines, but a per-GameObject `await Awaitable.NextFrameAsync()` loop on very many objects causes performance problems. [Awaitable introduction][awaitable-introduction]
- Find allocations and leaks with the Profiler and the Memory Profiler (snapshots of memory use); measure on the target build, see [performance](../cross-cutting/performance.md). [Memory Profiler][memory-profiler]
- Monitor Addressables loads and unloads with the Profiler to detect asset churn: releasing the last asset of a bundle and reloading it immediately forces an unload and reload; keep related assets loaded across transitions. [Addressables memory management][addressables-memory-management]
- Shared ScriptableObject data is stored once for all prefabs that reference it instead of per prefab. [ScriptableObject][scriptableobject]
- Inline serialization is more efficient than `[SerializeReference]`; use the latter only when needed. [Script serialization rules][script-serialization-rules]
- Disabling Domain and Scene reload speeds entering Play mode at the cost of accuracy; test with the most restrictive setting your project uses. [Enter Play Mode settings][enter-play-mode-settings]

## Security
- Do not rely on ScriptableObject or Player-side assets for tamper-proof state; they are readable data in a build. Persist player progress in files and validate on load; see [security](../cross-cutting/security.md). [ScriptableObject][scriptableobject]
- Loaded Addressables content and save data are untrusted input; see [security](../cross-cutting/security.md). [Addressables memory management][addressables-memory-management]

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| "MissingReferenceException: The object of type 'X' has been destroyed but you are still trying to access it" | High | Used a destroyed object (event handler, coroutine, async continuation) | Unsubscribe in `OnDisable`/`OnDestroy`, pass `destroyCancellationToken`, test with `== null`. Your script should either check if it is null or you should not destroy the object. |
| Destroyed object passes a `??` or `?.` check | High | C# null operators skip Unity's lifetime check | Explicit `== null`, `if (obj)` |
| "UnityException: get_xxx can only be called from the main thread" | High | Unity API called from a thread or after `BackgroundThreadAsync` | Copy values first, `MainThreadAsync` before Unity calls |
| Public field shows in Inspector but data is lost / resets | Medium | Type not serializable (dictionary, property, nested list) | Wrap in `[Serializable]` type or use callbacks |
| Derived-class data lost, `null` field becomes an object | Medium | Inline serialization of a base-typed field | `[SerializeReference]` |
| Static value or event still set after stopping Play mode | High | Domain Reload disabled | Reset in `SubsystemRegistration` / `[InitializeOnEnterPlayMode]` |
| ScriptableObject keeps Play-mode values | Medium | Runtime state written to a shared asset | Non-serialized runtime fields, reset in `OnEnable`, or instantiate a copy |
| Periodic frame hitch | Medium | GC from per-frame allocations (strings, boxing, closures, `params`) | Profile allocations, reuse buffers, cache delegates |
| Memory stays high after releasing an Addressable | Medium | Bundle not unloaded while other assets in it are alive | Group assets by lifetime, release all references |
| Memory leak in Editor/native heap | Medium | `RebindingOperation` never disposed | `Dispose()` in `OnDisable`/callbacks |
| Awaitable gives exception or deadlock | High | Awaited the same `Awaitable` twice | Await once or convert to `Task` |
| Async loop keeps running after object destroyed | High | `Awaitable` is not stopped by destruction | Pass `destroyCancellationToken`, catch `OperationCanceledException` |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `obj?.Method()` or `obj ?? other` on a Unity object | `if (obj != null)` / `if (obj)` | Bypasses lifetime check |
| Moving a Rigidbody in `Update` | Move/apply forces in `FixedUpdate` | Physics runs at the fixed step |
| Building strings in `Update` | Update text on change | Allocation every frame |
| Passing value types to `object` | Generic or typed overloads | Boxing allocations |
| Capturing lambdas created every frame | Cached delegate or method | Closure allocation |
| `async void` loops with no token | `async Awaitable` with `destroyCancellationToken` | Runs after the object is gone |
| Mutating a shared ScriptableObject for runtime state | Runtime copy or non-serialized state | Affects every user and the Editor asset |
| Static singletons assumed reset | Explicit reset on entering Play mode | Domain Reload may be off |
| Dictionary field expected in Inspector | List of serializable pairs | Dictionaries do not serialize |
| Loading without releasing | Pair every load with a release | Reference counts never reach zero |

## Edge cases
- Functional: `Start` waits until the component is first enabled; `Update` runs only while enabled; use `OnEnable`/`OnDisable` for subscribe/unsubscribe. [MonoBehaviour][monobehaviour]
- Functional: after the native component is destroyed, the MonoBehaviour's C# object stays in memory until collected. [MonoBehaviour][monobehaviour]
- Functional: with `Destroy(obj, t)` at `timeScale` 0 (pause), the destruction waits; objects meant to disappear while paused need another approach. [Object.Destroy][object-destroy]
- Functional: an array or list of inline-serialized elements stores a copy of each, so one shared instance becomes several after reload. [Script serialization rules][script-serialization-rules]
- Functional: auto-properties serialize only during hot reload, which can hide a missing `[SerializeField]` until a build. [Script serialization rules][script-serialization-rules]
- Non-functional: Unity does not stop background code when you exit Play mode. [Awaitable continuations][awaitable-continuations]
- Non-functional: Addressables Event Viewer-style tools show reference counts, not memory size; verify memory in the Memory Profiler. [Addressables memory management][addressables-memory-management]
- UX/UI: PlayerInput supports run-time rebinding; remapping rules for games are in [game development](game-dev.md). [PlayerInput workflow][playerinput-workflow]
- Architecture: PlayerInput with PlayerInputManager lets new players join when input arrives from a new device. [PlayerInput workflow][playerinput-workflow]

## Verify
- Order of events: log `Awake`, `OnEnable`, `Start`, `FixedUpdate`, `Update`, `LateUpdate`, `OnDisable`, `OnDestroy` in a test script before relying on an order. [Order of execution for event functions][order-of-execution-for-event-functions]
- Analysers: the Rider/ReSharper Unity plugin warns on lifetime-check bypass (`?.`, `??`). [Rider/ReSharper wiki][rider-resharper-unintended-bypass-of-lifetime-check]
- Profiler and Memory Profiler: capture before and after on the target platform build. [Memory Profiler][memory-profiler]
- Test Play mode with each Enter Play Mode setting the team uses, including Reload Domain and Reload Scene disabled. [Enter Play Mode settings][enter-play-mode-settings]
- Addressables: use the Profiler module to watch load and unload. [Addressables memory management][addressables-memory-management]

[monobehaviour]: https://docs.unity.com/en-us/engine/6000.0/script-reference/unityengine/monobehaviour
[order-of-execution-for-event-functions]: https://docs.unity.com/en-us/engine/6000.0/manual/scripting/managing-update-order/execution-order
[time-fixeddeltatime]: https://docs.unity.com/en-us/engine/6000.0/script-reference/unityengine/time/fixeddeltatime
[rider-resharper-unintended-bypass-of-lifetime-check]: https://github.com/JetBrains/resharper-unity/wiki/Possible-unintended-bypass-of-lifetime-check-of-underlying-Unity-engine-object
[object-destroy]: https://docs.unity.com/en-us/engine/6000.0/script-reference/unityengine/object/destroy
[script-serialization-rules]: https://docs.unity.com/en-us/engine/6000.0/manual/programming-environment/code-reload-serialization/script-serialization/rules
[scriptableobject]: https://docs.unity.com/en-us/engine/6000.0/manual/scripting/get-started/fundamental-unity-types/class-scriptable-object
[domain-reloading]: https://docs.unity3d.com/6/Documentation/Manual/domain-reloading.html
[enter-play-mode-settings]: https://docs.unity.com/en-us/engine/6000.0/manual/programming-environment/code-reload-serialization/code-reloading-editor/configurable-enter-play-mode
[awaitable-introduction]: https://docs.unity.com/en-us/engine/6000.0/manual/scripting/programming-distribute-work-threads/async-await-support/async-awaitable-introduction
[awaitable-continuations]: https://docs.unity.com/en-us/engine/6000.0/manual/scripting/programming-distribute-work-threads/async-await-support/async-awaitable-continuations
[pooling-and-reusing-objects]: https://docs.unity.com/en-us/engine/6000.0/manual/analysis/performance-memory/managed-memory/optimizing-code-managed-memory/reusable-code
[playerinput-workflow]: https://docs.unity3d.com/Packages/com.unity.inputsystem@1.17/manual/Workflow-PlayerInput.html
[addressables-memory-management]: https://docs.unity3d.com/Packages/com.unity.addressables@2.3/manual/MemoryManagement.html
[reference-types]: https://docs.unity.com/en-us/engine/6000.0/manual/analysis/performance-memory/managed-memory/optimizing-code-managed-memory/reference-types
[memory-profiler]: https://docs.unity3d.com/Packages/com.unity.memoryprofiler@1.1/manual/index.html

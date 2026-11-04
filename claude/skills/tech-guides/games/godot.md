# Godot

Applies to: Godot 4.x, rules checked against the stable (4.x) manual and class reference; the project's pinned minor version (4.7) was not separately verified, so check the version selector on a rule that looks changed. Related: [game development](game-dev.md), [Unity](unity.md), [performance](../cross-cutting/performance.md), [testing](../cross-cutting/testing.md), [concurrency](../cross-cutting/concurrency.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md)

## Correctness
- `_process(delta)` runs once per drawn frame at a varying rate; `_physics_process(delta)` runs at a fixed rate (60 per second by default, Project Settings > Physics > Common > Physics Ticks per Second). [Idle and physics processing](https://docs.godotengine.org/en/stable/tutorials/scripting/idle_and_physics_processing.html)
- Put anything that involves the physics engine, and body movement, in `_physics_process`; moving bodies in `_process` makes results depend on frame rate. [Using CharacterBody2D](https://docs.godotengine.org/en/stable/tutorials/physics/using_character_body_2d.html)
- Multiply speed values by `delta`; `move_and_slide()` already applies the timestep, so do not multiply `velocity` by `delta` for it, but still multiply accelerations such as gravity. [Physics introduction](https://docs.godotengine.org/en/stable/tutorials/physics/physics_introduction.html)
- Order on entering the tree: parent `_enter_tree()`, children `_enter_tree()`, children `_ready()`, then parent `_ready()`; a child is ready before its parent. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- `_ready()` is called once per node; removing and re-adding a node does not call it again unless you call `request_ready()`. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- Member initialization order is: type default, initializers top to bottom, `_init()`, exported values (scenes and resources), `@onready` variables, then `_ready()`. [GDScript reference](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html)
- Use `_init()` only for setup that does not need the SceneTree; use `_ready()` for work that needs children or the tree. [Godot notifications](https://docs.godotengine.org/en/stable/tutorials/best_practices/godot_notifications.html)
- Do not combine `@onready` with `@export` on one variable; the `@onready` value overrides the exported one (`ONREADY_WITH_EXPORT` is an error by default). [GDScript reference](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html)
- `add_child()` fails if the node already has a parent; call `remove_child()` first. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- A node added with `add_child()` and no `owner` is not saved with the scene and is not shown in the editor tree; owner must be an ancestor (usually the scene root). [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- `queue_free()` deletes the node and all its children at the end of the frame, is safe to call repeatedly, and leaves the node usable until then; prefer it to `free()`. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- `free()` deletes immediately and invalidates every reference; check validity with `is_instance_valid()`, not `== null`. `is_queued_for_deletion()` is true only for the node you queued, not its children. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- `remove_child()` does not delete the node or its children; you must free it yourself. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- Free a branch by freeing its top node; children go with it. [Nodes and scene instances](https://docs.godotengine.org/en/stable/tutorials/scripting/nodes_and_scene_instances.html)
- Connect signals with a Callable: `signal_name.connect(method)` (no strings), usually in `_ready()`; emit with `signal_name.emit(args)`. [Using signals](https://docs.godotengine.org/en/stable/getting_started/step_by_step/signals.html)
- A signal can be connected to the same Callable only once, otherwise `connect()` errors (`ERR_INVALID_PARAMETER`); check `is_connected()` first. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- `disconnect()` errors if the connection does not exist; check `is_connected()` first. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- `CONNECT_ONE_SHOT` disconnects after the first emission; `CONNECT_DEFERRED` runs the callable at idle time instead of immediately. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- If the connected Callable's object is freed, the connection is lost; you do not need to disconnect before freeing it. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- A lambda copies captured locals once at creation; later changes to the outer variable are not seen, and assigning to it inside the lambda only shadows it. Arrays, dictionaries and objects are shared by reference. [GDScript reference](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html)
- `await` turns the function into a coroutine; callers that need its result must `await` it too. Awaiting a non-signal, non-coroutine returns immediately. [GDScript reference](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html)
- Signals up, calls down: a child emits signals; the parent calls methods on the child or injects references. A child should not reach into parents or siblings with `get_node`. [Scene organization](https://docs.godotengine.org/en/stable/tutorials/best_practices/scene_organization.html)
- Use an autoload only for systems that track their own data, need global access and can run in isolation; autoloads load top to bottom in the listed order and sit before the current scene under root. [Scene organization](https://docs.godotengine.org/en/stable/tutorials/best_practices/scene_organization.html), [Singletons (autoload)](https://docs.godotengine.org/en/stable/tutorials/scripting/singletons_autoload.html)
- Never `free()` or `queue_free()` an autoload at runtime; the engine crashes. [Singletons (autoload)](https://docs.godotengine.org/en/stable/tutorials/scripting/singletons_autoload.html)
- Resources are cached by path: every load of the same path returns the same object, so changing a loaded resource changes it for all users. [Resource](https://docs.godotengine.org/en/stable/classes/class_resource.html)
- `Resource.duplicate()` is shallow by default (nested arrays, dictionaries and resources stay shared); use `duplicate(true)` or `duplicate_deep()` (4.5+) for independent copies. [Resource](https://docs.godotengine.org/en/stable/classes/class_resource.html)
- `resource_local_to_scene = true` gives each scene instance its own copy of the resource; it defaults to `false`, and changing it at runtime does not affect copies that already exist. [Resource](https://docs.godotengine.org/en/stable/classes/class_resource.html)
- Custom resources do not emit `changed` automatically on property change; call `emit_changed()` from the setter. [Resource](https://docs.godotengine.org/en/stable/classes/class_resource.html)
- Collision: a layer is where an object is, a mask is the layers it scans; an object is ignored if it is on none of the other's mask layers. Both default to layer 1. [Physics introduction](https://docs.godotengine.org/en/stable/tutorials/physics/physics_introduction.html)
- A collision object needs at least one assigned shape to collide; resize shapes with their handles, do not scale them in the editor. [Physics introduction](https://docs.godotengine.org/en/stable/tutorials/physics/physics_introduction.html)
- Move a `CharacterBody` each tick with `move_and_slide()` or `move_and_collide()`; set `position` only to teleport, because it bypasses collision; the engine does not apply gravity to it, your code must. [Using CharacterBody2D](https://docs.godotengine.org/en/stable/tutorials/physics/using_character_body_2d.html)
- `move_and_slide()` reads and updates `velocity`, slides up to `max_slides` times (default 4 in 2D, 6 in 3D), and uses `up_direction` (default `Vector2(0, -1)`) for `is_on_floor()`, `is_on_wall()`, `is_on_ceiling()`; read collisions after the call. [Using CharacterBody2D](https://docs.godotengine.org/en/stable/tutorials/physics/using_character_body_2d.html)
- `move_and_collide()` stops at the first hit and returns a collision object or `null`; it applies no response. [Using CharacterBody2D](https://docs.godotengine.org/en/stable/tutorials/physics/using_character_body_2d.html)
- `RigidBody` is simulated by the engine: apply forces, do not set `position` or `linear_velocity`, and change physics state in `_integrate_forces()`; sleeping bodies skip it. [Physics introduction](https://docs.godotengine.org/en/stable/tutorials/physics/physics_introduction.html)
- `StaticBody` is never moved by physics; `Area` detects overlaps and emits enter/exit signals but does not collide. [Physics introduction](https://docs.godotengine.org/en/stable/tutorials/physics/physics_introduction.html)
- Handle discrete events (press, release, UI) in `_unhandled_input()` so the GUI gets them first; poll continuous held state (`Input.get_vector()`, `Input.is_action_pressed()`) in `_physics_process()`. [Using InputEvent](https://docs.godotengine.org/en/stable/tutorials/inputs/inputevent.html)
- Use Input Map actions rather than raw keys; actions can be changed at runtime through `InputMap`, but changes are not saved, so persist your own bindings. [Using InputEvent](https://docs.godotengine.org/en/stable/tutorials/inputs/inputevent.html)
- Stop propagation with `Viewport.set_input_as_handled()` once an event is consumed. [Using InputEvent](https://docs.godotengine.org/en/stable/tutorials/inputs/inputevent.html)
- `process_mode` controls pausing: `PAUSABLE` stops when `SceneTree.paused`, `ALWAYS` keeps running (menus), `DISABLED` never runs. The default `INHERIT` follows the parent. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- Save to `user://`, which is writable in exported projects; `res://` is read-only at runtime. On HTML5 `user://` is a virtual filesystem in IndexedDB. [Data paths](https://docs.godotengine.org/en/stable/tutorials/io/data_paths.html)
- Before loading, check `FileAccess.file_exists()`; check each `JSON.parse()` result against `OK` and skip bad lines; free existing persistent nodes before restoring so objects are not duplicated. [Saving games](https://docs.godotengine.org/en/stable/tutorials/io/saving_games.html)
- Seed `RandomNumberGenerator` explicitly for reproducible sequences and save its `state`; the algorithm is an implementation detail. [RandomNumberGenerator](https://docs.godotengine.org/en/stable/classes/class_randomnumbergenerator.html)

## Performance
- Typed GDScript uses optimized opcodes when types are known at compile time; annotate variables, parameters and returns. [Static typing in GDScript](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/static_typing.html)
- Use typed collections (`Array[Type]`, `Dictionary[K, V]` (4.4+)); the element type applies to `for` variables and indexing, not to methods like `push_back`. [Static typing in GDScript](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/static_typing.html)
- Do not run logic every frame if it does not need to; use a `Timer` and its `timeout` signal, and toggle processing with `set_process()` / `set_physics_process()`. [Godot notifications](https://docs.godotengine.org/en/stable/tutorials/best_practices/godot_notifications.html), [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- Keep a `PackedScene` loaded when instancing many times; `preload()` loads at script compile time, `load()` at the point of the call. [Nodes and scene instances](https://docs.godotengine.org/en/stable/tutorials/scripting/nodes_and_scene_instances.html)
- Profile with the built-in Profiler: it is off by default and costs time while running; read Self time, not inclusive time, to find the culprit. [The profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- Time small sections with `Time.get_ticks_usec()` before and after, divide by 1,000,000.0 for seconds. [The profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- The built-in profiler does not support C#; use a .NET profiler with the Godot plugin. [The profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- For thread-heavy bulk work use the servers API; it is fully thread-safe. Rendering and physics servers need their thread-safe settings turned on first. [Thread-safe APIs](https://docs.godotengine.org/en/stable/tutorials/performance/thread_safe_apis.html)
- Complex scenes can load slowly; use background loading or a loading indicator. [Singletons (autoload)](https://docs.godotengine.org/en/stable/tutorials/scripting/singletons_autoload.html)
- Cross-cutting measuring rules: see [performance](../cross-cutting/performance.md).

## Security
- Keep `.godot/export_credentials.cfg` (passwords, keys) out of version control; `export_presets.cfg` is safe to commit. [Exporting projects](https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html)
- Treat scene paths and other values read from a save file as untrusted: the saving example `load()`s a stored `filename` without validating it, so validate before loading. [Saving games](https://docs.godotengine.org/en/stable/tutorials/io/saving_games.html)
- Never write to `res://` at runtime; it is read-only in exports. [Data paths](https://docs.godotengine.org/en/stable/tutorials/io/data_paths.html)
- Other input and secrets rules: [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| "Cannot call method '<name>' on a previously freed instance." / "Invalid access to property or key '<name>' on a base object of type 'previously freed'." (4.3+; 4.0-4.2: "Invalid get index '<name>' (on base: 'previously freed').") | High | Held reference to a freed node (`free()` or `queue_free()` done) | Guard with `is_instance_valid()`, clear references on free, prefer signals |
| "Parent node is busy setting up children, `add_child()` failed" | High | `add_child()` on a parent that is still adding its children (for example from a child's `_ready()`/`_enter_tree()` into its parent or into `get_tree().root`) | `add_child.call_deferred(child)`; consider using it instead of a direct call. |
| "Can't change this state while flushing queries. Use `call_deferred()` or `set_deferred()`" | High | Changing physics state from a physics signal callback | `set_deferred()` / `call_deferred()` |
| "Cannot call method on a null value" in `_ready()` | High | Child path wrong, or node accessed before it is in the tree | Use `@onready`, check the path, `get_node_or_null()` |
| Connection error on `connect()` (`ERR_INVALID_PARAMETER`) | Medium | Same signal and Callable connected twice | `is_connected()` guard |
| Error on `disconnect()` | Medium | Connection does not exist | `is_connected()` guard |
| Character moves at different speed per frame rate | High | Movement in `_process`, or `delta` misapplied | Move in `_physics_process`; do not multiply `velocity` by `delta` for `move_and_slide()` |
| All enemies share health / state | High | Shared resource (cached by path) modified at runtime | `duplicate()` or `resource_local_to_scene` |
| Object does not collide | High | Layer/mask mismatch, no shape, shape scaled | Check layers, masks and shape |
| Engine crash after freeing a singleton | Critical | `free()`/`queue_free()` on an autoload | Never free autoloads |
| Save works in editor, fails in export | High | Wrote to `res://` | Write to `user://` |
| Data file missing in export | High | Non-resource files not in the export filter | Add an include filter for `.json`, `.txt`, `.csv` |
| Scene crash or wrong data from a thread | Critical | Scene tree touched off the main thread | `call_deferred`, build off-tree then add on main thread |
| `ONREADY_WITH_EXPORT` error | Medium | `@onready` with `@export` on one variable | Pick one |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Setting `position` each tick on a `CharacterBody` or `RigidBody` | `move_and_slide()` / forces / `_integrate_forces()` (`position` only to teleport) | Bypasses collision and simulation |
| `x == null` to test a freed object | `is_instance_valid(x)` | Freed objects are not `null` |
| `free()` on nodes | `queue_free()` | Immediate free breaks pending callbacks |
| `get_node("../Other")` from a child | Parent passes the reference, or a signal | Scene depends on its surroundings |
| Autoload for everything | Autoload for self-contained systems only | Hidden global coupling |
| Polling one-shot presses in `_process` | `_unhandled_input()` for events, polling only for held state | Runs every frame |
| Untyped variables everywhere | Typed variables and collections | Slower opcodes, hidden type errors |
| `x as Type` to test a type | `is` check or `assert()` | `as` yields `null` on mismatch and hides bugs |
| Mutating a shared resource | Duplicate or local-to-scene | Cached resource is one object |
| `physics` work in threads on default settings | Servers API or main thread | Physics is not thread-safe by default |

## Edge cases
- Functional: typed `Array` assigned to a different element type fails; copy with `assign()`. [GDScript reference](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html)
- Functional: setters run even when assigned inside the class, but initializers do not trigger them; assigning the property from a function called inside its own setter recurses forever. [GDScript reference](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/gdscript_basics.html)
- Functional: `call_deferred()` always returns `null`; deferring a method from itself recurses endlessly. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- Functional: `set_deferred()` keeps the old value until the end of the frame. [Object](https://docs.godotengine.org/en/stable/classes/class_object.html)
- Functional: `duplicate()` fails for custom resources whose `_init()` has required parameters. [Resource](https://docs.godotengine.org/en/stable/classes/class_resource.html)
- Functional: a failed cast to a built-in type raises an error, while `as` to an object type yields `null`. [Static typing in GDScript](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/static_typing.html)
- Non-functional: only one thread should build or load a scene chunk, and no thread may modify one resource while others use it; resizing arrays or dictionaries across threads needs a mutex. [Thread-safe APIs](https://docs.godotengine.org/en/stable/tutorials/performance/thread_safe_apis.html)
- Non-functional: `AStar2D`, `AStar3D` and `AStarGrid2D` are not thread-safe; give each thread its own object. [Thread-safe APIs](https://docs.godotengine.org/en/stable/tutorials/performance/thread_safe_apis.html)
- Non-functional: exports need export templates installed; files starting with a period are never exported. [Exporting projects](https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html)
- UX/UI: on pause, menu nodes need `process_mode = ALWAYS` or they freeze with the game. [Node](https://docs.godotengine.org/en/stable/classes/class_node.html)
- Architecture: a node should be a child only if it should be removed with its parent; otherwise give it its own place in the tree. [Scene organization](https://docs.godotengine.org/en/stable/tutorials/best_practices/scene_organization.html)

## Verify
- GDScript warnings: enable Project Settings > Debug > GDScript (Advanced Settings), including `UNTYPED_DECLARATION` and the `UNSAFE_*` warnings. [Static typing in GDScript](https://docs.godotengine.org/en/stable/tutorials/scripting/gdscript/static_typing.html)
- Debugger: breakpoints, Remote scene view, Visible Collision Shapes in the running game. [Overview of debugging tools](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/overview_of_debugging_tools.html)
- Profiler: Start in the Profiler tab, pause on a spike, compare Self time. [The profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- Export: run `--export-release` / `--export-debug` from the command line with a preset name and test the exported build, not only the editor run. [Exporting projects](https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html)

# Game development

Applies to: engine-neutral rules; engine behaviour checked against Godot 4 stable docs, Unity 6 docs and current MDN pages (web canvas games). Related: [Godot](godot.md), [Unity](unity.md), [performance](../cross-cutting/performance.md), [testing](../cross-cutting/testing.md), [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md), [security](../cross-cutting/security.md)

## Correctness
- Drive the loop from the platform's frame callback and measure elapsed time from its timestamp, not from `Date`; `Date` is imprecise and can be changed by the system clock. [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)
- Multiply speeds by the time since the previous call (delta time); without it, movement depends on frame rate and runs faster on faster machines. [Godot idle and physics processing](https://docs.godotengine.org/en/stable/tutorials/scripting/idle_and_physics_processing.html)
- Browser canvas games: use the `requestAnimationFrame` timestamp to compute progress per frame, or animation runs faster on high refresh-rate screens. [MDN requestAnimationFrame](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame)
- `requestAnimationFrame` is one-shot: request the next frame in every callback, and keep the returned id (an opaque value, not a usable sentinel) to cancel. [MDN requestAnimationFrame](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame)
- Run physics and other simulation that must be stable at a fixed interval, separate from the render rate; code that touches the physics engine belongs in the fixed-rate callback. [Godot idle and physics processing](https://docs.godotengine.org/en/stable/tutorials/scripting/idle_and_physics_processing.html)
- Fixed-timestep loop (accumulator pattern): update the simulation at a constant frequency and draw as often as possible; the update step is the authority for game state and advances by exactly the tick length. [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)
- Render between updates by interpolating or predicting from the last two states; the draw step may run more or less often than update. [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)
- Cap the time credited after a slow frame (Unity: maximum allowed timestep); uncapped catch-up after a hitch feeds huge steps into the simulation. [Unity Time.maximumDeltaTime](https://docs.unity.com/en-us/engine/6000.0/script-reference/unityengine/time/maximumdeltatime)
- In a fixed-step loop input is not seen until the next update; queue input events and consume them in the update step so a press and release between two updates is not lost. [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)
- A time-scale (slow motion, pause) changes the in-game time the engine reports, and fixed steps stay relative to it (Unity: a `fixedDeltaTime` of 1 s at scale 0.5 fires every 2 real seconds). [Unity Time.fixedDeltaTime](https://docs.unity.com/en-us/engine/current/script-reference/unityengine/time/fixeddeltatime)
- Poll gamepad state fresh every frame (`navigator.getGamepads()`), not from a stored object; entries can be `null` and an index can be reused by a different device. [MDN Gamepad API](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API)
- Handle controller disconnect (`gamepaddisconnected`) by dropping that device's state and pausing or prompting; a stale index otherwise keeps reading old values. [MDN Gamepad API](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API)
- Activate pointer-driven controls on the up event, with a way to cancel by moving away, except where the down event is essential (a piano, a gun). [Xbox Accessibility Guideline 107](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107)
- Seeded random generators give a reproducible sequence for a given seed; hash externally sourced seeds, set the seed before the state, and save `state` to resume the sequence. [Godot RandomNumberGenerator](https://docs.godotengine.org/en/stable/classes/class_randomnumbergenerator.html)
- The algorithm behind a seeded generator is an implementation detail; replays or shared seeds that must survive engine upgrades need your own generator. [Godot RandomNumberGenerator](https://docs.godotengine.org/en/stable/classes/class_randomnumbergenerator.html)
- Write save files atomically: write a temporary file in the same directory, flush and `fsync` it, then rename over the target; POSIX `rename` is atomic (also `fsync` the directory), Windows replace-rename is not documented as atomic, so keep the previous save until the new one is verified. [Python os.replace](https://docs.python.org/3/library/os.html)
- Check that a save exists before loading and check every parse result; a missing or malformed file must not crash the load or half-restore the world. [Godot saving games](https://docs.godotengine.org/en/stable/tutorials/io/saving_games.html)
- Pause on `visibilitychange` when `document.hidden` is true and resume only what was playing; blur and focus events do not mean the page is hidden. [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)
- A loop that stops while its tab is in the background leaves a time gap on return; decide explicitly whether to skip, simulate or resync it, because each has failure cases (multiplayer, long gaps, single-player). [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)
- Browsers apply autoplay rules to Web Audio: starting sources outside a user input event can be blocked, and the policy cannot be observed changing, so check it at load and start audio from a user gesture. [MDN Autoplay guide](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay)
- Pointer events unify mouse, pen and touch; track contacts by `pointerId`, use `setPointerCapture` for drags, and handle `pointercancel`. [MDN Pointer events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events)
- Set CSS `touch-action` on an element whose touch gestures you handle, or the browser takes over the gesture and fires `pointercancel`. [MDN Pointer events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events)

## Performance
- Profile before optimizing and read self time, not inclusive time, to find the real cost; a parent looks slow when a child is the problem. See [performance](../cross-cutting/performance.md). [Godot profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- Frame time includes rendering: a spike with healthy script and physics time can come from particles or effects. [Godot profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- Profiling itself costs time; measure with the profiler enabled only while profiling, and time small sections by wrapping them with a high-resolution tick counter. [Godot profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- Do not allocate per frame: string building, boxing of value types, closures that capture locals and `params` arrays all create garbage on the managed heap. [Unity reference types](https://docs.unity.com/en-us/engine/current/manual/analysis/performance-memory/managed-memory/optimizing-code-managed-memory/reference-types)
- Update text only when its value changes and keep static labels separate; rebuilding a string every frame allocates every frame. [Unity reference types](https://docs.unity.com/en-us/engine/current/manual/analysis/performance-memory/managed-memory/optimizing-code-managed-memory/reference-types)
- Pool objects only where the profiler shows create/destroy churn; reset state and deactivate on release, and do not use a pool from other threads. [Unity pooling](https://docs.unity.com/en-us/engine/current/manual/analysis/performance-memory/managed-memory/optimizing-code-managed-memory/reusable-code)
- Keep a loaded prefab or scene resource and instantiate from it; loading it again per spawn repeats the load. [Godot nodes and scene instances](https://docs.godotengine.org/en/stable/tutorials/scripting/nodes_and_scene_instances.html)
- Do not run recurring logic every frame when it does not need to; use a timer. [Godot notifications](https://docs.godotengine.org/en/stable/tutorials/best_practices/godot_notifications.html)
- Handle one-shot input as engine events; poll only continuous held state, once per update. [Godot notifications](https://docs.godotengine.org/en/stable/tutorials/best_practices/godot_notifications.html)
- Canvas games: size the backing store by `devicePixelRatio` and scale the context, or the canvas is blurry on high-density screens; setting `canvas.width` or `height` clears it. [MDN devicePixelRatio](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio)
- Re-size the canvas when `devicePixelRatio` changes (page zoom, window moved to another display); pinch-zoom does not change it. [MDN devicePixelRatio](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio)
- Audio: the output path adds latency (`AudioContext.baseLatency`); the `latencyHint` option is a request the browser may ignore, so measure it rather than assume. [MDN AudioContext.baseLatency](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/baseLatency)
- Keep pointer handlers light; heavy work in them delays the next frame. [MDN Pointer events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events)
- Throttled timers: `setTimeout` is throttled in background tabs and `requestAnimationFrame` stops there, so simulation must not depend on either while hidden. [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)

## Security
- Treat save files, shared seeds and level files as untrusted input: parse with error checks and validate values before use; see [security](../cross-cutting/security.md). [Godot saving games](https://docs.godotengine.org/en/stable/tutorials/io/saving_games.html)
- Keep export credential files (passwords, signing keys) out of version control; export presets themselves are safe to commit. [Godot exporting projects](https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html)
- Gamepad access is gated by user interaction in some browsers as an anti-fingerprinting measure; do not try to work around it. [MDN Gamepad API](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API)
- Do not defeat the browser's coarsened timers or autoplay policy; see [performance](../cross-cutting/performance.md). [MDN Autoplay guide](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Movement or timers run faster on high-refresh monitors | High | Step per frame instead of per elapsed time | Scale by delta time or use a fixed step |
| Objects pass through walls after a lag spike | High | Large delta fed into physics, moved in the render callback | Fixed physics step, cap credited time, move in the physics callback |
| Game freezes or rushes after the tab returns | High | Unbounded catch-up of the background time gap | Decide skip, simulate with a cap, or resync; pause on `visibilitychange` |
| "The AudioContext was not allowed to start" | Medium | Audio started without a user gesture | Create or resume the context in a click or key handler |
| Blurry canvas on HiDPI or after zoom | Low | Backing store not scaled by `devicePixelRatio` | Scale canvas and context, re-run on DPR change |
| Touch drag stops mid-gesture (`pointercancel`) | Medium | Browser took over for pan or zoom | `touch-action`, handle `pointercancel`, release capture |
| Input stuck or wrong player after unplugging a controller | Medium | Stale gamepad object or reused index | Poll fresh, handle `gamepaddisconnected`, key by current index |
| Save file empty or corrupt after crash or power loss | Critical | Wrote the target file in place | Temporary file, flush, `fsync`, rename |
| Replay or lockstep desync | High | Unseeded or engine-shared random, update order dependent on frame rate | Own seeded generator, fixed step, saved state |
| Per-frame hitch every few seconds | Medium | Garbage collection after per-frame allocations | Find allocations in the profiler, remove or reuse |
| Button press lost between two fixed updates | Medium | Input read only inside the update step | Queue input events, consume in update |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `position += speed` per frame | `position += speed * delta` | Frame-rate dependent speed |
| Physics code in the render callback | Fixed-rate physics callback | Unstable results, tunnelling |
| `Date.now()` for frame time | Frame callback timestamp / `performance.now()` | Imprecise, can jump |
| Overwriting the save file directly | Write temp, flush, rename | Partial file on crash |
| Global unseeded random in simulation | Own generator with saved seed and state | No replay, no desync check |
| Building strings and new arrays each frame | Reuse buffers, update on change | GC spikes |
| Reading a held `Gamepad` object | `getGamepads()` each frame | Stale state |
| Activating a button on pointer down | Activate on up with cancel | Accidental activation |
| Colour as the only cue | Colour plus shape or text | Colour-blind players lose information |
| Hard-coded keys | Rebindable actions | Excludes players, blocks other layouts |

## Edge cases
- Functional: the loop may run zero, one or several fixed updates per frame; code must not assume one update per render. [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)
- Functional: changing seed after state discards the state; set seed first. [Godot RandomNumberGenerator](https://docs.godotengine.org/en/stable/classes/class_randomnumbergenerator.html)
- Functional: a gamepad connected before page load may not fire `gamepadconnected` until the player presses a button. [MDN Gamepad API](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API)
- Functional: compatibility mouse events still fire for the primary pointer unless `pointerdown` calls `preventDefault()`; mouse events of a hovering pointer (no button down) cannot be prevented. [MDN Pointer events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events)
- Non-functional: the autoplay policy is not announced when it changes; re-check on load and on user gestures. [MDN Autoplay guide](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay)
- Non-functional: background tabs playing audio, or using WebSockets, WebRTC or IndexedDB, are exempt from timer throttling. [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)
- Non-functional: in a time-scaled game (pause at scale 0) a delayed destroy or timer also waits; use unscaled time for UI that must continue. [Unity Object.Destroy](https://docs.unity.com/en-us/engine/current/script-reference/unityengine/object/destroy)
- UX/UI: allow controls to be remapped; offer remapping of actions (not only buttons), per-stick axis inversion and all keys including Esc on PC. [Xbox Accessibility Guideline 107](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107)
- UX/UI: every analog input needs a digital alternative, and menus must be navigable by single, non-simultaneous presses. [Xbox Accessibility Guideline 107](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107)
- UX/UI: avoid, or provide alternatives to, button holding and repeated-input (button-mashing, quick time events) mechanics. [Xbox Accessibility Guideline 107](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107)
- UX/UI: if precise or rapid input is required, provide a less demanding alternative or let the player bypass it. [Xbox Accessibility Guideline 107](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107)
- UX/UI: provide subtitles for all spoken content, identify the speaker, let them be toggled and customised (size, background, opacity), and enable them by default or before the first cinematic. [Xbox Accessibility Guideline 104](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/104)
- UX/UI: express any critical audio information (such as the direction of fire) through at least one other sensory channel, such as visuals or haptics. [Xbox Accessibility Guideline 103](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/103)
- UX/UI: do not convey essential information by colour alone; add a second signifier (shape, text, pattern) or let the player choose the colours. [Xbox Accessibility Guideline 102](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/102)
- UX/UI: contrast minimums are in [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md); XAG 102 adds 7:1 in a high-contrast mode, measured against the lowest-contrast part of a non-solid background. [Xbox Accessibility Guideline 102](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/102)
- UX/UI: avoid content that can cause photosensitive reactions (flashes over about three per second covering roughly 20% of the screen, high-contrast alternating patterns). [Xbox Accessibility Guideline 118](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/118)
- UX/UI: meet the minimum default text sizes and let the player scale text up to 200%. [Xbox Accessibility Guideline 101](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/101)
- UX/UI: menus and HUD web UI also follow [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md).
- UX/UI: remapping must also update every hint, tutorial and control diagram. [Xbox Accessibility Guideline 107](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107)
- UX/UI: subtitle placement must not cover key HUD elements at the largest text size. [Xbox Accessibility Guideline 104](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/104)
- Architecture: keep simulation state separate from rendering so a fixed step, replay and tests can run without a display; see [testing](../cross-cutting/testing.md). [MDN Anatomy of a video game](https://developer.mozilla.org/en-US/docs/Games/Anatomy)

## Verify
- Engine profilers: Godot Profiler and Monitors, Unity Profiler and Memory Profiler (see the engine guides); capture before and after every performance change. [Godot profiler](https://docs.godotengine.org/en/stable/tutorials/scripting/debug/the_profiler.html)
- Browser games: Chrome DevTools Performance panel under CPU throttling. [Chrome DevTools](https://developer.chrome.com/docs/devtools/performance)
- Run the game at different frame rates (and with a forced slow frame) and confirm identical simulation results.
- Kill the process during a save and confirm the previous save still loads.
- Contrast: Accessibility Insights for Windows or a contrast analyser on HUD and menus. [Xbox Accessibility Guideline 102](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/102)

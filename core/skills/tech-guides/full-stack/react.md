# React

Applies to: React 19 (react.dev reference as fetched; React Compiler 1.0 docs). Related: [TypeScript and JavaScript](../software/typescript-javascript.md), [Next.js](nextjs.md), [HTML and CSS](html-css.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md), [performance](../cross-cutting/performance.md), [security](../cross-cutting/security.md), [concurrency](../cross-cutting/concurrency.md)

## Correctness
- Components and Hooks must be pure and idempotent: same props, state and context give the same output; side effects do not run during render because React may render several times. [Rules of React][rules-of-react]
- Never mutate props, state, Hook arguments or return values, or a value after it was used in JSX; move the mutation before the JSX is built. [Rules of React][rules-of-react]
- Call Hooks only at the top level of a component or custom Hook, before any early return, never in loops, conditions or nested functions. [Rules of React][rules-of-react]
- Never call a component as a function (`Profile(props)`) and never pass a Hook around as a value; use components in JSX so React manages them. [Rules of React][rules-of-react]
- Keys must be unique among siblings and must not change between renders; do not generate them during render (`Math.random()`), or components and DOM are recreated and input state is lost. [Rendering lists][rendering-lists]
- Use stable ids from the data as keys; an array index as key causes subtle bugs when items are inserted, removed or reordered (it is acceptable for static, never-reordered lists). [Rendering lists][rendering-lists]
- `key` is not passed as a prop; pass the id separately if the component needs it, and put the key on the element in the array (not inside the extracted component). [Rendering lists][rendering-lists]
- The short fragment `<>` cannot take a key; use `<Fragment key={...}>` when each list item renders several nodes. [Rendering lists][rendering-lists]
- Changing `key` resets a component's whole state; use it to reset a form or profile when an id prop changes instead of an Effect. [You might not need an Effect][you-might-not-need-an-effect]
- State is a snapshot: after `setCount(count + 1)` the `count` in the running handler is unchanged (also inside `setTimeout`); keep the next value in a variable if you need it now. [useState][usestate]
- Use the updater form (`setAge(a => a + 1)`) when the next state depends on the previous one; two `setAge(age + 1)` calls in one event result in `+1`, not `+2`. [useState][usestate]
- Replace objects and arrays instead of mutating them (`{ ...obj, x }`, `[...list, item]`, copy every nested level); a mutated object keeps the same reference, so `Object.is` bails out and nothing re-renders. [useState][usestate]
- Pass an initializer function (`useState(createTodos)`), not a call (`useState(createTodos())`), for expensive initial state; the call runs on every render. [useState][usestate]
- Do not store what can be computed from props or state; calculate it during render. Duplicated state drifts out of sync. [You might not need an Effect][you-might-not-need-an-effect]
- Store a selected id and derive the object (`items.find(i => i.id === selectedId)`) instead of storing a copy that goes stale. [You might not need an Effect][you-might-not-need-an-effect]
- Use an Effect only to synchronize with an external system (network, timers, browser APIs, third-party widgets); code that runs because of a user action belongs in the event handler. [You might not need an Effect][you-might-not-need-an-effect]
- Do not use an Effect to transform data for rendering, to chain state updates, or to notify a parent; update the parent in the same event handler or lift state up. [You might not need an Effect][you-might-not-need-an-effect]
- Subscribe to external stores with `useSyncExternalStore`, not an Effect plus state. [You might not need an Effect][you-might-not-need-an-effect]
- List every reactive value an Effect reads in its dependency array; compared with `Object.is`. Suppressing the lint rule makes the Effect use stale values. [useEffect][useeffect]
- No array runs the Effect after every commit; `[]` runs only after the first commit. The array length must be constant. [useEffect][useeffect]
- Return a cleanup that undoes the setup (disconnect, unsubscribe, clear timer); it runs before each re-run and on unmount. Setup and cleanup must be symmetric. [useEffect][useeffect]
- Objects and functions created during render are new on every render; as Effect dependencies they re-run the Effect every time. Create them inside the Effect or depend on primitives. [useEffect][useeffect]
- Fetching in an Effect needs a cleanup flag (`let ignore = false; ... return () => { ignore = true }`) so out-of-order responses do not overwrite newer state. [useEffect][useeffect]
- Effects do not run on the server; do not rely on them for anything the first HTML must contain. [useEffect][useeffect]
- Do not read or write `ref.current` during render (except one-time lazy initialization); read and write refs in event handlers and Effects. [useRef][useref]
- Changing a ref does not re-render; use state for anything shown on screen. A DOM ref is `null` until mounted. [useRef][useref]
- In React 19 a component receives `ref` as an ordinary prop, so function components need no `forwardRef`. [useRef][useref]
- Suspense shows its fallback only when something suspends (`lazy`, `use(promise)`, a Suspense-enabled framework); a fetch started in an Effect or event handler never triggers it. [Suspense][suspense]
- A Promise passed to `use` during render must be cached so the same instance is reused; a new Promise each render suspends forever. [Suspense][suspense]
- Wrap updates that may suspend in `startTransition` / `useDeferredValue` so already-visible content is not replaced by the fallback. [Suspense][suspense]
- `startTransition` runs its callback immediately; state updates after an `await` inside it must be wrapped in another `startTransition`, and updates in `setTimeout` are not transitions. [useTransition][usetransition]
- Do not put a controlled text input's state in a transition; inputs must update synchronously. Use `useDeferredValue` for the expensive derived part. [useTransition][usetransition]
- Transitions can be interrupted and async actions inside them are not guaranteed to run in order; use `useActionState` or form actions for ordering. [useTransition][usetransition]
- `<form action={fn}>` calls `fn(formData)` in a transition, always with method POST, and resets uncontrolled fields after the action succeeds; `e.preventDefault()` is not needed. [form][form]
- `useFormStatus` reads `pending` only from a component rendered inside the `<form>`. [form][form]
- `useActionState(reducerAction, initialState)` passes the previous state first and the `FormData` second; it queues dispatches and runs them one after another. [useActionState][useactionstate]
- Return expected errors as state from the action; a thrown error cancels all queued actions and goes to the nearest Error Boundary. [useActionState][useactionstate]
- Calling `dispatchAction` outside a form/action prop must be wrapped in `startTransition`. [useActionState][useactionstate]
- Hydration needs the first client render to match the server HTML; `typeof window` checks, browser-only APIs and time- or locale-dependent values in render cause mismatches that React does not patch. [hydrateRoot][hydrateroot]
- For client-only content render the server output first and switch in an Effect (`useState(false)` plus `useEffect`); `suppressHydrationWarning` is an escape hatch that works one level deep. [hydrateRoot][hydrateroot]
- Strict Mode (development only) renders twice and runs one extra Effect setup/cleanup and one extra ref-callback cycle; code that breaks under it has an impurity or a missing cleanup. [StrictMode][strictmode]
- Updater and initializer functions are also called twice in Strict Mode; a mutating updater (`prev.push(...)`) shows up as duplicates. [useState][usestate]
- App-wide one-time initialization does not belong in a mount Effect (it runs twice in development); use a module-level guard or run it at module load. [You might not need an Effect][you-might-not-need-an-effect]

## Performance
- The React Compiler memoizes components and hooks at build time and assumes the Rules of React are followed; code that breaks the rules is the first obstacle to adopting it. [React Compiler][react-compiler]
- With the Compiler you rarely need manual `useMemo`/`useCallback`/`memo`; keep them where you need precise control (for example a memoized value used as an Effect dependency) and leave existing ones in place unless tested. [React Compiler][react-compiler]
- Without the Compiler, `memo` skips re-renders only when every prop is `Object.is`-equal; a new object, array or function created in the parent each render defeats it. [memo][memo]
- `memo` is an optimization, not a guarantee; it does not stop re-renders from the component's own state or from a context it reads. [memo][memo]
- Prefer passing primitives (or derived booleans) over objects to memoized children; a custom `arePropsEqual` must compare every prop, functions included, or handlers go stale. [memo][memo]
- Use `useMemo` for expensive pure calculations during render instead of an Effect that sets state. [You might not need an Effect][you-might-not-need-an-effect]
- Virtualize very long lists: rendering every item makes the DOM heavy and slows style calculation, updates and scrolling; windowing renders only visible rows. [web.dev virtualization][web-dev-virtualization]
- There is no published node-count threshold for when to virtualize; measure with the browser profiler. [web.dev virtualization][web-dev-virtualization]
- Use transitions or `useDeferredValue` to keep input responsive while heavy rendering proceeds; interrupted renders restart. [useTransition][usetransition]
- Stream slow parts with Suspense boundaries so the shell is sent first. [Suspense][suspense]
- Broader rules (INP, long tasks, profiling): [performance](../cross-cutting/performance.md).

## Security
- Passing untrusted HTML to `dangerouslySetInnerHTML` bypasses escaping; sanitize or avoid it. Rules for XSS and unsafe URLs are in [security](../cross-cutting/security.md).
- Everything in props, state and bundles reaches the browser; with server components or server functions see [Next.js](nextjs.md) for what must stay on the server.
- A form action that is a Server Function is a public POST endpoint; validate and authorize inside it, see [Next.js](nextjs.md). [form][form]
- Do not treat client-side checks as validation; the client can be altered, see [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| "Rendered more hooks than during the previous render" / "Invalid hook call" | High | Hook inside a condition, loop, nested function, early return, or called outside a component | Move Hooks to the top level of the component or custom Hook |
| "Each child in a list should have a unique key" | Medium | Missing or duplicate keys | Stable id per item |
| Input loses focus or typed text on every keystroke | High | Unstable key (`Math.random()`) or a component defined inside another component | Stable keys; define components at module level |
| List items show the wrong state after reorder/delete | High | Array index used as key | Use item ids |
| Infinite render loop / "Too many re-renders" | High | `setState` called during render | Derive in render; correct dependencies |
| `Maximum update depth exceeded` | High | Effect sets state it depends on | Derive in render; correct dependencies |
| Effect runs on every render | Medium | Missing dependency array, or object/function dependency created each render | Add array; move creation into the Effect or memoize |
| Stale value inside a handler or Effect | High | Closure captured an old render's state; dependency omitted | Updater form, correct dependencies, `useEffectEvent` (React 19.2+) |
| UI shows data for the previous query/id | High | Out-of-order fetch responses | Cleanup flag or abort in the Effect, or a framework data layer |
| "Hydration failed because the server rendered HTML didn't match the client" (React 18: "Text content does not match server-rendered HTML") | High | Server and client first render differ (`window`, `Date`, locale, invalid nesting, extensions) | Same first render, then update in an Effect |
| Setup runs twice in development (connection opened twice) | Low | Strict Mode extra Effect cycle exposing a missing cleanup | Add the cleanup; do not remove Strict Mode |
| State update looks ignored | Medium | Mutated object/array in place (same reference) | Create a new object/array |
| Component never leaves its Suspense fallback | High | New Promise created on every render passed to `use` | Cache the Promise by key |
| `ref.current` is `null` in an event handler | Medium | Ref not attached (conditional render) or read before mount | Read after mount, null-check |
| Loading fallback never shows for data loading | Medium | Fetch done in an Effect or handler, which Suspense cannot see | Use `use(promise)` / a Suspense-enabled data source |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `useEffect` that sets state from props | Compute during render (`useMemo` if costly) | Extra render, drift |
| Copying a prop into state | Use the prop, or key the component to reset | State goes stale |
| `useEffect` for button-click logic | Event handler | Runs for the wrong reasons, repeats on load |
| Chain of Effects each setting state | Compute everything in one event handler | Extra renders, fragile |
| Index as key in editable/reorderable lists | Stable id | State attached to wrong row |
| Defining a component inside a component | Module-level component | Remounts every render, state lost |
| `eslint-disable react-hooks/exhaustive-deps` | Fix the dependencies | Stale closures |
| `onChange` that mutates state objects | Immutable update | No re-render |
| `startTransition` around a controlled input | Synchronous state for the input | Input lags |
| `typeof window !== 'undefined'` in render | Effect after mount, or a client-only boundary | Hydration mismatch |
| Manual `memo` everywhere "just in case" | Measure, then `memo` where the Profiler shows costly re-renders | Complexity without proven gain |
| Fetch in Effect with no cleanup | Cleanup flag, or framework fetching | Race conditions |

## Edge cases
- Functional: an Effect with `[]` still runs setup, cleanup, setup in development Strict Mode; the user must not be able to tell the difference. [useEffect][useeffect]
- Functional: a Suspense tree that suspends before first mount keeps no state and re-renders from scratch once loaded; give the boundary a `key` to reset it for different content. [Suspense][suspense]
- Functional: if content is already visible and suspends again, the fallback shows again unless the update is a transition or deferred. [Suspense][suspense]
- Functional: `useActionState` has no built-in reset; remount with a `key` or handle a reset payload in the reducer. [useActionState][useactionstate]
- Functional: aborting an in-flight action does not undo server-side effects. [useActionState][useactionstate]
- Functional: a `<form>` with a Server Function as `action` can submit before JavaScript loads (progressive enhancement); the `permalink` argument names the page the browser goes to. [useActionState][useactionstate]
- Non-functional (reliability): wrap risky subtrees in an Error Boundary; errors thrown by actions, and server-render errors that fail again on the client retry, show the nearest one. [Suspense][suspense]
- Non-functional (reliability): if a component throws during server rendering inside Suspense, React emits the fallback and retries on the client. [Suspense][suspense]
- UX/UI: show pending state with `useFormStatus` / `isPending` and keep the previous UI during a transition; see [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md). [form][form]
- UX/UI: two-pass rendering for client-only content makes hydration slower and can look jarring if JavaScript loads late. [hydrateRoot][hydrateroot]
- Architecture: render providers as deep as possible and keep state as local as it can be; moving state up only to share it re-renders more. [You might not need an Effect][you-might-not-need-an-effect]

## Verify
- Lint: `eslint-plugin-react-hooks` (rules-of-hooks and exhaustive-deps) with no suppressions. [useEffect][useeffect]
- Run development builds under `<StrictMode>` and fix every duplicated effect or render. [StrictMode][strictmode]
- Hydration: load the server-rendered page with the console open and confirm no mismatch warnings. [hydrateRoot][hydrateroot]
- Performance: React DevTools Profiler and the browser Performance panel on a production build; compare before and after, see [performance](../cross-cutting/performance.md).
- Tests: render with React Testing Library or the project's setup and assert on user-visible output; see [testing](../cross-cutting/testing.md).

[rules-of-react]: https://react.dev/reference/rules
[rendering-lists]: https://react.dev/learn/rendering-lists
[you-might-not-need-an-effect]: https://react.dev/learn/you-might-not-need-an-effect
[usestate]: https://react.dev/reference/react/useState
[useeffect]: https://react.dev/reference/react/useEffect
[useref]: https://react.dev/reference/react/useRef
[suspense]: https://react.dev/reference/react/Suspense
[usetransition]: https://react.dev/reference/react/useTransition
[form]: https://react.dev/reference/react-dom/components/form
[useactionstate]: https://react.dev/reference/react/useActionState
[hydrateroot]: https://react.dev/reference/react-dom/client/hydrateRoot
[strictmode]: https://react.dev/reference/react/StrictMode
[react-compiler]: https://react.dev/learn/react-compiler/introduction
[memo]: https://react.dev/reference/react/memo
[web-dev-virtualization]: https://web.dev/articles/virtualize-long-lists-react-window

# React

Applies to: React 19 (react.dev reference as fetched; React Compiler 1.0 docs). Related: [TypeScript and JavaScript](../software/typescript-javascript.md), [Next.js](nextjs.md), [HTML and CSS](html-css.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md), [performance](../cross-cutting/performance.md), [security](../cross-cutting/security.md), [concurrency](../cross-cutting/concurrency.md)

## Correctness
- Components and Hooks must be pure and idempotent: same props, state and context give the same output; side effects do not run during render because React may render several times. [Rules of React](https://react.dev/reference/rules)
- Never mutate props, state, Hook arguments or return values, or a value after it was used in JSX; move the mutation before the JSX is built. [Rules of React](https://react.dev/reference/rules)
- Call Hooks only at the top level of a component or custom Hook, before any early return, never in loops, conditions or nested functions. [Rules of React](https://react.dev/reference/rules)
- Never call a component as a function (`Profile(props)`) and never pass a Hook around as a value; use components in JSX so React manages them. [Rules of React](https://react.dev/reference/rules)
- Keys must be unique among siblings and must not change between renders; do not generate them during render (`Math.random()`), or components and DOM are recreated and input state is lost. [Rendering lists](https://react.dev/learn/rendering-lists)
- Use stable ids from the data as keys; an array index as key causes subtle bugs when items are inserted, removed or reordered (it is acceptable for static, never-reordered lists). [Rendering lists](https://react.dev/learn/rendering-lists)
- `key` is not passed as a prop; pass the id separately if the component needs it, and put the key on the element in the array (not inside the extracted component). [Rendering lists](https://react.dev/learn/rendering-lists)
- The short fragment `<>` cannot take a key; use `<Fragment key={...}>` when each list item renders several nodes. [Rendering lists](https://react.dev/learn/rendering-lists)
- Changing `key` resets a component's whole state; use it to reset a form or profile when an id prop changes instead of an Effect. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- State is a snapshot: after `setCount(count + 1)` the `count` in the running handler is unchanged (also inside `setTimeout`); keep the next value in a variable if you need it now. [useState](https://react.dev/reference/react/useState)
- Use the updater form (`setAge(a => a + 1)`) when the next state depends on the previous one; two `setAge(age + 1)` calls in one event result in `+1`, not `+2`. [useState](https://react.dev/reference/react/useState)
- Replace objects and arrays instead of mutating them (`{ ...obj, x }`, `[...list, item]`, copy every nested level); a mutated object keeps the same reference, so `Object.is` bails out and nothing re-renders. [useState](https://react.dev/reference/react/useState)
- Pass an initializer function (`useState(createTodos)`), not a call (`useState(createTodos())`), for expensive initial state; the call runs on every render. [useState](https://react.dev/reference/react/useState)
- Do not store what can be computed from props or state; calculate it during render. Duplicated state drifts out of sync. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- Store a selected id and derive the object (`items.find(i => i.id === selectedId)`) instead of storing a copy that goes stale. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- Use an Effect only to synchronize with an external system (network, timers, browser APIs, third-party widgets); code that runs because of a user action belongs in the event handler. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- Do not use an Effect to transform data for rendering, to chain state updates, or to notify a parent; update the parent in the same event handler or lift state up. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- Subscribe to external stores with `useSyncExternalStore`, not an Effect plus state. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- List every reactive value an Effect reads in its dependency array; compared with `Object.is`. Suppressing the lint rule makes the Effect use stale values. [useEffect](https://react.dev/reference/react/useEffect)
- No array runs the Effect after every commit; `[]` runs only after the first commit. The array length must be constant. [useEffect](https://react.dev/reference/react/useEffect)
- Return a cleanup that undoes the setup (disconnect, unsubscribe, clear timer); it runs before each re-run and on unmount. Setup and cleanup must be symmetric. [useEffect](https://react.dev/reference/react/useEffect)
- Objects and functions created during render are new on every render; as Effect dependencies they re-run the Effect every time. Create them inside the Effect or depend on primitives. [useEffect](https://react.dev/reference/react/useEffect)
- Fetching in an Effect needs a cleanup flag (`let ignore = false; ... return () => { ignore = true }`) so out-of-order responses do not overwrite newer state. [useEffect](https://react.dev/reference/react/useEffect)
- Effects do not run on the server; do not rely on them for anything the first HTML must contain. [useEffect](https://react.dev/reference/react/useEffect)
- Do not read or write `ref.current` during render (except one-time lazy initialization); read and write refs in event handlers and Effects. [useRef](https://react.dev/reference/react/useRef)
- Changing a ref does not re-render; use state for anything shown on screen. A DOM ref is `null` until mounted. [useRef](https://react.dev/reference/react/useRef)
- In React 19 a component receives `ref` as an ordinary prop, so function components need no `forwardRef`. [useRef](https://react.dev/reference/react/useRef)
- Suspense shows its fallback only when something suspends (`lazy`, `use(promise)`, a Suspense-enabled framework); a fetch started in an Effect or event handler never triggers it. [Suspense](https://react.dev/reference/react/Suspense)
- A Promise passed to `use` during render must be cached so the same instance is reused; a new Promise each render suspends forever. [Suspense](https://react.dev/reference/react/Suspense)
- Wrap updates that may suspend in `startTransition` / `useDeferredValue` so already-visible content is not replaced by the fallback. [Suspense](https://react.dev/reference/react/Suspense)
- `startTransition` runs its callback immediately; state updates after an `await` inside it must be wrapped in another `startTransition`, and updates in `setTimeout` are not transitions. [useTransition](https://react.dev/reference/react/useTransition)
- Do not put a controlled text input's state in a transition; inputs must update synchronously. Use `useDeferredValue` for the expensive derived part. [useTransition](https://react.dev/reference/react/useTransition)
- Transitions can be interrupted and async actions inside them are not guaranteed to run in order; use `useActionState` or form actions for ordering. [useTransition](https://react.dev/reference/react/useTransition)
- `<form action={fn}>` calls `fn(formData)` in a transition, always with method POST, and resets uncontrolled fields after the action succeeds; `e.preventDefault()` is not needed. [form](https://react.dev/reference/react-dom/components/form)
- `useFormStatus` reads `pending` only from a component rendered inside the `<form>`. [form](https://react.dev/reference/react-dom/components/form)
- `useActionState(reducerAction, initialState)` passes the previous state first and the `FormData` second; it queues dispatches and runs them one after another. [useActionState](https://react.dev/reference/react/useActionState)
- Return expected errors as state from the action; a thrown error cancels all queued actions and goes to the nearest Error Boundary. [useActionState](https://react.dev/reference/react/useActionState)
- Calling `dispatchAction` outside a form/action prop must be wrapped in `startTransition`. [useActionState](https://react.dev/reference/react/useActionState)
- Hydration needs the first client render to match the server HTML; `typeof window` checks, browser-only APIs and time- or locale-dependent values in render cause mismatches that React does not patch. [hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)
- For client-only content render the server output first and switch in an Effect (`useState(false)` plus `useEffect`); `suppressHydrationWarning` is an escape hatch that works one level deep. [hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)
- Strict Mode (development only) renders twice and runs one extra Effect setup/cleanup and one extra ref-callback cycle; code that breaks under it has an impurity or a missing cleanup. [StrictMode](https://react.dev/reference/react/StrictMode)
- Updater and initializer functions are also called twice in Strict Mode; a mutating updater (`prev.push(...)`) shows up as duplicates. [useState](https://react.dev/reference/react/useState)
- App-wide one-time initialization does not belong in a mount Effect (it runs twice in development); use a module-level guard or run it at module load. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)

## Performance
- The React Compiler memoizes components and hooks at build time and assumes the Rules of React are followed; code that breaks the rules is the first obstacle to adopting it. [React Compiler](https://react.dev/learn/react-compiler/introduction)
- With the Compiler you rarely need manual `useMemo`/`useCallback`/`memo`; keep them where you need precise control (for example a memoized value used as an Effect dependency) and leave existing ones in place unless tested. [React Compiler](https://react.dev/learn/react-compiler/introduction)
- Without the Compiler, `memo` skips re-renders only when every prop is `Object.is`-equal; a new object, array or function created in the parent each render defeats it. [memo](https://react.dev/reference/react/memo)
- `memo` is an optimization, not a guarantee; it does not stop re-renders from the component's own state or from a context it reads. [memo](https://react.dev/reference/react/memo)
- Prefer passing primitives (or derived booleans) over objects to memoized children; a custom `arePropsEqual` must compare every prop, functions included, or handlers go stale. [memo](https://react.dev/reference/react/memo)
- Use `useMemo` for expensive pure calculations during render instead of an Effect that sets state. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- Virtualize very long lists: rendering every item makes the DOM heavy and slows style calculation, updates and scrolling; windowing renders only visible rows. [web.dev virtualization](https://web.dev/articles/virtualize-long-lists-react-window)
- There is no published node-count threshold for when to virtualize; measure with the browser profiler. [web.dev virtualization](https://web.dev/articles/virtualize-long-lists-react-window)
- Use transitions or `useDeferredValue` to keep input responsive while heavy rendering proceeds; interrupted renders restart. [useTransition](https://react.dev/reference/react/useTransition)
- Stream slow parts with Suspense boundaries so the shell is sent first. [Suspense](https://react.dev/reference/react/Suspense)
- Broader rules (INP, long tasks, profiling): [performance](../cross-cutting/performance.md).

## Security
- Passing untrusted HTML to `dangerouslySetInnerHTML` bypasses escaping; sanitize or avoid it. Rules for XSS and unsafe URLs are in [security](../cross-cutting/security.md).
- Everything in props, state and bundles reaches the browser; with server components or server functions see [Next.js](nextjs.md) for what must stay on the server.
- A form action that is a Server Function is a public POST endpoint; validate and authorize inside it, see [Next.js](nextjs.md). [form](https://react.dev/reference/react-dom/components/form)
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
- Functional: an Effect with `[]` still runs setup, cleanup, setup in development Strict Mode; the user must not be able to tell the difference. [useEffect](https://react.dev/reference/react/useEffect)
- Functional: a Suspense tree that suspends before first mount keeps no state and re-renders from scratch once loaded; give the boundary a `key` to reset it for different content. [Suspense](https://react.dev/reference/react/Suspense)
- Functional: if content is already visible and suspends again, the fallback shows again unless the update is a transition or deferred. [Suspense](https://react.dev/reference/react/Suspense)
- Functional: `useActionState` has no built-in reset; remount with a `key` or handle a reset payload in the reducer. [useActionState](https://react.dev/reference/react/useActionState)
- Functional: aborting an in-flight action does not undo server-side effects. [useActionState](https://react.dev/reference/react/useActionState)
- Functional: a `<form>` with a Server Function as `action` can submit before JavaScript loads (progressive enhancement); the `permalink` argument names the page the browser goes to. [useActionState](https://react.dev/reference/react/useActionState)
- Non-functional (reliability): wrap risky subtrees in an Error Boundary; errors thrown by actions, and server-render errors that fail again on the client retry, show the nearest one. [Suspense](https://react.dev/reference/react/Suspense)
- Non-functional (reliability): if a component throws during server rendering inside Suspense, React emits the fallback and retries on the client. [Suspense](https://react.dev/reference/react/Suspense)
- UX/UI: show pending state with `useFormStatus` / `isPending` and keep the previous UI during a transition; see [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md). [form](https://react.dev/reference/react-dom/components/form)
- UX/UI: two-pass rendering for client-only content makes hydration slower and can look jarring if JavaScript loads late. [hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)
- Architecture: render providers as deep as possible and keep state as local as it can be; moving state up only to share it re-renders more. [You might not need an Effect](https://react.dev/learn/you-might-not-need-an-effect)

## Verify
- Lint: `eslint-plugin-react-hooks` (rules-of-hooks and exhaustive-deps) with no suppressions. [useEffect](https://react.dev/reference/react/useEffect)
- Run development builds under `<StrictMode>` and fix every duplicated effect or render. [StrictMode](https://react.dev/reference/react/StrictMode)
- Hydration: load the server-rendered page with the console open and confirm no mismatch warnings. [hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)
- Performance: React DevTools Profiler and the browser Performance panel on a production build; compare before and after, see [performance](../cross-cutting/performance.md).
- Tests: render with React Testing Library or the project's setup and assert on user-visible output; see [testing](../cross-cutting/testing.md).

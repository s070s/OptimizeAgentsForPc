# HTML and CSS

Applies to: current MDN reference (HTML living standard, CSS), web.dev Core Web Vitals guidance (LCP, INP, CLS at the 75th percentile). Related: [React](react.md), [Next.js](nextjs.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md), [performance](../cross-cutting/performance.md), [security](../cross-cutting/security.md), [architecture and APIs](../cross-cutting/architecture-api.md)

## Correctness
- Use the element that has the behavior: `<button>` for actions, `<a href>` for navigation, `<ul>`/`<ol>` for lists; a `<div>` with a click handler has no role, keyboard support or announcement. [MDN HTML accessibility](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Accessibility/HTML)
- Do not use `href="#"` or `javascript:void(0)` as a button; copy, open in new tab and bookmark break. Write descriptive link text, not "click here". [MDN HTML accessibility](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Accessibility/HTML)
- Use landmark elements (`<header>`, `<nav>`, `<main>`, `<article>`, `<footer>`) and real headings so screen-reader users can navigate; styled `<span>`s give no structure. [MDN HTML accessibility](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Accessibility/HTML)
- Tables need `<th>` with `scope="col"`/`"row"` and a `<caption>` so headers associate with data. [MDN HTML accessibility](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Accessibility/HTML)
- A `<button>` inside a `<form>` defaults to `type="submit"` (also when the value is empty or invalid); set `type="button"` for buttons that must not submit. [MDN button](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button)
- Associate every control with a `<label>` (`for`/`id`, or nesting); explicit association is the most compatible with assistive technology, and clicking the label focuses the control. [MDN label](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/label)
- Do not put links or buttons inside a `<label>` other than its control. [MDN label](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/label)
- Set `autocomplete` tokens on personal-data fields (`email`, `username`, `current-password`, `new-password`, `one-time-code`); this lets the browser and password managers fill them and supports WCAG 1.3.5. [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- `autocomplete="off"` removes a feature many users rely on and is unreliable for passwords, where password managers still fill. [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- Choose the right `type` (`email`, etc.): the browser validates the format only, not that the address exists, and the user can bypass it. [MDN input email](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/email)
- Give every `<img>` an `alt` that replaces its content ("A penguin on a beach."); use `alt=""` for decorative images and tracking pixels, never the file name or "image". [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- Set `width` and `height` (integers, no units) on images so the browser reserves space from the aspect ratio before load. [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- `srcset` with `w` descriptors needs `sizes`; if `sizes` is omitted it defaults to `100vw`, so the browser may pick an image that is too large for a smaller layout slot. [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- `loading="lazy"` defers an image until it nears the viewport and only works with JavaScript enabled; unloaded lazy images have zero size, so explicit `width`/`height` matter. [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- Never lazy-load the likely LCP image; lazy loading waits for layout to confirm it is in the viewport and delays it. [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- `defer` scripts download in parallel, run after parsing and before `DOMContentLoaded`, in document order; `async` scripts run as soon as ready, in no guaranteed order. [MDN script](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script)
- `type="module"` scripts are deferred by default; `defer`/`async` have no effect on inline classic scripts (no `src`), and if both are set `async` wins. [MDN script](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script)
- `<link rel="preload">` needs `as` to set priority, cache key, CSP and `Accept` correctly; it downloads but never executes, so a script still needs its own `<script>`. [MDN preload](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload)
- Preload fonts with `crossorigin` even on the same origin, since fonts are fetched in anonymous CORS mode and the preload must match the resource's CORS and credentials mode. [MDN preload](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload)
- Preload only the one format most users need (set `type`); preloading several formats downloads each. Use `modulepreload` for JS modules. [MDN preload](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload)
- `z-index` only orders elements within the same stacking context; a child with `z-index: 6` inside a parent at `4` stays below a sibling parent at `5`. [MDN stacking context](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_positioned_layout/Understanding_z-index/Stacking_context)
- A stacking context is created by: the root, positioned elements with a non-`auto` `z-index`, `position: fixed`/`sticky`, `opacity` below 1, `transform`/`filter`/`clip-path`/`mask`, `isolation: isolate`, `will-change` on such properties, `contain: layout|paint`, and flex/grid items with a `z-index`. [MDN stacking context](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_positioned_layout/Understanding_z-index/Stacking_context)
- Use `isolation: isolate` to scope a component's z-indexes instead of raising numbers globally. [MDN stacking context](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_positioned_layout/Understanding_z-index/Stacking_context)
- `overflow: hidden` clips at the padding box, makes the element a scroll container and a new block formatting context; content stays reachable by `scrollTo()` and focus. [MDN overflow](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow)
- `overflow: clip` clips without creating a scroll container; keyboard users cannot scroll to focused clipped content. [MDN overflow](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow)
- When one overflow axis is not `visible`, a `visible` other axis computes to `auto`, so `overflow-x: hidden` alone can add a vertical scrollbar. [MDN overflow](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow)
- On mobile `100vh` equals the large viewport (toolbars retracted), so content can sit under the browser UI; use `dvh` (tracks toolbars) or `svh` (always fits), with a `vh` fallback line before it. [MDN length](https://developer.mozilla.org/en-US/docs/Web/CSS/length)
- `dvh` resizes while the user scrolls, which MDN notes can hurt UI stability and performance; prefer `svh` for elements that should not jump. [MDN length](https://developer.mozilla.org/en-US/docs/Web/CSS/length)
- Honor `prefers-reduced-motion: reduce` by removing, reducing or replacing non-essential motion (scaling, panning large objects), which can trigger vestibular disorders. [MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)
- Use `@media print` for print-only rules (for example hide `#nav`) and `@page` for page size, orientation and margins; a separate sheet can be loaded with `media="print"`. [MDN printing](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_media_queries/Printing)

## Performance
- Core Web Vitals "good" thresholds, measured at the 75th percentile of page loads, separately for mobile and desktop: LCP 2.5 s or less, INP 200 ms or less, CLS 0.1 or less. [web.dev Core Web Vitals](https://web.dev/articles/vitals)
- INP: good is 200 ms or less, poor above 500 ms; it covers clicks, taps and key presses (not scroll, hover or zoom) and reports roughly the worst interaction. [web.dev INP](https://web.dev/articles/inp)
- An interaction has three parts: input delay (main thread busy), processing duration (your handlers) and presentation delay (until the next frame); find which one dominates before optimizing. [web.dev INP](https://web.dev/articles/inp)
- LCP has four subparts: TTFB, resource load delay, load duration, element render delay; keep both delays near zero and measure all four, since fixing one can shift time to another. [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- Make the LCP resource discoverable in the initial HTML: images injected by JavaScript, in `data-src`, or as CSS backgrounds are found late by the preload scanner. [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- Add `fetchpriority="high"` to the image most likely to be the LCP element; on more than one or two images it loses effect. `fetchpriority` also accepts `low` and `auto`. [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- If the LCP image is referenced only from a stylesheet or script, add a `<link rel="preload">` with high priority for it. [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- Cut TTFB: avoid redirects and make sure CDN caching works (unique URL parameters can bypass it). [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- Reserve space to avoid layout shift: `width`/`height` or CSS `aspect-ratio` on images, `min-height`/`aspect-ratio` for ads and embeds, placeholders for late content. [web.dev optimize CLS](https://web.dev/articles/optimize-cls)
- Animate with `transform`, not `top`/`left`; the latter trigger layout shifts. [web.dev optimize CLS](https://web.dev/articles/optimize-cls)
- Make pages eligible for the back/forward cache so return visits do not repeat shifts and loads. [web.dev optimize CLS](https://web.dev/articles/optimize-cls)
- Set `font-display` in `@font-face`: `block` shows invisible text first (FOIT), `swap` shows the fallback then swaps (FOUT), `fallback` swaps only briefly, `optional` may skip the web font; default is `auto`. [MDN font-display](https://developer.mozilla.org/en-US/docs/Web/CSS/@font-face/font-display)
- To limit font-caused shifts use `font-display: optional`, a similar fallback font with adjusted metrics, and a preload of critical fonts. [web.dev optimize CLS](https://web.dev/articles/optimize-cls)
- Use responsive images (`srcset`/`sizes`) so small screens do not download desktop-size files. [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- Add `decoding="async"` only where measured; for static images the difference is often imperceptible. [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- Keep `<script>` tags `defer` (or `type="module"`) unless the script must run before first paint; a blocking script halts parsing. [MDN script](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script)
- Broader rules: [performance](../cross-cutting/performance.md); responsive and accessibility rules: [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md).

## Security
- Browser validation (`required`, `type="email"`, `pattern`) is a usability aid; the user can edit the HTML, so validate again on the server. [MDN input email](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/email)
- Do not use `autocomplete="off"` to protect passwords; it neither secures them nor stops password managers. [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- Output encoding, CSP, XSS, CSRF and unsafe-URL rules are in [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Form submits when a secondary button is clicked | Medium | `<button>` in a form defaults to `type="submit"` | `type="button"` |
| Form field cannot be named by a screen reader / clicking the text does nothing | Medium | No `<label>` association | `for`/`id` or nesting |
| Page jumps while loading (high CLS) | Medium | Images without dimensions, late-injected content, font swap, `top`/`left` animation | Dimensions or `aspect-ratio`, reserved space, `transform` |
| Slow LCP although the image is small | High | Image lazy-loaded, set by JS or CSS background, no priority hint | Eager load, in HTML, `fetchpriority="high"`, preload |
| Slow response to taps (high INP) | High | Long main-thread tasks (input delay), heavy handlers, large rendering updates | Break up tasks, defer work, measure the three phases |
| Element with high `z-index` still hidden behind another | Medium | Parent creates a stacking context (`opacity`, `transform`, `position: fixed`) | Raise or restructure the parent, or `isolation: isolate` on the right container |
| Fixed-height section hidden under mobile browser bar | Medium | `100vh` is the large viewport | `100svh`/`100dvh` with `100vh` fallback |
| Unexpected vertical scrollbar after `overflow-x: hidden` | Low | The visible axis computes to `auto` | Set both axes, or use `overflow: clip` where scrolling is unwanted |
| Preloaded font does not help or is fetched again | Medium | `crossorigin` missing, so the preload's CORS mode differs from the font fetch | Add `crossorigin` |
| Preload does nothing or wrong priority | Low | Missing `as` | Add `as="font\|image\|style\|script"` |
| Invisible text for seconds (FOIT) | Medium | `font-display: block` or default behavior with slow font | `swap`, `fallback` or `optional` plus preload |
| Script order bug between two external scripts | High | `async` used for dependent scripts | `defer`, which keeps document order |
| Animation makes users feel unwell | High | Large non-essential motion ignored `prefers-reduced-motion` | Reduce or replace under the media query |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `<div onclick>` | `<button type="button">` | Keyboard, role and focus built in |
| Placeholder text instead of a label | `<label>` plus optional hint | Label stays visible and is announced |
| `<img>` without `width`/`height` | Add both, or `aspect-ratio` | Layout shift |
| `loading="lazy"` on the hero image | Default eager plus `fetchpriority="high"` | LCP delay |
| `autocomplete="off"` on login | `username` / `current-password` / `new-password` | Password managers and WCAG 1.3.5 |
| `async` on scripts that depend on each other | `defer` | Execution order |
| Huge `z-index` values | Local stacking context with `isolation: isolate` | `z-index` is per context |
| `height: 100vh` on mobile hero | `100svh` or `100dvh` with fallback | Toolbar overlap |
| Animating `top`/`left`/`width` | `transform`/`opacity` | Layout shift and jank |
| Preloading everything | Preload the LCP image and critical font only | Wasted bandwidth, priority dilution |
| `href="#"` on buttons | `<button>` | Broken link semantics |
| Always-on motion | `@media (prefers-reduced-motion: reduce)` override | Vestibular disorders |

## Edge cases
- Functional: `<input type="email">` accepts a comma-separated list with `multiple`, and its `:valid`/`:invalid` states reflect format only. [MDN input email](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/email)
- Functional: a control can have several `<label>` elements sharing the same `for`. [MDN label](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/label)
- Functional: `prefers-reduced-motion` with no value equals `reduce`; `no-preference` evaluates as false. [MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)
- Functional: `font-display` timers (block, swap, failure periods) start when the browser first tries to use the font, not when the page loads. [MDN font-display](https://developer.mozilla.org/en-US/docs/Web/CSS/@font-face/font-display)
- Functional: media-query preload (`media="(width <= 600px)"`) loads a resource only for matching viewports. [MDN preload](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel/preload)
- Non-functional (performance): the back/forward cache restores a page including its layout state, avoiding a second round of shifts. [web.dev optimize CLS](https://web.dev/articles/optimize-cls)
- Non-functional (performance): INP ignores one of the worst interactions per 50, so a single hiccup does not dominate on busy pages. [web.dev INP](https://web.dev/articles/inp)
- Non-functional (reliability): lazy loading depends on JavaScript; with it disabled, lazy images load immediately. [MDN img](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img)
- UX/UI: `overflow: hidden` still lets keyboard focus scroll hidden content into view, which can shift layouts unexpectedly; `overflow: clip` prevents that. [MDN overflow](https://developer.mozilla.org/en-US/docs/Web/CSS/overflow)
- UX/UI: print stylesheets should hide navigation and controls; see [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md) for contrast and focus rules. [MDN printing](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_media_queries/Printing)
- Architecture: a Core Web Vitals pass needs all three metrics good at the 75th percentile; field data, not a single lab run, decides. [web.dev Core Web Vitals](https://web.dev/articles/vitals)

## Verify
- Lighthouse and PageSpeed Insights for lab data; CrUX or real-user monitoring for field LCP, INP and CLS at p75. [web.dev Core Web Vitals](https://web.dev/articles/vitals)
- Chrome DevTools Performance panel: check long tasks, the LCP element and its subparts, and layout shifts. [web.dev optimize LCP](https://web.dev/articles/optimize-lcp)
- HTML validators and an accessibility checker (axe, Lighthouse accessibility) for labels, alt text and landmarks; see [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md).
- Test with emulated `prefers-reduced-motion: reduce` and print preview.
- Resize to a phone viewport with the browser toolbars both shown and hidden to confirm `dvh`/`svh` layouts.
- Network panel: confirm preloads are used (no duplicate font download) and the LCP image has high priority.

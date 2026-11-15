# UX, UI and accessibility

Applies to: WCAG 2.2 (A and AA criteria), WAI-ARIA Authoring Practices, MDN web docs; web UI unless noted. Related: [HTML and CSS](../full-stack/html-css.md), [React](../full-stack/react.md), [security](security.md), [performance](performance.md), [testing](testing.md), [architecture and APIs](architecture-api.md).

## Correctness
### Perceivable
- Every non-text item gets a text alternative that serves the same purpose (`alt`; empty `alt=""` for decoration). Screen-reader users otherwise get nothing or a filename. [WCAG 1.1.1](https://www.w3.org/TR/WCAG22/)
- Prerecorded video with audio needs captions (A) and audio description (AA); prerecorded audio-only needs a text alternative. [WCAG 1.2.1, 1.2.2, 1.2.5](https://www.w3.org/TR/WCAG22/)
- Convey structure with markup (headings, lists, tables, `label`), not only visual styling. [WCAG 1.3.1](https://www.w3.org/TR/WCAG22/)
- Do not lock the view to one orientation unless essential. [WCAG 1.3.4](https://www.w3.org/TR/WCAG22/)
- Text contrast at least 4.5:1; large text (18 pt, or 14 pt bold) at least 3:1. [WCAG 1.4.3](https://www.w3.org/TR/WCAG22/)
- UI component boundaries/states and informative graphics at least 3:1 against adjacent colors. [WCAG 1.4.11](https://www.w3.org/TR/WCAG22/)
- Color is never the only way to show information, an action, an error or a selected state. [WCAG 1.4.1](https://www.w3.org/TR/WCAG22/)
- Text resizes to 200% without assistive technology and without loss of content or function; use relative units and do not block browser zoom. [WCAG 1.4.4](https://www.w3.org/TR/WCAG22/)
- Do not set `user-scalable=no` or a small `maximum-scale` in the viewport meta; use `width=device-width`. Zoom is blocked for low-vision users otherwise. [MDN viewport](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport)
- Reflow: no two-dimensional scrolling at 320 CSS px wide (vertical content) or 256 CSS px tall (horizontal content). Exception: content such as maps or data tables that need both. [WCAG 1.4.10](https://www.w3.org/TR/WCAG22/)
- Content survives user text spacing: line height 1.5, paragraph spacing 2, letter spacing 0.12, word spacing 0.16 (times font size) with no clipping or overlap. Fixed-height boxes break. [WCAG 1.4.12](https://www.w3.org/TR/WCAG22/)
- Use real text, not images of text, except logos or where the presentation is essential. [WCAG 1.4.5](https://www.w3.org/TR/WCAG22/)
- Content shown on hover or focus (tooltips, menus) is dismissible without moving pointer or focus, hoverable, and persistent until dismissed. [WCAG 1.4.13](https://www.w3.org/TR/WCAG22/)

### Operable
- All functionality works by keyboard with no per-keystroke timing; no keyboard trap (focus can leave every component using the keyboard). [WCAG 2.1.1, 2.1.2](https://www.w3.org/TR/WCAG22/)
- Keyboard focus is always visible, and a focused component is not entirely hidden by sticky headers, banners or modals. [WCAG 2.4.7, 2.4.11](https://www.w3.org/TR/WCAG22/)
- Focus order preserves meaning and operability; provide a way to bypass repeated blocks (skip link, landmarks); give pages descriptive titles. [WCAG 2.4.3, 2.4.1, 2.4.2](https://www.w3.org/TR/WCAG22/)
- Link purpose is clear from link text or its programmatic context ("Read more" alone fails); headings and labels describe topic or purpose. [WCAG 2.4.4, 2.4.6](https://www.w3.org/TR/WCAG22/)
- Pointer targets at least 24 by 24 CSS px, unless: spaced so a 24 px circle centered on each undersized target intersects no other target, an equivalent control exists, it is inline text, browser-sized, or essential. [WCAG 2.5.8](https://www.w3.org/TR/WCAG22/), [Understanding 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)
- Anything done by dragging also works with a single pointer without dragging (buttons, menus). [WCAG 2.5.7](https://www.w3.org/TR/WCAG22/)
- Functions triggered by device motion also work through UI controls, and motion response can be disabled. [WCAG 2.5.4](https://www.w3.org/TR/WCAG22/)
- A visible text label must be contained in the accessible name (voice control targets the visible text). [WCAG 2.5.3](https://www.w3.org/TR/WCAG22/)
- Time limits: the user can turn off, adjust (at least 10x) or extend (warning, at least 20 s, at least ten times) them, except real-time or essential limits. [WCAG 2.2.1](https://www.w3.org/TR/WCAG22/)
- Moving, blinking or scrolling content that starts automatically and lasts over 5 seconds is pausable, stoppable or hideable; audio that plays over 3 seconds can be paused or its volume controlled. [WCAG 2.2.2, 1.4.2](https://www.w3.org/TR/WCAG22/)
- Nothing flashes more than three times in any one-second period unless below the flash thresholds. [WCAG 2.3.1](https://www.w3.org/TR/WCAG22/)
- Honor `@media (prefers-reduced-motion: reduce)` by removing or replacing large movement (scaling, panning, parallax). [MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)

### Understandable and robust
- Set the page language with `lang` on `<html>`, and `lang` on passages in another language. Screen readers pick wrong pronunciation otherwise. [WCAG 3.1.1, 3.1.2](https://www.w3.org/TR/WCAG22/)
- Changing a setting does not trigger a change of context (navigation, submit) unless the user was told first. [WCAG 3.2.2](https://www.w3.org/TR/WCAG22/)
- Repeated help mechanisms (contact, chat, FAQ link) keep the same relative order across pages. [WCAG 3.2.6](https://www.w3.org/TR/WCAG22/)
- Every component exposes name, role and settable states/values to assistive technology; use native elements first. [WCAG 4.1.2](https://www.w3.org/TR/WCAG22/), [WAI-ARIA APG](https://www.w3.org/WAI/ARIA/apg/practices/read-me-first/)
- ARIA: a role is a promise of that role's keyboard behavior; wrong ARIA is worse than none. A `div` with `role="button"` needs focus and Enter/Space handling. [WAI-ARIA APG](https://www.w3.org/WAI/ARIA/apg/practices/read-me-first/)

### Forms, feedback and localization
- Every control has a programmatic label: `<label for>` matching the `id`, or nesting; placeholder is not a label. Links and buttons do not go inside a label. [MDN label](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/label), [WCAG 3.3.2](https://www.w3.org/TR/WCAG22/)
- Fields collecting personal data carry a valid `autocomplete` token (`name`, `email`, `tel`, `street-address`, `postal-code`, `shipping`/`billing` prefix). [WCAG 1.3.5](https://www.w3.org/TR/WCAG22/), [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- Detected input errors are identified in text, naming the field and the problem; give a correction suggestion when known. [WCAG 3.3.1, 3.3.3](https://www.w3.org/TR/WCAG22/)
- On invalid fields set `aria-invalid="true"` and link a visible message with `aria-errormessage`; do not flag empty required fields before a submit attempt. [MDN aria-invalid](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-invalid)
- Legal, financial and data-changing submissions are reversible, checked with a chance to correct, or confirmed before final. [WCAG 3.3.4](https://www.w3.org/TR/WCAG22/)
- Do not ask again for information already entered in the same process; pre-fill or offer selection. [WCAG 3.3.7](https://www.w3.org/TR/WCAG22/)
- Status messages (saved, results count, errors, progress) are announced without moving focus: `role="status"` (polite) or `role="alert"` (errors), in a region that already exists in the DOM before its text changes. [WCAG 4.1.3](https://www.w3.org/TR/WCAG22/), [MDN live regions](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions)
- Use `aria-live="assertive"` only for time-critical messages; adding both `role="alert"` and `aria-live` can double-announce in VoiceOver on iOS. [MDN live regions](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions)
- Slow actions: show progress (`role="progressbar"` with `aria-valuenow/min/max`, or a polite status) and disable repeat submit. Silence reads as failure. [MDN live regions](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions)
- Pluralize with locale rules (`Intl.PluralRules`: `zero/one/two/few/many/other`), never "add s": Arabic has six forms, English two, Chinese one. [MDN Intl.PluralRules](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)
- Format numbers, currency and dates with the user's locale (`Intl.NumberFormat`, `Intl.DateTimeFormat`) and an ISO 4217 `currency` code; `123.456,79 €` (de-DE) differs from `€123,456.79` (en-US). [MDN Intl.NumberFormat](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat)
- Right-to-left: `dir="rtl"` on `<html>` (not CSS) plus `lang`; `dir` does not follow from `lang`. [W3C i18n: dir](https://www.w3.org/International/questions/qa-html-dir)
- Use logical CSS (`margin-inline-start`, `text-align: start`) so layouts mirror automatically; `dir="auto"` for user-generated text of unknown direction. [W3C i18n: dir](https://www.w3.org/International/questions/qa-html-dir)
- Allow for text expansion: short English strings can grow to about 3x in translation (up to 300% for 10 characters or less); use flexible containers, no fixed-width labels. [W3C text size in translation](https://www.w3.org/International/articles/article-text-size)

## Performance
- Auto-updating content (tickers, live feeds) that starts automatically needs pause, stop, hide or frequency control. [WCAG 2.2.2](https://www.w3.org/TR/WCAG22/)
- Loading and layout metrics (Core Web Vitals, image sizing) are in [HTML and CSS](../full-stack/html-css.md) and [performance](performance.md); a slow action shows progress (see Forms, feedback and localization).

## Security
- Authentication must not depend on a cognitive function test (remembering a password, solving a puzzle) unless an alternative or assistive mechanism exists; allow paste and password managers. [WCAG 3.3.8](https://www.w3.org/TR/WCAG22/)
- Use `autocomplete="current-password"` / `"new-password"` / `"one-time-code"` so browsers and managers fill and suggest correctly. [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- Use `autocomplete="off"` only where genuinely necessary (one-time tokens, CAPTCHA), never form-wide, and never invented strings to defeat autofill. [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- Error messages in sign-in use the same wording whether the account exists (see [security](security.md)); WCAG still needs the error stated in text. [WCAG 3.3.1](https://www.w3.org/TR/WCAG22/)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Keyboard user cannot reach or operate a control | High | Clickable `div`/`span`, no focus or key handler | Native `button`/`a`, or role plus tabindex plus key handling |
| Focus invisible after Tab | High | `outline: none` without replacement | Visible focus style, 3:1 against adjacent colors |
| Focus lost behind a sticky header or modal | High | Obscured focus (2.4.11) | Scroll padding / offset; trap only inside real modals with Escape exit |
| Screen reader announces "button" or "edit text" with no name | High | Missing label or accessible name | `<label for>`, `aria-label`, text content |
| Error appears but no announcement | Medium | Live region created together with its text | Pre-existing `role="status"`/`alert` region |
| Page scrolls sideways at 320 px | Medium | Fixed widths, no reflow | Fluid layout, wrapping, `min-width: 0` on flex/grid children |
| Text cut off after user text-spacing or translation | Medium | Fixed height, no expansion room | Auto height, `min-height`, flexible width |
| Pinch-zoom disabled | High | `user-scalable=no` / `maximum-scale=1` | Remove; use `width=device-width` |
| "1 items", wrong plural in Russian/Arabic | Medium | Hand-rolled plural rule | `Intl.PluralRules` / ICU plurals |
| Wrong date or decimal separator for the user | Medium | Hard-coded format | `Intl` formatters with user locale |
| Layout mirrored wrongly in RTL | Medium | Physical `left`/`right` CSS | Logical properties, `dir` on `<html>` |
| Autofill ignored on checkout | Medium | Missing or invented `autocomplete` values | Standard tokens |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Placeholder as the only label | `<label for>` | Disappears on input; no name ([source](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/label)) |
| Red text only for errors | Text message plus icon/`aria-invalid` | Color-only fails 1.4.1 ([source](https://www.w3.org/TR/WCAG22/)) |
| `div role="button"` | `<button>` | ARIA adds no keyboard behavior ([source](https://www.w3.org/WAI/ARIA/apg/practices/read-me-first/)) |
| `aria-label` text different from visible text | Accessible name contains visible text | Voice control fails 2.5.3 ([source](https://www.w3.org/TR/WCAG22/)) |
| `autocomplete="off"` on whole forms | Standard tokens; `off` on single token fields | Hurts users who rely on autofill ([source](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)) |
| Auto-submit or navigate on `change` of a select | A submit button | Unexpected context change 3.2.2 ([source](https://www.w3.org/TR/WCAG22/)) |
| Drag-only reordering | Add move up/down buttons | 2.5.7 ([source](https://www.w3.org/TR/WCAG22/)) |
| CSS `direction` for page language direction | `dir` attribute | Direction belongs in markup ([source](https://www.w3.org/International/questions/qa-html-dir)) |
| Hand-written "add s" plurals | `Intl.PluralRules` categories per locale | Languages have 1 to 6 plural forms ([source](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)) |
| Image of text for headings | Real text | 1.4.5 ([source](https://www.w3.org/TR/WCAG22/)) |
| "Click here" links | Descriptive link text | 2.4.4 ([source](https://www.w3.org/TR/WCAG22/)) |

## Edge cases
- Functional: 2.5.8 spacing is measured from each undersized target's bounding-box center; two 20x20 icon buttons with no gap fail, with a 4 px gap pass. [Understanding 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)
- Functional: `aria-live="off"` does not mean silent; changes are announced when focus is in the element. [MDN live regions](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions)
- Functional: live-region text is announced as plain text; links and buttons inside it are not conveyed, so put actions elsewhere. [MDN live regions](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions)
- Functional: pass the same rounding options to `Intl.PluralRules` as to the display formatter, since rounding can change the category. [MDN Intl.PluralRules](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)
- Functional: a bidi page title starting with a Latin acronym may need a right-to-left mark (`&rlm;`). [W3C i18n: dir](https://www.w3.org/International/questions/qa-html-dir)
- Non-functional: native browser validation messages vary and cannot be styled; custom validation must replicate name, role and announcement. [MDN aria-invalid](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-invalid)
- Non-functional: browsers may ignore `autocomplete="off"` on login fields so password managers keep working. [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete)
- UX/UI: some browsers (iOS 10+) ignore `user-scalable` and zoom limits, others honor them; omit them rather than depend on that. [MDN viewport](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport)
- UX/UI: `interactive-widget` in the viewport meta controls how the virtual keyboard resizes layout; test forms with it open. [MDN viewport](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport)
- UX/UI: allow extra horizontal room for wide-glyph scripts (Japanese) and extra line height for Thai, Arabic and Devanagari; German, Finnish and Dutch compounds resist wrapping. [W3C text size in translation](https://www.w3.org/International/articles/article-text-size)
- UX/UI: shorter translations leave gaps; check alignment where elements grow at different rates. [W3C text size in translation](https://www.w3.org/International/articles/article-text-size)
- Architecture: separate presentation from content so font sizes and line heights can be adjusted per language. [W3C text size in translation](https://www.w3.org/International/articles/article-text-size)
- Architecture: write the date and number format rule once (one `Intl` wrapper) instead of per component. See [architecture and APIs](architecture-api.md) for wire formats (RFC 3339), which are not display formats.

## Verify
- Automated scan: axe-core (or Lighthouse accessibility audit) on each page and state; catches names, roles, contrast and `lang` but not focus order or meaning.
- Manual keyboard pass: Tab/Shift+Tab through the page, check visible focus, no traps, Escape closes overlays, targets reachable.
- Zoom and reflow: 200% text resize, 400% zoom (320 CSS px), and the text-spacing override; no clipping or horizontal scroll.
- Screen reader smoke test (NVDA, VoiceOver) of forms: labels, error announcements, status messages, dialogs.
- Contrast: check text 4.5:1 / 3:1 and component borders 3:1 with a contrast checker in light and dark themes.
- Locale tests: run the UI in a plural-rich language (Arabic, Russian), an RTL locale and a pseudo-localized string set 3x longer.
- Emulate `prefers-reduced-motion: reduce` and confirm large motion is gone.

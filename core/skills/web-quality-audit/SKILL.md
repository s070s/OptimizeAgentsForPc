---
name: web-quality-audit
description: Use when asked how readable or well-built a website is - contrast, fonts, headings, WCAG, versus another site, or a check before handover. Not for changing client content or Lighthouse.
---

# Web quality audit

Measure, don't eyeball: each script reads what Chrome really renders (computed colours blended over the real
background, the platform fonts that drew the glyphs), so the findings hold up when a client asks "are you sure?".

## 0. Read the project profile first
Read {{agents:project-profile}} (walk up from the working directory). You need: browser paths (`PLAYWRIGHT_CORE`,
`CHROME_PATH`), the site's local build/serve command and live URL, compare widths, contrast targets (e.g. 7:1 for
Light text), sitemap prefixes, client rules (never change brand colours without asking). If missing, ask the user once
for: the site URL (live or local); whether its colours/fonts may be changed or only reported; the language prefixes
of its pages (or none). Propose the profile text and write it at the workspace root only after the user's OK. The
scripts find Chrome and playwright-core themselves when the env vars are unset.

## Scripts (Node, no packages; settings by arguments)
Run every browser script below through `node {{agents:config-dir}}/scripts/heavy.mjs -- node "$S/<script>.mjs" …`; the scripts set their own `TEMP`/`TMP` for the browser.
`S="{{agents:skills-dir}}/web-quality-audit/scripts"` (in PowerShell: `$S = "{{agents:skills-dir}}/web-quality-audit/scripts"`)
| need | command |
|---|---|
| contrast of all text | `node "$S/contrast-scan.mjs" --base <url> [--prefixes /el,/en] [--widths 390,1280] [--light-weight 300] [--color-scheme dark] [--json f]` |
| heading outline | `node "$S/heading-outline.mjs" --base <url> [--prefixes …] [--show-all]` |
| fonts really drawn | `node "$S/fonts-drawn.mjs" --url <url> [--url <url2>] [--shot <folder>]` |
| closest free font to a lettering image | `font-match.mjs` (command below) |
| preview a CSS change, nothing saved | `preview-css.mjs` (command below) |
| side-by-side sheet | `node "$S/compare-sheet.mjs" --item "Now=<url>" --item "Proposal=<url or png>" --out sheet.png` |

```
node "$S/font-match.mjs" --image ref.svg --lines "Line one|LINE TWO" [--fonts "A,B"] [--weights 300,400,700]
node "$S/preview-css.mjs" --url <page> (--css "…" | --find-variable) [--focus "main p"] [--color-scheme dark] --out <folder>
```

Pages come from `<base>/sitemap.xml` (or `--sitemap <file>`, or `--paths /a,/b`); only the path of each `<loc>` is
used, so a local build whose sitemap names the live host still scans the local build (a sitemap index is followed to its child sitemaps). No sitemap or no pages → exit 1
("nothing was checked"), never an empty pass. A page that does not load is listed as `NOT LOADED` and the scan goes on
(exit 1): rerun those pages before reporting. Problems found are a normal result (exit 0).
For "check the client's site", audit a **local build served statically** (visual-safe-deploy's `serve-static.mjs`)
when one exists, and the live site only for what is live now; dev servers add overlays and differ from production.
Every script loads pages GET-only and blocks analytics and trackers, so an audit never submits anything or counts as a
visit; never submit a site's forms yourself. Third-party sites ("compare with X") get the same read-only treatment.

## Steps
1. Pick the checks the request needs. A full or "quick" audit = contrast + headings + fonts drawn on every page at the
   profile widths ("quick" shortens the report, not the coverage); font match, preview and sheet only when asked.
   Add a `--color-scheme dark` contrast run when the site has a dark theme or the profile's colour rules cover dark.
   Page scans of a big site take long: {{agents:background-mode}}. A request that mixes an in-scope check with out-of-scope work
   (performance, SEO, Lighthouse, changing the colours) runs the in-scope check in full — every page, the profile
   widths, dark when required — under the same report rules (step 7, WCAG and house-rule misses kept apart); name the
   out-of-scope part and the skill or tool that covers it, in one line.
2. **Contrast:** read the grouped output — each line is one colour pair with its ratio, the rule it fails and how many
   places use it. WCAG AA: 4.5:1 normal text, 3:1 large text (≥ 24 px or ≥ 18.66 px bold). 7:1 for Light text is the
   profile's house rule, not WCAG: pass `--light-weight 300` only when the profile or the user sets it, and report
   those lines as "passes WCAG, misses our 7:1 target". Any CSS colour is measured (oklch, color-mix); opacity below 1
   fades the measured colours, and each page is scrolled once first so text that fades in on scroll is measured. Text
   on photos or gradients, and hidden or zero-size text, is counted as not judged (both numbers are in the summary),
   and hero text over a positioned photo is judged against the colour behind
   it — check those by eye.
3. **Headings:** one visible h1 per page, no skipped levels, no empty headings, a title and `lang` on every page.
4. **Fonts:** `drawn=` shows the real fonts and glyph counts. A system font listed next to the web font means missing
   glyphs (often Greek) or a font that did not load. A variable web font reports its file's default name (e.g.
   "Commissioner Thin" while drawing weight 700) — trust the css weight for those.
5. **Font match:** cut the reference lettering to an image (SVG logo from the site, or a screenshot crop) — for "the
   title", check whether the title is an h1 (fonts-drawn names it) or an image/logo (then match the image) — and give
   the exact text of each line top-to-bottom. Families missing a glyph of the text (e.g. Latin-only for Greek) are
   skipped and listed. Scores near 1 are close; differences under ~0.02 are a tie — show the top 3 on a comparison
   sheet. **Always recommend one**, listed first with the reason, even inside a tie (tie-break: full coverage of the
   site's languages, e.g. Greek; the weights the site needs; licence; then the closest look on the sheet); the user
   may choose another. Why: "nearly tied, you choose" hands the decision back without the facts you just measured.
   Adopting a font (or any third-party asset): record its license with licensed-asset-sourcing.
6. **Fix proposals:** for a colour, keep the hue and darken/lighten only until the target passes (state old → new and
   the new ratio on each background it sits on). For a client site, brand colours and fonts are the client's: propose,
   preview (client-content-guard skill: inject CSS in the browser), and change only after an OK.
7. **Report** a short list, most important first. **Every finding type uses this template** — contrast, headings,
   fonts, font match alike, never only contrast:
   `[WCAG fail | house rule only] <problem> — <where, how many places> — <recommended fix> — <effect>`
   The tag keeps WCAG failures apart from house-rule misses (e.g. the 7:1 Light-text target; non-contrast findings
   are WCAG/best practice). The effect is measured for contrast (`<old> → <new>:1`) and stated for the rest:
   `[WCAG fail] Light grey body text on white — /el and /en, 12 places — #777 → #595959 — 4.48 → 7.0:1`
   `[WCAG fail] Two h1 on one page — /el/services, /en/services, /el/about (3 pages) — keep the hero title as the only h1 — one clear page title for screen readers and search`
   `[best practice] Greek letters drawn in Arial — /el (all pages) — load the web font's Greek subset — one font in both languages`
   Every number is copied from this run's output (none written before the run). When a finding has options (two
   colours, three fonts), the recommended one comes first with why, as in owner-report.
   **Sending files** (comparison sheet, screenshots): as the owner-report skill says (no sending tool: list each full
   absolute path; never write "attached" or "sent" for a file that was not sent). Never shoot admin, inbox, booking or
   form-submission screens (personal data).

`scripts/browser.mjs` is the same file in visual-safe-deploy: after editing one copy, copy it over the other and check
that `diff` prints nothing.

## Done checklist
- [ ] Checks chosen and run on every page in the sitemap at the profile widths (dark too when required); no page left NOT LOADED
- [ ] Every finding (contrast, headings, fonts) in the step-7 template: tag, where, how many, one recommended fix (first, with why), effect; WCAG and house-rule misses kept apart
- [ ] Mixed request: the in-scope check ran in full under the same rules; the out-of-scope part named with its skill
- [ ] Brand-colour/font changes only proposed (with a preview), not applied, unless approved
- [ ] Sheet/screenshots saved where the profile says, free of personal data, and sent with a file tool or listed by absolute path (never "attached" without a send)

## Hard rules
- Never read secrets or tokens. Never contact a real client: GET page loads only; no form submits, bookings, calls.
- Free tools and free fonts only (Google Fonts, system Chrome). No new packages.
- Don't change a client's colours, fonts or content without an explicit OK (see the profile's client rules).
- Keep the repo's line endings when you do edit files.

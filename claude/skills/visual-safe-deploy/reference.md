# visual-safe-deploy — reference

## Reading differences
page-compare.mjs prints, per page and width:
- text lines only on one side (`only-live` / `only-local`);
- attributes (aria-label, alt, title, placeholder) and `img-src:` paths;
- style changes as `old -> new` per element: computed colours, and `[font]` for family, weight, size, style;
- layout (element left edges and widths, page height) and `:root` CSS variables.

A moving carousel can give layout-only differences that change from run to run: rerun with `--no-layout` and say so
in the report. `NOT LOADED` = status 0 or 4xx/5xx on one side; it is never a pass (SKILL.md step 4).

## Asking for the go
Write the question after the run, with the numbers from its output:
```
The new version is identical to the live site on <N>/<N> pages at <widths> in <modes>.
Put it live now? a) Yes (recommended) — visitors see no difference. b) Not now — nothing changes.
If yes: I put it live (deploy), wait until the site shows the new version (wait-live), re-compare the changed pages
live (then every page), and re-record the baseline. If live differs, I prepare an undo (`git revert -m 1 <merge sha>`)
and put it live only with your go.
```
The "If yes" line is fixed: every go question carries it word for word, also the re-ask after a fix ("now <N>/<N>
identical in <modes>, after <fix>; put it live?") and a question that lists changes. For a look or content change,
replace the first line with each changed page and its before/after shots. A go answers this exact result; any later
failed or changed run voids it (SKILL.md step 6).

## After a deploy (always, in this order)
1. `wait-live.mjs` for the pushed SHA (cache-busting). Timeout → tell the Owner; do not push again.
2. Re-compare live with `--refresh-live` against the tested build, every mode compared before; look at the changed
   pages' shots.
3. Different or broken → recommend `git revert -m 1 <merge sha>` (or the profile's rollback), push it only with the
   Owner's go, then wait-live and re-compare.
4. Re-record the baseline (`repo-fingerprint.mjs`) after pulling the production checkout to the deployed SHA.

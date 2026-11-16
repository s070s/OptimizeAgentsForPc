# client-content-guard — reference

## Preview
The script lives in the web-quality-audit skill:
```
node "$HOME/.config/opencode/skills/web-quality-audit/scripts/preview-css.mjs" --url <page> --find-variable --out <folder>
node "$HOME/.config/opencode/skills/web-quality-audit/scripts/preview-css.mjs" --url <page> --css ":root { --<variable>: <colour> !important }" [--focus "main p"] [--width 390] [--color-scheme dark] --out <folder>
```
- `--color-scheme dark` emulates the visitor's dark mode; its shots are `before-dark.png` / `after-dark.png`, so the
  light and dark runs can share one `--out` folder.
- The first call names the CSS variable that holds the sample's colour, so you change the right token.
- It loads the page GET-only (no trackers), plays scroll animations once, scrolls a sample into view and shoots
  before/after at the same scroll.
- Fonts: put `@import url(https://fonts.googleapis.com/css2?family=<Family>:wght@<w>&display=block);` FIRST in the
  CSS (an @import after other rules is ignored); the script allows Google Fonts and its `after:` line says whether
  the font really loaded.
- Preview headless. Use the visible browser pane only when the Owner is watching, by appending a `<style>` element
  with JavaScript, and click nothing there (it has no GET-only guard).

## Approved-items record
One line per answer, OK or No, added in the list file the profile names (keep that file's own format if it has one):
```
- <YYYY-MM-DD> item <n>, <page / field> (<languages, e.g. EL>): APPROVED | REFUSED — "<new text or value>" (<who answered>)
```
- Refused items stay listed as REFUSED, so no later session proposes them again unless the Owner reopens them.
- An answer that does not name the languages: record the language it clearly covers and add "other languages: asked".
- The profile names no list, or the file cannot be read: write nothing to it, change nothing on the site, ask the Owner
  where it is. Proposals are still allowed (marked "not yet checked against the approved list"); applying is not.

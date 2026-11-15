// Contrast scan: every visible text element's colour against its real (blended) background, on every page at each
// width. WCAG 2.x level AA: 4.5:1 for normal text, 3:1 for large text (≥24px, or ≥18.66px bold). Optional house
// rule, off unless asked: 7:1 (--light-target) for Light text (weight ≤ --light-weight), because thin strokes read
// fainter; it is reported separately, since it is the project's target, not WCAG. Problems are grouped by colour pair.
// Text on a photo or gradient is counted as "not judged". Any CSS colour works (oklch, color-mix: see colour.mjs).
// Usage: node contrast-scan.mjs --base <url> [--sitemap <url|file>] [--prefixes /el,/en] [--paths /a,/b]
//        [--widths 390,1280] [--light-weight 300 [--light-target 7]] [--color-scheme light|dark] [--json <file>]
// Exit 0 = every page was scanned (problems or not); 1 = no page list, or a page did not load (listed).
import { writeFileSync } from "node:fs";
import { guardContext, launchBrowser, pagePaths, readArguments, visit } from "./browser.mjs";
import { colourTools } from "./colour.mjs";

const options = readArguments(process.argv.slice(2));
if (!options.base) { console.error("missing --base"); process.exit(2); }
const base = String(options.base).replace(/\/$/, "");
const paths = await pagePaths(options, base);
const widths = String(options.widths ?? "390,1280").split(",").map(Number);
const lightWeight = Number(options["light-weight"] ?? 0); // 0 = house rule off
const lightTarget = Number(options["light-target"] ?? 7);

function scanPage({ lightWeight, lightTarget }) {
  const { toRgb, blend, ratio: contrast, hex, backgroundOf } = window.__colour;
  const problems = []; let checked = 0; let notJudged = 0;
  for (const element of document.querySelectorAll("body *")) {
    const hasOwnText = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
    if (!hasOwnText) continue;
    const rect = element.getBoundingClientRect(); const style = getComputedStyle(element);
    if (!rect.width || !rect.height || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    if (element.closest("[aria-hidden='true'], .sr-only, [hidden], iframe")) continue;
    const bg = backgroundOf(element);
    const rawForeground = toRgb(style.color);
    if (!bg || !rawForeground) { notJudged++; continue; }
    const fg = blend(rawForeground, bg);
    const ratio = contrast(fg, bg);
    const size = parseFloat(style.fontSize); const weight = Number(style.fontWeight);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const wcag = large ? 3 : 4.5;
    const house = lightWeight && weight <= lightWeight ? Math.max(lightTarget, wcag) : 0;
    checked++;
    const rule = ratio < wcag ? `WCAG AA ${wcag}:1${large ? " (large text)" : ""}` : house && ratio < house ? `house rule ${house}:1 for Light ≤${lightWeight} (passes WCAG AA ${wcag}:1)` : "";
    if (rule) problems.push({ pair: `${hex(fg)} on ${hex(bg)}`, ratio: Number(ratio.toFixed(2)), need: ratio < wcag ? wcag : house, rule, wcagFail: ratio < wcag, weight, size, css: style.color, text: element.textContent.trim().slice(0, 40) });
  }
  return { checked, notJudged, problems };
}

const browser = await launchBrowser();
// Closed in finally, so a failed page never leaves the browser (and its profile folder) behind.
try {
  const groups = new Map(); let checked = 0; let notJudged = 0; const failed = [];
  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", colorScheme: options["color-scheme"] ?? "light", serviceWorkers: "block" });
    await guardContext(context, base);
    await context.addInitScript(colourTools);
    const page = await context.newPage();
    for (const path of paths) {
      const answer = await visit(page, base + path);
      if (!answer.ok) { failed.push(`${path}@${width}: ${answer.status || answer.error}`); continue; }
      const result = await page.evaluate(scanPage, { lightWeight, lightTarget });
      checked += result.checked; notJudged += result.notJudged;
      for (const problem of result.problems) {
        const key = `${problem.pair} ${problem.ratio}<${problem.need}`;
        const group = groups.get(key) ?? { ...problem, places: [] };
        group.places.push(`${path}@${width}`);
        groups.set(key, group);
      }
    }
    await context.close();
  }
  const sorted = [...groups.values()].sort((a, b) => b.wcagFail - a.wcagFail || b.places.length - a.places.length);
  const wcagGroups = sorted.filter((group) => group.wcagFail).length;
  console.log(`pages ${paths.length} × widths ${widths.join(",")}; text elements checked ${checked}; on photos/gradients (not judged) ${notJudged}; colour pairs failing WCAG AA ${wcagGroups}${lightWeight ? `; failing only the house rule (${lightTarget}:1 for Light ≤${lightWeight}) ${sorted.length - wcagGroups}` : ""}`);
  for (const group of sorted.slice(0, 40)) console.log(`${group.pair}  ${group.ratio}:1 < ${group.rule}  w${group.weight} ${group.size}px  css ${group.css}  "${group.text}"  — ${group.places.length} places, e.g. ${group.places[0]}`);
  if (failed.length) console.log(`NOT LOADED (not scanned, ${failed.length}): ${failed.join("; ")}`);
  if (options.json) writeFileSync(String(options.json), JSON.stringify({ failed, groups: sorted }, null, 1));
  process.exitCode = failed.length ? 1 : 0;
} finally {
  await browser.close();
}

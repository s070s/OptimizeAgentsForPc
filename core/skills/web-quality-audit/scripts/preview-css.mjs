// Preview a look change without saving anything: loads a page (GET only, its own host plus the font hosts, no
// trackers, service workers off, cache-busted), plays scroll-reveal animations once, scrolls a sample element into
// view, screenshots, injects the CSS, screenshots again at the same scroll, and prints the sample's colour, font and
// contrast before and after (same colour maths as contrast-scan, so oklch and blended backgrounds are right).
// With --find-variable it also lists the :root variables whose value paints the sample's text colour, so you change
// the right token instead of guessing.
// Fonts: put `@import url(https://fonts.googleapis.com/css2?family=<Family>:wght@<w>&display=block);` FIRST in the
// CSS (an @import after other rules is ignored). Google Fonts hosts are allowed by default (--allow-hosts to change).
// Usage: node preview-css.mjs --url <page> (--css "<css>" [--css "<more>"] | --css-file <f>) [--focus "main p"]
//        [--width 390] [--color-scheme light|dark] [--find-variable] [--allow-hosts fonts.googleapis.com,fonts.gstatic.com]
//        --out <folder>
// --color-scheme dark emulates prefers-color-scheme: dark (as contrast-scan does) and names the shots before-dark.png
// and after-dark.png, so a light and a dark preview can share one --out folder.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { guardContext, launchBrowser, readArguments, visit } from "./browser.mjs";
import { colourTools } from "./colour.mjs";

const SETTLE_MS = 1500;
const options = readArguments(process.argv.slice(2));
const css = options["css-file"] ? readFileSync(String(options["css-file"]), "utf8") : options.css === undefined ? "" : [].concat(options.css).join("\n");
if (!options.url || (!css && !options["find-variable"]) || !options.out) { console.error("usage: --url <page> --css \"...\" --out <folder> [--find-variable]"); process.exit(2); }
const focus = String(options.focus ?? "main p");
const allowHosts = String(options["allow-hosts"] ?? "fonts.googleapis.com,fonts.gstatic.com").split(",");
const colorScheme = String(options["color-scheme"] ?? "light");
if (!["light", "dark"].includes(colorScheme)) { console.error("--color-scheme must be light or dark"); process.exit(2); }
const suffix = colorScheme === "dark" ? "-dark" : "";
mkdirSync(String(options.out), { recursive: true });

function sample({ focus }) {
  const { toRgb, blend, ratio, hex, backgroundOf, textColourOf } = window.__colour;
  const element = [...document.querySelectorAll(focus)].find((candidate) => candidate.getBoundingClientRect().height > 0 && candidate.textContent.trim().length > 40) ?? document.querySelector(focus);
  if (!element || !element.getBoundingClientRect().height) return null;
  const style = getComputedStyle(element);
  const background = backgroundOf(element); const raw = toRgb(style.color); const faded = textColourOf(element);
  const foreground = background && faded ? blend(faded, background) : null;
  const family = style.fontFamily.split(",")[0].replace(/["']/g, "").trim();
  const webFont = [...document.fonts].some((face) => face.family.replace(/["']/g, "") === family && face.status === "loaded");
  const same = (one, two) => one && two && ["r", "g", "b", "a"].every((channel) => Math.abs(one[channel] - two[channel]) < 1.5);
  const variables = [];
  for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) if (rule.selectorText && /:root|html/.test(rule.selectorText)) for (const name of rule.style) if (name.startsWith("--")) { const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); if (/^(#|rgb|hsl|oklch|oklab|lab|lch|color)/i.test(value) && same(toRgb(value), raw)) variables.push(name); } } catch { /* cross-origin sheet */ } }
  return { text: element.textContent.trim().slice(0, 40), css: style.color, colour: foreground ? hex(foreground) : style.color, background: background ? hex(background) : "a photo or gradient", contrast: foreground ? Number(ratio(foreground, background).toFixed(2)) : null, font: `${family} ${style.fontWeight} ${style.fontSize} (${webFont ? "web font loaded" : "no loaded web font of that name: system font or fallback"})`, variables: [...new Set(variables)], top: element.getBoundingClientRect().top + window.scrollY };
}

const describe = (state) => `"${state.text}" ${state.colour} (css ${state.css}) on ${state.background} = ${state.contrast === null ? "not judged" : state.contrast + ":1"}; font ${state.font}`;
const browser = await launchBrowser();
// Closed in finally, so a failed page never leaves the browser (and its profile folder) behind.
try {
  const context = await browser.newContext({ viewport: { width: Number(options.width ?? 390), height: 844 }, serviceWorkers: "block", reducedMotion: "no-preference", colorScheme });
  await guardContext(context, String(options.url), allowHosts); // read-only: nothing can be submitted, booked or tracked
  await context.addInitScript(colourTools);
  const page = await context.newPage();
  const separator = String(options.url).includes("?") ? "&" : "?";
  const answer = await visit(page, `${options.url}${separator}x=${Date.now()}`);
  if (!answer.ok) { console.error(`FAIL: ${options.url} did not load (${answer.status || answer.error})`); await browser.close(); process.exit(1); }
  await page.evaluate(() => document.fonts.ready);
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let top = 0; top < pageHeight; top += 400) { await page.evaluate((y) => window.scrollTo(0, y), top); await page.waitForTimeout(120); }
  const before = await page.evaluate(sample, { focus });
  if (!before) { console.error(`no visible element matches ${focus}`); await browser.close(); process.exit(1); }
  await page.evaluate((y) => window.scrollTo(0, Math.max(0, y - 120)), before.top);
  await page.waitForTimeout(SETTLE_MS);
  await page.screenshot({ path: join(String(options.out), `before${suffix}.png`) });
  console.log(`[${colorScheme}] before: ${describe(before)}${options["find-variable"] ? `; variables with this colour: ${before.variables.join(", ") || "none"}` : ""}`);
  if (css) {
    // A style tag fails as a whole when an @import cannot load (host not allowed, offline): say so, keep going.
    await page.addStyleTag({ content: css }).catch(() => console.log("note: an @import in the CSS did not load (host not in --allow-hosts, or offline); the rest of the CSS still applies"));
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const after = await page.evaluate(sample, { focus });
    await page.screenshot({ path: join(String(options.out), `after${suffix}.png`) });
    if (!after) console.log(`[${colorScheme}] after: the sample is not visible any more (the CSS hides it); see after${suffix}.png`);
    else console.log(`[${colorScheme}] after:  ${describe(after)}`);
  }
  console.log(`shots in ${options.out} (nothing was saved to the site or repo)`);
} finally {
  await browser.close();
}

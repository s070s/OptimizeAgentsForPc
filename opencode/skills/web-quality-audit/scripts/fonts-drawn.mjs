// Which fonts a page really draws (not just what CSS asks for): for headings, a long paragraph, menu links and
// buttons it prints the computed family/weight/size/case and the platform fonts Chrome used for the glyphs
// (DevTools CSS.getPlatformFontsForNode). A fallback font showing up here means the web font is missing a glyph
// (often Greek) or did not load. A variable web font reports its file's default name ("Commissioner Thin") even when
// it draws weight 700 — the css weight is the one used.
// Usage: node fonts-drawn.mjs --url <url> [--url <url2>] [--width 1280] [--selectors "h1,h2,h3,p,nav a,button"]
//        [--shot <folder>]
// Loads pages GET-only with no trackers (other hosts are allowed: web fonts often come from a CDN).
// Exit 1 when a page did not load.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { guardContext, launchBrowser, readArguments, visit } from "./browser.mjs";

const options = readArguments(process.argv.slice(2));
const urls = [].concat(options.url ?? []);
if (!urls.length) { console.error("missing --url"); process.exit(2); }
const selectors = String(options.selectors ?? "h1,h2,h3,p,nav a,button");
const PER_SELECTOR = 2; // a couple of samples per kind keeps the output short

function markSamples({ selectors, perSelector }) {
  const samples = [];
  for (const selector of selectors.split(",")) {
    const candidates = [...document.querySelectorAll(selector.trim())].filter((element) => {
      const rect = element.getBoundingClientRect();
      const minimumText = selector.trim() === "p" ? 60 : 1; // a real paragraph, not a one-word caption
      return rect.width > 0 && rect.height > 0 && element.textContent.trim().length >= minimumText;
    });
    for (const element of candidates.slice(0, perSelector)) {
      const id = String(samples.length);
      element.setAttribute("data-fonts-drawn", id);
      const style = getComputedStyle(element);
      samples.push({ id, selector: selector.trim(), text: element.textContent.replace(/\s+/g, " ").trim().slice(0, 30), family: style.fontFamily.slice(0, 70), weight: style.fontWeight, size: style.fontSize, transform: style.textTransform, spacing: style.letterSpacing });
    }
  }
  return samples;
}

const browser = await launchBrowser();
// Closed in finally, so a failed page never leaves the browser (and its profile folder) behind.
try {
  const failed = [];
  if (options.shot) mkdirSync(String(options.shot), { recursive: true });
  for (const url of urls) {
    const context = await browser.newContext({ viewport: { width: Number(options.width ?? 1280), height: 900 }, serviceWorkers: "block" });
    await guardContext(context, url, ["*"]);
    const page = await context.newPage();
    const answer = await visit(page, url);
    if (!answer.ok) { failed.push(`${url}: ${answer.status || answer.error}`); await context.close(); continue; }
    await page.evaluate(() => document.fonts.ready);
    const samples = await page.evaluate(markSamples, { selectors, perSelector: PER_SELECTOR });
    const loaded = await page.evaluate(() => [...new Set([...document.fonts].filter((font) => font.status === "loaded").map((font) => `${font.family.replace(/"/g, "")} ${font.weight}`))]);
    const devtools = await page.context().newCDPSession(page);
    await devtools.send("DOM.enable"); await devtools.send("CSS.enable");
    const { root } = await devtools.send("DOM.getDocument", { depth: -1 });
    console.log(`== ${url}\nweb fonts loaded: ${loaded.join(", ") || "none"}`);
    for (const sample of samples) {
      const { nodeId } = await devtools.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-fonts-drawn="${sample.id}"]` });
      const { fonts } = await devtools.send("CSS.getPlatformFontsForNode", { nodeId });
      const drawn = fonts.map((font) => `${font.familyName}${font.isCustomFont ? "" : " (system)"} ×${font.glyphCount}`).join(", ");
      console.log(`${sample.selector.padEnd(6)} "${sample.text}"  css=${sample.family} w${sample.weight} ${sample.size} ${sample.transform}  drawn=${drawn}`);
    }
    const shotName = (new URL(url).hostname + new URL(url).pathname).replace(/\W+/g, "-").replace(/-+$/, ""); // one file per page, not per host
    if (options.shot) await page.screenshot({ path: join(String(options.shot), shotName + ".png") });
    await context.close();
  }
  if (failed.length) console.log(`NOT LOADED (${failed.length}): ${failed.join("; ")}`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  await browser.close();
}

// Side-by-side comparison sheet: screenshots of several URLs (or existing image files) placed in labelled columns
// on one PNG, so a non-technical reader can compare looks at a glance (before/after, site vs reference, fonts).
// Usage: node compare-sheet.mjs --item "Before=https://a" --item "After=http://127.0.0.1:4176/el" [--item "Ref=shot.png"]
//        [--width 1280] [--height 900] [--max-height 1800] [--title "..."] --out <sheet.png>
// Every item needs "Label=". URLs load GET-only with no trackers. Exit 1 when a URL did not load.
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { guardContext, launchBrowser, readArguments, visit } from "./browser.mjs";

const COLUMN_WIDTH = 520; // each screenshot is shown at this width on the sheet
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const options = readArguments(process.argv.slice(2));
const items = [].concat(options.item ?? []).map((item) => { const text = String(item); const at = text.indexOf("="); return { label: at > 0 ? text.slice(0, at) : "", target: text.slice(at + 1) }; });
// "https://x/?a=b" without a label would split inside the URL: require a plain label and a URL or an image file.
const validItem = (item) => item.label && !/^https?:/i.test(item.label) && (/^https?:/.test(item.target) || MIME[extname(item.target).toLowerCase()]);
if (items.length < 2 || !options.out || !items.every(validItem)) { console.error("usage: --item \"Label=<url | .png/.jpg/.webp file>\" (2 or more) --out <png>"); process.exit(2); }
const width = Number(options.width ?? 1280);
const maxHeight = Number(options["max-height"] ?? 1800);

const escapeHtml = (text) => text.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]);

const browser = await launchBrowser();
// Closed in finally, so a failed page never leaves the browser (and its profile folder) behind.
try {
  const columns = [];
  for (const item of items) {
    let picture; let mime = "image/png";
    if (/^https?:/.test(item.target)) {
      const context = await browser.newContext({ viewport: { width, height: Number(options.height ?? 900) }, reducedMotion: "reduce", serviceWorkers: "block" });
      await guardContext(context, item.target, ["*"]);
      const page = await context.newPage();
      const answer = await visit(page, item.target);
      if (!answer.ok) { console.error(`FAIL: ${item.target} did not load (${answer.status || answer.error})`); await browser.close(); process.exit(1); }
      const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      picture = await page.screenshot({ clip: { x: 0, y: 0, width, height: Math.min(pageHeight, maxHeight) } });
      await context.close();
    } else {
      picture = readFileSync(item.target); mime = MIME[extname(item.target).toLowerCase()];
    }
    columns.push(`<figure><figcaption>${escapeHtml(item.label)}</figcaption><img src="data:${mime};base64,${picture.toString("base64")}"></figure>`);
  }
  const title = options.title ? `<h1>${escapeHtml(String(options.title))}</h1>` : "";
  const sheet = await browser.newPage({ viewport: { width: COLUMN_WIDTH * items.length + 40 * (items.length + 1), height: 400 } });
  await sheet.setContent(`<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 20px 40px; background: #fff; font: 16px system-ui, sans-serif; color: #111; }
    h1 { font-size: 20px; margin: 0 0 16px; }
    main { display: flex; gap: 40px; align-items: flex-start; }
    figure { margin: 0; width: ${COLUMN_WIDTH}px; }
    figcaption { font-weight: 700; margin-bottom: 8px; }
    img { width: 100%; border: 1px solid #ccc; display: block; }
  </style>${title}<main>${columns.join("")}</main>`);
  await sheet.screenshot({ path: String(options.out), fullPage: true });
  console.log(`sheet: ${options.out} (${items.length} columns)`);
} finally {
  await browser.close();
}

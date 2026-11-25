// Ranks free Google fonts by how closely they draw a reference lettering image (a logo or title in an unknown font).
// Each text line is cropped to its ink box; each candidate draws the same text, which is stretched to the same box,
// and the overlap of the two shapes (intersection ÷ union) is the score. 1.0 = identical shapes.
// Usage: node font-match.mjs --image <png|jpg|webp|svg> --lines "First line|SECOND LINE" [--fonts "A,B,C"]
//        [--weights 400,500,600,700] [--pick last|first] [--top 15] [--fonts-css <css2 endpoint, default Google Fonts>]
// A family+weight is skipped when it does not exist or lacks a glyph of the text (e.g. Latin-only for Greek words):
// a fallback font would otherwise be scored in its place. The score also rewards the right width (aspect ratio).
// The lines are the exact text of the image, top to bottom. The image may have a transparent or a plain background.
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { launchBrowser, readArguments } from "./browser.mjs";

// Families with Greek letters on Google Fonts (a good start for Greek sites; pass --fonts for others).
const DEFAULT_FONTS = ["Ubuntu", "Ubuntu Sans", "Commissioner", "Geologica", "Sofia Sans", "Fira Sans", "Didact Gothic", "Advent Pro", "Jura", "Play", "Murecho", "Noto Sans", "Open Sans", "Roboto", "Inter", "Manrope", "Source Sans 3", "Alegreya Sans", "Ysabeau Office", "GFS Neohellenic", "Comfortaa", "Arimo", "Roboto Condensed", "Noto Sans Display", "Andika", "Literata", "Wix Madefor Display", "Gentium Book Plus", "Piazzolla", "Mulish", "Kanit", "Sofia Sans Semi Condensed"];
const MIME = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

const options = readArguments(process.argv.slice(2));
if (!options.image || !options.lines) { console.error("usage: --image <file> --lines \"line 1|line 2\""); process.exit(2); }
const fonts = options.fonts ? String(options.fonts).split(",").map((font) => font.trim()) : DEFAULT_FONTS;
const weights = String(options.weights ?? "400,500,600,700").split(",").map(Number);
const lines = String(options.lines).split("|");
const imageUrl = `data:${MIME[extname(options.image).toLowerCase()] ?? "image/png"};base64,${readFileSync(options.image).toString("base64")}`;
// One stylesheet per family+weight: a single combined request fails as a whole when one weight does not exist.
const fontsCss = String(options["fonts-css"] ?? "https://fonts.googleapis.com/css2");
const links = fonts.flatMap((font) => weights.map((weight) => `<link rel="stylesheet" href="${fontsCss}?family=${font.replace(/ /g, "+")}:wght@${weight}&display=block">`)).join("");

// Runs inside the page: builds the reference ink masks, then scores every family+weight against them.
async function rankInPage({ fonts, weights, lines, imageUrl, pick }) {
  const FONT_LOAD_BATCH = 16; const HEIGHT = 120; const DRAW_SIZE = 200; const MERGE_GAP = 0.03; // accents closer than 3% of the height join their line
  const inkTest = (context, width, height) => { const d = context.getImageData(0, 0, width, height).data; return (x, y) => d[(y * width + x) * 4 + 3] > 100; };
  const inkBox = (isInk, width, height, top = 0, bottom = height) => { let left = width, upper = height, right = -1, lower = -1; for (let y = top; y < bottom; y++) for (let x = 0; x < width; x++) if (isInk(x, y)) { left = Math.min(left, x); right = Math.max(right, x); upper = Math.min(upper, y); lower = Math.max(lower, y); } return { x: left, y: upper, w: right - left + 1, h: lower - upper + 1 }; };
  const toBits = (canvas, box, aspect) => { const c = document.createElement("canvas"); c.width = Math.round(HEIGHT * aspect); c.height = HEIGHT; const x = c.getContext("2d"); x.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, c.width, c.height); const d = x.getImageData(0, 0, c.width, c.height).data; const bits = new Uint8Array(c.width * c.height); for (let i = 0; i < bits.length; i++) bits[i] = d[i * 4 + 3] > 100 ? 1 : 0; return bits; };

  const image = new Image(); image.src = imageUrl; await image.decode();
  const source = document.createElement("canvas"); source.width = 2000; source.height = Math.round(2000 * (image.naturalHeight || 1000) / (image.naturalWidth || 2000));
  const sourceContext = source.getContext("2d"); sourceContext.drawImage(image, 0, 0, source.width, source.height);
  // Pure ink mask: transparent background → alpha; plain background → colour distance from the top-left corner.
  const pixels = sourceContext.getImageData(0, 0, source.width, source.height); const data = pixels.data;
  const corner = [data[0], data[1], data[2], data[3]]; const transparentBackground = corner[3] < 50;
  for (let index = 0; index < data.length; index += 4) {
    const distance = Math.abs(data[index] - corner[0]) + Math.abs(data[index + 1] - corner[1]) + Math.abs(data[index + 2] - corner[2]);
    const isInk = transparentBackground ? data[index + 3] > 100 : data[index + 3] > 100 && distance > 80;
    data[index] = data[index + 1] = data[index + 2] = 0; data[index + 3] = isInk ? 255 : 0;
  }
  sourceContext.putImageData(pixels, 0, 0);
  const isSourceInk = inkTest(sourceContext, source.width, source.height);
  const rows = []; for (let y = 0; y < source.height; y++) { let any = false; for (let x = 0; x < source.width && !any; x++) any = isSourceInk(x, y); rows.push(any); }
  const bands = []; let start = -1; rows.forEach((row, y) => { if (row && start < 0) start = y; if (!row && start >= 0) { bands.push([start, y]); start = -1; } }); if (start >= 0) bands.push([start, rows.length]);
  const merged = []; for (const band of bands) { const last = merged[merged.length - 1]; if (last && band[0] - last[1] < source.height * MERGE_GAP) last[1] = band[1]; else merged.push([...band]); }
  if (merged.length < lines.length) return { error: `found ${merged.length} text lines in the image, expected ${lines.length}` };
  const chosen = pick === "first" ? merged.slice(0, lines.length) : merged.slice(-lines.length);
  const targets = chosen.map(([top, bottom]) => { const box = inkBox(isSourceInk, source.width, source.height, top, bottom); const aspect = box.w / box.h; return { aspect, bits: toBits(source, box, aspect) }; });

  // A family covers the text when its width does not depend on the fallback font behind it.
  const measure = document.createElement("canvas").getContext("2d");
  const covers = (family, weight, text) => { const width = (fallback) => { measure.font = `${weight} 40px "${family}", ${fallback}`; return measure.measureText(text).width; }; return Math.abs(width("monospace") - width("serif")) < 0.5; };
  const results = []; const uncovered = [];
  // Every font file is fetched on demand: start the loads in batches (not one round trip after the other), then score.
  const combinations = fonts.flatMap((family) => weights.map((weight) => ({ family, weight })));
  for (let start = 0; start < combinations.length; start += FONT_LOAD_BATCH) {
    await Promise.all(combinations.slice(start, start + FONT_LOAD_BATCH).map(({ family, weight }) => document.fonts.load(`${weight} 20px "${family}"`, lines.join(""))));
  }
  for (const { family, weight } of combinations) {
    const loaded = [...document.fonts].some((face) => face.family.replace(/"/g, "") === family && String(face.weight) === String(weight) && face.status === "loaded");
    if (!loaded) continue; // this weight does not exist for the family
    if (!covers(family, weight, lines.join(""))) { uncovered.push(`${family} ${weight}`); continue; }
    let total = 0;
    lines.forEach((text, index) => {
      const canvas = document.createElement("canvas"); canvas.width = 6000; canvas.height = 400; const context = canvas.getContext("2d");
      context.fillStyle = "#000"; context.font = `${weight} ${DRAW_SIZE}px "${family}"`; context.textBaseline = "top"; context.fillText(text, 10, 80);
      const box = inkBox(inkTest(context, canvas.width, canvas.height), canvas.width, canvas.height);
      const bits = toBits(canvas, box, targets[index].aspect);
      let both = 0, either = 0; for (let k = 0; k < bits.length; k++) { both += bits[k] & targets[index].bits[k]; either += bits[k] | targets[index].bits[k]; }
      const overlap = either ? both / either : 0; // a line with no ink scores 0, not NaN
      const aspect = box.w / box.h; const aspectFit = Math.min(aspect, targets[index].aspect) / Math.max(aspect, targets[index].aspect);
      total += overlap * aspectFit * text.length; // stretched shapes alone would rate wide and condensed alike; longer lines count more
    });
    results.push({ family, weight, score: total / lines.join("").length });
  }
  return { results, uncovered };
}

const browser = await launchBrowser();
// Closed in finally, so a failed page never leaves the browser (and its profile folder) behind.
try {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8">${links}`);
  await page.waitForLoadState("networkidle");
  const ranking = await page.evaluate(rankInPage, { fonts, weights, lines, imageUrl, pick: options.pick ?? "last" });
  if (ranking.error) { console.error(ranking.error); process.exit(1); }
  const best = new Map();
  for (const result of ranking.results) if (!best.has(result.family) || best.get(result.family).score < result.score) best.set(result.family, result);
  const sorted = [...best.values()].sort((a, b) => b.score - a.score);
  console.log(`scored ${sorted.length}/${fonts.length} families (best weight each); 1.000 = same shapes`);
  if (ranking.uncovered.length) console.log(`skipped, missing glyphs for the text: ${ranking.uncovered.join(", ")}`);
  for (const result of sorted.slice(0, Number(options.top ?? 15))) console.log(`${result.score.toFixed(3)}  ${result.family} ${result.weight}`);
} finally {
  await browser.close();
}

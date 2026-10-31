// Compares every page of a local build with the live site, at each width: visible text lines, accessibility
// attributes (aria-label/alt/title/placeholder), image sources, page title, :root CSS variables, page backgrounds,
// the computed colours (text, background, borders, SVG fill/stroke, shadows, outlines, underlines) and fonts (family,
// weight, size/line-height, style, alignment) of every meaningful element, and a layout signal (each visible element's
// left edge and width, plus the page height). It is not a pixel compare: look at the --shots pairs for layout changes.
// Live pages load with GET only, same-host requests only and no trackers (nothing is sent anywhere); successful live
// grabs are cached per job (a failed one is never cached).
// Usage: node page-compare.mjs --live <url> --local <url> --out <folder> [--sitemap <url|file>] [--prefixes /el,/en]
//        [--paths /a,/b] [--widths 1280,390] [--color-scheme light|dark] [--refresh-live] [--shots <folder>]
//        [--no-layout] [--label name]
// Prints one line per page×width and "N/N identical". Exit 0 only when every page loaded on both sides and is
// identical; exit 1 on any difference, a page that did not load (status 0 or 4xx/5xx), or an empty page list.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { guardContext, launchBrowser, pagePaths, readArguments, visit } from "./browser.mjs";

const SETTLE_MS = 1200; // let carousels/fonts settle after network idle
const SCHEMA = 2; // bump when collect() changes, so older live caches are fetched again
const options = readArguments(process.argv.slice(2));
if (!options.live || !options.local || !options.out) { console.error("usage: --live <url> --local <url> --out <folder>"); process.exit(2); }
const live = String(options.live).replace(/\/$/, "");
const local = String(options.local).replace(/\/$/, "");
const out = String(options.out);
const scheme = String(options["color-scheme"] ?? "light");
const layout = !options["no-layout"];
const paths = await pagePaths(options, local);
const widths = String(options.widths ?? "1280,390").split(",").map(Number);
mkdirSync(join(out, "livecache"), { recursive: true });
if (options.shots) mkdirSync(String(options.shots), { recursive: true });
const loaded = (status) => status >= 200 && status < 400;

function collect() {
  const normalise = (text) => (text || "").replace(/\s+/g, " ").trim();
  const ownText = (element) => normalise([...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join(" "));
  const isVisible = (element) => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && Number(style.opacity) > 0; };
  const pathOf = (url) => { try { const parsed = new URL(url, location.href); return parsed.pathname + parsed.search; } catch { return url; } };
  const rows = [];
  for (const element of document.body.querySelectorAll("*")) {
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME"].includes(element.tagName)) continue;
    const style = getComputedStyle(element);
    const tag = element.tagName.toLowerCase();
    const label = ownText(element) || element.getAttribute("aria-label") || element.getAttribute("alt") || (element.getAttribute("href") || "").replace(/^https?:\/\/[^/]+/, "") || "";
    const hasBorder = style.borderTopWidth !== "0px" && style.borderTopStyle !== "none";
    const meaningful = label || ["a", "button", "svg", "input", "path", "circle", "rect", "img"].includes(tag) || style.backgroundColor !== "rgba(0, 0, 0, 0)" || hasBorder || style.backgroundImage !== "none";
    if (!meaningful) continue;
    const props = { color: style.color, bg: style.backgroundColor };
    if (ownText(element)) props.font = `${style.fontFamily.split(",")[0].replace(/["']/g, "").trim()} ${style.fontWeight} ${style.fontSize}/${style.lineHeight} ${style.fontStyle} ${style.textAlign}`;
    if (style.backgroundImage !== "none") props.bgimg = style.backgroundImage.replace(/url\("?([^")]+)"?\)/g, (_, url) => `url(${pathOf(url)})`).slice(0, 200);
    for (const side of ["Top", "Right", "Bottom", "Left"]) if (style[`border${side}Width`] !== "0px" && style[`border${side}Style`] !== "none") props[`b${side[0]}`] = style[`border${side}Color`];
    if (element instanceof SVGElement) { props.fill = style.fill; props.stroke = style.stroke; }
    if (style.boxShadow !== "none") props.shadow = style.boxShadow.replace(/\s\d+(\.\d+)?px/g, "");
    if (style.outlineStyle !== "none") props.outline = style.outlineColor;
    if (style.textDecorationLine !== "none") props.deco = style.textDecorationColor;
    const rect = element.getBoundingClientRect();
    rows.push({ key: `${tag}|${label.slice(0, 50)}|${normalise(element.innerText ?? "").slice(0, 40)}`, visible: isVisible(element), props, box: `x${Math.round(rect.left)} w${Math.round(rect.width)}` });
  }
  const lines = document.body.innerText.split("\n").map(normalise).filter(Boolean);
  const attributes = [...document.querySelectorAll("[aria-label],[alt],[title],[placeholder]")].map((element) => `${element.tagName.toLowerCase()}:${element.getAttribute("aria-label") ?? ""}|${element.getAttribute("alt") ?? ""}|${element.getAttribute("title") ?? ""}|${element.getAttribute("placeholder") ?? ""}`);
  // Image sources without the host, so live and local builds of the same photo match.
  const images = [...document.images].map((image) => `img-src:${pathOf(image.getAttribute("src") || image.currentSrc || "")}`);
  const rootVariables = {}; const rootStyle = getComputedStyle(document.documentElement);
  for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) if (rule.selectorText === ":root" || rule.selectorText === "html") for (const name of rule.style) if (name.startsWith("--")) rootVariables[name] = rootStyle.getPropertyValue(name).trim(); } catch { /* cross-origin sheet */ } }
  return { rows, lines, attributes: [...attributes, ...images], title: document.title, rootVariables, bodyBg: getComputedStyle(document.body).backgroundColor, htmlBg: rootStyle.backgroundColor, height: document.documentElement.scrollHeight };
}

const emptyData = () => ({ rows: [], lines: [], attributes: [], title: "", rootVariables: {}, bodyBg: "", htmlBg: "", height: 0 });

async function grab(browser, base, path, width, shotFile) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 768, reducedMotion: "reduce", colorScheme: scheme, serviceWorkers: "block" });
  await guardContext(context, base); // GET to the site's own host only: no form posts, no analytics, no third-party calls
  const page = await context.newPage();
  page.on("dialog", (dialog) => dialog.dismiss());
  const separator = path.includes("?") ? "&" : "?";
  const cacheBust = base === live ? `${separator}x=${Date.now()}` : "";
  const answer = await visit(page, base + path + cacheBust);
  let data = emptyData();
  if (answer.status) {
    await page.waitForTimeout(SETTLE_MS);
    data = await page.evaluate(collect).catch(() => emptyData());
    if (shotFile) await page.screenshot({ path: shotFile, fullPage: true }).catch(() => {});
  }
  data.url = page.url().replace(/[?&]x=\d+$/, "");
  data.status = answer.status; // 0 = no answer (timeout, server down)
  data.error = answer.error;
  data.schema = SCHEMA;
  await context.close();
  return data;
}

function indexRows(rows) {
  const map = new Map();
  for (const row of rows) { const count = map.get(row.key + "#count") || 0; map.set(row.key + "#count", count + 1); map.set(`${row.key}#${count}`, row); }
  return map;
}

function styleSets(rows) {
  const sets = {};
  for (const row of rows) if (row.visible) for (const [name, value] of Object.entries(row.props)) {
    if (name === "bgimg") continue;
    const group = /^b[TRBL]$/.test(name) ? "border" : name;
    (sets[group] ??= new Set()).add(value);
  }
  return sets;
}

function compare(path, width, before, after) {
  const result = { path, width, status: before.status === after.status ? "same" : [before.status, after.status], title: before.title === after.title ? "same" : [before.title, after.title] };
  result.loaded = loaded(before.status) && loaded(after.status);
  const beforeLines = new Set(before.lines); const afterLines = new Set(after.lines);
  result.textOnlyLive = before.lines.filter((line) => !afterLines.has(line));
  result.textOnlyLocal = after.lines.filter((line) => !beforeLines.has(line));
  const beforeAttributes = new Set(before.attributes); const afterAttributes = new Set(after.attributes);
  result.attrOnlyLive = [...beforeAttributes].filter((attribute) => !afterAttributes.has(attribute));
  result.attrOnlyLocal = [...afterAttributes].filter((attribute) => !beforeAttributes.has(attribute));
  result.background = before.bodyBg === after.bodyBg && before.htmlBg === after.htmlBg ? "same" : [before.bodyBg, after.bodyBg, before.htmlBg, after.htmlBg];
  result.variableDiffs = [];
  for (const name of new Set([...Object.keys(before.rootVariables), ...Object.keys(after.rootVariables)])) if (before.rootVariables[name] !== after.rootVariables[name]) result.variableDiffs.push(`${name}: ${before.rootVariables[name]} -> ${after.rootVariables[name]}`);
  const beforeRows = indexRows(before.rows); const afterRows = indexRows(after.rows);
  result.styleDiffs = []; result.layoutDiffs = []; let unmatched = 0;
  if (layout && before.height !== after.height) result.layoutDiffs.push(`page height ${before.height} -> ${after.height}`);
  for (const [key, row] of beforeRows) {
    if (key.endsWith("#count")) continue;
    const other = afterRows.get(key);
    if (!other) { if (row.visible) unmatched++; continue; }
    if (!(row.visible || other.visible)) continue;
    for (const name of new Set([...Object.keys(row.props), ...Object.keys(other.props)])) {
      if (row.props[name] !== other.props[name]) result.styleDiffs.push(`${key} [${name}] ${row.props[name]} -> ${other.props[name]}`);
    }
    if (layout && row.box !== other.box) result.layoutDiffs.push(`${key} ${row.box} -> ${other.box}`);
  }
  result.unmatchedLiveVisible = unmatched; // elements whose key changed; their text shows up in the text diff
  const beforeSets = styleSets(before.rows); const afterSets = styleSets(after.rows);
  result.styleSetDiff = {};
  for (const name of new Set([...Object.keys(beforeSets), ...Object.keys(afterSets)])) {
    const a = beforeSets[name] ?? new Set(); const b = afterSets[name] ?? new Set();
    const onlyLive = [...a].filter((value) => !b.has(value)); const onlyLocal = [...b].filter((value) => !a.has(value));
    if (onlyLive.length || onlyLocal.length) result.styleSetDiff[name] = { onlyLive, onlyLocal };
  }
  result.identical = result.loaded && result.status === "same" && result.title === "same" && result.background === "same" && !result.textOnlyLive.length && !result.textOnlyLocal.length && !result.attrOnlyLive.length && !result.attrOnlyLocal.length && !result.variableDiffs.length && !result.styleDiffs.length && !result.layoutDiffs.length && !Object.keys(result.styleSetDiff).length;
  return result;
}

const safeName = (path) => path.replace(/[^a-z0-9]+/gi, "_") || "root";
const browser = await launchBrowser();
const report = [];
for (const path of paths) for (const width of widths) {
  const cacheFile = join(out, "livecache", `${safeName(path)}-${width}-${scheme}.json`);
  let before = null;
  if (existsSync(cacheFile) && !options["refresh-live"]) {
    try { before = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { before = null; }
    if (!before || before.schema !== SCHEMA || !loaded(before.status)) before = null; // old format or a failed grab: fetch again
  }
  if (!before) { before = await grab(browser, live, path, width); if (loaded(before.status)) writeFileSync(cacheFile, JSON.stringify(before)); }
  const after = await grab(browser, local, path, width);
  const result = compare(path, width, before, after);
  if (!result.identical && result.loaded && options.shots) {
    const shotBase = join(String(options.shots), `${safeName(path)}-${width}`);
    await grab(browser, live, path, width, `${shotBase}-before.png`); // a fresh live grab, not the cached one
    await grab(browser, local, path, width, `${shotBase}-after.png`);
  }
  report.push(result);
  const failed = (side, data) => (loaded(data.status) ? "" : ` ${side}=${data.status || "no answer"}${data.error ? ` (${data.error})` : ""}`);
  const loadNote = result.loaded ? "" : `  NOT LOADED:${failed("live", before)}${failed("local", after)}`;
  const statusNote = result.loaded && result.status !== "same" ? `  HTTP live=${before.status} local=${after.status}` : "";
  const missingNote = after.status === 404 ? " (page missing in the build — is the output folder complete?)" : "";
  console.log(`${result.identical ? "same" : result.loaded ? "DIFF" : "FAIL"}  ${path}@${width}${loadNote}${statusNote}${missingNote}  text=${result.textOnlyLive.length}/${result.textOnlyLocal.length} attr=${result.attrOnlyLive.length}/${result.attrOnlyLocal.length} styles=${result.styleDiffs.length} layout=${result.layoutDiffs.length} vars=${result.variableDiffs.length} sets=${Object.keys(result.styleSetDiff).join(",") || "-"}`);
}
await browser.close();
const identical = report.filter((result) => result.identical).length;
const notLoaded = report.filter((result) => !result.loaded).length;
const detailFile = join(out, `${options.label ?? "compare"}.json`);
writeFileSync(detailFile, JSON.stringify(report, null, 1));
console.log(`${identical}/${report.length} identical${notLoaded ? `, ${notLoaded} NOT LOADED (not a pass)` : ""} (${paths.length} pages × ${widths.length} widths, ${scheme}${layout ? "" : ", layout not compared"}); details: ${detailFile}`);
process.exitCode = report.length > 0 && identical === report.length ? 0 : 1;

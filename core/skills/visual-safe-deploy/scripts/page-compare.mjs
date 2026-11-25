// Compares every page of a local build with the live site, at each width: visible text lines, accessibility
// attributes (aria-label/alt/title/placeholder), image sources, page title, :root CSS variables, page backgrounds,
// the computed colours (text, background, borders, SVG fill/stroke, shadows, outlines, underlines) and fonts (family,
// weight, size/line-height, style, alignment) of every meaningful element, and a layout signal (each visible element's
// left edge, top edge and width, plus the page height). It is not a pixel compare: look at the --shots pairs for layout changes.
// Live pages load with GET only, same-host requests only and no trackers (nothing is sent anywhere); successful live
// grabs are cached per job (a failed one is never cached).
// Usage: node page-compare.mjs --live <url> --local <url> --out <folder> [--sitemap <url|file>] [--prefixes /el,/en]
//        [--paths /a,/b] [--widths 1280,390] [--color-scheme light|dark] [--refresh-live] [--shots <folder>]
//        [--no-layout] [--label name]
// Prints one line per page×width and "N/N identical". Exit 0 only when every page loaded on both sides and is
// identical; exit 1 on any difference, a page that did not load (status 0 or 4xx/5xx), or an empty page list.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compare, safeName } from "./compare.mjs";
import { guardContext, launchBrowser, pagePaths, readArguments, visit } from "./browser.mjs";

const SETTLE_MS = 1200; // most a page may take to settle (carousels, font swaps) after network idle
const SETTLE_MIN_MS = 300; // always wait this long after the fonts are ready: a late swap must not be missed
const SETTLE_STEP_MS = 150; // the page is settled when its layout is the same at two checks this far apart
const SCHEMA = 4; // bump when collect() changes, so older live caches are fetched again (4: the cache names its live site)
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
    rows.push({ key: `${tag}|${label.slice(0, 50)}|${normalise(element.innerText ?? "").slice(0, 40)}`, visible: isVisible(element), props, box: `x${Math.round(rect.left)} y${Math.round(rect.top + window.scrollY)} w${Math.round(rect.width)}` });
  }
  const lines = document.body.innerText.split("\n").map(normalise).filter(Boolean);
  const attributes = [...document.querySelectorAll("[aria-label],[alt],[title],[placeholder]")].map((element) => `${element.tagName.toLowerCase()}:${element.getAttribute("aria-label") ?? ""}|${element.getAttribute("alt") ?? ""}|${element.getAttribute("title") ?? ""}|${element.getAttribute("placeholder") ?? ""}`);
  // Image sources without the host, so live and local builds of the same photo match.
  const images = [...document.images].map((image) => `img-src:${pathOf(image.getAttribute("src") || image.currentSrc || "")}`);
  const rootVariables = {}; const rootStyle = getComputedStyle(document.documentElement);
  for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) if (rule.selectorText === ":root" || rule.selectorText === "html") for (const name of rule.style) if (name.startsWith("--")) rootVariables[name] = rootStyle.getPropertyValue(name).trim(); } catch { /* cross-origin sheet */ } }
  return { rows, lines, attributes: [...attributes, ...images], title: document.title, rootVariables, bodyBg: getComputedStyle(document.body).backgroundColor, htmlBg: rootStyle.backgroundColor, height: document.documentElement.scrollHeight };
}

// A number that changes when any element moves or resizes, so two equal numbers mean the layout stopped moving.
function layoutSignature() {
  let sum = document.documentElement.scrollHeight;
  for (const element of document.body.querySelectorAll("*")) {
    const rect = element.getBoundingClientRect();
    sum = (sum * 31 + Math.round(rect.left) * 7 + Math.round(rect.top + window.scrollY) * 13 + Math.round(rect.width) * 17 + Math.round(rect.height)) % 1000000007;
  }
  return sum;
}

// Waits until the fonts are ready and the layout is the same at two checks in a row, at most SETTLE_MS in total;
// a page that never stops moving is grabbed after that time, as before.
async function settle(page) {
  const deadline = Date.now() + SETTLE_MS;
  await page.evaluate(() => document.fonts.ready).catch(() => { /* no font API: the checks below still run */ });
  await page.waitForTimeout(SETTLE_MIN_MS);
  let previous = await page.evaluate(layoutSignature).catch(() => null);
  while (Date.now() + SETTLE_STEP_MS < deadline) {
    await page.waitForTimeout(SETTLE_STEP_MS);
    const current = await page.evaluate(layoutSignature).catch(() => null);
    if (current === previous) return;
    previous = current;
  }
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
    await settle(page);
    data = await page.evaluate(collect).catch(() => emptyData());
    if (shotFile) await page.screenshot({ path: shotFile, fullPage: true }).catch(() => {});
  }
  data.url = page.url().replace(/[?&]x=\d+$/, "");
  data.status = answer.status; // 0 = no answer (timeout, server down)
  data.error = answer.error;
  data.schema = SCHEMA;
  data.base = base; // a cache made for another --live site (staging vs production) is never reused
  await context.close();
  return data;
}

const browser = await launchBrowser();
// Closed in finally, so a failed page never leaves the browser (and its profile folder) behind.
try {
  const report = [];
  for (const path of paths) for (const width of widths) {
    const cacheFile = join(out, "livecache", `${safeName(path)}-${width}-${scheme}.json`);
    let before = null;
    if (existsSync(cacheFile) && !options["refresh-live"]) {
      try { before = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { before = null; }
      if (!before || before.schema !== SCHEMA || before.base !== live || !loaded(before.status)) before = null; // old format, other live site or a failed grab: fetch again
    }
    if (!before) { before = await grab(browser, live, path, width); if (loaded(before.status)) writeFileSync(cacheFile, JSON.stringify(before)); }
    const after = await grab(browser, local, path, width);
    const result = compare(path, width, before, after, { layout });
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
  const identical = report.filter((result) => result.identical).length;
  const notLoaded = report.filter((result) => !result.loaded).length;
  const detailFile = join(out, `${options.label ?? "compare"}.json`);
  writeFileSync(detailFile, JSON.stringify(report, null, 1));
  console.log(`${identical}/${report.length} identical${notLoaded ? `, ${notLoaded} NOT LOADED (not a pass)` : ""} (${paths.length} pages × ${widths.length} widths, ${scheme}${layout ? "" : ", layout not compared"}); details: ${detailFile}`);
  process.exitCode = report.length > 0 && identical === report.length ? 0 : 1;
} finally {
  await browser.close();
}

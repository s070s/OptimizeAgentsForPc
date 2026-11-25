// Finds playwright-core and a system Chrome/Edge without installing anything, and launches it headless.
// Order: env PLAYWRIGHT_CORE (folder) → `playwright-core` resolvable from the working directory → the newest copy
// that `npx playwright` left in the npm cache. Browser: env CHROME_PATH → usual Chrome/Edge install paths.
// Also: the read-only request guard and the page loader every script uses.
// (Identical copy in the web-quality-audit and visual-safe-deploy skills, so each skill works on its own:
// after editing one copy, copy it over the other and check that `diff` prints nothing.)
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Windows install roots come from the environment (Windows may sit on D:); the C: literals are only the fallback.
export function chromeCandidates(env = process.env) {
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], "C:/Program Files", "C:/Program Files (x86)"].filter(Boolean);
  const candidates = roots.map((root) => join(root, "Google/Chrome/Application/chrome.exe"));
  candidates.push(join(env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"));
  candidates.push(...roots.map((root) => join(root, "Microsoft/Edge/Application/msedge.exe")));
  candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  );
  return [...new Set(candidates)];
}

const versionOf = (folder) => { try { return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version.split(/[.-]/).map((part) => Number(part) || 0); } catch { return [0]; } };
const newerFirst = (a, b) => { const x = versionOf(a); const y = versionOf(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((y[i] ?? 0) !== (x[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0); return 0; };

// A moved npm cache (npm_config_cache, or `npm config set cache`) holds the same _npx folder.
function npmCacheCopies(extraCacheRoots = []) {
  const customRoots = [process.env.npm_config_cache, process.env.NPM_CONFIG_CACHE, ...extraCacheRoots].filter(Boolean);
  const caches = [...customRoots.map((root) => join(root, "_npx")), join(process.env.LOCALAPPDATA ?? "", "npm-cache/_npx"), join(homedir(), ".npm/_npx")];
  const found = [];
  for (const cache of caches) {
    if (!existsSync(cache)) continue;
    for (const entry of readdirSync(cache)) {
      const folder = join(cache, entry, "node_modules/playwright-core");
      if (existsSync(folder)) found.push(folder);
    }
  }
  return found.sort(newerFirst); // an old cached copy may not know the installed Chrome
}

// Asked only when nothing else was found: `npm config get cache` costs a process start.
function npmConfiguredCache() {
  const result = spawnSync("npm config get cache", { encoding: "utf8", timeout: 15000, shell: process.platform === "win32" });
  return result.status === 0 ? result.stdout.trim() : "";
}

export function loadPlaywright() {
  const require = createRequire(join(process.cwd(), "noop.js"));
  if (process.env.PLAYWRIGHT_CORE) return require(process.env.PLAYWRIGHT_CORE);
  try { return require("playwright-core"); } catch { /* not installed here; try the npm cache */ }
  const cached = npmCacheCopies()[0];
  if (cached) return require(cached);
  const configured = npmConfiguredCache();
  const configuredCopy = configured ? npmCacheCopies([configured])[0] : null;
  if (configuredCopy) return require(configuredCopy);
  throw new Error("playwright-core not found: set PLAYWRIGHT_CORE to its folder (run `npx playwright --version` once to cache it)");
}

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const found = chromeCandidates().find((path) => path && existsSync(path));
  if (!found) throw new Error("no Chrome/Edge found: set CHROME_PATH");
  return found;
}

// The browser's own TEMP and TMP point at one shared folder, so its profile folders are easy to find and sweep.
// Playwright makes the profile folder in this process's temp folder, so launchBrowser points this process's TEMP/TMP
// there too while it launches, then puts them back. Callers close the browser in a finally block.
export function browserProfilesFolder() { return join(tmpdir(), "{{agents:temp-name}}", "browser-profiles"); }

export function browserLaunchOptions(baseEnv = process.env) {
  const profiles = browserProfilesFolder();
  mkdirSync(profiles, { recursive: true });
  return { executablePath: chromePath(), env: { ...baseEnv, TEMP: profiles, TMP: profiles } };
}

// Runs action with this process's TEMP and TMP set to the profiles folder, and restores them afterwards (also on error).
export async function withBrowserTemp(action) {
  const options = browserLaunchOptions();
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  process.env.TEMP = options.env.TEMP;
  process.env.TMP = options.env.TMP;
  try {
    return await action(options);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

export async function launchBrowser() {
  const { chromium } = loadPlaywright();
  return withBrowserTemp((options) => chromium.launch(options));
}

// Analytics, tag managers and tracking pixels: never loaded, even when other hosts are allowed, so an audit or a
// compare does not count as a visit in the client's statistics.
const TRACKERS = /(^|\.)(google-analytics\.com|googletagmanager\.com|doubleclick\.net|plausible\.io|facebook\.(com|net)|hotjar\.com|clarity\.ms|segment\.(io|com)|matomo\.cloud|cloudflareinsights\.com|stats\.wp\.com)$/;

// Read-only guard for a browser context: GET only (no form posts, beacons or pings), no trackers, and hosts limited
// to the page's own unless allowHosts lists more ("*" = any host; GET and the tracker block still apply).
export async function guardContext(context, pageUrl, allowHosts = []) {
  const hosts = new Set([new URL(pageUrl).hostname, ...allowHosts.map((host) => String(host).trim()).filter(Boolean)]);
  await context.route("**/*", (route) => {
    const request = route.request(); const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return route.continue();
    const blocked = request.method() !== "GET" || ["beacon", "ping"].includes(request.resourceType()) || TRACKERS.test(url.hostname)
      || !(hosts.has("*") || hosts.has(url.hostname));
    return blocked ? route.abort() : route.continue();
  });
}

// Loads one page without throwing: waits for "load", then up to idleMs for the network to go quiet (a map embed or a
// long poll never goes quiet, which must not abort a whole multi-page run). ok = an HTTP 2xx/3xx answer.
export async function visit(page, url, { timeout = 60000, idleMs = 10000 } = {}) {
  try {
    const response = await page.goto(url, { waitUntil: "load", timeout });
    await page.waitForLoadState("networkidle", { timeout: idleMs }).catch(() => { /* busy page: carry on */ });
    const status = response ? response.status() : 0;
    return { ok: status >= 200 && status < 400, status, error: status ? "" : "no response" };
  } catch (error) {
    return { ok: false, status: 0, error: error.message.split("\n")[0] };
  }
}

async function readSitemapText(source) {
  if (/^https?:/.test(source)) {
    const response = await fetch(source, { signal: AbortSignal.timeout(30000) });
    const text = await response.text();
    if (!response.ok) throw new Error(`sitemap ${source}: HTTP ${response.status}`);
    return text;
  }
  if (!existsSync(source)) throw new Error(`sitemap ${source}: file not found`);
  return readFileSync(source, "utf8");
}

const MAX_SITEMAP_INDEX_DEPTH = 3;

// Page paths of one sitemap. A sitemap index (<sitemapindex>) lists child sitemaps, not pages: each child is read the
// same way (path only, from the index's own host or folder, like the pages) and its pages are merged; an unreadable
// child throws.
async function sitemapLocPaths(source, depth = 0) {
  const text = await readSitemapText(source);
  const locs = [...text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) => new URL(match[1], "http://x").pathname);
  if (!/<sitemapindex[\s>]/.test(text)) return locs;
  if (depth >= MAX_SITEMAP_INDEX_DEPTH) throw new Error(`sitemap ${source}: sitemap indexes nested more than ${MAX_SITEMAP_INDEX_DEPTH} deep`);
  const pages = [];
  for (const childPath of locs) {
    const child = /^https?:/.test(source) ? new URL(childPath, source).href : join(dirname(source), ...childPath.split("/").filter(Boolean));
    pages.push(...await sitemapLocPaths(child, depth + 1));
  }
  return pages;
}

// Reads every page path from a sitemap (URL or file); keeps only paths under the optional prefixes (e.g. "/el,/en").
// Only the path of each <loc> is kept, so a local build whose sitemap names the live host still scans the local copy.
// Throws when the sitemap cannot be read or lists no pages: "0 pages checked" must never look like a pass.
export async function sitemapPaths(source, prefixes) {
  const paths = await sitemapLocPaths(source);
  const wanted = prefixes ? String(prefixes).split(",").map((prefix) => "/" + prefix.replace(/^\/+/, "")) : null;
  const result = [...new Set(paths)].filter((path) => !wanted || wanted.some((prefix) => path === prefix || path.startsWith(prefix + "/")));
  if (!result.length) throw new Error(`sitemap ${source}: no <loc> pages${wanted ? " under " + wanted.join(",") : ""}`);
  return result;
}

// Page list for a scan: --paths, else the sitemap. On failure prints why and exits 1 (nothing was checked).
export async function pagePaths(options, base) {
  if (options.paths) return String(options.paths).split(",");
  try { return await sitemapPaths(String(options.sitemap ?? base + "/sitemap.xml"), options.prefixes); } catch (error) {
    console.error(`FAIL: ${error.message} (nothing was checked; pass --sitemap <file> or --paths /a,/b)`);
    process.exit(1);
  }
}

// Git Bash rewrites arguments that start with "/" into Windows paths ("/el" → "C:/Program Files/Git/el"); undo it
// for a machine-wide or a per-user Git install. Safer still: run with MSYS_NO_PATHCONV=1 in Git Bash.
const MSYS_CONVERTED = /^[A-Za-z]:[\\/](?:Program Files|Users[\\/][^\\/]+[\\/]AppData[\\/]Local[\\/]Programs)[\\/]Git(?=[\\/])/;

// Small shared argument reader: --key value pairs, repeated keys become arrays, bare --flag becomes true.
export function readArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index].replace(/^--/, "");
    const next = argv[index + 1];
    const value = next === undefined || next.startsWith("--") ? true : (index++, next.replace(MSYS_CONVERTED, ""));
    if (options[key] === undefined) options[key] = value;
    else options[key] = [].concat(options[key], value);
  }
  return options;
}

// Waits until a deployed site reports the expected commit: fetches a version file with a cache-busting query
// (edge caches keep the old copy for a while) every --interval seconds, up to --timeout seconds.
// Usage: node wait-live.mjs --url <https://site/build-info.json> --expect <sha, 7-40 hex> [--field commitSha]
//        [--interval 20] [--timeout 900]
// Exit 0 when live, 1 on timeout, 2 on bad arguments. The version file may be JSON (field) or plain text holding
// only the SHA. A short SHA on either side matches the full one; an HTML page (error or fallback) never matches.
import { readArguments } from "./browser.mjs";

const options = readArguments(process.argv.slice(2));
const expected = String(options.expect ?? "").trim().toLowerCase();
if (!options.url || !/^[0-9a-f]{7,40}$/.test(expected)) { console.error("usage: --url <version file> --expect <sha: 7-40 hex characters>"); process.exit(2); }
const field = String(options.field ?? "commitSha");
const intervalSeconds = Number(options.interval ?? 20);
const timeoutSeconds = Number(options.timeout ?? 900);
// "20s" or "15m" gives NaN, which would make the wait loop fetch every millisecond and never end.
if (!(intervalSeconds > 0 && Number.isFinite(intervalSeconds)) || !(timeoutSeconds > 0 && Number.isFinite(timeoutSeconds))) {
  console.error("--interval and --timeout must be positive numbers of seconds (for example --interval 20 --timeout 900)");
  process.exit(2);
}
const intervalMs = intervalSeconds * 1000;
const deadline = Date.now() + timeoutSeconds * 1000;
const FETCH_TIMEOUT_MS = 15000; // one hung request must not hang the wait (nor outlive --timeout)

async function readLiveVersion() {
  const separator = String(options.url).includes("?") ? "&" : "?";
  const response = await fetch(`${options.url}${separator}x=${Date.now()}`, { headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(Math.max(1000, Math.min(FETCH_TIMEOUT_MS, deadline - Date.now()))) });
  const text = (await response.text()).trim();
  if (!response.ok) return `http ${response.status}`;
  if (text.startsWith("<")) return "html page, not a version file";
  try { return String(JSON.parse(text)[field] ?? `no field ${field}`).trim().toLowerCase(); } catch { return text.toLowerCase(); }
}

const matches = (seen) => /^[0-9a-f]{7,40}$/.test(seen) && (seen.startsWith(expected) || expected.startsWith(seen));

// The loop ends by itself and sets process.exitCode: calling process.exit() right after fetch() can crash Node on
// Windows (libuv "UV_HANDLE_CLOSING" assertion) because the connection is still closing.
let seen = "";
while (true) {
  try { seen = await readLiveVersion(); } catch (error) { seen = `error: ${error.message}`; }
  if (matches(seen)) { console.log(`live: ${seen.slice(0, 12)} matches ${expected.slice(0, 12)}`); process.exitCode = 0; break; }
  if (Date.now() + intervalMs > deadline) { console.log(`timeout: live still ${seen.slice(0, 40) || "(empty)"}`); process.exitCode = 1; break; }
  console.log(`not yet: live=${seen.slice(0, 40) || "(empty)"} want=${expected.slice(0, 12)}`);
  await new Promise((resolve) => setTimeout(resolve, intervalMs));
}

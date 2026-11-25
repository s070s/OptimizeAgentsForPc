// Tiny static server for a built site folder: tries path, path.html, path/index.html; serves 404.html otherwise.
// Only files inside --root are served (no ../ escapes, also not into a sibling folder with a similar name).
// Usage: node serve-static.mjs --root <out folder> --port <port> [--root-redirect /el]
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize, resolve, sep } from "node:path";
import { readArguments } from "./browser.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".ico": "image/x-icon", ".mp4": "video/mp4", ".webm": "video/webm", ".vtt": "text/vtt", ".webmanifest": "application/manifest+json", ".mjs": "text/javascript", ".wasm": "application/wasm", ".map": "application/json", ".pdf": "application/pdf", ".otf": "font/otf", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".csv": "text/csv; charset=utf-8", ".jsonld": "application/ld+json" };
const options = readArguments(process.argv.slice(2));
if (!options.root || !options.port) { console.error("usage: --root <folder> --port <port> [--root-redirect /el]"); process.exit(2); }
const rootPath = resolve(String(options.root));

async function existingFile(path) {
  try { return (await stat(path)).isFile() ? path : null; } catch { return null; }
}

async function handle(request, response) {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(request.url, "http://local").pathname); } catch { response.writeHead(400); return response.end("bad url"); }
  if (urlPath === "/" && options["root-redirect"]) { response.writeHead(302, { location: String(options["root-redirect"]) }); return response.end(); }
  const path = resolve(rootPath, "." + normalize("/" + urlPath));
  if (path !== rootPath && !path.startsWith(rootPath + sep)) { response.writeHead(403); return response.end(); }
  const hit = (await existingFile(path)) || (await existingFile(path + ".html")) || (await existingFile(join(path, "index.html")));
  if (!hit) {
    const notFound = await existingFile(join(rootPath, "404.html"));
    response.writeHead(404, { "content-type": TYPES[".html"] });
    return response.end(notFound ? await readFile(notFound) : "not found");
  }
  const body = await readFile(hit);
  response.writeHead(200, { "content-type": TYPES[extname(hit).toLowerCase()] || "application/octet-stream" });
  response.end(body);
}

const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => { // one bad request must not stop the server mid-compare
    console.error(`serve-static: ${request.url}: ${error.message}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.on("error", (error) => { console.error(`serve-static: ${error.code ?? error.message} on port ${options.port}`); process.exit(1); });
server.listen(Number(options.port), "127.0.0.1", () => console.log(`serving ${rootPath} on http://127.0.0.1:${options.port}`));

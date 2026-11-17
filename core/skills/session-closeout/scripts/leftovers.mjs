// Read-only leftover finder for the end (or start) of a session: worktrees (commits ahead, uncommitted files, last
// commit date), local branches and whether they are merged, unpushed commits, temp folders (newest file, age), log
// files, and dev-server ports on 127.0.0.1 and ::1 (with the owning process on Windows). Nothing is deleted.
// Usage: node leftovers.mjs --repo <path> [--repo <path2>] [--base main] [--mine "<name glob>"]...
//        [--temp "C:/Users/me/tmp-*"]... [--logs "<folder>/*.log"]... [--ports 3000,3100,3200]
// Patterns support "*" in the last path segment only; --mine globs match a worktree's or temp folder's folder name,
// ignoring case on Windows and macOS (as their file systems do), case-sensitive on Linux.
// Ownership: only items whose name matches a --mine glob (the names this session created) can be SAFE-TO-REMOVE.
// Merged, clean items of other sessions are MERGED-CLEAN (not yours: ask). Anything touched in the last
// RECENT_HOURS is flagged "recent" — it may belong to a session that is still running.
// "pushed" compares with origin/<base> as of the last fetch: fetch first for a fresh answer.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import net from "node:net";

const NEWEST_FILE_SCAN_LIMIT = 2000; // enough to date a temp folder without walking huge trees
const RECENT_HOURS = 6;
const HOUR_MS = 3_600_000;

function readArguments(argv) {
  const options = { repo: [], temp: [], logs: [], mine: [] };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].replace(/^--/, ""); const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) { console.error(`--${key} needs a value`); process.exit(2); }
    if (Array.isArray(options[key])) options[key].push(value); else options[key] = value;
  }
  return options;
}

const runGit = (repo, args) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const git = (repo, args) => { const result = runGit(repo, args); return result.status === 0 ? result.stdout.trim() : ""; };
const isMerged = (repo, branch, base) => spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", branch, base]).status === 0;
// Folder names compare the way the file system does: Windows and macOS ignore case (Restoria-wt-* is restoria-wt-*),
// Linux does not (there they are two different folders, and only one of them may be this session's).
const IGNORE_CASE = process.platform === "win32" || process.platform === "darwin";
const globRegex = (glob) => new RegExp("^" + glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", IGNORE_CASE ? "i" : "");
const mineRegexes = [];
const isMine = (path) => mineRegexes.some((regex) => regex.test(basename(path)));

// Local time with the zone offset, plus the age: UTC without a "Z" made fresh folders look hours old.
function when(milliseconds) {
  const date = new Date(milliseconds);
  const offset = -date.getTimezoneOffset();
  const pad = (number) => String(Math.trunc(Math.abs(number))).padStart(2, "0");
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const age = (Date.now() - milliseconds) / HOUR_MS;
  return `${local}${offset >= 0 ? "+" : "-"}${pad(offset / 60)}:${pad(offset % 60)} age=${age.toFixed(1)}h${age < RECENT_HOURS ? " recent" : ""}`;
}

function matchPattern(pattern) {
  const folder = dirname(pattern); const regex = globRegex(basename(pattern));
  if (!existsSync(folder)) return [];
  try { return readdirSync(folder).filter((name) => regex.test(name)).map((name) => join(folder, name)); } catch { return []; }
}

function newestFileTime(folder) {
  let newest = 0; let seen = 0; const stack = [folder];
  while (stack.length && seen < NEWEST_FILE_SCAN_LIMIT) {
    const current = stack.pop();
    let entries = []; try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      seen++;
      const path = join(current, entry.name);
      if (entry.isDirectory()) { stack.push(path); continue; }
      try { newest = Math.max(newest, statSync(path).mtimeMs); } catch { /* locked or vanished */ }
    }
  }
  return newest;
}

function portOwner(port) {
  if (process.platform !== "win32") return "";
  const command = `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; "$($c.OwningProcess) $($p.ProcessName)" }`;
  const result = spawnSync("pwsh", ["-NoProfile", "-Command", command], { encoding: "utf8" });
  return (result.stdout || "").trim();
}

function portBusy(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.setTimeout(800);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
  });
}

const options = readArguments(process.argv.slice(2));
for (const glob of options.mine) mineRegexes.push(globRegex(glob));
const base = options.base ?? "main";
const worktreePaths = new Set();
for (const repo of options.repo) {
  console.log(`== ${repo}`);
  const list = runGit(repo, ["worktree", "list", "--porcelain"]);
  if (list.status !== 0) { console.log(`unknown   not a git repo or git failed: ${(list.stderr || "").trim()}`); continue; }
  const blocks = list.stdout.trim().split(/\n\n+/).filter(Boolean);
  for (const block of blocks.slice(1)) { // the first block is the main checkout
    const path = (block.match(/^worktree (.+)$/m) || [])[1];
    if (!path) continue;
    const branch = (block.match(/^branch refs\/heads\/(.+)$/m) || [])[1];
    worktreePaths.add(path.replace(/\\/g, "/").toLowerCase());
    const exists = existsSync(path);
    // A failed git status is "unknown", never 0 changes: it must not read as clean.
    const status = exists ? runGit(path, ["status", "--porcelain"]) : null;
    const changed = !exists ? "missing" : status.status !== 0 ? "unknown" : status.stdout.split("\n").filter(Boolean).length;
    const ahead = branch ? git(repo, ["rev-list", "--count", `${base}..${branch}`]) : "-";
    const lastCommit = exists ? Number(git(path, ["log", "-1", "--format=%ct"])) * 1000 : 0;
    const activity = exists ? Math.max(lastCommit, newestFileTime(path)) : 0;
    const mergedClean = branch && isMerged(repo, branch, base) && changed === 0;
    const verdict = !mergedClean ? "KEEP (unmerged or uncommitted work)"
      : isMine(path) ? "SAFE-TO-REMOVE (yours, merged, clean)" : "MERGED-CLEAN (not matched by --mine: ask before removing)";
    console.log(`worktree  ${path}  branch=${branch ?? "(detached)"}  ahead=${ahead}  changed-files=${changed}  last-activity=${activity ? when(activity) : "-"}  ${verdict}`);
  }
  const branches = git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split("\n").filter((name) => name && name !== base);
  for (const branch of branches) console.log(`branch    ${branch}  merged=${isMerged(repo, branch, base)}`);
  const compare = runGit(repo, ["rev-list", "--count", `origin/${base}..${base}`]);
  if (compare.status !== 0) console.log(`unknown   cannot compare ${base} with origin/${base}: ${(compare.stderr || "").trim().split("\n")[0]}`);
  else if (compare.stdout.trim() !== "0") console.log(`unpushed  ${base} is ${compare.stdout.trim()} commit(s) ahead of origin/${base}`);
  else console.log(`pushed    ${base} = origin/${base} as of the last fetch (${git(repo, ["rev-parse", "--short", base])})`);
}
for (const pattern of options.temp) for (const path of matchPattern(pattern)) {
  if (worktreePaths.has(path.replace(/\\/g, "/").toLowerCase())) continue; // already listed as a worktree
  let stats; try { stats = statSync(path); } catch { console.log(`temp      ${path}  unreadable (locked or vanished)`); continue; }
  const newest = stats.isFile() ? stats.mtimeMs : newestFileTime(path);
  const owner = isMine(path) ? "yours" : "not matched by --mine: ask";
  console.log(`temp      ${path}  ${stats.isFile() ? "file " : ""}newest=${newest ? when(newest) : "empty"}  ${owner}`);
}
for (const pattern of options.logs) for (const path of matchPattern(pattern)) {
  let stats; try { stats = statSync(path); } catch { console.log(`log       ${path}  unreadable`); continue; }
  console.log(`log       ${path}  modified=${when(stats.mtimeMs)}`);
}
const ports = String(options.ports ?? "").split(",").filter(Boolean).map(Number);
const free = [];
for (const port of ports) {
  // next dev on "localhost" may listen on ::1 only; probing 127.0.0.1 alone reported a running server as free.
  const hosts = [];
  for (const host of ["127.0.0.1", "::1"]) if (await portBusy(port, host)) hosts.push(host);
  if (!hosts.length) { free.push(port); continue; }
  const owner = portOwner(port);
  console.log(`server    port ${port} in use on ${hosts.join(" and ")}${owner ? ` (pid/name ${owner})` : ""}`);
}
if (ports.length) console.log(`ports free: ${free.join(", ") || "none"}`);

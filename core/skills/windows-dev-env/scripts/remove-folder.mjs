// Removes a folder that ordinary deletes choke on: unlinks junctions/symlinks inside it first (so the delete never
// follows them into real folders), retries, mirrors an empty folder over it for paths longer than 260 characters,
// and when files are locked, lists the processes whose command line mentions the folder (it never kills them).
// A --path that is itself a junction/symlink is unlinked only; its target is never touched.
// Refuses a drive root, the home folder or any folder above it (the Users folder), the Windows, Program Files and
// ProgramData folders, a folder holding the current directory, and a main repo checkout (a folder with a .git
// directory; worktrees have a .git file and stay removable).
// Usage: node remove-folder.mjs --path <folder> [--path <folder2>]...
// Exit 0 = every path is gone; 1 = something was refused or is still there (see the "refused"/"locked" lines).
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, parse, relative, resolve } from "node:path";

const paths = [];
for (let index = 2; index < process.argv.length; index += 2) {
  const value = process.argv[index + 1];
  if (process.argv[index] === "--path" && value && !value.startsWith("--")) paths.push(value);
  else { console.error(`unexpected argument ${process.argv[index]}; usage: --path <folder>`); process.exit(2); }
}
if (!paths.length) { console.error("usage: --path <folder>"); process.exit(2); }

const isInside = (child, parent) => { const rel = relative(parent, child); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

function unlinkLink(path) {
  try { unlinkSync(path); return true; } catch { /* a junction may need rmdir */ }
  try { rmdirSync(path); return true; } catch { return false; }
}

// Returns { count, stuck }: links unlinked, and links that could not be unlinked.
// The entry types come with the directory listing (one call per folder); lstat runs only for a link (a cloud
// placeholder is also reported as a link, but lstat says it is a real folder) or for an entry of unknown type.
function unlinkLinks(folder, stuck = []) {
  let count = 0;
  let entries = [];
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch (error) { if (error.code !== "ENOENT") stuck.push(folder); return { count, stuck }; }
  for (const entry of entries) {
    if (entry.isFile()) continue;
    const path = join(folder, entry.name);
    let isLink = false; let isFolder = entry.isDirectory();
    if (entry.isSymbolicLink() || !isFolder) {
      let stats; try { stats = lstatSync(path); } catch (error) { if (error.code !== "ENOENT") stuck.push(path); continue; }
      isLink = stats.isSymbolicLink(); isFolder = stats.isDirectory();
    }
    if (isLink) { if (unlinkLink(path)) count++; else stuck.push(path); continue; }
    if (isFolder) count += unlinkLinks(path, stuck).count;
  }
  return { count, stuck };
}

function tryRemove(folder) {
  try { rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }); } catch { /* reported below */ }
  return !existsSync(folder);
}

function mirrorEmpty(folder) {
  if (process.platform !== "win32") return;
  const empty = mkdtempSync(join(tmpdir(), "empty-"));
  spawnSync("robocopy", [empty, folder, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/R:1", "/W:1"]);
  rmSync(empty, { recursive: true, force: true });
}

function likelyHolders(folder) {
  if (process.platform !== "win32") return [];
  // Match both slash styles, case-insensitively: Chrome is often started with --user-data-dir=C:/Users/... .
  const back = folder.replace(/\//g, "\\").toLowerCase().replace(/'/g, "''");
  const forward = back.replace(/\\/g, "/");
  // Skip this PowerShell query itself and its Node parent: their command lines contain the folder path too.
  const command = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne ${process.pid} -and $_.CommandLine -and ($_.CommandLine.ToLower().Contains('${back}') -or $_.CommandLine.ToLower().Contains('${forward}')) } | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`;
  const result = spawnSync("pwsh", ["-NoProfile", "-Command", command], { encoding: "utf8" });
  return (result.stdout || "").split("\n").map((line) => line.trim()).filter(Boolean);
}

// The Windows system folders (the folder itself or one above it; a folder inside, such as an old program's, may go).
function systemFolderRefusal(full) {
  const protectedFolders = { "the Windows folder": process.env.SystemRoot, "the Program Files folder": process.env.ProgramFiles, "the Program Files (x86) folder": process.env["ProgramFiles(x86)"], "the ProgramData folder": process.env.ProgramData };
  for (const [label, folder] of Object.entries(protectedFolders)) if (folder && isInside(resolve(folder), full)) return `${label} or a folder above it`;
  return null;
}

function refusal(full) {
  const home = resolve(homedir());
  if (full === parse(full).root) return "a drive root";
  if (isInside(home, full)) return "the home folder or a folder above it (the Users folder too)";
  const systemRefusal = systemFolderRefusal(full);
  if (systemRefusal) return systemRefusal;
  if (isInside(resolve(process.cwd()), full)) return "it holds the current directory; cd out first";
  try { if (lstatSync(join(full, ".git")).isDirectory()) return "a main repo checkout (.git directory)"; } catch { /* no .git */ }
  return null;
}

let failed = 0;
for (const folder of paths) {
  const full = resolve(folder);
  let top; try { top = lstatSync(full); } catch { console.log(`gone      ${full}`); continue; }
  if (top.isSymbolicLink()) {
    if (unlinkLink(full)) console.log(`unlinked  ${full} (link only; target untouched)`);
    else { console.log(`locked    ${full} (could not unlink the link)`); failed++; }
    continue;
  }
  const refused = refusal(full);
  if (refused) { console.log(`refused   ${full} (${refused})`); failed++; continue; }
  const { count: links, stuck } = unlinkLinks(full);
  // A link left in place would be followed by the delete and by robocopy /MIR (it purges the link's target; /XJ does not help).
  if (stuck.length) { console.log(`locked    ${full} (could not check or unlink: ${stuck.join(", ")}; nothing deleted, the link targets are untouched)`); failed++; continue; }
  if (tryRemove(full)) { console.log(`deleted   ${full}${links ? ` (${links} link(s) unlinked first)` : ""}`); continue; }
  mirrorEmpty(full);
  if (tryRemove(full)) { console.log(`deleted   ${full} (after emptying long paths)`); continue; }
  const holders = likelyHolders(full);
  console.log(`locked    ${full}${holders.length ? ` — held by: ${holders.join(", ")}` : " — no process names it; retry after a restart"}`);
  failed++;
}
process.exit(failed ? 1 : 0);

// Helper worktrees: add (worktree + branch + node_modules), remove (junction-safe, branch only if merged), list.
// Usage:
//   node worktree.mjs add    --repo <repo> --name <folder|abs path> --branch <branch> [--base main] [--node-modules copy|junction|none]
//                            [--node-modules-from <other repo whose node_modules to use>]
//   node worktree.mjs remove --repo <repo> --name <folder|abs path> [--branch <branch>] [--base main] [--force]
//   node worktree.mjs list   --repo <repo> [--base main]
// A relative --name is created next to the repo folder. No packages needed.
// Output: one JSON line (add/remove) or one tab-separated line per worktree (list). Exit 0 = done; 1 = refused or
// failed (JSON has "error" or "reason"); 2 = bad arguments.
// remove refuses a worktree with uncommitted or untracked files unless --force: those files exist nowhere else.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";

const ROBOCOPY_SUCCESS_MAX = 7; // robocopy exit codes 0–7 mean success (1 = files copied)
const NODE_MODULES_MODES = ["copy", "junction", "none"];
const DIRTY_LINES_SHOWN = 20;

function fail(message, code = 1) {
  console.log(JSON.stringify({ error: message }));
  process.exit(code);
}

// "--key value" pairs; a key followed by another "--key" (or nothing) is a boolean flag such as --force.
function readArguments(argv) {
  const options = { command: argv[0] };
  for (let index = 1; index < argv.length; index++) {
    const key = argv[index].replace(/^--/, "");
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) { options[key] = true; continue; }
    options[key] = next; index++;
  }
  return options;
}

function needText(options, ...keys) {
  for (const key of keys) if (typeof options[key] !== "string" || !options[key]) fail(`${options.command} needs --${key} <value>`, 2);
}

function git(repo, args, allowFailure = false) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (result.status !== 0 && !allowFailure) throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  return { ok: result.status === 0, output: (result.stdout || "").trim(), error: (result.stderr || "").trim() };
}

function worktreePath(repo, name) {
  return resolve(isAbsolute(name) ? name : join(dirname(resolve(repo)), name));
}

function isInside(child, parent) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function copyNodeModules(source, target) {
  if (process.platform === "win32") {
    const result = spawnSync("robocopy", [source, target, "/E", "/MT:16", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { stdio: "inherit" });
    // status null = robocopy missing or killed; never report that as a successful copy.
    if (result.error || result.status === null || result.status > ROBOCOPY_SUCCESS_MAX) {
      throw new Error(`robocopy failed (${result.error?.message ?? `exit code ${result.status}`}); the worktree has no usable node_modules`);
    }
    return;
  }
  execFileSync("cp", ["-a", source, target], { stdio: "inherit" });
}

function addWorktree(options) {
  needText(options, "repo", "name", "branch");
  const repo = options.repo;
  const base = options.base ?? "main";
  const path = worktreePath(repo, options.name);
  if (existsSync(path)) throw new Error(`folder already exists: ${path}`);
  const mode = options["node-modules"] ?? "none";
  if (!NODE_MODULES_MODES.includes(mode)) fail(`--node-modules must be one of ${NODE_MODULES_MODES.join(", ")}`, 2);
  // A site repo may have no node_modules of its own; --node-modules-from points at a repo with the same packages.
  // Absolute: a junction made from a relative path points relative to the new worktree, not to the cwd.
  const source = resolve(options["node-modules-from"] ?? repo, "node_modules");
  const target = join(path, "node_modules");
  if (mode !== "none" && !existsSync(source)) throw new Error(`no node_modules in ${source}; pass --node-modules-from <repo with the same packages>`);
  const branchExists = git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${options.branch}`], true).ok;
  const args = branchExists ? ["worktree", "add", path, options.branch] : ["worktree", "add", path, "-b", options.branch, base];
  git(repo, args);
  if (mode === "copy") copyNodeModules(source, target);
  if (mode === "junction") symlinkSync(source, target, "junction");
  console.log(JSON.stringify({ added: path, branch: options.branch, reusedBranch: branchExists, nodeModules: mode }));
}

// A junction must be unlinked before removal, or the delete follows it into the real node_modules.
function unlinkNodeModulesLink(path) {
  const link = join(path, "node_modules");
  let stats; try { stats = lstatSync(link); } catch { return false; }
  if (!stats.isSymbolicLink()) return false;
  try { unlinkSync(link); } catch { rmdirSync(link); }
  return true;
}

function removeLongPathFolder(path) {
  if (process.platform !== "win32") { rmSync(path, { recursive: true, force: true }); return; }
  const empty = mkdtempSync(join(tmpdir(), "empty-"));
  spawnSync("robocopy", [empty, path, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"]);
  rmSync(empty, { recursive: true, force: true });
  rmSync(path, { recursive: true, force: true });
}

function removeWorktree(options) {
  needText(options, "repo", "name");
  const repo = options.repo;
  const base = options.base ?? "main";
  const path = worktreePath(repo, options.name);
  if (isInside(resolve(process.cwd()), path)) throw new Error("cwd is inside the worktree; cd out first");
  const force = options.force === true;
  if (existsSync(path)) {
    const dirty = git(path, ["status", "--porcelain"], true).output;
    if (dirty && !force) {
      console.log(JSON.stringify({ removed: false, path, reason: "uncommitted or untracked files; commit them, or ask the user and pass --force", dirty: dirty.split("\n").slice(0, DIRTY_LINES_SHOWN) }));
      process.exit(1);
    }
  }
  const unlinked = existsSync(path) ? unlinkNodeModulesLink(path) : false;
  const removed = git(repo, ["worktree", "remove", ...(force ? ["--force"] : []), path], true);
  // Clean worktrees git could not delete (long paths, a locked file) get the robocopy fallback.
  if (!removed.ok && existsSync(path)) { removeLongPathFolder(path); git(repo, ["worktree", "prune"], true); }
  if (!existsSync(path)) git(repo, ["worktree", "prune"], true);
  const result = { removed: path, junctionUnlinked: unlinked, stillThere: existsSync(path) };
  if (!removed.ok) result.gitSaid = removed.error;
  if (typeof options.branch === "string") {
    result.branch = options.branch;
    if (!git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${options.branch}`], true).ok) {
      result.branchDeleted = false; result.branchKept = "no such local branch";
    } else if (!git(repo, ["merge-base", "--is-ancestor", options.branch, base], true).ok) {
      result.branchDeleted = false; result.branchKept = `not merged into ${base}`;
    } else {
      // -d also checks the branch is merged into the repo's current HEAD; -D would skip that check.
      const deleted = git(repo, ["branch", "-d", options.branch], true);
      result.branchDeleted = deleted.ok;
      if (!deleted.ok) result.deleteError = deleted.error;
    }
  }
  console.log(JSON.stringify(result));
  if (result.stillThere) process.exit(1);
}

function listWorktrees(options) {
  needText(options, "repo");
  const base = options.base ?? "main";
  const blocks = git(options.repo, ["worktree", "list", "--porcelain"]).output.split(/\n\n+/);
  for (const block of blocks) {
    const path = (block.match(/^worktree (.+)$/m) || [])[1];
    if (!path) continue;
    const branch = ((block.match(/^branch refs\/heads\/(.+)$/m) || [])[1]) ?? "(detached)";
    const detached = branch === "(detached)";
    const merged = detached ? "-" : git(options.repo, ["merge-base", "--is-ancestor", branch, base], true).ok;
    const ahead = detached ? "-" : git(options.repo, ["rev-list", "--count", `${base}..${branch}`], true).output;
    const changed = existsSync(path) ? git(path, ["status", "--porcelain"], true).output.split("\n").filter(Boolean).length : "missing";
    const modules = join(path, "node_modules");
    let nodeModules = "none"; try { nodeModules = lstatSync(modules).isSymbolicLink() ? "junction" : "copy"; } catch { /* none */ }
    // "merged" alone is misleading: a branch with no commits of its own counts as merged even with uncommitted work.
    console.log(`${path}\t${branch}\tahead=${ahead}\tmerged=${merged}\tchanged-files=${changed}\tnode_modules=${nodeModules}`);
  }
}

const options = readArguments(process.argv.slice(2));
const commands = { add: addWorktree, remove: removeWorktree, list: listWorktrees };
if (!commands[options.command]) fail("command must be add, remove or list", 2);
try { commands[options.command](options); }
catch (error) { fail(error.message); }

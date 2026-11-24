// Helper worktrees: add (worktree + branch + node_modules), remove (junction-safe, branch only if merged), list.
// Usage:
//   node worktree.mjs add    --repo <repo> --name <folder|abs path> --branch <branch> [--base main] [--node-modules copy|junction|none]
//                            [--node-modules-from <other repo whose node_modules to use>]
//   node worktree.mjs remove --repo <repo> --name <folder|abs path> [--branch <branch>] [--base main] [--force]
//   node worktree.mjs list   --repo <repo> [--base main]
// A relative --name is created next to the repo folder. No packages needed.
// Output: one JSON line (add/remove) or one tab-separated line per worktree (list). Exit 0 = done; 1 = refused or
// failed (JSON has "error" or "reason"); 2 = bad arguments.
// remove deletes only a linked worktree that `git worktree list` names for --repo: never the main working tree, an
// unlisted folder (a sibling repo, any other folder) or a locked worktree. It refuses uncommitted or untracked files
// unless --force: those files exist nowhere else.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, rmdirSync } from "node:fs";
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

// GIT_OPTIONAL_LOCKS=0: `git status` here must not refresh the index and take index.lock from a commit running in a worktree.
const gitEnvironment = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };

function git(repo, args, allowFailure = false) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: gitEnvironment });
  if (result.status !== 0 && !allowFailure) throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  return { ok: result.status === 0, output: (result.stdout || "").trim(), error: (result.stderr || "").trim() };
}

function worktreePath(repo, name) {
  return resolve(isAbsolute(name) ? name : join(dirname(resolve(repo)), name));
}

// git prints forward slashes; Windows and macOS file names ignore case; realpath settles 8.3 names and links.
function normalizedPath(path) {
  let full;
  try { full = realpathSync.native(path); } catch { full = resolve(path); }
  return process.platform === "win32" || process.platform === "darwin" ? full.toLowerCase() : full;
}

function samePath(left, right) {
  return normalizedPath(left) === normalizedPath(right);
}

// The porcelain list: the first entry is always the main working tree, the rest are linked worktrees.
// null = git could not list them (not a repo).
function readWorktreeList(repo) {
  const listed = git(repo, ["worktree", "list", "--porcelain"], true);
  if (!listed.ok) return null;
  return listed.output.split(/\n\n+/).map(block => ({
    path: (block.match(/^worktree (.+)$/m) || [])[1],
    branch: ((block.match(/^branch refs\/heads\/(.+)$/m) || [])[1]) ?? "(detached)",
    locked: /^locked( |$)/m.test(block),
  })).filter(entry => entry.path);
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

// Every junction and symbolic link inside the worktree (node_modules junctions at any depth) is unlinked before
// removal, or a delete that follows it (robocopy /MIR) empties the real folder it points at. Links are unlinked,
// never entered. A failed unlink throws, so no delete runs after it.
function unlinkFolderLinks(folder) {
  let count = 0;
  const pending = [folder];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isSymbolicLink()) { unlinkLink(fullPath); count++; continue; }
      if (entry.isDirectory()) pending.push(fullPath);
    }
  }
  return count;
}

// A directory junction on Windows can refuse unlink; rmdir then removes the link itself, not its target.
function unlinkLink(link) {
  try { unlinkSync(link); } catch { rmdirSync(link); }
}

function removeLongPathFolder(path) {
  if (process.platform !== "win32") { rmSync(path, { recursive: true, force: true }); return; }
  const empty = mkdtempSync(join(tmpdir(), "empty-"));
  spawnSync("robocopy", [empty, path, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"]);
  rmSync(empty, { recursive: true, force: true });
  rmSync(path, { recursive: true, force: true });
}

function refuse(path, reason, details = {}) {
  console.log(JSON.stringify({ removed: false, path, reason, ...details }));
  process.exit(1);
}

// Exits through refuse() unless path is a listed, unlocked, linked worktree of repo whose git status is readable
// and clean (or force is set). A status git cannot produce never counts as clean.
function checkRemovable(repo, path, force) {
  const worktrees = readWorktreeList(repo);
  if (!worktrees) refuse(path, `git cannot list the worktrees of ${repo} (not a git repo?); nothing removed`);
  const index = worktrees.findIndex(entry => samePath(entry.path, path));
  if (index === -1) refuse(path, `not a linked worktree of ${repo} (git worktree list does not name it); nothing removed`);
  if (index === 0) refuse(path, "this is the repo's main working tree, not a linked worktree; nothing removed");
  const repoTop = git(repo, ["rev-parse", "--show-toplevel"], true);
  if (repoTop.ok && samePath(repoTop.output, path)) refuse(path, "this is the --repo checkout itself; pass another checkout of the repo as --repo");
  if (worktrees[index].locked) {
    refuse(path, "the worktree is locked; nothing removed. The user checks why and runs git worktree unlock <path>, then remove again");
  }
  if (!existsSync(path)) return;
  // Without its own .git link, git answers for a repo further up and would report that one's status.
  const top = git(path, ["rev-parse", "--show-toplevel"], true);
  if (!top.ok || !samePath(top.output, path)) {
    refuse(path, "git sees no worktree at this folder (its .git link is missing or broken); nothing removed", { gitSaid: top.error });
  }
  const status = git(path, ["status", "--porcelain"], true);
  if (!status.ok) refuse(path, "git status failed inside the worktree, so it cannot count as clean; nothing removed", { gitSaid: status.error });
  if (status.output && !force) {
    refuse(path, "uncommitted or untracked files; commit them, or ask the user and pass --force", { dirty: status.output.split("\n").slice(0, DIRTY_LINES_SHOWN) });
  }
}

function removeWorktree(options) {
  needText(options, "repo", "name");
  const repo = options.repo;
  const base = options.base ?? "main";
  const path = worktreePath(repo, options.name);
  if (isInside(resolve(process.cwd()), path)) throw new Error("cwd is inside the worktree; cd out first");
  const force = options.force === true;
  checkRemovable(repo, path, force);
  const linksUnlinked = existsSync(path) ? unlinkFolderLinks(path) : 0;
  const removed = git(repo, ["worktree", "remove", ...(force ? ["--force"] : []), path], true);
  // Reached only for a listed, unlocked, clean (or --force) worktree whose links are all unlinked: what git could
  // not delete (long paths, a file in use) gets the robocopy fallback.
  if (!removed.ok && existsSync(path)) removeLongPathFolder(path);
  if (!existsSync(path)) git(repo, ["worktree", "prune"], true);
  const result = { removed: path, linksUnlinked, stillThere: existsSync(path) };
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

// "unknown" when git status fails there: never shown as 0 changed files.
function countChanges(path) {
  const status = git(path, ["status", "--porcelain"], true);
  return status.ok ? status.output.split("\n").filter(Boolean).length : "unknown";
}

function listWorktrees(options) {
  needText(options, "repo");
  const base = options.base ?? "main";
  const worktrees = readWorktreeList(options.repo);
  if (!worktrees) throw new Error(`git cannot list the worktrees of ${options.repo}`);
  for (const { path, branch, locked } of worktrees) {
    const detached = branch === "(detached)";
    const merged = detached ? "-" : git(options.repo, ["merge-base", "--is-ancestor", branch, base], true).ok;
    const ahead = detached ? "-" : git(options.repo, ["rev-list", "--count", `${base}..${branch}`], true).output;
    const changed = existsSync(path) ? countChanges(path) : "missing";
    const modules = join(path, "node_modules");
    let nodeModules = "none"; try { nodeModules = lstatSync(modules).isSymbolicLink() ? "junction" : "copy"; } catch { /* none */ }
    // "merged" alone is misleading: a branch with no commits of its own counts as merged even with uncommitted work.
    console.log(`${path}\t${branch}\tahead=${ahead}\tmerged=${merged}\tchanged-files=${changed}\tnode_modules=${nodeModules}\tlocked=${locked}`);
  }
}

const options = readArguments(process.argv.slice(2));
const commands = { add: addWorktree, remove: removeWorktree, list: listWorktrees };
if (!commands[options.command]) fail("command must be add, remove or list", 2);
try { commands[options.command](options); }
catch (error) { fail(error.message); }

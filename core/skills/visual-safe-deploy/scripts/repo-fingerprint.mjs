// Records a repo's baseline fingerprint (branch, HEAD, porcelain status, sha256 of every tracked file) so later
// tests can prove the repo was left untouched. Keeps the previous files as *.before.
// Usage: node repo-fingerprint.mjs --repo <path> --out <folder> [--name <prefix>]
// Writes <out>/<name>-git.txt and <out>/<name>-sha256.txt (name defaults to the repo folder name).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { readArguments } from "./browser.mjs";

const options = readArguments(process.argv.slice(2));
if (!options.repo || !options.out) { console.error("usage: --repo <path> --out <folder> [--name prefix]"); process.exit(2); }
const repo = resolve(String(options.repo)); // "--repo ." must not name the files ".-git.txt"
const name = String(options.name ?? basename(repo));
const git = (args) => execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const branch = git(["branch", "--show-current"]).trim();
const head = git(["rev-parse", "HEAD"]).trim();
const status = git(["status", "--porcelain=v1"]);
const gitText = [branch, head, status].join("\n").replace(/\r\n/g, "\n").trimEnd();
const files = git(["ls-files", "-z"]).split("\0").filter(Boolean);
const lines = files.map((file) => {
  const path = join(repo, file);
  // A submodule (gitlink) is a folder, not a file: record it instead of crashing on it.
  const hash = statSync(path, { throwIfNoEntry: false })?.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "missing-or-folder";
  return `${hash}  ${file}`;
});
mkdirSync(String(options.out), { recursive: true });
for (const suffix of ["git.txt", "sha256.txt"]) {
  const file = join(String(options.out), `${name}-${suffix}`);
  if (existsSync(file)) copyFileSync(file, `${file}.before`);
}
writeFileSync(join(String(options.out), `${name}-git.txt`), gitText + "\n");
writeFileSync(join(String(options.out), `${name}-sha256.txt`), lines.join("\n") + "\n");
console.log(`baseline: ${branch} ${head.slice(0, 8)} status=${JSON.stringify(status.trim())} files=${files.length} → ${options.out}`);

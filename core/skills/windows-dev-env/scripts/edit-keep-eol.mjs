// Find-and-replace in a text file that keeps the file's line endings (CRLF or LF) and its BOM.
// Usage: node edit-keep-eol.mjs --file <path> (--find "<text>" | --find-file <f>) (--replace "<text>" | --replace-file <f>) [--all]
// Texts are matched with LF line endings, so multi-line finds work on CRLF files. Without --all the find text must
// occur exactly once (a safety net against editing the wrong place). Refuses files with mixed line endings or that are
// not UTF-8 (a legal U+FFFD is fine); the write goes through a temp file and a rename. Non-ASCII text (Greek etc.):
// put it in --find-file/--replace-file (UTF-8, written with the file-write tool) instead of the command line,
// where the shell's code page can mangle it.
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

function readArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index].replace(/^--/, "");
    if (key === "all") { options.all = true; continue; }
    options[key] = argv[++index];
  }
  return options;
}

const toLf = (text) => text.replace(/\r\n/g, "\n");
const options = readArguments(process.argv.slice(2));
const find = options["find-file"] ? readFileSync(options["find-file"], "utf8") : options.find;
const replace = options["replace-file"] ? readFileSync(options["replace-file"], "utf8") : options.replace;
if (!options.file || find === undefined || replace === undefined) { console.error("usage: --file <path> --find <text> --replace <text> [--all]"); process.exit(2); }

// Not UTF-8 (e.g. Windows-1253 Greek): writing it back would turn every unreadable byte into U+FFFD. A file that
// legitimately holds U+FFFD is valid UTF-8 and is edited. ignoreBOM keeps the BOM character in the text.
let original;
try { original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(options.file)); } catch { console.error("file is not valid UTF-8; not editing it"); process.exit(1); }
const hasBom = original.startsWith("\uFEFF");
const body = hasBom ? original.slice(1) : original;
const crlfCount = (body.match(/\r\n/g) || []).length;
const lfOnlyCount = (body.match(/(?<!\r)\n/g) || []).length;
// A file with both endings would be rewritten whole in one style — the very diff this script exists to avoid.
if (crlfCount && lfOnlyCount) { console.error(`mixed line endings (${crlfCount} CRLF, ${lfOnlyCount} LF); edit it with the file-edit tool`); process.exit(1); }
const usesCrlf = crlfCount > 0;
const text = toLf(body);
const needle = toLf(find);
const occurrences = needle ? text.split(needle).length - 1 : 0;
if (occurrences === 0) { console.error("find text not found"); process.exit(1); }
if (occurrences > 1 && !options.all) { console.error(`find text occurs ${occurrences} times; add --all or make it unique`); process.exit(1); }
const changed = options.all ? text.split(needle).join(toLf(replace)) : text.replace(needle, () => toLf(replace));
const restored = usesCrlf ? changed.replace(/\n/g, "\r\n") : changed;
// Written to a temp file in the same folder, then renamed over the original: a crash or a full disk never leaves a truncated file.
const temporary = join(dirname(options.file), `.${basename(options.file)}.edit-${process.pid}.tmp`);
try {
  writeFileSync(temporary, (hasBom ? "\uFEFF" : "") + restored, { mode: statSync(options.file).mode });
  renameSync(temporary, options.file);
} catch (error) {
  rmSync(temporary, { force: true });
  console.error(`could not write ${options.file}: ${error.message}; the file is unchanged`);
  process.exit(1);
}
console.log(`replaced ${options.all ? occurrences : 1} occurrence(s); line endings ${usesCrlf ? "CRLF" : "LF"} kept${hasBom ? ", BOM kept" : ""}`);

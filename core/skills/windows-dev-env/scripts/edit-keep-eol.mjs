// Find-and-replace in a text file that keeps the file's line endings (CRLF or LF) and its BOM.
// Usage: node edit-keep-eol.mjs --file <path> (--find "<text>" | --find-file <f>) (--replace "<text>" | --replace-file <f>) [--all]
// Texts are matched with LF line endings, so multi-line finds work on CRLF files. Without --all the find text must
// occur exactly once (a safety net against editing the wrong place). Refuses files with mixed line endings or that are
// not UTF-8. Non-ASCII text (Greek etc.): put it in --find-file/--replace-file (UTF-8, written with the file-write tool)
// instead of the command line, where the shell's code page can mangle it.
import { readFileSync, writeFileSync } from "node:fs";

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

const original = readFileSync(options.file, "utf8");
// Not UTF-8 (e.g. Windows-1253 Greek): writing it back would turn every unreadable byte into U+FFFD.
if (original.includes("\uFFFD")) { console.error("file is not valid UTF-8 (or already contains U+FFFD); not editing it"); process.exit(1); }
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
writeFileSync(options.file, (hasBom ? "\uFEFF" : "") + restored);
console.log(`replaced ${options.all ? occurrences : 1} occurrence(s); line endings ${usesCrlf ? "CRLF" : "LF"} kept${hasBom ? ", BOM kept" : ""}`);

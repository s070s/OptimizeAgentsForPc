// The pure comparison of two page snapshots (live and local) made by page-compare.mjs: no browser needed.
// Text and attributes are compared as ordered sequences, so a moved, repeated or dropped line counts as a difference;
// a visible element without a partner on the other side counts as a difference; the layout box has x, y and width.
import { createHash } from "node:crypto";

const loaded = (status) => status >= 200 && status < 400;
const HASH_LENGTH = 8;
const MAX_TABLE_CELLS = 4000 * 4000;

// A file-name part for a page path. The short hash of the full path keeps "/a-b" and "/a/b" (same letters once the
// symbols are replaced) in different cache and screenshot files.
export function safeName(path) {
  const readable = path.replace(/[^a-z0-9]+/gi, "_") || "root";
  const hash = createHash("sha256").update(path).digest("hex").slice(0, HASH_LENGTH);
  return `${readable}-${hash}`;
}

// Elements of each list that are not part of the longest common subsequence (in order). Equal heads and tails are
// trimmed first, so a long page that barely changed stays cheap.
export function sequenceDiff(before, after) {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const left = before.slice(head, before.length - tail);
  const right = after.slice(head, after.length - tail);
  // The table needs left × right cells (14,000 lines each = 843 MB): past the cap both middles count as different.
  if (left.length * right.length > MAX_TABLE_CELLS) return { onlyBefore: left, onlyAfter: right };
  const table = Array.from({ length: left.length + 1 }, () => new Uint32Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--) {
    table[i][j] = left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const onlyBefore = []; const onlyAfter = [];
  let i = 0; let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { i++; j++; } else if (table[i + 1][j] >= table[i][j + 1]) onlyBefore.push(left[i++]); else onlyAfter.push(right[j++]);
  }
  onlyBefore.push(...left.slice(i)); onlyAfter.push(...right.slice(j));
  return { onlyBefore, onlyAfter };
}

function indexRows(rows) {
  const map = new Map(); const counts = new Map();
  for (const row of rows) { const count = counts.get(row.key) || 0; counts.set(row.key, count + 1); map.set(`${row.key}#${count}`, row); }
  return map;
}

function styleSets(rows) {
  const sets = {};
  for (const row of rows) if (row.visible) for (const [name, value] of Object.entries(row.props)) {
    if (name === "bgimg") continue;
    const group = /^b[TRBL]$/.test(name) ? "border" : name;
    (sets[group] ??= new Set()).add(value);
  }
  return sets;
}

export function compare(path, width, before, after, { layout = true } = {}) {
  const result = { path, width, status: before.status === after.status ? "same" : [before.status, after.status], title: before.title === after.title ? "same" : [before.title, after.title] };
  result.loaded = loaded(before.status) && loaded(after.status);
  const text = sequenceDiff(before.lines, after.lines);
  result.textOnlyLive = text.onlyBefore; result.textOnlyLocal = text.onlyAfter;
  const attributes = sequenceDiff(before.attributes, after.attributes);
  result.attrOnlyLive = attributes.onlyBefore; result.attrOnlyLocal = attributes.onlyAfter;
  result.background = before.bodyBg === after.bodyBg && before.htmlBg === after.htmlBg ? "same" : [before.bodyBg, after.bodyBg, before.htmlBg, after.htmlBg];
  result.variableDiffs = [];
  for (const name of new Set([...Object.keys(before.rootVariables), ...Object.keys(after.rootVariables)])) if (before.rootVariables[name] !== after.rootVariables[name]) result.variableDiffs.push(`${name}: ${before.rootVariables[name]} -> ${after.rootVariables[name]}`);
  const beforeRows = indexRows(before.rows); const afterRows = indexRows(after.rows);
  result.styleDiffs = []; result.layoutDiffs = []; let unmatchedLive = 0; let unmatchedLocal = 0;
  if (layout && before.height !== after.height) result.layoutDiffs.push(`page height ${before.height} -> ${after.height}`);
  for (const [key, row] of beforeRows) {
    const other = afterRows.get(key);
    if (!other) { if (row.visible) unmatchedLive++; continue; }
    if (!(row.visible || other.visible)) continue;
    if (row.visible !== other.visible) result.styleDiffs.push(`${key} [visible] ${row.visible} -> ${other.visible}`);
    for (const name of new Set([...Object.keys(row.props), ...Object.keys(other.props)])) {
      if (row.props[name] !== other.props[name]) result.styleDiffs.push(`${key} [${name}] ${row.props[name]} -> ${other.props[name]}`);
    }
    if (layout && row.box !== other.box) result.layoutDiffs.push(`${key} ${row.box} -> ${other.box}`);
  }
  for (const [key, row] of afterRows) if (row.visible && !beforeRows.has(key)) unmatchedLocal++;
  result.unmatchedLiveVisible = unmatchedLive; // visible elements without a partner on the other side: each is a difference
  result.unmatchedLocalVisible = unmatchedLocal;
  const beforeSets = styleSets(before.rows); const afterSets = styleSets(after.rows);
  result.styleSetDiff = {};
  for (const name of new Set([...Object.keys(beforeSets), ...Object.keys(afterSets)])) {
    const a = beforeSets[name] ?? new Set(); const b = afterSets[name] ?? new Set();
    const onlyLive = [...a].filter((value) => !b.has(value)); const onlyLocal = [...b].filter((value) => !a.has(value));
    if (onlyLive.length || onlyLocal.length) result.styleSetDiff[name] = { onlyLive, onlyLocal };
  }
  result.identical = result.loaded && result.status === "same" && result.title === "same" && result.background === "same" && !result.textOnlyLive.length && !result.textOnlyLocal.length && !result.attrOnlyLive.length && !result.attrOnlyLocal.length && !result.variableDiffs.length && !result.styleDiffs.length && !result.layoutDiffs.length && !unmatchedLive && !unmatchedLocal && !Object.keys(result.styleSetDiff).length;
  return result;
}

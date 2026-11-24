"""Group fix items into batches whose files are disjoint, in severity order, respecting waits.

usage: python -I -X utf8 batch_plan.py items.json [--size 3] [--md]
items.json: [{"id": "F01", "sev": "C|H|M|L", "files": ["a.gd", "b.gd"], "waits": ["F03"], "last": false}, ...]
  waits = items that must MERGE before this one starts (same file edited earlier, or a design dependency);
  last  = true for items that touch everything (allowlists, docs/count truth): they go in the final batches.
Rules (greedy, deterministic):
  * order by severity C<H<M<L, then input order; 'last' items start only after every ordinary batch;
  * an item joins the earliest batch after all its waits' batches whose files it does not overlap and that is not full;
  * items sharing a file therefore land in successive batches = the hot-spot chain is serialized automatically.
Prints each batch, then the serialized chains per hot file (files used by >= 3 items).
Bad input (unreadable or invalid JSON, a missing or duplicate id, a severity outside C/H/M/L, a wait on an unknown
item or on a 'last' item) prints one line to stderr and exits 2.
"""
import argparse
import json
import sys

SEV = {"C": 0, "H": 1, "M": 2, "L": 3}


def bad_input(message):
    print(f"batch_plan: {message}", file=sys.stderr)
    sys.exit(2)


def load_items(path):
    try:
        with open(path, encoding="utf-8") as handle:
            items = json.load(handle)
    except (OSError, ValueError) as error:
        bad_input(f"cannot read {path} as JSON: {error}")
    if not isinstance(items, list) or not all(isinstance(it, dict) for it in items):
        bad_input(f"{path} must hold a JSON list of item objects")
    seen = set()
    for it in items:
        if not it.get("id"):
            bad_input("an item has no id")
        if not isinstance(it["id"], str):
            bad_input(f"an item id must be a string, not {it['id']!r}")
        for field in ("waits", "files"):
            value = it.get(field, [])
            if not isinstance(value, list) or not all(isinstance(entry, str) for entry in value):
                bad_input(f"{it['id']} has {field} {value!r}; use a list of strings")
        if it["id"] in seen:
            bad_input(f"duplicate id {it['id']}")
        seen.add(it["id"])
        if it.get("sev") not in SEV:
            bad_input(f"{it['id']} has sev {it.get('sev')!r}; use C, H, M or L")
    by_id = {it["id"]: it for it in items}
    for it in items:
        for w in it.get("waits", []):
            if w not in by_id:
                bad_input(f"{it['id']} waits on unknown item {w}")
            if by_id[w].get("last") and not it.get("last"):
                bad_input(f"{it['id']} waits on {w}, which is a 'last' item: last items start after every ordinary batch")
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("items")
    ap.add_argument("--size", type=int, default=3)
    ap.add_argument("--md", action="store_true")
    a = ap.parse_args()
    items = load_items(a.items)
    order = sorted(range(len(items)), key=lambda i: (bool(items[i].get("last")), SEV[items[i]["sev"]], i))
    batches, where = [], {}
    tail_start = 0
    for phase in (False, True):  # ordinary items first, then the 'last' ones after every ordinary batch
        pending = [items[i] for i in order if bool(items[i].get("last")) == phase]
        tail_start = len(batches)
        guard = 0
        while pending:
            guard += 1
            if guard > 10000:
                sys.exit("cycle in waits: " + ", ".join(p["id"] for p in pending))
            progressed = False
            for it in list(pending):
                if any(w not in where for w in it.get("waits", [])):
                    continue
                floor = tail_start if it.get("last") else 0
                start = max([where[w] + 1 for w in it.get("waits", [])] + [floor])
                files = set(it.get("files", []))
                b = start
                while True:
                    if b == len(batches):
                        batches.append({"items": [], "files": set()})
                    if len(batches[b]["items"]) < a.size and not (files & batches[b]["files"]):
                        break
                    b += 1
                batches[b]["items"].append(it)
                batches[b]["files"] |= files
                where[it["id"]] = b
                pending.remove(it)
                progressed = True
            if not progressed:
                sys.exit("cycle in waits: " + ", ".join(p["id"] for p in pending))
    for n, b in enumerate(batches, 1):
        line = ", ".join(f"{it['id']}({it['sev']})" for it in b["items"])
        print(f"| B{n} | {line} |" if a.md else f"B{n}: {line}")
    use = {}
    for it in items:
        for f in it.get("files", []):
            use.setdefault(f, []).append(it["id"])
    chains = {f: sorted(v, key=lambda i: where[i]) for f, v in use.items() if len(v) >= 3}
    if chains:
        print("\nSerialized hot-file chains:")
        for f, v in sorted(chains.items(), key=lambda kv: -len(kv[1])):
            print(f"  {f}: " + " > ".join(v))


if __name__ == "__main__":
    main()

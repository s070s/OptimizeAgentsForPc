---
name: measure
description: "Size and language stats with tokei, benchmarks with hyperfine. Use for repo sizing and for every performance claim."
---

  - Measure: `tokei` (`-s lines`, `-o json | jq -c .Total`, `-e <dir>`) for size/language stats, never `wc`/`cloc`; `hyperfine -N -w 3 -r 10 '<cmd a>' '<cmd b>' --export-markdown <temp>/bench.md` for every performance claim (before/after); heavy job.

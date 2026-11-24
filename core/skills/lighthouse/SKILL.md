---
name: lighthouse
description: "Run Lighthouse on a built or preview URL and read the scores with jq. Use only when asked or for a page-performance task."
---

- Lighthouse only when I ask or the task is page performance, on a built/preview URL (dev servers score falsely low), heavy job with the same `TEMP`/`TMP` override inside the job (heavy slots: `rules/machine.md`): `node {{agents:config-dir}}/scripts/heavy.mjs -- env TEMP="<temp>/browser-profiles" TMP="<temp>/browser-profiles" npx -y lighthouse@13.6.0 <url> --quiet --chrome-flags="--headless=new" --output json --output-path <temp>/lh.json --only-categories=performance,accessibility,best-practices,seo`; read `jq -c '.categories|map_values(.score)'` and `jq -r '.audits|to_entries[]|select(.value.score!=null and .value.score<0.9)|"\(.key)\t\(.value.score)"'`; target ≥0.9 each, report every drop.

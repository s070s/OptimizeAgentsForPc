---
name: jq-yq
description: "Query and edit JSON with jq and YAML, TOML, XML, CSV with yq. Use whenever structured data is read or changed."
---

  - JSON: `jq` (`-r`, `-c`, `-e` to assert, `keys`/`length`/`.[:3]` to sample), never regex; pwsh: single-quote filters.
  - YAML/TOML/XML/CSV: `yq` (mikefarah; jq-like, not jq): `yq '.a.b' f.yaml`, `-p toml`/`-p xml` input, `-o json` → pipe to jq, `yq ea` multi-doc; edit in place `yq -i '.key = "v"' f.yaml` (keeps comments; check `git diff` for quote/line-ending churn); never regex or hand-edits on structured files.

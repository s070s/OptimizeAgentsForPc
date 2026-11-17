---
name: re-triage
description: "RE: identify a file or app: format, packer, framework, engine."
---

# Reverse engineering: triage

Scope, guardrails and evidence rules: skill `re-start`. Scripts are standard-library Python; run each as `uv run --no-project python -I <script> ...` and save the output under `<temp>/re/<target>/`.

Scripts (in `{{agents:skills-dir}}/re-triage/scripts/`):
| Script | Use |
|---|---|
| `check_tools.py [--task <group>] [--json]` | which tools are installed; groups: triage, native, debug, android, ios, dotnet, java, js, wasm, dynamic, network, firmware, emulation, diffing |
| `triage.py <path> [--json]` | file type by magic bytes and headers, hashes, entropy, packer and installer hints, framework fingerprints, longest strings; a folder is scanned file by file |
| `app_inspect.py <path> [--json]` | platform metadata of an app bundle, APK/IPA, PE or game folder: manifests, permissions, engine and version |
| `extract_endpoints.py <folder or file> [--json]` | URLs, hosts, API paths and crypto use in decompiled or extracted sources; secret-shaped strings and secrets inside URLs are masked |

Steps:
1. Record the target's hash and size in `STATE.md` (from `triage.py`).
2. Run `check_tools.py` once per PC; install a missing tool from `re-start/tools.md` only after asking.
3. Run `triage.py`, then `app_inspect.py` for apps and game folders. Write each result as a finding with label `read`.
4. Packed, encrypted or obfuscated content: record it as a finding and route on what can be read; do not unpack protection schemes.
5. Route with the table in `re-start`.

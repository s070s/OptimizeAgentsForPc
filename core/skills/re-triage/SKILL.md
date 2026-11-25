---
name: re-triage
description: "RE: identify a file or app: format, packer, framework, engine."
---

# Reverse engineering: triage

Scope, guardrails and evidence rules: skill `re-start`. Scripts are standard-library Python; run each as `uv run --no-project python -I <script> ...` and save the output under `<temp>/re/<target>/`.

Scripts (in `{{agents:skills-dir}}/re-triage/scripts/`):
| Script | Use |
|---|---|
| `check_tools.py [--task <group>] [--json] [--all]` | which tools are installed (macOS/Linux-only tools are listed on Windows only with `--all`); groups: triage, native, debug, android, ios, dotnet, java, js, wasm, dynamic, network, firmware, game, emulation, diffing |
| `triage.py <path> [--json]` | file type by magic bytes and headers, hashes, entropy, packer and installer hints, framework fingerprints, longest strings; a folder is scanned file by file |
| `app_inspect.py <path> [--json]` | platform metadata of an app bundle, APK/IPA, PE or game folder: manifests, permissions, engine and version; exit 1 when the report holds an `error`; a folder of executables names the exe it chose and lists up to two others |
| `extract_endpoints.py <folder or file> [--json]` | URLs, hosts, API paths and crypto use in decompiled or extracted sources; secret-shaped strings and secrets inside URLs are masked; a binary file is read as printable strings only (`file@0xOFFSET`) |

Steps:
1. Record the target's hash and size in `STATE.md` (from `triage.py`).
2. Run `check_tools.py` once per PC; install a missing tool from `re-start/tools.md` only after asking.
3. Run `triage.py`, then `app_inspect.py` for apps and game folders. Write each result as a finding with label `read`. For a folder, also run `triage.py` on its largest executable: the folder scan only says `native-pe`, and the `.NET single-file bundle` fingerprint appears only in the per-file run. For a .NET single-file bundle, `app_inspect.py` prints `dotnet: False` and the version info of the bundled runtime (for example `mscordaccore.dll`), not of the app: trust the `triage.py` fingerprint and take the app's name and version from the file name, the changelog or the managed entries (`re-managed`).
   Zip archives: when `7z` is missing, extract with `pwsh -NoProfile -NonInteractive -Command 'Expand-Archive -Path <zip> -DestinationPath <out>'` into a fresh folder under `<temp>/re/`.
4. Packed, encrypted or obfuscated content: record it as a finding and route on what can be read; do not unpack protection schemes.
5. Route with the table in `re-start`.

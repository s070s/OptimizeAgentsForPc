---
name: re-dynamic
description: "RE: observe a target at runtime, sandboxed only."
---

# Reverse engineering: runtime observation

Scope, guardrails and evidence rules: skill `re-start`.

## Sandbox first
- Run an unknown or untrusted target only in Windows Sandbox (Pro/Enterprise) or a VM with no shared folders and no host credentials; check Windows Sandbox with `Get-WindowsOptionalFeature -Online -FeatureName Containers-DisposableClientVM` (absent on Windows Home); neither available: stop and ask.
- Install the mitmproxy certificate only inside that sandbox or VM.
- Ask before every first run of a target; say what will run and where.
- The owner's own app in development may run on the PC as usual.

## Observe
| Question | Tool |
|---|---|
| which files, registry keys, processes | Process Monitor (Sysinternals) with a filter on the target's process |
| what a function receives and returns | a debugger (x64dbg on Windows) with breakpoints from `re-native`, or `frida-trace -i <function> <process>` |
| network traffic of the target | mitmproxy (HTTP/S, with the target pointed at the proxy) or Wireshark/tshark |
| UI and outputs | screenshots and saved outputs per scenario |

Steps:
1. Write the scenario first (input, action, expected question) in `STATE.md`.
2. Record each run: tool, command, capture file under `<temp>/re/<target>/`, what was seen. Findings get the label `observed` or `measured`.
3. Captures may hold credentials or personal data: keep them out of the repo, mask secrets in findings, delete captures when the target is done.
4. A runtime result that contradicts a static finding wins; update the static finding and say why.

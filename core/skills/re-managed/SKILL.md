---
name: re-managed
description: "RE: .NET, Java/Android, iOS, JS/Electron/WASM, web APIs, protocols."
---

# Reverse engineering: managed code, web and protocols

Scope, guardrails and evidence rules: skill `re-start`. Decompiled output goes to `<temp>/re/<target>/src/`; read it with `rg` and single files.

| Target | Tool | Command |
|---|---|---|
| .NET assembly | ILSpy command line | `ilspycmd -p -o <out> <assembly>` (toolkit: mise `dotnet:ilspycmd`; by hand: `dotnet tool install -g ilspycmd`) |
| Java JAR, Android APK | jadx | `jadx -d <out> <file>` |
| Android resources and manifest | apktool | `java -jar <apktool.jar> d <apk> -o <out>` (bare jar, by hand: `re-start/tools.md`) |
| Electron app | asar unpack | `npx --yes @electron/asar extract <app.asar> <out>` (ask before the first `npx` download) |
| JavaScript bundle | source maps, prettier | read `*.map` first, then `npx --yes prettier <file> > <out>` (ask before the first `npx` download) |
| WASM | WABT | `wasm2wat <file> -o <out>.wat` |
| iOS app | `app_inspect.py`, `re-native` | unzip the IPA, run `app_inspect.py`, read the Mach-O with `re-native`; only the developer's own unencrypted build |
| Web API, own app's traffic | mitmproxy, browser dev tools HAR | capture in `re-dynamic` |
| Network protocol | Wireshark, mitmproxy | capture in `re-dynamic`; one message table with framing, fields and sequence, using the `re-game` format method |

.NET notes (measured on a self-contained single-file WPF app, ilspycmd 11.2.0.10050):
- The by-hand route `dotnet tool install -g ilspycmd` installs `ilspycmd.cmd` in `~/.dotnet/tools` (the measured route; the mise route is unmeasured, check `mise which ilspycmd`); Git Bash does not find a `.cmd`: run it as `pwsh -NoProfile -NonInteractive -Command 'ilspycmd ...'` with Windows paths in the arguments.
- A single-file bundle needs `--bundle-entry <name>`: run `ilspycmd -l c <exe>` once without it, it exits 1 and prints the managed entries (the app's own assemblies are the ones that are not `System.*`, `Microsoft.*` or a known library). Then `ilspycmd --bundle-entry <Name.dll> -p -o <out> <exe>`, one call per own assembly (a 27k-line library took seconds).
- Decompiled code has no comments or doc text: the reason behind a rule is `inferred` unless a string or caller confirms it.
- To get the original's behaviour for `re-verify`, write a small console project that references the original assembly (a standalone `.dll` or a build output) and prints the result of one method per command line; build it into `<temp>/re/<target>/oracle/`. An assembly that exists only inside a bundle cannot be extracted by `ilspycmd`: no step is verified for that case (building the decompiled project is untested).

Steps:
1. Decompile, then run `extract_endpoints.py <out>` (skill `re-triage`) for URLs, API paths and crypto use.
2. Map the feature surface: entry points, UI screens or routes, data models (classes, JSON shapes, database schema), settings and file formats. One finding each, with label and source file.
3. APIs: record each call as method, path, request and response shape, auth type (never the secret value), errors seen. Prefer the app's own schema files (OpenAPI, protobuf, GraphQL) when they ship with it.
4. Obfuscated names: keep a rename table like `re-native` and mark meanings `inferred` until a caller or string confirms them.

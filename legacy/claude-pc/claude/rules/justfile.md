---
paths:
  - "**/justfile"
  - "**/Justfile"
  - "**/.justfile"
  - "**/*.just"
---

- new justfile: `set windows-shell := ["pwsh", "-NoLogo", "-NoProfile", "-Command"]` and `set shell := ["bash", "-cu"]`.

---
name: rules-justfile
description: "Use before creating or editing a justfile (justfile, Justfile, .justfile, *.just). Shell settings a new justfile starts with."
---

- new justfile: `set windows-shell := ["pwsh", "-NoLogo", "-NoProfile", "-Command"]` and `set shell := ["bash", "-cu"]`.

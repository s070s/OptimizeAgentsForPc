---
name: terminator-desktop
description: "Live-check a Windows desktop app through the terminator MCP (UI Automation). Use only for a desktop app this session built or when asked."
---

Input pacing → skill automation-pacing: read it before the first UI action.
  - Desktop (terminator MCP, Windows UI Automation): only to live-check a desktop app this session built/started, or when I ask; announce and get my OK before the first action of a session (I release mouse/keyboard); drive by accessibility tree/selectors (`get_window_tree`), screenshots only when the tree lacks it; act only inside the target window; never type into other windows, enter credentials, read the clipboard, press global shortcuts or elevate; close what you opened.

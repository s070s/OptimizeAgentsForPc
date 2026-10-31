---
name: licensed-asset-sourcing
description: Use when replacing placeholder art, audio, fonts, icons, textures, models or photos with third-party assets; when choosing free, CC0, public-domain or open-licensed assets; when downloading packs from itch.io, Kenney, OpenGameArt, Freesound, Quaternius, Poly Haven, ambientCG, Google Drive folders or similar; or when building an asset manifest, license record or credits list - for games and websites alike. Not for creating original art, and not for auditing code-library (npm/pip) licenses.
---

# Licensed asset sourcing

Wrong licenses are expensive to undo once assets ship, and download sites are hostile to automation. The method: **inventory -> candidates with license verified on the source's own page -> one batched approval -> download (or a link list for login-gated sources) into a staging folder outside the repo -> import plan -> manifest with a guard test -> replace placeholders only after the replacement is verified.**

**Adapter:** `adapters/<project>.md` holds the license policy, technical standards (formats, sizes, rig), staging folder, target folder and manifest location. Without one, ask the user for the license policy once (recommend CC0 / public domain only) and propose the rest. A `.claude/project-profile.md` found by walking up from the working directory (the profile used by parallel-helpers / gated-ship; it may sit above the repo, at the workspace root), when present, is a second source for the same facts: read it before asking.

## Hard rules

- **License verified on the source's own page**, quoted, with the URL and date. Third-party blogs, aggregators and AI summaries lose to the source page (a guide's license claim was contradicted by the author's FAQ). No license stated = excluded. Keep an explicit **exclusion list** with reasons (CC-BY when policy is CC0, "no resale" readmes, items derived from others' recordings, unclear provenance).
- Re-check the license on the **day of download**: licenses change.
- **Batch the download request**: one message with a table of name, source URL, license and where it is stated, approximate size, use. Download nothing before the user's yes. Items that are "informally" free get their own line and their own yes.
- **Never register, sign in or type credentials.** Login-gated sources (Freesound originals, Adobe/Mixamo) go to the user as a link list; the user signs in themselves. If the user pastes a password into chat, do not use it, and tell them to change it.
- **Never open native OS dialogs** (Save As, file pickers) or run downloaded executables; never start a download that opens one without telling the user they will need to click Save.
- Downloads land in a **staging folder outside the repo**, one fresh subfolder per source; archives are untrusted data (extract into their own empty folder, never run anything from them).
- Never delete a placeholder until its replacement is imported, referenced and the build/tests are green.

## Steps

1. **Inventory** every placeholder by category with counts and where it lives (`| Category | Count | Where (replace target) | Task |`). Include audio, fonts, icons and UI textures, not only meshes.
2. **Candidates** (`| Pack | Page where license is stated | License text seen | Fit | Notes |`): prefer one family per category (one skeleton/rig family, one texture resolution, one icon set) so imports stay uniform.
3. **Request** the batch (template in `references/recipes.md`); log the approval verbatim in the ledger.
4. **Download** with the source's recipe (`references/recipes.md`: direct files, itch.io "name your own price", public Google Drive folders, Freesound via the user). Verify each file: size plausible, not an HTML interstitial (`grep -il "<html" -r <dir>`), archive lists cleanly. Record failures and route them to the user's list.
5. **Import plan**: per asset, target folder, import settings (adapter standards), what it replaces, which tests/scenes/pages to re-check.
6. **Manifest** row per imported asset: original placeholder, replacement file, source URL, license + where stated + date checked, type, technical facts (resolution, polycount, rig, duration, sample rate, channels, loop points). Add a **guard test** that fails when an asset under the target folder has no manifest row (and, for CC0-only projects, when a row's license is not CC0).
7. **Replace references** safely, run the gates, then remove placeholders. Report: replaced, kept as placeholder (with reason), excluded (with reason).

## Common mistakes

| Mistake | Fix |
|---|---|
| Trusting a blog's "CC0" | quote the source page, with date |
| One approval per file, or none | one batched table, explicit yes |
| Signing in "to save time" | link list; the user signs in |
| Files that are HTML error pages | grep for `<html`, check sizes |
| Format the engine can't import (FLAC/AIFF in Godot) | check importable formats before downloading; convert or pick another file |
| Assets without provenance | manifest row + guard test |

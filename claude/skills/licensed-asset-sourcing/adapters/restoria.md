# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Policy (confirm per site with the Owner): CC0 / public-domain images, icons and illustrations; fonts under SIL OFL 1.1 (self-hosted via `scripts/generate-fonts.mjs`); icon sets with explicit code-style licenses (MIT/ISC) keep their license text; never "editorial use only" or stock with unclear model releases. Client-supplied photos: record the client as source and the date rights were confirmed.
- Font choice by look: web-quality-audit's font-match; client colour/content changes need the Owner's field-by-field OK (client-content-guard).
- Standards: AVIF/WebP + JPEG fallback via `scripts/optimize-media.mjs`, dimensions via `ensure-generated-media-dimensions.mjs`, icons via `materialize-icons.mjs`; Greek glyph coverage mandatory for fonts (including uppercase without accents for the letter-case switch).
- Folders: staging `<workspace>\incoming\<site>\` (outside the repos); target the site's media folder.
- Manifest: `docs/ASSETS.md` (asset, source URL, license, date checked, used on) + a test that every media file has a row.
- Personal data: photos of people or patients need the client's written consent noted in the manifest.

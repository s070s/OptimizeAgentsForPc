# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Domains: editor app (`src/app/(control-plane)/restoria/*`: intake, provisioning, publish, lib), site templates and themes, content model (`content/`, `data/`), build pipeline (`scripts/*.mjs`, prebuild/postbuild audits), workers (`workers/token-broker`), deploy (Cloudflare).
- Cross-cutting lenses: tests/CI health, accessibility and contrast (Owner targets AAA 7:1 body text; web-quality-audit skill), Greek localization and letter case, SEO/headings/routes, bundle budget, security/secrets (profile "Forbidden"; `docs/ACCESS-MODEL.md`), docs drift, client rules (profile "Client rules").
- Baseline: the profile's check chain + e2e `--runs 2` (no `npm ci`); live-site lenses read-only (visual-safe-deploy compare, web-quality-audit scans), never forms or `/api/forms/*`.
- Registry: `plans/<n>-audit-<date>/PLAN.md` with the same row format; fix items become plan items on `feat/p<plan>-<id>` branches.
- Exploit equivalent for a CMS: actions that publish, bill or send mail repeatedly (idempotency), and content that bypasses review.

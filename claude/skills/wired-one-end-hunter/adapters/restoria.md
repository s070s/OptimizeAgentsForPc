# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Channels that go one-ended in a CMS + static site:
  - **content fields** in `content/*.json` / the CMS schema that no component renders, and fields components read that the editor never writes (`undefined` renders as empty silently);
  - **editor controls** whose value no build step consumes (`npm run lint:editor-labels` covers labels only);
  - **routes/pages** built but unreachable (`npm run audit-routes`), links to pages pruned by `prune-disabled-pages`;
  - **env vars / settings** read in code but absent from `README.md`'s env table and CI, or set but never read;
  - **events**: `pair_scan.py --preset js-events --src "src/**/*.ts*" --tests "**/*.test.ts"`;
  - **scripts** in `package.json` nothing calls.
- Real-producer test: build on a fixture `content.json` with the field set and assert on the emitted HTML in `out/`, not on the component in isolation. Build only in a worktree with copied node_modules (profile), never in a checkout whose dev server runs.
- Extend the existing build-time audits (`check-dropped-keys`, `audit-routes`, `audit-headings`, `audit-content`) rather than duplicating them.
- Never test a live form end (profile "Forbidden").

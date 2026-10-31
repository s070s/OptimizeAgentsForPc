# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Test commands and the e2e entry: profile "Checks"; verdict: `gate-and-ci-verdict/adapters/restoria.md`. Set `TEMP`/`TMP` per the profile (antivirus on `%TEMP%` slows and destabilises runs).
- Known CI flake: profile "CI" (`@vercel/turbopack-next/internal/font`, Google Fonts fetch): rerun the failed jobs once (`gh run rerun <id> --failed`); a second failure is real. Any NEW recurring flake is triaged with this skill and then added to the profile's list.
- Load injector: `repeat_run.sh 3 -P 4 -- npx tsx --test <file>` (CPU noise); e2e: `node scripts/e2e-editor.mjs --runs N` under load.
- Typical causes here: tests sharing a temp dir or the `RESTORIA_SECRETS_FILE` path (each test its own `mkdtemp`); real timers (use the node test runner's `mock.timers`); unsorted `fs.readdir` feeding output order (Linux CI differs from NTFS); timezone/locale formatting (pin `TZ` and locale: Greek content); unmocked `fetch`.
- E2E: wait for UI state, never fixed sleeps.
- Proof: `repeat_run.sh 10 -- npx tsx --test <file>`, `repeat_run.sh 3 -P 4 -- ...` with `VERDICT_ERROR_RE='^not ok '`; e2e 10 runs alone (`--runs 10`).

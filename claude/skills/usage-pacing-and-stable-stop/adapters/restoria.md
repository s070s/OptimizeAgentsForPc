# Adapter: Restoria workspace (example web/CMS adapter)

**Source of truth:** `C:\Users\GS\Desktop\Dev\Doc Sites\Restoria CMS and Businesses\.claude\project-profile.md` (read it first; on any conflict the profile wins). This file only maps profile facts onto this skill.

- Same owner and account as CyberJank: the weekly window is shared; the CyberJank adapter's "leftovers only, hard stop at the reset" rule applies unless the Owner says otherwise.
- Push authorization: the profile's "Git policy" standing go (Restoria `main` after the full check chain + e2e `--runs 2`); `dr-karafotias` main = production deploy and needs the Owner's go per content/look change.
- Durations to calibrate on the first two batches (log in the ledger): check chain, e2e (2 runs), CI.
- CI at wrap-up: one `gh run watch <id> --exit-status`, never polling; known flake handling in the profile "CI".
- Machine: same 6-core PC as CyberJank; builds and e2e are CPU-heavy: at most 2 at once, none while CyberJank Godot sweeps run. At most 6 helpers (profile).
- Cleanup list: the profile's "Temp folders to clean"; notes/memory/todos bookkeeping is session-closeout's job.

# Adapter: CyberJank

- Domains (18): MOVE, CMB, GEAR, AIE, LIFE, PRG, WLD, LAY, MIS, NAR, INT, VEH, MOD, APX, NET, UXP, PRS, JRN. Cross-cutting: infra/tooling, tests/CI, data/scenes, docs, perf/memory, save/load + security, build/export.
- Baseline: G1+G2 in a detached gate worktree; a `-d` load sweep of every `.gd` (warnings print only with `-d` and only when a script loads: `load()` each script from a throwaway `extends SceneTree` script under `tests/`); 12 harnesses (back up saves); boots of every `Levels/` scene; live editor via Godot MCP (`get_editor_errors`, `get_output_log`, Node Configuration Warnings on every scene).
- Project audit skills to feed auditors (do not duplicate them): gd-code-review, gd-tech-debt, gd-consistency-check, gd-content-audit, gd-architecture-review, gd-security-audit, gd-test-flakiness, gd-asset-audit, gd-localize, gd-ux-review, gd-perf-profile.
- Registry: `{{agents:config-dir}}/plans/cyberjank-iss-a-registry.md` (+ `cyberjank-iss-a-confirmed.json`, `cyberjank-iss-a-seeds.txt`); next audit = ISSUES-B (fresh auditors, residual zero). IDs `ISS-A-nnn`, fix items `ISS-A-Fnn`.
- Later owners for routing: master-program packages F1-F17, GORE, FND (see master plan section 4 and the reconciliation map).
- Batches: 3 items per batch, disjoint files; hot-spot list in `worktree-item-pipeline/adapters/cyberjank.md`; the wiring-allowlist reconciliation item and the docs/comment-truth item go last (`"last": true`). D48: each W8 batch may run beside one disjoint ISS-A Critical item.
- Precedent 2026-09-24/25: 16 auditors, critic follow-ups and a skeptic per finding, plus a headless runtime baseline, turned the "feature-complete" claim into 48 verified defects (3 C, 45 H) in 13 root-cause clusters (memory `project_cyberjank_critical_high_audit_2026-09-24`).
- Board tasks fold into fix items (record `B-67 -> F11`); dead unreachable classes are deleted unless a design doc or later package names the behaviour (D45).

# Adapter: Mixcraft 10 MCP Bridge (`C:\Users\GS\Desktop\Dev\Mixcraft10MCP`)

- plans_dir: `C:\Users\GS\.claude\plans\` (only `mixcraft10mcp-*` files are ours).
- Live program: `mixcraft10mcp-build.md` (plan) + `mixcraft10mcp-build.ledger.md`.
- Spec: `docs/spec.md` in the repo (normative). Phase 0 results: `docs/phase0-results.md`.
- Repo = GitHub `s070s/mixcraft10-mcp` (private); push straight to `main` (owner D2).
- Item IDs: `P0-Tnn`, `P1-nn`, `P2-nn`, `P3-nn`; requirement IDs FR/NFR/S from the spec. Spec block: `grep -n "^#### <ID> " <plan>`.
- Open-task count: `grep -c "| todo |" docs/phase0-results.md` during Phase 0.
- Decisions D1+ in the plan section 2.
- Timezone: Athens (EEST UTC+3; EET UTC+2 after 2026-10-25).
- Device tests need the owner at the PC (loopMIDI, Mixcraft Preferences, test project): those are "owner-only" steps.

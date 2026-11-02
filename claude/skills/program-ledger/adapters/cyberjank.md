# Adapter: CyberJank (Godot 4.7.2, `<project root>`)

- plans_dir: `~/.claude/plans/` (other projects' plans live there too: only `cyberjank-*` files are ours).
- Live program: `cyberjank-master-program.md` + `cyberjank-master-program.ledger.md`. Older ledgers (`cyberjank-fun-and-cohesion.ledger.md`) carry "SUPERSEDED" and are history; their item blocks remain the spec for their items. F&C plan `cyberjank-fun-and-cohesion.md`: section 2 decisions D1-D23, 3 protocol, 4 waves, 7 item blocks; `cyberjank-extra-tasks.md` (X-01..X-03 verbatim); `cyberjank-observability.md` (X-01 design).
- Program prompt: `~/.claude/plans/cyberjank-master-prompt.txt` (its facts are hypotheses: verify in code), with its binding sources `cyberjank-issues.txt` and `cyberjank-gore.txt` beside it (all three moved here from Desktop\Dev\Cyberjank\Cyberjank Prompts on 2026-10-10); owner extra packages keep their request verbatim there too (e.g. `cyberjank-melee-request.txt`, package MEL) (outside git; the prompt's close-out asks the owner before deleting them). Its step 0.2 cites memories by topic: do not rename the memory files.
- Repo `<project root>` = GitHub `s070s/Cyberjank` (private); push straight to `main`, no PR flow.
- Item IDs: old IDs unchanged; new `<PKG>-<nn>` (FND-04, F08-03, GORE-05), audit rows `ISS-A-nnn`, fix items `ISS-A-Fnn`, owner extras `X-nn`. Spec block: `grep -n "^#### <ID> " <plan>` (also in `cyberjank-iss-a-registry.md`).
- Board: `docs/plan_*.md`; open count = `grep -c '^- \[ \]' docs/plan_*.md` summed; completed lines are DELETED, IDs never renumbered or reused (a gap in an ID run means done; git history is the archive); compare with `docs/plan_00*.md` and `docs/README.md` headers.
- Decisions D1-D23 (F&C plan section 2), D24+ (master plan section 2).
- Timezone: Athens (EEST, UTC+3; EET UTC+2 after 2026-10-25). Transcripts are UTC.
- Memory: `~/.claude/projects/<project-folder-slug>/memory/` (MEMORY.md says: newest ledger RESUME line wins).
- Extra owner phrasings: "Atomic commits (following conventions) per git log" = commit only, match git log style ("push"/"sync" publishes; "check CI" is a separate request); "Scratch off completed tasks" = delete finished board lines ("none" is honest); "Issue / <area> / <symptom>" = playtest bug, sweep the family; "keep it generic" = another session edits the project, no file/line specifics.

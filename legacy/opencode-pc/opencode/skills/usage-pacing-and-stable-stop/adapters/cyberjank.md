# Adapter: CyberJank

- Owner's weekly usage is for their day job. CyberJank spends only leftovers before a weekly reset; nothing of a program runs or spends usage after the reset (owner, 2026-10-07 18:40: "at 05:00 tomorrow you stop so that i can use Claude during the week for work"). Resume only on the owner's word. Read the reset time from `get_usage`, never from memory.
- Gates: master prompt 5.5 (5h <= 40%, weekly +<13/day, weekly < 90%). "Spend freely to reset" window: start nothing new at 5h >= 85%, weekly still < 90%. Owner pacing phrases: "do not show mercy until 11 pm" = spend freely until then, "much more economic" afterwards; "complete before N% of the 5-hour limit" is a gate.
- Durations (2026-10-07, 4 in flight): M item up to 3.2 h, S ~2.25 h, batch of 3 ~2 h; CI full run 45-48 min; ~1 weekly point per merged item.
- Machine: i5-9600K, 6 cores. ~16 concurrent Godot processes = 100% CPU and flakes rise. In flight: 4 items (par_suites P<=3); 6 items at P=2 only when the "Dr-Karafotias site tasks" session is not running (`list_sessions` isRunning) and CPU is calm (PowerShell CPU load). Agents per workflow <= CPUs-2.
- Wrap-up wording (owner, verbatim): "after you finish in a stable state commit merge all on main push check ci for errors address errors push if applicable then cleanup". Push straight to `origin main` (no PR) at stable stops. Cleanup = worktrees, branches, gate worktrees, `/tmp` item logs, scratch files, finished driver documents; never shut the PC down.
- Machine-local edit that stays uncommitted: the Godot MCP Pro hunk in `project.godot`.
- CI watch: `gate-and-ci-verdict/adapters/cyberjank.md`.
- Models: Opus for audits, reviews, designs; Sonnet allowed for purely mechanical data/docs items.
- Timezone: Athens.

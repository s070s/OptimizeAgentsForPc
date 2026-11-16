---
name: optimize-performance
description: "Test, analyze, profile and speed up an app with its stack's tools (.NET, Python, Node/web, Rust, C/C++, Godot, Unity, shells, SQL): baseline, hotspots, one measured change at a time. Use when asked to profile, optimize or find what makes an app slow."
---

Every build, test, profile and benchmark run below is a heavy job: `node ~/.config/opencode/scripts/heavy.mjs -- <cmd>` (it
runs at below-normal priority, so baseline and later runs share the same conditions; keep the PC otherwise idle).
Output and profiles go to `<temp>/perf/`, never into the repo. Servers are the exception: ask the owner to start them in their own terminal (the shell tool cannot keep one running), never a shell, and stop them by PID when done.

1. Plan: `node "$HOME/.config/opencode/skills/optimize-performance/scripts/plan.mjs" <project folder>`. It prints each stack it finds, the tech guides
   to read, the command per role (tests, coverage, analyze, security, cpu, memory, benchmark, load, page) of the first
   tool that is ready, and the missing tools in lists. "install now" → run it (skill fresh-pc-setup, `-DryRun` first).
   "only after the user agrees" (optional tools, project dependencies) → one batched question with the goal questions
   of step 2; never run those lines before a yes. "by hand" → tell the user. The project's own scripts (package.json,
   justfile, mise tasks) come before the printed commands.
2. Goal: what to make faster and how it is measured (a request, a page, a frame, a job, startup). Take it from the
   request; ask only when the request names none. Read the guides' Performance and Errors sections for the stack.
3. Correctness first: tests, analyze and security must pass before any speed work. A failure → skill debug-protocol,
   fixed first; measurements of broken code are worthless.
4. Baseline: release or production build with symbols (the plan's notes say how), representative input and data size,
   warm-up runs, at least 10 measured runs or the tool's own statistics (hyperfine, BenchmarkDotNet, criterion,
   pytest-benchmark, Lighthouse median of 3 or more). Record per metric the command, median, min and max (or the
   tool's confidence interval) in `<temp>/perf/baseline.md`, plus the other metrics the tools report (memory,
   allocations, p95/p99 latency).
5. Profile the goal scenario: cpu first, then memory or allocations when time goes to GC or the heap grows; database
   time with the query plan; pages with the Lighthouse or trace breakdown. A running server is profiled by attaching
   to its PID for a fixed duration (the plan's notes give the form). List the top hotspots by inclusive and self time
   with `path:line`.
6. Change loop, one hypothesis at a time, biggest hotspot first: change → tests pass → measure exactly as in the
   baseline. Keep it only when the new range (min to max, or the confidence interval) does not overlap the baseline's,
   a second measured run confirms it, and no other recorded metric got worse beyond its own range; otherwise revert
   your own change. Apply the guides' rules (algorithm and data structure, I/O and round trips, batching, caching with
   correct invalidation, allocation) before micro-tuning. Never trade correctness, security or a documented behavior
   for speed.
7. Stop when the goal is met, when the top hotspot lies outside the project's code (network, disk, an external
   service, the engine), or after two kept-nothing changes in a row. Name what remains and why.
8. Report: a before/after table per metric (tool, runs, median, range), each kept change by `path:line` with its gain,
   reverted ideas in one line each, and the tools that could not run with the reason.

Rules: measure, never estimate a speedup; compare only runs made the same way; a profile from a debug build or an
attached debugger does not count; load tests only against the user's own local or test servers; query plans that
execute the query (`EXPLAIN ANALYZE`, `SET STATISTICS`, pgbench) only on a local or test copy of the database, with
writes inside a transaction that is rolled back.

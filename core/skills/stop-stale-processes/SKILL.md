---
name: stop-stale-processes
description: "Use when the user asks to stop stale, orphaned or leftover processes of any session (closed or open), each by exact PID, and report what was stopped. Not for a session's own wrap-up (session-closeout)."
---

# Stop stale processes

Agent sessions leave programs running: a closed or crashed session's shells and test runs, the children of a stopped
background task (Windows ends only the outer shell), and background jobs of open sessions that hang. The session
sweep stops only a narrow set at session start and end. This skill clears the rest on request, for every session on
this PC, never by name and never the user's own apps.

The user asking for this skill is what allows stopping processes this session did not start. Without that request,
the usual rule stands: stop only what this session started.

## What counts
The script decides; relay its lines, never widen them.
- **STOP** (sure leftovers, stopped at once): an orphan (its starter is gone) that is a known leftover of agent tooling (Git's Unix tools, wait-loop shells, test runs, heavy.mjs jobs, load generators, this client's test browsers and lighthouse runs, Playwright MCP servers), a Git tool or agent-kind program a killed shell left behind, or a shell-tool process of a session that is gone, each with what runs below it; and a background job of an open session that is at least 2 h old, used no CPU and started nothing in a 10 s sample, listens on no port and runs no wait loop.
- **ASK** (the user decides): other parentless node, python, dotnet, Godot or PowerShell programs with no proof an agent started them, jobs started with nohup or &, test browsers of unknown owner, and old open-session jobs that are busy, serve a port (a dev server), wait in a loop, follow a file (`tail -f`) or hold a heavy.mjs job (it may wait in line for a slot).
- Never listed: Windows' own programs, the user's apps and tray tools, terminals, an open session's MCP servers, jobs younger than 2 h, and this run's own parent chain. The open-session part needs the client's shell-tool forms (`client.json` `shellToolForms`, `clientProcessNames`); a client without them gets the orphan part only.

## Steps
1. List: `node "{{agents:skills-dir}}/stop-stale-processes/scripts/stale-processes.mjs"`. It prints one line per process: `STOP|ASK  <pid>  <name>  age  cpu  reason  | command` (secrets masked), then the counts. It takes about 15 s when open sessions have old jobs (CPU sample). Add `--min-age-minutes <n>` only when the user names another age.
2. Stop the sure ones: run it again with `--stop`. Each process is stopped by its exact PID, children before parents, and only while its start time still matches the list (a reused PID is left alone). A line it prints:
   - `stopped <pid> <name>`: done;
   - `gone <pid> <name>`: it ended by itself;
   - `not stopped <pid> <name> (...)`: access denied or the PID changed hands (exit 1): report it, never retry with another tool or by name.
3. ASK lines: show them to the user once, in plain words (what the program is, how old, why it is unsure, what stops with it), and ask which to stop; recommend per line. Nothing more is stopped without an answer.
4. Approved lines: `--stop-ids <pid,pid>` with the PIDs that start them (it re-reads the list; a PID that no longer starts a line is refused with exit 2 and nothing is stopped: list again and ask again).
5. Report: every stopped PID with its name and why, the ones that were gone or could not be stopped, and the ASK lines left running at the user's word.

## Rules
- Only through the script: no `Stop-Process`, `taskkill` or `kill` of your own, never by name, never a whole tree with `/T`.
- Never an ASK line without the user's answer in this conversation, and never a process the script does not list.
- Exit codes: 0 done, 1 a stop failed or the process list could not be read, 2 bad arguments or a refused PID.

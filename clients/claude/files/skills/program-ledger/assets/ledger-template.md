# <Program name> - ledger

_The ONLY live state of this program (plan: `<plan file>`; spec: `<prompt or brief path>`). Newest entry first; every entry ends with a RESUME line. Statuses: todo, in-progress, in-review, done (SHAs), merged->OWNER_ID, dropped (D-row), stale, wrong (evidence), blocked (owner). Timestamps from `date`, local time, zone stated._

_Resume: (1) read the newest entry and its RESUME line; (2) verify with `git log --oneline -10`, `git status --short`, `git worktree list`, running tasks; (3) take a usage reading before launching anything; (4) write an entry with what you found, then continue without asking._

## Entries

- YYYY-MM-DD HH:MM <TZ>. <what finished or changed, with SHAs, commit count, review rounds, new tests>. Flakes: <suite + mode + evidence>. Decisions: <D-nn>. Follow-ups: <finding -> later ID>. In flight: <workflow ids / worktrees / branches>. Usage <5h %> / <weekly %>. <Pushed a..b, CI run <id> <verdict>.>
  OWNER (HH:MM, verbatim): "<quote>" -> interpreted as: <rule>.
  RESUME: <next items in order> -> <next gate> -> <push/CI>. Constraints: <standing rules for the next step>.

## Usage log

| Local time | 5-hour % | Weekly % | Note (what ran; reset times) |
|---|---|---|---|

## Batches

| Batch | Items | Workflow run | Result |
|---|---|---|---|

## Held work

| Branch / worktree | Tip SHA | State | How to finish |
|---|---|---|---|

## Estimate

<units of work left, points per unit measured after the first two batches, ETA in local time>

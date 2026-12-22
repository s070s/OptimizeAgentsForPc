# Severity

Severity = real impact × likelihood, never how easy the fix is. Decide impact first (what happens to users, data, money or the team when it goes wrong), then lower one step when it needs an unlikely setup (a rare platform, a hostile admin, a state normal use never reaches) and raise one step when it already happens in normal use. Every finding states its severity with a one-line reason in these words ("High: every checkout on Safari fails").

| Severity | Impact | Examples by domain |
|---|---|---|
| critical | data loss or corruption, security breach, money lost, the product unusable for its main task, legal exposure now, a broken build or release | code: SQL injection on a public form; leaked production key in the repo. game: save corruption; softlock on the main path. UX: sign-up impossible. legal: personal data sent to a third party without consent. ops: no backup of the only database |
| high | a main feature broken or unreachable for many users, wrong user-visible results, an accessibility blocker, a measurable performance problem on target hardware, a false-green test on important behaviour | code: race condition that drops orders under load. UI: buttons unreadable in dark mode. accessibility: checkout unusable by keyboard. game: frame rate under target in the first level. QA: CI passes while a suite is skipped |
| medium | partial or degraded function, friction most users hit, inconsistent data or wording, missing tests for risky code, debt about to cause defects | code: duplicated rule already diverging; dead code that hides a bug. UX: no undo on a destructive action that asks for confirmation. content: wrong date format for one locale. docs: README setup steps that no longer work |
| low | cosmetic or minor, rarely seen, no wrong result | UI: 2 px misalignment. code: a misleading name in one function. content: a typo on an admin page |
| info | an observation with no defect: a strength, a risk to watch, a suggestion, an area not checked and why | "Area 6.1 not checked live: no browser in this client"; "needs input: app store reviews (7.9)"; "dependency X is two majors behind but has no known issue" |

Rules:
- A finding without evidence (a code line under 15 words, command output, a screenshot or an observed step) is not reported, whatever its severity.
- A filter (`critical,high` or `>=medium`) hides lower rows from the report but never from the counts: the report always ends with how many were found per severity, shown and filtered out.
- Two findings with one root cause are one row at the higher severity.

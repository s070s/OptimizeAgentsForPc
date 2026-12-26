# Use user personas with other skills

Read when you fill the Start section of a profile, or go on with a test or review. The skill you start keeps its own steps, questions, limits and report form; where it and the profile disagree, the stricter one wins.

## Start lines
Every profile keeps the Review line, so each has one sentence that starts a skill. When no live-test skill fits, the Live test line reads:
- `- Live test: Load <path>, then run the project's own tests: <command>.` (the project's own test runner can play missions; those it cannot play are reported as not played)
- `- Live test: not tested live: <reason>.` (nothing can play them)

## Which skill
| Wanted | App | Skill | Start line | Note |
|---|---|---|---|---|
| Live test | web app | playwright-e2e | Live test | viewport, touch, language, zoom and keyboard only come from the profile |
| Live test | Windows desktop app | terminator-desktop | Live test | one persona at a time, each session after the owner's OK. That skill never enters credentials: missions behind a sign-in start after the owner has signed in, else report them as not tested live |
| Input speed, own app or not | any | automation-pacing | none: read it before the first input | unsure whether the app is the owner's own: ask; until the answer treat it as an internet site |
| Rules on a client's live site | website | client-content-guard | none: its rules apply | public pages only, no form, no contact. The repo has a local build: playwright-e2e with that build as Target. No local build: not tested live |
| Review | any | audit | Review | also for a website, unless the request is only about the next row; the seed list comes from the profile; the audit confirms or rejects each seed with evidence |
| Review: contrast, fonts, headings | website | web-quality-audit | Review | the profile picks widths, colour scheme and pages; it changes no threshold |
| Missing or unclear requirements | any | project-requirements | none: after the test or review | a gap enters as an open question (`Q-###`) that names the profile. It becomes a requirement when the owner says yes; the source is then the owner, with the date |
| Helpers that change files side by side | any | parallel-helpers | none | not needed for personas that only read or test |
| Report to the owner | any | owner-report | none: at the end | keep the label; name the assumed traits |

A game or tool that runs in a browser is a web app. Other games, phone app, command-line tool, library: no live-test skill. Use the test runner the project has (its headless mode, emulator tests or test command). None: not tested live, with the reason. Adding a test set-up is the owner's decision. Never write that a mission passed when nothing ran.

## Several personas at once
- At most 6; more needs the owner's yes to the number. Helpers that test: also never more than the PC's heavy-job slots; the lower number wins.
- One helper per profile. It gets the path of the profile, the target, its own test account and a place for its notes, not the results of the others.
- Personas that write to the same data run one after the other, or each on its own test data.
- Merge by cause: one finding that names every persona that met it. "3 of 5 users failed" is wrong: personas are no statistic.

## After the run
- A request to test or review asks for findings, not for changes: report them and offer the fixes. Change the app when the request says so, and never on an assumed trait alone.
- A failed step that can be repeated: skill debug-protocol, or a task through skill project-tasks. A persona that gave up although nothing was broken: a "likely" finding with the reason to quit.
- A mission was held back: tell the owner what it would do and on which target, and ask for the go.
- User and role personas together: users first; the roles get the merged findings as data and never turn "likely" into "seen".

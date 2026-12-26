# Use role personas with other skills

Read when you fill the sections "Skills to use" and Start of a profile, or go on with work, a review or suggestions. The skill you start keeps its own steps, questions, limits and report form; where it and the profile disagree, the stricter one wins.

## Start lines
Keep every line that fits the role, also when the request names no use; Review always fits. One line per use: the other skills of that use stand under "Skills to use".

## Which skill
| Wanted | Role | Skill | Start line | Note |
|---|---|---|---|---|
| Review | any | audit | Review | read-only; also for a website, unless the request is only about the next row. The areas stand under "Skills to use", the role's questions are the seed list; severity comes from the audit |
| Review: contrast, fonts, headings | UI, accessibility, marketing | web-quality-audit | Review | websites; a clean scan is no proof of conformity |
| Find and fix: security | security | security-audit | Work | scans, upgrades and patches; own local or staging build only. It tries no way in: tell the owner when a penetration test was asked for |
| Find and fix: code | engineering, QA | code-health | Work | runs the analyzers and fixes what they find |
| Find and fix: tests | QA | test-coverage | Work | adds tests |
| Find and fix: speed | performance | optimize-performance | Work | changes code, one measured change at a time |
| Work on a task | any | project-tasks | Work | a task from `.agents/project/tasks/`: always this skill, it leads to the next two. A role's own idea becomes a task only after the owner's yes |
| Work: new behaviour or a fix | engineering, QA | tdd | Work | work without a task file |
| Work: existing code | engineering | maintainable-code | Work | work without a task file |
| Suggest: needs and rules | any role that the next two rows do not name | project-requirements | Suggest | a proposal enters as an open question (`Q-###`). It becomes a requirement when the owner says yes; the source is then the owner, with the date |
| Suggest: design of a feature | engineering, UX, data | project-spec | Suggest | open decisions go to the owner |
| Suggest: documents | documentation, support | project-docs | Suggest | |
| A claim about a law, standard or limit | any | source-verified-research | none: read it when a claim comes up | nothing found: "unverified" |
| Rules on a client's live site | any | client-content-guard | none: its rules apply | public pages only, no form, no contact; text changes are proposals |
| Helpers that change files side by side | any | parallel-helpers | none | split by files, not by role; two roles that need one file work one after the other |
| Report to the owner | any | owner-report | none: at the end | keep the label; conflicts become numbered questions |

A review changes no file of the app. The four "Find and fix" skills also change code, tests or dependencies: start them only when the owner's request asks for changes. Without that, a security, QA or performance role starts skill audit, which uses the scanners of those skills as evidence and fixes nothing.

A change made as a role gets a pass by a reviewer that did not play it, whatever its size, before the task is set done. None can run: leave the task open and say so.

Suggestions: when REQUIREMENTS.md holds only open questions, `tasks.mjs requirements` reports "no requirement rows found"; that is expected, add no row to silence it. No `.agents/project/`: give the proposals in the report and do not start skill project-init for them.

## Several personas at once
- At most 6; more needs the owner's yes to the number. Helpers that test: also never more than the PC's heavy-job slots; the lower number wins.
- One helper per profile. It gets the path of the profile and the scope, not the results of the others. Helpers that only read need no worktree.
- Merge by cause: one finding that names every role that reported it.
- User and role personas together: users first; the roles get the merged findings as data and never turn "likely" into "seen".

## Conflicts and decisions
Show each conflict as a numbered question: `<topic>: <role A> wants <x> because <reason, source>; <role B> wants <y> because <reason, source>. a) <x> - <effect> b) <y> - <effect>`, with your recommendation. A rule, guard or law with a source is no side in a conflict: say that it applies. Nothing that depends on the answer changes before the owner answers.

These always go back to the owner: release, accepting a risk, spending money, promises to users, contact with anyone, legal or medical wording, deleting data.

---
name: client-content-guard
description: Use when a task would change what a paying client's live website says or shows — its texts, photos, sections, settings, colours or fonts; when asked to shorten, rewrite or "improve" client content; to show how a client page would look with a change; or to test a client site's contact form, booking or newsletter. Not for running a deploy or an engine upgrade of the site (visual-safe-deploy, which applies these rules), contrast or font audits (web-quality-audit), or writing the report to the Owner (owner-report).
---

# Client content guard

The client owns their words, photos and brand. A well-meant "improvement" that nobody approved is a broken promise,
and a stray test message to a real client is embarrassing and impossible to take back.

## 0. Read the project profile first
Read `.claude/project-profile.md` (walk up from the working directory): the client's name and site, what counts as
content (files/fields), the colour/brand rules, the fixed decisions (e.g. layout choices), where the **approved-items
list** lives, how forms may be tested safely, who approves. If missing, ask once: which site and repo; who approves
changes; where content lives; anything already approved or forbidden. Propose the profile text and write it at the
workspace root (above the repos) only after the user's OK; until then use the answers for this session only.

## Before changing anything
- **Is it approved?** Read the approved-items list where the profile's "Approved-items list" line says (often a
  memory file plus a plan note; read every file it names): items marked approved, and items marked *not* approved,
  which stay refused until the Owner says otherwise. Approved → do exactly that, nothing extra. **Cannot read it** (no
  profile line, file missing or unreadable) → **proposals are allowed, changes are not**: send the numbered proposal
  list (marked "not yet checked against the approved list") and ask the Owner where the list is; apply nothing until
  it is read. Why: without it you may re-propose a refused item or redo an approved one differently.
- **Not approved → propose, don't apply.** Send a numbered list, one field per line, old → new:
  `3. Services page, "Κυστεοσκόπηση" description (EL): "…old…" → "…new…" (why)`. The approver named in the profile
  (the Owner, never the client directly) answers by number. End the list with "I record each answer (approved or
  refused, with the date) in <the list's file> as soon as you reply." Keep the meaning: never drop medical, legal or
  price facts when shortening. Reading the content files to quote the old text is fine.
  If the request is vague ("too long"), name the fields you think are meant (e.g. "the 11 service descriptions"),
  propose 2–3 items for the first, and ask whether that is the right field before drafting the rest.
- **Each language version is its own item.** An OK covers only the language versions it names: "OK 3" for the Greek
  text does not approve the English one. When the answer does not say, ask ("Item 3 is approved for EL; EN too, with
  this text?"). Why: a text applied to the wrong language changes the live site without approval.
- **Colours and fonts are brand**: never change them (theme values, or engine changes that alter rendered colours)
  unless the Owner asks for that exact change. "Show me…", "what if…" and "would it look better…" ask for a preview,
  not a change. When it is unclear whether a colour is "brand" or which existing colour is meant, treat it as brand
  and ask, offering the site's existing colours as options. Any engine change that could touch rendering gets the
  visual-safe-deploy compare first.

## Preview without saving
To show a proposal (a colour, spacing, font, hidden element) without touching the repo or the live site, use the
web-quality-audit skill's `preview-css.mjs` — GET-only (no trackers), before/after shots at the same scroll, and it
prints colour, font and contrast. Commands, font loading and the visible-browser variant: `reference.md` → "Preview".
Check the live version (`/build-info.json` or similar) first: a remembered version may be older than live and the
preview would start from the wrong page. When the site has a dark theme, run the same preview twice: as is (light),
then with `--color-scheme dark` (shots `before-dark.png` / `after-dark.png` in the same folder). Send the shots
(owner-report skill) with the measured effect written as `<old> → <new>:1`, numbers copied from this run's output
only, never typed in before the run.
**Sending files:** use the session's file-sending tool (e.g. SendUserFile); with none, list each file's full absolute
path (no `…`) and never write "attached", "sent" or "see the pictures" for a file that was not sent.

## Safe testing and personal data
- Read public pages freely (site, directory profiles, map listings). Never press call, book, message, WhatsApp/Viber,
  `tel:`/`mailto:` links, and never type into or submit their live forms or newsletter.
- Test a form only when the profile gives a complete safe local recipe: a local build, a secrets file path that does
  not exist, and a delivery address that is a test value, so nothing can leave the machine. A recipe missing any of
  these (e.g. only "a non-existent secrets file") is not one. No complete recipe → do not improvise: make it a Human
  Only step for the Owner (send one test message himself and check it arrives) and offer the missing profile line for
  his OK. Why: one real delivery reaches the client's inbox and cannot be recalled. Never point a test at the deployed
  site's form endpoints.
- Never open, read, export, screenshot or quote form submissions, bookings, inboxes or subscriber lists of a client
  site, and never put them in a report, artifact page or chat. Why: they hold patients' or customers' personal (often
  health) data the client is legally responsible for. If one appears on screen, stop, crop or skip that page, and
  tell the Owner.

## After an approval
1. **Update the approved-items list right after every answer, OK or No** (date, item, languages, approved or
   refused) in the profile's location, before anything is built, so a later session cannot re-propose a refused
   item; your reply names the file you updated. Line format: `reference.md` → "Approved-items record".
2. Apply exactly the approved items in a branch/worktree; compare the build with live (visual-safe-deploy): only the
   approved pages may differ.
3. Approving the wording is not a deploy go. Send the before/after shots and ask "put it live now?", unless the
   Owner's approval already said so; then deploy by visual-safe-deploy.

## Done checklist
- [ ] Every content/look change traced to an approved item, or only proposed (say "proposed, nothing changed")
- [ ] Brand colours untouched unless asked; render compare shows only approved differences
- [ ] Previews done by injected CSS only (light, plus `--color-scheme dark` when the site has a dark theme); screenshots
      sent with a file tool or listed by absolute path (never "attached" without a send); no personal data in any shot
- [ ] No contact with the client, no live form/booking/sign-up touched; untestable delivery named as a Human Only step
- [ ] Approved-items list read first (unreadable → proposals only, nothing changed, asked where it is); updated after every OK and No, with date
      and languages; the report names the file and says which items were not changed and why

## Hard rules
- No content change without a field-by-field OK. No brand-colour change unless asked.
- Never contact the client; never submit, book, sign up or call — not even "just to test".
- Never read secrets or tokens (profile "Forbidden" list); never copy client personal data anywhere.

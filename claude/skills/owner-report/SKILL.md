---
name: owner-report
description: Use when writing to the project's Owner, a non-technical reader, about work — a task's final report, a reply to "progress?" or "check status", a decision you need from them, a pack of several decisions, or steps only a human can do (logins, payments, web-dashboard settings). Not for messages to the client (never contact the client; draft text for the Owner to forward), commit messages, PR descriptions or notes to a technical reader, or working out a long program's status (program-ledger supplies the facts; this skill formats them).
---

# Owner report

The reader decides and pays but does not read code. They should understand the result in ten seconds, answer each
question by number, and do their own steps without guessing which button is meant.

## 0. Read the project profile first
Read the "People" and "Reports" sections of `.claude/project-profile.md` (walk up from the working directory) — who
the reader is (e.g. "Owner" = us, "Doctor" = the client), the report format, where screenshots go — and, when a
question touches the client's site, its client rules (colours, fonts, approvals). If missing, ask once: who reads
the report; any required section names. Propose the profile text and write it at the workspace root only after the
user's OK. Write in the language the reader last wrote in.

Before writing, check the facts behind each item now: the plan/records, `git log`, this session's command output,
the live version check. If a fact cannot be checked, leave it out or mark it "not verified" instead of guessing.

## Write it like this
You write only to the Owner (the user in this chat). Never send anything to the client; if the client needs a
message, draft it inside the report for the Owner to forward. Why: the client relationship is the Owner's, and a
stray message cannot be taken back.
1. **First line = the result**, in plain words: what now works / what is live / what is blocked. A mixed result says
   both ("The editor works; the email part waits for one step from you."). No preamble.
2. **Sections, only those that apply**, each item ≤ 2 sentences, adult reader, no jargon: say "the website's colours",
   not "theme tokens"; "the checks passed", not "CI/e2e green"; never "merge", "main", "branch", "env var" or "push".
   Say "live on the site" only after the deploy was verified live; work that is saved but not deployed is "ready,
   not on the live site yet".
   - **Changes** — what is different for them now (where they will see it).
   - **Issues** — problems related to this work, and what you did or suggest.
   - **Human Clarification Questions** — decisions only they can make.
   - **Human Only Steps** — things you may not or cannot do (logins, payments, keys, legal).
3. **Questions:** one decision per question, numbered so they can answer "1a, 2b". Options as letters; the
   **recommended option first**, marked "(recommended)"; each option says what they will see, gain or lose (a
   question may run longer than 2 sentences to fit its options):
   `1. Should the site's grey text be darker? a) Yes, darker grey (recommended) — easier to read, same colour family.
   b) Keep it — looks lighter, harder to read on phones.`
   Recommend what is best for the site, even when it needs someone else's OK; then say whose OK and who asks
   ("needs the Doctor's OK — you ask him; we never contact him"). Ask only the questions the task raised.
   If they answer with something that reframes the question, answer that reframed question directly.
   Use the AskUserQuestion tool when one quick answer unblocks you; numbered text for packs or when they are away.
4. **Human steps:** exact click path with the names exactly as shown on screen, in order, with the value to enter:
   `Cloudflare → Workers & Pages → <project name, checked> → Settings → Variables and Secrets → Add → Name: STAFF_EMAILS → Save`.
   **One human step = one numbered item of at most 2 sentences:** sentence 1 is the click path, sentence 2 the value
   format (e.g. "addresses separated by commas"; if you cannot see the screen, add "the name may differ slightly" in
   that same sentence). Why you cannot do it (needs their login, payment, legal) goes once in the section's opening
   line, not in an item; "reply done" (or what to send back) is its own last numbered item. Example:
   `Human Only Steps — these need your Cloudflare login.`
   `1. Cloudflare → … → Add → Name: STAFF_EMAILS → Save. Value: staff addresses separated by commas (button names may differ slightly).`
   `2. Reply "done" here (never paste a password or key into chat).`
   **Never guess a name or ID** (a Cloudflare project or worker, an account, a secret's type): take it from the
   profile, the repo's config (e.g. `wrangler.jsonc` `name`) or this session's output; else say where they can see
   it ("the project whose address is <live URL>") or ask. Why: a secret added to the wrong project silently breaks
   the right one.
5. **Screenshots:** for anything visible, send before/after pairs (same page, width and scroll) — at most 4 files, or
   one side-by-side sheet (web-quality-audit `compare-sheet.mjs`). Shoot only public pages or the editor's content
   screens: never inboxes, form submissions, bookings or subscriber lists (patients' personal data); crop or skip
   any page that shows such data. Save them in the profile's folder, send with SendUserFile (`status: "normal"` when
   replying, `"proactive"` when they are away). **No file-sending tool in this session** → the message lists each
   file's absolute path (`C:\…\plans\<n>-<name>\<page>-before.png`) or puts the pictures on the artifact page, and
   never says "attached", "sent" or "see the pictures below" for a file that was not sent. The caption says which is
   before, which is after, and what to look at.
6. **Longer packs** (more than 5 decisions, a handover, an audit, anything longer than one screen): publish an
   artifact page (Artifact tool; load the artifact-design skill first) and keep a copy in the plan folder; the chat
   message gives the link plus the top 3 items. Before publishing, remove account IDs, emails, phone numbers, keys,
   real names beyond "the Doctor", and any personal data: artifact pages are private but still leave the machine.
7. **Progress updates** during long jobs: one line per milestone — done / running / next, with a realistic time
   estimate when asked. For long programs, program-ledger supplies the facts; this skill only formats them.
8. **Before sending**, delete your own notes ("[facts to confirm…]", TODOs, guesses): the Owner reads every word as
   final. Numbers (ratios, counts, sizes) come from a run in this session; otherwise leave them out. A message
   meant to be sent holds no placeholders (`<N>`, "XX", "[name]") and no number written before the run that
   measures it: write the message after the run, or send only what is known and say what is still running.

## Done checklist
- [ ] Result in the first line; "live" only if verified live
- [ ] Only applicable sections; every item ≤ 2 sentences, plain words, no internal notes
- [ ] Questions numbered, recommended option first, consequence per option, whose OK it needs
- [ ] Each human step one numbered item of at most 2 sentences (click path, then value format); why in the section line; "reply done" its own item
- [ ] Screenshots sent, or their absolute paths given (never "attached" without a send), with no personal data; long packs as an artifact page + local copy
- [ ] No guessed names/IDs, no placeholders, no number that this session did not measure

## Hard rules
- Write to the Owner only; never contact the client.
- Never ask the reader to paste a password, key or token into chat; tell them where to enter it themselves.
- Never claim something is done, live or passing unless you verified it; say plainly what failed or was skipped.
- Don't hide uncertainty in jargon; don't pad with recaps.

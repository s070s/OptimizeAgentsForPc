---
name: tailor-cv
description: "Use when tailoring a CV/resume to a job posting: maps each requirement to CV evidence; writes the CV as .docx + .pdf, cover letter, recruiter note, interview prep."
---

# Tailor a CV to one job posting

Goal: a CV that gets the call. In the six seconds a recruiter skims and in the ATS keyword match, it must answer the
hiring manager's questions: can this person do the job, have they done it with results, will they fit, what is the
risk, and is it easy to say yes. Every claim is true: the CV only rewords, reorders, selects and quantifies facts that
are in the master CV or that the user confirms in this run. `reference.md` (this folder) holds the HR know-how each
step points to; read it before step 2.

## 0. Inputs (ask once, in one message, for whatever is missing)
- The job posting, pasted as text (company, title, description, requirements; "about us" too if there is one).
- The master CV: full path of a `.docx` or `.pdf`. It is read only, never changed.
- The folder to save this job's files in (ask every run; create it if it does not exist).
Output is always English. A posting given only as a link: ask for the pasted text.

Scratch folder for this run (page pictures, conversion checks): `{{agents:temp}}/tailor-cv/<company>/`; create it.
`<Company>` in file names is the company as the posting names it; `<Role>` is the posting's title without a team
suffix ("Data Analyst - Retail Insights" → "Data Analyst"); characters a file name cannot hold are dropped.

## 1. Read the master CV
- `.docx`: load the `anthropic-skills:docx` skill and read text, section headings, styles and page count (make a
  PDF of it with `convert.ps1` into the scratch folder to count pages and see the look).
- `.pdf`: `pdftotext -layout <cv.pdf> -` for the text, `pdfinfo` for the page count, `pdftoppm -r 80 -png` into
  the scratch folder and look at the pages for the layout. Poppler's "No display font for 'Symbol'" lines on Word
  PDFs are harmless.
- Build a **fact inventory**: every role (employer, title, dates), achievement (with its numbers), project, skill,
  tool, certificate, degree, language, and the personal details. Note the section names and their order: they stay.

## 2. Decode the posting (reference.md "Decode the posting")
Company, role, seniority; requirements split into **must-have**, **nice-to-have**, **implicit** (from duties, team,
industry) and **knockout** (degree, licence, years, language, work permit, location, clearance); the **employer's
problem** (why this role is open now, what success in 6-12 months looks like); the exact **keywords** (tools, methods,
domain terms, the job title) and their synonyms.

## 3. Requirement map
For each requirement: the exact evidence (section, role, bullet or line of the master CV), then **strong** (done it,
ideally with a result), **partial** (related or smaller scale) or **missing**. Nothing is "strong" without a line to
point at.

## 4. Red flags (reference.md "Red-flag playbook")
Scan for gaps, short tenures, career change, over- or under-qualification, missing must-haves, title mismatch, dated
tools and age signals. Each gets one honest handling in the CV (order, framing, a confirmed one-line reason) and an
interview answer in the job document. Dates, titles, employers and degrees are never changed.

## 5. Questions before writing (one message, then wait)
- Every partial or missing requirement: "Have you done X? Where, when, with what result?" One line each, the
  requirement named.
- The 3-5 most relevant bullets without a number: "Roughly how many / how much / what % ?"
- Red flags from step 4 that need a fact only the user knows (what a gap was spent on, whether a short role was a
  contract).
- A missing **knockout**: say it plainly with what it means for the odds, and ask whether to go on.
Use only confirmed answers; an unanswered item stays a gap. An answer that looks wrong (a certificate that did not
exist yet, dates that clash with the CV): ask once more, saying why, before using it. No gaps and no questions: go
straight on.

## 6. Rewrite (reference.md "Writing rules")
- Same sections, same order, same headings as the master; no new section. A confirmed fact with no matching section
  goes into the closest one (a course or certificate into Education, a project into Experience).
- The summary/profile (when the master has one) becomes the pitch to the employer's problem: 3-4 lines, a headline,
  the 2-3 strongest proofs for the must-haves. Headline = the posting's title when every must-have is strong, else the
  user's closest true title.
- Bullets: the posting's words where they are true, action + scope + measurable result; the most relevant bullet
  first in each role; bullets that do not help this job removed; roles older than ~15 years cut to a line or two
  (keep the line that is evidence for the posting). A describing word may be added only when the master already shows
  it (a "shoe shop" for City Shoes is shown; "luxury" is not), else ask.
- Years of a skill: count only from the master's dated roles that show it, round down, and write "N+ years" only when
  N meets the posting's number.
- Skills: the posting's terms first, in its wording; obsolete or irrelevant ones dropped; no skill without evidence;
  the master's own level words ("basic") stay, evidence may follow in brackets.
- Personal details: keep name, city, phone, email, LinkedIn/portfolio; leave out birth date/age, photo, marital
  status, nationality, full street address and graduation years older than 15 years, unless the posting asks for one
  (then only that one). The section itself stays: when nothing else is left in it, it holds the city ("Location:").
- Page count: at most the master's, with no last page that is mostly empty (trim more rather than shrink fonts or
  spacing below the master's).

## 7. Build the CV files
File names: `<First Last> - CV - <Company>.docx` and `.pdf` in the save folder.
- `.docx` master: copy it to the new name and edit it in place with the `anthropic-skills:docx` skill, so fonts,
  styles, spacing and layout stay: change the text of runs, delete whole paragraphs to trim, copy an existing
  paragraph of the same kind to add one. Never restyle. When the docx skill's own tools fail to load (missing npm or
  Python packages), do not install anything: unzip the `.docx` with Python's built-in `zipfile`, edit the text in
  `word/document.xml` (a word can be split over several `<w:t>` runs: join them in the first run, empty the others),
  zip it back with the same file order; `convert.ps1` opening it in Word is the check that it is still valid.
- `.pdf` master: first `convert.ps1` it to `.docx` (below), convert that back to a PDF in the scratch folder and
  compare its pages with the master's. Looser spacing or a changed page break: set the paragraph spacing back to the
  master's look before editing. Overlapping text, lost columns or moved blocks: rebuild the `.docx` with the docx
  skill matching the master's fonts (`pdffonts`), sizes, margins and section order, and say so. Then edit that copy
  the same way as a `.docx` master.
- PDF from the finished `.docx` (Word draws it, so it looks exactly like the `.docx`):
  `pwsh -NoProfile -NonInteractive -File "{{agents:skills-dir}}/tailor-cv/scripts/convert.ps1" -In "<cv.docx>" -Out "<cv.pdf>"`
  The same command with `.pdf` in and `.docx` out converts a PDF master. Exit 0 = done, 1 = no Word/LibreOffice or
  the conversion failed (message on stderr), 2 = bad arguments.

## 8. Check the CV
- `pdfinfo`: pages at most the master's. `pdftoppm -r 80 -png` into the scratch folder and look at every page:
  nothing cut off, no mostly empty last page, no overlapping text, same fonts, colours and spacing as the master.
- `pdftotext -layout`: every top keyword the map marks strong or partial is in the text, and the text reads in
  order (an ATS reads it this way).
- Fact check: every line traces to the fact inventory or a confirmed answer. A line that does not is removed.
- No removed personal detail is left (header, footer, document properties: author is fine, nothing else personal).

## 9. Job document (private, not for the employer)
`PRIVATE - <Company> - <Role> - job notes.docx` and `.pdf` in the save folder, built with the docx skill, converted
with `convert.ps1`. Contents as reference.md "Job document": the employer's problem and pitch, the requirement map,
red flags with interview answers, cover letter, recruiter messages, keyword coverage, changes against the master.

## 10. Report
The four file paths (full; not the scratch folder), the match count (strong / partial / missing of must-haves and nice-to-haves), open gaps,
and one line: read "Changes against the master" in the job notes before sending the CV.

## Done checklist
- [ ] Posting, master path and save folder came from the user; master file unchanged
- [ ] Every requirement in the map has a CV location or is marked missing; questions asked in one message, answers used
- [ ] Sections, order and headings as in the master; page count at most the master's; personal details trimmed as step 6
- [ ] CV `.docx` + `.pdf` and job notes `.docx` + `.pdf` saved; every PDF page looked at; keywords found by `pdftotext`
- [ ] Every CV line traces to the master or a confirmed answer

## Hard rules
- Never invent or inflate: no facts, numbers, titles, dates, employers, degrees, skills or tools the master or the
  user does not give. A number is estimated only by the user.
- No keyword stuffing, white or hidden text, or posting sentences pasted in as claims.
- CV and personal data stay on this PC: no online CV tools, uploads or web forms; never apply or send on the user's
  behalf.
- Never write reasons for leaving, salary, or references' contact details into the CV.

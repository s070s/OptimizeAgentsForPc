---
name: clarify-form
description: "Ask the clarifying questions (what, how, when) as one artifact form: recommended answers pre-selected, an optional context box each, a Copy answers button. Use when the Clarify step has more than ~3 questions."
---

# Clarify form

1. List every question whose answer changes what is built, how, or when and in what order; skip what code, docs or context already answer. Each question: `group` (`what`, `how` or `when`), `question` (one decision in plain words, with its consequence), 2-4 short `options` with the recommended one first, `recommended` (its index, normally 0).
2. Copy `template.html` from this skill's folder to `<temp>/clarify/<short-name>.html` and replace only the JSON inside `<script type="application/json" id="data">` (`title`, `intro`, `questions`); keep it valid JSON. Nothing else in the page changes.
3. Publish that file as a new artifact (publish_files; publish_version with the file's content if the client refuses the path), title = the JSON `title`, icon `form`. Give me the link in one line and stop: the answers come back as text I paste.
4. No artifact tool: open the file in my default browser instead (`pwsh -NoProfile -Command "Start-Process '<file>'"`).
5. Reading the pasted answers: each line holds the chosen option, marked `(recommended)` when I kept the default, and my note; a note refines or overrides its option, and with `Other` the note is the answer. Follow up only on a new unknown.

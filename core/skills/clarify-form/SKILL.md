---
name: clarify-form
description: "Use when the Clarify step has more than ~3 questions: one form, recommended answers pre-selected, a note box each."
---

# Clarify form

1. List every question whose answer changes what is built, how, or when and in what order; skip what code, docs or context already answer. Each question: `group` (`what`, `how` or `when`), `question` (one decision in plain words, with its consequence), 2-4 short `options` with the recommended one first, `recommended` (its index, normally 0).
2. Copy `template.html` from this skill's folder to `<temp>/clarify/<short-name>.html` and replace only the JSON inside `<script type="application/json" id="data">` (`title`, `intro`, `questions`); keep it valid JSON. Nothing else in the page changes.
{{agents:clarify-form-show}}
5. Reading the pasted answers: each line holds the chosen option, marked `(recommended)` when I kept the default, and my note; a note refines or overrides its option, and with `Other` the note is the answer. Follow up only on a new unknown.

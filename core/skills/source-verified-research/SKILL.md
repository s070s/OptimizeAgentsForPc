---
name: source-verified-research
description: Use for research, fact-check, verify, cite sources. Not for code (skill tech-guides).
---

# Source-verified research

Every claim in the answer traces to a source you opened in this session. The method: **plan the search -> open official and primary sources -> record claim + source -> label and grade -> answer, or say nothing reliable was found.**

## Tools

Use the web search and fetch tools your client offers. With none, say at the start that you cannot browse, answer only from local files (README, docs, `--help`, lockfile, source) and mark everything else unverified. Do not fill the gap from memory.

## Source order

1. Official documentation, specification, standard, or the vendor's or authority's own page.
2. Primary sources: papers, release notes, changelogs, source code, original data.
3. Secondary sources (blogs, forums, news, summaries, AI answers) only when no primary source covers the point, and labelled "secondary".

Judge each source: who wrote it, whether it is the owner of the fact, how old it is, whether it states its own evidence. For an installed tool, local `--help`, README or lockfile version beats the web (the code-side rule in the global rules is the same; do not repeat it here).

## Rules

- **Source per claim.** Each factual claim carries its source: title and URL, or file path. Give a link only if you opened it in this session. Never build a URL from memory or a pattern.
- **Never invent** a number, date, quote, name or link.
- **Unverified stays unverified.** A claim you could not confirm is marked "unverified", never stated as fact.
- **Version and date.** For anything that changes (versions, prices, limits, laws, behaviour) name the version and an as-of date (the date you read the source).
- **Disagreement.** When sources differ, say which one decides and why: official over secondary; newer over older for the same version; primary data over a summary of it. Name the losing source and the difference.
- **Short quotes.** Quote under 15 words, with attribution; otherwise paraphrase.
- **No personal data** in search queries or URLs: strip names, emails, IDs, secrets and private project names first.

## Answer format

- **Facts**: sourced claims, each with its source.
- **Inferences**: what you reasoned from the facts, saying from which.
- **Opinions**: your judgement, marked as such.
- **Unverified**: items you could not confirm.
- **Confidence**: high, medium or low, with the reason (source quality, agreement, age).

Keep it short; no section is padded when empty.

## Nothing found

When nothing reliable is found, say so plainly and list what you searched (queries, sites, files). Do not guess, and do not present a weak secondary source as an answer. Offer what would settle it (a better source, a test, the owner of the fact).

## Fact-check mode

Given a document or text to check:

1. Split it into checkable claims (numbers, dates, names, versions, causal statements); leave opinions alone.
2. Check each claim against sources by the order above.
3. Return the corrected, condensed text, then a table `| Original claim | Verdict (confirmed / corrected / unverified) | Source |` listing every changed claim.
4. Unverified claims stay in the text only if flagged, or are cut and listed.

## Common mistakes

| Mistake | Fix |
|---|---|
| Link recalled from memory | open it first, or give no link |
| Blog preferred over the vendor page | go to the vendor page; label the blog secondary |
| "Latest version" without a date | name the version and the as-of date |
| Confident tone on a thin source | lower the confidence and say why |
| Guessing when search fails | state nothing reliable was found and what was searched |

---
name: visual-safe-deploy
description: Use before and during any deploy or engine upgrade of a live client website (only if nothing looks different, is this build identical to live?). Not for content changes (client-content-guard) or test verdicts.
---

# Visual-safe deploy

A live client site must change only where the change was approved. The compare reads what Chrome renders on every
page — not the diff of the source — because engine changes, CSS order or a font weight can alter pages nobody
edited. Live pages are loaded with GET only, same-host requests only and no trackers, so the check never sends
anything and never counts as a visit in the client's statistics.

## 0. Read the project profile first
Read `.opencode/project-profile.md` (else `.claude/project-profile.md`) (walk up from the working directory). You need, per live site: live URL, repo +
production branch (does a push deploy?), build command and output folder, root redirect, version-check URL and
field, compare widths, deploy method (e.g. engine read-tree), baseline location, who approves, standing deploy go
(if any), client rules and the approved-items list. If missing, ask the user once for: the live URL; the repo/branch
whose push deploys; the build command + output folder; how to tell which version is live (a version file, or none);
who must approve visible changes. Propose the profile text and write it at the workspace root only after the user's
OK. If the profile's deploy-method script (e.g. the read-tree upgrade) is missing, stop and ask; do not improvise it.

## Steps
1. **Prepare in a worktree**, never in the production checkout (the profile's worktree command, or
   `node "$HOME/.config/opencode/skills/parallel-helpers/scripts/worktree.mjs" add … --node-modules copy`). Apply the change
   (or the engine upgrade by the profile's method). Run the project's checks.
2. **Build** (profile command), then serve the output in a terminal the owner starts (the shell tool waits for a command to end, so it cannot keep a server running; the pre-bash guard refuses it), never a background shell; the command is:
   `node "$HOME/.config/opencode/skills/visual-safe-deploy/scripts/serve-static.mjs" --root <out> --port <free port> [--root-redirect /el]`
3. **Compare** every sitemap page at the profile widths (default 1280 and 390):
   ```
   node ~/.config/opencode/scripts/heavy.mjs -- node "$HOME/.config/opencode/skills/visual-safe-deploy/scripts/page-compare.mjs" --live <live url> --local http://127.0.0.1:<port> \
     --out <scratch>/compare --shots <plan folder>/shots [--prefixes /el,/en] [--refresh-live]
   ```
   Pages come from the build's `sitemap.xml`; only the path of each `<loc>` is used, so locs naming the live host
   still compare the local build. Use `--refresh-live` on the first run of a job (the live cache may be from an older
   version). Run it a second time with `--color-scheme dark` when the profile's colour guard covers dark, the site has
   a dark theme, or the change touches colours. In Git Bash prefix the command with `MSYS_NO_PATHCONV=1`. The script sets its own `TEMP`/`TMP` for the browser.
4. **Read the result.** Exit 0 and `N/N identical` = every page loaded on both sides and its texts, attributes, image
   sources, fonts, computed colours and layout signal (element left and top edges and widths, page height) match, in the same order; a visible element
   with no partner on the other side, or one that is shown on one side only, counts as a difference. It is not
   a pixel compare: for layout work (section variants, alignment, spacing) also look at the `--shots` pairs. Exit 1 =
   a difference, `FAIL … NOT LOADED`, or no pages (sitemap missing or empty). **NOT LOADED is never a pass**, however
   "basically identical" the rest is: rerun the same command once (failed live grabs are not cached, so only they
   load again); still NOT LOADED → stop, find out why (live down? local server or build broken?) and tell the Owner —
   no deploy. `local=404`: the build folder is incomplete or changed during the run — rebuild, rerun. Every other
   difference is listed by page (how to read each kind: `reference.md` → "Reading differences") and is either the
   intended change or a regression to fix before going further.
5. **Screenshots for the Owner.** For every page that changed, `--shots` saved `<page>-<width>-before.png` (a fresh
   live grab) and `-after.png`. Make a side-by-side sheet when it helps (web-quality-audit `compare-sheet.mjs`) and
   send them (owner-report skill). Never shoot admin, inbox or form-submission screens (personal data).
   **Sending files:** use the session's file-sending tool (e.g. SendUserFile); with none, list each file's full
   absolute path (no `…`) and never write "attached", "sent" or "see the pictures" for a file that was not sent.
6. **Approval gate.** If any content or look differs (texts, photos, layout, colours, fonts), stop and ask for an
   explicit OK, naming each change. Unapproved = don't deploy. A brand-colour request that does not name the exact
   existing colour ("make it brand-coloured") goes to client-content-guard: offer the site's existing colours as
   options and wait. Engine-only work with N/N identical in **every mode compared** (light, and dark when step 3
   required it) may be deployed without a new OK only when the user's request set that condition before the run
   ("deploy if nothing changes") or the profile grants a standing go for identical deploys of that site; restate the
   condition and the result per mode before pushing. Otherwise ask once with the result per mode.
   **A go never survives a failed or changed result.** A go given on, or before, a run that then failed (a
   difference, NOT LOADED, 33/34) is void, also a conditional one, also "push it, it's basically identical"; so is a
   go given for light when dark was compared too. After the fix and a clean rerun, ask again, stating the new result
   ("now N/N identical in light and dark, after <fix>; deploy?"). Why: the Owner approved a result that no longer
   exists. **Every go question, the re-ask included, uses the template in `reference.md` → "Asking for the go",
   both lines, its "If yes" line word for word** (never "then the full chain above"). Compare-only jobs ("is it
   identical? don't deploy") stop here: report and clean up.
7. **Deploy** by the profile's method (usually `git merge --no-ff` into the production branch + push, from the lead
   session, through gated-ship when the repo has a check chain). Note the merge and pushed SHAs. Steps 8-11 always
   follow a deploy; any plan or answer that includes a deploy names them (wait live, re-compare live, rollback if
   different, baseline), and any message reports numbers only from runs already done — never "N/N identical" typed
   before the run.
8. **Wait for live:** `node "$HOME/.config/opencode/skills/visual-safe-deploy/scripts/wait-live.mjs" --url <live>/build-info.json --expect <sha> [--field commitSha]`
   (output in a `<temp>` log; adds `?x=<time>` to skip edge caches; a short SHA matches the full one; exit 1 on timeout).
9. **Verify live:** rerun page-compare with `--refresh-live` against the same local build, in every mode compared
   before → expect N/N identical (live now equals what you tested). Look at the `--shots` of the changed pages (taken
   GET-only): they must show the approved "after". Do not click on the live site, never submit forms or press
   call/booking buttons.
10. **Roll back if live is wrong.** If the live re-compare is not identical or the site is broken: tell the Owner at
    once with the differing pages and recommend reverting by `git revert -m 1 <merge sha>` (or the profile's
    rollback method). Prepare the revert commit right away, but push it only with the Owner's go — ask at once,
    marked urgent when the site is down or shows wrong medical, legal or price facts. Exception: when the profile
    grants a standing rollback go for the case at hand, push the revert (back to the last version verified live
    only) and tell the Owner right after. Then wait-live and re-compare against the last approved build.
11. **Re-record the baseline** if the profile keeps one:
    `node "$HOME/.config/opencode/skills/visual-safe-deploy/scripts/repo-fingerprint.mjs" --repo <production checkout> --out <baseline folder>`
    (after pulling the production checkout to the deployed SHA).
12. **Clean up** the server, worktree and temp folders; report "deployed <sha>; N/N identical except <approved
    pages>; live verified; baseline re-recorded".

`scripts/browser.mjs` is the same file in web-quality-audit: after editing one copy, copy it over the other and check
that `diff` prints nothing.

## Done checklist
- [ ] Built and compared all sitemap pages at 2 widths (and dark when required); "N/N identical" with exit 0, or every difference listed
- [ ] Every difference is intended; before/after screenshots sent for visible changes
- [ ] Explicit OK (or the user's own "deploy if identical") for this exact result, in every mode compared; any
      failed or changed result → asked again with the new result; every go question used the reference template
      with its "If yes" line (deploy, wait-live, live re-compare, baseline, rollback)
- [ ] Screenshots sent with a file tool, or listed by absolute path; never "attached" without a send
- [ ] Deployed SHA live (cache-busting check); live re-compare identical to the tested build, or rolled back
- [ ] Baseline re-recorded; server, worktree, temp folders cleaned

## Hard rules
- Never deploy a content or look change without an explicit OK; never change a client's brand colours unless asked.
- Never contact the client: no form submits, bookings, calls, sign-ups — the compare is GET-only by design.
- Never read secrets or tokens. Free plans only. Push a production branch only with an explicit go for this deploy, or a standing go
  the profile grants for that exact kind of deploy.
- Never build in a checkout whose dev server runs; keep the repo's line endings.

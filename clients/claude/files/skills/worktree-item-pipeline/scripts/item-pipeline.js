export const meta = {
  name: 'item-pipeline',
  description: 'Implement items in isolated worktrees, review adversarially (one review, one re-review after a rejection), then rebase, test and merge each into main under a lock',
  phases: [
    { title: 'Implement', detail: 'one worktree per item, verify the claim, red test first' },
    { title: 'Review', detail: 'fresh adversarial reviewer re-runs the tests' },
    { title: 'Fix', detail: 'address blockers and majors, re-review' },
    { title: 'Integrate', detail: 'rebase, rebuild caches, NEW+TOUCHED tests, locked merge' },
  ],
}

// TEMPLATE from the worktree-item-pipeline skill. Copy to <repo>/.claude/workflows/<project>-pipeline.js
// (the Workflow tool refuses a scriptPath outside the working directory) and fill ADAPTER from
// worktree-item-pipeline/adapters/<project>.md and gate-and-ci-verdict/adapters/<project>.md.
// Launch: Workflow({scriptPath, args:[{id, title, notes, agent?, pre?:{worktree_path,branch,tests}, resume?:{impl,review}}]})
const ADAPTER = {
  PROJECT: '<name, language, framework>',
  MAIN: '<absolute main checkout path, forward slashes>',
  SKILL_SCRIPTS: '<absolute path to worktree-item-pipeline/scripts>',
  SPEC: 'Your item spec is in <plan path>: rg -n "^#### <ID> " <plan path> then Read with offset/limit; never edit plan or ledger files.',
  BOOTSTRAP: '<commands to make a fresh worktree runnable, e.g. "npm ci" or "cp -r $MAIN/.godot ./ && <import>">',
  CACHE_REBUILD: '<command to rebuild caches after a rebase, or "none">',
  TEST_ONE: '<bounded command for one test, e.g. timeout 300 npx tsx --test <file> < /dev/null>',
  VERDICT: 'green = exit 0 AND no line matching <error regex> AND inside the timeout; never exit code alone',
  MODES: 'plain only',                      // or: 'plain AND <strict/debug flag>'
  TESTS_NEW: 'git diff --name-only --diff-filter=A main...HEAD -- <test dirs>',
  TESTS_TOUCHED: 'tests under <test dirs> that mention a basename or module/class name from: git diff --name-only main...HEAD -- <src dirs>',
  PAR: 'MAIN=<main> node {{agents:config-dir}}/scripts/heavy.mjs -- bash <SKILL_SCRIPTS>/par_run.sh <worktree> 3 /tmp/<item>_results.txt "<TEST_ONE with {}>" <tests...>',
  MERGE_ENV: 'MAIN=<main> LOCAL_FILES="" MERGE_STYLE=ff',
  NEVER: 'Never push, never merge any other way, never touch the main checkout, never stage machine-local files.',
  EXTRA_RULES: '<project traps the agents must know, short>',
}
const A = ADAPTER

// A copied template with a field left as its '<...>' placeholder would send every agent off with a nonsense path:
// stop before the first agent starts.
const WHOLLY_PLACEHOLDER = /^<[\s\S]*>$/
const unfilled = ['PROJECT', 'MAIN', 'SKILL_SCRIPTS', 'BOOTSTRAP', 'CACHE_REBUILD', 'TEST_ONE']
  .filter(key => WHOLLY_PLACEHOLDER.test(String(A[key]).trim()))
  .concat(['PAR', 'MERGE_ENV'].filter(key => String(A[key]).includes('<main>')))
  .concat(String(A.SPEC).includes('<plan path>') ? ['SPEC'] : [])
  .concat(String(A.VERDICT).includes('<error regex>') ? ['VERDICT'] : [])
if (unfilled.length) throw new Error(`fill ADAPTER: ${unfilled.join(', ')}`)

// Every agent() call sets model and effort (CLAUDE.md Agents rule): the cheapest pair that reliably does the stage.
// The reviewer and the integrator, which merges into main, never run below Opus + high.
const MODELS = {
  implement: { model: 'sonnet', effort: 'medium' },
  review: { model: 'opus', effort: 'high' },
  integrate: { model: 'opus', effort: 'high' },
}

const RULES = `PROJECT: ${A.PROJECT}. Main checkout ${A.MAIN} (branch main).
SPEC: ${A.SPEC} VERIFY every claim against the current code before editing; if it is already fixed or false, report status stale or wrong with evidence instead of building it. Fix at the ROOT cause: no suppressed errors, arbitrary delays, disabled checks or weakened assertions.
TESTS: one test = ${A.TEST_ONE}. ${A.VERDICT}. Modes: ${A.MODES}. A test that calls the consumer directly proves nothing: drive the REAL producer into the REAL consumer. Never kill processes you did not start.
SHELL: start every command with "cd <your worktree> &&". Run commands in the FOREGROUND and do not end your turn until 'git status' is clean (you get no notifications for background jobs). To search gitignored folders use rg -uu (the Grep tool and plain rg skip them; recursive grep is blocked).
GIT: small atomic commits, explicit 'git add <paths>', messages in the repo's style with no AI attribution (no Co-Authored-By or "Generated with" lines). ${A.NEVER}
${A.EXTRA_RULES}`

const PARTEXT = `Run tests in parallel: ${A.PAR} (one line per test 'key rc= err= t=', final DONE; green = rc=0 and err=0). Use a results file name unique to your item. It runs through heavy.mjs: exit 75 = no heavy slot came free within 5 min, not a test result; run it again. Give the Bash call a timeout of 5 min plus the run time.`

const IMPL = {
  type: 'object',
  properties: {
    worktree_path: { type: 'string' }, branch: { type: 'string' },
    status: { type: 'string', enum: ['done', 'stale', 'wrong', 'blocked'] },
    commits: { type: 'array', description: 'oldest first, the last one is HEAD', items: { type: 'object', properties: { sha: { type: 'string' }, subject: { type: 'string' } }, required: ['sha', 'subject'] } },
    red_runs: { type: 'array', items: { type: 'string' } }, green_runs: { type: 'array', items: { type: 'string' } },
    tests_to_rerun: { type: 'array', items: { type: 'string' } },
    deviations: { type: 'string' }, open_concerns: { type: 'string' },
    // One row per requirement / acceptance criterion: an unproven claim shows up here, not in a failed review round.
    evidence: { type: 'array', items: { type: 'object', properties: { claim: { type: 'string' }, evidence: { type: 'string' }, measured: { type: 'boolean' } }, required: ['claim', 'evidence', 'measured'] } },
    not_verified: { type: 'array', items: { type: 'string' } },
  },
  required: ['worktree_path', 'branch', 'status', 'commits', 'red_runs', 'green_runs', 'tests_to_rerun', 'deviations', 'open_concerns', 'evidence', 'not_verified'],
}
const REVIEW = {
  type: 'object',
  properties: {
    approve: { type: 'boolean' },
    problems: { type: 'array', items: { type: 'object', properties: { severity: { type: 'string', enum: ['blocker', 'major', 'minor'] }, where: { type: 'string' }, description: { type: 'string' }, required_fix: { type: 'string' } }, required: ['severity', 'where', 'description', 'required_fix'] } },
    tests_rerun: { type: 'array', items: { type: 'string' } }, summary: { type: 'string' },
  },
  required: ['approve', 'problems', 'tests_rerun', 'summary'],
}
const INTEG = {
  type: 'object',
  properties: {
    merged: { type: 'boolean' }, status: { type: 'string', enum: ['merged', 'needs_owner', 'failed'] }, main_tip: { type: 'string' },
    conflicts_resolved: { type: 'array', items: { type: 'string' } }, flakes: { type: 'array', items: { type: 'string' } },
    preexisting_failures: { type: 'array', items: { type: 'string' } }, regressions_fixed: { type: 'array', items: { type: 'string' } },
    tests_run: { type: 'integer' }, summary: { type: 'string', description: 'max 600 chars, for the ledger' },
  },
  required: ['merged', 'status', 'conflicts_resolved', 'flakes', 'preexisting_failures', 'summary'],
}

const implPrompt = it => `${RULES}\n\n${PARTEXT}\n\nYOU ARE IN AN ISOLATED GIT WORKTREE created from main. First: report 'git rev-parse --abbrev-ref HEAD' and 'pwd'; run 'git merge --ff-only main' (worktrees can start from a STALE commit) and verify HEAD == main; then: ${A.BOOTSTRAP}.\n\nITEM ${it.id}: ${it.title}\n${it.notes || ''}\n\nMETHOD: read the spec, verify it against current code, write the regression test FIRST and record its red run, fix at the root, run it green in every mode, run every test that references what you changed, commit atomically, update docs the spec names. Before returning, map every spec line and acceptance criterion to evidence (test, command and result, or file:line) in the evidence field; verify each claim that has none or list it in not_verified. Return the structured report.`

// One review per item, and one re-review after its fix round (a rejection always holds a blocker or major).
const MAX_REVIEW_ROUNDS = 2
// Round 1 reads the whole diff and reports every problem at once; the re-review judges only the earlier problems and the
// fix diff, so a re-review cannot open a new loop on code the fix did not touch (loops of 5 and 6 rounds, 2026-11-15).
const reviewScope = (impl, previous) => previous
  ? `This is a RE-REVIEW. Judge only (a) whether each earlier problem below is fixed and (b) whether the fix diff adds a defect: 'git -C ${impl.worktree_path} diff <R>..HEAD', where <R> is the newest of the already reviewed commits ${previous.reviewedShas.join(' ') || 'main'} (find it with 'git log --format=%H main..HEAD'). A problem in code the fix did not touch is a late problem: list it, but it blocks approval only as a blocker. Earlier problems:\n${JSON.stringify(previous.review.problems, null, 1)}\n`
  : `Read 'git -C ${impl.worktree_path} diff main...HEAD' and the spec in full before reporting, and report every problem at once: a problem held back to a later round costs a whole round. `

const reviewPrompt = (it, impl, round, previous) => `${RULES}\n\nYou are an ADVERSARIAL REVIEWER (round ${round}) for item ${it.id} (${it.title}). Branch ${impl.branch} in ${impl.worktree_path}. ${reviewScope(impl, previous)}Do NOT edit or commit. Hunt for: masked symptoms and sibling sites of the same defect left unfixed; unmet spec lines; one-ended wiring (producer without a real consumer or the reverse); caller regressions; lifecycle/order bugs; tests that would pass without the fix or lack red evidence; new warnings; duplication; staged machine-local or unrelated files; missing docs. First check the implementer evidence table: every spec line has a row and each cited test, command or file:line really shows its claim (a missing or false row is a problem). Run only the tests the implementer did not pass on this commit, through 'node {{agents:config-dir}}/scripts/heavy.mjs --cache -- <cmd>' (a pass of the same commit is reprinted, not rerun). Approve unless a blocker or major problem remains; minor problems alone are an approval with the minors listed (the integrator fixes them).\nImplementer report:\n${JSON.stringify(impl, null, 1)}`

const fixPrompt = (it, impl, review) => `${RULES}\n\n${PARTEXT}\n\nWORKTREE ${impl.worktree_path} (branch ${impl.branch}); work only there. The reviewer rejected item ${it.id} (${it.title}). Fix every problem of every severity in this one round, at the root, red-then-green for missed defects, add NEW commits (no history rewrite), then rerun the item's tests in every mode on the committed tree through 'node {{agents:config-dir}}/scripts/heavy.mjs --cache -- <cmd>' so the reviewer reuses that pass. Return the full report (all commits since main).\nREVIEW:\n${JSON.stringify(review, null, 1)}\nPREVIOUS REPORT:\n${JSON.stringify(impl, null, 1)}`

function integratePrompt(it, impl, review) {
  const wt = impl.worktree_path, br = impl.branch
  // the last commit of the implementer's report is the tip the reviewer judged; a pre-approved item has no commits, so it never skips
  const commits = impl.commits || []
  const reviewedTip = commits.length ? commits[commits.length - 1].sha : ''
  const listed = (impl.tests_to_rerun || []).join(' ')
  // an approval may list problems (minors, and late ones from code a fix did not touch, any severity): the integrator
  // fixes every one before it rebases
  const followUps = (review && review.problems) || []
  const minorText = followUps.length ? `\n0. First fix these review problems (minor ones and late ones from code the fix did not touch) in new commits, then rerun the tests they touch: ${JSON.stringify(followUps, null, 1)}` : ''
  return `${RULES}\n\n${PARTEXT}\n\nYOU ARE THE INTEGRATOR for ${it.id} (${it.title}): approved branch ${br} in ${wt}. Other integrators merge concurrently; main moves under you. In order:${minorText}
1. cd ${wt}; 'git status --short' must be clean (else status failed). 'git rebase main'. Conflicts: read both sides ('git diff --diff-filter=U', 'git log main -5 -- <file>'), keep BOTH intents; same behaviour twice -> keep one; docs: keep both, renumber, counts fixed once at the end; generated/binary files: regenerate, do not hand-merge. A design collision you cannot judge: 'git rebase --abort', status needs_owner, question in summary.
2. Rebuild caches before any test: ${A.CACHE_REBUILD}.
3. ${reviewedTip ? `If 'git rev-parse HEAD' now equals the reviewed tip ${reviewedTip} (main had not moved and the rebase changed nothing), skip this step: the reviewed tree is the merged tree and the implementer and reviewer already ran its tests. Otherwise: ` : ''}NEW tests (${A.TESTS_NEW}) in every mode; TOUCHED tests (${A.TESTS_TOUCHED}) plus the implementer's list (${listed}). Run them with the parallel runner; judge every line.
4. Red test: rerun ALONE once; green = load flake (record). Red again: 'git worktree add --detach /tmp/base-${it.id} main', bootstrap it, run the test there, remove it. Red on main = pre-existing (record, do not fix). Green on main = regression: fix at the root in a new commit, rerun. Never weaken an assertion.
5. Merge ONLY with: ${A.MERGE_ENV} bash ${A.SKILL_SCRIPTS}/merge_item.sh ${br} . Exit 0 = merged. Exit 12 MAIN_MOVED: rebase again, rebuild caches, rerun NEW tests plus tests touched by the new main commits, retry until merged. Exit 11 MISSING_REF/MERGE_BASE_FAILED: the branch or base does not exist; do not retry, status failed with the printed line. Exit 10/13: report the printed error.
6. Verify 'git -C ${A.MAIN} log --oneline -1' shows your tip, THEN (separate commands, never chained to the merge): git -C ${A.MAIN} worktree remove ${wt} (no --force: if it refuses, report the leftover files) ; git -C ${A.MAIN} worktree prune ; git -C ${A.MAIN} branch -d ${br}
7. Return the structured report; summary = what the ledger needs.`
}

function compact(r, it, integ) {
  const impl = (r && r.impl) || {}
  return {
    id: it.id, status: integ ? integ.status : (r ? r.status : 'impl_failed'), merged: integ ? integ.merged : false,
    tip: integ ? integ.main_tip : undefined, rounds: r ? r.rounds : undefined, branch: impl.branch, worktree: impl.worktree_path,
    commits: (impl.commits || []).map(c => c.sha),
    integration: integ ? { conflicts: integ.conflicts_resolved, flakes: integ.flakes, preexisting: integ.preexisting_failures, fixed: integ.regressions_fixed, note: (integ.summary || '').slice(0, 600) } : undefined,
    concerns: String(impl.open_concerns || '').slice(0, 500),
    // what the coordinator needs to relaunch a not-approved item with args[].resume, or to judge a stale, wrong or blocked one
    resume: r && r.status === 'not_approved' ? { impl: r.impl, review: r.review } : undefined,
    evidence: r && ['stale', 'wrong', 'blocked'].includes(r.status) ? { evidence: impl.evidence, deviations: impl.deviations, not_verified: impl.not_verified } : undefined,
  }
}

const withAgent = it => (it.agent ? { agentType: it.agent } : {})
const results = await pipeline(
  args,
  it => it.pre
    ? Promise.resolve({ worktree_path: it.pre.worktree_path, branch: it.pre.branch, status: 'done', commits: [], red_runs: [], green_runs: [], tests_to_rerun: it.pre.tests || [], deviations: '', open_concerns: '', preapproved: true })
    : it.resume
    ? agent(fixPrompt(it, it.resume.impl, it.resume.review), { phase: 'Fix', label: `fix:${it.id}:resume`, schema: IMPL, ...MODELS.implement, ...withAgent(it) })
    : agent(implPrompt(it), { phase: 'Implement', label: `impl:${it.id}`, schema: IMPL, isolation: 'worktree', ...MODELS.implement, ...withAgent(it) }),
  async (impl, it) => {
    if (!impl) return { item: it, status: 'impl_failed' }
    if (impl.status !== 'done') return { item: it, status: impl.status, impl }
    if (impl.preapproved) return { item: it, status: 'approved', impl, rounds: 0 }
    let cur = impl, rev = null, previous = null
    for (let round = 1; round <= MAX_REVIEW_ROUNDS; round++) {
      rev = await agent(reviewPrompt(it, cur, round, previous), { phase: 'Review', label: `review:${it.id}:r${round}`, schema: REVIEW, agentType: 'reviewer', ...MODELS.review })
      if (!rev) break
      if (rev.approve) return { item: it, status: 'approved', impl: cur, review: rev, rounds: round }
      if (round === MAX_REVIEW_ROUNDS) break
      const fixed = await agent(fixPrompt(it, cur, rev), { phase: 'Fix', label: `fix:${it.id}:r${round}`, schema: IMPL, ...MODELS.implement, ...withAgent(it) })
      if (!fixed) break
      // the re-review reads only what this fix added on top of the reviewed head
      previous = { review: rev, reviewedShas: (cur.commits || []).map(commit => commit.sha) }
      cur = fixed
    }
    return { item: it, status: 'not_approved', impl: cur, review: rev }
  },
  async (r, it) => {
    if (!r || r.status !== 'approved') return compact(r, it, null)
    const integ = await agent(integratePrompt(it, r.impl, r.review),{ phase: 'Integrate', label: `integrate:${it.id}`, schema: INTEG, ...MODELS.integrate })
    return compact(r, it, integ)
  },
)
return results

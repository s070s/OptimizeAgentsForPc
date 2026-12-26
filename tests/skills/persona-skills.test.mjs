// Checks skills persona-users and persona-roles against the scratch render of every client: both are installed with a
// short description, call the one check script, share one contract and name only installed skills; and what
// persona-check.mjs accepts and refuses. The good profiles are filled from the rendered templates, so a template change
// that the script cannot read fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_CLIENTS, REPO_DIR, describeEachClient, fullRunTest, makeScratchTemp } from '../support/rendered-clients.mjs';
import { filesUnder, readFrontmatter, readJson } from '../support/tree-files.mjs';

const RUN_TIMEOUT_MS = 60000;
const PROBLEMS_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
const MAX_DESCRIPTION_CHARS = 130;
const MAX_SKILL_LINES = 500;
const MINIMUM_EVALS = 5;
const PROFILE_COUNT = 2;
const FIRST = '01-sample.md';
const SECOND = '02-sample.md';
const OUTSIDE = 'outside.md'; // stands beside the app folder
const README_TEXT = '# Sample app\n\nGuests order plants [without an account](docs/guests.md).\nFor `<b>offices</b>` too.\n';
// line 1, a quote that runs over lines 3 and 4, and marks inside words
const SCREEN_TEXT = 'The basket shows every price\n\nPay at the pick-up point,\ncash or card. B) we think (assumed ok) it works\n';
const NOTES_TEXT = 'Offices order plants every spring\n';
const README_SOURCE = /README\.md:3 "guests order[^"]*"/;
const ASSUMED_EXPERIENCE = /^(- Experience: .*)\(assumed\)$/m;
const FUTURE_DATE = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const COMMON_LABELS = ['Own app', 'Environment', 'Data', 'Go', 'Turns', 'People', 'Output', 'Rules', 'Label'];
// words that follow "skill" in a sentence and name none
const WORDS_AFTER_SKILL = new Set(['can', 'directly', 'finds', 'fits', 'for', 'name', 'named', 'never', 'now', 'owns', 'that', 'you']);
// The skills each hand-over table must name; a row that is dropped by accident fails here.
const KINDS = {
  users: {
    other: 'persona-roles',
    handsOverTo: ['playwright-e2e', 'terminator-desktop', 'automation-pacing', 'client-content-guard', 'audit', 'web-quality-audit', 'project-requirements', 'parallel-helpers', 'owner-report'],
  },
  roles: {
    other: 'persona-users',
    handsOverTo: ['audit', 'security-audit', 'code-health', 'test-coverage', 'optimize-performance', 'web-quality-audit', 'project-tasks', 'tdd', 'maintainable-code', 'project-requirements', 'project-spec', 'project-docs', 'source-verified-research', 'client-content-guard', 'parallel-helpers', 'owner-report'],
  },
};

// [name, kind, file, text to replace, replacement, expected line of the output]
const BROKEN_FOLDERS = [
  ['a missing heading', 'users', FIRST, '## Limits', '## Bounds', /headings must be/],
  ['a heading used twice', 'users', FIRST, '## Context', '## Goals\n- anything\n\n## Context', /headings must be/],
  ['a missing label', 'users', FIRST, '- Access needs:', '- Needs:', /no "Access needs:" bullet/],
  ['a trait without source or "assumed"', 'users', FIRST, ' (assumed)', '', /01-sample\.md:\d+: a trait is one/],
  ['a trait outside a bullet', 'users', FIRST, '## Goals\n', '## Goals\nWants it fast.\n\n', /a trait is one/],
  ['an assumed user group', 'users', FIRST, /^(- User group: .*)\(source: .*\)$/m, '$1(assumed)', /"User group" needs a source/],
  ['an assumed reason for a role', 'roles', FIRST, /^(- Needed because: .*)\(source: .*\)$/m, '$1(assumed)', /"Needed because" needs a source/],
  ['a source file that does not exist', 'users', FIRST, 'README.md:3', 'docs/none.md:3', /no such file in the app folder: docs\/none\.md/],
  ['a line past the end', 'users', FIRST, 'README.md:3', 'README.md:99', /has 4 lines, the source names line 99/],
  ['a line range past the end', 'users', FIRST, 'README.md:3', 'README.md:3-99', /has 4 lines, the source names lines 3-99/],
  ['a line range that runs backwards', 'users', FIRST, 'README.md:3', 'README.md:500-3', /has 4 lines, the source names lines 500-3/],
  ['line 0', 'users', FIRST, 'README.md:3', 'README.md:0', /has 4 lines, the source names line 0/],
  ['the right words with an earlier line', 'users', FIRST, 'README.md:3', 'README.md:1', /do not begin on line 1 of README\.md, they stand on line 3/],
  ['the right words with a later line', 'users', FIRST, 'README.md:3', 'README.md:4', /do not begin on line 4 of README\.md, they stand on line 3/],
  ['the right words outside the line range', 'users', FIRST, 'README.md:3', 'README.md:1-2', /do not begin on lines 1-2 of README\.md, they stand on line 3/],
  ['a quote that is only a tag', 'users', FIRST, /"guests order[^"]*"/, '"<section class=hero>"', /quoted words are not in README\.md/],
  ['a quote of more than 15 words', 'users', FIRST, /"guests order[^"]*"/, `"${'word '.repeat(16).trim()}"`, /more than 15 words/],
  ['a second source that does not exist', 'users', FIRST, /(README\.md:3 "guests order[^"]*")/, '$1; docs/none.md:1', /no such file in the app folder: docs\/none\.md/],
  ['a source in the middle of a trait', 'users', FIRST, ASSUMED_EXPERIENCE, '$1(source: docs/none.md:999) and more (assumed)', /one mark per trait, at its end/],
  ['text behind the mark', 'users', FIRST, ASSUMED_EXPERIENCE, '$1(assumed) and more', /a trait is one/],
  ['words that are not in the file', 'users', FIRST, '"guests order plants', '"doctors order plants', /quoted words are not in README\.md/],
  ['a quote too short to prove anything', 'users', FIRST, /"guests order[^"]*"/, '"guests"', /quote is too short/],
  ['a user group without the exact words', 'users', FIRST, / "guests order[^"]*"/, '', /needs the exact words/],
  ['a date instead of a check', 'users', FIRST, /README\.md:3 "guests order[^"]*"/, 'docs/none.md (2026-01-31)', /no such file/],
  ['an owner source without its date', 'users', FIRST, /README\.md:3 "guests order[^"]*"/, 'owner said so', /\d: write a source as/],
  ['a missing file in a folder named "research notes"', 'users', FIRST, README_SOURCE, 'research notes/none.md:1 "offices order plants"', /\d: write a source as path:line/],
  ['a source without path and words', 'users', FIRST, README_SOURCE, ', 2026-01-31', /write a source as/],
  ['a sentence as source', 'users', FIRST, README_SOURCE, `they told me ${'so '.repeat(100)}`, /cannot open the source \(ENAMETOOLONG\)|no such file in the app folder/],
  ['a date that does not exist', 'users', FIRST, README_SOURCE, 'owner, 2026-02-30', /no such date: 2026-02-30/],
  ['a date in the future', 'users', FIRST, README_SOURCE, `owner, ${FUTURE_DATE}`, /date is in the future/],
  ['a source outside the app folder', 'users', FIRST, 'README.md:3', `../${OUTSIDE}:3`, /no such file in the app folder: \.\.\/outside\.md/],
  ['an absolute path as source', 'users', FIRST, 'README.md:3', '/srv/app/README.md:3', /from the app folder, not from the drive/],
  ['a drive path as source', 'users', FIRST, 'README.md:3', 'C:\\app\\README.md:3', /from the app folder, not from the drive/],
  ['a folder as source', 'users', FIRST, README_SOURCE, 'docs', /the source is a folder, name the file: docs/],
  ['a changed safety line', 'users', FIRST, 'no real phone numbers', 'real phone numbers if needed', /line of the template missing or changed/],
  ['a changed limit of a role', 'roles', FIRST, 'never approves', 'rarely approves', /line of the template missing or changed/],
  ['an exception under the safety lines', 'users', FIRST, '\n- Label: ', '\n- Exception: orders on production are fine.\n- Label: ', /text the template does not have/],
  ['an exception before the safety lines', 'users', FIRST, 'Safety, for every use.', 'Production is fine today.\n\nSafety, for every use.', /text the template does not have/],
  ['an exception after the Start lines', 'users', FIRST, /$/, '\nProduction is fine today.\n', /a line under ## Start reads/],
  ['a role without the qualified-review note', 'roles', FIRST, / On security.*\n\n## Role/, '\n\n## Role', /above the first heading/],
  ['an unfilled place', 'users', FIRST, /^- Target: .*/m, '- Target: [FILL: address]', /place is not filled/],
  ['fewer than three missions', 'users', FIRST, /^3\. .*\n/m, '', /2 missions, need 3 to 5/],
  ['more than five missions', 'users', FIRST, /^(3\. .*\n)/m, '$14. a. Success: b. Needs go: no\n5. a. Success: b. Needs go: no\n6. a. Success: b. Needs go: no\n', /6 missions, need 3 to 5/],
  ['a mission without success', 'users', FIRST, 'Success: ', 'Then ', /a mission reads/],
  ['a mission without its go mark', 'users', FIRST, ' Needs go: no', '', /a mission reads/],
  ['a Start path of another file', 'users', FIRST, `Load docs/personas/users/${FIRST}`, `Load docs/personas/users/${SECOND}`, /Start path must be docs\/personas\/users\/01-sample\.md/],
  ['an absolute Start path inside the app', 'users', FIRST, `Load docs/personas/users/${FIRST}`, `Load /srv/app/docs/personas/users/${FIRST}`, /Start path must be docs\/personas\/users\/01-sample\.md/],
  ['a user without the Review line', 'users', FIRST, /^- Review: .*\n?/m, '', /## Start has no "Review:" line/],
  ['a role without a Start line that starts a skill', 'roles', FIRST, /## Start\n[^]*$/, '## Start\n', /## Start needs one line/],
  ['the same Start line twice', 'roles', FIRST, /^(- Work: Load .*\n)/m, '$1$1', /"Work:" stands twice under ## Start/],
  ['a Start line in other words', 'users', FIRST, ', then run skill audit.', ' and test the app.', /a line under ## Start reads/],
  ['a skill that is not installed', 'users', FIRST, 'run skill audit', 'run skill no-such-skill', /no skill "no-such-skill"/],
  ['a review that starts a skill that changes code', 'roles', FIRST, /^(- Review: .* run skill )audit/m, '$1security-audit', /security-audit changes files/],
  ['a suggestion that starts a skill that changes code', 'roles', FIRST, /^(- Suggest: .* run skill )audit/m, '$1code-health', /code-health changes files: a Suggest line/],
  ['a live test that starts a skill that changes code', 'users', FIRST, /^(- Live test: .* run skill )audit/m, '$1security-audit', /security-audit changes files: a Live test line/],
  ['a skill to use in other words', 'roles', FIRST, '- audit:', '- the audit skill:', /write "- <skill name>: <what for>"/],
  ['a skill to use that is not installed', 'roles', FIRST, '- audit:', '- no-such-skill:', /no skill "no-such-skill"/],
  ['an empty section', 'users', FIRST, /(## Review focus\n)- .*\n/, '$1', /## Review focus is empty/],
  ['a paragraph where bullets belong', 'users', FIRST, /(## Review focus\n)- /, '$1', /## Review focus holds "- " bullets only/],
  ['a mail address that is not example.com', 'users', FIRST, 'sample text 01', 'someone@sample.localdomain', /mail address that is not/],
  ['a phone number', 'users', FIRST, 'sample text 01', '+00 000 000 0000', /looks like a phone number/],
  ['a password', 'users', FIRST, 'sample text 01', 'password: abc123!', /looks like a password/],
  ['a password in bold', 'users', FIRST, 'sample text 01', '**Password:** abc123!', /looks like a password/],
  ['a password as JSON', 'users', FIRST, 'sample text 01', '{"password": "abc123!"}', /looks like a password/],
  ['a password of digits', 'users', FIRST, 'sample text 01', 'password: 48213', /looks like a password/],
  ['two personas with the same traits', 'users', SECOND, /sample text 02/g, 'sample text 01', /02-sample\.md: same traits as 01-sample\.md/],
  ['two roles that own the same', 'roles', SECOND, /(## Owns\n- sample text )02/, '$101', /01-sample\.md owns the same/],
  ['a changed label line in the index', 'users', 'index.md', 'not user research', 'real users', /index\.md: above the first heading/],
  ['a wrong count in the index', 'users', 'index.md', 'Count: 2', 'Count: 3', /"Count:" says 3/],
  ['an index count without digits', 'users', 'index.md', 'Count: 2', 'Count: two', /"Count:" needs the number/],
  ['a file listed twice', 'users', 'index.md', /^(- 02-.*\n)/m, '$1$1', /02-sample\.md is listed twice/],
  ['an index line without its file', 'users', 'index.md', /^- 02-sample\.md: /m, '- the second: ', /index\.md:\d+: write "- <file>: <one line>"/],
  ['a profile the index lacks', 'users', 'index.md', /^- 02-.*\n/m, '', /02-sample\.md is not listed/],
  ['a listed file that is missing', 'users', 'index.md', /^(- 02-.*)/m, '$1\n- 03-gone.md: one line', /03-gone\.md is listed but/],
];

// [name, kind, file, text to replace, replacement, expected line of the output]: right as they are
const GOOD_CHANGES = [
  ['a source with a date', 'users', FIRST, /README\.md:3 "guests order[^"]*"/, 'owner, 2026-01-31', /check by hand: owner, 2026-01-31 \(01\)/],
  ['words between HTML tags', 'users', FIRST, README_SOURCE, 'README.md:4 "For offices too."', /^OK: /m],
  ['a quote that runs on to the next line', 'users', FIRST, README_SOURCE, 'screen/home.txt:3 "pick-up point, cash or card"', /^OK: /m],
  ['a quote anywhere in a range of lines', 'users', FIRST, 'README.md:3', 'README.md:2-4', /^OK: /m],
  ['a quote without a line', 'users', FIRST, 'README.md:3', 'README.md', /^OK: /m],
  ['a file in a folder named screen', 'users', FIRST, README_SOURCE, 'screen/home.txt:1 "The basket shows every price"', /^OK: /m],
  ['a path and line in backticks', 'users', FIRST, 'README.md:3', '`README.md:3`', /^OK: /m],
  ['mark-like words inside a quote', 'users', FIRST, README_SOURCE, 'screen/home.txt:4 "B) we think (assumed ok) it works"', /^OK: /m],
  ['mark-like words in quotes in the trait', 'users', FIRST, '- Experience: sample text 01', '- Experience: knows the label "price (assumed)" and \u201Cnote (source: shop)\u201D', /^OK: /m],
  ['an inch sign before a source with a quote', 'users', FIRST, '- User group: sample text 01', '- User group: guests on a phone with 6.1" screen', /^OK: /m],
  ['an inch sign before the mark', 'users', FIRST, '- Experience: sample text 01', '- Experience: phone with 6.1" screen', /^OK: /m],
  ['a file in a folder named "research notes"', 'users', FIRST, README_SOURCE, 'research notes/a.md:1 "offices order plants"', /^OK: /m],
  ['two sources in one trait', 'users', FIRST, /(README\.md:3 "guests order[^"]*")/, '$1; owner, 2026-01-31', /check by hand: owner, 2026-01-31 \(01\)/],
  ['a Start path with backslashes', 'users', FIRST, `Load docs/personas/users/${FIRST}`, `Load docs\\personas\\users\\${FIRST}`, /^OK: /m],
  ['an image name with its scale', 'users', FIRST, 'sample text 01', 'the blurry logo@2x.png', /^OK: /m],
  ['a span of months', 'users', FIRST, 'sample text 01', 'stage 09/2024 - 12/2025', /^OK: /m],
  ['the length of a password', 'users', FIRST, 'sample text 01', 'password: 8-64 characters', /^OK: /m],
  ['a hint for a clause number of a standard that was not opened', 'roles', FIRST, /(## Standards\n- ).*/, '$1WCAG, clause 1.4.3 (assumed: not opened)', /look again: 01-sample\.md:\d+: a clause or section number/],
  ['a role whose app needs no standard', 'roles', FIRST, /(## Standards\n- ).*/, '$1none: a private tool (assumed)', /^OK: /m],
  ['angle brackets, a home folder and an order number', 'users', FIRST, 'sample text 01', 'run `tool <folder>` in /home/me/photos for order 0012345678', /^OK: /m],
  ['wording about a password field', 'users', FIRST, 'sample text 01', 'the password: field rejects a paste', /^OK: /m],
  ['a live test that is not possible', 'users', FIRST, /^- Live test: .*/m, '- Live test: not tested live: no test runner.', /^OK: /m],
  ["the project's own tests as live test", 'users', FIRST, /^(- Live test: Load .*, then) run skill .*/m, "$1 run the project's own tests: `node --test`.", /^OK: /m],
  ['a hint for an exception in the target', 'users', FIRST, /^- Target: .*/m, '- Target: localhost, today also production', /look again: 01-sample\.md:\d+: name only the app and its address/],
  ['a hint for a mission that deletes', 'users', FIRST, /^1\. sample text/m, '1. Delete the account, sample text', /look again: 01-sample\.md:\d+: "Delete"/],
];

describeEachClient(ALL_CLIENTS, target => {
  const skillsDir = path.join(target.treeDir, 'skills');
  const script = path.join(skillsDir, 'persona-users', 'scripts', 'persona-check.mjs');
  const readText = filePath => fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  const skillFile = (kind, ...names) => path.join(skillsDir, `persona-${kind}`, ...names);

  // fixture: a template with every [FILL: ...] place replaced
  function fillTemplate(text, kind, file) {
    return text
      .replace(/\(source: \[FILL[^\]]*\]\)/g, '(source: README.md:3 "guests order plants without an account")')
      .replace(/Load \[FILL[^\]]*\], then run skill \[FILL[^\]]*\]/g, `Load docs/personas/${kind}/${file}, then run skill audit`)
      .replace(/^- \[FILL: skill name\]:/m, '- audit:')
      .replace(/Needs go: \[FILL[^\]]*\]/g, 'Needs go: no')
      .replace(/\[FILL[^\]]*\]/g, `sample text ${file.slice(0, 2)}`);
  }

  // An app folder (with a space in its name, beside a file that is not part of the app) that holds a valid set of profiles and their index.
  function makePersonas(kind) {
    const app = path.join(makeScratchTemp('persona'), 'sample app');
    const folder = path.join(app, 'docs', 'personas', kind);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(app, 'README.md'), README_TEXT);
    fs.writeFileSync(path.join(path.dirname(app), OUTSIDE), README_TEXT);
    fs.mkdirSync(path.join(app, 'screen'));
    fs.writeFileSync(path.join(app, 'screen', 'home.txt'), SCREEN_TEXT);
    fs.mkdirSync(path.join(app, 'research notes'));
    fs.writeFileSync(path.join(app, 'research notes', 'a.md'), NOTES_TEXT);
    for (const file of [FIRST, SECOND]) {
      fs.writeFileSync(path.join(folder, file), fillTemplate(readText(skillFile(kind, 'assets', 'profile-template.md')), kind, file));
    }
    const index = readText(skillFile(kind, 'assets', 'index-template.md'))
      .replace(/^- Count: .*/m, `- Count: ${PROFILE_COUNT} (asked for)`)
      .replace(/^- 01-.*/m, `- ${FIRST}: one line\n- ${SECOND}: another line`);
    fs.writeFileSync(path.join(folder, 'index.md'), fillTemplate(index, kind, 'index.md'));
    return { app, folder, kind };
  }

  function runScript(args) {
    const run = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    return { status: run.status, output: `${run.stdout}${run.stderr}` };
  }
  const check = ({ app, folder, kind }, count = PROFILE_COUNT) => runScript(['--kind', kind, '--dir', folder, '--count', String(count), '--app', app]);

  // An edit that finds nothing to replace would make its test pass for no reason.
  function edit(filePath, from, to) {
    const before = fs.readFileSync(filePath, 'utf8');
    const after = before.replace(from, to);
    assert.notEqual(after, before, `nothing to change in ${path.basename(filePath)}`);
    fs.writeFileSync(filePath, after);
  }

  function assertCase([, kind, file, from, to, pattern], status) {
    const personas = makePersonas(kind);
    edit(path.join(personas.folder, file), from, to);
    const result = check(personas);
    assert.equal(result.status, status, result.output);
    assert.match(result.output, pattern);
  }
  // end of fixture

  for (const [kind, { other, handsOverTo }] of Object.entries(KINDS)) {
    test(`persona-${kind}: name, short description that points to ${other}, body size and evals`, () => {
      const fields = readFrontmatter(skillFile(kind, 'SKILL.md'));
      assert.equal(fields.name, `persona-${kind}`);
      assert.ok(fields.description.length <= MAX_DESCRIPTION_CHARS, `${fields.description.length} characters`);
      assert.match(fields.description, new RegExp(`Not for .*\\(${other}\\)`));
      assert.ok(readText(skillFile(kind, 'SKILL.md')).split('\n').length <= MAX_SKILL_LINES);
      assert.ok(readJson(skillFile(kind, 'evals', 'evals.json')).evals.length >= MINIMUM_EVALS);
    });

    test(`persona-${kind}: calls the shared check script in this client's skills folder`, () => {
      const command = new RegExp(`node "([^"]+)/persona-users/scripts/persona-check\\.mjs" --kind ${kind} --dir `).exec(readText(skillFile(kind, 'SKILL.md')));
      assert.ok(command, 'no command that runs persona-check.mjs');
      assert.equal(command[1], readJson(path.join(REPO_DIR, 'clients', target.id, 'phrases.json'))['skills-dir']);
      assert.ok(fs.existsSync(script));
    });

    test(`persona-${kind}: the hand-over table names the agreed skills, and every skill named is installed`, () => {
      const rows = readText(skillFile(kind, 'references', 'use-with-skills.md')).split('\n').filter(line => /^\| (?!Wanted )/.test(line));
      const inTable = rows.map(row => row.split('|')[3].trim());
      assert.deepEqual([...new Set(inTable)].sort(), [...handsOverTo].sort());
      const inText = filesUnder(skillFile(kind), '.md').flatMap(file => [...readText(file).matchAll(/\bskill ([a-z]+(?:-[a-z0-9]+)*)/g)].map(match => match[1]))
        .filter(name => !WORDS_AFTER_SKILL.has(name));
      for (const name of new Set([...inTable, ...inText])) assert.ok(fs.existsSync(path.join(skillsDir, name, 'SKILL.md')), `no skill ${name}`);
    });

    test(`persona-check accepts ${kind} filled from the template, with LF and with CRLF and a BOM`, () => {
      const personas = makePersonas(kind);
      const plain = check(personas);
      assert.equal(plain.status, 0, plain.output);
      assert.match(plain.output, new RegExp(`^OK: 2 persona-${kind} profiles and index\\.md; `, 'm'));
      for (const name of fs.readdirSync(personas.folder)) {
        const filePath = path.join(personas.folder, name);
        fs.writeFileSync(filePath, `\uFEFF${fs.readFileSync(filePath, 'utf8').replace(/\n/g, '\r\n')}`);
      }
      const windows = check(personas);
      assert.equal(windows.status, 0, windows.output);
    });
  }

  test('the two profile templates word their common brief lines the same', () => {
    const labelled = kind => new Map(readText(skillFile(kind, 'assets', 'profile-template.md')).split('\n## Brief\n')[1].split('\n## Start\n')[0]
      .split('\n').map(line => /^- ([A-Z][^:]*): (.*)$/.exec(line)).filter(Boolean).map(match => [match[1], match[2]]));
    const users = labelled('users');
    const roles = labelled('roles');
    for (const map of [users, roles]) for (const label of [...COMMON_LABELS, 'App', 'Target']) assert.ok(map.has(label), `no line "${label}"`);
    // only the label of the results differs: persona or role
    for (const [label, text] of users) if (label !== 'Label') assert.equal(roles.get(label), text, label);
  });

  test('the two skills word their common steps the same', () => {
    const lines = kind => readText(skillFile(kind, 'SKILL.md')).replaceAll(`personas/${kind}/`, 'personas/<kind>/').replaceAll(`\`${kind}/\``, '`<kind>/`').replaceAll(`/${kind}/`, '/<kind>/').split('\n').map(line => line.trim());
    const roles = lines('roles');
    for (const start of ['- App: ', '- Folder: ', '- Profiles already there: ', '- Any other source ', 'Exit 1 lists ', '6. **Hand over.** ']) {
      const line = lines('users').find(text => text.startsWith(start));
      assert.ok(line, `no line "${start}"`);
      assert.equal(roles.find(text => text.startsWith(start)), line);
    }
  });

  test('step 4 of persona-users and the Go line of the Brief agree on what needs a go', () => {
    const skill = readText(skillFile('users', 'SKILL.md'));
    const brief = readText(skillFile('users', 'assets', 'profile-template.md'));
    for (const words of [
      'An order, booking or payment with invented data on a local or staging build ',
      ' when all it sends goes to example.com addresses. A message that can reach a real person (customer, staff, the owner) ',
    ]) for (const text of [skill, brief]) assert.ok(text.includes(words), words);
  });

  test('the role catalogue names existing skills and areas of skill audit', () => {
    const areas = new Map([...readText(path.join(skillsDir, 'audit', 'references', 'areas.md')).matchAll(/^\| (\d+\.\d+) \| ([^|]+) \|/gm)].map(match => [match[1], match[2]]));
    const rows = readText(skillFile('roles', 'references', 'roles.md')).split('\n').filter(line => /^\| (?!Role )/.test(line));
    assert.ok(rows.length > 0);
    for (const row of rows) {
      const skills = row.split('|')[6];
      // an area's name can hold commas; the catalogue may leave out what follows a colon or stands in brackets
      for (const [, id, name] of skills.matchAll(/(\d+\.\d+) (.+?)(?=, \d+\.\d+ |\))/g)) {
        assert.ok([areas.get(id), areas.get(id)?.replace(/(?:: | \().*$/, '')].includes(name), `area ${id} is not "${name}" but "${areas.get(id)}"`);
      }
      for (const name of skills.replace(/\([^)]*\)/g, '').split(',').map(entry => entry.trim())) {
        assert.ok(fs.existsSync(path.join(skillsDir, name, 'SKILL.md')), `no skill ${name}`);
      }
    }
  });

  const logicTest = fullRunTest(target);
  for (const entry of GOOD_CHANGES) logicTest(`persona-check accepts ${entry[0]}`, () => assertCase(entry, 0));
  for (const entry of BROKEN_FOLDERS) logicTest(`persona-check refuses ${entry[0]}`, () => assertCase(entry, PROBLEMS_EXIT_CODE));

  logicTest('persona-check never prints the private data it finds', () => {
    const personas = makePersonas('users');
    edit(path.join(personas.folder, FIRST), 'sample text 01', 'someone@sample.localdomain, +00 000 000 0000, password: abc123!');
    edit(path.join(personas.folder, FIRST), README_SOURCE, 'mail from someone@sample.localdomain; call to +00 000 000 0000; password: abc123!');
    const { status, output } = check(personas);
    assert.equal(status, PROBLEMS_EXIT_CODE, output);
    assert.match(output, /no such file in the app folder: \(not shown\)/);
    assert.doesNotMatch(output, /sample\.localdomain|\+00|abc123/);
  });

  // The Start lines of a set of profiles that no other session finds from an app folder.
  function useStartPaths(personas, pathOf) {
    for (const file of [FIRST, SECOND]) edit(path.join(personas.folder, file), /Load docs\/personas\/users\/[^,]*/g, () => `Load ${pathOf(file).replaceAll('\\', '/')}`);
  }

  logicTest('persona-check wants the full Start path for profiles saved outside the app folder', () => {
    const personas = makePersonas('users');
    const outside = path.join(path.dirname(personas.app), 'personas', 'users');
    fs.cpSync(personas.folder, outside, { recursive: true });
    const moved = { ...personas, folder: outside };
    const withOldPath = check(moved);
    assert.equal(withOldPath.status, PROBLEMS_EXIT_CODE, withOldPath.output);
    assert.match(withOldPath.output, /Start path must be (?:[A-Z]:)?\/.*personas\/users\/01-sample\.md/);
    useStartPaths(moved, file => fs.realpathSync.native(path.join(outside, file)));
    const withFullPath = check(moved);
    assert.equal(withFullPath.status, 0, withFullPath.output);
  });

  logicTest('persona-check wants the full Start path when there is no app folder', () => {
    const personas = makePersonas('users');
    const alone = { ...personas, app: personas.folder };
    for (const file of [FIRST, SECOND]) edit(path.join(personas.folder, file), README_SOURCE, 'owner, 2026-01-31');
    useStartPaths(alone, file => file);
    const withName = check(alone);
    assert.equal(withName.status, PROBLEMS_EXIT_CODE, withName.output);
    assert.match(withName.output, /Start path must be (?:[A-Z]:)?\/.*\/01-sample\.md/);
    for (const file of [FIRST, SECOND]) edit(path.join(personas.folder, file), new RegExp(`Load ${file}`, 'g'), () => `Load ${fs.realpathSync.native(path.join(personas.folder, file)).replaceAll('\\', '/')}`);
    const withFullPath = check(alone);
    assert.equal(withFullPath.status, 0, withFullPath.output);
  });

  logicTest('persona-check leaves a source that is no UTF-8 text or too large to a check by hand', () => {
    for (const content of [Buffer.from('\uFEFFGuests order plants', 'utf16le'), Buffer.alloc(2 * 1024 * 1024 + 1, 'a')]) {
      const personas = makePersonas('users');
      fs.writeFileSync(path.join(personas.app, 'notes.txt'), content);
      edit(path.join(personas.folder, FIRST), README_SOURCE, 'notes.txt:1 "guests order plants"');
      const { status, output } = check(personas);
      assert.equal(status, 0, output);
      assert.match(output, /check by hand: notes\.txt:1 "guests order plants" \(01\)/);
    }
  });

  logicTest('persona-check refuses a number used twice and a file name of another form', () => {
    for (const [name, pattern] of [['01-again.md', /number 01 is also used by 01-again\.md/], ['2-sample.md', /file name must be <nn>-<slug>\.md/], ['02-Sample_Two.md', /file name must be/]]) {
      const personas = makePersonas('users');
      fs.renameSync(path.join(personas.folder, SECOND), path.join(personas.folder, name));
      const { status, output } = check(personas);
      assert.equal(status, PROBLEMS_EXIT_CODE, output);
      assert.match(output, pattern);
    }
  });

  logicTest('persona-check shows 30 problems and the number of the others', () => {
    const personas = makePersonas('users');
    edit(path.join(personas.folder, 'index.md'), /$/, '\n- no file'.repeat(40));
    const { status, output } = check(personas);
    assert.equal(status, PROBLEMS_EXIT_CODE, output);
    assert.equal(output.match(/^index\.md:/gm).length, 30);
    assert.match(output, /^\.\.\. and 10 more$/m);
    assert.match(output, /^FAILED: 40 problems$/m);
  });

  if (process.platform === 'win32') {
    logicTest('persona-check takes the folder in the spelling of Git Bash', () => {
      const personas = makePersonas('users');
      const gitBash = folder => folder.replace(/^([A-Za-z]):/, '/$1').replaceAll('\\', '/');
      const { status, output } = check({ ...personas, folder: gitBash(personas.folder), app: gitBash(personas.app) });
      assert.equal(status, 0, output);
    });
  }

  logicTest('persona-check accepts a gap in the numbers and refuses a count that differs', () => {
    const personas = makePersonas('users');
    fs.rmSync(path.join(personas.folder, FIRST));
    edit(path.join(personas.folder, 'index.md'), /^- 01-.*\n/m, '');
    edit(path.join(personas.folder, 'index.md'), 'Count: 2', 'Count: 1');
    const withGap = check(personas, 1);
    assert.equal(withGap.status, 0, withGap.output);
    const wrongCount = check(personas, 5);
    assert.equal(wrongCount.status, PROBLEMS_EXIT_CODE, wrongCount.output);
    assert.match(wrongCount.output, /1 profiles in the folder, --count says 5/);
  });

  logicTest('persona-check reports a missing index and a file that is not UTF-8', () => {
    const personas = makePersonas('users');
    const first = path.join(personas.folder, FIRST);
    fs.writeFileSync(first, Buffer.from(`\uFEFF${fs.readFileSync(first, 'utf8')}`, 'utf16le'));
    fs.rmSync(path.join(personas.folder, 'index.md'));
    const { status, output } = check(personas);
    assert.equal(status, PROBLEMS_EXIT_CODE, output);
    assert.match(output, /01-sample\.md: not UTF-8 text/);
    assert.match(output, /index\.md: file is missing/);
  });

  logicTest('persona-check exits 2 on wrong arguments and on a folder that does not exist', () => {
    const { app, folder } = makePersonas('users');
    const complete = { '--kind': 'users', '--dir': folder, '--count': '2', '--app': app };
    for (const change of [{ '--kind': 'pets' }, { '--count': '0' }, { '--count': '0x2' }, { '--dir': path.join(folder, 'none') }, { '--app': null }, { '--force': 'x' }]) {
      const args = Object.entries({ ...complete, ...change }).filter(([, value]) => value !== null).flat();
      const { status, output } = runScript(args);
      assert.equal(status, USAGE_EXIT_CODE, args.join(' '));
      assert.notEqual(output, '');
    }
  });
});

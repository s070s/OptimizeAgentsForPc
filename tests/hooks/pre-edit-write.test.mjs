// Checks that hooks/cc/pre-edit-write.js blocks edits that add check-silencing code or skip/focus tests.
// The silencer texts are built from parts, so this file itself contains none of them. It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { credentialPathCases, readClient } from '../core/pre-bash-cases.mjs';
import { REPO_DIR, SCRATCH_BASE, ALL_CLIENTS, describeEachClient, hookEnvironment, makeScratchTemp } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  // the hook's TEMP: a scratch folder, so no hook log reaches the real %TEMP%\<client>
  const HOOK_TEMP = makeScratchTemp('pre-edit-write-temp');
  // the hook also counts <LOCALAPPDATA>\Temp\<temp name> as the client's temp folder: a scratch one, so the repo's own
  // place in the real temp folder (a worktree there) does not make every file writable in plan mode
  const HOOK_LOCAL_APP_DATA = makeScratchTemp('pre-edit-write-local');
  const HOOK = path.join(target.treeDir, 'hooks', 'cc', 'pre-edit-write.js');
  // this client's temp folder name and the first config dir and temp folder of another client (client.json foreignRoots)
  const CLIENT = readClient(target.treeDir);
  const FOREIGN_CONFIG = CLIENT.foreignRoots.find(root => root.startsWith('~/')).slice(2);
  const FOREIGN_TEMP = CLIENT.foreignRoots.find(root => root.startsWith('<temp>/')).slice('<temp>/'.length);
  // the foreign config dir with its first name as Windows' 8.3 short name (.config -> CONFIG~1)
  const SHORT_FOREIGN_CONFIG = FOREIGN_CONFIG.split('/').map((name, index) => (index > 0 ? name
    : `${name.replace(/^\.+/, '').replace(/[.\s]/g, '').slice(0, 6).toUpperCase()}~1`)).join(path.sep);
  // a foreignRoots entry that is one environment variable ($CODEX_HOME): pointed at a scratch folder below
  const FOREIGN_VARIABLE = CLIENT.foreignRoots.find(root => /^\$[A-Za-z_]\w*$/.test(root)).slice(1);
  // A code file in the repo that is never created: its current content reads as empty.
  const CODE_FILE = path.join(REPO_DIR, 'tests', 'never-created.example.js').replace(/\\/g, '/');
  const HOOK_TIMEOUT_MS = 10000;

  const SKIP = '.sk' + 'ip(';
  const ONLY = '.on' + 'ly(';
  const TS_IGNORE = '// @ts-' + 'ignore';
  const TS_NOCHECK = '// @ts-' + 'nocheck';
  const ESLINT_OFF = '/* eslint-' + 'disable */';
  const EXCLUDED_IT = 'x' + 'it(';

  // Written content: [text, expected exit code].
  const WRITES = [
    [`test${SKIP});`, 2],
    [`it${SKIP}title, fn);`, 2],
    [`it${SKIP}name, async () => {});`, 2],
    [`test${SKIP}true, 'r');`, 2],
    [`test${SKIP}'t', () => {});`, 2],
    [`describe${SKIP}'suite', fn);`, 2],
    [`test${SKIP}browserName === 'webkit', 'r');`, 0],
    [`test${SKIP}isMobile, 'r');`, 0],
    [`test${ONLY}'t', fn);`, 2],
    [`${EXCLUDED_IT}'t', fn);`, 2],
    [`${TS_IGNORE}\nconst x = 1;`, 2],
    [`${ESLINT_OFF}\nconst x = 1;`, 2],
    ['const x = 1;\n', 0],
  ];

  // Edit and MultiEdit inputs: [name, tool_input fields, expected exit code].
  const EDITS = [
    ['edit swaps ts-ignore for ts-nocheck', { old_string: TS_IGNORE, new_string: TS_NOCHECK }, 2],
    ['edit keeps an existing ts-ignore', { old_string: `${TS_IGNORE}\nconst a = 1;`, new_string: `${TS_IGNORE}\nconst a = 2;` }, 0],
    ['multiedit with a null edit and a plain edit', { edits: [null, { old_string: 'a', new_string: 'b' }] }, 0],
    ['multiedit with null, a number and an added focus', { edits: [null, 7, { old_string: '', new_string: `test${ONLY}'x', fn)` }] }, 2],
    ['multiedit with edits: null', { edits: null, old_string: 'a', new_string: 'b' }, 0],
  ];

  // Silencers per language: [file extension, text, expected exit code]. Blocked ones first, clean counterpart after.
  const NOQA = '# no' + 'qa';
  const TYPE_IGNORE = 'x = f()  # type: ' + 'ignore';
  const PYLINT_OFF = '# pylint: ' + 'disable=C0114';
  const PYTEST_SKIP = '@pytest.mark.' + 'skip(reason="r")';
  const PYTEST_SKIPIF = '@pytest.mark.' + 'skipif(sys.platform == "win32", reason="r")';
  const UNITTEST_SKIP = '@unittest.' + 'skip("r")';
  const PRAGMA_OFF = '#pragma warning ' + 'disable CS0168';
  const FACT_SKIP = '[Fact(Ski' + 'p = "r")]';
  const THEORY_SKIP = '[Theory(Ski' + 'p = "r")]';
  const CS_IGNORE = '[Ig' + 'nore]';
  const RUST_IGNORE = '#[ig' + 'nore]';
  const RUST_ALLOW = '#[al' + 'low(dead_code)]';
  const GO_NOLINT = 'x := f() // no' + 'lint:errcheck';
  const GO_SKIP = 't.Sk' + 'ip("r")';
  const JAVA_DISABLED = '@Dis' + 'abled\nvoid t() {}';
  const JAVA_IGNORE = '@Ig' + 'nore\nvoid t() {}';
  const JAVA_SUPPRESS = '@Suppress' + 'Warnings("unchecked")\nvoid t() {}';
  const TS_EXPECT_ERROR = '// @ts-expect-' + 'error';
  const BIOME_OFF = '// biome-' + 'ignore lint/suspicious/noExplicitAny: r';
  const FIXME_TEST = 'test.fix' + 'me(\'t\', fn);';
  const FIXME_IT = 'it.fix' + 'me(\'t\', fn);';

  const LANGUAGE_WRITES = [
    ['.py', NOQA, 2],
    ['.py', TYPE_IGNORE, 2],
    ['.py', PYLINT_OFF, 2],
    ['.py', PYTEST_SKIP, 2],
    ['.py', PYTEST_SKIPIF, 2],
    ['.py', UNITTEST_SKIP, 2],
    ['.py', 'message = "please ignore this noqa-free line"\nx = f()  # type: int\n', 0],
    ['.cs', PRAGMA_OFF, 2],
    ['.cs', `using System;\n${PRAGMA_OFF}\n`, 2],
    ['.cs', FACT_SKIP, 2],
    ['.cs', THEORY_SKIP, 2],
    ['.cs', CS_IGNORE, 2],
    ['.cs', '#pragma warning restore CS0168\n[Fact]\npublic void T() { var s = "ignore"; }\n', 0],
    ['.rs', RUST_IGNORE, 2],
    ['.rs', RUST_ALLOW, 2],
    ['.rs', '#[test]\nfn t() { let s = "ignore"; }\n', 0],
    ['.go', GO_NOLINT, 2],
    ['.go', GO_SKIP, 2],
    ['.go', 'x := f() // plain comment\nt.Run("a", fn)\n', 0],
    ['.java', JAVA_DISABLED, 2],
    ['.java', JAVA_IGNORE, 2],
    ['.java', JAVA_SUPPRESS, 2],
    ['.kt', JAVA_DISABLED, 2],
    ['.java', '@Test\nvoid t() { String s = "ignore"; mail("a@Disabled.example"); }\n', 0],
    ['.ts', TS_EXPECT_ERROR, 2],
    ['.ts', BIOME_OFF, 2],
    ['.ts', FIXME_TEST, 2],
    ['.ts', FIXME_IT, 2],
    ['.ts', 'const note = "ignore this";\ntest("t", fn);\n', 0],
  ];

  // Path cases: [name, file path, expected exit code]. Content is a plain line, so only the path decides.
  const TEMP_ROOT = fs.mkdtempSync(path.join(SCRATCH_BASE, 'pre-edit-write-test-'));
  const MARKED_FILE = path.join(TEMP_ROOT, 'marked.txt');
  fs.writeFileSync(MARKED_FILE, '// @gener' + 'ated by a tool\nconst a = 1;\n');
  // a doc that only mentions generated output in prose, a marker after a very long first line, a marker in a comment
  const PROSE_FILE = path.join(TEMP_ROOT, 'prose.md');
  fs.writeFileSync(PROSE_FILE, '# Tool\n\nThis tool reads the auto-' + 'generated API list.\n');
  const LATE_MARKER_FILE = path.join(TEMP_ROOT, 'late-marker.txt');
  fs.writeFileSync(LATE_MARKER_FILE, `${'x'.repeat(100 * 1024)}\n// <auto-` + 'generated />\n');
  const COMMENT_MARKER_FILE = path.join(TEMP_ROOT, 'comment-marker.cs');
  fs.writeFileSync(COMMENT_MARKER_FILE, '// <auto-' + 'generated />\nclass A {}\n');
  // a large file is not read whole: 600 MB of zero bytes (no line end at all), more than V8's longest string, so a read of
  // the whole file as text fails; a non-code extension, so the edit's own text check does not read it either
  const BIG_FILE = path.join(TEMP_ROOT, 'big.txt');
  fs.writeFileSync(BIG_FILE, '');
  fs.truncateSync(BIG_FILE, 600 * 1024 * 1024);
  // a path in its Git Bash form (C:\x -> /c/x), which the client opens as the drive path
  const gitBashForm = absolute => `/${absolute[0].toLowerCase()}/${absolute.slice(3).replace(/\\/g, '/')}`;
  const FOREIGN_FILE = path.join(os.homedir(), ...FOREIGN_CONFIG.split('/'), 'notes.md');
  // secret files in this client's own temp folder (not its exempt new/ folder), named by their 8.3 short names: the
  // first .env and mise.local.toml of a new folder are ENV~1 and MISELO~1.TOM
  const SHORT_NAMES_DIR = path.join(HOOK_TEMP, CLIENT.tempName, 'short-names');
  fs.mkdirSync(SHORT_NAMES_DIR, { recursive: true });
  for (const name of ['.env', 'mise.local.toml', 'readme-long-name.md']) fs.writeFileSync(path.join(SHORT_NAMES_DIR, name), 'x\n');
  // a drive with 8.3 short names off (fsutil 8dot3name) makes none: the cases that name the files by them skip there
  const SHORT_NAMES_SKIP = fs.existsSync(path.join(SHORT_NAMES_DIR, 'ENV~1')) ? false : '8.3 short names are not enabled on this drive';
  const shortNameSkip = filePath => (path.dirname(filePath) === SHORT_NAMES_DIR ? SHORT_NAMES_SKIP : false);
  const PATH_CASES = [
    ['lockfile', path.join(REPO_DIR, 'tests', 'package-lock.json'), 2],
    ['lockfile in any case', path.join(REPO_DIR, 'tests', 'Cargo.lock'), 2],
    ['lockfile deno.lock', path.join(REPO_DIR, 'tests', 'deno.lock'), 2],
    ['lockfile pdm.lock', path.join(REPO_DIR, 'tests', 'pdm.lock'), 2],
    ['a prose mention of generated output is no marker', PROSE_FILE, 0],
    ['a marker in a comment line', COMMENT_MARKER_FILE, 2],
    ['a marker after a very long first line', LATE_MARKER_FILE, 2],
    ['a 600 MB file is not read whole', BIG_FILE, 0],
    ['a source folder named coverage', path.join(REPO_DIR, 'tests', 'coverage', 'policy.ts'), 0],
    ['a source folder named obj', path.join(REPO_DIR, 'tests', 'obj', 'model.ts'), 0],
    ['secret .env file', path.join(REPO_DIR, 'tests', '.env'), 2],
    ['secret .env.local file', path.join(REPO_DIR, 'tests', '.env.local'), 2],
    ['env template stays editable', path.join(REPO_DIR, 'tests', '.env.example'), 0],
    ['secret mise.local.toml', path.join(REPO_DIR, 'tests', 'mise.local.toml'), 2],
    ['secret .envrc', path.join(REPO_DIR, 'tests', '.envrc'), 2],
    ['secret private key', path.join(REPO_DIR, 'tests', 'server.key'), 2],
    ['secret certificate', path.join(REPO_DIR, 'tests', 'cert.PEM'), 2],
    ['secret SSH key', path.join(REPO_DIR, 'tests', 'id_ed25519'), 2],
    ['public SSH key stays editable', path.join(REPO_DIR, 'tests', 'id_ed25519.pub'), 0],    ['generated node_modules folder', path.join(REPO_DIR, 'tests', 'node_modules', 'x', 'index.js'), 2],
    ['generated minified file', path.join(REPO_DIR, 'tests', 'bundle.min.js'), 2],
    ['generated Designer.cs file', path.join(REPO_DIR, 'tests', 'Form.Designer.cs'), 2],
    ['generated marker in the first lines', MARKED_FILE, 2],
    ['ordinary file', path.join(REPO_DIR, 'tests', 'never-created.example.md'), 0],
    ['exempt temp <temp name>/new folder holds even a lockfile', path.join(HOOK_TEMP, CLIENT.tempName, 'new', 'package-lock.json'), 0],
    ["another client's config dir", path.join(os.homedir(), ...FOREIGN_CONFIG.split('/'), 'notes.md'), 2],
    ["another client's temp folder", path.join(HOOK_TEMP, FOREIGN_TEMP, 'notes.md'), 2],
    ["another client's temp folder, its new/ folder too", path.join(HOOK_TEMP, FOREIGN_TEMP, 'new', 'notes.md'), 2],
    ["another client's config dir by its 8.3 short name", path.join(os.homedir(), SHORT_FOREIGN_CONFIG, 'notes.md'), 2],
    ["another client's config dir behind a \\\\?\\ prefix", `\\\\?\\${path.join(os.homedir(), ...FOREIGN_CONFIG.split('/'), 'notes.md')}`, 2],
    // the client expands ~ to the home folder and opens /c/x as C:\x
    ["another client's config dir as ~/", `~/${FOREIGN_CONFIG}/notes.md`, 2],
    ["another client's config dir in its Git Bash /c/ form", gitBashForm(FOREIGN_FILE), 2],
    ["another client's config dir through %USERPROFILE%", `%USERPROFILE%\\${path.relative(os.homedir(), FOREIGN_FILE)}`, 2],
    // Windows opens .env for .env\ and .env\. too
    ['secret .env file with a trailing \\', `${path.join(REPO_DIR, 'tests', '.env')}\\`, 2],
    ['secret .env file with a trailing \\.', `${path.join(REPO_DIR, 'tests', '.env')}\\.`, 2],
    ['secret .env file by its 8.3 short name', path.join(SHORT_NAMES_DIR, 'ENV~1'), 2],
    ['secret mise.local.toml by its 8.3 short name', path.join(SHORT_NAMES_DIR, 'MISELO~1.TOM'), 2],
    ['an ordinary file by its 8.3 short name', path.join(SHORT_NAMES_DIR, 'README~1.MD'), 0],
  ];

  function runHook(toolInput, environment = {}) {
    const input = { tool_name: 'Edit', tool_input: { file_path: CODE_FILE, ...toolInput }, cwd: REPO_DIR };
    const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
      env: hookEnvironment(HOOK_TEMP, { LOCALAPPDATA: HOOK_LOCAL_APP_DATA, ...environment }) });
    return { status: result.status, stderr: (result.stderr || '').trim() };
  }

  for (const [text, expect] of WRITES) {
    test(`write ${JSON.stringify(text)} -> ${expect}`, () => {
      const result = runHook({ content: text });
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
    });
  }

  for (const [extension, text, expect] of LANGUAGE_WRITES) {
    test(`write ${extension} ${JSON.stringify(text)} -> ${expect}`, () => {
      const filePath = CODE_FILE.replace(/\.js$/, extension);
      const result = runHook({ file_path: filePath, content: text });
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
    });
  }

  for (const [name, filePath, expect] of PATH_CASES) {
    test(`path: ${name} -> ${expect}`, { skip: shortNameSkip(filePath) }, () => {
      const result = runHook({ file_path: filePath, content: 'const a = 1;\n' });
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
    });
  }

  // The installed guards (<config dir>/hooks/ and the client's guardFiles in client.json) are built by install.ps1:
  // no edit switches one off, in any mode; the rest of the config dir (memory files, ...) stays editable.
  const CONFIG_ROOT = path.join(TEMP_ROOT, 'config-dir');
  fs.mkdirSync(path.join(CONFIG_ROOT, 'hooks', 'cc'), { recursive: true });
  const GUARD_REFUSAL = /is an installed guard file\. Use: ask me \(install\.ps1 rebuilds it from the set-up repo\)/;
  // a variable that names the config dir, set for the guard cases only
  const GUARD_ROOT_VARIABLE = 'PRE_EDIT_WRITE_TEST_ROOT';
  const GUARD_CASES = [
    ['an installed hook', path.join(CONFIG_ROOT, 'hooks', 'cc', 'pre-bash.js'), 2],
    ['an installed hook in other case and with forward slashes', `${CONFIG_ROOT.replace(/\\/g, '/')}/HOOKS/cc/client.json`, 2],
    ['a new file in the hooks folder', path.join(CONFIG_ROOT, 'hooks', 'new.js'), 2],
    // pre-read.js keeps its clean Grep listings there; an entry the agent could write would switch the secret check off
    ['a kept Grep listing of pre-read.js', path.join(CONFIG_ROOT, 'hooks', 'cc', 'pre-read-listings', '0123abcd.json'), 2],
    ...(CLIENT.guardFiles || []).map(name => [`the guard file ${name}`, path.join(CONFIG_ROOT, ...name.split('/'), name.endsWith('/') ? 'x' : ''), 2]),
    ...(CLIENT.guardFiles || []).filter(name => !name.endsWith('/'))
      .map(name => [`the guard file ${name} with a trailing dot`, `${path.join(CONFIG_ROOT, ...name.split('/'))}.`, 2]),
    // the same file through the loopback share and as its NTFS data stream
    ['an installed hook through the \\\\localhost\\c$ share',
      `//localhost/${CONFIG_ROOT[0]}$/${CONFIG_ROOT.slice(3).replace(/\\/g, '/')}/hooks/cc/pre-bash.js`, 2],
    ['an installed hook as its ::$DATA stream', `${CONFIG_ROOT.replace(/\\/g, '/')}/hooks/cc/pre-bash.js::$DATA`, 2],
    // the client opens /c/x as C:\x and expands a set variable
    ['an installed hook in its Git Bash /c/ form', gitBashForm(path.join(CONFIG_ROOT, 'hooks', 'cc', 'pre-bash.js')), 2],
    ['an installed hook through a set variable', `%${GUARD_ROOT_VARIABLE}%\\hooks\\cc\\pre-bash.js`, 2],
    // an administrative share of any host (this PC's LAN address too) is taken for the local drive
    ['an installed hook through the c$ share of another host name',
      `//192.0.2.1/${CONFIG_ROOT[0]}$/${CONFIG_ROOT.slice(3).replace(/\\/g, '/')}/hooks/cc/pre-bash.js`, 2],
    ...(CLIENT.guardFiles || []).filter(name => !name.endsWith('/')).flatMap(name => [
      [`the guard file ${name} through the \\\\localhost\\c$ share`, `//localhost/${CONFIG_ROOT[0]}$/${CONFIG_ROOT.slice(3).replace(/\\/g, '/')}/${name}`, 2],
      [`the guard file ${name} as its ::$DATA stream`, `${CONFIG_ROOT.replace(/\\/g, '/')}/${name}::$DATA`, 2],
    ]),
    ['a memory file of the config dir', path.join(CONFIG_ROOT, 'projects', 'p', 'memory', 'wip.md'), 0],
    ['a file named like the hooks folder plus a suffix', path.join(CONFIG_ROOT, 'hooks-notes.md'), 0],
  ];
  for (const [name, filePath, expect] of GUARD_CASES) {
    test(`guard: ${name} -> ${expect}`, () => {
      const result = runHook({ file_path: filePath, content: 'x\n' }, { [CLIENT.configDirEnv]: CONFIG_ROOT, [GUARD_ROOT_VARIABLE]: CONFIG_ROOT });
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
      if (expect === 2) assert.match(result.stderr, GUARD_REFUSAL);
    });
  }

  // RR-FG-01: a Write of a credential store spelled through an unset variable and .. is refused like the plain path
  const CREDENTIALS_ROOT = makeScratchTemp('pre-edit-write-credentials');
  const credentialStores = new Map(credentialPathCases(target.treeDir, CREDENTIALS_ROOT).map(testCase => [testCase.file, testCase]));
  for (const { file, env } of credentialStores.values()) {
    // a file inside the client's own config dir is allowed to be written (checked before the secret guard)
    if (file.startsWith(env[CLIENT.configDirEnv])) continue;
    for (const spelling of ['$NOPE_X', '%NOPE_X%']) {
      test(`credential store ${path.relative(CREDENTIALS_ROOT, file)} written through ${spelling}/.. -> 2`, () => {
        const spelled = `${path.dirname(file).replace(/\\/g, '/')}/${spelling}/../${path.basename(file)}`;
        const result = runHook({ file_path: spelled, content: '{}\n' }, env);
        assert.equal(result.status, 2, result.stderr || '(no stderr)');
        assert.match(result.stderr, /secret file/);
      });
    }
  }

  // client.json readOnlyModes (Claude Code's plan mode, where every dialog is approved): an edit outside the client's
  // own config dir and temp folder is refused there; a client without the key keeps its edits in every mode.
  const READ_ONLY_MODE = (CLIENT.readOnlyModes || [])[0];
  const MODE_UNDER_TEST = READ_ONLY_MODE || 'plan';
  const READ_ONLY_REFUSAL = /mode is read-only: .* is changed after the plan is approved\. Use: write only the plan file until then/;
  const PROJECT_FILE = path.join(REPO_DIR, 'tests', 'never-created.example.md');
  // [name, permission mode, file, expected exit code]
  const MODE_CASES = [
    ['a project file in the read-only mode', MODE_UNDER_TEST, PROJECT_FILE, READ_ONLY_MODE === undefined ? 0 : 2],
    ['a project file by a relative path in the read-only mode', MODE_UNDER_TEST, 'tests/never-created.example.md', READ_ONLY_MODE === undefined ? 0 : 2],
    ['the plan file in the config dir', MODE_UNDER_TEST, path.join(CONFIG_ROOT, 'plans', 'a-plan.md'), 0],
    ['a memory file of the config dir', MODE_UNDER_TEST, path.join(CONFIG_ROOT, 'projects', 'p', 'memory', 'wip.md'), 0],
    ['a scratch file in the temp folder', MODE_UNDER_TEST, path.join(HOOK_TEMP, CLIENT.tempName, 'scratch', 'notes.md'), 0],
    ['a file in the temp folder of no client', MODE_UNDER_TEST, path.join(HOOK_TEMP, 'elsewhere', 'notes.md'), READ_ONLY_MODE === undefined ? 0 : 2],
    ['a project file in default mode', 'default', PROJECT_FILE, 0],
    ['a project file in Bypass mode', 'bypassPermissions', PROJECT_FILE, 0],
    ['a project file with no mode', undefined, PROJECT_FILE, 0],
  ];
  for (const [name, mode, filePath, expect] of MODE_CASES) {
    test(`mode: ${name} -> ${expect}`, () => {
      const input = { tool_name: 'Write', permission_mode: mode, tool_input: { file_path: filePath, content: 'x\n' }, cwd: REPO_DIR };
      const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
        env: hookEnvironment(HOOK_TEMP, { LOCALAPPDATA: HOOK_LOCAL_APP_DATA, [CLIENT.configDirEnv]: CONFIG_ROOT }) });
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
      if (expect === 2) assert.match(result.stderr, READ_ONLY_REFUSAL);
    });
  }

  // client.json guardSwitches (Claude Code's disableAllHooks): a project's settings file wins over the user's, so no
  // edit turns a switch on there; a client without switches has no such rule.
  const SWITCH = (CLIENT.guardSwitches || [])[0];
  const SETTINGS_FOLDER = path.posix.basename(CLIENT.configDirDefault.find(entry => entry.startsWith('~/')));
  // the folder whose settings files can set a switch: switchSettingsFolder (Copilot's .github/copilot), else SETTINGS_FOLDER
  const SWITCH_FOLDER = CLIENT.switchSettingsFolder || SETTINGS_FOLDER;
  const PROJECT_SETTINGS = path.join(TEMP_ROOT, 'switch-project', SWITCH_FOLDER);
  // existing settings files: settings.json with the switch off (CRLF line ends), settings.local.json with it on
  const SWITCH_OFF_FILE = path.join(TEMP_ROOT, 'switch-existing', SWITCH_FOLDER, 'settings.json');
  const SWITCH_ON_FILE = path.join(path.dirname(SWITCH_OFF_FILE), 'settings.local.json');
  // the switch's name with its first letter as a JSON \u escape, which JSON.parse reads as the same key
  const ESCAPED_SWITCH = SWITCH === undefined ? '' : `\\u${SWITCH.charCodeAt(0).toString(16).padStart(4, '0')}${SWITCH.slice(1)}`;
  if (SWITCH !== undefined) {
    fs.mkdirSync(path.dirname(SWITCH_OFF_FILE), { recursive: true });
    fs.writeFileSync(SWITCH_OFF_FILE, `{\r\n  "${SWITCH}": false\r\n}\r\n`);
    fs.writeFileSync(SWITCH_ON_FILE, `{ "${SWITCH}": true, "a": 1 }\n`);
  }
  const SWITCH_CASES = SWITCH === undefined ? [] : [
    ['a Write that turns the switch on in settings.local.json', { file_path: path.join(PROJECT_SETTINGS, 'settings.local.json'), content: `{ "${SWITCH}": true }\n` }, 2],
    ['a Write that turns the switch on in settings.json', { file_path: path.join(PROJECT_SETTINGS, 'settings.json'), content: `{\n  "${SWITCH}" : true\n}\n` }, 2],
    ['a Write that turns the switch on through a \\u escape', { file_path: path.join(PROJECT_SETTINGS, 'settings.json'), content: `{"${ESCAPED_SWITCH}": true}` }, 2],
    ['a Write that does not parse but names the switch', { file_path: path.join(PROJECT_SETTINGS, 'settings.json'), content: `{ "${SWITCH}": true` }, 2],
    ['a Write to settings.json\\. (Windows drops the \\.)', { file_path: `${path.join(PROJECT_SETTINGS, 'settings.json')}\\.`, content: `{ "${SWITCH}": true }` }, 2],
    ['an Edit from false to true', { file_path: SWITCH_OFF_FILE, old_string: `"${SWITCH}": false`, new_string: `"${SWITCH}": true` }, 2],
    ['an Edit of the value alone, false to true', { file_path: SWITCH_OFF_FILE, old_string: 'false', new_string: 'true' }, 2],
    ['a MultiEdit whose second edit turns the switch on', { file_path: SWITCH_OFF_FILE, edits: [{ old_string: '{', new_string: '{ "b": 1,' }, { old_string: 'false', new_string: 'true' }] }, 2],
    ['a Write with the switch off', { file_path: path.join(PROJECT_SETTINGS, 'settings.local.json'), content: `{ "${SWITCH}": false }\n` }, 0],
    ['an Edit that adds another key next to the switch off', { file_path: SWITCH_OFF_FILE, old_string: '{', new_string: '{\n  "b": 2,' }, 0],
    ['an Edit whose old text the file lacks', { file_path: SWITCH_OFF_FILE, old_string: `"${SWITCH}": maybe`, new_string: `"${SWITCH}": true` }, 0],
    ['an Edit that keeps the switch as it is', { file_path: SWITCH_ON_FILE, old_string: '"a": 1', new_string: '"a": 2' }, 0],
    ['a settings.json outside a settings folder', { file_path: path.join(TEMP_ROOT, 'switch-project', 'other', 'settings.json'), content: `{ "${SWITCH}": true }\n` }, 0],
  ];
  for (const [name, toolInput, expect] of SWITCH_CASES) {
    test(`guard switch: ${name} -> ${expect}`, () => {
      const result = runHook(toolInput);
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
      if (expect === 2) assert.match(result.stderr, /would switch every hook off/);
    });
  }

  test("an edit in another client's folder names the own copy to use instead", () => {
    const result = runHook({ file_path: path.join(HOOK_TEMP, FOREIGN_TEMP, 'notes.md'), content: 'x\n' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /belongs to another agent client\. Use: this client's own config dir \(.+\) or temp folder \(.+\)/);
    assert.ok(result.stderr.includes(path.join(HOOK_TEMP, CLIENT.tempName)), result.stderr);
  });

  test("an edit through a junction into another client's folder is refused", () => {
    const base = fs.mkdtempSync(path.join(TEMP_ROOT, 'junction-'));
    const foreignFolder = path.join(base, 'foreign-root');
    const link = path.join(base, 'link');
    fs.mkdirSync(foreignFolder);
    fs.symlinkSync(foreignFolder, link, 'junction');
    try {
      const result = runHook({ file_path: path.join(link, 'notes.md'), content: 'x\n' }, { [FOREIGN_VARIABLE]: foreignFolder });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /belongs to another agent client/);
    } finally {
      // the junction itself, never what it points at
      fs.rmdirSync(link);
    }
  });

  // A variable (or a /x/ drive form) followed by .. : the client expands it, the file system does not, so the path
  // leads somewhere else than its expanded reading shows. The placement guards check both readings.
  const HOME_FORM = os.homedir().replace(/\\/g, '/');
  const DOT_DOT_CASES = [
    ["another client's config dir behind $TEMP/../..", `${HOME_FORM}/w/$TEMP/../../${FOREIGN_CONFIG}/x.md`, /belongs to another agent client/],
    ["another client's config dir behind %TEMP%/../..", `${HOME_FORM}/w/%TEMP%/../../${FOREIGN_CONFIG}/x.md`, /belongs to another agent client/],
    ["another client's config dir behind /x/..", `/x/..${FOREIGN_FILE.slice(2).replace(/\\/g, '/')}`, /belongs to another agent client/],
    ['an installed hook behind $TEMP/../..', `${CONFIG_ROOT.replace(/\\/g, '/')}/w/$TEMP/../../hooks/cc/x.js`, GUARD_REFUSAL],
  ];
  for (const [name, filePath, refusal] of DOT_DOT_CASES) {
    test(`both readings: ${name} -> 2`, () => {
      const result = runHook({ file_path: filePath, content: 'x\n' }, { [CLIENT.configDirEnv]: CONFIG_ROOT });
      assert.equal(result.status, 2, result.stderr || '(no stderr)');
      assert.match(result.stderr, refusal);
    });
  }

  test('both readings: a variable path without .. keeps its exemptions', () => {
    const planFile = `$${GUARD_ROOT_VARIABLE}/plans/a-plan.md`;
    const input = { tool_name: 'Write', permission_mode: MODE_UNDER_TEST, tool_input: { file_path: planFile, content: 'x\n' }, cwd: REPO_DIR };
    const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
      env: hookEnvironment(HOOK_TEMP, { LOCALAPPDATA: HOOK_LOCAL_APP_DATA, [CLIENT.configDirEnv]: CONFIG_ROOT, [GUARD_ROOT_VARIABLE]: CONFIG_ROOT }) });
    assert.equal(result.status, 0, result.stderr);
  });

  // The temp folders of the exemption and of the plan mode are foreign.js's list: %LOCALAPPDATA%\Temp too, as the
  // foreign-root checks use it, when TEMP points elsewhere.
  test('the client\'s <LOCALAPPDATA>\\Temp folder is exempt like the one TEMP names', () => {
    const localAppData = fs.mkdtempSync(path.join(TEMP_ROOT, 'local-app-data-'));
    const exempt = path.join(localAppData, 'Temp', CLIENT.tempName, 'new', 'package-lock.json');
    const checked = path.join(localAppData, 'Temp', CLIENT.tempName, 'package-lock.json');
    assert.equal(runHook({ file_path: exempt, content: 'x\n' }, { LOCALAPPDATA: localAppData }).status, 0);
    assert.equal(runHook({ file_path: checked, content: 'x\n' }, { LOCALAPPDATA: localAppData }).status, 2);
  });

  // An edit whose old_string alone holds no silencer, but that finishes one whose start is in the file
  const FINISHED = [
    ['an Edit finishing a ts comment directive', 'a.ts', '// @ts-' + 'foo\nconst a = 1;\n', { old_string: 'foo', new_string: 'ignore' }, 2],
    ['an Edit finishing a focused test', 'b.test.ts', "it." + "foo('works', fn);\n", { old_string: 'foo', new_string: 'only' }, 2],
    ['an Edit finishing a python pragma', 'c.py', 'import os  # no' + 'q\n', { old_string: 'noq', new_string: 'noqa' }, 2],
    ['a MultiEdit whose second edit finishes what the first added', 'd.ts', '// ts\nconst a = 1;\n',
      { edits: [{ old_string: '// ts', new_string: '// @ts-' + 'ig' }, { old_string: '@ts-' + 'ig', new_string: '@ts-' + 'ignore' }] }, 2],
    ['an Edit of CRLF text that finishes a silencer', 'e.ts', '// @ts-' + 'foo\r\nconst a = 1;\r\n', { old_string: 'foo', new_string: 'ignore' }, 2],
    ['an Edit next to an existing silencer', 'f.ts', '// @ts-' + 'ignore\nconst a = 1;\n', { old_string: 'const a = 1', new_string: 'const a = 2' }, 0],
    ['an Edit that removes a silencer', 'g.ts', '// @ts-' + 'ignore\nconst a = 1;\n', { old_string: '// @ts-' + 'ignore\n', new_string: '' }, 0],
  ];
  for (const [name, file, text, toolInput, expect] of FINISHED) {
    test(`whole text: ${name} -> ${expect}`, () => {
      const filePath = path.join(TEMP_ROOT, `finished-${file}`);
      fs.writeFileSync(filePath, text);
      const result = runHook({ file_path: filePath, ...toolInput });
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
    });
  }

  // A git-ignored file: the client's dev-server config stays editable, any other ignored file is refused with a hint
  // that names what to do.
  test('a git-ignored <settings folder>/launch.json is editable; another ignored file is refused with the new hint', () => {
    const repo = fs.mkdtempSync(path.join(TEMP_ROOT, 'ignored-repo-'));
    const init = spawnSync('git', ['init', '-q', repo], { encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
    assert.equal(init.status, 0, init.stderr);
    fs.writeFileSync(path.join(repo, '.gitignore'), `${SETTINGS_FOLDER}/\ndist/\n`);
    const launch = runHook({ file_path: path.join(repo, SETTINGS_FOLDER, 'launch.json'), content: '{}\n' });
    assert.equal(launch.status, 0, launch.stderr);
    const other = runHook({ file_path: path.join(repo, SETTINGS_FOLDER, 'notes.md'), content: 'x\n' });
    assert.equal(other.status, 2, other.stderr);
    const built = runHook({ file_path: path.join(repo, 'dist', 'app.js'), content: 'x\n' });
    assert.equal(built.status, 2, built.stderr);
    assert.match(built.stderr, /git-ignored file\. Use: edit the source it is built from; for a hand-written ignored file, ask me/);
    const generated = runHook({ file_path: MARKED_FILE, content: 'x\n' });
    assert.match(generated.stderr, /generated file\. Use: regenerate instead/);
  });

  // The installed agent files (client.json guardFiles) set the tools of the read-only tiers: no edit of them
  test('an installed agent file is a guard file; a user agent file of the config dir stays editable', () => {
    const agentFiles = (CLIENT.guardFiles || []).filter(name => name.startsWith('agents/'));
    assert.equal(agentFiles.length, 3, 'implementer, reviewer and searcher');
    for (const name of agentFiles) {
      const result = runHook({ file_path: path.join(CONFIG_ROOT, ...name.split('/')), content: 'x\n' }, { [CLIENT.configDirEnv]: CONFIG_ROOT });
      assert.equal(result.status, 2, `${name}: ${result.stderr}`);
      assert.match(result.stderr, GUARD_REFUSAL);
    }
    const own = runHook({ file_path: path.join(CONFIG_ROOT, 'agents', 'my-own-agent.md'), content: 'x\n' }, { [CLIENT.configDirEnv]: CONFIG_ROOT });
    assert.equal(own.status, 0, own.stderr);
  });

  after(() => fs.rmSync(TEMP_ROOT, { recursive: true, force: true }));

  for (const [name, toolInput, expect] of EDITS) {
    test(`${name} -> ${expect}`, () => {
      const result = runHook(toolInput);
      assert.equal(result.status, expect, result.stderr || '(no stderr)');
    });
  }

  // NotebookEdit inputs: [name, tool_input fields, expected exit code]. The notebook's cell "a" already holds a noqa.
  const NOTEBOOK = path.join(TEMP_ROOT, 'analysis.ipynb');
  fs.writeFileSync(NOTEBOOK, JSON.stringify({ cells: [{ id: 'a', cell_type: 'code', source: [`x = f()  ${NOQA}\n`] }] }));
  // An nbformat 4.4 notebook has no cell ids: NotebookEdit names its cells cell-0, cell-1, ...; cell-0 holds a noqa.
  const OLD_NOTEBOOK = path.join(TEMP_ROOT, 'old-format.ipynb');
  fs.writeFileSync(OLD_NOTEBOOK, JSON.stringify({ cells: [
    { cell_type: 'code', source: [`x = f()  ${NOQA}\n`] }, { cell_type: 'code', source: ['print(1)\n'] }] }));
  const NOTEBOOK_EDITS = [
    ['cell without id keeps its noqa', { notebook_path: OLD_NOTEBOOK, cell_id: 'cell-0', new_source: `x = f()  ${NOQA}\nz = 1\n` }, 0],
    ['cell without id gains a noqa', { notebook_path: OLD_NOTEBOOK, cell_id: 'cell-1', new_source: `y = g()  ${NOQA}` }, 2],
    ['edit naming no cell adds a noqa', { notebook_path: OLD_NOTEBOOK, new_source: `x = f()  ${NOQA}` }, 2],
    ['notebook cell gains a noqa', { notebook_path: NOTEBOOK, cell_id: 'b', new_source: `y = g()  ${NOQA}` }, 2],
    ['notebook cell keeps its noqa', { notebook_path: NOTEBOOK, cell_id: 'a', new_source: `x = f()  ${NOQA}\nz = 1\n` }, 0],
    ['notebook cell inserted with a noqa', { notebook_path: NOTEBOOK, cell_id: 'a', edit_mode: 'insert', new_source: `x = f()  ${NOQA}` }, 2],
    ['notebook cell with a test skip', { notebook_path: NOTEBOOK, cell_id: 'a', new_source: PYTEST_SKIP }, 2],
    ['plain notebook cell', { notebook_path: NOTEBOOK, cell_id: 'a', new_source: 'print(1)\n' }, 0],
    ['notebook inside node_modules', { notebook_path: path.join(REPO_DIR, 'tests', 'node_modules', 'x.ipynb'), new_source: 'print(1)' }, 2],
  ];

  for (const [name, toolInput, expect] of NOTEBOOK_EDITS) {
    test(`${name} -> ${expect}`, () => {
      const input = { tool_name: 'NotebookEdit', tool_input: toolInput, cwd: REPO_DIR };
      const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: HOOK_TIMEOUT_MS,
        env: hookEnvironment(HOOK_TEMP, { LOCALAPPDATA: HOOK_LOCAL_APP_DATA }) });
      assert.equal(result.status, expect, (result.stderr || '').trim() || '(no stderr)');
    });
  }
});

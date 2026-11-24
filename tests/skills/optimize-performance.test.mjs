// Checks skills/optimize-performance: stacks.json names only inventory tools and existing guides, and
// scripts/plan.mjs detects stacks, finds ready tools (PATH, project-local bins, declared dependencies, PowerShell
// modules) and sorts missing ones into install, ask and by-hand lists. Fixture projects, PATH, PSModulePath and
// the client's config-dir variable live in a scratch folder, so the real PATH and config dir play no part.
// It runs against the scratch render of every client (tests/support/rendered-clients.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCRATCH_BASE, ALL_CLIENTS, describeEachClient } from '../support/rendered-clients.mjs';

describeEachClient(ALL_CLIENTS, target => {
  const SKILLS_DIR = path.join(target.treeDir, 'skills');
  const SKILL_DIR = path.join(SKILLS_DIR, 'optimize-performance');
  const PLAN = path.join(SKILL_DIR, 'scripts', 'plan.mjs');
  const RUN_TIMEOUT_MS = 30000;
  const FAKE_PROGRAM = 'fake program\n';

  let testDir;
  let binDir;
  let bareBinDir;
  let moduleDir;
  let configDir;
  let homeDir;
  let oneDriveDir;

  function writeFile(filePath, text) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text);
  }

  // A fixture project from { relative path: content }.
  function project(name, files) {
    const projectDir = path.join(testDir, name);
    for (const [file, text] of Object.entries(files)) writeFile(path.join(projectDir, file), text);
    fs.mkdirSync(projectDir, { recursive: true });
    return projectDir;
  }

  before(() => {
    testDir = path.join(SCRATCH_BASE, `test-${crypto.randomBytes(6).toString('hex')}`);
    binDir = path.join(testDir, 'bin');
    bareBinDir = path.join(testDir, 'bare-bin');
    moduleDir = path.join(testDir, 'modules');
    configDir = path.join(testDir, 'config');
    // stand-ins for the user's module folders; the fake pwsh in bin makes bin\Modules $PSHOME's, so this PC's installed
    // modules play no part
    homeDir = path.join(testDir, 'home');
    oneDriveDir = path.join(testDir, 'onedrive');
    for (const folder of [homeDir, oneDriveDir]) fs.mkdirSync(folder, { recursive: true });
    for (const program of ['dotnet.exe', 'npm.cmd', 'node.exe', 'pwsh.exe']) writeFile(path.join(binDir, program), FAKE_PROGRAM);
    // the Microsoft Store's python.exe alias is a stub, not a Python; a zero-byte file stands in for it here
    writeFile(path.join(binDir, 'python.exe'), '');
    fs.mkdirSync(bareBinDir, { recursive: true });
    fs.mkdirSync(path.join(moduleDir, 'Pester', '3.4.0'), { recursive: true });
    writeFile(path.join(configDir, 'pc-profile.json'), JSON.stringify({ selection: { chosen: [], optional: ['oha'] } }));
  });

  after(() => {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  });

  // Windows names are case-insensitive and Git Bash adds upper-case copies (PROGRAMFILES beside ProgramFiles), so every
  // spelling of an overridden name is dropped first; which copy a child sees is otherwise undefined.
  function testEnvironment(overrides) {
    const overridden = new Set(Object.keys(overrides).map(name => name.toUpperCase()));
    const kept = Object.entries(process.env).filter(([name]) => !overridden.has(name.toUpperCase()));
    return { ...Object.fromEntries(kept), ...overrides };
  }

  function planEnvironment(pathDir) {
    return testEnvironment({
      Path: pathDir, PATHEXT: '.EXE;.CMD', PSModulePath: moduleDir, [target.configDirEnv]: configDir,
      USERPROFILE: homeDir, HOME: homeDir, OneDrive: oneDriveDir,
    });
  }

  function runPlanWith(planArguments, pathDir = binDir) {
    return spawnSync(process.execPath, [PLAN, ...planArguments], { encoding: 'utf8', env: planEnvironment(pathDir), timeout: RUN_TIMEOUT_MS });
  }

  function runPlan(folder, pathDir = binDir) {
    const result = runPlanWith([folder], pathDir);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }

  // The lines of one stack's block, from its header line to the next blank line.
  function stackBlock(output, header) {
    const start = output.indexOf(`\n${header}`);
    assert.ok(start !== -1, `no "${header}" block in:\n${output}`);
    const end = output.indexOf('\n\n', start + 1);
    return output.slice(start + 1, end === -1 ? undefined : end);
  }

  test('stacks.json names only inventory tools, known roles and existing tech guides', () => {
    const { roles, programs, stacks } = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'stacks.json'), 'utf8'));
    const inventory = JSON.parse(fs.readFileSync(path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json'), 'utf8'));
    // Claude's inventory lists plugins, the other clients' list MCP servers
    const ids = new Set([...inventory.tools, ...(inventory.plugins ?? []), ...(inventory.mcp ?? [])].map(item => item.id));
    for (const [bin, tool] of Object.entries(programs)) assert.ok(ids.has(tool), `programs.${bin}: ${tool} is not in inventory.json`);
    for (const stack of stacks) {
      assert.ok(stack.always || stack.markers.length > 0, `${stack.id} has no markers`);
      for (const guide of stack.guides) assert.ok(fs.existsSync(path.join(SKILLS_DIR, 'tech-guides', guide)), `${stack.id}: missing guide ${guide}`);
      for (const [role, options] of Object.entries(stack.options)) {
        assert.ok(roles.includes(role), `${stack.id}: unknown role ${role}`);
        for (const option of options) {
          assert.ok(ids.has(option.tool), `${stack.id}.${role}: ${option.tool} is not in inventory.json`);
          assert.ok(option.run, `${stack.id}.${role}: ${option.tool} has no run`);
          if (option.dependency) assert.ok(stack.manifests.length > 0, `${stack.id}.${role}: a dependency needs manifests to read`);
        }
      }
    }
  });

  test('plan: each stack at its shallowest marker, with ready tools from PATH, local bins and declared dependencies', () => {
    const projectDir = project('full', {
      'App.sln': '',
      'src/Api/Api.csproj': '<Project><ItemGroup><PackageReference Include="BenchmarkDotNet" Version="0.15.0" /></ItemGroup></Project>',
      'package.json': JSON.stringify({ scripts: { test: 'vitest run', bench: 'node bench.mjs' }, devDependencies: { vitest: '^3.0.0', tinybench: '^4.0.0' } }),
      'package-lock.json': '{}',
      'node_modules/.bin/vitest.cmd': FAKE_PROGRAM,
      'pyproject.toml': '[project]\nname = "app"\n',
    });
    const output = runPlan(projectDir);
    const dotnet = stackBlock(output, '.NET in . (*.sln)');
    assert.match(dotnet, /tests {5}ready {4}dotnet test -c Release --nologo/);
    assert.match(dotnet, /benchmark ready {4}dotnet run -c Release/);
    const node = stackBlock(output, 'Node.js, TypeScript, JavaScript in . (package.json)');
    assert.match(node, /package\.json scripts \(the project's own come first\): test, bench/);
    assert.match(node, /tests {5}ready {4}npx vitest run/);
    assert.match(node, /security {2}ready {4}npm audit --omit=dev/);
    assert.match(node, /benchmark ready {4}node <bench file>/);
    assert.match(node, /analyze {3}missing {2}eslint: program eslint, project dependency eslint/);
    assert.match(output, /add project dependencies: [^\n]*eslint \(\.\)/);
    assert.doesNotMatch(output, /-Only [^\n]*\beslint\b/);
    assert.doesNotMatch(output, /<temp>/);
  });

  test('plan: a stub is no program, and missing tools land in the right list', () => {
    const projectDir = project('lists', {
      'pyproject.toml': '[project]\nname = "app"\n',
      'game/ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 0.0.0test\n',
      'Api.csproj': '<Project />',
      'tools/run.ps1': 'Write-Output 1',
    });
    const output = runPlan(projectDir);
    const python = stackBlock(output, 'Python in . (pyproject.toml)');
    assert.match(python, /cpu {7}missing {2}py-spy: program py-spy; then py-spy record/);
    assert.match(python, /benchmark missing {2}pyperf: program pyperf;/);
    stackBlock(output, 'Unity in game (ProjectSettings/ProjectVersion.txt)');
    const powershell = stackBlock(output, 'PowerShell in tools (*.ps1)');
    assert.match(powershell, /analyze {3}missing {2}psscriptanalyzer: PowerShell module PSScriptAnalyzer 1\+/);
    assert.match(powershell, /tests {5}missing {2}pester: PowerShell module Pester 5\+/);
    assert.match(powershell, /benchmark missing {2}hyperfine: program hyperfine;/);
    assert.match(output, /install now \(essential or chosen; -DryRun first\): pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "[^"]+setup\.ps1" -Only [^\n]*\boha\b/);
    assert.match(output, /install now [^\n]*\bpsscriptanalyzer\b/);
    assert.match(output, /only after the user agrees \(optional, not chosen\): pwsh [^\n]*-Only [^\n]*\bpy-spy\b/);
    assert.match(output, /only after the user agrees \(optional, not chosen\): [^\n]*\bpester\b/);
    assert.match(output, /by hand: unity-cli: comes with the Unity Editor/);
    assert.doesNotMatch(output, /-Only [^\n]*\bdotnet-sdk\b/);
  });

  test('plan: a tool bundled with a missing host asks for the host', () => {
    const csproj = '<Project><ItemGroup><PackageReference Include="coverlet.collector" Version="6.0.0" /></ItemGroup></Project>';
    const output = runPlan(project('host', { 'Api.csproj': csproj }), bareBinDir);
    assert.match(output, /tests {5}missing {2}dotnet-test: program dotnet/);
    assert.match(output, /coverage {2}missing {2}coverlet: program dotnet;/);
    assert.doesNotMatch(output, /install the project's dependencies/);
    assert.match(output, /only after the user agrees \(optional, not chosen\): [^\n]*-Only [^\n]*\bdotnet-sdk\b/);
    assert.doesNotMatch(output, /-Only [^\n]*\bcoverlet\b/);
  });

  // Each run puts Pester in one default folder and PSScriptAnalyzer in another, with a pwsh of its own as $PSHOME.
  test('plan: PowerShell 7 module folders count even when PSModulePath lacks them', () => {
    const powershellHome = path.join(testDir, 'powershell', '7');
    writeFile(path.join(powershellHome, 'pwsh.exe'), FAKE_PROGRAM);
    const runs = [
      { pester: path.join(homeDir, 'Documents', 'PowerShell', 'Modules'), analyzer: path.join(testDir, 'powershell', 'Modules') },
      { pester: path.join(oneDriveDir, 'Documents', 'PowerShell', 'Modules'), analyzer: path.join(powershellHome, 'Modules') },
    ];
    const projectDir = project('modules', { 'run.ps1': 'Write-Output 1' });
    for (const run of runs) {
      fs.mkdirSync(path.join(run.pester, 'Pester', '5.7.1'), { recursive: true });
      fs.mkdirSync(path.join(run.analyzer, 'PSScriptAnalyzer', '1.24.0'), { recursive: true });
      try {
        const powershell = stackBlock(runPlan(projectDir, `${powershellHome}${path.delimiter}${binDir}`), 'PowerShell in . (*.ps1)');
        assert.match(powershell, /tests {5}ready {4}pwsh /, run.pester);
        assert.match(powershell, /analyze {3}ready {4}pwsh /, run.analyzer);
      } finally {
        fs.rmSync(path.join(run.pester, 'Pester'), { recursive: true, force: true });
        fs.rmSync(path.join(run.analyzer, 'PSScriptAnalyzer'), { recursive: true, force: true });
      }
    }
  });

  // A Store alias pwsh cannot be stat'ed; a dangling link fails realpath the same way, so it stands in for one here.
  test('plan: a pwsh that realpath cannot read is followed by its link target', t => {
    const linkDir = path.join(testDir, 'link-bin');
    const targetHome = path.join(testDir, 'linked-powershell');
    fs.mkdirSync(linkDir, { recursive: true });
    fs.mkdirSync(path.join(targetHome, 'Modules', 'PSScriptAnalyzer', '1.24.0'), { recursive: true });
    try {
      fs.symlinkSync(path.join(targetHome, 'pwsh.exe'), path.join(linkDir, 'pwsh.exe'), 'file');
    } catch (error) {
      t.skip(`no symbolic links here (${error.code})`);
      return;
    }
    const powershell = stackBlock(runPlan(project('linked', { 'run.ps1': 'Write-Output 1' }), linkDir), 'PowerShell in . (*.ps1)');
    assert.match(powershell, /analyze {3}ready {4}pwsh /);
  });

  const STORE_APPS = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps');
  const hasStoreAlias = name => Boolean(process.env.LOCALAPPDATA) && fs.existsSync(STORE_APPS) && fs.readdirSync(STORE_APPS).includes(name);

  test('plan: the Microsoft Store pwsh alias does not crash the planner', { skip: hasStoreAlias('pwsh.exe') ? false : 'no Microsoft Store pwsh alias on this PC' }, () => {
    const powershell = stackBlock(runPlan(project('store-pwsh', { 'run.ps1': 'Write-Output 1' }), STORE_APPS), 'PowerShell in . (*.ps1)');
    assert.match(powershell, /analyze {3}(ready|missing) /);
  });

  test('plan: declared typescript and c8 come from the project, not the setup script', () => {
    const projectDir = project('declared-bins', {
      'package.json': JSON.stringify({ devDependencies: { typescript: '^5.0.0', c8: '^10.0.0', mocha: '^11.0.0' } }),
      'tsconfig.json': '{}',
    });
    const output = runPlan(projectDir);
    const node = stackBlock(output, 'Node.js, TypeScript, JavaScript in . (package.json)');
    assert.match(node, /analyze {3}missing {2}program tsc \(the project declares typescript: install the project's dependencies\)/);
    assert.match(node, /coverage {2}missing {2}program c8 \(the project declares c8: install the project's dependencies\); then c8 --reporter=text-summary npx mocha/);
    assert.doesNotMatch(output, /-Only [^\n]*\b(c8|tsc)\b/);
  });

  test('plan: a perf folder with a space is quoted as a whole argument', () => {
    const spacedTemp = path.join(testDir, 'temp with space');
    fs.mkdirSync(spacedTemp, { recursive: true });
    const env = testEnvironment({ Path: binDir, PATHEXT: '.EXE;.CMD', [target.configDirEnv]: configDir, TEMP: spacedTemp, TMP: spacedTemp });
    const result = spawnSync(process.execPath, [PLAN, project('spaced', { 'pyproject.toml': '[project]\nname = "app"\n' })], { encoding: 'utf8', env, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, result.stderr);
    const perfDir = path.join(spacedTemp, target.tempName, 'perf').split(path.sep).join('/');
    assert.ok(result.stdout.includes(`-o "${perfDir}/profile.speedscope.json"`), result.stdout);
    assert.ok(result.stdout.includes(`scalene run --memory -o "${perfDir}/scalene-profile.json"`), result.stdout);
  });

  test('plan: mocha gets its own coverage, and a nested package.json is another package', () => {
    const mocha = project('mocha', {
      'package.json': JSON.stringify({ devDependencies: { mocha: '^11.0.0' } }),
      'node_modules/.bin/mocha.cmd': FAKE_PROGRAM,
    });
    const block = stackBlock(runPlan(mocha), 'Node.js, TypeScript, JavaScript in . (package.json)');
    assert.match(block, /tests {5}ready {4}npx mocha/);
    assert.match(block, /coverage {2}missing {2}c8: program c8; then c8 --reporter=text-summary npx mocha/);
    assert.doesNotMatch(block, /node --test/);
    const nested = project('nested', {
      'package.json': JSON.stringify({ name: 'root' }),
      'tools/web/package.json': JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }),
    });
    const root = stackBlock(runPlan(nested), 'Node.js, TypeScript, JavaScript in . (package.json)');
    assert.match(root, /tests {5}ready {4}node --test/);
    assert.doesNotMatch(root, /vitest/);
  });

  test('plan: a declared runner that is not installed wins over the generic fallback', () => {
    const projectDir = project('declared', { 'package.json': JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }) });
    const node = stackBlock(runPlan(projectDir), 'Node.js, TypeScript, JavaScript in . (package.json)');
    assert.match(node, /tests {5}missing {2}program vitest \(the project declares vitest: install the project's dependencies\)/);
    assert.doesNotMatch(node, /node --test/);
    assert.match(node, /coverage {2}missing {2}js-test-runners: program vitest, project dependency @vitest\/coverage-v8;/);
    assert.doesNotMatch(node, /mocha/);
    assert.match(node, /security {2}n\/a {6}no option applies/);
  });

  test('plan: comments and other text are not dependencies', () => {
    const projectDir = project('comments', { 'CMakeLists.txt': '# TODO: add a benchmark later\nproject(app)\n' });
    const cpp = stackBlock(runPlan(projectDir), 'C and C++ in . (CMakeLists.txt)');
    assert.doesNotMatch(cpp, /benchmark ready/);
  });

  test('plan: markers in dependency, build and report folders are not stacks; odd input does not crash', () => {
    const skipped = project('skipped', { 'node_modules/lib/package.json': '{}', 'htmlcov/index.html': '<html></html>', 'vendor/zlib/CMakeLists.txt': 'project(zlib)' });
    assert.match(runPlan(skipped), /plan: no known stack/);
    const malformed = project('malformed', { 'package.json': 'null' });
    stackBlock(runPlan(malformed), 'Node.js, TypeScript, JavaScript in . (package.json)');
    const missing = spawnSync(process.execPath, [PLAN, path.join(testDir, 'does-not-exist')], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /plan: no folder/);
  });

  test('plan --roles: prints only those roles, with the folder anywhere among the arguments', () => {
    const projectDir = project('roles', { 'package.json': JSON.stringify({ name: 'app' }), 'package-lock.json': '{}', 'run.ps1': 'Write-Output 1' });
    const result = runPlanWith(['--roles', 'tests,outdated', projectDir]);
    assert.equal(result.status, 0, result.stderr);
    const node = stackBlock(result.stdout, 'Node.js, TypeScript, JavaScript in . (package.json)');
    assert.match(node, /tests {5}ready {4}node --test/);
    assert.match(node, /outdated {2}ready {4}npm outdated/);
    assert.doesNotMatch(node, /analyze|security|coverage/);
    assert.match(result.stdout, /PowerShell in/);
    assert.doesNotMatch(runPlanWith(['--roles', 'outdated', projectDir]).stdout, /PowerShell in/);
    assert.doesNotMatch(result.stdout, /Any repository/);
    assert.equal(runPlanWith(['--roles=tests', projectDir]).stdout.includes('outdated'), false);
  });

  test('plan --roles: an unknown role names the known ones and exits 1', () => {
    const result = runPlanWith([project('bad-role', { 'package.json': '{}' }), '--roles', 'tests,bogus']);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^plan: unknown role bogus \(roles: tests, coverage, mutation, [^)]*\)\n$/);
  });

  test('plan: the always stack lists the cross-stack scanners, and alone it still lists them as no known stack', () => {
    const output = runPlan(project('any', { 'package.json': '{}' }));
    const any = stackBlock(output, 'Any repository in . (always)');
    assert.match(any, /security {2}missing {2}osv-scanner: program osv-scanner;/);
    assert.match(any, /secrets {3}missing {2}gitleaks: program gitleaks;/);
    assert.match(any, /sast {6}missing {2}semgrep: program semgrep;/);
    assert.doesNotMatch(any, /guides:/);
    assert.match(output, /only after the user agrees \(optional, not chosen\): [^\n]*-Only [^\n]*\bgitleaks\b/);
    const docsOnly = runPlan(project('empty-any', { 'notes.txt': 'x' }));
    assert.match(docsOnly, /plan: no known stack .*repository-wide tools only/);
    assert.match(stackBlock(docsOnly, 'Any repository in . (always)'), /secrets {3}missing {2}gitleaks/);
  });

  test('declaredNames reads each manifest format, not free text', async () => {
    const { declaredNames, isProgram } = await import(pathToFileURL(PLAN).href);
    assert.deepEqual(declaredNames('package.json', '{"scripts":{"benchmark":"x"},"devDependencies":{"tinybench":"1"}}'), ['tinybench']);
    assert.ok(declaredNames('Api.csproj', '<PackageReference Include="BenchmarkDotNet" Version="1" />').includes('benchmarkdotnet'));
    assert.ok(declaredNames('requirements-dev.txt', 'pytest_benchmark>=4 # bench\n# criterion\n').includes('pytest-benchmark'));
    assert.ok(!declaredNames('requirements.txt', '# pytest-benchmark later\n').includes('pytest-benchmark'));
    assert.ok(declaredNames('pyproject.toml', '[project]\ndependencies = ["pytest-cov>=5", "coverage[toml]"]\n').includes('coverage'));
    assert.ok(declaredNames('Cargo.toml', '[dev-dependencies]\ncriterion = "0.5"\n').includes('criterion'));
    assert.ok(!declaredNames('Cargo.toml', '[package]\nname = "app" # criterion soon\n').includes('criterion'));
    assert.ok(declaredNames('CMakeLists.txt', 'find_package(benchmark REQUIRED)\n').includes('benchmark'));
    assert.ok(!declaredNames('CMakeLists.txt', '# find_package(benchmark REQUIRED)\n').includes('benchmark'));
    const pyproject = '[project]\nname = "app"\nkeywords = ["pytest-benchmark"]\n[tool.hatch.envs.default.scripts]\ncoverage = "pytest --cov"\n';
    assert.deepEqual(declaredNames('pyproject.toml', pyproject), []);
    const groups = '[project.optional-dependencies]\ntest = [\n  "pytest-benchmark>=4",\n]\n[dependency-groups]\ndev = ["coverage"]\n[tool.poetry.group.dev.dependencies]\nmypy = "^1"\n';
    assert.deepEqual(declaredNames('pyproject.toml', groups).sort(), ['coverage', 'mypy', 'pytest-benchmark']);
    const devTools = '[tool.uv]\ndev-dependencies = ["pytest-cov>=5"]\n[tool.pdm.dev-dependencies]\nbench = ["pyperf"]\n';
    assert.deepEqual(declaredNames('pyproject.toml', devTools).sort(), ['pyperf', 'pytest-cov']);
    assert.ok(!declaredNames('Cargo.toml', '[features]\ncriterion = []\n').includes('criterion'));
    assert.ok(declaredNames('Cargo.toml', '[target.\'cfg(windows)\'.dev-dependencies]\ncriterion = "0.5"\n').includes('criterion'));
    assert.ok(declaredNames('Cargo.toml', '[dev-dependencies.criterion]\nversion = "0.5"\n').includes('criterion'));
    assert.ok(!declaredNames('Api.csproj', '<!-- <PackageReference Include="BenchmarkDotNet" /> -->').includes('benchmarkdotnet'));
    assert.deepEqual(declaredNames('vcpkg.json', 'not json'), []);
    assert.equal(isProgram(path.join(binDir, 'python.exe')), false);
    assert.equal(isProgram(path.join(binDir, 'node.exe')), true);
    assert.equal(isProgram(path.join(binDir, 'missing.exe')), false);
  });

  test('plan: runs from a skills folder with no hooks beside it, reads the profile from the config dir, creates the perf folder', () => {
    const splitSkills = path.join(testDir, 'split', 'skills');
    fs.cpSync(SKILLS_DIR, splitSkills, { recursive: true });
    assert.equal(fs.existsSync(path.join(testDir, 'split', 'hooks')), false);
    const scratchTemp = path.join(testDir, 'perf-temp');
    fs.mkdirSync(scratchTemp, { recursive: true });
    const env = testEnvironment({ Path: binDir, PATHEXT: '.EXE;.CMD', [target.configDirEnv]: configDir, TEMP: scratchTemp, TMP: scratchTemp });
    const splitPlan = path.join(splitSkills, 'optimize-performance', 'scripts', 'plan.mjs');
    const result = spawnSync(process.execPath, [splitPlan, project('split-project', { 'Api.csproj': '<Project />' })], { encoding: 'utf8', env, timeout: RUN_TIMEOUT_MS });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /install now \(essential or chosen; -DryRun first\): [^\n]*-Only [^\n]*\boha\b/);
    assert.match(result.stdout, /^meaning: "install now" = run it;/m);
    assert.ok(fs.statSync(path.join(scratchTemp, target.tempName, 'perf')).isDirectory());
  });

  // With the client's variable unset the profile comes from the client's default config dirs, in order (a default may
  // start with $XDG_CONFIG_HOME). Each default gets its own scratch home and profile, so the one read is the one asked.
  test('plan: without the config-dir variable, reads the profile from each default config dir', () => {
    const scratchTemp = path.join(testDir, 'default-temp');
    fs.mkdirSync(scratchTemp, { recursive: true });
    const profile = JSON.stringify({ selection: { chosen: [], optional: ['oha'] } });
    target.client.configDirDefault.forEach((template, index) => {
      const base = path.join(testDir, `default-${index}`);
      const homeFolder = path.join(base, 'home');
      const variable = /^\$(\w+)\//.exec(template);
      const overrides = { Path: binDir, PATHEXT: '.EXE;.CMD', USERPROFILE: homeFolder, HOME: homeFolder, TEMP: scratchTemp, TMP: scratchTemp };
      let configFolder = path.join(homeFolder, template.slice(2));
      if (variable) {
        overrides[variable[1]] = path.join(base, 'variable');
        configFolder = path.join(overrides[variable[1]], template.slice(variable[0].length));
      }
      writeFile(path.join(configFolder, 'pc-profile.json'), profile);
      const env = testEnvironment(overrides);
      // the real PC's variables play no part: drop the client's variable and every variable a default starts with
      const unsetNames = [target.configDirEnv, ...target.client.configDirDefault.map(item => /^\$(\w+)\//.exec(item)?.[1])].filter(Boolean);
      for (const name of Object.keys(env)) {
        if (unsetNames.some(unset => unset.toUpperCase() === name.toUpperCase()) && !(variable && variable[1].toUpperCase() === name.toUpperCase())) delete env[name];
      }
      const planArguments = [PLAN, project(`default-project-${index}`, { 'Api.csproj': '<Project />' })];
      const result = spawnSync(process.execPath, planArguments, { encoding: 'utf8', env, timeout: RUN_TIMEOUT_MS });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /install now \(essential or chosen; -DryRun first\): [^\n]*-Only [^\n]*\boha\b/, template);
    });
  });

  test('stacks.json: the secret and code scanners write to a file, so heavy.mjs never shows their findings', () => {
    const stacks = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'stacks.json'), 'utf8')).stacks;
    const runs = stacks.flatMap(stack => Object.values(stack.options).flat()).map(option => option.run);
    assert.ok(runs.some(run => run.startsWith('trufflehog ') && run.endsWith(' --json > <temp>/trufflehog.jsonl 2> <temp>/trufflehog.log')));
    assert.ok(runs.some(run => run.startsWith('semgrep scan ') && run.endsWith(' --json -o <temp>/semgrep.json')));
    assert.ok(!runs.some(run => run.startsWith('dotnet package list')), 'dotnet package list is not on SDK 8');
  });

  test('the Lighthouse skill pins the version the inventory names', () => {
    const inventory = JSON.parse(fs.readFileSync(path.join(SKILLS_DIR, 'fresh-pc-setup', 'inventory.json'), 'utf8'));
    const inventoryVersion = /lighthouse@(\d+\.\d+\.\d+)/.exec(inventory.tools.find(item => item.id === 'lighthouse').reason)[1];
    for (const skill of ['lighthouse', 'fresh-pc-setup']) {
      const skillText = fs.readFileSync(path.join(SKILLS_DIR, skill, 'SKILL.md'), 'utf8');
      assert.ok(skillText.includes(`lighthouse@${inventoryVersion}`), `${skill}/SKILL.md does not pin lighthouse@${inventoryVersion}`);
    }
  });

  test('the e2e and Lighthouse skills put the TEMP override inside the heavy job', () => {
    for (const skill of ['playwright-e2e', 'lighthouse']) {
      const text = fs.readFileSync(path.join(SKILLS_DIR, skill, 'SKILL.md'), 'utf8');
      assert.match(text, /heavy\.mjs (--gate )?-- env TEMP="<temp>\/browser-profiles" TMP="<temp>\/browser-profiles" npx/, skill);
      assert.doesNotMatch(text, /TEMP="<temp>\/browser-profiles" TMP="\$TEMP" node/, skill);
    }
  });

  // A real Store alias cannot be faked: stat fails on it, so isProgram falls back to the link target.
  test('isProgram reads a Microsoft Store alias by its target', { skip: !hasStoreAlias('python.exe') }, async () => {
    const { isProgram } = await import(pathToFileURL(PLAN).href);
    const STORE_PYTHON = path.join(STORE_APPS, 'python.exe');
    const target = fs.readlinkSync(STORE_PYTHON).toLowerCase();
    assert.equal(isProgram(STORE_PYTHON), !target.endsWith('appinstallerpythonredirector.exe'));
  });
});

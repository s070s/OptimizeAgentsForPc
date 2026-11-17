'use strict';
// PostToolUse for Edit and Write: runs the formatter/linter the project already has on the changed file. For a client
// that formats nothing unless its config enables its formatters, this is the formatter: prettier, eslint --fix,
// biome, ruff, rustfmt, gofmt, plus PSScriptAnalyzer findings.
const fs = require('fs');
const path = require('path');

const HOOK = 'post-edit-write';
const lib = require('./boot').loadLib(HOOK, 'report');
const PRETTIER_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.json', '.css', '.scss', '.md', '.yaml', '.yml', '.html', '.vue', '.svelte']);
const ESLINT_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.vue', '.svelte']);
const POWERSHELL_EXTENSIONS = new Set(['.ps1', '.psm1', '.psd1']);
const MAX_REPORT_LINES = 20;
const TOOL_TIMEOUT_MS = 50000;
const PRETTIER_CONFIGS = [/^\.prettierrc/, /^prettier\.config\./];
const ESLINT_CONFIGS = [/^eslint\.config\./, /^\.eslintrc/];
const BIOME_CONFIGS = [/^biome\.jsonc?$/];

function localBin(root, name) {
  const base = path.join(root, 'node_modules', '.bin', name);
  const candidates = process.platform === 'win32' ? [`${base}.cmd`, `${base}.exe`] : [base];
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

// Per tool: the config file names, and the package.json key that also configures it (null for none).
const TOOL_CONFIGS = {
  prettier: { names: PRETTIER_CONFIGS, packageJsonKey: 'prettier' },
  eslint: { names: ESLINT_CONFIGS, packageJsonKey: 'eslintConfig' },
  biome: { names: BIOME_CONFIGS, packageJsonKey: null },
};

// path.relative compares case-insensitively on Windows (a lower-case drive letter from the client meets git's C:/...
// root) and says whether the folder is still inside the repo.
function isInside(root, folder) {
  const relative = path.relative(root, folder);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// The tools (names of TOOL_CONFIGS) the project has a config for in the file's folder or any folder above it up to the
// repo root, each folder listed once: a hoisted tool without a project config would reformat the file by its own
// defaults.
function configuredTools(root, filePath) {
  const stop = path.resolve(root);
  const found = new Set();
  let folder = path.resolve(path.dirname(filePath));
  while (isInside(stop, folder)) {
    const entries = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
    const packageKeys = packageJsonKeys(path.join(folder, 'package.json'));
    for (const [tool, { names, packageJsonKey }] of Object.entries(TOOL_CONFIGS)) {
      if (entries.some(entry => names.some(pattern => pattern.test(entry))) || (packageJsonKey && packageKeys.includes(packageJsonKey))) found.add(tool);
    }
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return found;
}

function packageJsonKeys(file) {
  try {
    return Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

function ruffPath(root) {
  const venvRuff = path.join(root, '.venv', 'Scripts', 'ruff.exe');
  return fs.existsSync(venvRuff) ? venvRuff : lib.resolveCommand('ruff');
}

// Each step: [executable, args]. Only tools that already exist in the project or on PATH.
function plannedSteps(root, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const steps = [];
  const configured = PRETTIER_EXTENSIONS.has(extension) || ESLINT_EXTENSIONS.has(extension) ? configuredTools(root, filePath) : new Set();
  if (PRETTIER_EXTENSIONS.has(extension)) {
    const prettier = localBin(root, 'prettier');
    if (prettier && configured.has('prettier')) steps.push([prettier, ['--write', filePath]]);
  }
  if (ESLINT_EXTENSIONS.has(extension)) {
    const eslint = configured.has('eslint') ? localBin(root, 'eslint') : null;
    const biome = configured.has('biome') ? localBin(root, 'biome') : null;
    if (eslint) steps.push([eslint, ['--fix', filePath]]);
    else if (biome) steps.push([biome, ['check', '--write', filePath]]);
  }
  if (extension === '.py') {
    const ruff = ruffPath(root);
    if (ruff) steps.push([ruff, ['format', filePath]], [ruff, ['check', '--fix', filePath]]);
  }
  if (POWERSHELL_EXTENSIONS.has(extension)) {
    const pwsh = lib.resolveCommand('pwsh');
    const quotedPath = filePath.replace(/'/g, "''");
    // report only: -Fix renamed functions without their calls and added a BOM; findings are information (exit 0)
    const script = `if (Get-Module -ListAvailable -Name PSScriptAnalyzer) { Invoke-ScriptAnalyzer -Path '${quotedPath}' | ForEach-Object { "$($_.Severity) line $($_.Line) $($_.RuleName): $($_.Message)" } }`;
    if (pwsh) steps.push([pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], true]);
  }
  if (extension === '.rs') {
    const rustfmt = lib.resolveCommand('rustfmt');
    if (rustfmt) steps.push([rustfmt, [filePath]]);
  }
  if (extension === '.go') {
    const gofmt = lib.resolveCommand('gofmt');
    if (gofmt) steps.push([gofmt, ['-w', filePath]]);
  }
  return steps;
}

lib.main(HOOK, input => {
  const filePath = lib.field(lib.field(input, 'tool_input'), 'file_path');
  if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return;
  const topLevel = lib.run('git', ['-C', path.dirname(filePath), 'rev-parse', '--show-toplevel']);
  if (topLevel.status !== 0) return;
  const root = topLevel.stdout.trim();

  const findings = [];
  for (const [executable, args, reportsFindings] of plannedSteps(root, filePath)) {
    const result = lib.run(executable, args, { cwd: root, timeout: TOOL_TIMEOUT_MS });
    const output = `${result.stdout}${result.stderr}`.trim();
    if (result.status !== 0) {
      const firstLines = output.split(/\r?\n/).slice(0, MAX_REPORT_LINES).join('\n');
      lib.writeErr(`hook ${HOOK}: ${path.basename(executable)} failed on ${filePath} (exit ${result.status}):\n${firstLines}\n`);
      process.exit(2);
    }
    if (output && reportsFindings) findings.push(...output.split(/\r?\n/));
    else if (output) lib.log(HOOK, `${path.basename(executable)}: ${output.split(/\r?\n/)[0]}`);
  }

  // Findings may predate this edit, so they go to the model as context, not as a failure.
  if (findings.length > 0) {
    const shown = findings.slice(0, MAX_REPORT_LINES).join('\n');
    const more = findings.length > MAX_REPORT_LINES ? `\n(+${findings.length - MAX_REPORT_LINES} more)` : '';
    lib.writeOut(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: `PSScriptAnalyzer findings in ${filePath} (information; may predate this edit):\n${shown}${more}`,
      },
    }));
  }
});

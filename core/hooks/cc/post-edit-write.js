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

// A session's wip.md is re-read on every resume: past these sizes it is a log, not the in-flight table it should be.
const WIP_FILE = /[\\/]memory[\\/]wip\.md$/i;
const WIP_MAX_BYTES = 8 * 1024;
const WIP_MAX_LINE_CHARS = 400;

function wipSizeNote(filePath) {
  if (!WIP_FILE.test(filePath)) return null;
  const text = fs.readFileSync(filePath, 'utf8');
  const longLines = text.split(/\r?\n/).filter(line => line.length > WIP_MAX_LINE_CHARS).length;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= WIP_MAX_BYTES && longLines === 0) return null;
  return `wip.md is ${Math.round(bytes / 1024)} KB with ${longLines} line(s) over ${WIP_MAX_LINE_CHARS} characters: keep only the in-flight table (edited in place, about 300 characters per row), Done (one short line per landed task), Next, Decisions, Blockers; move history to git or the handoff files (skill program-ledger)`;
}

// A file the repo does not track yet, written with LF only, in a folder whose tracked files are committed with CRLF:
// the Write tool's LF would make it the odd one out, so it gets CRLF like its neighbours of the same extension.
// Tracked files keep theirs; a shell script never gets CRLF (bash fails on \r). Bytes, not text: a file that is no
// UTF-8 keeps every byte.
const EOL_NEIGHBOURS_CHECKED = 20;
const LF_ONLY_EXTENSIONS = new Set(['.sh', '.bash', '.zsh']);
const BYTE = { lf: 0x0a, cr: 0x0d, nul: 0x00 };

function isShellScript(filePath, bytes) {
  return LF_ONLY_EXTENSIONS.has(path.extname(filePath).toLowerCase()) || bytes.subarray(0, 2).toString('latin1') === '#!';
}

// The bytes with every LF turned into CRLF.
function withCrlf(bytes) {
  const lineCount = bytes.reduce((count, byte) => count + (byte === BYTE.lf ? 1 : 0), 0);
  const converted = Buffer.alloc(bytes.length + lineCount);
  let offset = 0;
  for (const byte of bytes) {
    if (byte === BYTE.lf) converted[offset++] = BYTE.cr;
    converted[offset++] = byte;
  }
  return converted;
}

function matchNeighbourLineEndings(root, filePath) {
  const folder = path.dirname(filePath);
  const extension = path.extname(filePath).toLowerCase();
  if (lib.run('git', ['-C', folder, 'ls-files', '--error-unmatch', '--', path.basename(filePath)]).status === 0) return null;
  const listing = lib.run('git', ['-C', folder, 'ls-files', '--eol', '--', '.']);
  if (listing.status !== 0) return null;
  const sameKind = listing.stdout.split(/\r?\n/).filter(line => {
    const name = line.split('\t').pop();
    return line.trim() !== '' && !name.includes('/') && path.extname(name).toLowerCase() === extension;
  });
  const indexEndings = sameKind.slice(0, EOL_NEIGHBOURS_CHECKED).map(line => (/^i\/(\S+)/.exec(line) || [])[1]).filter(Boolean);
  const crlf = indexEndings.filter(ending => ending === 'crlf').length;
  if (indexEndings.length === 0 || crlf * 2 <= indexEndings.length) return null;
  // an eol or text attribute (.gitattributes) already decides how git stores the file
  const attributes = lib.run('git', ['-C', folder, 'check-attr', 'eol', 'text', '--', path.basename(filePath)]);
  if (attributes.status !== 0 || /: (?:eol|text): (?!unspecified)/.test(attributes.stdout)) return null;
  const bytes = fs.readFileSync(filePath);
  if (bytes.includes(BYTE.cr) || bytes.includes(BYTE.nul) || !bytes.includes(BYTE.lf) || isShellScript(filePath, bytes)) return null;
  fs.writeFileSync(filePath, withCrlf(bytes));
  return `${path.relative(root, filePath)}: line endings set to CRLF like the tracked files of its folder`;
}

lib.main(HOOK, input => {
  const filePath = lib.field(lib.field(input, 'tool_input'), 'file_path');
  if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return;
  const wipNote = wipSizeNote(filePath);
  if (wipNote) {
    lib.writeOut(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: wipNote } }));
    return;
  }
  const topLevel = lib.run('git', ['-C', path.dirname(filePath), 'rev-parse', '--show-toplevel']);
  if (topLevel.status !== 0) return;
  const root = topLevel.stdout.trim();
  const eolNote = matchNeighbourLineEndings(root, filePath);
  if (eolNote) lib.log(HOOK, eolNote);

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

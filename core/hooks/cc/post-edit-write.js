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
const RUFF_CONFIGS = [/^\.?ruff\.toml$/];

function localBin(root, name) {
  const base = path.join(root, 'node_modules', '.bin', name);
  const candidates = process.platform === 'win32' ? [`${base}.cmd`, `${base}.exe`] : [base];
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

// Per tool: the config file names, the package.json key that also configures it (null for none), and a pyproject.toml
// table pattern that does (null for none).
const TOOL_CONFIGS = {
  prettier: { names: PRETTIER_CONFIGS, packageJsonKey: 'prettier', pyprojectTable: null },
  eslint: { names: ESLINT_CONFIGS, packageJsonKey: 'eslintConfig', pyprojectTable: null },
  biome: { names: BIOME_CONFIGS, packageJsonKey: null, pyprojectTable: null },
  ruff: { names: RUFF_CONFIGS, packageJsonKey: null, pyprojectTable: /^\s*\[tool\.ruff[\].]/m },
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
    const pyprojectText = entries.includes('pyproject.toml') ? readText(path.join(folder, 'pyproject.toml')) : '';
    for (const [tool, { names, packageJsonKey, pyprojectTable }] of Object.entries(TOOL_CONFIGS)) {
      const hasConfigFile = entries.some(entry => names.some(pattern => pattern.test(entry)));
      const hasPackageKey = packageJsonKey !== null && packageKeys.includes(packageJsonKey);
      const hasPyprojectTable = pyprojectTable !== null && pyprojectTable.test(pyprojectText);
      if (hasConfigFile || hasPackageKey || hasPyprojectTable) found.add(tool);
    }
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return found;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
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

// How a step's output counts: a formatter (no kind) that fails is a failure; a lint step's exit 1 with output (what is
// left after --fix) and a report step's output (always exit 0) are findings, information for the model.
const STEP_KIND = { lint: 'lint', report: 'report' };

// Each step: [executable, args, kind, label]. Only tools that already exist in the project or on PATH.
function plannedSteps(root, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const steps = [];
  const configured = PRETTIER_EXTENSIONS.has(extension) || ESLINT_EXTENSIONS.has(extension) || extension === '.py'
    ? configuredTools(root, filePath) : new Set();
  if (PRETTIER_EXTENSIONS.has(extension)) {
    const prettier = localBin(root, 'prettier');
    if (prettier && configured.has('prettier')) steps.push([prettier, ['--write', filePath]]);
  }
  if (ESLINT_EXTENSIONS.has(extension)) {
    const eslint = configured.has('eslint') ? localBin(root, 'eslint') : null;
    const biome = configured.has('biome') ? localBin(root, 'biome') : null;
    if (eslint) steps.push([eslint, ['--fix', filePath], STEP_KIND.lint]);
    else if (biome) steps.push([biome, ['check', '--write', filePath], STEP_KIND.lint]);
  }
  if (extension === '.py' && configured.has('ruff')) {
    const ruff = ruffPath(root);
    if (ruff) steps.push([ruff, ['format', filePath]], [ruff, ['check', '--fix', filePath], STEP_KIND.lint]);
  }
  if (POWERSHELL_EXTENSIONS.has(extension)) {
    const pwsh = lib.resolveCommand('pwsh');
    const quotedPath = filePath.replace(/'/g, "''");
    // report only: -Fix renamed functions without their calls and added a BOM; findings are information (exit 0)
    const script = `if (Get-Module -ListAvailable -Name PSScriptAnalyzer) { Invoke-ScriptAnalyzer -Path '${quotedPath}' | ForEach-Object { "$($_.Severity) line $($_.Line) $($_.RuleName): $($_.Message)" } }`;
    if (pwsh) steps.push([pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], STEP_KIND.report, 'PSScriptAnalyzer']);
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

// The repo root: the nearest folder above the file that holds a .git (a folder, or a file in a worktree); null outside a
// repo. Walking up costs no process, where `git rev-parse` cost about 100 ms per edit.
function findRepoRoot(startFolder) {
  let folder = path.resolve(startFolder);
  while (!fs.existsSync(path.join(folder, '.git'))) {
    const parent = path.dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
  return folder;
}

// Only a file the tool call creates can be a new, untracked file: a Write (content, also a patch's Add File) or an
// Edit with old_string "" (creates the file).
function createsFile(toolInput) {
  return typeof toolInput.content === 'string' || toolInput.old_string === '';
}

function matchNeighbourLineEndings(root, filePath) {
  const bytes = fs.readFileSync(filePath);
  if (bytes.includes(BYTE.cr) || bytes.includes(BYTE.nul) || !bytes.includes(BYTE.lf) || isShellScript(filePath, bytes)) return null;
  const folder = path.dirname(filePath);
  const extension = path.extname(filePath).toLowerCase();
  const listing = lib.run('git', ['-C', folder, '-c', 'core.quotePath=false', 'ls-files', '--eol', '--', '.']);
  if (listing.status !== 0) return null;
  const entries = listing.stdout.split(/\r?\n/).filter(line => line.trim() !== '').map(line => ({ line, name: line.split('\t').pop() }));
  // a tracked file keeps the line ends it has
  if (entries.some(entry => entry.name.toLowerCase() === path.basename(filePath).toLowerCase())) return null;
  const sameKind = entries.filter(entry => !entry.name.includes('/') && path.extname(entry.name).toLowerCase() === extension).map(entry => entry.line);
  const indexEndings = sameKind.slice(0, EOL_NEIGHBOURS_CHECKED).map(line => (/^i\/(\S+)/.exec(line) || [])[1]).filter(Boolean);
  const crlf = indexEndings.filter(ending => ending === 'crlf').length;
  if (indexEndings.length === 0 || crlf * 2 <= indexEndings.length) return null;
  // an eol or text attribute (.gitattributes) already decides how git stores the file
  const attributes = lib.run('git', ['-C', folder, 'check-attr', 'eol', 'text', '--', path.basename(filePath)]);
  if (attributes.status !== 0 || /: (?:eol|text): (?!unspecified)/.test(attributes.stdout)) return null;
  fs.writeFileSync(filePath, withCrlf(bytes));
  return `${path.relative(root, filePath)}: line endings set to CRLF like the tracked files of its folder`;
}


// Findings (a lint step's leftovers, PSScriptAnalyzer's report) are sent once per session: the same finding of the same
// file is not sent again after the next edit. The state is one file per session in the client's temp folder; a finding
// is known by its text without line numbers, so an edit that only moves it does not bring it back.
function seenFilePath(sessionId) {
  const startFile = lib.startFilePath(sessionId);
  return startFile ? startFile.replace(/\.start$/, '.post-edit.json') : null;
}

function readSeenFindings(seenFile) {
  try {
    const seen = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
    return seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {};
  } catch {
    return {};
  }
}

function findingKey(finding) {
  const withoutPlace = finding.line.replace(/\bline \d+\b/g, 'line').replace(/:\d+:\d+:?/g, ':').replace(/^\s*\d+:\d+\s+/, '');
  return `${finding.label}|${withoutPlace.trim()}`;
}

// The findings not sent before in this session for the file; the state then holds this edit's findings of the file.
function takeNewFindings(sessionId, filePath, findings) {
  const seenFile = seenFilePath(sessionId);
  if (!seenFile) return findings;
  // most edits have no findings and no state: nothing to read or write
  if (findings.length === 0 && !fs.existsSync(seenFile)) return findings;
  const seen = readSeenFindings(seenFile);
  const known = new Set(Array.isArray(seen[filePath]) ? seen[filePath] : []);
  const fresh = findings.filter(finding => !known.has(findingKey(finding)));
  try {
    lib.ensureTempDir();
    lib.writeFileAtomic(seenFile, JSON.stringify({ ...seen, [filePath]: findings.map(findingKey) }));
  } catch {
    // the findings are sent again next time
  }
  return fresh;
}

// A run that ended at its timeout (or had no time left): the tool did not check the file.
function isTimeout(result) {
  return result.errorCode === 'ETIMEDOUT' || (result.status === -1 && !result.errorCode);
}

lib.main(HOOK, input => {
  const toolInput = lib.field(input, 'tool_input');
  const filePath = lib.field(toolInput, 'file_path');
  if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return;
  const wipNote = wipSizeNote(filePath);
  if (wipNote) {
    lib.writeOut(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: wipNote } }));
    return;
  }
  const root = findRepoRoot(path.dirname(filePath));
  if (!root) return;
  const eolNote = createsFile(toolInput) ? matchNeighbourLineEndings(root, filePath) : null;
  if (eolNote) lib.log(HOOK, eolNote);

  const findings = [];
  const notChecked = [];
  for (const [executable, args, kind, label] of plannedSteps(root, filePath)) {
    const result = lib.run(executable, args, { cwd: root, timeout: TOOL_TIMEOUT_MS });
    const output = `${result.stdout}${result.stderr}`.trim();
    const toolName = label || path.basename(executable);
    if (result.status !== 0 && isTimeout(result)) {
      notChecked.push(`${toolName} not checked (timeout)`);
      continue;
    }
    // what a lint step leaves after its fixes is a finding, like PSScriptAnalyzer's; any other failure is one of the tool
    const isLintFinding = kind === STEP_KIND.lint && result.status === 1 && output !== '';
    if (result.status !== 0 && !isLintFinding) {
      const firstLines = output.split(/\r?\n/).slice(0, MAX_REPORT_LINES).join('\n');
      lib.writeErr(`hook ${HOOK}: ${path.basename(executable)} failed on ${filePath} (exit ${result.status}):\n${firstLines}\n`);
      process.exit(2);
    }
    if (output && (kind === STEP_KIND.report || isLintFinding)) {
      findings.push(...output.split(/\r?\n/).filter(line => line.trim() !== '').map(line => ({ label: toolName, line })));
    } else if (output) {
      lib.log(HOOK, `${toolName}: ${output.split(/\r?\n/)[0]}`);
    }
  }

  // Findings may predate this edit, so they go to the model as context, not as a failure.
  const fresh = takeNewFindings(lib.field(input, 'session_id'), filePath, findings);
  const notes = [];
  if (fresh.length > 0) {
    const labels = [...new Set(fresh.map(finding => finding.label))].join(', ');
    const shown = fresh.slice(0, MAX_REPORT_LINES).map(finding => finding.line).join('\n');
    const more = fresh.length > MAX_REPORT_LINES ? `\n(+${fresh.length - MAX_REPORT_LINES} more)` : '';
    const repeated = findings.length - fresh.length > 0 ? `\n(${findings.length - fresh.length} earlier findings unchanged)` : '';
    notes.push(`${labels} findings in ${filePath} (information; may predate this edit):\n${shown}${more}${repeated}`);
  }
  notes.push(...notChecked.map(note => `${note} on ${filePath}`));
  if (notes.length > 0) {
    lib.writeOut(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notes.join('\n') } }));
  }
});

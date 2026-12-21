// tools/toml-merge.mjs: the TOML parser and the managed block in Codex's config.toml (pure functions, no files touched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { END_MARKER, START_MARKER, TomlDateTime, TomlError, exportManagedBlock, mergeManagedBlock, parseToml, removeManagedBlock } from '../../tools/toml-merge.mjs';
import { SCRATCH_BASE } from '../support/rendered-clients.mjs';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(REPO_DIR, 'tools', 'toml-merge.mjs');
// The secret patterns sync.ps1 hands to export, read from sync.ps1 itself so these tests check the real ones.
const SYNC_TEXT = fs.readFileSync(path.join(REPO_DIR, 'sync.ps1'), 'utf8');
// a PowerShell single-quoted pattern as toml-merge.mjs takes it (clients/codex/sync.ps1 ConvertTo-ScriptPattern)
const toScriptPattern = quoted => {
  const source = quoted.replace(/''/g, "'");
  return source.startsWith('(?i)') ? { source: source.slice(4), flags: 'i' } : source;
};
const syncPattern = name => toScriptPattern(new RegExp(`^\\$${name} = '((?:[^']|'')*)'`, 'm').exec(SYNC_TEXT)[1]);
const valuePatternBlock = /^\$SecretValuePatterns = @\(\n([\s\S]*?)\n\)/m.exec(SYNC_TEXT.replace(/\r\n/g, '\n'))[1];
const REAL_SECRETS = {
  namePattern: syncPattern('SecretNamePattern'),
  valuePatterns: [...valuePatternBlock.matchAll(/^\s+'((?:[^']|'')*)'$/gm)].map(match => toScriptPattern(match[1])),
  longWordPattern: syncPattern('LongWordPattern'),
};

const BLOCK = [
  '[agents.searcher]', 'description = "Read-only search"', 'config_file = "agents/searcher.toml"', '',
  '[mcp_servers.playwright]', 'command = "npx"', 'args = ["-y", "@playwright/mcp@0.0.84"]', 'enabled = false', '',
].join('\n');

const plain = value => JSON.parse(JSON.stringify(value, (key, item) => (typeof item === 'bigint' ? Number(item) : item instanceof TomlDateTime ? item.text : item)));

test('parseToml reads the TOML 1.0 value kinds, tables, arrays of tables and dotted keys', () => {
  const text = [
    'name = "a\\tb\\u00e9"', "literal = 'C:\\x'", 'multi = """', 'one \\', '   two"""', "raw = '''", "x\\y'''",
    'int = 1_000', 'hex = 0xff', 'neg = -3', 'float = 6.5e1', 'inf = -inf', 'yes = true',
    'when = 1979-05-27T07:32:00Z', 'day = 1979-05-27', 'spaced = 1979-05-27 07:32:00',
    'list = [1, [2, 3], { a = 1 }, # comment', ']', 'point = { x = 1, y.z = 2 }', 'a.b.c = 1', 'a.b.d = 2',
    '', '[t."quoted key".s]', 'v = 1', '[[arr]]', 'k = 1', '[[arr]]', 'k = 2', '[arr.sub]', 'n = 3',
  ].join('\n');
  const data = plain(parseToml(text).data);
  assert.equal(data.name, 'a\tb\u00e9');
  assert.equal(data.literal, 'C:\\x');
  assert.equal(data.multi, 'one two');
  assert.equal(data.raw, 'x\\y');
  assert.deepEqual([data.int, data.hex, data.neg, data.float, data.inf, data.yes], [1000, 255, -3, 65, null, true]);
  assert.deepEqual([data.when, data.day, data.spaced], ['1979-05-27T07:32:00Z', '1979-05-27', '1979-05-27 07:32:00']);
  assert.deepEqual(data.list, [1, [2, 3], { a: 1 }]);
  assert.deepEqual(data.point, { x: 1, y: { z: 2 } });
  assert.deepEqual(data.a, { b: { c: 1, d: 2 } });
  assert.deepEqual(data.t, { 'quoted key': { s: { v: 1 } } });
  assert.deepEqual(data.arr, [{ k: 1 }, { k: 2, sub: { n: 3 } }]);
});

test('parseToml refuses invalid TOML with its line and column', () => {
  const invalid = [
    'a = 1\na = 2', '[t]\n[t]', 'a = { b = 1 }\n[a]', 'a.b = 1\n[a.b]', 'a = "open', 'a = 1 b = 2', 'a = [1 2]', 'a =', '= 1',
    'a = "\\q"', 'a = 01', 'a = 1979-13-01', '[a]\nb = 1\n[[a]]', 'a = [1]\n[[a]]', 'a = """x', "a = '''x", 'a = 1\r', 'a = tru',
    // a dotted key does not extend an inline table written whole; a day the month does not have
    't = { a = { x = 1 }, a.y = 2 }', 'd = 2026-02-30', 'd = 2023-02-29', 'd = 2026-04-31T00:00:00Z', 'd = 1900-02-29',
  ];
  for (const text of invalid) assert.throws(() => parseToml(text), TomlError, JSON.stringify(text));
  assert.deepEqual(plain(parseToml('leap = 2024-02-29\ncentury = 2000-02-29\nt = { a.x = 1, a.y = 2 }').data),
    { leap: '2024-02-29', century: '2000-02-29', t: { a: { x: 1, y: 2 } } });
  const error = (() => { try { parseToml('ok = 1\nbad = [1 2]'); } catch (caught) { return caught; } })();
  assert.equal(error.line, 2);
});

test('parseToml lists the top-level statements with their line positions', () => {
  const text = '# top\nmodel = "x"\n\n# about t\n[t]\nk = 1 # trailing\n[[a]]\n';
  const statements = parseToml(text).statements;
  assert.deepEqual(statements.map(statement => [statement.kind, statement.key, text.slice(statement.start, statement.end).trim()]), [
    ['comment', undefined, '# top'], ['pair', ['model'], 'model = "x"'], ['comment', undefined, '# about t'], ['table', ['t'], '[t]'],
    ['pair', ['k'], 'k = 1 # trailing'], ['tableArray', ['a'], '[[a]]'],
  ]);
});

test('a missing or empty config.toml gets the block alone; a second merge is unchanged', () => {
  const created = mergeManagedBlock('', BLOCK);
  assert.equal(created.state, 'created');
  assert.ok(created.text.startsWith(START_MARKER));
  assert.ok(created.text.trimEnd().endsWith(END_MARKER));
  assert.match(created.text, /^# owned: \[\["agents","searcher"\],\["mcp_servers","playwright"\]\]$/m);
  assert.deepEqual(plain(parseToml(created.text).data).agents, { searcher: { description: 'Read-only search', config_file: 'agents/searcher.toml' } });
  assert.equal(mergeManagedBlock(created.text, BLOCK).state, 'unchanged');
  assert.equal(mergeManagedBlock('\n\n', BLOCK).state, 'merged');
});

test('the block goes before the first table with its comments; root keys, user tables and comments stay byte for byte', () => {
  const live = '# my settings\nmodel = "gpt-5"\napproval_policy = "on-request"\n\n# my server\n[mcp_servers.mine]\ncommand = "x" # why\n\n[profiles.fast]\nmodel = "y"\n';
  const result = mergeManagedBlock(live, BLOCK);
  assert.equal(result.state, 'merged');
  const start = result.text.indexOf(START_MARKER);
  assert.equal(result.text.slice(0, start), '# my settings\nmodel = "gpt-5"\napproval_policy = "on-request"\n\n');
  assert.ok(result.text.endsWith('# my server\n[mcp_servers.mine]\ncommand = "x" # why\n\n[profiles.fast]\nmodel = "y"\n'));
  const data = plain(parseToml(result.text).data);
  assert.equal(data.model, 'gpt-5', 'root keys still belong to the root table');
  assert.deepEqual(Object.keys(data.mcp_servers).sort(), ['mine', 'playwright']);
  assert.equal(mergeManagedBlock(result.text, BLOCK).state, 'unchanged', 'second run is a no-op');
});

// A block written before the repo was renamed from OptimizeAgentsForPc (2026-12-20) has the former marker names.
test('a block with the former marker names is the managed block: merge rewrites it with the current names, remove takes it out', () => {
  const current = mergeManagedBlock('# mine\nmodel = "gpt-5"\n', BLOCK).text;
  const former = current.replace(/^# (>>>|<<<) tailor-agents/gm, '# $1 optimize-agents').replace('(TailorAgents)', '(OptimizeAgentsForPc)');
  assert.notEqual(former, current);
  const merged = mergeManagedBlock(former, BLOCK);
  assert.equal(merged.state, 'merged');
  assert.equal(merged.text, current, 'one block, with the current names, and the PC\'s text as it was');
  const removed = removeManagedBlock(former);
  assert.equal(removed.state, 'removed');
  assert.equal(removed.text, '# mine\nmodel = "gpt-5"\n');
  // CRLF and a BOM stay
  const crlf = mergeManagedBlock(`\uFEFF${former.replace(/\n/g, '\r\n')}`, BLOCK);
  assert.equal(crlf.text, `\uFEFF${current.replace(/\n/g, '\r\n')}`);
});

test('a file of root keys only gets the block at its end', () => {
  const result = mergeManagedBlock('model = "gpt-5"', BLOCK);
  assert.ok(result.text.startsWith('model = "gpt-5"\n\n# >>> tailor-agents'));
  assert.equal(plain(parseToml(result.text).data).model, 'gpt-5');
});

test('a new template replaces the old block; tables Codex appended inside it are moved below it', () => {
  const first = mergeManagedBlock('model = "gpt-5"\n', BLOCK).text;
  const appended = first.replace(`${END_MARKER}\n`, `[hooks.state."C:/h/hooks.json:pre_tool_use:0:0"]\ntrusted_hash = "abc"\n${END_MARKER}\n`);
  const newBlock = BLOCK.replace('Read-only search', 'Searches');
  const result = mergeManagedBlock(appended, newBlock);
  assert.equal(result.state, 'merged');
  assert.match(result.notes.join('\n'), /hooks\.state.*moved below/);
  const data = plain(parseToml(result.text).data);
  assert.equal(data.agents.searcher.description, 'Searches');
  assert.equal(data.hooks.state['C:/h/hooks.json:pre_tool_use:0:0'].trusted_hash, 'abc');
  assert.ok(result.text.indexOf('[hooks.state.') > result.text.indexOf(END_MARKER));
  assert.equal(mergeManagedBlock(result.text, newBlock).state, 'unchanged');
});

test('the PC\'s edits inside a block table survive a re-install: extra keys and an MCP server\'s enabled stay, other values reset with a note', () => {
  const template = `${BLOCK}[sandbox_workspace_write]\nnetwork_access = false\nwritable_roots = ["C:/a"]\n`;
  const installed = mergeManagedBlock('model = "x"\n', template).text;
  const edited = installed
    .replace('enabled = false', 'enabled = true\nstartup_timeout_sec = 60')
    .replace('network_access = false', 'network_access = true')
    .replace('["C:/a"]', '["C:/a", "C:/b"]');
  const result = mergeManagedBlock(edited, template);
  assert.equal(result.state, 'merged');
  const data = plain(parseToml(result.text).data);
  assert.equal(data.mcp_servers.playwright.enabled, true, 'enabled stays the PC\'s');
  assert.equal(data.mcp_servers.playwright.startup_timeout_sec, 60, 'a key the template does not set stays');
  assert.equal(data.sandbox_workspace_write.network_access, false, 'another differing value goes back to the repo value');
  assert.deepEqual(data.sandbox_workspace_write.writable_roots, ['C:/a']);
  assert.deepEqual(result.notes, [
    'config.toml: sandbox_workspace_write.network_access reset to the repo value (was true)',
    'config.toml: sandbox_workspace_write.writable_roots reset to the repo value (was ["C:/a", "C:/b"])',
  ]);
  assert.ok(result.text.indexOf('startup_timeout_sec') < result.text.indexOf(END_MARKER));
  const again = mergeManagedBlock(result.text, template);
  assert.equal(again.state, 'unchanged');
  assert.deepEqual(again.notes, []);
});

test('a key the repo wrote earlier and dropped is removed with a note; the PC\'s own key in that table stays', () => {
  const installed = mergeManagedBlock('model = "x"\n', BLOCK).text;
  assert.match(installed, /^# repo-keys: \{.*\\"command\\".*\}$/m);
  const edited = installed.replace('enabled = false', 'enabled = false\nstartup_timeout_sec = 60');
  const urlTemplate = [
    '[agents.searcher]', 'description = "Read-only search"', 'config_file = "agents/searcher.toml"', '',
    '[mcp_servers.playwright]', 'url = "http://x"', 'enabled = false', '',
  ].join('\n');
  const result = mergeManagedBlock(edited, urlTemplate);
  const server = plain(parseToml(result.text).data).mcp_servers.playwright;
  assert.deepEqual(server, { url: 'http://x', enabled: false, startup_timeout_sec: 60 });
  assert.deepEqual(result.notes, [
    'config.toml: mcp_servers.playwright.command removed (no longer in the repo)',
    'config.toml: mcp_servers.playwright.args removed (no longer in the repo)',
  ]);
  const again = mergeManagedBlock(result.text, urlTemplate);
  assert.equal(again.state, 'unchanged');
  assert.deepEqual(again.notes, []);
});

test('a block without the repo-keys line (older install) keeps every extra key as the PC\'s', () => {
  const installed = mergeManagedBlock('model = "x"\n', BLOCK).text.replace(/^# repo-keys: .*\n/m, '');
  assert.doesNotMatch(installed, /repo-keys/);
  const urlTemplate = '[mcp_servers.playwright]\nurl = "http://x"\nenabled = false\n';
  const result = mergeManagedBlock(installed, urlTemplate);
  const server = plain(parseToml(result.text).data).mcp_servers.playwright;
  assert.equal(server.command, 'npx');
  assert.equal(server.url, 'http://x');
  assert.deepEqual(result.notes.filter(note => note.includes('removed')), []);
  assert.equal(mergeManagedBlock(result.text, urlTemplate).state, 'unchanged');
});

test('a table the user defines is kept and the block leaves it out; omitted tables are not written', () => {
  const live = '[mcp_servers.playwright]\ncommand = "my-own"\n';
  const result = mergeManagedBlock(live, BLOCK);
  assert.deepEqual(result.kept, ['mcp_servers.playwright']);
  assert.equal(plain(parseToml(result.text).data).mcp_servers.playwright.command, 'my-own');
  assert.ok(!result.text.includes('@playwright/mcp'));
  const omitted = mergeManagedBlock('', BLOCK, { omit: [['mcp_servers']] });
  assert.ok(!omitted.text.includes('mcp_servers'));
  assert.ok(omitted.text.includes('[agents.searcher]'));
  const blocked = mergeManagedBlock('mcp_servers = 1\n', BLOCK);
  assert.deepEqual(blocked.kept, ['mcp_servers.playwright'], 'a value in the way keeps the block out of it');
});

test('a sub-table the user adds below a block table does not make the block table the user\'s', () => {
  const installed = mergeManagedBlock('model = "x"\n', BLOCK).text;
  const live = `${installed}\n[mcp_servers.playwright.env]\nFOO = "1"\n`;
  const result = mergeManagedBlock(live, BLOCK);
  assert.deepEqual(result.kept, []);
  assert.equal(result.state, 'unchanged');
  const server = plain(parseToml(result.text).data).mcp_servers.playwright;
  assert.equal(server.command, 'npx');
  assert.deepEqual(server.env, { FOO: '1' });
  const withoutBlock = mergeManagedBlock('[mcp_servers.playwright.env]\nFOO = "1"\n', BLOCK);
  assert.deepEqual(plain(parseToml(withoutBlock.text).data).mcp_servers.playwright.env, { FOO: '1' });
  assert.equal(plain(parseToml(withoutBlock.text).data).mcp_servers.playwright.command, 'npx');
});

test('a block table whose key is already a sub-table of the PC ([x.set] against set = { ... }) is kept as the PC\'s, not refused', () => {
  const template = '[agents.searcher]\ndescription = "s"\n\n[shell_environment_policy]\nset = { CI = "true" }\n';
  const live = 'model = "x"\n\n[shell_environment_policy.set]\nFOO = "1"\n';
  const result = mergeManagedBlock(live, template);
  assert.equal(result.state, 'merged');
  assert.deepEqual(result.kept, ['shell_environment_policy']);
  const data = plain(parseToml(result.text).data);
  assert.deepEqual(data.shell_environment_policy, { set: { FOO: '1' } });
  assert.equal(data.agents.searcher.description, 's');
});

test('a BOM and CRLF line endings are kept', () => {
  const live = '\uFEFFmodel = "gpt-5"\r\n\r\n[profiles.fast]\r\nmodel = "y"\r\n';
  const result = mergeManagedBlock(live, BLOCK.replace(/\n/g, '\r\n'));
  assert.ok(result.text.startsWith('\uFEFFmodel = "gpt-5"\r\n'));
  assert.ok(!/[^\r]\n/.test(result.text), 'every line ends in CRLF');
  assert.equal(mergeManagedBlock(result.text, BLOCK).state, 'unchanged');
});

test('mixed line endings: the PC\'s lines keep their own, the block\'s lines take the ending most lines use', () => {
  const live = 'model = "gpt-5"\r\nother = 1\n\r\n[profiles.fast]\r\nmodel = "y"\n';
  const result = mergeManagedBlock(live, BLOCK);
  assert.equal(result.state, 'merged');
  const start = result.text.indexOf(START_MARKER);
  const endLine = result.text.indexOf('\n', result.text.indexOf(END_MARKER)) + 1;
  assert.equal(result.text.slice(0, start), 'model = "gpt-5"\r\nother = 1\n\r\n');
  assert.equal(result.text.slice(endLine), '[profiles.fast]\r\nmodel = "y"\n');
  const blockText = result.text.slice(start, endLine);
  assert.ok(!/[^\r]\n/.test(blockText), 'the block\'s lines take the majority ending (CRLF)');
  assert.equal(mergeManagedBlock(result.text, BLOCK).state, 'unchanged');
});

test('a block table under an inline table the PC owns (agents = { ... }) is kept as the PC\'s, not refused', () => {
  const block = `[agents.reviewer]\ndescription = "Review"\n\n${BLOCK}`;
  const result = mergeManagedBlock('agents = { max_threads = 4 }\n', block);
  assert.equal(result.state, 'merged', result.notes.join('; '));
  assert.deepEqual(result.kept, ['agents.reviewer', 'agents.searcher']);
  const data = plain(parseToml(result.text).data);
  assert.deepEqual(data.agents, { max_threads: 4 });
  assert.equal(data.mcp_servers.playwright.command, 'npx');
});

test('invalid TOML, broken markers or a missing owned line refuse and leave the file alone', () => {
  for (const live of [
    'model = "x\n', `${START_MARKER}\n[agents.x]\n`, `${END_MARKER}\n${START_MARKER}\n# owned: []\n`,
    `${START_MARKER}\n[agents.x]\n${END_MARKER}\n`, `${START_MARKER}\n# owned: nope\n${END_MARKER}\n`,
  ]) {
    const result = mergeManagedBlock(live, BLOCK);
    assert.equal(result.state, 'refused', JSON.stringify(live));
    assert.equal(result.text, live);
    assert.match(result.notes[0], /left alone/);
  }
});

test('exportManagedBlock returns the template with the live block tables, secrets left out and paths turned into tokens', () => {
  const template = '# repo template\n[agents.searcher]\ndescription = "old"\n\n[mcp_servers.playwright]\ncommand = "npx"\n';
  const liveBlock = '[agents.searcher]\ndescription = "new"\nconfig_file = "C:/Users/me/.codex/agents/searcher.toml"\n\n[mcp_servers.playwright]\ncommand = "npx"\nenv = { TOKEN = "x" }\napi_key = "sk-abcdefabcdefabcdefabcdef"\n';
  const live = mergeManagedBlock('model = "x"\n', liveBlock).text;
  const spec = { paths: [['C:\\Users\\me\\.codex', '<CFG>']], secrets: { namePattern: { source: 'key|token|secret|password', flags: 'i' }, valuePatterns: ['sk-[A-Za-z0-9]{20,}'] } };
  const result = exportManagedBlock(live, template, spec);
  assert.equal(result.text, '# repo template\n[agents.searcher]\ndescription = "new"\nconfig_file = "<CFG>/agents/searcher.toml"\n\n[mcp_servers.playwright]\ncommand = "npx"\n');
  assert.deepEqual(result.secretPaths.sort(), ['mcp_servers.playwright.api_key', 'mcp_servers.playwright.env']);
  assert.equal(exportManagedBlock('model = "x"\n', template, spec).text, null);
});

test('exportManagedBlock turns every spelling of a PC path into its token, only as a whole path', () => {
  const template = '[sandbox_workspace_write]\nwritable_roots = []\n';
  const liveBlock = '[sandbox_workspace_write]\nwritable_roots = ["C:\\\\Users\\\\Me\\\\AppData\\\\Local\\\\Temp\\\\codex", \'c:\\users\\me\\.codex\\x\', "c:/USERS/me/.codex", "C:/Users/me/.codex-old"]\n';
  const live = mergeManagedBlock('', liveBlock).text;
  const spec = { paths: [['C:\\Users\\me\\.codex', '<CFG>'], ['C:\\Users\\me\\AppData\\Local\\Temp\\codex', '<TEMP>']], secrets: { namePattern: 'x^', valuePatterns: [] } };
  const result = exportManagedBlock(live, template, spec);
  assert.equal(result.text, '[sandbox_workspace_write]\nwritable_roots = ["<TEMP>", \'<CFG>\\x\', "<CFG>", "C:/Users/me/.codex-old"]\n');
});

test('exportManagedBlock leaves out a long random word in an inline table or an env table, not an ordinary value', () => {
  const template = '[mcp_servers.svc]\ncommand = "x"\n';
  const token = 'a1b2c3d4e5f6'.repeat(3);
  const liveBlock = `[mcp_servers.svc]\ncommand = "x"\nhttp_headers = { MY_SVC = "${token}" }\nargs = ["${token}"]\n\n[mcp_servers.svc.env]\nOTHER = "${token}"\nPLAIN = "C:/tools/bin"\n\n`
    + `[mcp_servers.dotted]\nenv.OTHER = "${token}"\nenv_http_headers.X = "${token}"\nhttp_headers.X = "${token}"\n`;
  const live = mergeManagedBlock('', liveBlock).text;
  const spec = { paths: [], secrets: { namePattern: 'x^', valuePatterns: [], longWordPattern: '^(?=[^0-9]*[0-9])(?=[^A-Za-z]*[A-Za-z])[A-Za-z0-9+/=_-]{32,}$' } };
  const result = exportManagedBlock(live, template, spec);
  assert.deepEqual(result.secretPaths.sort(), ['mcp_servers.dotted.env.OTHER', 'mcp_servers.dotted.http_headers.X', 'mcp_servers.svc.env.OTHER', 'mcp_servers.svc.http_headers']);
  assert.ok(result.text.includes(`env_http_headers.X = "${token}"`), 'env_http_headers names variables, it holds no values');
  assert.ok(result.text.includes(`args = ["${token}"]`), 'an argument list is no name -> value map');
  assert.ok(result.text.includes('PLAIN = "C:/tools/bin"'));
});

test('exportManagedBlock with sync.ps1\'s patterns keeps keys that name variables, counts and text that looks like a key', () => {
  const template = '[mcp_servers.svc]\nurl = "https://x"\n\n[agents.implementer]\ndescription = "old"\n';
  const liveBlock = '[mcp_servers.svc]\nurl = "https://x"\nbearer_token_env_var = "MS_TOKEN"\nenv_http_headers = { Authorization = "MS_AUTH_HEADER" }\nenv_vars = ["API_KEY"]\n\n'
    + '[agents.implementer]\ndescription = "Writes code; set max_tokens = 5 to keep answers short"\nmodel_auto_compact_token_limit = 200000\n';
  const live = mergeManagedBlock('', liveBlock).text;
  const result = exportManagedBlock(live, template, { paths: [], secrets: REAL_SECRETS });
  assert.deepEqual(result.secretPaths, []);
  for (const line of ['bearer_token_env_var = "MS_TOKEN"', 'env_http_headers = { Authorization = "MS_AUTH_HEADER" }', 'env_vars = ["API_KEY"]',
    'description = "Writes code; set max_tokens = 5 to keep answers short"', 'model_auto_compact_token_limit = 200000']) {
    assert.ok(result.text.includes(line), line);
  }
  const pasted = mergeManagedBlock('', `[mcp_servers.svc]\nbearer_token_env_var = "${`gh${'p_'}${'a'.repeat(36)}`}"\nenv = { API_TOKEN = "x" }\n`).text;
  assert.deepEqual(exportManagedBlock(pasted, template, { paths: [], secrets: REAL_SECRETS }).secretPaths.sort(),
    ['mcp_servers.svc.bearer_token_env_var', 'mcp_servers.svc.env'], 'a token pasted into a variable-name key is still caught by its value');
});

test('exportManagedBlock leaves out an argument list that passes a secret after a flag or as name=value', () => {
  const template = '[mcp_servers.ctx]\ncommand = "npx"\n';
  const key = `ctx7sk-${'1a2b'.repeat(8)}`;
  const liveBlock = `[mcp_servers.ctx]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp", "--api-key", "${key}"]\n\n`
    + `[mcp_servers.other]\ncommand = "x"\nargs = ["--token=${'f0'.repeat(20)}"]\n\n`
    + '[mcp_servers.ghidra]\ncommand = "uvx"\nargs = ["--from", "git+https://example.test/x@0123456789abcdef0123456789abcdef01234567", "--ghidra-server", "--headless", "--session"]\n';
  const live = mergeManagedBlock('', liveBlock).text;
  const result = exportManagedBlock(live, template, { paths: [], secrets: REAL_SECRETS });
  assert.deepEqual(result.secretPaths.sort(), ['mcp_servers.ctx.args', 'mcp_servers.other.args']);
  assert.ok(!result.text.includes(key));
  assert.ok(result.text.includes('"--from", "git+https://example.test/x@0123456789abcdef0123456789abcdef01234567"'), 'a flag without a secret name keeps its value');
});

// RR-INST-01: a token inside a URL or an argument string is a secret although the name is no key of the table.
test('exportManagedBlock leaves out a token written inside a URL or an argument string (RR-INST-01)', () => {
  const template = '[mcp_servers.exa]\ncommand = "x"\n';
  const token = 'f0'.repeat(16);
  const liveBlock = `[mcp_servers.exa]\nurl = "https://mcp.exa.ai/mcp?exaApiKey=${token}"\n\n`
    + `[mcp_servers.remote]\ncommand = "npx"\nargs = ["mcp-remote", "https://x/mcp?token=${token}"]\n\n`
    + '[mcp_servers.page]\nurl = "https://x/mcp?page=2&mode=fast&token={env:TOKEN}"\n';
  const result = exportManagedBlock(mergeManagedBlock('', liveBlock).text, template, { paths: [], secrets: REAL_SECRETS });
  assert.deepEqual(result.secretPaths.sort(), ['mcp_servers.exa.url', 'mcp_servers.remote.args']);
  assert.ok(!result.text.includes(token));
  assert.ok(result.text.includes('page=2&mode=fast&token={env:TOKEN}'), 'a reference and a plain parameter stay');
});

// Range review round 2, items 1 and 7: a value stops at ? # and ,; a name must end in the secret word.
test('exportManagedBlock leaves out a token after --url= or #access_token=, and keeps ?tokenizer= and ?keyword=', () => {
  const template = '[mcp_servers.a]\ncommand = "x"\n';
  const token = 'f0'.repeat(16);
  const liveBlock = `[mcp_servers.a]\ncommand = "x"\nargs = ["x", "--url=https://x/mcp?token=${token}"]\n\n`
    + `[mcp_servers.b]\nurl = "https://x/cb#access_token=${token}"\n\n`
    + '[mcp_servers.c]\nurl = "https://x/?tokenizer=bpe"\n\n[mcp_servers.d]\nurl = "https://x/?keyword=x"\n\n'
    + `[mcp_servers.e]\nurl = "https://x/mcp?auth=${token}"\n\n[mcp_servers.f]\nargs = ["x", "https://x/?pwd=${token}"]\n`;
  const result = exportManagedBlock(mergeManagedBlock('', liveBlock).text, template, { paths: [], secrets: REAL_SECRETS });
  assert.deepEqual(result.secretPaths.sort(), ['mcp_servers.a.args', 'mcp_servers.b.url', 'mcp_servers.e.url', 'mcp_servers.f.args']);
  assert.ok(!result.text.includes(token));
  assert.ok(result.text.includes('?tokenizer=bpe') && result.text.includes('?keyword=x'));
});

test('exportManagedBlock keeps an argument list whose secret-named flag only holds a reference or is an on/off switch', () => {
  const template = '[mcp_servers.ctx]\ncommand = "npx"\n';
  const liveBlock = '[mcp_servers.ctx]\ncommand = "npx"\nargs = ["mcp-remote", "https://x", "--header", "Authorization: Bearer {env:TOKEN}"]\n\n'
    + '[mcp_servers.switch]\ncommand = "x"\nargs = ["--no-auth", "C:/data", "--use-keyring", "serve", "--token={env:TOKEN}"]\n\n'
    + '[mcp_servers.real]\ncommand = "x"\nargs = ["--header", "Authorization: Bearer abcdefgh12345678"]\n';
  const live = mergeManagedBlock('', liveBlock).text;
  const result = exportManagedBlock(live, template, { paths: [], secrets: REAL_SECRETS });
  assert.deepEqual(result.secretPaths, ['mcp_servers.real.args']);
  assert.ok(result.text.includes('"--header", "Authorization: Bearer {env:TOKEN}"'), 'a reference is no secret');
  assert.ok(result.text.includes('"--no-auth", "C:/data", "--use-keyring", "serve", "--token={env:TOKEN}"'), 'an on/off flag takes no value');
});

test('exportManagedBlock writes an MCP server\'s enabled switch as the repo template has it, not as this PC set it', () => {
  const live = mergeManagedBlock('', BLOCK).text.replace('enabled = false', 'enabled = true');
  const result = exportManagedBlock(live, BLOCK, { paths: [], secrets: REAL_SECRETS });
  assert.match(result.text, /^enabled = false$/m);
  assert.doesNotMatch(result.text, /enabled = true/);
  const withoutSwitch = mergeManagedBlock('', BLOCK).text.replace('enabled = false\n', '');
  assert.match(exportManagedBlock(withoutSwitch, BLOCK, { paths: [], secrets: REAL_SECRETS }).text,
    /args = \["-y", "@playwright\/mcp@0\.0\.84"\]\nenabled = false\n/, 'a switch this PC took out comes back as the template has it');
  const newServer = mergeManagedBlock('', '[mcp_servers.mine]\ncommand = "x"\nenabled = true\n').text;
  assert.match(exportManagedBlock(newServer, BLOCK, { paths: [], secrets: REAL_SECRETS }).text, /\[mcp_servers\.mine\]\ncommand = "x"\nenabled = true\n/, 'a server the template lacks keeps its line');
});

test('merge then remove gives back a file without a blank line above its first table byte for byte, in every layout', () => {
  const own = 'model = "x"\n[projects.a]\ntrust_level = "trusted"\n';
  for (const live of [own, own.replace(/\n/g, '\r\n'), `\uFEFF${own.replace(/\n/g, '\r\n')}`, 'model = "x"\r\n[projects.a]\ntrust_level = "trusted"\r\n']) {
    const merged = mergeManagedBlock(live, BLOCK);
    assert.equal(merged.state, 'merged', JSON.stringify(live));
    assert.equal(mergeManagedBlock(merged.text, BLOCK).state, 'unchanged', 'a re-install keeps the record of the added blank line');
    assert.equal(removeManagedBlock(merged.text).text, live, JSON.stringify(live));
    assert.equal(removeManagedBlock(merged.text, { blockTemplate: BLOCK }).text, live, JSON.stringify(live));
  }
});

test('merge and remove of a large config with a single line ending stay fast and exact', () => {
  const tables = Array.from({ length: 3000 }, (_, index) => `[projects."C:/work/p${index}"]\ntrust_level = "trusted"\n`).join('\n');
  const own = `model = "x"\n\n${tables}`;
  const merged = mergeManagedBlock(own.replace(/\n/g, '\r\n'), BLOCK);
  assert.equal(merged.state, 'merged');
  assert.ok(!/[^\r]\n/.test(merged.text), 'every line keeps CRLF');
  assert.equal(removeManagedBlock(merged.text).text, own.replace(/\n/g, '\r\n'));
});

test('merge and remove of a large config that mixes line endings give the file back exactly and stay fast', () => {
  const tables = Array.from({ length: 3000 }, (_, index) => `[projects."C:/work/p${index}"]\ntrust_level = "trusted"\n`).join('\n');
  // CRLF everywhere except one LF line before the tables
  const own = `model = "x"\r\nmodel_provider = "y"\n\r\n${tables.replace(/\n/g, '\r\n')}`;
  const started = Date.now();
  const merged = mergeManagedBlock(own, BLOCK);
  assert.equal(merged.state, 'merged');
  assert.equal(removeManagedBlock(merged.text).text, own);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('removeManagedBlock gives back the PC\'s own text, in its line endings, as it was before the merge', () => {
  const own = 'model = "x"\n\n[tui]\nnotifications = true\n';
  const merged = mergeManagedBlock(own, BLOCK).text;
  assert.deepEqual(removeManagedBlock(merged), { state: 'removed', text: own, notes: [], kept: [] });
  assert.equal(removeManagedBlock(merged.replace(/\n/g, '\r\n')).text, own.replace(/\n/g, '\r\n'));
  assert.deepEqual(removeManagedBlock(mergeManagedBlock('', BLOCK).text), { state: 'removed', text: '', notes: [], kept: [] });
});

test('removeManagedBlock: the PC\'s key in a repo agent or server goes (noted), in another repo table it stays below, a foreign table stays', () => {
  const block = `${BLOCK}[sandbox_workspace_write]\nwritable_roots = ["C:/t"]\n`;
  const merged = mergeManagedBlock('model = "x"\n', block).text;
  const edited = merged
    .replace('config_file = "agents/searcher.toml"\n', 'config_file = "agents/searcher.toml"\nmodel = "m"\n')
    .replace('[sandbox_workspace_write]\n', '[sandbox_workspace_write]\nnetwork_access = true\n')
    .replace(`${END_MARKER}`, `[profiles.mine]\nmodel = "y"\n${END_MARKER}`);
  const result = removeManagedBlock(edited);
  assert.equal(result.state, 'removed');
  const data = plain(parseToml(result.text).data);
  assert.deepEqual(data, { model: 'x', profiles: { mine: { model: 'y' } }, sandbox_workspace_write: { network_access: true } });
  assert.ok(!result.text.includes(START_MARKER) && !result.text.includes(END_MARKER));
  assert.ok(result.notes.some(note => /model of \[agents\.searcher\] went/.test(note)), result.notes.join('\n'));
  assert.ok(result.notes.some(note => /\[sandbox_workspace_write\] stayed/.test(note)), result.notes.join('\n'));
  assert.ok(result.notes.some(note => /\[profiles\.mine\] was inside the managed block/.test(note)), result.notes.join('\n'));
});

test('removeManagedBlock with the template keeps and lists a repo value the PC changed (an agent whole); removeChanged takes them', () => {
  const block = `${BLOCK}[sandbox_workspace_write]\nwritable_roots = ["C:/t"]\n`;
  const merged = mergeManagedBlock('model = "x"\n', block).text;
  const edited = merged
    .replace('description = "Read-only search"', 'description = "mine"')
    .replace('writable_roots = ["C:/t"]', 'writable_roots = ["C:/t", "D:/x"]')
    .replace('enabled = false', 'enabled = true');
  const result = removeManagedBlock(edited, { blockTemplate: block });
  assert.equal(result.state, 'removed');
  assert.deepEqual(result.kept, ['agents.searcher', 'sandbox_workspace_write.writable_roots']);
  assert.deepEqual(plain(parseToml(result.text).data), {
    model: 'x',
    agents: { searcher: { description: 'mine', config_file: 'agents/searcher.toml' } },
    sandbox_workspace_write: { writable_roots: ['C:/t', 'D:/x'] },
  }, 'the server whose own enabled switch changed goes; the changed agent and value stay');
  assert.ok(!result.notes.some(note => /your own key/.test(note)), result.notes.join('\n'));
  // what stayed sits in a smaller managed block, so a later run still finds it
  assert.ok(result.text.includes(START_MARKER) && result.text.includes(END_MARKER));
  assert.deepEqual(removeManagedBlock(result.text, { blockTemplate: block }).kept, ['agents.searcher', 'sandbox_workspace_write.writable_roots']);
  assert.deepEqual(removeManagedBlock(result.text, { blockTemplate: block, removeChanged: true }), { state: 'removed', text: 'model = "x"\n', notes: [], kept: [] });
  assert.deepEqual(removeManagedBlock(edited, { blockTemplate: block, removeChanged: true }), { state: 'removed', text: 'model = "x"\n', notes: [], kept: [] });
  assert.deepEqual(removeManagedBlock(merged, { blockTemplate: block }).kept, []);
});

test('removeManagedBlock with keepRoots leaves the repo tables under those roots as the PC\'s own, below its text', () => {
  const own = 'model = "x"\n';
  const merged = mergeManagedBlock(own, BLOCK).text;
  const result = removeManagedBlock(merged, { blockTemplate: BLOCK, keepRoots: ['mcp_servers'] });
  assert.equal(result.state, 'removed');
  assert.equal(result.text, `${own}[mcp_servers.playwright]\ncommand = "npx"\nargs = ["-y", "@playwright/mcp@0.0.84"]\nenabled = false\n`);
  assert.ok(!result.text.includes(START_MARKER), 'no managed block is left');
  assert.ok(!result.text.includes('[agents.searcher]'), 'the other repo tables go');
  assert.deepEqual(result.notes, ['[mcp_servers.playwright] stayed as your own (kept on request)']);
  assert.deepEqual(plain(parseToml(result.text).data), { model: 'x', mcp_servers: { playwright: { command: 'npx', args: ['-y', '@playwright/mcp@0.0.84'], enabled: false } } });
});

test('removeManagedBlock leaves a file without a block, an empty one and invalid TOML alone', () => {
  assert.equal(removeManagedBlock('model = "x"\n').state, 'unchanged');
  assert.deepEqual(removeManagedBlock(''), { state: 'unchanged', text: '', notes: [], kept: [] });
  const broken = `${mergeManagedBlock('', BLOCK).text}a = [1 2]\n`;
  const refused = removeManagedBlock(broken);
  assert.equal(refused.state, 'refused');
  assert.equal(refused.text, broken);
});

test('the command line prints merge and check results as JSON', () => {
  const dir = fs.mkdtempSync(path.join(SCRATCH_BASE, 'toml-merge-'));
  try {
    const live = path.join(dir, 'config.toml');
    const block = path.join(dir, 'block.toml');
    fs.writeFileSync(live, 'model = "\u00e9"\n');
    fs.writeFileSync(block, BLOCK);
    const merge = spawnSync(process.execPath, [TOOL, 'merge', live, block, '--omit', 'mcp_servers'], { encoding: 'utf8' });
    assert.equal(merge.status, 0, merge.stderr);
    assert.ok(/^[ -~]*$/.test(merge.stdout), 'ASCII output');
    const result = JSON.parse(merge.stdout);
    assert.equal(result.state, 'merged');
    assert.ok(result.text.startsWith('model = "\u00e9"'));
    assert.ok(!result.text.includes('mcp_servers'));
    assert.equal(fs.readFileSync(live, 'utf8'), 'model = "\u00e9"\n', 'merge does not write the file');
    const missing = JSON.parse(spawnSync(process.execPath, [TOOL, 'merge', path.join(dir, 'none.toml'), block], { encoding: 'utf8' }).stdout);
    assert.equal(missing.state, 'created');
    fs.writeFileSync(live, 'a = [1 2]\n');
    assert.equal(JSON.parse(spawnSync(process.execPath, [TOOL, 'check', live], { encoding: 'utf8' }).stdout).valid, false);
    fs.writeFileSync(live, mergeManagedBlock('', BLOCK).text);
    const removed = JSON.parse(spawnSync(process.execPath, [TOOL, 'remove', live, block, '--remove-changed'], { encoding: 'utf8' }).stdout);
    assert.deepEqual([removed.state, removed.text, removed.kept], ['removed', '', []]);
    assert.equal(spawnSync(process.execPath, [TOOL, 'remove', live, '--remove-changed', block], { encoding: 'utf8' }).status, 2, 'the flag goes last');
    fs.writeFileSync(live, mergeManagedBlock('', BLOCK).text);
    const keptServers = JSON.parse(spawnSync(process.execPath, [TOOL, 'remove', live, block, '--keep', 'mcp_servers', '--remove-changed'], { encoding: 'utf8' }).stdout);
    assert.equal(keptServers.state, 'removed');
    assert.ok(keptServers.text.startsWith('[mcp_servers.playwright]\n'), keptServers.text);
    assert.equal(spawnSync(process.execPath, [TOOL, 'remove', live, block, '--keep'], { encoding: 'utf8' }).status, 2, '--keep needs a root');
    // export of a file with a broken marker pair: one { error } line and exit 1, no stack trace
    const spec = path.join(dir, 'spec.json');
    fs.writeFileSync(spec, JSON.stringify({ paths: [], secrets: { namePattern: 'x^', valuePatterns: [] } }));
    fs.writeFileSync(live, `${START_MARKER}\n[agents.x]\n`);
    const exported = spawnSync(process.execPath, [TOOL, 'export', live, block, spec], { encoding: 'utf8' });
    assert.equal(exported.status, 1);
    assert.equal(exported.stderr, '');
    assert.match(JSON.parse(exported.stdout).error, /^config\.toml: its "# >>> tailor-agents" and "# <<< tailor-agents" lines are not one pair/);
    fs.writeFileSync(live, 'a = [1 2]\n');
    assert.match(JSON.parse(spawnSync(process.execPath, [TOOL, 'export', live, block, spec], { encoding: 'utf8' }).stdout).error, /^config\.toml: line 1, column/);
    assert.equal(spawnSync(process.execPath, [TOOL, 'nope'], { encoding: 'utf8' }).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

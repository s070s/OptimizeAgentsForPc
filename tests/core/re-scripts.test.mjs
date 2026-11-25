// Copyright 2026 reverse-engineering skill contributors
// (https://github.com/EncidXVII/claude-reverse-engineering-skill). Licensed under the Apache
// License, Version 2.0; the full text is in docs/THIRD-PARTY-NOTICES.md of OptimizeAgentsForPc.
// Test cases and fixtures ported from EncidXVII/claude-reverse-engineering-skill tests/test_scripts.py,
// Copyright the original authors, Licensed under the Apache License, Version 2.0; modified for
// OptimizeAgentsForPc, 2026-11-16: rewritten in node:test.
//
// Tests of the reverse-engineering skills: their frontmatter stays within budget, and the bundled
// standard-library Python scripts detect synthetic targets correctly without crashing or writing files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SCRATCH_BASE } from '../support/rendered-clients.mjs';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILLS_DIR = path.join(REPO_DIR, 'core', 'skills');
const TRIAGE_SCRIPTS = path.join(SKILLS_DIR, 're-triage', 'scripts');
const NATIVE_SCRIPTS = path.join(SKILLS_DIR, 're-native', 'scripts');
const RE_SKILLS = fs.readdirSync(SKILLS_DIR).filter(name => name.startsWith('re-')).sort();
// The whole skill set shares one description budget; this set gets this share of it.
const RE_DESCRIPTION_BUDGET_CHARS = 540;
const SCRIPT_TIMEOUT_MS = 120000;

const UV_AVAILABLE = spawnSync('uv', ['--version'], { encoding: 'utf8', shell: false }).status === 0;
// uv downloads a Python when it finds none, which a slow or offline PC cannot do inside a test.
const PYTHON_AVAILABLE = UV_AVAILABLE && spawnSync('uv', ['python', 'find'], { encoding: 'utf8', shell: false, timeout: SCRIPT_TIMEOUT_MS }).status === 0;
const SKIP_REASON = PYTHON_AVAILABLE ? false : UV_AVAILABLE ? 'uv finds no Python on this PC (it would download one)' : 'uv is not installed (toolkit essential)';

function makeTempDir() {
  return fs.mkdtempSync(path.join(SCRATCH_BASE, 'test-re-'));
}

function runPython(scriptPath, args) {
  const result = spawnSync('uv', ['run', '--no-project', 'python', '-I', scriptPath, ...args], {
    encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  return { code: result.status, output: `${result.stdout || ''}${result.stderr || ''}`, stdout: result.stdout || '' };
}

function runJson(scriptPath, args) {
  const result = runPython(scriptPath, [...args, '--json']);
  let data = {};
  try {
    data = JSON.parse(result.stdout);
  } catch {
    data = { raw: result.output.slice(0, 300) };
  }
  return { code: result.code, data, stdout: result.stdout };
}

function writeFile(directory, name, bytes) {
  const filePath = path.join(directory, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, bytes);
  return filePath;
}

// Minimal valid PE32+ with one .text section; optionally a CLR (.NET) data directory.
function makePe({ clr = false, extra = Buffer.alloc(0) } = {}) {
  const dos = Buffer.alloc(0x80);
  dos.write('MZ', 0, 'latin1');
  dos.writeUInt32LE(0x80, 0x3c);
  const coff = Buffer.alloc(24);
  coff.write('PE\0\0', 0, 'latin1');
  coff.writeUInt16LE(0x8664, 4);
  coff.writeUInt16LE(1, 6);
  coff.writeUInt32LE(0x60000000, 8);
  coff.writeUInt16LE(240, 20);
  coff.writeUInt16LE(0x22, 22);
  const optional = Buffer.alloc(240);
  optional.writeUInt16LE(0x20b, 0);
  optional.writeUInt16LE(3, 68);
  optional.writeUInt32LE(16, 108);
  if (clr) {
    optional.writeUInt32LE(0x2000, 112 + 14 * 8);
    optional.writeUInt32LE(0x48, 112 + 14 * 8 + 4);
  }
  const section = Buffer.alloc(40);
  section.write('.text', 0, 'latin1');
  section.writeUInt32LE(0x1000, 8);
  section.writeUInt32LE(0x1000, 12);
  section.writeUInt32LE(0x200, 16);
  section.writeUInt32LE(0x200, 20);
  const headers = Buffer.concat([dos, coff, optional, section]);
  const padding = Buffer.alloc(0x200 - headers.length);
  return Buffer.concat([headers, padding, Buffer.alloc(0x200, 0x90), extra]);
}

function makeElfAarch64() {
  const header = Buffer.alloc(18);
  header.write('\x7fELF', 0, 'latin1');
  header[4] = 2;
  header[5] = 1;
  header[6] = 1;
  const typeAndMachine = Buffer.alloc(4);
  typeAndMachine.writeUInt16LE(3, 0);
  typeAndMachine.writeUInt16LE(183, 2);
  return Buffer.concat([header.subarray(0, 16), typeAndMachine, Buffer.alloc(100)]);
}

function fingerprintNames(data) {
  return (data.fingerprints || []).map(entry => entry.name);
}

function listFiles(directory) {
  return fs.readdirSync(directory, { recursive: true }).map(String).sort();
}

function readFrontmatter(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (!pair) continue;
    const value = pair[2];
    const isQuoted = /^".*"$/.test(value);
    if (!isQuoted && (value.includes(': ') || value.includes(' #'))) fields.unquotedKeys = [...(fields.unquotedKeys || []), pair[1]];
    fields[pair[1]] = value.replace(/^"(.*)"$/, '$1');
  }
  return fields;
}

test('every re-* skill has a name matching its folder and a description', () => {
  for (const skill of RE_SKILLS) {
    const fields = readFrontmatter(path.join(SKILLS_DIR, skill, 'SKILL.md'));
    assert.ok(fields, `${skill} has no frontmatter`);
    assert.equal(fields.name, skill);
    assert.ok(fields.description, `${skill} has no description`);
    assert.ok(!(fields.unquotedKeys || []).includes('description'), `${skill}: unquoted description is not valid YAML`);
  }
});

test('the re-start routing table names every re-* skill and tools.md has the game and emulator rows', () => {
  const routing = fs.readFileSync(path.join(SKILLS_DIR, 're-start', 'SKILL.md'), 'utf8');
  for (const skill of RE_SKILLS.filter(name => name !== 're-start')) {
    assert.ok(routing.includes('`' + skill + '`'), `re-start routing does not name ${skill}`);
  }
  const toolsCatalogue = fs.readFileSync(path.join(SKILLS_DIR, 're-start', 'tools.md'), 'utf8');
  for (const tool of ['UndertaleModTool', 'unrpa', 'unrpyc', 'blutter', 'Mesen', 'mGBA', 'DuckStation', 'melonDS', 'ares', 'BlastEm']) {
    assert.match(toolsCatalogue, new RegExp('\\b' + tool + '\\b'), `tools.md does not name ${tool}`);
  }
});

test(`re-* skill descriptions together stay within ${RE_DESCRIPTION_BUDGET_CHARS} characters`, () => {
  const total = RE_SKILLS.reduce((sum, skill) => {
    const fields = readFrontmatter(path.join(SKILLS_DIR, skill, 'SKILL.md')) || {};
    return sum + (fields.description || '').length;
  }, 0);
  assert.ok(total <= RE_DESCRIPTION_BUDGET_CHARS, `descriptions total ${total} characters`);
});

test('every bundled Python script compiles', { skip: SKIP_REASON }, () => {
  const scripts = [...fs.readdirSync(TRIAGE_SCRIPTS).map(name => path.join(TRIAGE_SCRIPTS, name)),
    ...fs.readdirSync(NATIVE_SCRIPTS).map(name => path.join(NATIVE_SCRIPTS, name))].filter(file => file.endsWith('.py'));
  assert.ok(scripts.length >= 5, `found ${scripts.length} scripts`);
  const source = 'import ast,sys\nfor p in sys.argv[1:]:\n    ast.parse(open(p,encoding="utf-8").read(),p)\n';
  const result = spawnSync('uv', ['run', '--no-project', 'python', '-I', '-c', source, ...scripts], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
  assert.equal(result.status, 0, result.stderr);
});

test('triage.py routes native, managed and archive targets and survives malformed input', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const run = filePath => runJson(triage, [filePath, '--no-strings']);

    let result = run(writeFile(directory, 'a.out', makeElfAarch64()));
    assert.equal(result.code, 0);
    assert.equal(result.data.route_key, 'native-elf');
    assert.equal(result.data.format_details?.arch, 'AArch64');
    assert.equal(result.data.hashes?.sha256?.length, 64);

    result = run(writeFile(directory, 'native.exe', makePe()));
    assert.equal(result.data.route_key, 'native-pe');
    assert.equal(result.data.format_details?.arch, 'x86-64');

    result = run(writeFile(directory, 'managed.dll', makePe({ clr: true })));
    assert.equal(result.data.route_key, 'dotnet');

    result = run(writeFile(directory, 'node.exe', makePe({ extra: Buffer.from('node_modules electron chrome-devtools') })));
    assert.equal(result.code, 0);
    assert.equal(result.data.route_key, 'native-pe');
    assert.ok(!fingerprintNames(result.data).includes('Electron app'), 'no false Electron on a plain PE');

    result = run(writeFile(directory, 'Main.class', Buffer.concat([Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x41]), Buffer.alloc(32)])));
    assert.equal(result.data.route_key, 'java-class');

    for (const [name, bytes] of [['trunc_pe', Buffer.from('MZ\0\0', 'latin1')], ['trunc_elf', Buffer.from('\x7fELF', 'latin1')], ['empty', Buffer.alloc(0)]]) {
      assert.equal(run(writeFile(directory, name, bytes)).code, 0, `no crash on ${name}`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py masks secret-shaped strings unless --show-secrets is given', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const fakeKey = `AKIA${'ABCDEFGHIJKLMNOP'}`;
    const target = writeFile(directory, 'secret.bin', Buffer.from(`padding\0${fakeKey}\0more padding text here\0`));
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const masked = runPython(triage, [target]);
    assert.equal(masked.code, 0);
    assert.ok(!masked.stdout.includes(fakeKey), 'the full key is not in the default report');
    assert.ok(masked.stdout.includes('AKIA***'), 'the masked form is shown');
    assert.ok(!masked.stdout.includes('MNOP'), 'no tail of the key is shown');
    const revealed = runPython(triage, [target, '--show-secrets']);
    assert.ok(revealed.stdout.includes(fakeKey), '--show-secrets prints the key');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('extract_endpoints.py finds URLs, API calls and crypto, and masks secrets', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const fakeKey = `AKIA${'ABCDEFGHIJKLMNOP'}`;
    writeFile(directory, 'Api.java', [
      'package com.example.app;', 'import android.app.Activity;', '@GET("v2/users/{id}/profile")',
      'String u = "https://api.example.io/v1/items/{itemId}";', 'OkHttpClient c;',
      'Cipher.getInstance("AES/CBC/PKCS5Padding");', `String k = "${fakeKey}";`, ''].join('\n'));
    const before = listFiles(directory);
    const result = runJson(path.join(TRIAGE_SCRIPTS, 'extract_endpoints.py'), [directory]);
    assert.equal(result.code, 0);
    const findings = Object.fromEntries(Object.entries(result.data.findings || {}).map(([kind, found]) => [kind, Object.keys(found || {})]));
    assert.ok((findings.url || []).includes('https://api.example.io/v1/items/{itemId}'), JSON.stringify(findings.url));
    assert.ok((findings.endpoint || []).includes('GET v2/users/{id}/profile'), JSON.stringify(findings.endpoint));
    assert.ok((findings.crypto || []).includes('AES'));
    assert.ok(!(findings.host || []).includes('com.example.app'), 'package names are not hosts');
    assert.ok((findings.secret_ish || []).length > 0 && !JSON.stringify(findings.secret_ish).includes(fakeKey), 'secret masked');
    assert.ok(!result.stdout.includes(fakeKey), 'the full key is nowhere in stdout');
    assert.deepEqual(listFiles(directory), before, 'the script writes no files');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Secrets that sit inside a URL: userinfo password, secret-named query values, a key-shaped path part.
// The AKIA key is built from parts so the source holds no key-shaped literal.
const FAKE_AWS_KEY = `AKIA${'QRSTUVWXYZ234567'}`;
const URL_SECRET_VALUES = [
  'hunter2pass', 'tok123secret', 'keyvalue99', 'sigvalue77', FAKE_AWS_KEY,
  'refreshval456', 'amzsigval88', 'fragtokval321', 'p4ss.io', 'github_pat_FAKEFAKEFAKEFAKE0000',
  'apitokval11', 'xapikeyval12', 'sesstokval13', 'privtokval14', 'oauthtokval15', 'passwdval16',
];
const URL_WITH_SECRETS = `https://admin:hunter2pass@api.example.io/${FAKE_AWS_KEY}/v1/items?token=tok123secret&Api_Key=keyvalue99&page=2&sig=sigvalue77`
  + '&refresh_token=refreshval456&X-Amz-Signature=amzsigval88#access_token=fragtokval321'
  + ' https://u:p4ss.io@h.io/x https://github_pat_FAKEFAKEFAKEFAKE0000@github.com/owner/repo.git'
  + ' https://api.example.io/v2?api_token=apitokval11&x-api-key=xapikeyval12&sessionToken=sesstokval13'
  + '&private_token=privtokval14&oauth_token=oauthtokval15&passwd=passwdval16';

function assertNoUrlSecrets(output, label) {
  for (const secret of URL_SECRET_VALUES) assert.ok(!output.includes(secret), `${label}: ${secret} is printed`);
  assert.ok(output.includes('api.example.io') && output.includes('/v1/items'), `${label}: host and path stay readable`);
  assert.ok(output.includes('page=2'), `${label}: harmless query values stay`);
}

test('extract_endpoints.py masks secrets inside URLs unless --show-secrets is given', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    writeFile(directory, 'urls.txt', `endpoint = ${URL_WITH_SECRETS}\n`);
    const script = path.join(TRIAGE_SCRIPTS, 'extract_endpoints.py');
    for (const extra of [[], ['--json']]) {
      assertNoUrlSecrets(runPython(script, [directory, ...extra]).stdout, `extract_endpoints ${extra.join(' ')}`);
    }
    // The text report cuts values at 100 characters, so the full value is checked in the JSON.
    const revealed = runPython(script, [directory, '--json', '--show-secrets']).stdout;
    for (const secret of URL_SECRET_VALUES) assert.ok(revealed.includes(secret), `--show-secrets prints ${secret}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py masks secrets inside URLs unless --show-secrets is given', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const target = writeFile(directory, 'urls.bin', Buffer.from(`padding\0${URL_WITH_SECRETS}\0more padding text here\0`));
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    for (const extra of [[], ['--json']]) {
      assertNoUrlSecrets(runPython(triage, [target, ...extra]).stdout, `triage ${extra.join(' ')}`);
    }
    const revealed = runPython(triage, [target, '--show-secrets']).stdout;
    for (const secret of URL_SECRET_VALUES) assert.ok(revealed.includes(secret), `--show-secrets prints ${secret}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Token shapes the keyword search never saw (S7-03, S7-19): none may print, and the keyword hit shows its line.
const FAKE_TOKENS = [
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
  'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
  'sk-proj-' + 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1H',
  'BearerTokenValue1234567890abcdef',
];
const FAKE_PEM_BODY = [
  'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun',
  'VTLw7onLRnrq0/IzW7yWR7QkrmBL7jTKEn5u+qKhbwKfBstIs+bMY2Zkp18gnTxK',
  'LxoS+tdexFCSpcvGfWZ0OfNRtaDCPAqXBuTa3dyVLv0oHYD6zELD9jgBcEXy3Yd2',
];

test('triage.py hides private-key bodies, tokens and secret values; the keyword hit shows its masked line', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const text = [
      '-----BEGIN RSA PRIVATE KEY-----', ...FAKE_PEM_BODY, '-----END RSA PRIVATE KEY-----',
      'Authorization: Bearer ' + FAKE_TOKENS[0], 'token=' + FAKE_TOKENS[1], 'key ' + FAKE_TOKENS[2],
      'password=hunter2hunter2', 'Authorization: Bearer ' + FAKE_TOKENS[3], ''].join('\n');
    const target = writeFile(directory, 'secrets.bin', Buffer.from(text));
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    for (const extra of [[], ['--json']]) {
      const output = runPython(triage, [target, ...extra]).stdout;
      for (const secret of [...FAKE_PEM_BODY, ...FAKE_TOKENS, 'hunter2hunter2']) {
        assert.ok(!output.includes(secret), `${extra.join(' ')}: ${secret} is printed`);
      }
      assert.ok(output.includes('BEGIN RSA PRIVATE KEY'), 'the header line stays');
      assert.ok(output.includes('password=***'), 'the keyword hit shows its line with the value masked');
    }
    const revealed = runPython(triage, [target, '--show-secrets']).stdout;
    assert.ok(revealed.includes(FAKE_PEM_BODY[0]) && revealed.includes('hunter2hunter2'), '--show-secrets prints them');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py masks JSON, XML and space-separated secret values and a one-line PEM', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const secrets = ['hunter2hunter2', 'S3cr3tValueXYZ123', 'xmlPassValue99', 'TclKeyValue777', 'LuxRT4kmOnelineBodyQ'];
    const text = [
      '{"password": "hunter2hunter2", "client_secret": "S3cr3tValueXYZ123"}',
      '<password>xmlPassValue99</password>',
      'set api_key "TclKeyValue777"',
      '{"private_key":"-----BEGIN PRIVATE KEY-----\\nLuxRT4kmOnelineBodyQ\\n-----END PRIVATE KEY-----\\n"}', ''].join('\n');
    const target = writeFile(directory, 'forms.bin', Buffer.from(text));
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    for (const extra of [[], ['--json']]) {
      const output = runPython(triage, [target, ...extra]).stdout;
      for (const secret of secrets) {
        assert.ok(!output.includes(secret), `${extra.join(' ')}: ${secret} is printed`);
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py and extract_endpoints.py mask the same token shapes the same way and show no key tail', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const shapes = [FAKE_AWS_KEY, FAKE_TOKENS[0], FAKE_TOKENS[1], FAKE_TOKENS[2]];
    const target = writeFile(directory, 'tokens.txt', shapes.map(token => `value = "${token}"`).join('\n') + '\n');
    const triage = runPython(path.join(TRIAGE_SCRIPTS, 'triage.py'), [target]).stdout;
    const endpoints = runPython(path.join(TRIAGE_SCRIPTS, 'extract_endpoints.py'), [directory]).stdout;
    for (const token of shapes) {
      assert.ok(!triage.includes(token) && !endpoints.includes(token), 'token printed');
      assert.ok(!triage.includes(token.slice(-4)) && !endpoints.includes(token.slice(-4)), 'tail printed');
    }
    const masks = ['AKIA***', 'jwt***', 'gh_token***', 'sk-***'];
    for (const mask of masks) {
      assert.ok(triage.includes(mask), `triage shows ${mask}`);
      assert.ok(endpoints.includes(mask), `extract_endpoints shows ${mask}`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py finds Windows paths, not "monotonic"; single stray words keep the route; fat Mach-O points to re-native', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const withPath = writeFile(directory, 'a.bin', Buffer.from('padding\0build C:\\Users\\dev\\src\\app.pdb here\0clock_monotonic\0x'));
    const interesting = runJson(triage, [withPath]).data.interesting || {};
    assert.ok((interesting.path || []).length > 0, JSON.stringify(interesting));
    assert.ok(!JSON.stringify(interesting.toolchain || []).includes('mono'), 'monotonic is no toolchain');
    for (const marker of ['ELECTRON_RUN_AS_NODE=', 'see InstallShield docs', 'UnityPlayer.dll']) {
      const file = writeFile(directory, `marker-${marker.length}.exe`, makePe({ extra: Buffer.from(marker) }));
      const result = runJson(triage, [file, '--no-strings']);
      assert.equal(result.data.route_key, 'native-pe', marker);
      assert.ok(fingerprintNames(result.data).some(name => name.endsWith('(possible)')), `${marker} is only possible`);
    }
    const sure = runJson(triage, [writeFile(directory, 'real.exe', makePe({ extra: Buffer.from('electron.asar Electron') })), '--no-strings']);
    assert.equal(sure.data.route_key, 'asar');
    const fatHeader = Buffer.alloc(28);
    fatHeader.writeUInt32BE(0xcafebabe, 0);
    fatHeader.writeUInt32BE(1, 4);
    fatHeader.writeUInt32BE(0x0100000c, 8);
    const fat = runJson(triage, [writeFile(directory, 'fat.bin', Buffer.concat([fatHeader, Buffer.alloc(64)])), '--no-strings']);
    assert.equal(fat.data.route_key, 'macho-fat');
    assert.ok(fat.data.next_steps[0].includes('re-native') && !fat.data.next_steps.join('\n').includes('ios.md'), fat.data.next_steps[0]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py prints each fingerprint hint once and exits 2 with one line for an unreadable file', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const target = writeFile(directory, 'app.exe', makePe({ extra: Buffer.from('electron.asar Electron') }));
    const output = runPython(triage, [target, '--no-strings']).stdout;
    assert.equal(output.split('app code lives in resources/app.asar').length - 1, 1, 'the hint is printed once');
    // A file locked by another process cannot be made portably, so open() fails the way a sharing violation does.
    const wrapper = writeFile(directory, 'run-unreadable.py', [
      'import builtins, importlib.util, sys',
      'sys.dont_write_bytecode = True',
      'def refuse(*arguments, **options):',
      '    raise PermissionError(13, "Permission denied")',
      'builtins.open = refuse',
      `spec = importlib.util.spec_from_file_location("triage", ${JSON.stringify(triage)})`,
      'module = importlib.util.module_from_spec(spec)',
      'sys.modules["triage"] = module',
      'spec.loader.exec_module(module)',
      `sys.exit(module.main([${JSON.stringify(target)}]))`, ''].join('\n'));
    const failing = runPython(wrapper, []);
    assert.equal(failing.code, 2);
    assert.equal(failing.output.trim().split('\n').length, 1, failing.output);
    assert.ok(failing.output.startsWith('error: cannot read'), failing.output);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('app_inspect.py names Unity IL2CPP and Godot games', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const inspect = path.join(TRIAGE_SCRIPTS, 'app_inspect.py');
    const unity = path.join(directory, 'UnityGame');
    writeFile(unity, 'Demo_Data/globalgamemanagers', Buffer.concat([Buffer.alloc(20), Buffer.from('2022.3.10f1'), Buffer.alloc(20)]));
    writeFile(unity, 'GameAssembly.dll', Buffer.from('MZ'));
    const metadata = Buffer.alloc(8);
    metadata.writeUInt32LE(0xfab11baf, 0);
    metadata.writeInt32LE(29, 4);
    writeFile(unity, 'Demo_Data/il2cpp_data/Metadata/global-metadata.dat', metadata);
    let result = runJson(inspect, [unity]);
    assert.equal(result.code, 0);
    assert.equal(result.data.engine, 'Unity');
    assert.equal(result.data.backend, 'IL2CPP');
    assert.equal(result.data.version, '2022.3.10f1');
    assert.equal(result.data.il2cpp_metadata_version, 29);

    const pck = Buffer.alloc(20);
    pck.write('GDPC', 0, 'latin1');
    [2, 4, 2, 1].forEach((value, index) => pck.writeUInt32LE(value, 4 + index * 4));
    const godot = path.join(directory, 'GodotGame');
    writeFile(godot, 'game.pck', pck);
    result = runJson(inspect, [godot]);
    assert.equal(result.data.engine, 'Godot');
    assert.equal(result.data.version, '4.2.1');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Tiny synthetic images: only the header bytes the detector reads are filled in.
function blobWith(size, fields) {
  const blob = Buffer.alloc(size);
  for (const [offset, value] of fields) {
    if (typeof value === 'string') blob.write(value, offset, 'latin1');
    else Buffer.from(value).copy(blob, offset);
  }
  return blob;
}

function uint16(value) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

const GB_LOGO_BYTES = [0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b];
const GBA_LOGO_BYTES = [0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21];
const RAW_SYNC = [0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00];

// The same N64 header in the three byte orders a dump can have.
const N64_BIG_ENDIAN = blobWith(0x80, [[0, [0x80, 0x37, 0x12, 0x40]], [0x20, 'TEST N64']]);

function swapBytePairs(bytes) {
  return Buffer.from(bytes).swap16();
}

function reverseWords(bytes) {
  return Buffer.from(bytes).swap32();
}

const CONSOLE_IMAGES = [
  ['plain.iso', 'disc-iso', blobWith(0x8100, [[0x8001, 'CD001'], [0x8028, 'MY_VOLUME']])],
  ['raw.bin', 'disc-iso', blobWith(40000, [[0, RAW_SYNC], [37649, 'CD001']])],
  ['ps1.iso', 'disc-psx', blobWith(0x9000, [[0x8001, 'CD001'], [0xA00, 'SYSTEM.CNF;1'], [0x2000, 'BOOT = cdrom:\\SLUS_000.01;1\r\nTCB = 4\r\n']])],
  ['ps2.iso', 'disc-psx', blobWith(0x9000, [[0x8001, 'CD001'], [0xA00, 'SYSTEM.CNF;1'], [0x2000, 'BOOT2 = cdrom0:\\SLUS_200.01;1\r\nVER = 1.00\r\n']])],
  ['game.cue', 'disc-cue', Buffer.from('FILE "game.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')],
  ['mario.nes', 'nes', blobWith(32, [[0, [0x4e, 0x45, 0x53, 0x1a, 2, 1, 0x10, 0x00]]])],
  ['snes.sfc', 'snes', blobWith(0x8000, [[0x7fc0, 'TEST CART'], [0x7fd5, [0x20]], [0x7fdc, uint16(0xedcb)], [0x7fde, uint16(0x1234)]])],
  ['snes-copier.smc', 'snes', blobWith(0x8200, [[0x7fc0 + 512, 'TEST CART'], [0x7fd5 + 512, [0x21]], [0x7fdc + 512, uint16(0xedcb)], [0x7fde + 512, uint16(0x1234)]])],
  ['game.gb', 'gb', blobWith(0x200, [[0x104, GB_LOGO_BYTES], [0x134, 'TESTGAME'], [0x147, [0x01]]])],
  ['game.gba', 'gba', blobWith(0x200, [[4, GBA_LOGO_BYTES], [0xa0, 'TESTGBA'], [0xac, 'ATST'], [0xb2, [0x96]]])],
  ['big.z64', 'n64', N64_BIG_ENDIAN],
  ['swapped.v64', 'n64', swapBytePairs(N64_BIG_ENDIAN)],
  ['little.n64', 'n64', reverseWords(N64_BIG_ENDIAN)],
  ['game.nds', 'nds', blobWith(0x200, [[0, 'TESTDS'], [0xc, 'ATDS'], [0x20, uint32(0x4000)], [0x28, uint32(0x2000000)], [0xc0, GBA_LOGO_BYTES], [0x15c, uint16(0xcf56)]])],
  ['game.md', 'megadrive', blobWith(0x200, [[0x100, 'SEGA MEGA DRIVE '], [0x120, 'TEST GAME'], [0x180, 'GM 00000000-00']])],
  ['boot.exe', 'psx-exe', blobWith(0x800, [[0, 'PS-X EXE'], [0x10, uint32(0x80010000)], [0x18, uint32(0x80010000)]])],
  ['dos.exe', 'dos-exe', blobWith(0x100, [[0, 'MZ'], [2, uint16(0x30)], [4, uint16(1)], [8, uint16(4)], [0x18, uint16(0x1c)]])],
  ['win16.exe', 'ne-exe', blobWith(0x200, [[0, 'MZ'], [0x18, uint16(0x40)], [0x3c, uint32(0x80)], [0x80, 'NE'], [0x80 + 0x36, [2]]])],
  ['dos4g.exe', 'le-exe', blobWith(0x200, [[0, 'MZ'], [0x18, uint16(0x40)], [0x3c, uint32(0x80)], [0x80, 'LE'], [0x88, uint16(2)], [0x8a, uint16(3)], [0x100, 'DOS/4GW Protected Mode']])],
  ['os2.exe', 'le-exe', blobWith(0x200, [[0, 'MZ'], [0x18, uint16(0x40)], [0x3c, uint32(0x80)], [0x80, 'LX'], [0x88, uint16(2)], [0x8a, uint16(1)]])],
];

test('triage.py routes disc images, console ROMs and DOS-era executables', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    for (const [name, expectedRoute, bytes] of CONSOLE_IMAGES) {
      const result = runJson(triage, [writeFile(directory, name, bytes), '--no-strings']);
      assert.equal(result.code, 0, name);
      assert.equal(result.data.route_key, expectedRoute, `${name}: ${result.data.file_label}`);
      assert.ok(result.data.next_steps?.[0]?.length > 20, `${name} has a route text`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py reads the header facts of console and DOS images', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const details = name => runJson(triage, [writeFile(directory, name, CONSOLE_IMAGES.find(entry => entry[0] === name)[2]), '--no-strings']).data;
    assert.equal(details('plain.iso').format_details.volume_id, 'MY_VOLUME');
    assert.equal(details('ps1.iso').format_details.platform, 'PlayStation');
    assert.equal(details('ps1.iso').format_details.boot_file, 'SLUS_000.01');
    assert.equal(details('ps2.iso').format_details.platform, 'PlayStation 2');
    assert.equal(details('mario.nes').format_details.mapper, 1);
    assert.equal(details('mario.nes').format_details.prg_rom_kib, 32);
    assert.equal(details('snes.sfc').format_details.map_mode, 'LoROM');
    assert.equal(details('snes-copier.smc').format_details.copier_header, true);
    assert.equal(details('game.gb').format_details.title, 'TESTGAME');
    assert.equal(details('game.gba').format_details.game_code, 'ATST');
    for (const name of ['big.z64', 'swapped.v64', 'little.n64']) assert.equal(details(name).format_details.title, 'TEST N64', name);
    assert.ok(details('big.z64').notes.length === 0 && details('swapped.v64').notes.some(note => note.includes('convert')));
    assert.equal(details('game.nds').format_details.title, 'TESTDS');
    assert.ok(details('game.nds').format_details.arm9.includes('0x4000'));
    assert.equal(details('game.md').format_details.title_domestic, 'TEST GAME');
    assert.equal(details('boot.exe').format_details.load_address, '0x80010000');
    assert.equal(details('win16.exe').format_details.target_os, 'Windows');
    assert.equal(details('dos4g.exe').format_details.cpu, '80386');
    assert.ok(fingerprintNames(details('dos4g.exe')).includes('DOS/4G(W) extender'));
    assert.equal(details('os2.exe').format_details.format, 'LX');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py folder mode finds a SNES ROM with a 512-byte copier header beyond the 64 KiB read', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const copier = 512;
    writeFile(directory, 'big.smc', blobWith(0x10000 + copier, [[0x7fc0 + copier, 'TEST CART'], [0x7fd5 + copier, [0x20]], [0x7fdc + copier, uint16(0xedcb)], [0x7fde + copier, uint16(0x1234)]]));
    // HiROM: the header at 0xFFC0 lies past 64 KiB once the copier header is in front
    writeFile(directory, 'hirom.smc', blobWith(0x10000 + copier, [[0xffc0 + copier, 'TEST HIROM'], [0xffd5 + copier, [0x21]], [0xffdc + copier, uint16(0xedcb)], [0xffde + copier, uint16(0x1234)]]));
    const result = runJson(triage, [directory, '--no-strings']);
    assert.equal(result.code, 0);
    assert.equal(result.data.directory.by_route.snes, 2, JSON.stringify(result.data.directory.by_route));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('triage.py does not take ordinary files for ROMs or discs, and a PE stays a PE', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const triage = path.join(TRIAGE_SCRIPTS, 'triage.py');
    const badSnes = blobWith(0x8000, [[0x7fc0, 'NOT A ROM'], [0x7fdc, uint16(0x1111)], [0x7fde, uint16(0x2222)]]);
    for (const [name, bytes] of [['text.txt', Buffer.from('FILE is mentioned here\nTRACK nothing\n')], ['bad.sfc', badSnes], ['zeros.bin', Buffer.alloc(0x9000)]]) {
      assert.equal(runJson(triage, [writeFile(directory, name, bytes), '--no-strings']).data.route_key, 'unknown', name);
    }
    assert.equal(runJson(triage, [writeFile(directory, 'real.exe', makePe()), '--no-strings']).data.route_key, 'native-pe');
    // directory mode: a ROM and a disc image inside a folder are listed as notable files
    const folder = path.join(directory, 'dump');
    writeFile(folder, 'game.gb', CONSOLE_IMAGES.find(entry => entry[0] === 'game.gb')[2]);
    writeFile(folder, 'disc.iso', CONSOLE_IMAGES.find(entry => entry[0] === 'plain.iso')[2]);
    writeFile(folder, 'old.exe', CONSOLE_IMAGES.find(entry => entry[0] === 'dos.exe')[2]);
    const byRoute = runJson(triage, [folder]).data.directory?.by_route || {};
    assert.equal(byRoute.gb, 1);
    assert.equal(byRoute['disc-iso'], 1);
    assert.equal(byRoute['dos-exe'], 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('app_inspect.py names GameMaker, Ren\'Py, RPG Maker, Love2D, Cocos, Defold and Flutter', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const inspect = path.join(TRIAGE_SCRIPTS, 'app_inspect.py');
    const inFolder = (folder, files) => {
      const root = path.join(directory, folder);
      for (const [name, bytes] of Object.entries(files)) writeFile(root, name, bytes);
      return runJson(inspect, [root]).data;
    };
    const gen8 = blobWith(24, [[0, 'FORM'], [4, uint32(16)], [8, 'GEN8'], [12, uint32(8)], [16, [0, 17]]]);

    let data = inFolder('gamemaker', { 'data.win': gen8, 'Game.exe': Buffer.from('MZ') });
    assert.equal(data.engine, 'GameMaker');
    assert.equal(data.bytecode_version, 17);
    assert.equal(data.platform, 'game');
    assert.equal(inFolder('not-gamemaker', { 'data.win': Buffer.from('plain text, not a FORM file') }).engine, undefined);

    data = inFolder('renpy', { 'game/archive.rpa': Buffer.from('RPA-3.0 0000000000000100 42\n'), 'renpy/__init__.pyo': Buffer.alloc(4) });
    assert.equal(data.engine, "Ren'Py");
    assert.equal(data.archive_format, 'RPA-3.0');
    assert.equal(inFolder('renpy-scripts', { 'game/script.rpyc': Buffer.alloc(4) }).engine, "Ren'Py");

    assert.equal(inFolder('rpg-mv', { 'www/js/rpg_core.js': Buffer.from('//'), 'www/data/System.json': Buffer.from('{}') }).engine, 'RPG Maker MV');
    assert.equal(inFolder('rpg-mz', { 'js/rmmz_core.js': Buffer.from('//') }).engine, 'RPG Maker MZ');
    assert.equal(inFolder('rpg-ace', { 'Game.rgss3a': Buffer.from('RGSSAD\0\x03') }).engine, 'RPG Maker VX Ace');
    assert.equal(inFolder('rpg-xp', { 'Game.rgssad': Buffer.from('RGSSAD\0\x01') }).engine, 'RPG Maker XP');

    assert.equal(inFolder('love-dll', { 'love.dll': Buffer.from('MZ'), 'game.exe': Buffer.from('MZ') }).engine, 'Love2D');
    assert.equal(inFolder('love-file', { 'game.love': Buffer.from('PK') }).engine, 'Love2D');
    assert.equal(inFolder('cocos', { 'libcocos2d.dll': Buffer.from('MZ'), 'game.exe': Buffer.from('MZ') }).engine, 'Cocos2d-x');
    assert.equal(inFolder('cocos-android', { 'lib/arm64-v8a/libcocos2djs.so': Buffer.alloc(4) }).engine, 'Cocos2d-x');
    assert.equal(inFolder('defold', { 'game.dmanifest': Buffer.alloc(4), 'game.arcd': Buffer.alloc(4) }).engine, 'Defold');
    data = inFolder('flutter', { 'data/flutter_assets/AssetManifest.json': Buffer.from('{}'), 'data/app.so': Buffer.alloc(4), 'flutter_windows.dll': Buffer.from('MZ') });
    assert.equal(data.engine, 'Flutter');
    assert.equal(data.platform, 'app');
    assert.equal(inFolder('flutter-android', { 'lib/arm64-v8a/libapp.so': Buffer.alloc(4) }).engine, 'Flutter');
    assert.equal(inFolder('lone-app-so', { 'plugins/app.so': Buffer.alloc(4) }).engine, undefined);

    // single files: data.win, an .rpa archive, an exe with a zip (main.lua) appended
    assert.equal(runJson(inspect, [writeFile(directory, 'single/data.win', gen8)]).data.engine, 'GameMaker');
    assert.equal(runJson(inspect, [writeFile(directory, 'single/a.rpa', Buffer.from('RPA-3.0 0000000000000100 42\n'))]).data.engine, "Ren'Py");
    const zipPath = path.join(directory, 'single', 'zip-source.zip');
    const zipMaker = 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w")\nz.writestr("main.lua","print(1)")\nz.close()\n';
    assert.equal(spawnSync('uv', ['run', '--no-project', 'python', '-I', '-c', zipMaker, zipPath], { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS }).status, 0);
    const zipBytes = fs.readFileSync(zipPath);
    assert.equal(runJson(inspect, [writeFile(directory, 'single/game.love', zipBytes)]).data.engine, 'Love2D');
    data = runJson(inspect, [writeFile(directory, 'single/fused.exe', Buffer.concat([makePe(), zipBytes]))]).data;
    assert.equal(data.engine, 'Love2D');
    assert.equal(data.platform, 'game');
    assert.equal(runJson(inspect, [writeFile(directory, 'single/libapp.so', makeElfAarch64())]).data.engine, 'Flutter');
    assert.ok(runJson(inspect, [writeFile(directory, 'single/other.so', makeElfAarch64())]).data.error, 'an ordinary ELF is not named an engine');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('check_tools.py reports tools as JSON and exits 0', { skip: SKIP_REASON }, () => {
  const result = runPython(path.join(TRIAGE_SCRIPTS, 'check_tools.py'), ['--json']);
  assert.equal(result.code, 0, result.output.slice(0, 300));
  assert.doesNotThrow(() => JSON.parse(result.stdout));
});

test('running the scripts leaves no bytecode cache in the skill folders', { skip: SKIP_REASON }, () => {
  for (const directory of [TRIAGE_SCRIPTS, NATIVE_SCRIPTS]) {
    assert.ok(!fs.existsSync(path.join(directory, '__pycache__')), `${directory} has __pycache__`);
  }
});


// ---- S7-02, S7-08, S7-10, S7-13, S7-14, S7-17, S7-18, S7-22, S7-23, S7-24, S7-25 -------------------------------------

function utf16(text) {
  return Buffer.from(text + '\0', 'utf16le');
}

function padTo4(buffer) {
  return Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4)]);
}

// One node of a Windows version resource: header, key, value, children (each part DWORD-aligned).
function versionNode(key, type, valueLengthField, value, children = []) {
  const body = Buffer.concat([padTo4(Buffer.concat([Buffer.alloc(6), utf16(key)])), padTo4(value), ...children.map(padTo4)]);
  body.writeUInt16LE(body.length, 0);
  body.writeUInt16LE(valueLengthField, 2);
  body.writeUInt16LE(type, 4);
  return body;
}

function makeVersionResource(productName) {
  const fixed = Buffer.alloc(0x34);
  fixed.writeUInt32LE(0xfeef04bd, 0);
  const text = (key, value) => versionNode(key, 1, value.length + 1, utf16(value));
  const table = versionNode('040904B0', 1, 0, Buffer.alloc(0), [text('ProductName', productName), text('CompanyName', 'Real Company')]);
  return versionNode('VS_VERSION_INFO', 0, 0x34, fixed, [versionNode('StringFileInfo', 1, 0, Buffer.alloc(0), [table])]);
}

test('app_inspect.py reads the PE version resource, not an earlier VS_VERSION_INFO string (S7-10)', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const decoy = padTo4(Buffer.concat([Buffer.from('AAAAAA'), utf16('VS_VERSION_INFO'), utf16('ProductName'), Buffer.from('\u0000\u0001garbage-not-a-resource')]));
    const exe = writeFile(directory, 'app.exe', makePe({ extra: Buffer.concat([decoy, makeVersionResource('Real App')]) }));
    const result = runJson(path.join(TRIAGE_SCRIPTS, 'app_inspect.py'), [exe]);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(result.data.version_info?.ProductName, 'Real App', JSON.stringify(result.data));
    assert.equal(result.data.version_info?.CompanyName, 'Real Company');
    const onlyDecoy = writeFile(directory, 'decoy.exe', makePe({ extra: decoy }));
    assert.equal(runJson(path.join(TRIAGE_SCRIPTS, 'app_inspect.py'), [onlyDecoy]).data.version_info, undefined);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A stored (uncompressed) zip: enough for the APK and IPA readers.
function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content);
    const nameBytes = Buffer.from(name);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(33, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([header, nameBytes]));
    parts.push(local, nameBytes, data);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

// Android binary XML: a string pool, then start/end element chunks (attributes: name, string value).
function makeBinaryManifest() {
  const strings = ['manifest', 'package', 'com.demo.app', 'versionName', '1.2.3', 'uses-permission', 'name', 'android.permission.INTERNET'];
  const stringBytes = strings.map(value => Buffer.concat([Buffer.from([value.length & 0xff, value.length >> 8]), Buffer.from(value, 'utf16le'), Buffer.alloc(2)]));
  const offsets = Buffer.alloc(strings.length * 4);
  let position = 0;
  stringBytes.forEach((bytes, index) => {
    offsets.writeUInt32LE(position, index * 4);
    position += bytes.length;
  });
  const stringData = padTo4(Buffer.concat(stringBytes));
  const poolHeader = Buffer.alloc(28);
  poolHeader.writeUInt16LE(0x0001, 0);
  poolHeader.writeUInt16LE(28, 2);
  poolHeader.writeUInt32LE(28 + offsets.length + stringData.length, 4);
  poolHeader.writeUInt32LE(strings.length, 8);
  poolHeader.writeUInt32LE(28 + offsets.length, 20);
  const pool = Buffer.concat([poolHeader, offsets, stringData]);
  const startElement = (nameIndex, attributes) => {
    const chunk = Buffer.alloc(16 + 20 + attributes.length * 20);
    chunk.writeUInt16LE(0x0102, 0);
    chunk.writeUInt16LE(16, 2);
    chunk.writeUInt32LE(chunk.length, 4);
    chunk.writeUInt32LE(0xffffffff, 16);
    chunk.writeUInt32LE(nameIndex, 20);
    chunk.writeUInt16LE(20, 24);
    chunk.writeUInt16LE(20, 26);
    chunk.writeUInt16LE(attributes.length, 28);
    attributes.forEach(([attributeName, valueIndex], index) => {
      const at = 36 + index * 20;
      chunk.writeUInt32LE(0xffffffff, at);
      chunk.writeUInt32LE(attributeName, at + 4);
      chunk.writeUInt32LE(valueIndex, at + 8);
      chunk.writeUInt16LE(8, at + 12);
      chunk[at + 15] = 3;
      chunk.writeUInt32LE(valueIndex, at + 16);
    });
    return chunk;
  };
  const endElement = nameIndex => {
    const chunk = Buffer.alloc(24);
    chunk.writeUInt16LE(0x0103, 0);
    chunk.writeUInt16LE(16, 2);
    chunk.writeUInt32LE(24, 4);
    chunk.writeUInt32LE(nameIndex, 20);
    return chunk;
  };
  const body = Buffer.concat([pool, startElement(0, [[1, 2], [3, 4]]), startElement(5, [[6, 7]]), endElement(5), endElement(0)]);
  const header = Buffer.alloc(8);
  header.writeUInt16LE(0x0003, 0);
  header.writeUInt16LE(8, 2);
  header.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([header, body]);
}

test('app_inspect.py reads an APK manifest and an IPA Info.plist (S7-17)', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const inspect = path.join(TRIAGE_SCRIPTS, 'app_inspect.py');
    const apk = writeFile(directory, 'demo.apk', makeZip({ 'AndroidManifest.xml': makeBinaryManifest(), 'classes.dex': 'dex' }));
    const android = runJson(inspect, [apk]);
    assert.equal(android.code, 0, android.stdout);
    assert.equal(android.data.package, 'com.demo.app', JSON.stringify(android.data));
    assert.equal(android.data.version, '1.2.3');
    assert.deepEqual(android.data.permissions, ['android.permission.INTERNET']);
    assert.equal(android.data.dex_files, 1);

    const plist = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.demo.ios</string>'
      + '<key>CFBundleShortVersionString</key><string>2.0</string><key>CFBundleExecutable</key><string>Demo</string>'
      + '<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>demoapp</string></array></dict></array></dict></plist>';
    const ipa = writeFile(directory, 'demo.ipa', makeZip({ 'Payload/Demo.app/Info.plist': plist }));
    const ios = runJson(inspect, [ipa]);
    assert.equal(ios.code, 0, ios.stdout);
    assert.equal(ios.data.bundle_id, 'com.demo.ios', JSON.stringify(ios.data));
    assert.deepEqual(ios.data.url_schemes, ['demoapp']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('app_inspect.py reads fat Mach-O slices without copying them and exits 1 on an error report (S7-23, S7-25)', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const inspect = path.join(TRIAGE_SCRIPTS, 'app_inspect.py');
    const slice = Buffer.alloc(64);
    slice.writeUInt32LE(0xfeedfacf, 0);
    slice.writeUInt32LE(0x0100000c, 4);
    const fat = Buffer.alloc(8 + 20);
    fat.writeUInt32BE(0xcafebabe, 0);
    fat.writeUInt32BE(1, 4);
    fat.writeUInt32BE(0x0100000c, 8);
    fat.writeUInt32BE(0, 12);
    fat.writeUInt32BE(0x100, 16);
    fat.writeUInt32BE(slice.length, 20);
    const macho = writeFile(directory, 'fat.bin', Buffer.concat([fat, Buffer.alloc(0x100 - fat.length), slice]));
    const result = runJson(inspect, [macho]);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(result.data.platform, 'macho');
    assert.equal(result.data.slices?.[0]?.arch, 'arm64', JSON.stringify(result.data));
    const unknown = runJson(inspect, [writeFile(directory, 'plain.txt', 'just text')]);
    assert.equal(unknown.code, 1);
    assert.ok(unknown.data.error);
    assert.equal(runPython(inspect, [path.join(directory, 'missing')]).code, 2);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('app_inspect.py picks the executable named like the folder and skips installer helpers (S7-24)', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    const folder = path.join(directory, 'CoolApp');
    writeFile(folder, 'unins000.exe', makePe({ extra: Buffer.alloc(4000) }));
    writeFile(folder, 'vc_redist.x64.exe', makePe({ extra: Buffer.alloc(9000) }));
    writeFile(folder, 'CoolApp.exe', makePe({ extra: makeVersionResource('Cool App') }));
    const result = runJson(path.join(TRIAGE_SCRIPTS, 'app_inspect.py'), [folder]);
    assert.equal(result.data.version_info?.ProductName, 'Cool App', JSON.stringify(result.data));
    assert.match(result.data.note, /CoolApp\.exe/);
    assert.deepEqual((result.data.other_executables || []).map(entry => entry.file).sort(), ['unins000.exe', 'vc_redist.x64.exe']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('extract_endpoints.py scans a binary as printable strings with offsets and reports skipped folders (S7-08, S7-22)', { skip: SKIP_REASON }, () => {
  const directory = makeTempDir();
  try {
    writeFile(directory, 'fw/bin/daemon', Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from('https://fw.example.io/api/v1/status'), Buffer.from([0, 0])]));
    writeFile(directory, 'app/build/Net.java', 'String u = "https://app.example.io/in-build";\n');
    writeFile(directory, 'gradle/build.gradle', '// project\n');
    writeFile(directory, 'gradle/build/Gen.java', 'String u = "https://gen.example.io/generated";\n');
    const result = runJson(path.join(TRIAGE_SCRIPTS, 'extract_endpoints.py'), [directory]);
    assert.equal(result.code, 0, result.stdout);
    const urls = result.data.findings.url || {};
    assert.deepEqual(urls['https://fw.example.io/api/v1/status'], ['fw/bin/daemon@0x4']);
    assert.ok(urls['https://app.example.io/in-build'], 'a build folder outside a Gradle project is scanned');
    assert.ok(!urls['https://gen.example.io/generated'], 'the build folder of a Gradle project is skipped');
    assert.deepEqual(result.data.skipped_dirs, { build: 1 });
    assert.equal(result.data.binary_files_scanned_as_strings, 1);
    assert.match(runPython(path.join(TRIAGE_SCRIPTS, 'extract_endpoints.py'), [directory]).stdout, /skipped folders: build x1/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('check_tools.py lists no macOS/Linux-only tool on Windows unless --all, and knows the tools triage recommends (S7-02, S7-18)', { skip: SKIP_REASON }, () => {
  const script = path.join(TRIAGE_SCRIPTS, 'check_tools.py');
  const byTask = JSON.parse(runPython(script, ['--json']).stdout).by_task;
  for (const tool of ['upx', 'innoextract', 'pwsh', 'uv']) assert.ok(tool in byTask.triage, `${tool} is a triage tool`);
  assert.ok('pwsh' in byTask.triage && byTask.triage.uv === true, 'uv runs this script, so it is present');
  if (process.platform === 'win32') {
    assert.ok(!('otool' in byTask.native) && !('strace' in byTask.dynamic), 'macOS/Linux-only tools are hidden on Windows');
    assert.match(runPython(script, ['--all', '--task', 'dynamic']).stdout, /strace/);
    assert.doesNotMatch(runPython(script, ['--task', 'dynamic']).stdout, /strace/);
    assert.doesNotMatch(runPython(script, ['--verbose']).stdout, /install: apt install/);
  }
  const have = runPython(script, ['--have']);
  assert.equal(have.code, 0);
  assert.ok(have.stdout.split(/\r?\n/).includes('uv'));
});

test('Ghidra export scripts agree: API groups, section headings, limits and time budget (S7-13, S7-14)', () => {
  const java = fs.readFileSync(path.join(NATIVE_SCRIPTS, 'DecompileExport.java'), 'utf8');
  const python = fs.readFileSync(path.join(NATIVE_SCRIPTS, 'decompile_export.py'), 'utf8');
  const javaGroups = [...java.matchAll(/\{"([^"]+)", "((?:[^"\\]|\\.)*)"\}/g)].map(match => [match[1], match[2].replaceAll('\\\\', '\\')]);
  const pythonGroups = [...python.matchAll(/\("([^"]+)", r"([^"]*)"\)/g)].map(match => [match[1], match[2]]);
  assert.equal(javaGroups.length, 7);
  assert.deepEqual(pythonGroups, javaGroups);
  for (const heading of ['-- ENTRY POINTS --', '-- IMPORTS (', '-- DEFINED STRINGS (first ', '-- MOST CALLED FUNCTIONS', '-- FUNCTIONS CALLING NOTABLE APIs', 'DECOMPILED FUNCTIONS']) {
    assert.ok(java.includes(heading) && python.includes(heading), `both scripts write ${heading}`);
  }
  for (const [javaName, pythonName] of [['DEFAULT_MAX_FUNCS', 'DEFAULT_MAX_FUNCS'], ['DEFAULT_MAX_SECONDS', 'DEFAULT_MAX_SECONDS'], ['PROGRESS_EVERY', 'PROGRESS_EVERY'],
    ['FLUSH_EVERY', 'FLUSH_EVERY'], ['MAX_IMPORTS_SHOWN', 'MAX_IMPORTS_SHOWN'], ['MAX_STRINGS_SHOWN', 'MAX_STRINGS_SHOWN']]) {
    const javaValue = java.match(new RegExp(`${javaName} = (\\d+);`))?.[1];
    assert.ok(javaValue, `${javaName} in the Java script`);
    assert.equal(python.match(new RegExp(`^${pythonName} = (\\d+)$`, 'm'))?.[1], javaValue, `${pythonName} matches`);
  }
  for (const text of [java, python]) {
    assert.match(text, /stopped: /);
    assert.match(text, /flush\(\)/);
  }
  assert.ok(java.includes('hasStringValue()') && python.includes('hasStringValue()'));
});

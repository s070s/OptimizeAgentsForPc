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
import { fileURLToPath } from 'node:url';
import { SCRATCH_BASE } from '../support/rendered-clients.mjs';

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILLS_DIR = path.join(REPO_DIR, 'core', 'skills');
const TRIAGE_SCRIPTS = path.join(SKILLS_DIR, 're-triage', 'scripts');
const NATIVE_SCRIPTS = path.join(SKILLS_DIR, 're-native', 'scripts');
const RE_SKILLS = ['re-start', 're-triage', 're-native', 're-managed', 're-game', 're-dynamic', 're-spec'];
// The whole skill set shares one description budget; this set gets this share of it.
const RE_DESCRIPTION_BUDGET_CHARS = 420;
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
    assert.ok(masked.stdout.includes('AKIA…MNOP'), 'the masked form is shown');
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

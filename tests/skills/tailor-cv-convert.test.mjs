// Checks the skill tailor-cv's scripts/convert.ps1. Its code is the same in every render except the temp folder, so
// the conversions run only against the claude render, and every render is checked for its own temp folder. Bad
// arguments exit 2 with a message and write nothing; a small generated .docx becomes a PDF with the default engine and
// with LibreOffice, and that PDF turns back into a .docx through Word; a small generated .html page becomes a .docx
// with both engines, and that .docx a PDF. A conversion whose program is not on this PC (Word, LibreOffice) is skipped
// with the script's own message as the reason.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SCRATCH_BASE, ALL_CLIENTS, FULL_RUN_CLIENT, renderClients } from '../support/rendered-clients.mjs';

const TREE_DIR = renderClients([FULL_RUN_CLIENT])[0].treeDir;
const CONVERT = path.join(TREE_DIR, 'skills', 'tailor-cv', 'scripts', 'convert.ps1');
// Above convert.ps1's own Word limit (240 s by default), so the script reports a time-out instead of being killed.
const RUN_TIMEOUT_MS = 300000;
const BAD_ARGUMENTS = 2;
const MISSING_PROGRAM = /needs Microsoft Word|not installed|Neither Microsoft Word nor LibreOffice is installed/;

// The three parts Word and LibreOffice need to open a .docx.
const DOCX_PARTS = {
  '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Alex Example - Experience</w:t></w:r></w:p></w:body></w:document>',
};

// A job-notes page as a skill writes it: UTF-8, a heading, a list and a table.
const NOTES_HTML = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Job notes</title></head><body>' +
  '<h1>Job notes</h1><ul><li>Requirement: C# – strong</li></ul>' +
  '<table><tr><th>Keyword</th><th>Found</th></tr><tr><td>.NET</td><td>yes</td></tr></table></body></html>';

let testDir;
let docxPath;
let htmlPath;

function runConvert(...argumentList) {
  return spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', CONVERT, ...argumentList], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

function skipWhenMissing(t, run) {
  if (run.status === 1 && MISSING_PROGRAM.test(run.stderr)) {
    t.skip(run.stderr.trim());
    return true;
  }
  return false;
}

function assertPdf(filePath) {
  assert.equal(fs.readFileSync(filePath).subarray(0, 5).toString('latin1'), '%PDF-', `${filePath} is a PDF`);
}

before(() => {
  testDir = fs.mkdtempSync(path.join(SCRATCH_BASE, 'tailor-cv-'));
  const partsDir = path.join(testDir, 'parts');
  for (const [name, text] of Object.entries(DOCX_PARTS)) {
    fs.mkdirSync(path.dirname(path.join(partsDir, name)), { recursive: true });
    fs.writeFileSync(path.join(partsDir, name), text);
  }
  docxPath = path.join(testDir, 'CV.docx');
  const zip = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; [IO.Compression.ZipFile]::CreateFromDirectory($env:FIXTURE_PARTS, $env:FIXTURE_DOCX)'],
  { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, env: { ...process.env, FIXTURE_PARTS: partsDir, FIXTURE_DOCX: docxPath } });
  assert.equal(zip.status, 0, zip.stderr);
  htmlPath = path.join(testDir, 'notes.html');
  fs.writeFileSync(htmlPath, NOTES_HTML);
});

function assertDocx(filePath) {
  assert.equal(fs.readFileSync(filePath).subarray(0, 2).toString('latin1'), 'PK', `${filePath} is a zip package`);
}

test('every render\'s convert.ps1 keeps its scratch files in its own client\'s temp folder', () => {
  for (const target of renderClients(ALL_CLIENTS)) {
    const script = fs.readFileSync(path.join(target.treeDir, 'skills', 'tailor-cv', 'scripts', 'convert.ps1'), 'utf8');
    const tempFolders = [...script.matchAll(/Join-Path \$env:TEMP ['"]([^\\'"]+)\\tailor-cv\\/g)].map(match => match[1]);
    assert.deepEqual(tempFolders, [target.tempName, target.tempName], `${target.id}: temp folders ${tempFolders.join(', ')}`);
  }
});

test('a missing input file exits 2 with a message', () => {
  const run = runConvert('-In', path.join(testDir, 'missing.docx'), '-Out', path.join(testDir, 'missing.pdf'));
  assert.equal(run.status, BAD_ARGUMENTS);
  assert.match(run.stderr, /Input file not found/);
});

test('an unsupported pair of file types exits 2 and writes nothing', () => {
  const target = path.join(testDir, 'CV.txt');
  const run = runConvert('-In', docxPath, '-Out', target);
  assert.equal(run.status, BAD_ARGUMENTS);
  assert.match(run.stderr, /Only \.docx -> \.pdf, \.pdf -> \.docx and \.html -> \.docx are supported, not \.docx>\.txt/);
  assert.equal(fs.existsSync(target), false);
});

test('.html -> .pdf exits 2 and writes nothing', () => {
  const target = path.join(testDir, 'notes.pdf');
  const run = runConvert('-In', htmlPath, '-Out', target);
  assert.equal(run.status, BAD_ARGUMENTS);
  assert.match(run.stderr, /are supported, not \.html>\.pdf/);
  assert.equal(fs.existsSync(target), false);
});

test('the same file as input and output exits 2', () => {
  const run = runConvert('-In', docxPath, '-Out', docxPath);
  assert.equal(run.status, BAD_ARGUMENTS);
  assert.match(run.stderr, /same file/);
});

test('a missing output folder exits 2', () => {
  const run = runConvert('-In', docxPath, '-Out', path.join(testDir, 'no-such-folder', 'CV.pdf'));
  assert.equal(run.status, BAD_ARGUMENTS);
  assert.match(run.stderr, /Output folder not found/);
});

test('.docx -> .pdf with the default engine, then the PDF back to .docx through Word', t => {
  const pdfPath = path.join(testDir, 'CV-auto.pdf');
  const toPdf = runConvert('-In', docxPath, '-Out', pdfPath);
  if (skipWhenMissing(t, toPdf)) return;
  assert.equal(toPdf.status, 0, toPdf.stderr);
  assertPdf(pdfPath);

  const backPath = path.join(testDir, 'CV-from-pdf.docx');
  const toDocx = runConvert('-In', pdfPath, '-Out', backPath);
  if (skipWhenMissing(t, toDocx)) return;
  assert.equal(toDocx.status, 0, toDocx.stderr);
  assert.equal(fs.readFileSync(backPath).subarray(0, 2).toString('latin1'), 'PK', 'the .docx is a zip package');
});

function processIds(processName) {
  const list = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
    `@(Get-Process ${processName} -ErrorAction SilentlyContinue | ForEach-Object Id) -join ","`], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
  return list.stdout.trim().split(',').filter(Boolean);
}

test('Word past -TimeoutSeconds exits 1 with a message and leaves no Word or PDF reflow helper of its own running', t => {
  const pdfPath = path.join(testDir, 'CV-for-timeout.pdf');
  const toPdf = runConvert('-In', docxPath, '-Out', pdfPath, '-Engine', 'word');
  if (skipWhenMissing(t, toPdf)) return;
  assert.equal(toPdf.status, 0, toPdf.stderr);

  const wordIdsBefore = processIds('WINWORD');
  const reflowIdsBefore = processIds('PDFREFLOW');
  // Opening a PDF makes Word reflow it, which takes far longer than one second.
  const run = runConvert('-In', pdfPath, '-Out', path.join(testDir, 'CV-timeout.docx'), '-TimeoutSeconds', '1');
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /Microsoft Word did not finish within 1 s and was stopped/);
  assert.deepEqual(processIds('WINWORD').filter(id => !wordIdsBefore.includes(id)), [], 'a Word started by the script is still running');
  assert.deepEqual(processIds('PDFREFLOW').filter(id => !reflowIdsBefore.includes(id)), [], 'a PDF reflow helper started by the script is still running');
});

test('.docx -> .pdf with LibreOffice', t => {
  const pdfPath = path.join(testDir, 'CV-libreoffice.pdf');
  const run = runConvert('-In', docxPath, '-Out', pdfPath, '-Engine', 'libreoffice');
  if (skipWhenMissing(t, run)) return;
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Converted with LibreOffice/);
  assertPdf(pdfPath);
});

// The .docx made from the page is checked by converting it on to a PDF with the same engine: that opens it.
for (const engine of ['auto', 'libreoffice']) {
  test(`.html -> .docx with the ${engine === 'auto' ? 'default engine' : 'LibreOffice engine'}, then that .docx to .pdf`, t => {
    const notesDocx = path.join(testDir, `notes-${engine}.docx`);
    const toDocx = runConvert('-In', htmlPath, '-Out', notesDocx, '-Engine', engine);
    if (skipWhenMissing(t, toDocx)) return;
    assert.equal(toDocx.status, 0, toDocx.stderr);
    if (engine === 'libreoffice') assert.match(toDocx.stdout, /Converted with LibreOffice/);
    assertDocx(notesDocx);

    const notesPdf = path.join(testDir, `notes-${engine}.pdf`);
    const toPdf = runConvert('-In', notesDocx, '-Out', notesPdf, '-Engine', engine);
    assert.equal(toPdf.status, 0, toPdf.stderr);
    assertPdf(notesPdf);
  });
}

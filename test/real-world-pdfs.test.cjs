'use strict';

// Real-world and deliberately damaged files from pdf-lib's test assets (MIT).
// Each must load, edit and save with the same page/field counts as pdf-lib,
// within a time budget that catches quadratic regressions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const upstream = require('pdf-lib');
const native = require('..');

const directory = path.join(__dirname, 'fixtures', 'pdfs');

async function summarize(implementation, bytes) {
  const document = await implementation.PDFDocument.load(bytes);
  const fields = document.getForm().getFields().map(field => field.getName()).sort();
  document.getPage(0).drawText('edited', { x: 10, y: 10 });
  const saved = await document.save();
  const reloaded = await upstream.PDFDocument.load(saved, { ignoreEncryption: true });
  return { pages: document.getPageCount(), fields, reloadedPages: reloaded.getPageCount(), title: document.getTitle() };
}

// Encrypted fixtures need ignoreEncryption; load-save-options.test.cjs covers them.
for (const file of readdirSync(directory).filter(name => name.endsWith('.pdf') && !name.startsWith('encrypted_')).sort()) {
  test(`${file} loads, edits and saves like pdf-lib`, async () => {
    const bytes = readFileSync(path.join(directory, file));
    const warn = console.warn;
    const log = console.log;
    console.warn = console.log = () => {};
    let expected;
    try { expected = await summarize(upstream, bytes); } finally { console.warn = warn; console.log = log; }
    const started = Date.now();
    const actual = await summarize(native, bytes);
    const elapsed = Date.now() - started;
    assert.deepEqual(actual, expected);
    assert.ok(elapsed < 20000, `${file} took ${elapsed} ms`);
  });
}

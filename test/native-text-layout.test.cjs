'use strict';

// Text field appearances for ASCII text in a standard font are laid out
// natively (src/text_layout.zig); the saved file must match the JavaScript
// layout (lib/text/layout.js) byte for byte.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nativeState = require('../lib/native/state');
const { PDFDocument, StandardFonts, TextAlignment } = require('..');

const texts = ['', 'Benchmark value', 'a b  c', '  leading and trailing  ', 'tab\there', 'line one\nline two\r\nline three\fx', 'averyveryveryveryveryverylongwordwithoutanyspacesatallinsideit and more words after it to wrap around several lines of the field', 'café', 'x'.repeat(40), 'AV To Wa'];

const strip = bytes => Buffer.from(bytes).toString('latin1').replace(/\/(CreationDate|ModDate) \([^)]*\)/g, '');

async function withLayout(enabled, run) {
  nativeState.nativeTextLayout = enabled;
  try { return await run(); } finally { delete nativeState.nativeTextLayout; }
}

async function createdForm(text, fontName, setup) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([500, 700]);
  const font = await document.embedFont(fontName);
  const form = document.getForm();
  const shapes = [[20, 20, 200, 18], [20, 60, 120, 60], [20, 140, 300, 30], [20, 200, 60, 8]];
  shapes.forEach(([x, y, width, height], index) => {
    const field = form.createTextField(`field${index}`);
    setup(field, index);
    field.addToPage(page, { x, y, width, height, font });
    if (index === 3) field.setFontSize(9);
  });
  for (const field of form.getFields()) {
    try { field.setText(text); } catch { /* max length */ }
  }
  form.updateFieldAppearances(font);
  return strip(await document.save({ useObjectStreams: false }));
}

const setups = [
  ['single', () => {}],
  ['centered', field => field.setAlignment(TextAlignment.Center)],
  ['right', field => field.setAlignment(TextAlignment.Right)],
  ['multiline', (field, index) => { field.enableMultiline(); if (index === 1) field.setAlignment(TextAlignment.Center); }],
  ['combed', (field, index) => { field.setMaxLength(index === 2 ? 20 : 12); field.enableCombing(); }],
];

test('created text fields: native layout writes what the JavaScript layout writes', async () => {
  for (const [name, setup] of setups) {
    for (const fontName of [StandardFonts.Helvetica, StandardFonts.TimesRomanBoldItalic, StandardFonts.Courier]) {
      for (const text of texts) {
        const native = await withLayout(true, () => createdForm(text, fontName, setup));
        const script = await withLayout(false, () => createdForm(text, fontName, setup));
        assert.equal(native, script, `${name} ${fontName} ${JSON.stringify(text)}`);
      }
    }
  }
});

const files = [
  path.join(__dirname, 'fixtures', 'pdfs', 'with_combed_fields.pdf'),
  path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs', 'fancy_fields.pdf'),
  path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs', 'form_to_flatten.pdf'),
  path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs', 'sample_form.pdf'),
].filter(file => fs.existsSync(file));

test('loaded forms: native layout writes what the JavaScript layout writes', async () => {
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    for (const text of texts) {
      const run = async () => {
        const document = await PDFDocument.load(bytes, { updateMetadata: false });
        const form = document.getForm();
        for (const field of form.getFields()) {
          if (field.constructor.name !== 'PDFTextField') continue;
          try { field.setText(text); } catch { /* max length, rich text */ }
        }
        try { return strip(await document.save()); } catch (error) { return `${error.constructor.name}: ${error.message}`; }
      };
      assert.equal(await withLayout(true, run), await withLayout(false, run), `${path.basename(file)} ${JSON.stringify(text)}`);
    }
  }
});

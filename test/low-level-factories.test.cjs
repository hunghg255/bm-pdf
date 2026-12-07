'use strict';
// pdf-lib's public low-level factories and constants that applications use
// directly: PageSizes, and the static `of` constructors of pages, forms and
// fields (which return the document's own objects here).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const upstream = require('pdf-lib');
const native = require('..');

test('PageSizes has every pdf-lib size', () => {
  assert.deepEqual(native.PageSizes, upstream.PageSizes);
  assert.deepEqual(Object.keys(native.PageSizes), Object.keys(upstream.PageSizes));
});

test('pages accept every PageSizes entry', async () => {
  const document = await native.PDFDocument.create();
  for (const [name, size] of Object.entries(native.PageSizes)) {
    const page = document.addPage(size);
    assert.deepEqual([page.getWidth(), page.getHeight()], size, name);
  }
  const parsed = await upstream.PDFDocument.load(await document.save());
  assert.equal(parsed.getPageCount(), Object.keys(upstream.PageSizes).length);
});

const formFile = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs', 'fancy_fields.pdf');

test('PDFPage.of, PDFForm.of and the field classes\' of return the document\'s objects', { skip: !fs.existsSync(formFile) && 'needs reference/pdf-lib' }, async () => {
  const document = await native.PDFDocument.load(fs.readFileSync(formFile));
  const page = document.getPage(0);
  assert.equal(native.PDFPage.of(page.node, page.ref, document), page);
  assert.throws(() => native.PDFPage.of(undefined, native.PDFRef.of(999999), document), /not a page/);
  const form = document.getForm();
  assert.equal(native.PDFForm.of(undefined, document), form);
  const fields = form.getFields();
  assert.ok(fields.length > 5);
  for (const field of fields) {
    const found = field.constructor.of(field.acroField, field.ref, document);
    assert.ok(found instanceof field.constructor);
    assert.equal(found.getName(), field.getName());
    assert.equal(found.ref, field.ref);
  }
  const checkBox = fields.find(field => field instanceof native.PDFCheckBox);
  assert.throws(() => native.PDFTextField.of(undefined, checkBox.ref, document), /is not a PDFTextField/);
});

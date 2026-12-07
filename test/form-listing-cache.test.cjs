'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup } = require('..');

const { versionOf } = require('../lib/native/state');
const assets = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs');

test('field edits keep the cached field listing equal to a fresh native listing', async () => {
  for (const file of ['fancy_fields.pdf', 'dod_character.pdf']) {
    const doc = await PDFDocument.load(readFileSync(path.join(assets, file)));
    const form = doc.getForm();
    for (const field of form.getFields()) {
      let failed = false;
      try {
        if (field instanceof PDFTextField) { field.setText('value'); field.setAlignment(1); field.setFontSize(9); }
        else if (field instanceof PDFCheckBox) field.check();
        else if (field instanceof PDFDropdown || field instanceof PDFOptionList) { const options = field.getOptions(); if (options.length) field.select(options[options.length - 1]); }
        else if (field instanceof PDFRadioGroup) { const options = field.getOptions(); if (options.length) field.select(options[0]); }
        field.enableRequired();
      } catch (error) { failed = true; if (!/max|length/i.test(String(error?.message)) && error?.code !== 'MissingDAEntry') throw error; }
      if (field instanceof PDFTextField && !failed) assert.equal(form._cache?.version, versionOf(doc._native), 'the listing stayed current');
      assert.deepEqual(form._infos().list, doc._native.formFields(), `${file}: ${field.getName()}`);
    }
  }
});

test('the listing after flatten matches the native listing', async () => {
  for (const file of ['form_to_flatten.pdf', 'fancy_fields.pdf', 'dod_character.pdf']) {
    const doc = await PDFDocument.load(readFileSync(path.join(assets, file)));
    const form = doc.getForm();
    try { form.flatten(); } catch (error) { if (error?.code !== 'MissingDAEntry') throw error; continue; }
    assert.deepEqual(form._infos().list, doc._native.formFields(), file);
  }
});

test('the JSON field listing equals the object listing for every asset', async () => {
  const { readdirSync } = require('node:fs');
  let compared = 0;
  for (const file of readdirSync(assets).filter(name => name.endsWith('.pdf'))) {
    let doc;
    try { doc = await PDFDocument.load(readFileSync(path.join(assets, file)), { ignoreEncryption: true }); } catch { continue; }
    let objects;
    try { objects = doc._native.formFields(); } catch { continue; }
    const json = doc._native.formFieldsJson();
    if (json == null) continue;
    assert.deepStrictEqual(JSON.parse(json), objects, file);
    compared += objects.length;
  }
  assert.ok(compared > 50, `compared ${compared} fields`);
});

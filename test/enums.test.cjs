'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

test('flag, character code and parse speed enums match upstream values, reverse maps and key order', () => {
  for (const name of ['AcroFieldFlags', 'AcroButtonFlags', 'AcroTextFlags', 'AcroChoiceFlags', 'AnnotationFlags', 'CharCodes', 'ParseSpeeds', 'RotationTypes']) {
    assert.deepEqual(Object.entries(native[name]), Object.entries(upstream[name]), name);
  }
  assert.equal(native.ParseSpeeds.Fastest, Infinity);
  assert.equal(native.ParseSpeeds.Infinity, 'Fastest');
  assert.equal(native.CharCodes[45], 'Dash');
  assert.equal(native.CharCodes.Minus, 45);
  assert.deepEqual(native.StandardFontValues, upstream.StandardFontValues);
});

test('native field and annotation flags agree with the exported enums', async () => {
  const document = await native.PDFDocument.create();
  const form = document.getForm();
  const text = form.createTextField('text');
  text.enableMultiline();
  text.enableReadOnly();
  const reference = text.ref;
  const saved = await native.PDFDocument.load(await document.save());
  const reloaded = saved.getForm().getTextField('text');
  assert.ok(reloaded.isMultiline() && reloaded.isReadOnly());
  const mirror = await upstream.PDFDocument.load(await document.save());
  const flags = mirror.getForm().getTextField('text').acroField.getFlags();
  assert.equal(flags & native.AcroTextFlags.Multiline, native.AcroTextFlags.Multiline);
  assert.equal(flags & native.AcroFieldFlags.ReadOnly, native.AcroFieldFlags.ReadOnly);
  assert.ok(reference instanceof native.PDFRef);
});

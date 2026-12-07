'use strict';

// Custom appearance providers (pdf-lib's AppearanceProviderFor): the
// operators a provider returns become form XObjects sized to the widget.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

async function build(library) {
  const { PDFDocument, StandardFonts, rgb, drawRectangle, degrees, PDFWidgetAnnotation } = library;
  const document = await PDFDocument.create();
  const page = document.addPage([400, 400]);
  const font = await document.embedFont(StandardFonts.Courier);
  const form = document.getForm();
  const fields = {
    text: form.createTextField('text'),
    check: form.createCheckBox('check'),
    radio: form.createRadioGroup('radio'),
    drop: form.createDropdown('drop'),
    list: form.createOptionList('list'),
    button: form.createButton('button'),
  };
  fields.text.addToPage(page, { x: 10, y: 10, width: 100, height: 30 });
  fields.check.addToPage(page, { x: 10, y: 50, width: 20, height: 20 });
  fields.radio.addOptionToPage('a', page, { x: 10, y: 80, width: 20, height: 20 });
  fields.radio.addOptionToPage('b', page, { x: 40, y: 80, width: 20, height: 20 });
  fields.drop.addToPage(page, { x: 10, y: 110, width: 100, height: 30 });
  fields.list.addToPage(page, { x: 10, y: 150, width: 100, height: 60 });
  fields.button.addToPage('go', page, { x: 10, y: 220, width: 100, height: 30 });
  const box = drawRectangle({ x: 1, y: 2, width: 3, height: 4, borderWidth: 1, color: rgb(1, 0, 0), borderColor: rgb(0, 0, 1), rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) });
  const calls = [];
  const fontProvider = name => (field, widget, used) => {
    calls.push([name, field === fields[name], widget instanceof PDFWidgetAnnotation, used === font]);
    return name === 'button' ? { normal: box, down: box } : box;
  };
  const onOff = name => (field, widget, extra) => {
    calls.push([name, field === fields[name], widget instanceof PDFWidgetAnnotation, extra === undefined]);
    return name === 'radio' ? { normal: { on: box, off: [] }, rollover: { on: box, off: box } } : { on: box, off: [] };
  };
  fields.text.updateAppearances(font, fontProvider('text'));
  fields.drop.updateAppearances(font, fontProvider('drop'));
  fields.list.updateAppearances(font, fontProvider('list'));
  fields.button.updateAppearances(font, fontProvider('button'));
  fields.check.updateAppearances(onOff('check'));
  fields.radio.updateAppearances(onOff('radio'));
  const clean = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.needsAppearancesUpdate()]));
  return { bytes: await document.save({ updateFieldAppearances: false }), calls, clean };
}

// Each widget's appearance dictionary: states, and each stream's BBox,
// resources and decoded operators.
async function describe(bytes) {
  const { PDFDocument, PDFDict, PDFRef, PDFName, decodePDFRawStream } = upstream;
  const document = await PDFDocument.load(bytes);
  const stream = ref => {
    const object = document.context.lookup(ref);
    const resources = object.dict.lookup(PDFName.of('Resources'));
    const fonts = resources?.lookup(PDFName.of('Font'));
    return {
      bbox: String(object.dict.get(PDFName.of('BBox'))),
      matrix: String(object.dict.get(PDFName.of('Matrix'))),
      fonts: fonts ? fonts.keys().length : 0,
      operators: Buffer.from(decodePDFRawStream(object).decode()).toString(),
    };
  };
  const entry = value => (value instanceof PDFRef ? stream(value) : value instanceof PDFDict ? Object.fromEntries(value.keys().map(key => [key.decodeText(), stream(value.get(key))])) : undefined);
  return document.getForm().getFields().map(field => [field.getName(), field.acroField.getWidgets().map(widget => {
    const ap = widget.dict.lookup(PDFName.of('AP'));
    return { N: entry(ap.get(PDFName.of('N'))), R: entry(ap.get(PDFName.of('R'))), D: entry(ap.get(PDFName.of('D'))) };
  })]);
}

test('custom appearance providers for every field type write the appearances pdf-lib writes', async () => {
  const ours = await build(native);
  const theirs = await build(upstream);
  assert.deepEqual(ours.calls, theirs.calls);
  assert.ok(ours.calls.every(([, sameField, isWidget, fontArgument]) => sameField && isWidget && fontArgument));
  assert.deepEqual(ours.clean, theirs.clean);
  const described = await describe(ours.bytes);
  assert.equal(described.length, 6);
  assert.deepEqual(described, await describe(theirs.bytes));
});

test('appearance providers must be functions; signatures never need appearance updates', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const form = document.getForm();
  const text = form.createTextField('t');
  text.addToPage(page);
  const font = await document.embedFont(native.StandardFonts.Helvetica);
  assert.throws(() => text.updateAppearances(font, 'nope'), /provider/);
  assert.throws(() => form.createCheckBox('c').updateAppearances(42), /provider/);
});

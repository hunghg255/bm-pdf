'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { provider } = require('./custom-font-provider.cjs');
const name = value => upstream.PDFName.of(value);
const normalize = value => value.replace(/(?<![\w/<>])[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?![\w<>])/gi, token => String(Math.round(Number(token) * 1e8) / 1e8)).replace(/1 0 0 1 0 0 cm\s*/g, '').trim();

function report(document) {
  return document.getForm().getFields().map(field => ({
    name: field.getName(), text: field.getText(), da: normalize(field.acroField.getDefaultAppearance() ?? ''),
    widgets: field.acroField.getWidgets().map(widget => {
      const normal = widget.getAppearances().normal;
      const fonts = normal.dict.lookup(name('Resources')).lookup(name('Font'));
      return {
        rectangle: widget.getRectangle(), flags: widget.getFlags(), da: normalize(widget.getDefaultAppearance() ?? ''),
        bbox: normal.dict.lookup(name('BBox')).toString(), matrix: normal.dict.lookup(name('Matrix')).toString(),
        stream: normalize(Buffer.from(upstream.decodePDFRawStream(normal).decode()).toString()),
        fonts: fonts.keys().map(key => [key.toString(), fonts.lookup(key).lookup(name('Subtype')).toString()]),
      };
    }),
  }));
}

test('text widgets match upstream single, multiline, combed, aligned and rotated appearances', async () => {
  const reports = [];
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const form = document.getForm();
    const page = document.addPage([650, 700]);
    for (let index = 0; index < 12; index++) {
      const field = form.createTextField(`text.${index}`);
      field.setText(index % 3 === 0 ? 'A long line with words to wrap\nnext line' : 'AVATAR office');
      field.setAlignment(index % 3);
      if (index % 3 === 0) field.enableMultiline();
      if (index % 3 === 2) { field.setMaxLength(16); field.enableCombing(); }
      field.addToPage(page, { x: 120 + index % 3 * 210, y: 100 + Math.floor(index / 3) * 155, width: 130, height: 65, borderWidth: index % 3, rotate: implementation.degrees([0, 90, 180, 270, -90, 450][index % 6]), textColor: implementation.cmyk(0.1, 0.3, 0.2, 0.1), backgroundColor: index === 1 ? undefined : implementation.grayscale(0.92), borderColor: index === 1 ? undefined : implementation.rgb(0.1, 0.2, 0.5), hidden: index === 11 });
      if (index >= 6) field.setFontSize(11);
    }
    const bytes = await document.save();
    writeFileSync(`test-output/text-appearance-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    reports.push(report(parsed));
    for (const field of parsed.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
      assert.equal(widget.P().toString(), parsed.getPage(0).ref.toString());
      assert.equal(widget.dict.has(name('AS')), false);
    }
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('all standard fonts and repeated text widget font-size updates match upstream', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const form = document.getForm();
    const page = document.addPage();
    for (const fontName of Object.values(implementation.StandardFonts)) {
      const font = document.embedStandardFont(fontName);
      const field = form.createTextField(fontName);
      field.setText(fontName === 'Symbol' ? '\u03b1\u03b2' : fontName === 'ZapfDingbats' ? '\u2701\u2702' : 'AVATAR office');
      field.addToPage(page, { font, textColor: undefined });
      field.setFontSize(0);
      field.addToPage(page, { font, width: 55, height: 30, textColor: undefined });
      field.updateAppearances(font);
      assert.equal(field.needsAppearancesUpdate(), false);
    }
    reports.push(report(await upstream.PDFDocument.load(await document.save())));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('text widget invalid layout and unsupported encoding leave page and field unchanged', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const field = document.getForm().createTextField('text');
  assert.throws(() => field.setFontSize(12), error => error instanceof native.MissingDAEntryError && error.message === 'No /DA (default appearance) entry found for field: text');
  field.setText('\u{1f4c4}');
  document.getForm().getDefaultFont();
  const before = await document.save({ updateFieldAppearances: false });
  assert.throws(() => field.addToPage(page), /CharacterNotInWinAnsi/);
  assert.deepEqual(await document.save({ updateFieldAppearances: false }), before);
  field.setText('hello');
  assert.throws(() => field.addToPage(page, { rotate: native.degrees(45) }), /InvalidWidgetOptions/);
  field.addToPage(page);
  for (const invalid of [-1, NaN, Infinity, '12']) assert.throws(() => field.setFontSize(invalid));
  field.setText('changed text');
  await document.save();
  assert.equal(field.needsAppearancesUpdate(), false);
});

test('loaded text widgets retain local DA overrides, shared AP references and staged annotation scales', async () => {
  const source = await upstream.PDFDocument.create();
  const field = source.getForm().createTextField('loaded');
  field.setText('short');
  const page = source.addPage([600, 500]);
  field.addToPage(page, { x: 20, y: 40, width: 180, height: 40 });
  field.addToPage(page, { x: 20, y: 180, width: 110, height: 65 });
  const widgets = field.acroField.getWidgets();
  widgets[0].setDefaultAppearance('0.2 g\n/Helvetica 0 Tf');
  widgets[1].setDefaultAppearance('0.1 0.2 0.3 rg\n/Helvetica 8 Tf');
  const shared = source.context.register(source.context.obj({ N: widgets[0].dict.lookup(name('AP')).get(name('N')), D: widgets[0].dict.lookup(name('AP')).get(name('N')), Custom: upstream.PDFNumber.of(42) }));
  for (const widget of widgets) widget.dict.set(name('AP'), shared);
  const fixture = await source.save({ updateFieldAppearances: false });
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(fixture);
    const loaded = document.getForm().getTextField('loaded');
    document.getPage(0).scaleAnnotations(1.25, 0.75);
    loaded.setText('longer text wraps through loaded fields');
    loaded.defaultUpdateAppearances(document.getForm().getDefaultFont());
    loaded.addToPage(document.getPage(0), { x: 300, y: 100, width: 190, height: 60 });
    const parsed = await upstream.PDFDocument.load(await document.save());
    reports.push(report(parsed));
    const current = parsed.getForm().getTextField('loaded').acroField.getWidgets();
    assert.equal(current[0].dict.get(name('AP')).toString(), current[1].dict.get(name('AP')).toString());
    assert.equal(current[0].dict.lookup(name('AP')).get(name('Custom')).asNumber(), 42);
    assert.equal(current[0].dict.lookup(name('AP')).has(name('D')), false);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('text font aliases and multiline whitespace match upstream without relying on facade lifetimes', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const font = document.embedStandardFont(implementation.StandardFonts.Courier, 'Alias /Font');
    const field = document.getForm().createTextField('whitespace');
    field.setText('  leading words  trailing \n\nlongunbreakableword\r\f\v\tend');
    field.enableMultiline();
    field.addToPage(document.addPage(), { font, width: 100, height: 80 });
    field.setFontSize(15);
    field.updateAppearances(font);
    for (let index = 0; index < 100; index++) Buffer.alloc(2000, index);
    reports.push(report(await upstream.PDFDocument.load(await document.save())));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('custom full and subset TTF/CFF fonts remain referenced across text appearance regeneration', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const kind of ['ttf', 'cff']) for (const subset of [false, true]) {
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const { kit, data, record } = provider(kind);
      const document = await implementation.PDFDocument.create();
      document.registerFontkit(kit);
      const font = await document.embedFont(data, { subset });
      const field = document.getForm().createTextField('custom');
      field.setText('office');
      field.addToPage(document.addPage([400, 200]), { font, x: 20, y: 80, width: 330 });
      field.updateAppearances(font);
      await document.save();
      field.setText('office AVATAR');
      document.getForm().updateFieldAppearances(font);
      const bytes = await document.save();
      writeFileSync(`test-output/text-custom-${kind}-${subset}-${label}.pdf`, bytes);
      const parsed = await upstream.PDFDocument.load(bytes);
      reports.push(report(parsed));
      const normal = parsed.getForm().getTextField('custom').acroField.getWidgets()[0].getAppearances().normal;
      const fonts = normal.dict.lookup(name('Resources')).lookup(name('Font'));
      const embedded = fonts.lookup(fonts.keys()[0]);
      const descendant = embedded.lookup(name('DescendantFonts')).lookup(0);
      const descriptor = descendant.lookup(name('FontDescriptor'));
      const program = descriptor.lookup(name(kind === 'cff' ? 'FontFile3' : 'FontFile2'));
      const decoded = Buffer.from(upstream.decodePDFRawStream(program).decode());
      assert.ok(decoded.length > 100);
      if (!subset) assert.deepEqual(decoded, Buffer.from(record.data, 'base64'));
      if (label === 'native') assert.equal(parsed.context.enumerateIndirectObjects().filter(([, value]) => value instanceof upstream.PDFDict && value.get(name('Subtype'))?.toString() === '/Type0').length, 1);
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

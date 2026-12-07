'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { provider } = require('./custom-font-provider.cjs');
const { makePng } = require('./image-fixtures.cjs');
const name = value => upstream.PDFName.of(value);
const normalize = value => value.replace(/(?<![\w/<>])[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?![\w<>])/gi, token => String(Math.round(Number(token) * 1e8) / 1e8)).replace(/1 0 0 1 0 0 cm\s*/g, '').trim();

function report(document) {
  return document.getForm().getFields().map(field => ({
    name: field.getName(), flags: field.acroField.getFlags(), da: normalize(field.acroField.getDefaultAppearance() ?? ''),
    widgets: field.acroField.getWidgets().map(widget => ({
      rectangle: widget.getRectangle(), flags: widget.getFlags(), captions: widget.getAppearanceCharacteristics().getCaptions(),
      da: normalize(widget.getDefaultAppearance() ?? ''),
      appearances: ['normal', 'down'].map(key => {
        const stream = widget.getAppearances()?.[key];
        return stream ? { bbox: stream.dict.lookup(name('BBox')).toString(), stream: normalize(Buffer.from(upstream.decodePDFRawStream(stream).decode()).toString().replace(/\/Image[^\s]*/g, '/Image')) } : undefined;
      }),
    })),
  }));
}

test('push-button caption geometry, normal/down appearances and dirty behavior match upstream', async () => {
  mkdirSync('test-output', { recursive: true });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([650, 700]);
    const form = document.getForm();
    for (const [index, angle] of [0, 90, 180, 270, -90, 450].entries()) {
      const field = form.createButton(`button${index}`);
      field.addToPage('Press here', page, { x: 120 + index % 3 * 210, y: 100 + Math.floor(index / 3) * 200, width: 120, height: 70, borderWidth: index % 3, rotate: implementation.degrees(angle), textColor: implementation.cmyk(0.1, 0.3, 0.2, 0.1), backgroundColor: implementation.grayscale(0.9), borderColor: implementation.rgb(0.1, 0.2, 0.5), hidden: index === 5 });
      if (index >= 3) {
        field.setFontSize(12);
        field.updateAppearances(form.getDefaultFont());
        assert.equal(field.needsAppearancesUpdate(), true);
      } else assert.equal(field.needsAppearancesUpdate(), false);
    }
    form.createButton('defaults').addToPage('Default', page, { x: 30, y: 500 });
    form.createButton('empty').addToPage(undefined, page, { x: 190, y: 500 });
    const bytes = await document.save();
    writeFileSync(`test-output/button-create-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    reports.push(report(parsed));
    for (const field of parsed.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
      assert.equal(widget.dict.has(name('AS')), false);
      assert.equal(widget.P().toString(), parsed.getPage(0).ref.toString());
      widget.dict.set(name('AP'), parsed.context.obj({ N: widget.dict.lookup(name('AP')).get(name('D')) }));
    }
    writeFileSync(`test-output/button-down-${label}.pdf`, await parsed.save({ updateFieldAppearances: false }));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('loaded button captions use independent normal/down layout sizes and local DA precedence', async () => {
  mkdirSync('test-output', { recursive: true });
  const source = await upstream.PDFDocument.create();
  const field = source.getForm().createButton('button');
  const page = source.addPage([550, 450]);
  field.addToPage('Short', page, { x: 30, y: 40, width: 200, height: 65 });
  field.addToPage('Other', page, { x: 300, y: 40, width: 150, height: 65 });
  const widgets = field.acroField.getWidgets();
  widgets[0].getAppearanceCharacteristics().setCaptions({ normal: 'Short', down: 'A much longer caption', rollover: 'rollover caption' });
  widgets[1].getAppearanceCharacteristics().setCaptions({ normal: 'Second caption', down: 'Down' });
  widgets[0].setDefaultAppearance('0.2 g\n/Helvetica 0 Tf');
  widgets[1].setDefaultAppearance('0.1 0.2 0.3 rg\n/Helvetica 10 Tf');
  source.getForm().createButton('empty').acroField.setDefaultAppearance('0 g\n/Helvetica 0 Tf');
  const fixture = await source.save({ updateFieldAppearances: false });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.load(fixture);
    const button = document.getForm().getButton('button');
    const empty = document.getForm().getButton('empty');
    empty.setFontSize(12);
    empty.defaultUpdateAppearances(document.getForm().getDefaultFont());
    assert.equal(empty.needsAppearancesUpdate(), true);
    document.getPage(0).scaleAnnotations(1.1, 0.8);
    button.defaultUpdateAppearances(document.getForm().getDefaultFont());
    button.addToPage('New', document.getPage(0), { x: 30, y: 250, width: 110 });
    const bytes = await document.save();
    assert.equal(empty.needsAppearancesUpdate(), true);
    writeFileSync(`test-output/button-loaded-${label}.pdf`, bytes);
    reports.push(report(await upstream.PDFDocument.load(bytes)));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('button custom full/subset TTF/CFF captions finalize glyphs after appearance generation', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const kind of ['ttf', 'cff']) for (const subset of [false, true]) {
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const { kit, data } = provider(kind);
      const document = await implementation.PDFDocument.create();
      document.registerFontkit(kit);
      const font = await document.embedFont(data, { subset });
      const page = document.addPage([450, 300]);
      const field = document.getForm().createButton('custom');
      field.addToPage('office', page, { font, x: 20, y: 20, width: 350 });
      await document.save();
      field.addToPage('office AVATAR', page, { font, x: 20, y: 150, width: 350 });
      field.updateAppearances(font);
      const bytes = await document.save();
      writeFileSync(`test-output/button-custom-${kind}-${subset}-${label}.pdf`, bytes);
      reports.push(report(await upstream.PDFDocument.load(bytes)));
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

test('invalid push-button insertion and font size edits leave existing widgets unchanged', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const button = document.getForm().createButton('button');
  assert.throws(() => button.setFontSize(12), error => error instanceof native.MissingDAEntryError && error.code === 'MissingDAEntry' && error.message === 'No /DA (default appearance) entry found for field: button');
  button.addToPage('Caption', page);
  const before = await document.save();
  for (const invalid of [() => button.addToPage(null, page), () => button.addToPage('\u03a9', page), () => button.addToPage('Bad', page, { rotate: native.degrees(45) }), () => button.addToPage('Bad', page, { borderWidth: -1 }), () => button.addToPage('Bad', page, { x: '12' }), () => button.addToPage('Bad', page, { borderWidth: null }), () => button.addToPage('Bad', page, { textColor: null }), () => button.setFontSize(-1), () => button.setFontSize(NaN)]) {
    assert.throws(invalid);
    assert.deepEqual(await document.save(), before);
  }
});

test('button and text image appearances match alignment, rotation, alpha and dirty cleanup upstream', async () => {
  mkdirSync('test-output', { recursive: true });
  const input = makePng({ width: 2, height: 1, color: 6, depth: 8, pixel: horizontal => horizontal ? [0, 80, 255, 255] : [255, 0, 0, 128] });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([650, 700]);
    const image = await document.embedPng(input);
    const form = document.getForm();
    const before = [];
    for (const [index, angle] of [0, 90, 180, 270, -90, 450].entries()) {
      const button = form.createButton(`button${index}`);
      button.addToPage('Image', page, { x: 110 + index % 3 * 210, y: 110 + Math.floor(index / 3) * 230, width: 110, height: 140, borderWidth: index % 3, rotate: implementation.degrees(angle) });
      button.setFontSize(10);
      button.setImage(image, index % 3);
      assert.equal(button.needsAppearancesUpdate(), false);
      before.push(button.getName());
    }
    for (let alignment = 0; alignment < 3; alignment++) {
      const field = form.createTextField(`text${alignment}`);
      field.setText('stored text');
      field.setAlignment(alignment);
      field.addToPage(page, { x: 30 + alignment * 210, y: 560, width: 190, height: 80 });
      field.setImage(image);
      assert.equal(field.needsAppearancesUpdate(), false);
      before.push(field.getName());
    }
    const bytes = await document.save();
    writeFileSync(`test-output/button-image-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    for (let alignment = 0; alignment < 3; alignment++) assert.equal(parsed.getForm().getTextField(`text${alignment}`).getText(), 'stored text');
    for (const field of parsed.getForm().getFields()) {
      const normal = field.acroField.getWidgets()[0].getAppearances().normal;
      const xobjects = normal.dict.lookup(name('Resources')).lookup(name('XObject'));
      const embedded = xobjects.lookup(xobjects.keys()[0]);
      assert.equal(embedded.dict.lookup(name('Width')).asNumber(), 2);
      assert.ok(embedded.dict.lookup(name('SMask')));
    }
    reports.push(report(parsed));
    assert.deepEqual(before, reports.at(-1).map(field => field.name));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('button regeneration preserves shared indirect AP dictionaries and unknown keys', async () => {
  const source = await upstream.PDFDocument.create();
  const field = source.getForm().createButton('button');
  const page = source.addPage();
  field.addToPage('First', page);
  field.addToPage('Second', page, { x: 150, width: 200 });
  const widgets = field.acroField.getWidgets();
  const appearances = widgets[0].dict.lookup(name('AP'));
  appearances.set(name('Custom'), upstream.PDFNumber.of(42));
  const shared = source.context.register(appearances);
  for (const widget of widgets) widget.dict.set(name('AP'), shared);
  const fixture = await source.save({ updateFieldAppearances: false });
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(fixture);
    document.getForm().getButton('button').updateAppearances(document.getForm().getDefaultFont());
    const parsed = await upstream.PDFDocument.load(await document.save());
    reports.push(report(parsed));
    for (const widget of parsed.getForm().getButton('button').acroField.getWidgets()) {
      assert.equal(widget.dict.get(name('AP')).toString(), shared.toString());
      assert.equal(widget.dict.lookup(name('AP')).lookup(name('Custom')).asNumber(), 42);
    }
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('all standard-font button captions and aliases match upstream', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage();
    for (const fontName of Object.values(implementation.StandardFonts)) {
      const font = document.embedStandardFont(fontName, 'Alias /' + fontName);
      const field = document.getForm().createButton(fontName);
      field.addToPage(fontName === 'Symbol' ? '\u03b1\u03b2' : fontName === 'ZapfDingbats' ? '\u2701\u2702' : 'AVATAR office', page, { font });
      field.updateAppearances(font);
    }
    reports.push(report(await upstream.PDFDocument.load(await document.save())));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('loaded and copied button JPEG image appearances retain bytes and stable references', async () => {
  mkdirSync('test-output', { recursive: true });
  const input = Buffer.from(readFileSync('test/fixtures/rgb.jpg.b64', 'utf8'), 'base64');
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const source = await implementation.PDFDocument.create();
    const field = source.getForm().createButton('photo');
    field.addToPage('Photo', source.addPage([300, 200]), { x: 20, y: 40, width: 240, height: 120 });
    const document = await implementation.PDFDocument.load(await source.save());
    const image = await document.embedJpg(Uint8Array.from(input));
    document.getForm().getButton('photo').setImage(image);
    const bytes = await document.save();
    writeFileSync(`test-output/button-jpeg-${label}.pdf`, bytes);
    const destination = await implementation.PDFDocument.create();
    destination.addPage((await destination.copyPages(document, [0]))[0]);
    for (const output of [bytes, await destination.save()]) {
      const parsed = await upstream.PDFDocument.load(output);
      const widget = parsed.getPage(0).node.Annots().lookup(0);
      const xobjects = widget.lookup(name('AP')).lookup(name('N')).dict.lookup(name('Resources')).lookup(name('XObject'));
      const embedded = xobjects.lookup(xobjects.keys()[0]);
      assert.deepEqual(Buffer.from(embedded.getContents()), input);
      assert.equal(embedded.dict.lookup(name('Filter')).toString(), '/DCTDecode');
    }
    if (label === 'native') {
      const before = await document.save();
      const foreign = await native.PDFDocument.create();
      const foreignImage = await foreign.embedJpg(Uint8Array.from(input));
      assert.throws(() => document.getForm().getButton('photo').setImage(foreignImage), /another document/);
      assert.deepEqual(await document.save(), before);
    }
  }
});

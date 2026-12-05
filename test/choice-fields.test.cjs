'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { provider } = require('./custom-font-provider.cjs');
const name = value => upstream.PDFName.of(value);
const normalize = value => value.replace(/(?<![\w/<>])[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?![\w<>])/gi, token => String(Math.round(Number(token) * 1e8) / 1e8)).replace(/1 0 0 1 0 0 cm\s*/g, '').trim();

function report(document, visual = false) {
  return document.getForm().getFields().map(field => ({
    name: field.getName(), type: field.constructor.name, options: field.getOptions(), selected: field.getSelected(),
    flags: field.acroField.getFlags(), indices: field.acroField.dict.lookup(name('I'))?.toString(),
    da: normalize(field.acroField.getDefaultAppearance() ?? ''),
    widgets: visual ? field.acroField.getWidgets().map(widget => {
      const normal = widget.getAppearances().normal;
      return {
        rectangle: widget.getRectangle(), flags: widget.getFlags(), da: normalize(widget.getDefaultAppearance() ?? ''),
        bbox: normal.dict.lookup(name('BBox')).toString(),
        stream: normalize(Buffer.from(upstream.decodePDFRawStream(normal).decode()).toString()),
      };
    }) : [],
  }));
}

test('choice option mutations, selection merging, duplicate values and flags match upstream', async () => {
  for (const method of ['createDropdown', 'createOptionList']) {
    const traces = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.create();
      const field = document.getForm()[method]('choices');
      const trace = [];
      const record = async () => {
        trace.push([field.needsAppearancesUpdate(), report(await upstream.PDFDocument.load(await document.save({ updateFieldAppearances: false })))]);
      };
      field.setOptions(Array.from({ length: 14 }, (_, index) => `value${index}`));
      await record();
      field.addOptions(['Unicode \u03a9\u{1f4c4}', 'duplicate', 'duplicate']);
      await record();
      field.select(['value12', 'value2', 'value1', 'value2']);
      await record();
      field.select('value10', true);
      await record();
      field.enableSorting(); field.enableSelectOnClick(); field.disableMultiselect();
      await record();
      field.select('Unicode \u03a9\u{1f4c4}');
      await record();
      field.disableSorting(); field.disableSelectOnClick(); field.enableMultiselect();
      field.clear();
      await record();
      field.setOptions(['replacement']);
      field.addOptions('last');
      field.select('replacement', true);
      await record();
      trace.push([field.isSorted(), field.isMultiselect(), field.isSelectOnClick()]);
      if (method === 'createDropdown') {
        field.select('custom value');
        trace.push(field.isEditable());
        field.disableEditing(); field.enableEditing(); field.disableSpellChecking();
        trace.push(field.isSpellChecked());
        field.enableSpellChecking();
        await record();
      }
      traces.push(trace);
    }
    assert.deepEqual(traces[1], traces[0], method);
  }
});

test('loaded choice export/display pairs and non-array Opt remain intact when appending', async () => {
  for (const singleton of [false, true]) {
    const source = await upstream.PDFDocument.create();
    const field = source.getForm().createDropdown('loaded');
    field.acroField.dict.set(name('Opt'), singleton ? upstream.PDFString.of('single') : source.context.obj([
      [upstream.PDFString.of('export'), upstream.PDFHexString.fromText('Display')],
      [upstream.PDFHexString.fromText('one item')], upstream.PDFString.of('plain'),
    ]));
    const fixture = await source.save({ updateFieldAppearances: false });
    const reports = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(fixture);
      const loaded = document.getForm().getDropdown('loaded');
      loaded.addOptions(['additional', '\u03a9']);
      loaded.select(singleton ? 'single' : 'Display');
      const parsed = await upstream.PDFDocument.load(await document.save({ updateFieldAppearances: false }));
      reports.push([report(parsed), parsed.getForm().getDropdown('loaded').acroField.getOptions().map(option => [option.value.decodeText(), option.display.decodeText()])]);
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

test('invalid list selections and option argument types are transactional', async () => {
  const document = await native.PDFDocument.create();
  const field = document.getForm().createOptionList('list');
  field.setOptions(['one', 'two']);
  field.select('one');
  const before = await document.save({ updateFieldAppearances: false });
  for (const invalid of [() => field.select('missing'), () => field.select(['two', 'missing']), () => field.select(['one'], 1), () => field.setOptions('one'), () => field.setOptions([null]), () => field.addOptions(5), () => field.select([undefined])]) {
    assert.throws(invalid);
    assert.deepEqual(await document.save({ updateFieldAppearances: false }), before);
  }
  field.setOptions(['\u03a9']);
  document.getForm().getDefaultFont();
  const unicode = await document.save({ updateFieldAppearances: false });
  assert.throws(() => field.addToPage(document.getPage(0)), /CharacterNotInWinAnsi/);
  assert.deepEqual(await document.save({ updateFieldAppearances: false }), unicode);
  const foreign = await native.PDFDocument.create();
  assert.throws(() => field.addToPage(foreign.addPage()), /another document/);
});

test('loaded choice widgets repair missing appearances after scaling and keep local DA overrides', async () => {
  mkdirSync('test-output', { recursive: true });
  const source = await upstream.PDFDocument.create();
  const sourcePage = source.addPage([600, 500]);
  for (const method of ['createDropdown', 'createOptionList']) {
    const field = source.getForm()[method](method);
    field.setOptions(['one', 'two', 'three']);
    field.select('one');
    field.addToPage(sourcePage, { x: 30, y: method === 'createDropdown' ? 30 : 160 });
    field.addToPage(sourcePage, { x: 300, y: method === 'createDropdown' ? 30 : 160 });
    const widgets = field.acroField.getWidgets();
    widgets[0].setDefaultAppearance('0.2 g\n/Helvetica 0 Tf');
    widgets[1].setDefaultAppearance('0.1 0.2 0.3 rg\n/Helvetica 9 Tf');
    widgets[0].dict.delete(name('AP'));
  }
  const fixture = await source.save({ updateFieldAppearances: false });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.load(fixture);
    const form = document.getForm();
    document.getPage(0).scaleAnnotations(1.1, 0.8);
    form.getDropdown('createDropdown').select('custom editable value');
    form.getOptionList('createOptionList').select(['two', 'three']);
    form.updateFieldAppearances();
    form.getDropdown('createDropdown').addToPage(document.getPage(0), { x: 30, y: 350, width: 140 });
    const bytes = await document.save();
    writeFileSync(`test-output/choice-loaded-${label}.pdf`, bytes);
    reports.push(report(await upstream.PDFDocument.load(bytes), true));
    assert.equal(form.getDropdown('createDropdown').needsAppearancesUpdate(), false);
    assert.equal(form.getOptionList('createOptionList').needsAppearancesUpdate(), false);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('dropdown and option-list appearance geometry, sorted highlights and wrapping match upstream', async () => {
  const reports = [];
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([650, 700]);
    const form = document.getForm();
    for (let index = 0; index < 12; index++) {
      const field = index % 2 ? form.createDropdown(`choice${index}`) : form.createOptionList(`choice${index}`);
      field.setOptions(['zebra', 'apple', 'two words wrap over lines', 'banana', 'apple']);
      field.select(index % 2 ? ['banana', 'apple'] : ['apple', 'zebra']);
      if (index % 3 === 0) field.enableSorting();
      field.addToPage(page, { x: 120 + index % 3 * 210, y: 110 + Math.floor(index / 3) * 150, width: 120, height: 85, borderWidth: index % 3, rotate: implementation.degrees([0, 90, 180, 270, -90, 450][index % 6]), textColor: implementation.cmyk(0.1, 0.3, 0.2, 0.1), backgroundColor: index === 1 ? undefined : implementation.grayscale(0.9), borderColor: index === 1 ? undefined : implementation.rgb(0.1, 0.2, 0.5), hidden: index === 11 });
      if (index >= 6) field.setFontSize(12);
    }
    const bytes = await document.save();
    writeFileSync(`test-output/choice-appearance-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    reports.push(report(parsed, true));
    for (const field of parsed.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
      assert.equal(widget.dict.has(name('AS')), false);
      assert.equal(widget.P().toString(), parsed.getPage(0).ref.toString());
    }
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('choice appearances support full/subset TTF/CFF provider fonts and final glyph flushing', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const kind of ['ttf', 'cff']) for (const subset of [false, true]) {
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const { kit, data } = provider(kind);
      const document = await implementation.PDFDocument.create();
      document.registerFontkit(kit);
      const font = await document.embedFont(data, { subset });
      const page = document.addPage([450, 300]);
      const form = document.getForm();
      const dropdown = form.createDropdown('dropdown');
      dropdown.setOptions(['office', 'office AVATAR']);
      dropdown.select('office');
      dropdown.addToPage(page, { font, x: 20, y: 30 });
      const list = form.createOptionList('list');
      list.setOptions(['office', 'office AVATAR']);
      list.select('office');
      list.addToPage(page, { font, x: 20, y: 140 });
      form.updateFieldAppearances(font);
      const bytes = await document.save();
      writeFileSync(`test-output/choice-custom-${kind}-${subset}-${label}.pdf`, bytes);
      reports.push(report(await upstream.PDFDocument.load(bytes), true));
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

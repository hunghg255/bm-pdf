'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const name = value => upstream.PDFName.of(value);
const normalize = value => value.replace(/(?<![\w/<>])[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?![\w<>])/gi, token => String(Math.round(Number(token) * 1e8) / 1e8)).replace(/1 0 0 1 0 0 cm\s*/g, '').trim();

function report(document) {
  return document.getForm().getFields().map(field => ({
    name: field.getName(), options: field.getOptions(), selected: field.getSelected(),
    flags: field.acroField.getFlags(), value: field.acroField.getValue().toString(),
    da: normalize(field.acroField.getDefaultAppearance() ?? ''),
    widgets: field.acroField.getWidgets().map(widget => ({
      rectangle: widget.getRectangle(), state: widget.getAppearanceState()?.toString(), flags: widget.getFlags(),
      da: normalize(widget.getDefaultAppearance() ?? ''),
      appearances: ['normal', 'down'].map(key => {
        const dictionary = widget.getAppearances()?.[key];
        return dictionary?.keys().map(state => {
          const stream = dictionary.lookup(state);
          return [state.toString(), stream.dict.lookup(name('BBox')).toString(), normalize(Buffer.from(upstream.decodePDFRawStream(stream).decode()).toString())];
        });
      }),
    })),
  }));
}

test('radio selection, Unicode exports, duplicate options and toggle/unison flags match upstream', async () => {
  for (const unison of [false, true]) {
    const traces = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.create();
      const field = document.getForm().createRadioGroup('radio');
      const page = document.addPage();
      if (unison) field.disableMutualExclusion();
      const trace = [];
      const record = async () => trace.push([field.needsAppearancesUpdate(), field.isOffToggleable(), field.isMutuallyExclusive(), report(await upstream.PDFDocument.load(await document.save()))]);
      for (const option of ['same', 'same', 'same', '\u03a9\u{1f4c4}', '']) field.addOptionToPage(option, page);
      await record();
      field.select('same');
      await record();
      field.select('\u03a9\u{1f4c4}');
      field.disableOffToggling();
      await record();
      field.enableOffToggling();
      field.enableMutualExclusion();
      field.select('');
      await record();
      field.clear();
      await record();
      traces.push(trace);
    }
    assert.deepEqual(traces[1], traces[0]);
  }
});

test('radio circles, normal/down states, colors, rectangular bounds and rotation match upstream', async () => {
  mkdirSync('test-output', { recursive: true });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([600, 600]);
    const form = document.getForm();
    for (const [index, angle] of [0, 90, 180, 270, -90, 450].entries()) {
      const field = form.createRadioGroup(`radio${index}`);
      const options = { x: 90 + index % 3 * 200, y: 100 + Math.floor(index / 3) * 180, width: 40, height: 65, borderWidth: index % 3, rotate: implementation.degrees(angle), textColor: implementation.cmyk(0.1, 0.6, 0.2, 0.1), backgroundColor: implementation.grayscale(0.9), borderColor: implementation.rgb(0.1, 0.2, 0.5), hidden: index === 5 };
      field.addOptionToPage('selected', page, options);
      field.addOptionToPage('off', page, { ...options, y: options.y + 75 });
      field.select('selected');
      field.updateAppearances();
    }
    const defaults = form.createRadioGroup('defaults');
    defaults.addOptionToPage('default', page, { x: 80, y: 470, borderWidth: undefined, textColor: undefined, backgroundColor: undefined, borderColor: undefined });
    defaults.select('default');
    const bytes = await document.save();
    writeFileSync(`test-output/radio-create-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    reports.push(report(parsed));
    for (const field of parsed.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
      assert.equal(widget.P().toString(), parsed.getPage(0).ref.toString());
      widget.dict.set(name('AP'), parsed.context.obj({ N: widget.getAppearances().down }));
    }
    writeFileSync(`test-output/radio-down-${label}.pdf`, await parsed.save({ updateFieldAppearances: false }));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('radio mutations validate ownership and options without committing invalid changes', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const field = document.getForm().createRadioGroup('radio');
  assert.throws(() => field.select('missing'), /InvalidRadioValue/);
  field.clear();
  field.addOptionToPage('one', page);
  field.select('one');
  const before = await document.save();
  const foreign = await native.PDFDocument.create();
  for (const invalid of [() => field.select('missing'), () => field.select(null), () => field.addOptionToPage(1, page), () => field.addOptionToPage('two', foreign.addPage()), () => field.addOptionToPage('two', page, { rotate: native.degrees(45) }), () => field.addOptionToPage('two', page, { borderWidth: -1 }), () => field.addOptionToPage('two', page, { backgroundColor: null }), () => field.addOptionToPage('two', page, { borderWidth: null })]) {
    assert.throws(invalid);
    assert.deepEqual(await document.save(), before);
    assert.deepEqual(field.getOptions(), ['one']);
    assert.equal(field.getSelected(), 'one');
  }
});

test('loaded radios without Opt preserve named states and repair only widgets with an on value', async () => {
  const source = await upstream.PDFDocument.create();
  const field = source.getForm().createRadioGroup('radio');
  const page = source.addPage();
  for (const option of ['first', 'second', 'missing']) field.addOptionToPage(option, page);
  const widgets = field.acroField.getWidgets();
  for (const [index, widget] of widgets.entries()) {
    const appearances = widget.getAppearances();
    const original = widget.getOnValue();
    for (const states of [appearances.normal, appearances.down]) {
      const stream = states.get(original);
      states.delete(original);
      if (index < 2) states.set(name(index ? 'Second' : 'Caf\u00e9'), stream);
    }
  }
  field.acroField.dict.delete(name('Opt'));
  widgets[0].setDefaultAppearance('0.1 0.2 0.3 rg');
  const fixture = await source.save({ updateFieldAppearances: false });
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(fixture);
    const loaded = document.getForm().getRadioGroup('radio');
    assert.deepEqual(loaded.getOptions(), ['Caf\u00e9', 'Second']);
    loaded.select('Second');
    loaded.updateAppearances();
    document.getPage(0).scaleAnnotations(1.25, 0.75);
    loaded.addOptionToPage('new', document.getPage(0));
    reports.push(report(await upstream.PDFDocument.load(await document.save())));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('radio regeneration preserves shared indirect AP and skips widgets with no on-state map', async () => {
  const source = await upstream.PDFDocument.create();
  const field = source.getForm().createRadioGroup('radio');
  const page = source.addPage();
  for (const option of ['one', 'two', 'missing']) field.addOptionToPage(option, page);
  const widgets = field.acroField.getWidgets();
  const appearance = widgets[0].dict.lookup(name('AP'));
  appearance.lookup(name('N')).delete(name('Off'));
  appearance.set(name('Custom'), upstream.PDFNumber.of(42));
  const shared = source.context.register(appearance);
  widgets[0].dict.set(name('AP'), shared);
  widgets[1].dict.set(name('AP'), shared);
  widgets[2].dict.delete(name('AP'));
  const fixture = await source.save({ updateFieldAppearances: false });
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(fixture);
    const loaded = document.getForm().getRadioGroup('radio');
    assert.equal(loaded.needsAppearancesUpdate(), true);
    loaded.updateAppearances();
    const parsed = await upstream.PDFDocument.load(await document.save());
    reports.push(report(parsed));
    const current = parsed.getForm().getRadioGroup('radio').acroField.getWidgets();
    assert.equal(current[0].dict.get(name('AP')).toString(), shared.toString());
    assert.equal(current[1].dict.get(name('AP')).toString(), shared.toString());
    assert.equal(current[0].dict.lookup(name('AP')).lookup(name('Custom')).asNumber(), 42);
    assert.equal(current[0].getAppearances().normal.has(name('Off')), true);
    assert.equal(current[2].dict.has(name('AP')), false);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('merged radio expansion keeps existing widgets and normalizes exports without cyclic Kids', async () => {
  mkdirSync('test-output', { recursive: true });
  const source = await upstream.PDFDocument.create();
  const page = source.addPage([350, 350]);
  const field = source.getForm().createRadioGroup('merged');
  field.addOptionToPage('old', page, { x: 30, y: 30, width: 25, height: 35 });
  const widget = field.acroField.getWidgets()[0];
  for (const [key, value] of widget.dict.entries()) if (key !== name('Parent')) field.acroField.dict.set(key, value);
  field.acroField.dict.delete(name('Kids'));
  page.node.Annots().set(0, field.ref);
  const document = await native.PDFDocument.load(await source.save({ updateFieldAppearances: false }));
  const loaded = document.getForm().getRadioGroup('merged');
  loaded.addOptionToPage('new', document.getPage(0), { x: 130, y: 130, width: 30, height: 40 });
  loaded.select('new');
  loaded.updateAppearances();
  const bytes = await document.save();
  writeFileSync('test-output/radio-expanded-native.pdf', bytes);
  const parsed = await upstream.PDFDocument.load(bytes);
  assert.equal(parsed.getPage(0).node.Annots().size(), 2);
  const expanded = parsed.getForm().getRadioGroup('merged');
  assert.deepEqual(expanded.getOptions(), ['old', 'new']);
  assert.equal(expanded.getSelected(), 'new');
  assert.ok(expanded.acroField.getWidgets().every(widget => widget.dict.get(name('Parent')).toString() === expanded.ref.toString()));
  const expected = await upstream.PDFDocument.create();
  const expectedPage = expected.addPage([350, 350]);
  const expectedField = expected.getForm().createRadioGroup('merged');
  expectedField.addOptionToPage('old', expectedPage, { x: 30, y: 30, width: 25, height: 35 });
  expectedField.addOptionToPage('new', expectedPage, { x: 130, y: 130, width: 30, height: 40 });
  expectedField.select('new');
  expectedField.updateAppearances();
  const expectedBytes = await expected.save();
  writeFileSync('test-output/radio-expanded-upstream.pdf', expectedBytes);
  assert.deepEqual(report(parsed), report(await upstream.PDFDocument.load(expectedBytes)));
});

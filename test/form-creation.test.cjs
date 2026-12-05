'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const name = value => upstream.PDFName.of(value);

function widgetReport(document, fieldName) {
  const field = document.getForm().getCheckBox(fieldName);
  return {
    checked: field.isChecked(), da: field.acroField.getDefaultAppearance(),
    widgets: field.acroField.getWidgets().map(widget => ({
      rectangle: widget.getRectangle(), rotation: widget.getAppearanceCharacteristics().getRotation(),
      border: widget.getAppearanceCharacteristics().getBorderColor(), background: widget.getAppearanceCharacteristics().getBackgroundColor(),
      width: widget.getBorderStyle().getWidth(), flags: widget.getFlags(), state: widget.getAppearanceState()?.toString(),
      normal: widget.getAppearances().normal.keys().map(key => key.toString()), down: widget.getAppearances().down.keys().map(key => key.toString()),
    })),
  };
}

test('native field creation builds all public field types and shared Unicode name hierarchies', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const form = document.getForm();
    const methods = ['createTextField', 'createCheckBox', 'createRadioGroup', 'createDropdown', 'createOptionList', 'createButton'];
    for (const [index, method] of methods.entries()) form[method](`person.tên.${index}`);
    form.createTextField('person.other').setText('Unicode 📄');
    const parsed = await upstream.PDFDocument.load(await document.save());
    reports.push(parsed.getForm().getFields().map(field => [field.getName(), field.constructor.name, field.acroField.getFlags()]));
    assert.equal(parsed.getForm().getTextField('person.other').getText(), 'Unicode 📄');
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('duplicate, prefix and malformed field names fail without committing partial parent trees', async () => {
  const document = await native.PDFDocument.create();
  const form = document.getForm();
  form.createTextField('root.value');
  for (const invalid of ['', '.name', 'name.', 'a..b', 'root.value', 'root', 'root.value.child']) {
    const before = await document.save();
    assert.throws(() => form.createCheckBox(invalid));
    assert.deepEqual(await document.save(), before, invalid);
  }
  assert.equal(form.getFields().length, 1);
  form.createCheckBox('root.sibling');
  assert.equal(form.getFields().length, 2);
});

test('new checkbox widget geometry, color spaces, flags and appearance maps match upstream', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const form = document.getForm();
    const page = document.addPage([500, 500]);
    const field = form.createCheckBox('box');
    for (const [index, rotate] of [0, 90, 180, 270, -90, 450].entries()) {
      field.addToPage(page, { x: 80 + index * 50, y: 100, width: 25, height: 35, borderWidth: 2, rotate: implementation.degrees(rotate), textColor: implementation.cmyk(0.1, 0.2, 0.3, 0.4), backgroundColor: implementation.grayscale(0.9), borderColor: implementation.rgb(0.1, 0.2, 0.4), hidden: index === 5 });
    }
    field.addToPage(page, { x: 100, y: 200, width: 30, height: 30, borderWidth: 0, backgroundColor: undefined, borderColor: undefined, textColor: undefined });
    field.addToPage(page, { x: 200, y: 200, width: 30, height: 30, borderWidth: undefined, font: await document.embedFont(implementation.StandardFonts.Courier) });
    field.check();
    assert.equal(field.needsAppearancesUpdate(), false);
    const parsed = await upstream.PDFDocument.load(await document.save());
    reports.push(widgetReport(parsed, 'box'));
    assert.equal(parsed.getPage(0).node.Annots().size(), 8);
    for (const widget of parsed.getForm().getCheckBox('box').acroField.getWidgets()) assert.equal(widget.P().toString(), parsed.getPage(0).ref.toString());
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('checkbox appearance render fixtures include colors, rotations, down states and regeneration', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([500, 500]);
    const form = document.getForm();
    for (const [index, angle] of [0, 90, 180, 270, -90, 450].entries()) {
      const field = form.createCheckBox(`boxes.${index}`);
      field.addToPage(page, { x: 80 + index % 3 * 160, y: 100 + Math.floor(index / 3) * 140, width: 35, height: 50, borderWidth: index % 3, rotate: implementation.degrees(angle), textColor: implementation.cmyk(0.1, 0.7, 0.2, 0.1), backgroundColor: implementation.rgb(0.8, 0.9, 1), borderColor: implementation.grayscale(0.3) });
      field.check();
      field.updateAppearances();
    }
    const transparent = form.createCheckBox('transparent');
    transparent.addToPage(page, { x: 70, y: 350, width: 30, height: 30, borderWidth: 0, backgroundColor: undefined });
    transparent.check();
    writeFileSync(`test-output/checkbox-create-${label}.pdf`, await document.save());
    const parsed = await upstream.PDFDocument.load(await document.save());
    for (const field of parsed.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
      const appearances = widget.getAppearances();
      widget.dict.set(name('AP'), parsed.context.obj({ N: appearances.down }));
    }
    writeFileSync(`test-output/checkbox-down-${label}.pdf`, await parsed.save({ updateFieldAppearances: false }));
  }
});

test('invalid widget changes are atomic and enforce page ownership', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const field = document.getForm().createCheckBox('box');
  const before = await document.save();
  for (const options of [{ rotate: native.degrees(45) }, { width: NaN }, { borderWidth: -1 }, { textColor: { type: 'RGB', red: 2, green: 0, blue: 0 } }, { hidden: 1 }, { unsupported: 1 }]) assert.throws(() => field.addToPage(page, options));
  assert.throws(() => field.addToPage(null, {}));
  const foreign = await native.PDFDocument.create();
  assert.throws(() => field.addToPage(foreign.addPage()));
  assert.deepEqual(await document.save(), before);
});

test('annotation scales are committed before later widget creation and appearance regeneration', async () => {
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([400, 400]);
    const field = document.getForm().createCheckBox('box');
    field.addToPage(page, { x: 20, y: 20, width: 20, height: 20 });
    page.scaleAnnotations(2, 2);
    field.addToPage(page, { x: 100, y: 100, width: 30, height: 30 });
    field.check();
    page.scaleAnnotations(1.5, 1.5);
    field.updateAppearances();
    const bytes = await document.save();
    writeFileSync(`test-output/checkbox-scaled-${label}.pdf`, bytes);
    reports.push(widgetReport(await upstream.PDFDocument.load(bytes), 'box'));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('loaded merged checkbox widgets expand without self-referential Kids or lost page annotations', async () => {
  const source = await upstream.PDFDocument.create();
  const page = source.addPage([300, 300]);
  const field = source.getForm().createCheckBox('merged');
  field.addToPage(page, { x: 30, y: 30, width: 25, height: 25 });
  const widget = field.acroField.getWidgets()[0];
  for (const [key, value] of widget.dict.entries()) if (key !== name('Parent')) field.acroField.dict.set(key, value);
  field.acroField.dict.delete(name('Kids'));
  page.node.Annots().set(0, field.ref);
  const document = await native.PDFDocument.load(await source.save({ updateFieldAppearances: false }));
  const checkbox = document.getForm().getCheckBox('merged');
  checkbox.addToPage(document.getPage(0), { x: 100, y: 100, width: 30, height: 30 });
  checkbox.check();
  checkbox.updateAppearances();
  const bytes = await document.save();
  writeFileSync('test-output/checkbox-expanded-native.pdf', bytes);
  const parsed = await upstream.PDFDocument.load(bytes);
  const expanded = parsed.getForm().getCheckBox('merged');
  assert.equal(expanded.acroField.getWidgets().length, 2);
  assert.equal(expanded.isChecked(), true);
  assert.equal(parsed.getPage(0).node.Annots().size(), 2);
  assert.ok(expanded.acroField.Kids().asArray().every(reference => reference.toString() !== expanded.ref.toString()));
  const expected = await upstream.PDFDocument.create();
  const expectedPage = expected.addPage([300, 300]);
  const expectedField = expected.getForm().createCheckBox('merged');
  expectedField.addToPage(expectedPage, { x: 30, y: 30, width: 25, height: 25 });
  expectedField.addToPage(expectedPage, { x: 100, y: 100, width: 30, height: 30 });
  expectedField.check();
  expectedField.updateAppearances();
  writeFileSync('test-output/checkbox-expanded-upstream.pdf', await expected.save());
  field.addToPage(page, { x: 100, y: 100, width: 30, height: 30 });
  assert.throws(() => source.getForm().getFields(), /Maximum call stack/);
});

test('loaded checkbox regeneration preserves custom on-state names and repairs missing appearances', async () => {
  const source = await upstream.PDFDocument.create();
  const page = source.addPage([200, 200]);
  const checkbox = source.getForm().createCheckBox('repair');
  checkbox.addToPage(page, { x: 30, y: 30, width: 25, height: 25 });
  const widget = checkbox.acroField.getWidgets()[0];
  const normal = widget.getAppearances().normal;
  normal.set(name('Approved'), normal.get(name('Yes')));
  normal.delete(name('Yes'));
  checkbox.acroField.dict.set(name('V'), name('Approved'));
  widget.setAppearanceState(name('Approved'));
  const bytes = await source.save({ updateFieldAppearances: false });
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(bytes);
    const field = document.getForm().getCheckBox('repair');
    field.updateAppearances();
    const parsed = await upstream.PDFDocument.load(await document.save());
    assert.ok(parsed.getForm().getCheckBox('repair').acroField.getWidgets()[0].getAppearances().normal.has(name('Approved')));
  }
  widget.dict.delete(name('AP'));
  widget.setAppearanceState(name('Off'));
  const missing = await native.PDFDocument.load(await source.save({ updateFieldAppearances: false }));
  assert.equal(missing.getForm().getCheckBox('repair').needsAppearancesUpdate(), true);
  const repaired = await upstream.PDFDocument.load(await missing.save());
  assert.ok(repaired.getForm().getCheckBox('repair').acroField.getWidgets()[0].getAppearances().normal.has(name('Yes')));
});

test('checking before adding a widget retains upstream value and initial Off appearance', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage();
    const field = document.getForm().createCheckBox('before');
    field.check();
    assert.equal(field.isChecked(), false);
    field.addToPage(page);
    const parsed = await upstream.PDFDocument.load(await document.save());
    reports.push(widgetReport(parsed, 'before'));
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.equal(reports[1].checked, true);
  assert.equal(reports[1].widgets[0].state, '/Off');
});

test('checkbox regeneration retains shared indirect AP dictionaries', async () => {
  const source = await upstream.PDFDocument.create();
  const page = source.addPage();
  const first = source.getForm().createCheckBox('first');
  const second = source.getForm().createCheckBox('second');
  first.addToPage(page, { x: 30, y: 30 });
  second.addToPage(page, { x: 100, y: 100 });
  const shared = source.context.register(first.acroField.getWidgets()[0].dict.lookup(name('AP')));
  for (const field of [first, second]) field.acroField.getWidgets()[0].dict.set(name('AP'), shared);
  const bytes = await source.save({ updateFieldAppearances: false });
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(bytes);
    document.getForm().getCheckBox('first').updateAppearances();
    const parsed = await upstream.PDFDocument.load(await document.save());
    const appearances = ['first', 'second'].map(field => parsed.getForm().getCheckBox(field).acroField.getWidgets()[0].dict.get(name('AP')));
    assert.ok(appearances.every(value => value instanceof upstream.PDFRef));
    assert.equal(appearances[0].toString(), shared.toString());
    assert.equal(appearances[0], appearances[1]);
  }
});

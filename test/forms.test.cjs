'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');

const name = value => upstream.PDFName.of(value);
const saveOptions = { updateFieldAppearances: false };

async function fixture(useObjectStreams = true) {
  const document = await upstream.PDFDocument.create();
  const pages = [document.addPage([400, 400]), document.addPage([400, 400])];
  const form = document.getForm();
  const text = form.createTextField('person.name');
  text.setText('Alice');
  text.setMaxLength(20);
  text.addToPage(pages[0], { x: 30, y: 280, width: 160, height: 35 });
  const parent = text.acroField.getParent();
  parent.dict.set(name('FT'), name('Tx'));
  parent.dict.set(name('Ff'), upstream.PDFNumber.of(3));
  text.acroField.dict.delete(name('FT'));
  text.acroField.dict.delete(name('Ff'));
  const box = form.createCheckBox('approval');
  box.addToPage(pages[0], { x: 30, y: 220, width: 25, height: 25 });
  box.addToPage(pages[1], { x: 30, y: 220, width: 25, height: 25 });
  for (const [index, widget] of box.acroField.getWidgets().entries()) {
    const normal = widget.getAppearances().normal;
    normal.set(name(index ? 'Other' : 'Approved'), normal.get(name('Yes')));
    normal.delete(name('Yes'));
  }
  const radio = form.createRadioGroup('contact.method');
  radio.addOptionToPage('email', pages[0], { x: 90, y: 220, width: 20, height: 20 });
  radio.addOptionToPage('phone', pages[0], { x: 120, y: 220, width: 20, height: 20 });
  radio.select('phone');
  const dropdown = form.createDropdown('choices.country');
  dropdown.addOptions(['Japan', 'Canada']);
  dropdown.select('Canada');
  dropdown.addToPage(pages[0], { x: 30, y: 150, width: 130, height: 30 });
  const list = form.createOptionList('choices.tags');
  list.addOptions(['alpha', 'beta', 'gamma']);
  list.enableMultiselect();
  list.select(['alpha', 'gamma']);
  list.addToPage(pages[0], { x: 200, y: 100, width: 130, height: 90 });
  form.createButton('action.go').addToPage('Go', pages[0], { x: 30, y: 80, width: 90, height: 30 });
  form.acroForm.addField(document.context.register(document.context.obj({ FT: 'Sig', T: upstream.PDFHexString.fromText('signature'), Kids: [] })));
  form.acroForm.addField(document.context.register(document.context.obj({ FT: 'Private', T: upstream.PDFHexString.fromText('ignored'), Kids: [] })));
  text.acroField.dict.set(name('PrivateValue'), upstream.PDFString.of('preserved'));
  return document.save({ ...saveOptions, useObjectStreams });
}

function report(form) {
  return form.getFields().map(field => ({
    name: field.getName(), kind: field.constructor.name, readOnly: field.isReadOnly(), required: field.isRequired(), exported: field.isExported(),
    text: field instanceof (field.doc instanceof native.PDFDocument ? native.PDFTextField : upstream.PDFTextField) ? field.getText() : undefined,
    options: field.getOptions?.(), selected: field.getSelected?.(), checked: field.isChecked?.(),
  }));
}

test('native field traversal matches all supported field kinds, hierarchy and inherited flags', async () => {
  for (const compressed of [false, true]) {
    const bytes = await fixture(compressed);
    const expected = (await upstream.PDFDocument.load(bytes)).getForm();
    const document = await native.PDFDocument.load(bytes);
    const form = document.getForm();
    assert.equal(document.getForm(), form);
    assert.deepEqual(report(form), report(expected));
    assert.deepEqual(native.TextAlignment, upstream.TextAlignment);
    assert.equal(form.getFieldMaybe('absent'), undefined);
    assert.throws(() => form.getField('absent'), native.NoSuchFieldError);
    assert.throws(() => form.getTextField('approval'), native.UnexpectedFieldTypeError);
    assert.ok(form.getOptionList('choices.tags') instanceof native.PDFField);
    assert.equal(form.getOptionList('choices.tags') instanceof native.PDFDropdown, false);
    assert.equal(form.getTextField('person.name').getMaxLength(), 20);
    assert.equal(form.getTextField('person.name').getAlignment(), expected.getTextField('person.name').getAlignment());
  }
});

test('text, flags, max length, alignment and checkbox states persist like upstream with appearances retained', async () => {
  const bytes = await fixture();
  const reports = [];
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.load(bytes);
    const form = document.getForm();
    const text = form.getTextField('person.name');
    text.disableReadOnly();
    text.disableRequired();
    text.disableExporting();
    text.setText('Tên 📄 ΩЖ');
    text.setAlignment(implementation.TextAlignment.Right);
    text.enableMultiline();
    text.enablePassword();
    text.disableSpellChecking();
    text.disableScrolling();
    text.setMaxLength(15);
    text.enableCombing();
    assert.equal(text.isMultiline(), false);
    assert.equal(text.isPassword(), false);
    assert.equal(text.isCombed(), true);
    const box = form.getCheckBox('approval');
    box.check();
    assert.equal(box.isChecked(), true);
    const output = await document.save(saveOptions);
    writeFileSync(`test-output/forms-${label}.pdf`, output);
    const parsed = await upstream.PDFDocument.load(output);
    const field = parsed.getForm().getTextField('person.name');
    const widgets = parsed.getForm().getCheckBox('approval').acroField.getWidgets();
    reports.push({ fields: report(parsed.getForm()), flags: field.acroField.getFlags(), alignment: field.getAlignment(), maximum: field.getMaxLength(), states: widgets.map(widget => widget.getAppearanceState().toString()), private: field.acroField.dict.lookup(name('PrivateValue')).decodeText() });
    box.uncheck();
    assert.equal(box.isChecked(), false);
    const unchecked = await upstream.PDFDocument.load(await document.save(saveOptions));
    assert.equal(unchecked.getForm().getCheckBox('approval').isChecked(), false);
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.deepEqual(reports[1].states, ['/Approved', '/Off']);
});

test('field edits validate UTF-16 lengths and reject invalid changes atomically', async () => {
  const document = await native.PDFDocument.load(await fixture());
  const form = document.getForm();
  const field = form.getTextField('person.name');
  field.setText('📄');
  field.setMaxLength(2);
  const before = await document.save(saveOptions);
  assert.throws(() => field.setText('📄a'), native.ExceededMaxLengthError);
  assert.throws(() => field.setMaxLength(1), native.InvalidMaxLengthError);
  assert.throws(() => field.setAlignment(5));
  assert.throws(() => field.setText(null));
  assert.deepEqual(await document.save(saveOptions), before);
  await assert.rejects(document.save(), /CharacterNotInWinAnsi/);
  field.removeMaxLength();
  field.setText('');
  assert.equal(field.getText(), undefined);
  field.enableRichFormatting();
  assert.throws(() => field.getText(), /rich text/);
  field.setText('plain');
  assert.equal(field.isRichFormatted(), false);
  assert.equal(field.getText(), 'plain');
});

test('empty AcroForms persist on new documents and XFA removal mirrors explicit getForm access', async () => {
  const empty = await native.PDFDocument.create();
  assert.deepEqual(empty.getForm().getFields(), []);
  assert.deepEqual((await upstream.PDFDocument.load(await empty.save())).getForm().getFields(), []);
  const source = await upstream.PDFDocument.load(await fixture());
  const form = source.getForm();
  form.acroForm.dict.set(name('XFA'), source.context.obj(['template', source.context.register(source.context.stream('xfa-data'))]));
  const bytes = await source.save(saveOptions);
  const untouched = await native.PDFDocument.load(bytes);
  const preserved = await upstream.PDFDocument.load(await untouched.save());
  assert.ok(preserved.catalog.AcroForm().has(name('XFA')));
  const warnings = [];
  const warn = console.warn;
  console.warn = message => warnings.push(message);
  try { assert.equal(untouched.getForm().hasXFA(), false); }
  finally { console.warn = warn; }
  assert.equal(warnings.length, 1);
  const cleaned = await upstream.PDFDocument.load(await untouched.save(saveOptions));
  assert.equal(cleaned.catalog.AcroForm().has(name('XFA')), false);
});

test('form-tree and parent cycles fail within native bounds', async () => {
  const original = await upstream.PDFDocument.create();
  original.addPage();
  const form = original.getForm();
  const field = form.createTextField('cycle.field');
  const parent = field.acroField.getParent();
  parent.dict.lookup(name('Kids'), upstream.PDFArray).push(parent.ref);
  const document = await native.PDFDocument.load(await original.save(saveOptions));
  assert.throws(() => document.getForm().getFields(), /CyclicFormTree/);
  parent.dict.lookup(name('Kids'), upstream.PDFArray).remove(1);
  field.acroField.dict.set(name('Parent'), field.ref);
  const broken = await native.PDFDocument.load(await original.save(saveOptions));
  assert.throws(() => broken.getForm().getFields(), /CyclicFormParents/);
});

test('merged checkbox widgets and inherited text values retain upstream semantics', async () => {
  const source = await upstream.PDFDocument.create();
  const page = source.addPage([200, 200]);
  const form = source.getForm();
  const checkbox = form.createCheckBox('merged');
  checkbox.addToPage(page, { x: 30, y: 30, width: 25, height: 25 });
  const widget = checkbox.acroField.getWidgets()[0];
  for (const [key, value] of widget.dict.entries()) if (key !== name('Parent')) checkbox.acroField.dict.set(key, value);
  checkbox.acroField.dict.delete(name('Kids'));
  page.node.Annots().set(0, checkbox.ref);
  const text = form.createTextField('group.value');
  text.acroField.getParent().dict.set(name('V'), upstream.PDFHexString.fromText('inherited'));
  const bytes = await source.save(saveOptions);
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.load(bytes);
    const form = document.getForm();
    const field = form.getTextField('group.value');
    assert.equal(field.getText(), 'inherited');
    field.setText('own');
    assert.equal(field.getText(), 'own');
    field.setText(undefined);
    assert.equal(field.getText(), 'inherited');
    form.getCheckBox('merged').check();
    const output = await document.save(saveOptions);
    writeFileSync(`test-output/forms-merged-${label}.pdf`, output);
    const parsed = await upstream.PDFDocument.load(output);
    const checked = parsed.getForm().getCheckBox('merged');
    reports.push([checked.isChecked(), checked.acroField.dict.get(name('AS')).toString(), report(parsed.getForm())]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('text flag appearance-dirty behavior matches upstream for visual and nonvisual changes', async () => {
  const bytes = await fixture();
  for (const method of ['enableReadOnly', 'disableExporting', 'enableMultiline', 'disableMultiline', 'enablePassword', 'enableFileSelection', 'disableSpellChecking', 'disableScrolling', 'enableRichFormatting']) {
    const states = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(bytes);
      const field = document.getForm().getTextField('person.name');
      assert.equal(field.needsAppearancesUpdate(), false);
      field[method]();
      states.push(field.needsAppearancesUpdate());
    }
    assert.equal(states[1], states[0], method);
  }
});

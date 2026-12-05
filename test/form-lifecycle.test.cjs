'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { provider } = require('./custom-font-provider.cjs');
const { makePng } = require('./image-fixtures.cjs');
const name = value => upstream.PDFName.of(value);
const saveOptions = { updateFieldAppearances: false };

function cleanDeletedAnnotations(document) {
  for (const page of document.getPages()) {
    const annots = page.node.Annots();
    for (let index = (annots?.size() ?? 0) - 1; index >= 0; index--) {
      if (document.context.lookup(annots.get(index)) === undefined) annots.remove(index);
    }
  }
}

async function fixture(compressed) {
  const document = await upstream.PDFDocument.create();
  const pages = [document.addPage([500, 500]), document.addPage([500, 500])];
  const form = document.getForm();
  const text = form.createTextField('person.name');
  text.setText('Original');
  text.addToPage(pages[0], { x: 30, y: 380, width: 180, height: 45 });
  const checkbox = form.createCheckBox('person.approved');
  checkbox.addToPage(pages[0], { x: 30, y: 310, width: 30, height: 40, rotate: upstream.degrees(90) });
  checkbox.addToPage(pages[1], { x: 30, y: 310, width: 30, height: 40 });
  checkbox.check();
  const radio = form.createRadioGroup('person.method');
  radio.addOptionToPage('one', pages[0], { x: 150, y: 310, width: 30, height: 40 });
  radio.addOptionToPage('two', pages[0], { x: 210, y: 310, width: 30, height: 40 });
  radio.select('two');
  const dropdown = form.createDropdown('choice.country');
  dropdown.setOptions(['Earth', 'Mars']);
  dropdown.select('Mars');
  dropdown.addToPage(pages[0], { x: 30, y: 200, width: 160, height: 40 });
  const list = form.createOptionList('choice.items');
  list.setOptions(['alpha', 'beta', 'gamma']);
  list.select(['alpha', 'gamma']);
  list.addToPage(pages[0], { x: 260, y: 180, width: 180, height: 100 });
  form.createButton('action.go').addToPage('Go', pages[1], { x: 40, y: 180, width: 160, height: 50 });
  const signature = document.context.register(document.context.obj({ FT: 'Sig', T: upstream.PDFHexString.fromText('signature'), Kids: [] }));
  const signatureAppearance = document.context.register(document.context.formXObject([upstream.setFillingColor(upstream.rgb(0.2, 0.4, 0.6)), upstream.rectangle(0, 0, 25, 25), upstream.fill()], { BBox: [0, 0, 25, 25] }));
  const signatureWidget = document.context.register(document.context.obj({ Type: 'Annot', Subtype: 'Widget', Parent: signature, P: pages[0].ref, Rect: [350, 350, 375, 375], AP: { N: signatureAppearance } }));
  document.context.lookup(signature).set(name('Kids'), document.context.obj([signatureWidget]));
  pages[0].node.addAnnot(signatureWidget);
  form.acroForm.addField(signature);
  form.acroForm.addField(document.context.register(document.context.obj({ FT: 'Private', T: upstream.PDFHexString.fromText('ignored'), Kids: [] })));
  const existing = document.context.register(document.context.formXObject([], {}));
  pages[0].node.Resources().set(name('XObject'), document.context.obj({ FlatWidget0: existing }));
  const link = document.context.register(document.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [5, 5, 15, 15], Border: [0, 0, 0], A: { S: 'URI', URI: upstream.PDFString.of('https://example.com') } }));
  pages[0].node.addAnnot(link);
  pages[0].drawText('Existing page text', { x: 20, y: 30, size: 12 });
  return document.save({ useObjectStreams: compressed });
}

test('flattening all field kinds preserves appearances, resources, links and unsupported fields', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const document = await implementation.PDFDocument.load(input);
      const form = document.getForm();
      form.getTextField('person.name').setText('Updated');
      form.getRadioGroup('person.method').select('one');
      form.flatten();
      assert.equal(form.getFields().length, 0);
      if (label === 'upstream') cleanDeletedAnnotations(document);
      const bytes = await document.save();
      writeFileSync(`test-output/form-flatten-${compressed}-${label}.pdf`, bytes);
      const parsed = await upstream.PDFDocument.load(bytes);
      const fieldArray = parsed.catalog.lookup(name('AcroForm')).lookup(name('Fields'));
      reports.push({
        fields: parsed.getForm().getFields().length, retained: fieldArray.size(),
        annots: parsed.getPages().map(page => page.node.Annots().size()),
        xobjects: parsed.getPages().map(page => page.node.Resources().lookup(name('XObject')).keys().length),
      });
      assert.equal(parsed.getPage(0).node.Annots().lookup(0).get(name('Subtype')).toString(), '/Link');
      assert.equal(fieldArray.lookup(0).get(name('FT')).toString(), '/Private');
    }
    assert.deepEqual(reports[1], reports[0]);
    assert.deepEqual(reports[1].annots, [1, 0]);
  }
});

test('removeField prunes empty ancestors, preserves siblings and deletes widget references safely', async () => {
  const input = await fixture(true);
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input);
    const form = document.getForm();
    const stale = form.getTextField('person.name');
    for (const fieldName of ['person.name', 'person.approved', 'person.method', 'signature']) form.removeField(form.getField(fieldName));
    const bytes = await document.save();
    const parsed = await upstream.PDFDocument.load(bytes);
    reports.push(parsed.getForm().getFields().map(field => field.getName()));
    if (implementation === native) {
      assert.throws(() => form.removeField(stale), /UnknownFormField/);
      assert.deepEqual(parsed.getPages().map(page => page.node.Annots().size()), [3, 1]);
      for (const page of parsed.getPages()) for (const raw of page.node.Annots().asArray()) assert.ok(parsed.context.lookup(raw));
      form.createTextField('person.name').setText('Recreated');
      assert.equal(form.getTextField('person.name').getText(), 'Recreated');
      const again = await native.PDFDocument.load(await document.save());
      assert.equal(again.getForm().getTextField('person.name').getText(), 'Recreated');
      assert.equal(again.getForm().getFieldMaybe('person.approved'), undefined);
    }
  }
  assert.deepEqual(reports[1], reports[0]);
  const source = await upstream.PDFDocument.load(input);
  source.getForm().removeField(source.getForm().getTextField('person.name'));
  assert.ok(source.getPage(0).node.Annots().asArray().some(reference => source.context.lookup(reference) === undefined));
});

test('flatten failure rolls back every field, draw and pending annotation transform', async () => {
  const source = await upstream.PDFDocument.create();
  const page = source.addPage();
  source.getForm().createTextField('first').addToPage(page);
  const last = source.getForm().createTextField('last');
  last.addToPage(page);
  last.acroField.getWidgets()[0].dict.delete(name('AP'));
  const document = await native.PDFDocument.load(await source.save(saveOptions));
  const form = document.getForm();
  document.getPage(0).scaleAnnotations(2, 0.5);
  const before = await document.save(saveOptions);
  assert.throws(() => form.flatten({ updateFieldAppearances: false }), /InvalidWidgetAppearance/);
  assert.deepEqual(await document.save(saveOptions), before);
  assert.deepEqual(form.getFields().map(field => field.getName()), ['first', 'last']);
  assert.throws(() => form.removeField(form.getTextField('last')), /InvalidWidgetAppearance/);
  assert.deepEqual(await document.save(saveOptions), before);
  const foreign = await native.PDFDocument.create();
  assert.throws(() => form.removeField(foreign.getForm().createTextField('first')), /another document/);
});

test('merged widgets without P flatten through annotation lookup and retain original placement', async () => {
  mkdirSync('test-output', { recursive: true });
  const source = await upstream.PDFDocument.create();
  const page = source.addPage([400, 400]);
  const field = source.getForm().createCheckBox('merged');
  field.addToPage(page, { x: 70, y: 100, width: 30, height: 50, rotate: upstream.degrees(90) });
  field.check();
  const widget = field.acroField.getWidgets()[0];
  for (const [key, value] of widget.dict.entries()) if (key !== name('Parent') && key !== name('P')) field.acroField.dict.set(key, value);
  field.acroField.dict.delete(name('Kids'));
  page.node.Annots().set(0, field.ref);
  const input = await source.save(saveOptions);
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.load(input);
    document.getPage(0).scaleAnnotations(1.5, 0.75);
    document.getForm().flatten({ updateFieldAppearances: false });
    const bytes = await document.save();
    writeFileSync(`test-output/form-flatten-merged-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    assert.equal(parsed.getForm().getFields().length, 0);
    assert.equal(parsed.getPage(0).node.Annots().size(), 0);
  }
});

test('custom full/subset TTF/CFF appearances survive flattening before font flushing', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const kind of ['ttf', 'cff']) for (const subset of [false, true]) {
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const { kit, data } = provider(kind);
      const document = await implementation.PDFDocument.create();
      document.registerFontkit(kit);
      const font = await document.embedFont(data, { subset });
      const page = document.addPage([450, 300]);
      const form = document.getForm();
      const field = form.createTextField('text');
      field.setText('office');
      field.addToPage(page, { font, x: 20, y: 30, width: 350 });
      form.createButton('button').addToPage('office AVATAR', page, { font, x: 20, y: 150, width: 350 });
      form.flatten({ updateFieldAppearances: false });
      if (label === 'upstream') cleanDeletedAnnotations(document);
      const bytes = await document.save();
      writeFileSync(`test-output/form-flatten-custom-${kind}-${subset}-${label}.pdf`, bytes);
      const parsed = await upstream.PDFDocument.load(bytes);
      assert.equal(parsed.getForm().getFields().length, 0);
      if (label === 'native') assert.equal(parsed.getPage(0).node.Annots().size(), 0);
      const destination = await implementation.PDFDocument.create();
      destination.addPage((await destination.copyPages(document, [0]))[0]);
      assert.equal((await upstream.PDFDocument.load(await destination.save())).getForm().getFields().length, 0);
    }
  }
});

test('repeated flattening keeps resource names and drawing order across later field creation', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([400, 400]);
    const form = document.getForm();
    page.drawText('Before', { x: 20, y: 360, size: 12 });
    page.translateContent(5, 7);
    form.createButton('button').addToPage('First', page, { x: 30, y: 260, width: 180, height: 50 });
    form.flatten();
    page.drawText('Between', { x: 20, y: 220, size: 12 });
    form.createButton('button').addToPage('Second', page, { x: 30, y: 120, width: 180, height: 50 });
    form.flatten();
    page.resetPosition();
    page.drawText('After', { x: 20, y: 30, size: 12 });
    if (label === 'upstream') cleanDeletedAnnotations(document);
    const bytes = await document.save();
    writeFileSync(`test-output/form-flatten-repeat-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes);
    assert.equal(parsed.getForm().getFields().length, 0);
    assert.equal(parsed.getPage(0).node.Resources().lookup(name('XObject')).keys().length, 2);
  }
});

test('flatten options can retain stale appearances explicitly without rendering changed text', async () => {
  mkdirSync('test-output', { recursive: true });
  const source = await upstream.PDFDocument.create();
  const field = source.getForm().createTextField('text');
  field.setText('Original');
  field.addToPage(source.addPage([300, 200]), { x: 20, y: 60, width: 240 });
  const input = await source.save();
  for (const [index, options] of [{}, { updateFieldAppearances: false }].entries()) {
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const document = await implementation.PDFDocument.load(input);
      document.getForm().getTextField('text').setText('Unrendered');
      document.getForm().flatten(options);
      if (label === 'upstream') cleanDeletedAnnotations(document);
      const bytes = await document.save();
      writeFileSync(`test-output/form-flatten-stale-${index}-${label}.pdf`, bytes);
      const parsed = await upstream.PDFDocument.load(bytes);
      const xobjects = parsed.getPage(0).node.Resources().lookup(name('XObject'));
      const appearance = xobjects.lookup(xobjects.keys()[0]);
      const stream = Buffer.from(upstream.decodePDFRawStream(appearance).decode()).toString();
      assert.match(stream, /4F726967696E616C/i);
      assert.doesNotMatch(stream, /556E72656E6465726564/i);
    }
  }
});

test('button and text image appearances remain valid after flattening and copying pages', async () => {
  mkdirSync('test-output', { recursive: true });
  const input = makePng({ width: 2, height: 1, pixel: horizontal => horizontal ? [0, 80, 255, 255] : [255, 0, 0, 128] });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create();
    const image = await document.embedPng(input);
    const page = document.addPage([400, 400]);
    const form = document.getForm();
    const button = form.createButton('button');
    button.addToPage('Caption', page, { x: 30, y: 230, width: 250, height: 100, rotate: implementation.degrees(90) });
    button.setImage(image);
    const text = form.createTextField('text');
    text.setText('Stored text');
    text.setAlignment(2);
    text.addToPage(page, { x: 30, y: 50, width: 300, height: 100 });
    text.setImage(image);
    form.flatten();
    if (label === 'upstream') cleanDeletedAnnotations(document);
    const bytes = await document.save();
    writeFileSync(`test-output/form-flatten-image-${label}.pdf`, bytes);
    const destination = await implementation.PDFDocument.create();
    destination.addPage((await destination.copyPages(document, [0]))[0]);
    const copied = await destination.save();
    writeFileSync(`test-output/form-flatten-image-copy-${label}.pdf`, copied);
    for (const output of [bytes, copied]) {
      const parsed = await upstream.PDFDocument.load(output);
      assert.equal(parsed.getForm().getFields().length, 0);
      assert.equal(parsed.getPage(0).node.Annots().size(), 0);
      const xobjects = parsed.getPage(0).node.Resources().lookup(name('XObject'));
      assert.equal(xobjects.keys().length, 2);
      for (const key of xobjects.keys()) {
        const images = xobjects.lookup(key).dict.lookup(name('Resources')).lookup(name('XObject'));
        const embedded = images.lookup(images.keys()[0]);
        assert.equal(embedded.dict.lookup(name('Width')).asNumber(), 2);
        assert.ok(embedded.dict.lookup(name('SMask')));
      }
    }
  }
});

test('removal preserves indirect field arrays, annotation arrays and direct AcroForm dictionaries', async () => {
  const source = await upstream.PDFDocument.create();
  const page = source.addPage();
  const form = source.getForm();
  const target = form.createTextField('group.target');
  target.addToPage(page);
  form.createTextField('group.sibling').addToPage(page, { x: 200 });
  const parent = target.acroField.getParent();
  const children = source.context.register(parent.Kids());
  parent.dict.set(name('Kids'), children);
  const fields = source.context.register(form.acroForm.normalizedEntries().Fields);
  form.acroForm.dict.set(name('Fields'), fields);
  const annotations = source.context.register(page.node.Annots());
  page.node.set(name('Annots'), annotations);
  source.catalog.set(name('AcroForm'), form.acroForm.dict);
  source.catalog.set(name('AliasKids'), children);
  source.catalog.set(name('AliasFields'), fields);
  const input = await source.save(saveOptions);
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input);
    const current = document.getForm();
    current.removeField(current.getTextField('group.target'));
    let parsed = await upstream.PDFDocument.load(await document.save());
    assert.equal(parsed.catalog.lookup(name('AliasKids')).size(), 1);
    current.removeField(current.getTextField('group.sibling'));
    if (implementation === upstream) cleanDeletedAnnotations(document);
    parsed = await upstream.PDFDocument.load(await document.save());
    assert.ok(parsed.catalog.get(name('AcroForm')) instanceof upstream.PDFDict);
    assert.equal(parsed.catalog.lookup(name('AliasKids')).size(), 0);
    assert.equal(parsed.catalog.lookup(name('AliasFields')).size(), 0);
    if (implementation === native) assert.equal(parsed.getPage(0).node.get(name('Annots')).toString(), annotations.toString());
    assert.equal(parsed.getPage(0).node.Annots().size(), 0);
  }
});

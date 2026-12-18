'use strict';

// Bulk edits that once took quadratic time: their results, checked against
// what pdf-lib reads back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

const fieldCount = 300;

test('many fields are created, found by name, filled and removed', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const form = document.getForm();
  for (let index = 0; index < fieldCount; index++) {
    form.createTextField(`f${index}`).addToPage(page, { x: (index % 20) * 25, y: Math.floor(index / 20) * 25, width: 20, height: 20 });
  }
  // A dotted name goes under its parent, not at the end of the listing.
  form.createTextField('group.first');
  form.createTextField(`f${fieldCount}`);
  form.createTextField('group.second');
  const listed = form.getFields().map(field => field.getName());
  const reloaded = await native.PDFDocument.load(await document.save());
  assert.deepEqual(listed, reloaded.getForm().getFields().map(field => field.getName()));
  assert.equal(form.getTextField('f7').getName(), 'f7');
  assert.equal(form.getFieldMaybe('missing'), undefined);
  assert.equal(native.PDFTextField.of(undefined, form.getTextField('f9').ref, document).getName(), 'f9');

  for (let index = 0; index < fieldCount; index++) form.getTextField(`f${index}`).setText(`v${index}`);
  const filled = await upstream.PDFDocument.load(await document.save());
  const oracle = filled.getForm();
  for (let index = 0; index < fieldCount; index += 37) assert.equal(oracle.getTextField(`f${index}`).getText(), `v${index}`);
  assert.equal(oracle.getTextField(`f${fieldCount - 1}`).getText(), `v${fieldCount - 1}`);

  const removed = form.getTextField('f3');
  for (const field of form.getFields()) if (field.getName() !== 'group.second') form.removeField(field);
  assert.deepEqual(form.getFields().map(field => field.getName()), ['group.second']);
  assert.throws(() => form.removeField(removed), /UnknownFormField/);
  const emptied = await upstream.PDFDocument.load(await document.save());
  assert.deepEqual(emptied.getForm().getFields().map(field => field.getName()), ['group.second']);
  assert.equal(emptied.getPage(0).node.Annots()?.size() ?? 0, 0);
});

test('many low-level annotations and repeated metadata edits are all kept', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  for (let index = 0; index < 200; index++) {
    const annotation = document.context.register(document.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [index, 0, index + 1, 1] }));
    page.node.addAnnot(annotation);
  }
  for (let index = 0; index < 500; index++) document.setTitle(`title ${index}`);
  const saved = await upstream.PDFDocument.load(await document.save());
  const annots = saved.getPage(0).node.Annots();
  assert.equal(annots.size(), 200);
  assert.deepEqual(saved.context.lookup(annots.get(199)).lookup(upstream.PDFName.of('Rect')).asRectangle(), { x: 199, y: 0, width: 1, height: 1 });
  assert.equal(saved.getTitle(), 'title 499');
});

test('owned objects changed after a write are written again', async () => {
  const document = await native.PDFDocument.create();
  document.addPage();
  const context = document.context;
  const items = context.obj([1, 2]);
  const dictionary = context.obj({ Items: items, Name: 'First' });
  const reference = context.register(dictionary);
  const read = async () => (await upstream.PDFDocument.load(await document.save())).context.lookup(upstream.PDFRef.of(reference.objectNumber));
  assert.equal((await read()).lookup(upstream.PDFName.of('Items')).size(), 2);
  // In place, through the containers' own maps and arrays.
  items.array.push(native.PDFNumber.of(3));
  dictionary.dict.set(native.PDFName.of('Name'), native.PDFName.of('Second'));
  let saved = await read();
  assert.equal(saved.lookup(upstream.PDFName.of('Items')).size(), 3);
  assert.equal(saved.get(upstream.PDFName.of('Name')).toString(), '/Second');
  dictionary.set(native.PDFName.of('Extra'), native.PDFNumber.of(4));
  saved = await read();
  assert.equal(saved.get(upstream.PDFName.of('Extra')).asNumber(), 4);
  // Registered out of order: still written in object number order.
  const numbers = [];
  class Recorded extends native.PDFObject {
    constructor(number) { super(); this.number = number; }
    sizeInBytes() { return 1; }
    copyBytesInto(buffer, offset) { numbers.push(this.number); buffer[offset] = 55; return 1; }
  }
  context.assign(native.PDFRef.of(900), new Recorded(900));
  context.assign(native.PDFRef.of(800), new Recorded(800));
  await document.save();
  assert.deepEqual(numbers, [800, 900]);
});

test('edits to every page of a loaded document are all saved', async () => {
  const source = await native.PDFDocument.create();
  for (let index = 0; index < 150; index++) source.addPage().drawText(`${index}`);
  const document = await native.PDFDocument.load(await source.save());
  const references = document.context.enumerateIndirectObjects().map(([reference]) => reference);
  for (const reference of references) assert.equal(document.context.lookup(reference), document.context.lookup(reference));
  document.getPages().forEach((page, index) => page.node.set(native.PDFName.of('Index'), native.PDFNumber.of(index)));
  const saved = await upstream.PDFDocument.load(await document.save());
  saved.getPages().forEach((page, index) => assert.equal(page.node.get(upstream.PDFName.of('Index')).asNumber(), index));
});

test('a dictionary with many keys keeps the last value of a repeated key', async () => {
  const keys = Array.from({ length: 2000 }, (_, index) => `/K${index} ${index}`);
  keys.push('/K5 99', '/K1999 7');
  const body = `<< ${keys.join(' ')} >>`;
  const document = await native.PDFDocument.create();
  document.addPage();
  class Raw extends native.PDFObject {
    sizeInBytes() { return body.length; }
    copyBytesInto(buffer, offset) { buffer.write(body, offset, 'latin1'); return body.length; }
  }
  const reference = document.context.register(new Raw());
  const loaded = await native.PDFDocument.load(await document.save({ useObjectStreams: false }));
  const dictionary = loaded.context.lookup(reference);
  assert.equal(dictionary.keys().length, 2000);
  assert.equal(dictionary.get(native.PDFName.of('K5')).asNumber(), 99);
  assert.equal(dictionary.get(native.PDFName.of('K1999')).asNumber(), 7);
  assert.equal(dictionary.get(native.PDFName.of('K1000')).asNumber(), 1000);
});

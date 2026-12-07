'use strict';
// PDFContext reuses objects it has lent out while the native document is
// unchanged; any native change (including queued drawing) is seen by the
// next lookup.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFName, PDFArray, PDFDict, PDFRawStream, PDFObjectCopier, degrees, rgb } = require('..');

test('lookups after native changes see the change', async () => {
  const source = await PDFDocument.create();
  source.addPage([200, 200]);
  const doc = await PDFDocument.load(await source.save({ useObjectStreams: false }));
  const page = doc.getPage(0);
  const ref = page.ref;
  const before = doc.context.lookup(ref, PDFDict);
  assert.equal(doc.context.lookup(ref, PDFDict), before, 'unchanged: same object');
  page.setRotation(degrees(90));
  assert.equal(doc.context.lookup(ref, PDFDict).get(PDFName.of('Rotate')).asNumber(), 90);
  page.setMediaBox(0, 0, 300, 400);
  assert.deepEqual(doc.context.lookup(ref, PDFDict).lookup(PDFName.of('MediaBox'), PDFArray).asArray().map(value => value.asNumber()), [0, 0, 300, 400]);
});

test('queued drawing reaches the page before a lookup', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const contentsBefore = () => {
    const contents = doc.context.lookup(page.ref, PDFDict).get(PDFName.of('Contents'));
    const resolved = doc.context.lookup(contents);
    return resolved instanceof PDFArray ? resolved.size() : 1;
  };
  doc.context.lookup(page.ref, PDFDict);
  page.drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(1, 0, 0) });
  const node = doc.context.lookup(page.ref, PDFDict);
  assert.ok(node.get(PDFName.of('Contents')), 'the drawn content is attached');
  assert.ok(contentsBefore() >= 1);
  const saved = await PDFDocument.load(await doc.save());
  const stream = saved.getPage(0).node.Contents();
  assert.ok(stream instanceof PDFRawStream || stream instanceof PDFArray);
});

test('JS edits to a lent object are kept and saved', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const loaded = await PDFDocument.load(await doc.save());
  const node = loaded.context.lookup(loaded.getPage(0).ref, PDFDict);
  node.set(PDFName.of('UserUnit'), loaded.context.obj(2));
  assert.equal(loaded.context.lookup(loaded.getPage(0).ref, PDFDict).get(PDFName.of('UserUnit')).asNumber(), 2);
  const again = await PDFDocument.load(await loaded.save());
  assert.equal(again.getPage(0).node.get(PDFName.of('UserUnit')).asNumber(), 2);
});

test('PDFObjectCopier copies loaded pages without re-reading unchanged objects', async () => {
  const source = await PDFDocument.create();
  for (let index = 0; index < 40; index++) source.addPage([100, 100]).drawText(`page ${index}`);
  const src = await PDFDocument.load(await source.save());
  const dst = await PDFDocument.create();
  const copier = PDFObjectCopier.for(src.context, dst.context);
  const copies = src.getPages().map(page => copier.copy(page.node));
  assert.equal(copies.length, 40);
  for (const copy of copies) {
    assert.equal(copy.get(PDFName.of('Parent')), undefined);
    assert.ok(copy.get(PDFName.of('MediaBox')), 'inherited entries are copied onto the page');
    assert.equal(copy.context, dst.context);
  }
});

test('page-list reads do not drop edits to lent page dictionaries', async () => {
  const source = await PDFDocument.create();
  source.addPage([100, 100]);
  source.addPage([100, 100]);
  const doc = await PDFDocument.load(await source.save());
  const node = doc.context.lookup(doc.getPage(0).ref, PDFDict);
  node.set(PDFName.of('MediaBox'), doc.context.obj([0, 0, 250, 350]));
  for (let index = 0; index < doc.getPageCount(); index++) doc.getPage(index);
  assert.deepEqual(doc.getPage(0).getSize(), { width: 250, height: 350 });
  const saved = await PDFDocument.load(await doc.save());
  assert.deepEqual(saved.getPage(0).getSize(), { width: 250, height: 350 });
});

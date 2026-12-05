'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const { PDFDocument, rgb, degrees } = require('..');

test('load/edit/save retains compressed streams, form values, attachment bytes and custom catalog objects', async () => {
  const original = await upstream.PDFDocument.create();
  const originalPage = original.addPage([300, 400]);
  originalPage.drawText('Original text', { x: 10, y: 350 });
  const form = original.getForm();
  form.createTextField('customer').setText('Alice');
  await original.attach(Uint8Array.from([0, 1, 255]), 'binary.dat');
  original.setTitle('Gốc 📄');
  original.catalog.set(upstream.PDFName.of('Retained'), original.context.obj({ Private: 42 }));
  const input = await original.save({ useObjectStreams: false });
  const parsedOriginal = await upstream.PDFDocument.load(input);
  const document = await PDFDocument.load(input, { updateMetadata: false });
  input.fill(0);
  assert.equal(document.getTitle(), 'Gốc 📄');
  assert.deepEqual(document.getPage(0).getSize(), { width: 300, height: 400 });
  document.setTitle('Đã sửa 📄');
  document.getPage(0).drawText('Native overlay', { x: 10, y: 300 });
  document.getPage(0).drawRectangle({ x: 20, y: 30, color: rgb(1, 0, 0) });
  document.getPage(0).setSize(350, 450);
  document.getPage(0).setRotation(degrees(90));
  document.insertPage(0, [200, 250]).drawText('Inserted page');
  const bytes = await document.save();
  assert.deepEqual(await document.save(), bytes);
  const reopened = await upstream.PDFDocument.load(bytes);
  assert.equal(reopened.getTitle(), 'Đã sửa 📄');
  assert.equal(reopened.getPageCount(), 2);
  assert.deepEqual(reopened.getPage(1).getSize(), { width: 350, height: 450 });
  assert.equal(reopened.getPage(1).getRotation().angle, 90);
  assert.equal(reopened.getForm().getTextField('customer').getText(), 'Alice');
  assert.equal(reopened.catalog.lookup(upstream.PDFName.of('Retained')).lookup(upstream.PDFName.of('Private')).asNumber(), 42);
  for (const [ref, object] of parsedOriginal.context.enumerateIndirectObjects()) {
    if (object instanceof upstream.PDFRawStream) {
      assert.deepEqual(Buffer.from(reopened.context.lookup(ref).getContents()), Buffer.from(object.getContents()));
    }
  }
  const reloaded = await PDFDocument.load(bytes);
  reloaded.getPage(1).drawText('Second overlay');
  assert.equal((await upstream.PDFDocument.load(await reloaded.save())).getPageCount(), 2);
});

test('page-tree inheritance, nonzero box origin and font-name collisions survive flattening', async () => {
  const original = await upstream.PDFDocument.create();
  const page = original.addPage([300, 400]);
  const font = await original.embedFont(upstream.StandardFonts.Courier);
  page.node.set(upstream.PDFName.of('Resources'), original.context.obj({ Font: { BMF4: font.ref } }));
  const parent = original.catalog.Pages();
  parent.set(upstream.PDFName.of('MediaBox'), original.context.obj([10, 20, 310, 420]));
  parent.set(upstream.PDFName.of('Resources'), page.node.Resources());
  parent.set(upstream.PDFName.of('Rotate'), original.context.obj(180));
  parent.set(upstream.PDFName.of('CropBox'), original.context.obj([20, 30, 200, 300]));
  for (const key of ['MediaBox', 'Resources', 'Rotate']) page.node.delete(upstream.PDFName.of(key));
  const document = await PDFDocument.load(await original.save({ useObjectStreams: false }));
  assert.deepEqual(document.getPage(0).getSize(), { width: 300, height: 400 });
  assert.equal(document.getPage(0).getRotation().angle, 180);
  document.getPage(0).drawText('New Helvetica text');
  const reopened = await upstream.PDFDocument.load(await document.save());
  assert.deepEqual(reopened.getPage(0).getMediaBox(), { x: 10, y: 20, width: 300, height: 400 });
  assert.deepEqual(reopened.getPage(0).getCropBox(), { x: 20, y: 30, width: 180, height: 270 });
  const fonts = reopened.getPage(0).node.Resources().lookup(upstream.PDFName.of('Font'));
  assert.equal(fonts.lookup(upstream.PDFName.of('BMF4')).lookup(upstream.PDFName.of('BaseFont')).toString(), '/Courier');
  assert.equal(fonts.lookup(upstream.PDFName.of('_BMF4')).lookup(upstream.PDFName.of('BaseFont')).toString(), '/Helvetica');
});

test('load accepts ArrayBuffer, Uint8Array views, base64 and data URIs; removal persists', async () => {
  const original = await PDFDocument.create();
  original.addPage([200, 300]);
  original.addPage([400, 500]);
  const input = await original.save();
  const padded = Buffer.concat([Buffer.from('junk'), input, Buffer.from('tail')]);
  const view = new Uint8Array(padded.buffer, padded.byteOffset + 4, input.length);
  const representations = [view, Uint8Array.from(input).buffer, input.toString('base64'), `data:application/pdf;base64,${input.toString('base64')}`];
  for (const representation of representations) {
    const document = await PDFDocument.load(representation);
    const removed = document.getPage(0);
    document.removePage(0);
    assert.deepEqual(removed.getSize(), { width: 200, height: 300 });
    const reopened = await upstream.PDFDocument.load(await document.save());
    assert.equal(reopened.getPageCount(), 1);
    assert.equal(reopened.getPage(0).getWidth(), 400);
  }
});

test('invalid page-tree cycles fail without recursion overflow', async () => {
  const original = await upstream.PDFDocument.create();
  original.addPage();
  const pages = original.catalog.Pages();
  pages.set(upstream.PDFName.of('Kids'), original.context.obj([original.catalog.get(upstream.PDFName.of('Pages'))]));
  const bytes = await original.save({ useObjectStreams: false });
  await assert.rejects(PDFDocument.load(bytes), /CyclicPageTree/);
});

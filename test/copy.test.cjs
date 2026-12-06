'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('..');

test('copyPages creates detached editable pages and supports selected order and repeated indices', async () => {
  const source = await PDFDocument.create();
  source.addPage([200, 300]).drawText('First source');
  source.addPage([400, 500]).drawText('Second source');
  const target = await PDFDocument.create();
  const pages = await target.copyPages(source, [1, 0, 1]);
  assert.equal(target.getPageCount(), 0);
  assert.equal(source.getPageCount(), 2);
  assert.equal(pages[0].doc, target);
  assert.equal(pages[0].getWidth(), 400);
  assert.notEqual(pages[0], pages[2]);
  pages[0].drawText('Copied overlay');
  pages[0].setWidth(450);
  target.addPage(pages[0]);
  target.insertPage(0, pages[1]);
  target.addPage(pages[2]);
  assert.deepEqual(target.getPages().map(page => page.getWidth()), [200, 450, 400]);
  const reopened = await upstream.PDFDocument.load(await target.save());
  assert.deepEqual(reopened.getPages().map(page => page.getWidth()), [200, 450, 400]);
  assert.equal(source.getPage(1).getWidth(), 400);
  assert.equal((await PDFDocument.load(await target.save())).getPageCount(), 3);
});

test('copy remaps cyclic annotations, shared font resources and cross-page links without copying unrelated pages', async () => {
  const original = await upstream.PDFDocument.create();
  const font = await original.embedFont(upstream.StandardFonts.Courier);
  const first = original.addPage([200, 300]);
  const second = original.addPage([400, 500]);
  original.addPage([600, 700]).drawText('Unselected secret');
  first.drawText('Shared font first', { font });
  second.drawText('Shared font second', { font });
  const shared = original.context.register(original.context.obj({ Self: 1 }));
  original.context.lookup(shared).set(upstream.PDFName.of('Self'), shared);
  first.node.set(upstream.PDFName.of('Private'), shared);
  second.node.set(upstream.PDFName.of('Private'), shared);
  const annotation = original.context.register(original.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], P: first.ref, Dest: [second.ref, 'Fit'] }));
  first.node.set(upstream.PDFName.of('Annots'), original.context.obj([annotation]));
  const source = await PDFDocument.load(await original.save());
  const destination = await PDFDocument.create();
  destination.addPage([150, 150]);
  const copied = await destination.copyPages(source, [0, 1]);
  copied.forEach(page => destination.addPage(page));
  const bytes = await destination.save();
  const reopened = await upstream.PDFDocument.load(bytes);
  const pages = reopened.getPages();
  const firstPrivate = pages[1].node.get(upstream.PDFName.of('Private'));
  const secondPrivate = pages[2].node.get(upstream.PDFName.of('Private'));
  assert.equal(firstPrivate.toString(), secondPrivate.toString());
  assert.equal(reopened.context.lookup(firstPrivate).get(upstream.PDFName.of('Self')).toString(), firstPrivate.toString());
  const link = pages[1].node.Annots().lookup(0);
  assert.equal(link.get(upstream.PDFName.of('P')).toString(), pages[1].ref.toString());
  assert.equal(link.lookup(upstream.PDFName.of('Dest')).get(0).toString(), pages[2].ref.toString());
  const courierRefs = reopened.context.enumerateIndirectObjects().filter(([, object]) => object instanceof upstream.PDFDict && object.get(upstream.PDFName.of('BaseFont'))?.toString() === '/Courier');
  const sourceFontRefs = pages.slice(1).map(page => {
    const dictionary = page.node.Resources().lookup(upstream.PDFName.of('Font'));
    return dictionary.entries().filter(([, ref]) => reopened.context.lookup(ref).get(upstream.PDFName.of('BaseFont'))?.toString() === '/Courier').map(([, ref]) => ref.toString());
  });
  assert.ok(sourceFontRefs[0].some(ref => sourceFontRefs[1].includes(ref)));
  assert.ok(courierRefs.length >= 1);
  const allPageObjects = reopened.context.enumerateIndirectObjects().filter(([, object]) => object instanceof upstream.PDFDict && object.get(upstream.PDFName.of('Type'))?.toString() === '/Page');
  assert.equal(allPageObjects.length, 3);
});

test('copy into loaded documents, self copy, repeated batches and full document copy retain native content', async () => {
  const original = await PDFDocument.create();
  original.addPage([200, 300]).drawText('Original');
  original.setTitle('Copied title');
  original.setAuthor('Author');
  const target = await PDFDocument.load(await original.save());
  const [first] = await target.copyPages(original, [0]);
  target.addPage(first);
  const [second] = await target.copyPages(target, [1]);
  target.addPage(second);
  target.getPage(0).drawText('New text');
  const clone = await target.copy();
  assert.equal(clone.getPageCount(), 3);
  assert.equal(clone.getTitle(), 'Copied title');
  assert.equal(clone.getAuthor(), 'Author');
  clone.removePage(0);
  assert.equal(target.getPageCount(), 3);
  const reopened = await upstream.PDFDocument.load(await clone.save());
  assert.equal(reopened.getPageCount(), 2);
});

test('removed and repeated attached page handles stay valid, matching upstream', async () => {
  for (const implementation of [upstream, { PDFDocument }]) {
    const doc = await implementation.PDFDocument.create();
    const page = doc.addPage([200, 300]);
    doc.removePage(0);
    page.drawText('Detached edit');
    assert.equal(doc.addPage(page), page);
    assert.equal(doc.insertPage(0, page), page);
    page.setWidth(250);
    assert.equal(doc.getPageCount(), 2);
    const parsed = await PDFDocument.load(await doc.save({ useObjectStreams: false }));
    assert.equal(parsed.getPageCount(), 2);
    assert.equal(parsed.getPage(0), parsed.getPage(1));
    assert.equal(parsed.getPage(1).getWidth(), 250);
  }
});

test('copy rejects invalid inputs atomically and enforces document ownership', async () => {
  const source = await PDFDocument.create();
  const sourcePage = source.addPage();
  const destination = await PDFDocument.create();
  await assert.rejects(destination.copyPages(source, [0, 99]), /indices/);
  assert.equal(destination.getPageCount(), 0);
  assert.deepEqual(await destination.copyPages(source, []), []);
  await assert.rejects(destination.copyPages({}, [0]), /source PDFDocument/);
  await assert.rejects(destination.copyPages(source, [-1]), /indices/);
  assert.throws(() => destination.addPage(sourcePage), require('..').ForeignPageError);
  const [page] = await destination.copyPages(source, [0]);
  const foreign = await source.embedFont(StandardFonts.Helvetica);
  assert.throws(() => page.setFont(foreign), /another document/);
});

test('copied image streams stay shared and inherited page geometry survives both source formats', async () => {
  const original = await upstream.PDFDocument.create();
  const image = await original.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
  const first = original.addPage([300, 400]);
  const second = original.addPage([300, 400]);
  first.drawImage(image, { x: 20, y: 30, width: 40, height: 30 });
  second.drawImage(image, { x: 20, y: 30, width: 40, height: 30 });
  const parent = original.catalog.Pages();
  parent.set(upstream.PDFName.of('MediaBox'), original.context.obj([10, 20, 310, 420]));
  parent.set(upstream.PDFName.of('Rotate'), original.context.obj(90));
  parent.set(upstream.PDFName.of('CropBox'), original.context.obj([20, 30, 200, 300]));
  for (const page of [first, second]) page.node.delete(upstream.PDFName.of('MediaBox'));
  for (const useObjectStreams of [false, true]) {
    const source = await PDFDocument.load(await original.save({ useObjectStreams }));
    const destination = await PDFDocument.create();
    const copies = await destination.copyPages(source, [1, 0]);
    copies.forEach(page => destination.addPage(page));
    const reopened = await upstream.PDFDocument.load(await destination.save());
    const pages = reopened.getPages();
    for (const page of pages) {
      assert.deepEqual(page.getMediaBox(), { x: 10, y: 20, width: 300, height: 400 });
      assert.deepEqual(page.getCropBox(), { x: 20, y: 30, width: 180, height: 270 });
      assert.equal(page.getRotation().angle, 90);
    }
    const imageRefs = pages.map(page => page.node.Resources().lookup(upstream.PDFName.of('XObject')).entries().map(([, ref]) => ref.toString()));
    assert.deepEqual(imageRefs[0], imageRefs[1]);
    const images = reopened.context.enumerateIndirectObjects().filter(([, object]) => object instanceof upstream.PDFRawStream && object.dict.get(upstream.PDFName.of('Subtype'))?.toString() === '/Image');
    assert.equal(images.length, 1);
  }
});

test('an unresolved source resource fails the copy without changing the destination', async () => {
  const original = await upstream.PDFDocument.create();
  const page = original.addPage();
  page.node.set(upstream.PDFName.of('Private'), upstream.PDFRef.of(9999));
  const source = await PDFDocument.load(await original.save({ useObjectStreams: false }));
  const destination = await PDFDocument.create();
  destination.addPage([100, 100]);
  const before = await destination.save();
  await assert.rejects(destination.copyPages(source, [0]), /MissingPdfObject/);
  assert.deepEqual(await destination.save(), before);
  assert.equal(destination.getPageCount(), 1);
});

test('repeated copyPages from one source see every change made to the source in between', async () => {
  const { PDFName, PDFNumber } = require('..');
  const source = await PDFDocument.create();
  source.addPage([200, 300]);
  const target = await PDFDocument.create();
  const sizes = async () => {
    const [page] = await target.copyPages(source, [0]);
    target.addPage(page);
    const reopened = await upstream.PDFDocument.load(await target.save());
    const last = reopened.getPage(reopened.getPageCount() - 1);
    return [last.getWidth(), last.node.get(upstream.PDFName.of('Marker'))?.toString()];
  };
  assert.deepEqual(await sizes(), [200, undefined]);
  assert.deepEqual(await sizes(), [200, undefined]);
  source.getPage(0).setWidth(250);
  assert.deepEqual(await sizes(), [250, undefined]);
  // A JS-side edit of a borrowed native object (no native call until flush).
  source.getPage(0).node.set(PDFName.of('Marker'), PDFNumber.of(7));
  assert.deepEqual(await sizes(), [250, '7']);
  source.getPage(0).drawText('later', { font: await source.embedFont(StandardFonts.Helvetica) });
  const [copied] = await target.copyPages(source, [0]);
  target.addPage(copied);
  const text = Buffer.from(await target.save()).toString('latin1');
  assert.match(text, /\(later\) Tj|<[0-9A-F]+> Tj/);
});

test('copies from a loaded, unmodified source read edits the JS side made to the objects pages reach', async () => {
  const { PDFName, PDFString, PDFNumber, degrees } = require('..');
  const bytes = fs.readFileSync(path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs', 'with_annots.pdf'));
  const copyFirst = async source => {
    const target = await PDFDocument.create();
    const [page] = await target.copyPages(source, [0]);
    target.addPage(page);
    return (await upstream.PDFDocument.load(await target.save())).getPage(0);
  };
  const annotation = page => page.node.Annots().lookup(0);

  // An edited annotation: only the annotation object changes, the page does not.
  const edited = await PDFDocument.load(bytes);
  annotation(edited.getPage(0)).set(PDFName.of('Contents'), PDFString.of('edited in JS'));
  const copiedAnnotation = annotation(await copyFirst(edited));
  assert.equal(copiedAnnotation.lookup(upstream.PDFName.of('Contents')).decodeText(), 'edited in JS');

  // Page geometry changed natively, and a page dictionary changed in JS.
  const resized = await PDFDocument.load(bytes);
  resized.getPage(0).setSize(300, 400);
  resized.getPage(0).setRotation(degrees(90));
  const page = await copyFirst(resized);
  assert.deepEqual([page.getWidth(), page.getHeight(), page.getRotation().angle], [300, 400, 90]);
  const marked = await PDFDocument.load(bytes);
  marked.getPage(0).node.set(PDFName.of('Marker'), PDFNumber.of(3));
  assert.equal((await copyFirst(marked)).node.get(upstream.PDFName.of('Marker')).toString(), '3');

  // Unmodified (but with updated metadata), the copy equals one from a document saved first.
  const plain = await PDFDocument.load(bytes);
  const resaved = await PDFDocument.load(await (await PDFDocument.load(bytes)).save());
  const [a, b] = [await copyFirst(plain), await copyFirst(resaved)];
  assert.equal(annotation(a).lookup(upstream.PDFName.of('Contents'))?.decodeText?.(), annotation(b).lookup(upstream.PDFName.of('Contents'))?.decodeText?.());
  assert.equal(a.node.lookup(upstream.PDFName.of('Annots')).size(), b.node.lookup(upstream.PDFName.of('Annots')).size());
});

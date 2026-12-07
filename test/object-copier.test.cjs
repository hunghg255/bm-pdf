'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

// A page tree whose leaves inherit Resources, MediaBox, CropBox and Rotate
// from different ancestors, with a shared content stream.
async function fixture() {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([200, 100]);
  page.drawRectangle({ x: 1, y: 2, width: 3, height: 4 });
  const second = document.addPage([300, 300]);
  second.drawCircle({ x: 50, y: 50, size: 10 });
  const key = upstream.PDFName.of;
  const pages = document.catalog.Pages();
  pages.set(key('Rotate'), upstream.PDFNumber.of(90));
  pages.set(key('CropBox'), document.context.obj([0, 0, 50, 50]));
  for (const leaf of [page.node, second.node]) leaf.delete(key('MediaBox'));
  pages.set(key('MediaBox'), document.context.obj([0, 0, 400, 500]));
  return document.save({ useObjectStreams: false });
}

async function report(implementation, bytes, edit) {
  const source = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
  const destination = await implementation.PDFDocument.create({ updateMetadata: false });
  const copies = await destination.copyPages(source, source.getPageIndices());
  if (edit) {
    // In-place edit of a lent stream after it was copied: the copy keeps the
    // bytes it had, the source saves the edit.
    const contents = source.getPage(0).node.Contents();
    const stream = contents instanceof implementation.PDFArray ? source.context.lookup(contents.get(0)) : contents;
    stream.getContents()[0] = 'Z'.charCodeAt(0);
  }
  for (const copy of copies) destination.addPage(copy);
  // Native pages carry their inherited attributes from load on, so the
  // source is compared by its content streams only.
  const out = [];
  for (const [index, document] of [destination, source].entries()) {
    const parsed = await upstream.PDFDocument.load(await document.save({ useObjectStreams: false }), { updateMetadata: false });
    out.push(parsed.getPages().map(page => {
      const node = page.node;
      const name = upstream.PDFName.of;
      const contents = node.Contents();
      const streams = contents instanceof upstream.PDFArray ? contents.asArray().map(ref => parsed.context.lookup(ref)) : [contents];
      return index === 1 ? { first: streams.map(stream => stream.contents[0]) } : {
        inherited: ['MediaBox', 'CropBox', 'Rotate', 'Resources'].map(entry => String(node.get(name(entry)) !== undefined && parsed.context.lookup(node.get(name(entry))))),
        first: streams.map(stream => stream.contents[0]),
      };
    }));
  }
  return out;
}

test('copied pages carry inherited attributes and match upstream', async () => {
  const bytes = await fixture();
  for (const edit of [false, true]) {
    assert.deepEqual(await report(native, bytes, edit), await report(upstream, bytes, edit));
  }
});

test('direct PDFObjectCopier copies of a page leaf match upstream', async () => {
  const bytes = await fixture();
  const reports = [];
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
    const destination = await implementation.PDFDocument.create({ updateMetadata: false });
    const copier = implementation.PDFObjectCopier.for(source.context, destination.context);
    const node = source.getPage(1).node;
    const first = copier.copy(node);
    const second = copier.copy(node);
    const name = implementation.PDFName.of;
    reports.push([
      first === second,
      first.get(name('Contents')) === second.get(name('Contents')),
      first.get(name('Rotate')).asNumber(),
      String(first.lookup(name('MediaBox'))),
      String(first.lookup(name('CropBox'))),
      first.has(name('Parent')),
    ]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

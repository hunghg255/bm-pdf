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

// The engine copies references between two documents; the JS copier
// (session 0) is the reference behaviour.
async function copyAll(bytes, native_, pages) {
  const source = await native.PDFDocument.load(bytes, { updateMetadata: false });
  const destination = await native.PDFDocument.create({ updateMetadata: false });
  const copier = native.PDFObjectCopier.for(source.context, destination.context);
  assert.equal(Boolean(copier.session), true);
  if (!native_) copier.session = 0;
  const refs = [];
  for (let index = 0; index < Math.min(pages, source.getPageCount()); index++) refs.push(String(destination.context.register(copier.copy(source.getPage(index).node))));
  return { refs, bytes: Buffer.from(await destination.save({ useObjectStreams: false })), destination };
}

test('native reference copies are numbered and saved exactly as the JS copier does', async () => {
  const { readFileSync } = require('node:fs');
  for (const name of ['us_constitution.pdf', 'with_annots.pdf', 'fancy_fields.pdf', 'with_cropbox.pdf', 'with_large_page_count.pdf']) {
    const bytes = readFileSync(`${__dirname}/../reference/pdf-lib/assets/pdfs/${name}`);
    const fast = await copyAll(bytes, true, 12);
    const slow = await copyAll(bytes, false, 12);
    assert.deepEqual(fast.refs, slow.refs, name);
    assert.ok(fast.bytes.equals(slow.bytes), name);
  }
});

test('native reference copies follow long chains, cycles and missing objects, and read back', async () => {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage();
  const { context } = document;
  // A 1000-long linked list (the JS copier recurses per link) whose last item points back to the first, and
  // a reference to an object that does not exist.
  const refs = Array.from({ length: 1000 }, () => context.nextRef());
  refs.forEach((ref, index) => context.assign(ref, context.obj({ Index: index, Next: refs[(index + 1) % refs.length], Text: upstream.PDFString.of(`item ${index}`) })));
  page.node.set(upstream.PDFName.of('Chain'), refs[0]);
  page.node.set(upstream.PDFName.of('Missing'), upstream.PDFRef.of(90000));
  const bytes = await document.save({ useObjectStreams: false });
  const reports = [];
  for (const nativePath of [true, false]) {
    const { refs: pages, bytes: saved, destination } = await copyAll(bytes, nativePath, 1);
    const copied = destination.context.lookup(pages[0] && native.PDFRef.of(Number(pages[0].split(' ')[0])));
    let item = copied.lookup(native.PDFName.of('Chain'));
    const seen = [];
    for (let step = 0; step < 3; step++) { seen.push(item.lookup(native.PDFName.of('Index')).asNumber(), item.lookup(native.PDFName.of('Text')).decodeText()); item = item.lookup(native.PDFName.of('Next')); }
    reports.push([pages, seen, String(copied.get(native.PDFName.of('Missing'))), destination.context.lookup(copied.get(native.PDFName.of('Missing'))), saved.length]);
  }
  assert.deepEqual(reports[0], reports[1]);
});

test('native reference copies see JS edits to lent and new source objects', async () => {
  const { readFileSync } = require('node:fs');
  const bytes = readFileSync(`${__dirname}/../reference/pdf-lib/assets/pdfs/with_annots.pdf`);
  const reports = [];
  for (const nativePath of [true, false]) {
    const source = await native.PDFDocument.load(bytes, { updateMetadata: false });
    const destination = await native.PDFDocument.create({ updateMetadata: false });
    const copier = native.PDFObjectCopier.for(source.context, destination.context);
    if (!nativePath) copier.session = 0;
    const page = source.getPage(0).node;
    const name = native.PDFName.of;
    // An indirect object lent out and edited in JS, and one created in JS.
    const annots = page.lookup(name('Annots'), native.PDFArray);
    const annotation = source.context.lookup(annots.get(0), native.PDFDict);
    annotation.set(name('Edited'), native.PDFString.of('yes'));
    const created = source.context.register(source.context.obj({ Created: [1, 2.5, 'Three'] }));
    annotation.set(name('Created'), created);
    const first = copier.copy(page);
    // Edited again after the first copy: copies already made keep what they had.
    annotation.set(name('Later'), native.PDFNumber.of(7));
    const second = copier.copy(annots.get(0));
    destination.context.register(first);
    const saved = Buffer.from(await destination.save({ useObjectStreams: false })).toString('latin1');
    reports.push([String(second), /\/Edited \(yes\)/.test(saved), /\/Three/.test(saved), /\/Later/.test(saved), saved.length]);
  }
  assert.deepEqual(reports[0], reports[1]);
  assert.deepEqual(reports[0].slice(1, 4), [true, true, false]);
});

// copier.copy(page) of an unedited page read from the source is one engine
// call; an edited page, or edits to what it reaches, are copied as JS sees
// them.
test('page copies follow JS edits to the page and what it references', async () => {
  const bytes = await fixture();
  const name = native.PDFName.of;
  const results = [];
  for (const engine of [true, false]) {
    const source = await native.PDFDocument.load(bytes, { updateMetadata: false });
    const destination = await native.PDFDocument.create({ updateMetadata: false });
    const copier = native.PDFObjectCopier.for(source.context, destination.context);
    if (!engine) copier.session = 0;
    const first = source.getPage(0).node;
    first.set(name('Rotate'), native.PDFNumber.of(180));
    const second = source.getPage(1).node;
    const resources = source.context.lookup(second.get(name('Resources')));
    if (resources) resources.set(name('Edited'), native.PDFBool.True);
    const copies = [copier.copy(first), copier.copy(second), copier.copy(second)];
    assert.equal(copies[1] === copies[2], false);
    for (const copy of copies) destination.context.register(copy);
    results.push(Buffer.from(await destination.save({ useObjectStreams: false })).toString('latin1'));
    assert.match(results[results.length - 1], /\/Rotate 180/);
    assert.match(results[results.length - 1], /\/Edited true/);
  }
  assert.equal(results[0], results[1]);
});

test('a page copy takes inherited entries in place of null ones, as upstream', async () => {
  const texts = [];
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.create({ updateMetadata: false });
    const destination = await implementation.PDFDocument.create({ updateMetadata: false });
    const context = source.context;
    const name = implementation.PDFName.of;
    const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
    const parent = implementation.PDFPageTree.withContext(context);
    parent.set(name('Resources'), context.obj({ Font: { F1: font } }));
    parent.set(name('MediaBox'), context.obj([0, 0, 10, 20]));
    parent.set(name('Rotate'), context.obj(90));
    const page = implementation.PDFPageLeaf.fromMapWithContext(new Map(), context);
    page.set(name('Type'), name('Page'));
    page.set(name('Resources'), implementation.PDFNull);
    page.set(name('Parent'), context.register(parent));
    page.set(name('Contents'), context.register(context.flateStream('q Q')));
    page.set(name('CropBox'), implementation.PDFNull);
    const copy = implementation.PDFObjectCopier.for(context, destination.context).copy(page);
    // The destinations number their own objects differently.
    texts.push(copy.toString().replace(/\d+ 0 R/g, 'R').replace(/\s+/g, ' '));
  }
  assert.equal(texts[1], texts[0]);
});

// With every page read first, the first copies reach pages JS has lent out:
// the engine stops for JS to check them and then carries on with the copy
// it numbered (or numbers again, after edits).
test('page copies that reach pages read beforehand are numbered as the JS copier does', async () => {
  const { readFileSync } = require('node:fs');
  for (const name of ['with_large_page_count.pdf', 'with_annots.pdf', 'us_constitution.pdf']) {
    const bytes = readFileSync(`${__dirname}/../reference/pdf-lib/assets/pdfs/${name}`);
    const results = [];
    for (const [nativePath, edit] of [[true, false], [false, false], [true, true], [false, true]]) {
      const source = await native.PDFDocument.load(bytes, { updateMetadata: false });
      const destination = await native.PDFDocument.create({ updateMetadata: false });
      const copier = native.PDFObjectCopier.for(source.context, destination.context);
      if (!nativePath) copier.session = 0;
      const nodes = source.getPages().map(page => page.node);
      // An edit to a page the first copies reach, but not to those copied.
      if (edit) nodes[nodes.length - 1].set(native.PDFName.of('Edited'), native.PDFNumber.of(1));
      const refs = nodes.slice(0, 3).map(node => String(destination.context.register(copier.copy(node))));
      results.push({ refs, bytes: Buffer.from(await destination.save({ useObjectStreams: false })) });
    }
    for (const [fast, slow] of [[results[0], results[1]], [results[2], results[3]]]) {
      assert.deepEqual(fast.refs, slow.refs, name);
      assert.ok(fast.bytes.equals(slow.bytes), name);
    }
  }
});

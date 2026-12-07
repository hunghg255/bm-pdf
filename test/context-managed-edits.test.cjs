'use strict';

// Low-level PDFContext edits of objects the engine manages (pages, the
// catalog, the page tree, fonts, images and objects it generates), checked
// against what pdf-lib writes for the same calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

const implementations = [['pdf-lib', upstream], ['bm-pdf', native]];

async function reparse(document) {
  return upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
}

function contentText(parsed, pageIndex) {
  const contents = parsed.getPage(pageIndex).node.Contents();
  const streams = contents instanceof upstream.PDFArray ? contents.asArray().map(item => parsed.context.lookup(item)) : [contents];
  return streams.map(stream => Buffer.from(upstream.decodePDFRawStream(stream).decode()).toString('latin1')).join('\n');
}

test('replacing a page\'s Contents through its node is written as pdf-lib writes it', async () => {
  for (const [name, lib] of implementations) {
    const document = await lib.PDFDocument.create({ updateMetadata: false });
    const page = document.addPage([200, 200]);
    page.drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
    const stream = document.context.flateStream('0 0 1 rg 5 5 50 50 re f');
    page.node.set(lib.PDFName.of('Contents'), document.context.register(stream));
    const parsed = await reparse(document);
    assert.equal(contentText(parsed, 0).trim(), '0 0 1 rg 5 5 50 50 re f', name);
  }
});

test('a leaf pushed onto the page tree becomes a page', async () => {
  for (const [name, lib] of implementations) {
    const document = await lib.PDFDocument.create({ updateMetadata: false });
    document.addPage([100, 100]);
    const tree = document.catalog.Pages();
    const treeRef = document.catalog.get(lib.PDFName.of('Pages'));
    const leaf = lib.PDFPageLeaf.withContextAndParent(document.context, treeRef);
    leaf.set(lib.PDFName.of('MediaBox'), document.context.obj([0, 0, 300, 400]));
    tree.pushLeafNode(document.context.register(leaf));
    const parsed = await reparse(document);
    assert.equal(parsed.getPageCount(), 2, name);
    assert.deepEqual(parsed.getPage(1).getSize(), { width: 300, height: 400 }, name);
  }
});

test('page tree and catalog entries edited in place are kept', async () => {
  for (const [name, lib] of implementations) {
    const document = await lib.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    document.catalog.Pages().set(lib.PDFName.of('Custom'), lib.PDFString.of('tree'));
    document.catalog.set(lib.PDFName.of('PageLayout'), lib.PDFName.of('TwoColumnLeft'));
    const parsed = await reparse(document);
    assert.equal(parsed.catalog.Pages().lookup(upstream.PDFName.of('Custom')).decodeText(), 'tree', name);
    assert.equal(parsed.catalog.lookup(upstream.PDFName.of('PageLayout')).toString(), '/TwoColumnLeft', name);
  }
});

test('a loaded document keeps its page tree number', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  const treeRef = source.catalog.get(upstream.PDFName.of('Pages'));
  const document = await native.PDFDocument.load(await source.save(), { updateMetadata: false });
  const selected = native.PDFRef.of(treeRef.objectNumber, treeRef.generationNumber);
  assert.equal(String(document.catalog.get(native.PDFName.of('Pages'))), String(selected));
  assert.ok(document.context.lookup(selected) instanceof native.PDFPageTree);
  assert.throws(() => document.context.delete(selected), /page tree cannot be deleted/);
  const parsed = await reparse(document);
  assert.equal(String(parsed.catalog.get(upstream.PDFName.of('Pages'))), String(treeRef));
});

test('an embedded font edited from the context keeps the edit across saves', async () => {
  for (const [name, lib] of implementations) {
    const document = await lib.PDFDocument.create({ updateMetadata: false });
    const font = await document.embedFont(lib.StandardFonts.Helvetica);
    document.addPage().drawText('Hi', { font });
    await document.save();
    document.context.lookup(font.ref, lib.PDFDict).set(lib.PDFName.of('Marked'), lib.PDFBool.True);
    for (let round = 0; round < 2; round++) {
      const parsed = await reparse(document);
      assert.equal(parsed.context.lookup(upstream.PDFRef.of(font.ref.objectNumber, 0)).lookup(upstream.PDFName.of('Marked')), upstream.PDFBool.True, `${name} round ${round}`);
    }
  }
});

test('an object the engine generates can be edited; it is stored from then on', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([200, 200]);
  page.drawText('generated');
  const contents = page.node.Contents();
  const reference = contents instanceof native.PDFArray ? contents.get(0) : page.node.get(native.PDFName.of('Contents'));
  assert.ok(reference instanceof native.PDFRef);
  const stream = document.context.flateStream('0 1 0 rg 0 0 10 10 re f');
  document.context.assign(reference, stream);
  const parsed = await reparse(document);
  assert.match(contentText(parsed, 0), /0 1 0 rg 0 0 10 10 re f/);
  assert.ok(parsed.context.largestObjectNumber < 2 ** 30, 'generated numbers do not leak into the file');
  assert.throws(() => document.context.assign(native.PDFRef.of(2 ** 30 + 12345, 0), native.PDFNull), RangeError);
});

test('deleting a page object removes the page; the catalog cannot be deleted', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  document.addPage([100, 100]);
  const second = document.addPage([200, 200]);
  assert.equal(document.context.delete(second.ref), true);
  assert.equal(document.context.lookup(second.ref), undefined);
  const parsed = await reparse(document);
  assert.equal(parsed.getPageCount(), 1);
  assert.equal(document.getPageCount(), 1);
  assert.throws(() => document.context.delete(document.context.trailerInfo.Root), /catalog cannot be deleted/);
});

test('assigning a dictionary over a page replaces its entries', async () => {
  for (const [name, lib] of implementations) {
    const document = await lib.PDFDocument.create({ updateMetadata: false });
    const page = document.addPage([100, 100]);
    const treeRef = document.catalog.get(lib.PDFName.of('Pages'));
    document.context.assign(page.ref, document.context.obj({ Type: 'Page', Parent: treeRef, MediaBox: [0, 0, 321, 123] }));
    const parsed = await reparse(document);
    assert.deepEqual(parsed.getPage(0).getSize(), { width: 321, height: 123 }, name);
  }
});

test('one generation of an object number is live at a time', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  const first = document.context.register(document.context.obj({ Generation: 0 }));
  const other = native.PDFRef.of(first.objectNumber, 1);
  document.context.assign(other, document.context.obj({ Generation: 1 }));
  assert.equal(document.context.lookup(first), undefined);
  assert.equal(document.context.lookup(other, native.PDFDict).lookup(native.PDFName.of('Generation')).asNumber(), 1);
  const parsed = await reparse(document);
  assert.equal(parsed.context.lookup(upstream.PDFRef.of(first.objectNumber, 1)).lookup(upstream.PDFName.of('Generation')).asNumber(), 1);
});

test('inheritable entries set on the page tree reach pages as in pdf-lib', async () => {
  const keys = ['Rotate', 'MediaBox', 'CropBox'];
  const effective = (parsed) => parsed.getPages().map(page => keys.map(key => {
    const value = page.node.getInheritableAttribute(upstream.PDFName.of(key));
    const resolved = value instanceof upstream.PDFRef ? parsed.context.lookup(value) : value;
    return `${key}=${resolved ? resolved.toString().replace(/\s+/g, ' ') : '-'}`;
  }).join(' '));
  async function scenario(lib, load) {
    let document = await lib.PDFDocument.create({ updateMetadata: false });
    document.addPage([100, 200]);
    document.addPage([300, 400]).setRotation(lib.degrees(180));
    document.addPage([50, 50]).setCropBox(0, 0, 10, 10);
    if (load) document = await lib.PDFDocument.load(await document.save(), { updateMetadata: false });
    const tree = document.catalog.Pages();
    tree.set(lib.PDFName.of('Rotate'), lib.PDFNumber.of(90));
    tree.set(lib.PDFName.of('MediaBox'), document.context.obj([0, 0, 500, 600]));
    tree.set(lib.PDFName.of('CropBox'), document.context.obj([0, 0, 20, 30]));
    const live = [document.getPages().map(page => page.getRotation().angle)];
    document.addPage([10, 10]);
    live.push(document.getPage(3).getRotation().angle);
    document.getPage(1).node.delete(lib.PDFName.of('Rotate'));
    live.push(document.getPages().map(page => page.getRotation().angle));
    const parsed = await reparse(document);
    const reloaded = await lib.PDFDocument.load(await document.save(), { updateMetadata: false });
    const target = await lib.PDFDocument.create({ updateMetadata: false });
    for (const page of await target.copyPages(reloaded, [0, 1])) target.addPage(page);
    const copies = await reparse(target);
    return { live, saved: effective(parsed), reloaded: reloaded.getPages().map(page => page.getRotation().angle), copies: effective(copies) };
  }
  for (const load of [false, true]) {
    assert.deepEqual(await scenario(native, load), await scenario(upstream, load), `load: ${load}`);
  }
  const document = await native.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage();
  document.catalog.Pages().set(native.PDFName.of('Rotate'), native.PDFNumber.of(270));
  assert.equal(page.getRotation().angle, 270);
  document.catalog.Pages().delete(native.PDFName.of('Rotate'));
  assert.equal(page.getRotation().angle, 0);
});

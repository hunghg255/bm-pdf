'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { makePng } = require('./image-fixtures.cjs');

const name = value => upstream.PDFName.of(value);
const forms = document => document.context.enumerateIndirectObjects().filter(([, value]) => value instanceof upstream.PDFRawStream && value.dict.get(name('Subtype'))?.toString() === '/Form');
const text = stream => Buffer.from(upstream.decodePDFRawStream(stream).decode()).toString();
const numericArray = (stream, key) => stream.dict.lookup(name(key), upstream.PDFArray).asArray().map(value => value.asNumber());

async function sourceFixture() {
  const document = await upstream.PDFDocument.create();
  const font = await document.embedFont(upstream.StandardFonts.Helvetica);
  const image = await document.embedPng(makePng({ width: 2, height: 2, pixel: () => [255, 20, 30, 128] }));
  for (const index of [0, 1]) {
    const page = document.addPage([200, 150]);
    page.setMediaBox(10, 20, 200, 150);
    page.setCropBox(20, 30, 130, 100);
    page.setRotation(upstream.degrees(90));
    page.drawText(`Source ${index}`, { x: 30, y: 80, size: 16, font });
    page.drawImage(image, { x: 30, y: 25, width: 50, height: 30 });
    page.drawRectangle({ x: 80, y: 25, width: 20, height: 30, color: upstream.rgb(0, 0.4, 0.9), opacity: 0.4 });
  }
  return document.save();
}

test('embedded pages preserve bounding boxes, matrices, selected order and shared resource graphs', async () => {
  const bytes = await sourceFixture();
  const outputs = [];
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.load(bytes);
    const document = await implementation.PDFDocument.create();
    const box = { left: 25, bottom: 30, right: 165, top: 130 };
    const matrix = [0.5, 0.2, -0.1, 0.8, 4, 9];
    const embedded = await document.embedPages([source.getPage(1), source.getPage(0), source.getPage(1)], [box, undefined, box], [undefined, matrix]);
    assert.deepEqual(embedded.map(page => page.size()), [{ width: 140, height: 100 }, { width: 200, height: 150 }, { width: 140, height: 100 }]);
    assert.deepEqual(embedded[0].scale(0.5), { width: 70, height: 50 });
    const page = document.addPage();
    for (const form of embedded) page.drawPage(form);
    const parsed = await upstream.PDFDocument.load(await document.save());
    const values = forms(parsed).map(([, stream]) => ({ box: numericArray(stream, 'BBox'), matrix: numericArray(stream, 'Matrix'), text: /536F7572636520(3[01])/.exec(text(stream))?.[1] }));
    outputs.push(values);
    const imageRefs = forms(parsed).map(([, stream]) => {
      const resources = parsed.context.lookup(stream.dict.get(name('Resources')), upstream.PDFDict);
      return resources.lookup(name('XObject'), upstream.PDFDict).entries().find(([, reference]) => parsed.context.lookup(reference).dict.get(name('Subtype'))?.toString() === '/Image')[1].toString();
    });
    assert.equal(new Set(imageRefs).size, 1);
  }
  assert.deepEqual(outputs[1], outputs[0]);
});

test('same-document embedding observes edits until embed/flush/save while foreign pages are snapshots', async () => {
  const outputs = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const source = document.addPage([200, 150]);
    source.drawText('Before');
    const embedded = await document.embedPage(source);
    source.drawText('During');
    await embedded.embed();
    source.drawText('After');
    const output = document.addPage();
    output.drawPage(embedded);
    const parsed = await upstream.PDFDocument.load(await document.save());
    const stream = forms(parsed)[0][1];
    const content = text(stream);
    assert.match(content, /4265666[fF]7265/);
    assert.match(content, /447572696[eE]67/);
    assert.doesNotMatch(content, /4166746572/);
    const foreign = await implementation.PDFDocument.create();
    const external = await foreign.embedPage(source);
    source.drawText('Late');
    foreign.addPage().drawPage(external);
    const copy = await upstream.PDFDocument.load(await foreign.save());
    assert.doesNotMatch(text(forms(copy)[0][1]), /4[cC]617465/);
    const saved = await document.save();
    source.drawText('Later');
    const savedAgain = await document.save();
    outputs.push([numericArray(stream, 'BBox'), text(forms(await upstream.PDFDocument.load(saved))[0][1]) === text(forms(await upstream.PDFDocument.load(savedAgain))[0][1])]);
  }
  assert.deepEqual(outputs[1], outputs[0]);
});

test('embedPdf accepts byte views, base64, ArrayBuffer and documents and detached source pages', async () => {
  const bytes = await sourceFixture();
  const donor = await native.PDFDocument.load(bytes);
  const removed = donor.getPage(1);
  donor.removePage(1);
  const document = await native.PDFDocument.create();
  const detached = await document.embedPage(removed);
  const page = document.addPage();
  page.drawPage(detached);
  const padding = Buffer.concat([Buffer.from('head'), Buffer.from(bytes), Buffer.from('tail')]);
  const view = padding.subarray(4, padding.length - 4);
  for (const input of [view, Buffer.from(bytes).toString('base64'), Uint8Array.from(bytes).buffer, donor]) {
    const [embedded] = await document.embedPdf(input);
    page.drawPage(embedded, { xScale: 0.2, yScale: 0.3 });
  }
  const loaded = await native.PDFDocument.load(await document.save());
  const [nested] = await loaded.embedPdf(await document.save());
  loaded.getPage(0).drawPage(nested, { width: 100, height: 100 });
  const copy = await loaded.copy();
  assert.equal((await upstream.PDFDocument.load(await copy.save())).getPageCount(), 1);
});

test('explicit embedding freezes only its content and retains pending nested form references', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const first = document.addPage([200, 150]);
    first.drawText('Initial');
    const inner = await document.embedPage(first);
    const second = document.addPage([200, 150]);
    second.drawPage(inner);
    const outer = await document.embedPage(second);
    const blank = document.addPage([100, 100]);
    const unrelated = await document.embedPage(blank);
    await outer.embed();
    first.drawText('Nested late');
    blank.drawText('Now valid');
    await unrelated.embed();
    await document.flush();
    first.drawText('Too late');
    document.addPage().drawPage(outer);
    const parsed = await upstream.PDFDocument.load(await document.save());
    const streams = forms(parsed);
    assert.equal(streams.length, 3);
    const innerForm = streams.find(([, stream]) => /496[eE]697469616[cC]/.test(text(stream)));
    assert.ok(innerForm);
    assert.match(text(innerForm[1]), /4[eE]6573746564206[cC]617465/);
    assert.doesNotMatch(text(innerForm[1]), /546[fF]6[fF]206[cC]617465/);
    const outerForm = streams.find(([, stream]) => / Do/.test(text(stream)));
    const resources = parsed.context.lookup(outerForm[1].dict.get(name('Resources')), upstream.PDFDict);
    assert.ok(resources.lookup(name('XObject'), upstream.PDFDict).entries().some(([, reference]) => reference.toString() === innerForm[0].toString()));
  }
});

test('content streams are decoded and newline-separated; missing contents fail at embedding time', async () => {
  const fixture = await upstream.PDFDocument.create();
  const source = fixture.addPage([100, 100]);
  source.node.set(name('Contents'), fixture.context.obj([
    fixture.context.register(fixture.context.flateStream('q\n1 0 0 rg\n% tail')),
    fixture.context.register(fixture.context.stream('10 10 30 30 re f\nQ')),
  ]));
  const bytes = await fixture.save();
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const [embedded] = await document.embedPdf(bytes);
    document.addPage().drawPage(embedded);
    const parsed = await upstream.PDFDocument.load(await document.save());
    assert.match(text(forms(parsed)[0][1]), /% tail\n10 10 30 30 re/);
    const blankSource = await implementation.PDFDocument.create();
    const blank = blankSource.addPage();
    const destination = await implementation.PDFDocument.create();
    const empty = await destination.embedPage(blank);
    await assert.rejects(empty.embed());
  }
});

test('content decoding resolves indirect filter arrays and decode parameters', async () => {
  const fixture = await upstream.PDFDocument.create();
  const page = fixture.addPage([100, 100]);
  const stream = fixture.context.flateStream('0 0 1 rg\n10 10 20 20 re f');
  stream.dict.set(name('Filter'), fixture.context.register(fixture.context.obj([fixture.context.register(name('FlateDecode'))])));
  stream.dict.set(name('DecodeParms'), fixture.context.register(fixture.context.obj([
    fixture.context.register(fixture.context.obj({ Predictor: fixture.context.register(upstream.PDFNumber.of(1)) })),
  ])));
  page.node.set(name('Contents'), fixture.context.obj([fixture.context.register(stream)]));
  const bytes = await fixture.save();
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const [embedded] = await document.embedPdf(bytes);
    document.addPage().drawPage(embedded);
    const parsed = await upstream.PDFDocument.load(await document.save());
    assert.match(text(forms(parsed)[0][1]), /0 0 1 rg\n10 10 20 20 re f/);
  }
});

test('embedding and drawPage reject invalid ownership, geometry and indices without mutation', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  page.drawText('Safe');
  const before = await document.save();
  await assert.rejects(document.embedPages([page, (await native.PDFDocument.create()).addPage()]));
  await assert.rejects(document.embedPage(page, { left: NaN, bottom: 0, right: 1, top: 1 }));
  await assert.rejects(document.embedPage(page, undefined, [1, 0]));
  await assert.rejects(document.embedPage(page, undefined, [1, 0, 0, 1, Infinity, 0]));
  await assert.rejects(document.embedPdf(document, [2]));
  assert.deepEqual(await document.save(), before);
  const foreign = await native.PDFDocument.create();
  const embedded = await foreign.embedPage(page);
  assert.throws(() => page.drawPage(embedded), /another document/);
  const own = await document.embedPage(page);
  await own.embed();
  const frozen = await document.save();
  for (const options of [{ opacity: 2 }, { xScale: Infinity }, { width: NaN }, { ySkew: { type: 'degrees', angle: Infinity } }]) assert.throws(() => page.drawPage(own, options));
  assert.deepEqual(await document.save(), frozen);
  assert.deepEqual(await document.embedPages([]), []);
});

test('embedded page render fixtures include crop, transforms, nesting, opacity and loaded resource collisions', async () => {
  mkdirSync('test-output', { recursive: true });
  const bytes = await sourceFixture();
  for (const [name, implementation] of [['native', native], ['upstream', upstream]]) {
    const document = await implementation.PDFDocument.create();
    const [full] = await document.embedPdf(bytes, [0]);
    const source = await implementation.PDFDocument.load(bytes);
    const cropped = await document.embedPage(source.getPage(1), { left: 25, bottom: 30, right: 140, top: 110 });
    const custom = await document.embedPage(source.getPage(0), undefined, [0.9, 0.1, -0.2, 0.9, 0, 0]);
    const page = document.addPage([500, 500]);
    page.drawRectangle({ x: 0, y: 0, width: 500, height: 500, color: implementation.rgb(0.85, 0.9, 1) });
    page.drawPage(full, { x: 20, y: 300, width: 220, height: 165, xScale: 9, yScale: 9 });
    page.drawPage(cropped, { x: 270, y: 300, xScale: 1.2, yScale: 1.2, rotate: implementation.degrees(15), xSkew: implementation.degrees(8), ySkew: implementation.degrees(-3), opacity: 0.7, blendMode: implementation.BlendMode.Multiply });
    page.drawPage(custom, { x: 100, y: 50, xScale: 1.5, yScale: 1.1 });
    const loaded = await implementation.PDFDocument.load(await document.save());
    const [nested] = await loaded.embedPdf(await document.save());
    loaded.addPage([500, 500]).drawPage(nested, { width: 400, height: 400, x: 50, y: 50 });
    writeFileSync(`test-output/embedded-pages-${name}.pdf`, await loaded.save());
    assert.equal((await upstream.PDFDocument.load(await loaded.save())).getPageCount(), 2);
  }
});

test('pages reaching long reference chains embed and copy (chains are not nesting)', async () => {
  const upstream = require('pdf-lib');
  const bm = require('..');
  const { PDFDocument, PDFName } = upstream;
  const source = await PDFDocument.create();
  const page = source.addPage([200, 200]);
  page.drawRectangle({ x: 10, y: 10, width: 50, height: 50 });
  // A 400-long /Next chain, like annotation or bead lists, hanging off the page.
  let next;
  for (let index = 0; index < 400; index++) {
    const dictionary = source.context.obj({ Index: index });
    if (next) dictionary.set(PDFName.of('Next'), next);
    next = source.context.register(dictionary);
  }
  page.node.set(PDFName.of('Chain'), next);
  const bytes = await source.save();
  const chainLength = (document, start) => {
    let count = 0;
    for (let item = document.context.lookup(start); item; item = item.get(PDFName.of('Next')) && document.context.lookup(item.get(PDFName.of('Next')))) count++;
    return count;
  };

  const donor = await bm.PDFDocument.load(bytes);
  const target = await bm.PDFDocument.create();
  const embedded = await target.embedPage(donor.getPage(0));
  target.addPage([200, 200]).drawPage(embedded);
  const [copied] = await target.copyPages(donor, [0]);
  target.addPage(copied);
  const saved = await PDFDocument.load(await target.save());
  assert.equal(saved.getPageCount(), 2);
  assert.equal(chainLength(saved, saved.getPage(1).node.get(PDFName.of('Chain'))), 400);
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

function pageContent(document, index = 0) {
  const raw = document.getPage(index).node.Contents();
  if (!raw) return '';
  const values = raw instanceof upstream.PDFArray ? raw.asArray() : [raw];
  return values.map(ref => Buffer.from(upstream.decodePDFRawStream(document.context.lookup(ref)).decode()).toString('latin1')).join('\n');
}

function multiply(left, right) {
  return [left[0] * right[0] + left[2] * right[1], left[1] * right[0] + left[3] * right[1], left[0] * right[2] + left[2] * right[3], left[1] * right[2] + left[3] * right[3], left[0] * right[4] + left[2] * right[5] + left[4], left[1] * right[4] + left[3] * right[5] + left[5]];
}

function origins(source) {
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const positions = [];
  for (const line of source.split('\n')) {
    const parts = line.trim().split(/\s+/);
    const operator = parts.pop();
    const values = parts.map(Number);
    if (operator === 'q') stack.push([...matrix]);
    if (operator === 'Q') matrix = stack.pop();
    if (operator === 'cm') matrix = multiply(matrix, values);
    if (operator === 'm') positions.push([matrix[0] * values[0] + matrix[2] * values[1] + matrix[4], matrix[1] * values[0] + matrix[3] * values[1] + matrix[5]]);
  }
  assert.equal(stack.length, 0);
  return positions;
}

test('content transforms include later drawing until resetPosition, matching upstream stream scope', async () => {
  const actual = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([300, 400]);
    page.drawRectangle({ x: 10, y: 20, width: 2, height: 2 });
    page.translateContent(100, 50);
    page.drawRectangle({ x: 30, y: 40, width: 2, height: 2 });
    page.resetPosition();
    page.drawRectangle({ x: 5, y: 5, width: 2, height: 2 });
    page.scaleContent(2, 3);
    page.drawRectangle({ x: 7, y: 8, width: 2, height: 2 });
    page.resetPosition();
    page.drawRectangle({ x: 9, y: 10, width: 2, height: 2 });
    actual.push(origins(pageContent(await upstream.PDFDocument.load(await document.save()))));
  }
  assert.deepEqual(actual[1], actual[0]);
  assert.deepEqual(actual[1], [[220, 210], [260, 270], [10, 15], [14, 24], [9, 10]]);
});

test('transforms before any drawing, repeated resets, negative and zero content scales remain balanced', async () => {
  const outputs = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage();
    page.translateContent(10, 20);
    page.resetPosition();
    page.resetPosition();
    page.scaleContent(-2, 0);
    page.drawRectangle({ x: 3, y: 4 });
    outputs.push(origins(pageContent(await upstream.PDFDocument.load(await document.save()))));
  }
  assert.deepEqual(outputs[1], outputs[0]);
  assert.deepEqual(outputs[1], [[-6, 0]]);
});

test('page boxes, defaults, selective resizing and signed dimensions match upstream', async () => {
  const results = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([300, 400]);
    assert.deepEqual(page.getCropBox(), page.getMediaBox());
    page.setMediaBox(10, 20, 300, 400);
    page.setCropBox(10, 20, 300, 400);
    page.setBleedBox(11, 22, 100, 200);
    page.setTrimBox(10, 20, 300, 400);
    page.setArtBox(20, 30, 200, 250);
    page.setSize(500, 600);
    results.push(['Media', 'Crop', 'Bleed', 'Trim', 'Art'].map(name => page[`get${name}Box`]()));
    const loaded = await implementation.PDFDocument.load(await document.save());
    assert.deepEqual(['Media', 'Crop', 'Bleed', 'Trim', 'Art'].map(name => loaded.getPage(0)[`get${name}Box`]()), results.at(-1));
    loaded.getPage(0).setMediaBox(5, 6, -20, 0);
    const again = await implementation.PDFDocument.load(await loaded.save());
    assert.deepEqual(again.getPage(0).getMediaBox(), { x: 5, y: 6, width: -20, height: 0 });
  }
  assert.deepEqual(results[1], results[0]);
  assert.equal(results[1][1].width, 500);
  assert.equal(results[1][2].width, 100);
});

async function annotationFixture(useObjectStreams) {
  const document = await upstream.PDFDocument.create();
  const first = document.addPage([300, 400]);
  const second = document.addPage([300, 400]);
  first.drawRectangle({ x: 10, y: 20, width: 20, height: 10 });
  const sharedCoordinates = document.context.register(document.context.obj([10, 20, 30, 40]));
  const annotation = document.context.register(document.context.obj({
    Type: 'Annot', Subtype: 'Ink', Rect: [1, 2, 3, 4], RD: [2, 3, 4, 5], CL: [3, 4, 5, 6],
    Vertices: sharedCoordinates, L: sharedCoordinates, QuadPoints: [1, 2, 3, 4, 5, 6, 7, 8], InkList: [[1, 2, 3, 4], [5, 6, 7, 8]],
    P: first.ref, Keep: 42,
  }));
  first.node.set(upstream.PDFName.of('Annots'), document.context.obj([annotation]));
  second.node.set(upstream.PDFName.of('Annots'), document.context.obj([annotation]));
  return document.save({ useObjectStreams });
}

function annotationValues(document, index) {
  const annotation = document.getPage(index).node.Annots().lookup(0);
  const values = {};
  for (const key of ['Rect', 'RD', 'CL', 'Vertices', 'L', 'QuadPoints']) {
    const array = annotation.lookup(upstream.PDFName.of(key));
    values[key] = array.asArray().map((_, index) => array.lookup(index).asNumber());
  }
  const ink = annotation.lookup(upstream.PDFName.of('InkList'));
  values.InkList = ink.asArray().map((_, index) => {
    const array = ink.lookup(index);
    return array.asArray().map((_, offset) => array.lookup(offset).asNumber());
  });
  values.Keep = annotation.lookup(upstream.PDFName.of('Keep')).asNumber();
  return values;
}

test('annotation scaling preserves references and sequential alias mutations across source formats', async () => {
  for (const useObjectStreams of [false, true]) {
    const input = await annotationFixture(useObjectStreams);
    const outputs = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(input);
      document.getPage(0).scaleAnnotations(2, 3);
      document.getPage(1).scaleAnnotations(0.5, 2);
      const bytes = await document.save();
      if (implementation === native) assert.deepEqual(await document.save(), bytes);
      const parsed = await upstream.PDFDocument.load(bytes);
      outputs.push(annotationValues(parsed, 0));
      assert.deepEqual(annotationValues(parsed, 0), annotationValues(parsed, 1));
      const first = parsed.getPage(0).node.Annots().get(0).toString();
      assert.equal(first, parsed.getPage(1).node.Annots().get(0).toString());
    }
    assert.deepEqual(outputs[1], outputs[0]);
  }
});

test('whole-page scale adjusts size, matching boxes, content and annotations together', async () => {
  const input = await annotationFixture(true);
  const outputs = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input);
    const page = document.getPage(0);
    page.setCropBox(0, 0, 300, 400);
    page.scale(2, 0.5);
    page.drawRectangle({ x: 30, y: 40, width: 2, height: 2 });
    const parsed = await upstream.PDFDocument.load(await document.save());
    outputs.push({ size: parsed.getPage(0).getSize(), crop: parsed.getPage(0).getCropBox(), origins: origins(pageContent(parsed)), annotations: annotationValues(parsed, 0) });
  }
  assert.deepEqual(outputs[1], outputs[0]);
});

test('transformed content and annotations survive copy without changing donor or repeated saves', async () => {
  const source = await native.PDFDocument.load(await annotationFixture(true));
  const page = source.getPage(0);
  page.translateContent(20, 30);
  page.resetPosition();
  page.scaleAnnotations(2, 3);
  const before = await source.save();
  const target = await native.PDFDocument.create();
  const [copied] = await target.copyPages(source, [0]);
  target.addPage(copied);
  copied.scaleContent(2, 2);
  copied.resetPosition();
  copied.drawRectangle({ x: 5, y: 5, width: 2, height: 2 });
  const output = await upstream.PDFDocument.load(await target.save());
  assert.deepEqual(origins(pageContent(output)), [[60, 100], [5, 5]]);
  assert.deepEqual(await source.save(), before);
});

test('invalid scale and box updates are atomic', async () => {
  const document = await native.PDFDocument.load(await annotationFixture(false));
  const page = document.getPage(0);
  const before = await document.save();
  for (const action of [() => page.scale(Infinity, 1), () => page.scaleContent(NaN, 1), () => page.translateContent(1, NaN), () => page.scaleAnnotations(1e308, 1e308), () => page.setMediaBox(1e308, 0, 1e308, 100)]) {
    assert.throws(action);
    assert.deepEqual(await document.save(), before);
    assert.deepEqual(page.getSize(), { width: 300, height: 400 });
  }
});

test('scaling annotations through a detached page preserves shared annotation changes', async () => {
  const input = await annotationFixture(false);
  const values = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input);
    const removed = document.getPage(0);
    document.removePage(0);
    removed.scaleAnnotations(2, 3);
    const parsed = await upstream.PDFDocument.load(await document.save());
    values.push(annotationValues(parsed, 0));
  }
  assert.deepEqual(values[1], values[0]);
});

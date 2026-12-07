'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');
const { PDFDocument, rgb, grayscale, cmyk, degrees, radians, BlendMode, LineCapStyle } = native;

function content(document, pageIndex = 0) {
  const value = document.getPage(pageIndex).node.Contents();
  const streams = value instanceof upstream.PDFArray ? value.asArray() : [value];
  return streams.map(item => Buffer.from(upstream.decodePDFRawStream(document.context.lookup(item)).decode()).toString('latin1')).join('\n');
}

test('color constructors and component helpers match upstream values and validation', () => {
  for (const [name, args] of [['rgb', [0.1, 0.2, 0.3]], ['grayscale', [0.4]], ['cmyk', [0, 1, 0.2, 0.3]]]) {
    assert.deepEqual(native[name](...args), upstream[name](...args));
    assert.deepEqual(native.colorToComponents(native[name](...args)), upstream.colorToComponents(upstream[name](...args)));
  }
  for (const values of [[128], [10, 20, 30], [1, 2, 3, 4], [], undefined]) {
    assert.deepEqual(native.componentsToColor(values, 1 / 255), upstream.componentsToColor(values, 1 / 255));
  }
  for (const create of [() => grayscale(-1), () => cmyk(0, 0, 0, 2), () => rgb(NaN, 0, 0), () => native.colorToComponents({ type: 'bad' })]) assert.throws(create);
});

test('native drawing emits grayscale/CMYK and deduplicated opacity/blend resources', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([300, 400]);
  page.drawRectangle({ x: 10, y: 20, width: 50, height: 30, color: grayscale(0.4), borderColor: cmyk(1, 0, 0, 0), borderWidth: 2, opacity: 0.5, borderOpacity: 0.25, blendMode: BlendMode.Multiply });
  page.drawCircle({ x: 100, y: 100, size: 20, color: rgb(1, 0, 0), opacity: 0.5, borderOpacity: 0.25, blendMode: BlendMode.Multiply });
  page.setFontColor(cmyk(0, 1, 0, 0));
  page.drawText('CMYK text', { x: 20, y: 300, opacity: 0.75 });
  page.drawLine({ start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, color: grayscale(0.2), opacity: 0.6, dashArray: [3, 2], dashPhase: 1, lineCap: LineCapStyle.Round });
  const parsed = await upstream.PDFDocument.load(await document.save());
  const stream = content(parsed);
  assert.match(stream, /0\.4 g/);
  assert.match(stream, /1 0 0 0 K/);
  assert.match(stream, /0 1 0 0 k/);
  assert.match(stream, /0\.2 G/);
  assert.match(stream, /1 J\n\[3 2 \] 1 d/);
  const states = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('ExtGState'));
  assert.equal(states.entries().length, 3);
  const first = parsed.context.lookup(states.entries()[0][1]);
  assert.equal(first.lookup(upstream.PDFName.of('ca')).asNumber(), 0.5);
  assert.equal(first.lookup(upstream.PDFName.of('CA')).asNumber(), 0.25);
  assert.equal(first.lookup(upstream.PDFName.of('BM')).toString(), '/Multiply');
});

test('text transforms match upstream matrix coefficients; shape transforms and ellipse paths remain readable', async () => {
  const options = { x: 20, y: 150, rotate: degrees(30), xSkew: radians(0.1), ySkew: degrees(5) };
  const matrices = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    document.addPage([300, 400]).drawText('Transformed', options);
    const parsed = await upstream.PDFDocument.load(await document.save());
    const match = content(parsed).match(/([-\d.e+]+) ([-\d.e+]+) ([-\d.e+]+) ([-\d.e+]+) ([-\d.e+]+) ([-\d.e+]+) Tm/);
    assert.ok(match);
    matrices.push(match.slice(1).map(Number));
  }
  matrices[0].forEach((value, index) => assert.ok(Math.abs(value - matrices[1][index]) < 1e-12));
  const document = await PDFDocument.create();
  const page = document.addPage();
  page.drawEllipse({ x: 100, y: 100, xScale: 40, yScale: 20, rotate: degrees(90), color: grayscale(0.5) });
  page.drawSquare({ x: 50, y: 50, size: 20, rotate: degrees(45), xSkew: degrees(10), borderColor: rgb(1, 0, 0), borderWidth: 2, borderDashArray: [4, 2] });
  const stream = content(await upstream.PDFDocument.load(await document.save()));
  assert.equal((stream.match(/ c\n/g) || []).length, 4);
  assert.match(stream, /1 0 0 1 100 100 cm/);
  assert.match(stream, /\[4 2 \] 0 d/);
});

test('graphics state resource collisions stay isolated through load and copy', async () => {
  const document = await PDFDocument.create();
  document.addPage().drawRectangle({ opacity: 0.3 });
  const loaded = await PDFDocument.load(await document.save());
  loaded.getPage(0).drawRectangle({ opacity: 0.5, blendMode: BlendMode.Screen });
  const copied = await loaded.copy();
  copied.getPage(0).drawEllipse({ opacity: 0.7 });
  const parsed = await upstream.PDFDocument.load(await copied.save());
  const entries = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('ExtGState')).entries();
  assert.equal(entries.length, 3);
  const fills = entries.map(([, ref]) => parsed.context.lookup(ref).lookup(upstream.PDFName.of('ca')).asNumber()).sort();
  assert.deepEqual(fills, [0.3, 0.5, 0.7]);
  const names = entries.map(([name]) => name.toString());
  assert.equal(new Set(names).size, 3);
  const stream = content(parsed);
  names.forEach(name => assert.ok(stream.includes(`${name} gs`)));
});

test('invalid drawing is atomic for both content and graphics states', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage();
  const before = await document.save();
  const invalid = [
    () => page.drawText('你好', { opacity: 0.5 }),
    () => page.drawRectangle({ opacity: 2 }),
    () => page.drawEllipse({ borderOpacity: -1 }),
    () => page.drawRectangle({ rotate: degrees(NaN) }),
    () => page.drawLine({ start: { x: 0, y: 0 }, end: { x: 10, y: 10 }, dashArray: [0, 0], opacity: 0.5 }),
    () => page.drawRectangle({ borderLineCap: 4, opacity: 0.5 }),
    () => page.drawText('Invalid blend', { blendMode: 'Invalid' }),
  ];
  for (const draw of invalid) {
    assert.throws(draw);
    assert.deepEqual(await document.save(), before);
  }
});

test('shape paint operators and default fill follow pdf-lib for every color combination', async () => {
  const upstream = require('pdf-lib');
  const bm = require('..');
  const painted = async (library, method, options) => {
    const document = await library.PDFDocument.create();
    document.addPage([100, 100])[method](options);
    const saved = await upstream.PDFDocument.load(await document.save());
    const contents = saved.getPage(0).node.Contents();
    const streams = contents instanceof upstream.PDFArray ? contents.asArray().map(item => saved.context.lookup(item)) : [contents];
    const text = streams.map(item => Buffer.from(upstream.decodePDFRawStream(item).decode()).toString()).join('\n');
    // The paint operator, and whether fill/stroke colors were set.
    return [text.match(/\n(B|f|S|h)\nQ\n?$/m)?.[1], /\brg\n/.test(text), /\bRG\n/.test(text)];
  };
  const red = bm.rgb(1, 0, 0);
  const cases = [{}, { color: undefined }, { borderColor: undefined }, { color: red }, { borderColor: red },
    { color: red, borderWidth: 2 }, { color: red, borderColor: red }, { color: red, borderColor: red, borderWidth: 3 },
    { borderColor: red, borderWidth: 0 }, { color: undefined, borderColor: undefined, borderWidth: 4 }];
  for (const method of ['drawRectangle', 'drawSquare', 'drawEllipse', 'drawCircle']) {
    for (const options of cases) {
      const theirs = await painted(upstream, method, { ...options, ...(options.color ? { color: upstream.rgb(1, 0, 0) } : {}), ...(options.borderColor ? { borderColor: upstream.rgb(1, 0, 0) } : {}) });
      assert.deepEqual(await painted(bm, method, { ...options }), theirs, `${method} ${JSON.stringify(Object.keys(options))} ${JSON.stringify(options)}`);
    }
  }
});

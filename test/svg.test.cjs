'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

function stream(document) {
  return document.getPage(0).node.Contents().asArray().map(ref => Buffer.from(upstream.decodePDFRawStream(document.context.lookup(ref)).decode()).toString('latin1')).join('\n');
}

function pathCommands(source) {
  return source.split('\n').map(line => line.trim().split(/\s+/)).filter(parts => ['m', 'l', 'c', 'v', 'h'].includes(parts.at(-1))).map(parts => [parts.at(-1), parts.slice(0, -1).map(Number)]);
}

async function renderPath(implementation, path, options = {}) {
  const document = await implementation.PDFDocument.create();
  document.addPage([300, 400]).drawSvgPath(path, options);
  return upstream.PDFDocument.load(await document.save());
}

test('native SVG command expansion matches upstream for lines, cubic and quadratic shorthand', async () => {
  const paths = [
    'M10 20 30 40 l5 -5 h10 v20 H100 V50 z',
    'm10 20 30 40 c10 20 30 40 50 60 s10 20 30 40 S150 160 170 180',
    'M0 0 Q10 20 30 40 q10 20 30 40 T100 120 T130 150 t10 20',
    'M5 5 L10 10 S20 30 40 50 M100 100 T120 120',
    'M0 0 L10 10 M20 20 l10 10 z m5 5 l10 10',
  ];
  for (const path of paths) {
    const actual = pathCommands(stream(await renderPath(native, path)));
    const expected = pathCommands(stream(await renderPath(upstream, path)));
    assert.deepEqual(actual, expected);
  }
});

test('native arcs match upstream cubic geometry for rotations, radii correction and sweep choices', async () => {
  const paths = [
    'M10 20 A30 40 0 0 1 60 80',
    'M10 20 A30 40 35 1 0 60 80',
    'M80 20 a30 40 -25 1 1 60 30',
    'M0 0 A2 3 15 0 0 100 50',
    'M10 10 A-30 -40 20 0 1 70 60',
    'M10 0 A10 10 0 0 1 -.001 10',
    'M10 20 A30 40 35 1 0 60 80 S90 100 120 80 T150 120',
  ];
  for (const path of paths) {
    const actual = pathCommands(stream(await renderPath(native, path)));
    const expected = pathCommands(stream(await renderPath(upstream, path)));
    assert.equal(actual.length, expected.length);
    actual.forEach(([operator, values], index) => {
      assert.equal(operator, expected[index][0]);
      values.forEach((value, operand) => assert.ok(Math.abs(value - expected[index][1][operand]) < 2e-5, `${path}: ${value} vs ${expected[index][1][operand]}`));
    });
  }
});

test('SVG numeric grammar, compact flags, zero-radius arcs and coincident endpoints remain finite', async () => {
  const source = stream(await renderPath(native, 'M1E1+20 L.5.6 l1e-2-3E+1 A10 10 0 0110 10 A0 5 0 0 1 40 40 A10 10 0 1 1 40 40'));
  assert.match(source, /10 20 m/);
  assert.match(source, /0\.5 0\.6 l/);
  assert.match(source, /40 40 l/);
  assert.doesNotMatch(source, /nan|inf/i);
});

test('SVG style and coordinate transforms preserve opacity, dashes and Y-axis flip after copy', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  page.drawSvgPath('M0 0 L20 0 20 20 z', {
    x: 30, y: 200, scale: 2, rotate: native.degrees(30),
    color: native.cmyk(0, 1, 0, 0), borderColor: native.grayscale(0.2), borderWidth: 2,
    opacity: 0.5, borderOpacity: 0.8, blendMode: native.BlendMode.Multiply,
    borderDashArray: [3, 2], borderDashPhase: 1, borderLineCap: native.LineCapStyle.Round,
  });
  const copied = await document.copy();
  const parsed = await upstream.PDFDocument.load(await copied.save());
  const source = stream(parsed);
  assert.match(source, /2 0 0 -2 0 0 cm/);
  assert.match(source, /0 1 0 0 k/);
  assert.match(source, /\[3 2 \] 1 d/);
  const states = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('ExtGState'));
  const state = parsed.context.lookup(states.entries()[0][1]);
  assert.equal(state.lookup(upstream.PDFName.of('ca')).asNumber(), 0.5);
  assert.equal(state.lookup(upstream.PDFName.of('CA')).asNumber(), 0.8);
  assert.equal(state.lookup(upstream.PDFName.of('BM')).toString(), '/Multiply');
});

test('invalid SVG commands and incomplete operands leave content/resources unchanged', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const before = await document.save();
  for (const path of ['L10 20', 'M0', 'M0 0 C1 2', 'M0 0 A1 2 3 4 5 6 7', 'M0 0 L1e999 0', 'M0 0 X1 2', 'M0 0 z 1', 'M0 0 LNaN 20']) {
    assert.throws(() => page.drawSvgPath(path, { opacity: 0.5 }));
    assert.deepEqual(await document.save(), before);
  }
});

test('SVG default stroke, explicitly absent colors and zero scale follow upstream painting defaults', async () => {
  const path = 'M0 0 L20 0 20 20 z';
  const painted = stream(await renderPath(native, path));
  assert.match(painted, /S\nQ/);
  assert.doesNotMatch(painted, /0 w/);
  const invisible = stream(await renderPath(native, path, { color: undefined }));
  // pdf-lib only closes the path: it stays current for a clip that follows.
  assert.match(invisible, /h\nh\nQ/);
  assert.match(stream(await renderPath(native, path, { scale: 0 })), /1 0 0 -1 0 0 cm/);
});

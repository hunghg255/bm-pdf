'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');
const upstreamOperators = require('pdf-lib/cjs/api/operators');

function cases(lib) {
  return {
    clip: [], clipEvenOdd: [], concatTransformationMatrix: [1, 2, 3, 4, 5, 6], translate: [12, 30], scale: [2, 3], rotateRadians: [0.5], rotateDegrees: [90], skewRadians: [0.1, 0.2], skewDegrees: [10, 20],
    setDashPattern: [[lib.PDFNumber.of(3), 2], 1], restoreDashPattern: [], setLineCap: [1], setLineJoin: [2], setGraphicsState: ['GS 0'], pushGraphicsState: [], popGraphicsState: [], setLineWidth: [3],
    appendBezierCurve: [1, 2, 3, 4, 5, 6], appendQuadraticCurve: [1, 2, 3, 4], closePath: [], moveTo: [1, 2], lineTo: [3, 4], rectangle: [1, 2, 3, 4], square: [10, 20, 30], stroke: [], fill: [], fillAndStroke: [], endPath: [], nextLine: [], moveText: [5, 6], showText: [lib.PDFHexString.of('48656C6C6F')], beginText: [], endText: [], setFontAndSize: [lib.PDFName.of('Font A'), lib.PDFNumber.of(18)],
    setCharacterSpacing: [2], setWordSpacing: [3], setCharacterSqueeze: [95], setLineHeight: [24], setTextRise: [4], setTextRenderingMode: [2], setTextMatrix: [1, 2, 3, 4, 5, 6], rotateAndSkewTextRadiansAndTranslate: [0.3, 0.1, 0.2, 10, 20], rotateAndSkewTextDegreesAndTranslate: [30, 10, 20, 10, 20], drawObject: ['Image #20A'],
    setFillingGrayscaleColor: [0.2], setStrokingGrayscaleColor: [0.5], setFillingRgbColor: [0.1, 0.2, 0.3], setStrokingRgbColor: [0.2, 0.4, 0.6], setFillingCmykColor: [0.1, 0.2, 0.3, 0.4], setStrokingCmykColor: [0, 1, 0.5, 0.7], beginMarkedContent: ['Artifact'], endMarkedContent: [],
  };
}

test('every upstream operators helper exists and formats compatible operands', () => {
  const actual = cases(native);
  const expected = cases(upstream);
  const factoryNames = Object.keys(upstreamOperators).filter(name => typeof upstreamOperators[name] === 'function');
  assert.deepEqual(Object.keys(actual).sort(), factoryNames.sort());
  for (const name of factoryNames) {
    const actualOperator = native[name](...actual[name]);
    const expectedOperator = upstream[name](...expected[name]);
    const actualParts = actualOperator.toString().split(' ');
    const expectedParts = expectedOperator.toString().split(' ');
    assert.equal(actualParts.length, expectedParts.length, name);
    actualParts.forEach((part, index) => {
      const value = Number(part);
      const expectedValue = Number(expectedParts[index]);
      if (Number.isFinite(value) && Number.isFinite(expectedValue)) assert.ok(Math.abs(value - expectedValue) < 1e-12, name);
      else assert.equal(part, expectedParts[index], name);
    });
  }
  assert.deepEqual(native.PDFOperatorNames, upstream.PDFOperatorNames);
  for (const name of ['LineCapStyle', 'LineJoinStyle', 'TextRenderingMode']) assert.deepEqual(native[name], upstream[name]);
});

test('atomic PDF number/name/string objects serialize, clone and decode with native helpers', () => {
  for (const number of [0, -0, 1, -25, 0.5, Math.PI, 1e21, 1e-7, 5e-324]) {
    const value = native.PDFNumber.of(number);
    assert.equal(value.asNumber(), number);
    assert.equal(Number(value.toString()), number === 0 ? 0 : number);
    assert.equal(value.clone().toString(), value.toString());
  }
  for (const name of ['A B', '{}[]/()%#', 'foo#20bar', 'é', 'Tiếng Việt']) {
    const value = native.PDFName.of(name);
    const expected = upstream.PDFName.of(name);
    assert.equal(value.toString(), expected.toString());
    assert.deepEqual(value.asBytes(), expected.asBytes());
    assert.equal(value.decodeText(), expected.decodeText());
    assert.equal(value.clone(), value);
  }
  assert.equal(native.PDFName.of('A B'), native.PDFName.of('A#20B'));
  for (const text of ['Hello', 'Tiếng Việt 📄']) {
    const value = native.PDFHexString.fromText(text);
    assert.equal(value.toString(), upstream.PDFHexString.fromText(text).toString());
    assert.equal(value.decodeText(), text);
  }
  const raw = 'one\\050(two)\\051\\101\\\r\nend\r\n';
  const literal = native.PDFString.of(raw);
  assert.deepEqual(literal.asBytes(), upstream.PDFString.of(raw).asBytes());
  assert.equal(literal.decodeText(), upstream.PDFString.of(raw).decodeText());
  const values = [native.PDFNumber.of(12.5), native.PDFName.of('A B'), native.PDFHexString.of('ABC'), literal];
  for (const value of values) {
    const buffer = new Uint8Array(value.sizeInBytes() + 4);
    assert.equal(value.copyBytesInto(buffer, 2), value.sizeInBytes());
    assert.equal(Buffer.from(buffer.subarray(2, buffer.length - 2)).toString('latin1'), value.toString());
  }
});

test('operator clone and byte-copy semantics match upstream', () => {
  const original = native.setFontAndSize('Font A', 18);
  const clone = original.clone();
  original.args[1] = native.PDFNumber.of(24);
  assert.equal(clone.toString(), '/Font#20A 18 Tf');
  const bytes = new Uint8Array(clone.sizeInBytes() + 3);
  assert.equal(clone.copyBytesInto(bytes, 1), clone.sizeInBytes());
  assert.equal(Buffer.from(bytes.subarray(1, bytes.length - 2)).toString('latin1'), clone.toString());
  assert.throws(() => native.PDFNumber.of(Infinity));
  assert.throws(() => native.PDFOperator.of('invalid\nname'));
});

test('PDF literal and hex date helpers preserve UTC and timezone values', () => {
  const date = new Date('2024-05-06T07:08:09Z');
  assert.equal(native.PDFString.fromDate(date).toString(), upstream.PDFString.fromDate(date).toString());
  for (const value of ['D:2024', 'D:20240506070809Z', "D:20240506070809+07'30'", "D:20240506070809-05'00'"]) {
    assert.equal(native.PDFString.of(value).decodeDate().toISOString(), upstream.PDFString.of(value).decodeDate().toISOString());
    assert.equal(native.PDFHexString.fromText(value).decodeDate().toISOString(), upstream.PDFHexString.fromText(value).decodeDate().toISOString());
  }
  assert.throws(() => native.PDFString.of('invalid').decodeDate());
});

test('native pushOperators supports clipping, raw text, transforms and marked content through copy/load', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage([300, 400]);
  page.pushOperators(
    native.pushGraphicsState(), native.translate(20, 30), native.rectangle(0, 0, 50, 50), native.clipEvenOdd(), native.endPath(),
    native.setFillingColor(native.cmyk(0, 1, 0, 0)), native.rectangle(-20, -20, 100, 100), native.fill(), native.popGraphicsState(),
    native.beginMarkedContent('Span'), native.beginText(), native.setFontAndSize('F4', 18), native.setTextMatrix(1, 0, 0, 1, 20, 300), native.showText(native.PDFHexString.of('4E6174697665206F70657261746F7273')), native.endText(), native.endMarkedContent(),
  );
  const before = await document.save();
  assert.throws(() => page.pushOperators(native.moveTo(1, 2), {}), /PDFOperator/);
  const invalid = native.PDFOperator.of('m');
  invalid.name = 'invalid\noperator';
  assert.throws(() => page.pushOperators(native.moveTo(1, 2), invalid));
  assert.deepEqual(await document.save(), before);
  const copy = await document.copy();
  const parsed = await upstream.PDFDocument.load(await copy.save());
  const streams = parsed.getPage(0).node.Contents().asArray().map(ref => Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(ref)).decode()).toString('latin1')).join('\n');
  assert.match(streams, /W\*\nn\n/);
  assert.match(streams, /0 1 0 0 k/);
  assert.match(streams, /\/Span BMC/);
  assert.match(streams, /<4E6174697665206F70657261746F7273> Tj/);
});

test('raw line caps are inherited by high-level drawing like upstream', async () => {
  for (const implementation of [native, upstream]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage();
    page.pushOperators(implementation.setLineCap(1));
    page.drawLine({ start: { x: 10, y: 20 }, end: { x: 50, y: 20 } });
    const parsed = await upstream.PDFDocument.load(await document.save());
    const source = parsed.getPage(0).node.Contents().asArray().map(ref => Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(ref)).decode()).toString('latin1')).join('\n');
    assert.match(source, /1 J/);
    assert.doesNotMatch(source, /0 J/);
  }
});

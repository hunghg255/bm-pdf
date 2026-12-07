'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts, PageSizes, rgb, degrees } = require('..');
const upstream = require('pdf-lib');

test('native PDF is read by upstream pdf-lib with pages, text streams and Unicode metadata', async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage(PageSizes.Letter);
  page.drawText('Hello (PDF) \\ café €\nSecond line', { x: 20, y: 700, font, size: 18, color: rgb(0.2, 0.4, 0.6) });
  page.drawRectangle({ x: 20, y: 20, width: 100, height: 50, color: rgb(1, 0, 0) });
  page.drawLine({ start: { x: 0, y: 0 }, end: { x: 200, y: 200 }, thickness: 2 });
  page.setRotation(degrees(90));
  document.setTitle('Tiếng Việt 📄');
  document.setAuthor('bm-pdf');
  // Classic cross-reference table and plain content, to check them below.
  const bytes = await document.save({ useObjectStreams: false, compress: false });
  assert.ok(bytes instanceof Uint8Array);
  const source = Buffer.from(bytes).toString('latin1');
  assert.match(source, /^%PDF-1\.7/);
  const xref = Number(/startxref\n(\d+)/.exec(source)[1]);
  assert.equal(source.slice(xref, xref + 4), 'xref');
  const entries = source.slice(xref).split('\n');
  let position = 1;
  let checked = 0;
  while (entries[position] !== 'trailer') {
    const [first, count] = entries[position++].split(' ').map(Number);
    for (let index = 0; index < count; index++) {
      const [offset, generation, flag] = entries[position++].trim().split(/\s+/);
      if (flag === 'n') {
        assert.ok(source.slice(Number(offset)).startsWith(`${first + index} ${Number(generation)} obj\n`));
        checked++;
      }
    }
  }
  assert.ok(checked > 0);
  assert.match(source, /<FEFF00540069/);
  assert.match(source, /48656C6C6F202850444629205C20636166E92080/);
  const loaded = await upstream.PDFDocument.load(bytes);
  assert.equal(loaded.getTitle(), 'Tiếng Việt 📄');
  assert.equal(loaded.getAuthor(), 'bm-pdf');
  assert.deepEqual(loaded.getPage(0).getSize(), { width: 612, height: 792 });
  assert.equal(loaded.getPage(0).getRotation().angle, 90);
});

test('stable page identity, ordering and detached handles after removal', async () => {
  const document = await PDFDocument.create();
  const first = document.addPage([200, 300]);
  const second = document.insertPage(0, [400, 500]);
  assert.equal(document.getPage(1), first);
  assert.equal(document.getPage(0), second);
  document.removePage(0);
  second.drawText('detached');
  assert.equal(document.addPage(second), second);
  assert.deepEqual(first.getSize(), { width: 200, height: 300 });
  assert.throws(() => document.getPage(-1), RangeError);
  assert.throws(() => document.addPage([NaN, 100]));
  assert.throws(() => first.setRotation(degrees(45)));
});

test('drawing validates unsupported features and document ownership', async () => {
  const document = await PDFDocument.create();
  const other = await PDFDocument.create();
  const page = document.addPage();
  const foreign = await other.embedFont(StandardFonts.Courier);
  assert.throws(() => page.drawText('bad', { font: foreign }), /another document/);
  assert.throws(() => page.drawText('你好'), error => error.code === 'CharacterNotInWinAnsi');
  assert.throws(() => rgb(2, 0, 0));
  await assert.rejects(document.embedFont('Unsupported-Font'), /fontkit/);
  await assert.rejects(PDFDocument.load(Buffer.from('invalid')), /InvalidPdfHeader/);
});

test('base64 output and default page behavior', async () => {
  const document = await PDFDocument.create();
  assert.equal(document.getPageCount(), 0);
  const base64 = await document.saveAsBase64({ dataUri: true });
  assert.ok(base64.startsWith('data:application/pdf;base64,JVBER'));
  assert.equal(document.getPageCount(), 1);
  assert.equal(document.getAuthor(), undefined);
});

test('options pdf-lib does not have are ignored, on the packed and the object drawing paths', async () => {
  const nativeState = require('../lib/native/state.js');
  const draw = async () => {
    const document = await PDFDocument.create({ updateMetadata: false });
    const page = document.addPage();
    const font = await document.embedFont(StandardFonts.Helvetica);
    const extra = { notAnOption: true, another: [1, 2] };
    page.drawText('text', { x: 10, y: 10, font, ...extra });
    page.drawRectangle({ x: 1, y: 1, width: 5, height: 5, ...extra });
    page.drawSquare({ x: 1, y: 1, size: 5, ...extra });
    page.drawEllipse({ x: 50, y: 50, ...extra });
    page.drawCircle({ x: 50, y: 50, ...extra });
    page.drawLine({ start: { x: 0, y: 0 }, end: { x: 5, y: 5 }, ...extra });
    page.drawSvgPath('M 0 0 L 5 5', { ...extra });
    await document.embedFont(StandardFonts.Courier, { ...extra });
    document.setTitle('t', { ...extra });
    const bytes = await document.save({ ...extra });
    await PDFDocument.load(bytes, { ...extra });
    return Buffer.from(bytes);
  };
  const packed = await draw();
  const previous = nativeState.packedDrawing;
  nativeState.packedDrawing = false;
  try {
    assert.deepEqual(await draw(), packed);
  } finally {
    nativeState.packedDrawing = previous;
  }
});

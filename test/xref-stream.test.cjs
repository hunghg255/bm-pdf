'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const { PDFDocument } = require('..');
const { rewritePdf } = require('../lib/native/binding');
const { asciiHex, ascii85, runLength, lzw } = require('./filter-fixtures.cjs');

function indirect(id, body) {
  return Buffer.concat([Buffer.from(`${id} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from('\nendobj\n')]);
}

function stream(dictionary, bytes) {
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`), bytes, Buffer.from('\nendstream')]);
}

function encodeRows(rows, widths = [1, 4, 2]) {
  return Buffer.concat(rows.map(row => Buffer.concat(widths.map((width, index) => {
    const field = Buffer.alloc(width);
    if (width) field.writeUIntBE(row[index], 0, width);
    return field;
  }))));
}

function makeXrefPdf({ predictor = false, compressed = true, badIndex = false, badFirst = false, widths = [1, 4, 2], filterArray = false, badDeflate = false, badChecksum = false, encoding } = {}) {
  const header = Buffer.from('%PDF-1.7\n');
  const catalog = '<< /Type /Catalog /Pages 2 0 R >>';
  const pages = '<< /Type /Pages /Count 0 /Kids [] >>';
  const objectHeader = `1 0 2 ${catalog.length + 1} `;
  let body = Buffer.from(objectHeader + catalog + ' ' + pages);
  let dictionary = `/Type /ObjStm /N 2 /First ${badFirst ? 99999999 : objectHeader.length}`;
  if (encoding) { body = encoding.encode(body); dictionary += ` /Filter ${encoding.filters}`; }
  else if (compressed) { body = deflateSync(body); dictionary += ' /Filter /FlateDecode'; }
  const objectStream = indirect(3, stream(dictionary, body));
  const xrefOffset = header.length + objectStream.length;
  const rows = [[0, 0, 65535], [2, 3, badIndex ? 7 : 0], [2, 3, 1], [1, header.length, 0], [1, xrefOffset, 0]];
  let xrefBytes = encodeRows(rows, widths);
  let xrefDictionary = `/Type /XRef /Size 5 /Root 1 0 R /W [${widths.join(' ')}]`;
  if (predictor) {
    const rowSize = widths.reduce((total, width) => total + width, 0);
    const predicted = [];
    let previous = Buffer.alloc(rowSize);
    for (let offset = 0; offset < xrefBytes.length; offset += rowSize) {
      const row = xrefBytes.subarray(offset, offset + rowSize);
      predicted.push(Buffer.from([2]), Buffer.from([...row].map((byte, index) => (byte - previous[index]) & 255)));
      previous = row;
    }
    xrefBytes = deflateSync(Buffer.concat(predicted));
    xrefDictionary += filterArray
      ? ` /Filter [/FlateDecode] /DecodeParms [<< /Predictor 12 /Columns ${rowSize} >>]`
      : ` /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${rowSize} >>`;
  }
  if (badDeflate) xrefBytes[0] = 0;
  if (badChecksum) xrefBytes[xrefBytes.length - 1] ^= 1;
  if (encoding) { xrefBytes = encoding.encode(xrefBytes); xrefDictionary += ` /Filter ${encoding.filters}`; }
  return Buffer.concat([header, objectStream, indirect(4, stream(xrefDictionary, xrefBytes)), Buffer.from(`startxref\n${xrefOffset}\n%%EOF\n`)]);
}

test('default pdf-lib compressed files can be loaded, edited, saved and reloaded natively', async () => {
  const original = await upstream.PDFDocument.create();
  original.addPage([300, 400]).drawText('Original compressed document');
  original.getForm().createTextField('name').setText('Alice');
  await original.attach(Uint8Array.from([1, 2, 255]), 'binary.dat');
  original.setTitle('Nén 📄');
  const bytes = await original.save();
  assert.match(Buffer.from(bytes).toString('latin1'), /\/ObjStm/);
  const document = await PDFDocument.load(bytes);
  assert.equal(document.getTitle(), 'Nén 📄');
  document.getPage(0).drawText('Native overlay', { x: 20, y: 200 });
  document.addPage([200, 300]);
  const output = await document.save();
  const reopened = await upstream.PDFDocument.load(output);
  assert.equal(reopened.getPageCount(), 2);
  assert.equal(reopened.getTitle(), 'Nén 📄');
  assert.equal(reopened.getForm().getTextField('name').getText(), 'Alice');
  assert.equal((await PDFDocument.load(output)).getPageCount(), 2);
});

test('object streams and xref PNG predictors are decoded with native Zig', async () => {
  for (const options of [{}, { compressed: false }, { predictor: true }, { predictor: true, filterArray: true }]) {
    const input = makeXrefPdf(options);
    const output = rewritePdf(input);
    const reopened = await upstream.PDFDocument.load(output);
    assert.equal(reopened.getPageCount(), 0);
    assert.doesNotMatch(output.toString('latin1').split('trailer\n').at(-1), /\/W|\/Filter|\/Length|\/Type/);
  }
});

test('xref and object streams support every native filter and mixed encoding chains', async () => {
  for (const encoding of [
    { filters: '/ASCIIHexDecode', encode: asciiHex },
    { filters: '/ASCII85Decode', encode: ascii85 },
    { filters: '/RunLengthDecode', encode: runLength },
    { filters: '/LZWDecode', encode: lzw },
    { filters: '[/ASCII85Decode /LZWDecode]', encode: bytes => ascii85(lzw(bytes)) },
    { filters: '[/ASCIIHexDecode /RunLengthDecode /FlateDecode]', encode: bytes => asciiHex(runLength(deflateSync(bytes))) },
  ]) {
    const input = makeXrefPdf({ encoding });
    assert.equal((await PDFDocument.load(input)).getPageCount(), 0);
    assert.equal((await upstream.PDFDocument.load(rewritePdf(input))).getPageCount(), 0);
  }
});

test('object-stream filters and decode parameters resolve indirect objects', async () => {
  const header = Buffer.from('%PDF-1.7\n');
  const catalog = '<< /Type /Catalog /Pages 2 0 R >>';
  const pages = '<< /Type /Pages /Count 0 /Kids [] >>';
  const objectHeader = `1 0 2 ${catalog.length + 1} `;
  const objects = indirect(3, stream(`/Type /ObjStm /N 2 /First ${objectHeader.length} /Filter 5 0 R /DecodeParms 6 0 R`, lzw(Buffer.from(objectHeader + catalog + ' ' + pages))));
  const filter = indirect(5, '[/LZWDecode]');
  const parameters = indirect(6, '[<< /Predictor 7 0 R >>]');
  const predictor = indirect(7, '1');
  const offset = header.length + objects.length + filter.length + parameters.length + predictor.length;
  const rows = encodeRows([
    [0, 0, 65535], [2, 3, 0], [2, 3, 1], [1, header.length, 0], [1, offset, 0],
    [1, header.length + objects.length, 0],
    [1, header.length + objects.length + filter.length, 0],
    [1, header.length + objects.length + filter.length + parameters.length, 0],
  ]);
  const input = Buffer.concat([header, objects, filter, parameters, predictor, indirect(4, stream('/Type /XRef /Size 8 /Root 1 0 R /W [1 4 2]', rows)), Buffer.from(`startxref\n${offset}\n%%EOF\n`)]);
  assert.equal((await PDFDocument.load(input)).getPageCount(), 0);
  assert.equal((await upstream.PDFDocument.load(rewritePdf(input))).getPageCount(), 0);
});

test('sparse xref Index and omitted type widths default to uncompressed entries', async () => {
  const header = Buffer.from('%PDF-1.7\n');
  const catalog = indirect(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const pages = indirect(2, '<< /Type /Pages /Count 0 /Kids [] >>');
  const offset = header.length + catalog.length + pages.length;
  const rows = encodeRows([[1, header.length, 0], [1, header.length + catalog.length, 0], [1, offset, 0]], [0, 4, 0]);
  const xref = indirect(9, stream('/Type /XRef /Size 10 /Root 1 0 R /W [0 4 0] /Index [1 2 9 1]', rows));
  const input = Buffer.concat([header, catalog, pages, xref, Buffer.from(`startxref\n${offset}\n%%EOF\n`)]);
  assert.equal((await upstream.PDFDocument.load(rewritePdf(input))).getPageCount(), 0);
});

test('hybrid stream entries override same-revision free placeholders', async () => {
  const base = makeXrefPdf({ predictor: true });
  const xrefOffset = Number(/startxref\n(\d+)/.exec(base.toString('latin1'))[1]);
  const tableOffset = base.length;
  const table = `xref\n0 3\n0000000000 65535 f \n0000000000 00000 f \n0000000000 00000 f \ntrailer\n<< /Size 5 /Root 1 0 R /XRefStm ${xrefOffset} >>\nstartxref\n${tableOffset}\n%%EOF\n`;
  const hybrid = Buffer.concat([base, Buffer.from(table)]);
  assert.equal((await PDFDocument.load(hybrid)).getPageCount(), 0);
});

test('latest classic revision overrides objects stored in an older object stream', async () => {
  const base = makeXrefPdf();
  const previous = Number(/startxref\n(\d+)/.exec(base.toString('latin1'))[1]);
  const revision = indirect(2, '<< /Type /Pages /Count 0 /Kids [] /Retained 42 >>');
  const offset = base.length + revision.length;
  const table = `xref\n2 1\n${String(base.length).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 5 /Prev ${previous} >>\nstartxref\n${offset}\n%%EOF\n`;
  const output = rewritePdf(Buffer.concat([base, revision, Buffer.from(table)]));
  const reopened = await upstream.PDFDocument.load(output);
  assert.equal(reopened.catalog.Pages().lookup(upstream.PDFName.of('Retained')).asNumber(), 42);
});

async function loadOutcome(bytes) {
  const result = [];
  try { result.push({ pages: (await upstream.PDFDocument.load(rewritePdf(bytes))).getPageCount() }); } catch { result.push('throws'); }
  const warn = console.warn;
  const log = console.log;
  console.warn = console.log = () => {};
  try { result.push({ pages: (await upstream.PDFDocument.load(bytes)).getPageCount() }); } catch { result.push('throws'); } finally { console.warn = warn; console.log = log; }
  return result;
}

// Damaged cross-reference or object streams send loading to the scanning
// recovery path; the outcome must match pdf-lib's and never crash.
test('invalid compressed-object indices, offsets, row widths and compressed data load or fail like upstream', async () => {
  const cases = [{ badIndex: true }, { badFirst: true }, { predictor: true, badDeflate: true }, { predictor: true, badChecksum: true }].map(makeXrefPdf);
  const input = makeXrefPdf();
  for (const [search, replacement] of [['/W [1 4 2]', '/W [9 4 2]'], ['/W [1 4 2]', '/W [0 0 0]'], ['/Size 5', '/Size 9'], ['/First 9', '/First 0']]) {
    const source = input.toString('latin1');
    assert.ok(source.includes(search));
    cases.push(Buffer.from(source.replace(search, replacement), 'latin1'));
  }
  const outcomes = [];
  for (const bytes of cases) outcomes.push(await loadOutcome(bytes));
  for (const [index, [native, reference]] of outcomes.entries()) assert.deepEqual(native, reference, `case ${index}`);
});

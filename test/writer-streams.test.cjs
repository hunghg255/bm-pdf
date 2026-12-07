'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');

function objectsFor(implementation, context) {
  const { PDFHexString, PDFRef, PDFString } = implementation;
  return [
    [context.nextRef(), context.obj([])],
    [context.nextRef(), context.obj(true)],
    [context.nextRef(), context.obj({})],
    [context.nextRef(), PDFHexString.of('ABC123')],
    [context.nextRef(), PDFRef.of(21)],
    [context.nextRef(), context.obj('QuxBaz')],
    [context.nextRef(), context.obj(null)],
    [context.nextRef(), context.obj(21)],
    [context.nextRef(), PDFString.of('Stuff and thingz')],
  ];
}

function bytesReport(stream) {
  const size = stream.sizeInBytes();
  const buffer = new Uint8Array(size + 3).fill(32);
  const written = stream.copyBytesInto(buffer, 2);
  return [String(stream), size, written, Array.from(buffer)];
}

const objectStreamText = '1 0 2 4 3 9 4 15 5 24 6 31 7 39 8 44 9 47 [ ]\ntrue\n<<\n>>\n<ABC123>\n21 0 R\n/QuxBaz\nnull\n21\n(Stuff and thingz)\n';

test('PDFObjectStream offsets, dictionary, string and byte serialization match upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const objects = objectsFor(implementation, context);
    const stream = implementation.PDFObjectStream.withContextAndObjects(context, objects, false);
    assert.ok(stream instanceof implementation.PDFObjectStream);
    assert.ok(stream instanceof implementation.PDFFlateStream);
    assert.equal(stream.getObjectsCount(), 9);
    assert.equal(stream.getContentsString(), objectStreamText);
    assert.equal(String(stream), `<<\n/Type /ObjStm\n/N 9\n/First 42\n/Length 108\n>>\nstream\n${objectStreamText}\nendstream`);
    const clone = stream.clone();
    assert.notEqual(clone, stream);
    assert.equal(String(clone), String(stream));
    const otherContext = implementation.PDFContext.create();
    assert.equal(stream.clone(otherContext).dict.context, otherContext);
    reports.push([bytesReport(stream), Array.from(stream.getUnencodedContents()), stream.getUnencodedContentsSize()]);
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.equal(reports[1][0][1], 172);
});

test('PDFObjectStream encoded output inflates to upstream contents and reports consistent lengths', () => {
  const context = native.PDFContext.create();
  const stream = native.PDFObjectStream.withContextAndObjects(context, objectsFor(native, context), true);
  const contents = stream.getContents();
  assert.equal(Buffer.from(inflateSync(contents)).toString('latin1'), objectStreamText);
  const text = String(stream);
  assert.ok(text.startsWith(`<<\n/Filter /FlateDecode\n/Type /ObjStm\n/N 9\n/First 42\n/Length ${contents.length}\n>>\nstream\n`));
  const [, size, written, buffer] = bytesReport(stream);
  assert.equal(written, size);
  assert.deepEqual(buffer.slice(2 + size - contents.length - 10, 2 + size - 10), Array.from(contents));
});

test('PDFObjectStream handles non-ASCII string objects and empty object lists like upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const objects = [[implementation.PDFRef.of(12, 3), implementation.PDFString.of('café')], [implementation.PDFRef.of(40), context.obj([1.5, -2, 'Name'])]];
    reports.push(bytesReport(implementation.PDFObjectStream.withContextAndObjects(context, objects, false)));
    const empty = implementation.PDFObjectStream.withContextAndObjects(context, [], false);
    assert.equal(empty.getObjectsCount(), 0);
    assert.equal(empty.getContentsString(), '');
    assert.throws(() => empty.getUnencodedContentsSize(), TypeError);
  }
  assert.deepEqual(reports[1], reports[0]);
});

function crossRefStreams(implementation) {
  const { PDFContext, PDFCrossRefStream, PDFRef } = implementation;
  const context = PDFContext.create();
  const dict = context.obj({});
  const stream1 = PDFCrossRefStream.create(dict, false);
  stream1.addDeletedEntry(PDFRef.of(1, 2), 11);
  stream1.addUncompressedEntry(PDFRef.of(2, 40), 30);
  stream1.addCompressedEntry(PDFRef.of(21), PDFRef.of(5), 691);
  const stream2 = PDFCrossRefStream.create(dict, false);
  stream2.addUncompressedEntry(PDFRef.of(2), 300);
  stream2.addCompressedEntry(PDFRef.of(3), PDFRef.of(10), 0);
  stream2.addUncompressedEntry(PDFRef.of(9000), 600);
  stream2.addCompressedEntry(PDFRef.of(9001), PDFRef.of(10), 1);
  return { context, stream1, stream2 };
}

test('PDFCrossRefStream entries, widths, index subsections and binary strings match upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const { stream1, stream2 } = crossRefStreams(implementation);
    assert.ok(stream1 instanceof implementation.PDFCrossRefStream);
    assert.equal(String(stream1), '<<\n/Type /XRef\n/Length 16\n/W [ 1 1 2 ]\n/Index [ 0 3 21 1 ]\n>>\nstream\n001111111111111111010110101111100101000101011010110011\nendstream');
    assert.equal(String(stream2), '<<\n/Type /XRef\n/Length 25\n/W [ 1 2 2 ]\n/Index [ 0 1 2 2 9000 2 ]\n>>\nstream\n00011111111111111111110110000100101000110101100000100101001\nendstream');
    const clone = stream1.clone();
    assert.notEqual(clone, stream1);
    assert.equal(String(clone), String(stream1));
    reports.push([bytesReport(stream1), bytesReport(stream2), Array.from(stream2.getUnencodedContents())]);
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.equal(reports[1][0][1], 95);
  assert.equal(reports[1][1][1], 110);
  assert.deepEqual(reports[1][2], [0, 0, 0, 255, 255, 1, 1, 44, 0, 0, 2, 0, 10, 0, 0, 1, 2, 88, 0, 0, 2, 0, 10, 0, 1]);
});

test('PDFCrossRefStream invalidates caches after later additions and keeps source 32-bit shift quirks', () => {
  const values = [0, 1, 255, 256, 65535, 65536, 0x7fffffff, 0x80000000, 0xffffffff, 2 ** 32 + 5, 2 ** 40, -1, -300, 1.5, NaN, Infinity];
  const reports = [];
  for (const implementation of [upstream, native]) {
    const { PDFContext, PDFCrossRefStream, PDFRef } = implementation;
    const context = PDFContext.create();
    const stream = PDFCrossRefStream.create(context.obj({}), false);
    const snapshots = [String(stream)];
    values.forEach((value, index) => {
      stream.addUncompressedEntry(PDFRef.of(index * 3 + 1, index % 3), value);
      stream.addCompressedEntry(PDFRef.of(index * 3 + 2), PDFRef.of(index + 7), value);
      stream.addDeletedEntry(PDFRef.of(index * 3 + 5, 65535), value);
      snapshots.push(String(stream));
    });
    reports.push([snapshots, bytesReport(stream), stream.getUnencodedContentsSize()]);
    const of = PDFCrossRefStream.of(context.obj({}), [{ type: 1, ref: PDFRef.of(4), offset: 9 }], false);
    reports.push(bytesReport(of));
  }
  assert.deepEqual(reports[2], reports[0]);
  assert.deepEqual(reports[3], reports[1]);
});

test('PDFCrossRefStream encoded entries inflate to upstream unencoded bytes', () => {
  const report = [];
  for (const implementation of [upstream, native]) {
    const { PDFContext, PDFCrossRefStream, PDFRef } = implementation;
    const stream = PDFCrossRefStream.create(PDFContext.create().obj({}), true);
    stream.addUncompressedEntry(PDFRef.of(2), 300);
    stream.addCompressedEntry(PDFRef.of(3), PDFRef.of(10), 0);
    stream.addUncompressedEntry(PDFRef.of(9000), 600);
    stream.addCompressedEntry(PDFRef.of(9001), PDFRef.of(10), 1);
    const contents = stream.getContents();
    const text = String(stream);
    assert.ok(text.startsWith(`<<\n/Filter /FlateDecode\n/Type /XRef\n/Length ${contents.length}\n/W [ 1 2 2 ]\n/Index [ 0 1 2 2 9000 2 ]\n>>\nstream\n`));
    report.push([text.slice(0, text.indexOf('stream')).replace(/\/Length \d+/, ''), Array.from(inflateSync(contents))]);
  }
  assert.deepEqual(report[1], report[0]);
});

test('native object and cross-reference streams assemble a PDF readable by both engines', async () => {
  const outputs = [];
  for (const implementation of [upstream, native]) {
    const { PDFContext, PDFCrossRefStream, PDFHeader, PDFName, PDFObjectStream, PDFRef } = implementation;
    const context = PDFContext.create();
    const catalog = [PDFRef.of(1), context.obj({ Type: 'Catalog', Pages: PDFRef.of(2) })];
    const pages = [PDFRef.of(2), context.obj({ Type: 'Pages', Kids: [PDFRef.of(3)], Count: 1 })];
    const page = [PDFRef.of(3), context.obj({ Type: 'Page', Parent: PDFRef.of(2), MediaBox: [0, 0, 200, 100] })];
    const objectStream = PDFObjectStream.withContextAndObjects(context, [catalog, pages, page], false);
    const chunks = [];
    let offset = 0;
    const push = text => { const bytes = typeof text === 'string' ? Uint8Array.from(text, c => c.charCodeAt(0)) : text; chunks.push(bytes); offset += bytes.length; };
    push(PDFHeader.forVersion(1, 7).toString());
    push('\n');
    const objectStreamOffset = offset;
    const body = new Uint8Array(objectStream.sizeInBytes());
    objectStream.copyBytesInto(body, 0);
    push('4 0 obj\n'); push(body); push('\nendobj\n');
    const xrefOffset = offset;
    const xref = PDFCrossRefStream.create(context.obj({ Size: 6, Root: PDFRef.of(1) }), false);
    xref.addCompressedEntry(PDFRef.of(1), PDFRef.of(4), 0);
    xref.addCompressedEntry(PDFRef.of(2), PDFRef.of(4), 1);
    xref.addCompressedEntry(PDFRef.of(3), PDFRef.of(4), 2);
    xref.addUncompressedEntry(PDFRef.of(4), objectStreamOffset);
    xref.addUncompressedEntry(PDFRef.of(5), xrefOffset);
    xref.dict.set(PDFName.of('Size'), context.obj(6));
    const xrefBytes = new Uint8Array(xref.sizeInBytes());
    xref.copyBytesInto(xrefBytes, 0);
    push('5 0 obj\n'); push(xrefBytes); push(`\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`);
    const bytes = new Uint8Array(offset);
    let position = 0;
    for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.length; }
    outputs.push(bytes);
  }
  assert.deepEqual(Array.from(outputs[1]), Array.from(outputs[0]));
  for (const implementation of [upstream, native]) {
    const loaded = await implementation.PDFDocument.load(outputs[1]);
    assert.equal(loaded.getPageCount(), 1);
    assert.deepEqual(loaded.getPage(0).getSize(), { width: 200, height: 100 });
  }
});

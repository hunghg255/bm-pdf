'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deflateSync, inflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');

const contentStreamText = '\n  BT\n    /F1 24 Tf\n    100 100 Td\n    (Hello World and stuff!) Tj\n  ET\n';
const deflated = Uint8Array.from(deflateSync(Buffer.from(contentStreamText, 'latin1')));

// Mirrors upstream's PDFWriter/PDFStreamWriter specs, but supplies identical
// pre-deflated content so the comparison does not depend on pako's encoder.
function buildContext(implementation, extras = false) {
  const { PDFContext, PDFName, PDFRef, PDFInvalidObject, PDFString, PDFContentStream, PDFOperator } = implementation;
  const context = PDFContext.create();
  const contentStreamRef = PDFRef.of(9000);
  context.assign(contentStreamRef, context.stream(deflated, { Filter: 'FlateDecode' }));
  const fontDictRef = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', Name: 'F1', BaseFont: 'Helvetica', Encoding: 'MacRomanEncoding' }));
  const page = context.obj({ Type: 'Page', MediaBox: [0, 0, 612, 792], Contents: contentStreamRef, Resources: { Font: { F1: fontDictRef } } });
  const pageRef = context.register(page);
  const pagesRef = context.register(context.obj({ Type: 'Pages', Kids: [pageRef], Count: 1 }));
  page.set(PDFName.of('Parent'), pagesRef);
  context.trailerInfo.Root = context.register(context.obj({ Type: 'Catalog', Pages: pagesRef }));
  if (extras) {
    context.trailerInfo.Info = context.register(context.obj({ Title: PDFString.of('Writers é') }));
    context.trailerInfo.ID = context.obj([PDFString.of('a'), PDFString.of('b')]);
    context.assign(PDFRef.of(9100, 3), context.obj({ Generation: 3 }));
    context.register(PDFInvalidObject.of(Uint8Array.from([40, 120, 41])));
    context.register(PDFContentStream.of(context.obj({}), [PDFOperator.of('q'), PDFOperator.of('Q')], false));
    for (let index = 0; index < 7; index++) context.register(context.obj([index, `N${index}`]));
  }
  return context;
}

async function serialize(implementation, kind, options) {
  const context = buildContext(implementation, options.extras);
  const writer = kind === 'classic'
    ? implementation.PDFWriter.forContext(context, options.objectsPerTick)
    : implementation.PDFStreamWriter.forContext(context, options.objectsPerTick, options.encode, options.objectsPerStream);
  const buffer = await writer.serializeToBuffer();
  assert.ok(buffer instanceof Uint8Array);
  return { buffer, parsedObjects: writer.parsedObjects };
}

test('PDFWriter produces upstream-identical indirect objects, xref table and trailer', async () => {
  for (const options of [{ objectsPerTick: Infinity }, { objectsPerTick: 1, extras: true }, { objectsPerTick: 3, extras: true }]) {
    const expected = await serialize(upstream, 'classic', options);
    const actual = await serialize(native, 'classic', options);
    assert.equal(Buffer.from(actual.buffer).toString('latin1'), Buffer.from(expected.buffer).toString('latin1'));
    assert.equal(actual.parsedObjects, expected.parsedObjects);
  }
  const { buffer } = await serialize(native, 'classic', { objectsPerTick: Infinity });
  const text = Buffer.from(buffer).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.7\n%'));
  assert.ok(text.includes('xref\n0 1\n0000000000 65535 f \n9000 5\n0000000016 00000 n \n'));
  assert.match(text, /trailer\n<<\n\/Size 9005\n\/Root 9004 0 R\n>>\n\nstartxref\n(\d+)\n%%EOF$/);
  const startxref = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 5), 'xref\n');
});

test('PDFStreamWriter unencoded output matches upstream object/xref stream layout and chunking', async () => {
  for (const options of [
    { objectsPerTick: Infinity, encode: false, objectsPerStream: 2 },
    { objectsPerTick: Infinity, encode: false, objectsPerStream: 50 },
    { objectsPerTick: 2, encode: false, objectsPerStream: 3, extras: true },
    { objectsPerTick: 1, encode: false, objectsPerStream: 1, extras: true },
  ]) {
    const expected = await serialize(upstream, 'stream', options);
    const actual = await serialize(native, 'stream', options);
    assert.equal(Buffer.from(actual.buffer).toString('latin1'), Buffer.from(expected.buffer).toString('latin1'));
    assert.equal(actual.parsedObjects, expected.parsedObjects);
  }
});

test('PDFStreamWriter encoded output decodes to upstream streams and loads in both engines', async () => {
  const options = { objectsPerTick: 50, encode: true, objectsPerStream: 3, extras: true };
  const expected = await serialize(upstream, 'stream', options);
  const actual = await serialize(native, 'stream', options);
  const streams = buffer => {
    const text = Buffer.from(buffer).toString('latin1');
    const result = [];
    const pattern = /(\d+ \d+ obj\n<<[\s\S]*?>>)\nstream\n/g;
    let match;
    while ((match = pattern.exec(text))) {
      const length = Number(/\/Length (\d+)/.exec(match[1].split('\n').filter(line => !line.startsWith('/Filter')).join('\n'))[1]);
      const start = match.index + match[0].length;
      const data = buffer.subarray(start, start + length);
      const compressed = /\/Type \/(ObjStm|XRef)/.test(match[1]);
      result.push([match[1].replace(/\/Length \d+/, ''), Array.from(compressed ? inflateSync(data) : data)]);
      pattern.lastIndex = start + length;
    }
    return result;
  };
  const expectedStreams = streams(expected.buffer);
  const actualStreams = streams(actual.buffer);
  // Object offsets differ with encoder output, so cross-reference stream rows are compared by type/field shape only.
  const normalize = entries => entries.map(([dict, data]) => (/\/Type \/XRef/.test(dict) ? [dict, data.length] : [dict, data]));
  assert.deepEqual(normalize(actualStreams), normalize(expectedStreams));
  assert.equal(actual.parsedObjects, expected.parsedObjects);
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(actual.buffer);
    assert.equal(document.getPageCount(), 1);
    assert.deepEqual(document.getPage(0).getSize(), { width: 612, height: 792 });
    assert.equal(document.getTitle(), 'Writers é');
  }
});

test('writers yield to the event loop according to objectsPerTick', async () => {
  for (const [kind, options] of [['classic', { objectsPerTick: 1, extras: true }], ['stream', { objectsPerTick: 1, encode: false, objectsPerStream: 2, extras: true }]]) {
    const counts = [];
    for (const implementation of [upstream, native]) {
      let ticks = 0;
      const original = global.setTimeout;
      global.setTimeout = (callback, delay, ...args) => { ticks++; return original(callback, delay, ...args); };
      try { await serialize(implementation, kind, options); } finally { global.setTimeout = original; }
      counts.push(ticks);
    }
    assert.equal(counts[1], counts[0]);
    assert.ok(counts[1] > 0);
  }
});

test('writer factories expose upstream instance state and protected helpers', () => {
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const writer = implementation.PDFWriter.forContext(context, 7);
    assert.equal(writer.context, context);
    assert.equal(writer.objectsPerTick, 7);
    assert.equal(writer.parsedObjects, 0);
    assert.equal(typeof writer.shouldWaitForTick, 'function');
    assert.equal(writer.computeIndirectObjectSize([implementation.PDFRef.of(12, 3), implementation.PDFNumber.of(42)]), '12 3 obj\n42\nendobj\n\n'.length);
    const trailer = writer.createTrailerDict();
    assert.equal(String(trailer), '<<\n/Size 1\n>>');
    const streamWriter = implementation.PDFStreamWriter.forContext(context, 5);
    assert.ok(streamWriter instanceof implementation.PDFWriter);
    assert.equal(streamWriter.encodeStreams, true);
    assert.equal(streamWriter.objectsPerStream, 50);
  }
});

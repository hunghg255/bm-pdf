'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { deflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');

function lzwLiterals(bytes, earlyChange) {
  const bits = [];
  let width = 9;
  let next = 258;
  const append = code => { for (let shift = width - 1; shift >= 0; shift--) bits.push((code >>> shift) & 1); };
  append(256);
  for (const [index, byte] of bytes.entries()) { append(byte); if (index > 0) { next++; if (width < 12 && next + earlyChange === 2 ** width) width++; } }
  append(257);
  const output = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, index) => { output[Math.floor(index / 8)] |= bit << (7 - index % 8); });
  return output;
}

function trace(reader) {
  const output = [];
  for (const [method, ...args] of [['getByte'], ['getUint16'], ['peekByte'], ['getInt32'], ['reset'], ['peekBytes', 2, true], ['getBytes', 3], ['getBytes'], ['reset'], ['decode']]) {
    const value = reader[method](...args);
    output.push([method, ArrayBuffer.isView(value) ? [value.constructor.name, Array.from(value)] : value, reader.pos]);
  }
  return output;
}

test('public raw decoder preserves unfiltered view identity and the complete source cursor interface', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const input = Uint8Array.from([1, 2, 3, 255, 128, 5, 6]);
    const stream = context.stream(input);
    const reader = implementation.decodePDFRawStream(stream);
    assert.equal(reader.constructor.name, 'Stream');
    assert.equal(reader.decode(), input);
    reports.push(trace(reader));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('public decoder dispatches all five source filter names and resolves indirect LZW parameters', () => {
  const reports = [];
  const data = Uint8Array.from({ length: 600 }, (_, index) => index % 256);
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const cases = [
      [deflateSync(data), { Filter: 'FlateDecode' }],
      [Buffer.from('87cURD_*#TDfTZ)+T~>'), { Filter: 'ASCII85Decode' }],
      [Buffer.from('414243>'), { Filter: 'ASCIIHexDecode' }],
      [Uint8Array.from([2, 65, 66, 67, 254, 68, 128]), { Filter: 'RunLengthDecode' }],
    ];
    for (const early of [0, 1]) {
      const change = context.register(implementation.PDFNumber.of(early));
      const parameters = context.register(context.obj({ EarlyChange: change }));
      cases.push([lzwLiterals(data, early), { Filter: context.register(implementation.PDFName.of('LZWDecode')), DecodeParms: parameters }]);
    }
    reports.push(cases.map(([bytes, dictionary]) => {
      const reader = implementation.decodePDFRawStream(context.stream(bytes, dictionary));
      return [reader.constructor.name, trace(reader)];
    }));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('public filter arrays preserve source chain order, short parameter arrays and nested cursor behavior', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const data = Uint8Array.from({ length: 600 }, (_, index) => index % 256);
    const cases = [
      ['02414243fe4480>', { Filter: ['ASCIIHexDecode', 'RunLengthDecode'] }],
      [Buffer.from(deflateSync(data)).toString('hex') + '>', { Filter: ['ASCIIHexDecode', 'FlateDecode'], DecodeParms: [] }],
      [Buffer.from(lzwLiterals(data, 0)).toString('hex') + '>', { Filter: ['ASCIIHexDecode', 'LZWDecode'], DecodeParms: [null, { EarlyChange: 0 }] }],
    ];
    reports.push(cases.map(([bytes, dictionary]) => trace(implementation.decodePDFRawStream(context.stream(bytes, dictionary)))));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('public decoder retains source predictor handling instead of applying native PDF-loader predictors', () => {
  const bytes = Uint8Array.from([0, 10, 20, 30, 2, 1, 2, 3]);
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const stream = context.stream(deflateSync(bytes), { Filter: 'FlateDecode', DecodeParms: { Predictor: 12, Columns: 3 } });
    assert.deepEqual(Array.from(implementation.decodePDFRawStream(stream).decode()), Array.from(bytes));
  }
});

test('public decoder rejects unsupported names/abbreviations and preserves source type error messages', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const cases = [1, true, implementation.PDFString.of('FlateDecode'), [1], [null], 'DCTDecode', 'Fl', 'AHx', 'RL', 'bad name'];
    const errors = cases.map(Filter => {
      let message;
      assert.throws(() => implementation.decodePDFRawStream(context.stream('', { Filter })), error => { message = error.message; return true; });
      return message;
    });
    assert.throws(() => implementation.decodePDFRawStream(context.stream('', { Filter: ['ASCIIHexDecode'], DecodeParms: true })), /DecodeParms.lookupMaybe is not a function/);
    const noFilter = implementation.decodePDFRawStream(context.stream('plain', { Filter: null }));
    assert.equal(Buffer.from(noFilter.decode()).toString(), 'plain');
    reports.push(errors);
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.throws(() => native.decodePDFRawStream(native.PDFContext.create().stream('', { Filter: 'DCTDecode' })), native.UnsupportedEncodingError);
  assert.throws(() => native.decodePDFRawStream(native.PDFContext.create().stream('', { Filter: 'LZWDecode', DecodeParms: { EarlyChange: 2 } })), /Expected LZW EarlyChange 0 or 1/);
});

test('public Flate dispatch retains eager header errors and source lazy malformed-block failures', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    assert.throws(() => implementation.decodePDFRawStream(context.stream('', { Filter: 'FlateDecode' })), /Invalid header in flate stream/);
    const reader = implementation.decodePDFRawStream(context.stream(Uint8Array.from([120, 1, 7]), { Filter: 'FlateDecode' }));
    assert.throws(() => reader.decode(), /Unknown block type in flate stream/);
    reports.push([reader.eof, Array.from(reader.decode())]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('public native decoder consumes loaded graph refs and emits independently decodable filter fixtures', async () => {
  mkdirSync('test-output', { recursive: true });
  const data = Uint8Array.from({ length: 600 }, (_, index) => index % 256);
  for (const compressed of [false, true]) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    const filter = source.context.register(source.context.obj(['ASCIIHexDecode', 'FlateDecode']));
    const early = source.context.register(source.context.obj({ EarlyChange: 0 }));
    const refs = [
      source.context.register(source.context.stream(deflateSync(data), { Filter: 'FlateDecode' })),
      source.context.register(source.context.stream(Buffer.from(deflateSync(data)).toString('hex') + '>', { Filter: filter })),
      source.context.register(source.context.stream(lzwLiterals(data, 0), { Filter: 'LZWDecode', DecodeParms: early })),
      source.context.register(source.context.stream('87cURD_*#TDfTZ)+T~>', { Filter: 'ASCII85Decode' })),
    ];
    const input = await source.save({ useObjectStreams: compressed });
    const document = await native.PDFDocument.load(input, { updateMetadata: false });
    const oracle = await upstream.PDFDocument.load(input, { updateMetadata: false });
    for (const ref of refs) {
      const raw = document.context.lookup(native.PDFRef.of(ref.objectNumber), native.PDFRawStream);
      assert.deepEqual(trace(native.decodePDFRawStream(raw)), trace(upstream.decodePDFRawStream(oracle.context.lookup(ref))));
    }
    writeFileSync(`test-output/public-decoder-${compressed}-native.pdf`, await document.save());
    writeFileSync(`test-output/public-decoder-${compressed}.json`, JSON.stringify(refs.map(ref => [ref.objectNumber, ref.generationNumber])));
  }
});

test('public decoder observes loaded payload/dictionary and staged indirect-filter replacements before save', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  const selected = source.context.register(source.context.stream(deflateSync(Buffer.from('first')), { Filter: 'FlateDecode' }));
  const input = await source.save({ useObjectStreams: false });
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
    const raw = document.context.lookup(implementation.PDFRef.of(selected.objectNumber), implementation.PDFRawStream);
    const name = implementation.PDFName.of('Filter');
    raw.dict.set(name, implementation.PDFName.of('ASCIIHexDecode'));
    raw.contents = Buffer.from('7365636f6e64>');
    assert.equal(Buffer.from(implementation.decodePDFRawStream(raw).decode()).toString(), 'second');
    const filters = document.context.register(document.context.obj(['ASCIIHexDecode', 'RunLengthDecode']));
    raw.dict.set(name, filters);
    raw.contents = Buffer.from('01414280>');
    assert.equal(Buffer.from(implementation.decodePDFRawStream(raw).decode()).toString(), 'AB');
    document.context.assign(filters, document.context.obj(['ASCIIHexDecode']));
    raw.contents = Buffer.from('7468697264>');
    assert.equal(Buffer.from(implementation.decodePDFRawStream(raw).decode()).toString(), 'third');
    const parsed = await upstream.PDFDocument.load(await document.save({ useObjectStreams: false }), { updateMetadata: false });
    assert.equal(Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(selected)).decode()).toString(), 'third');
  }
});

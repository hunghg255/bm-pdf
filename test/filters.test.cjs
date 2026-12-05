'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { deflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');
const { asciiHex, ascii85, runLength, lzw, packCodes, tiffRows } = require('./filter-fixtures.cjs');

const name = value => upstream.PDFName.of(value);

async function fixture(bytes, filters, parameters) {
  const document = await upstream.PDFDocument.create();
  const page = document.addPage([200, 200]);
  const dictionary = { Filter: filters };
  if (parameters !== undefined) dictionary.DecodeParms = parameters;
  const stream = document.context.stream(bytes, dictionary);
  page.node.set(name('Contents'), document.context.obj([document.context.register(stream)]));
  return document.save();
}

async function embeddedBytes(implementation, input) {
  const document = await implementation.PDFDocument.create();
  const [embedded] = await document.embedPdf(input);
  document.addPage().drawPage(embedded);
  const parsed = await upstream.PDFDocument.load(await document.save());
  const stream = parsed.context.enumerateIndirectObjects().find(([, object]) => object instanceof upstream.PDFRawStream && object.dict.get(name('Subtype'))?.toString() === '/Form')[1];
  return Buffer.from(upstream.decodePDFRawStream(stream).decode());
}

async function decodedSource(input) {
  const document = await upstream.PDFDocument.load(input);
  const contents = document.getPage(0).node.Contents();
  return Buffer.concat(contents.asArray().flatMap(reference => [Buffer.from(upstream.decodePDFRawStream(document.context.lookup(reference)).decode()), Buffer.from('\n')]));
}

test('ASCIIHex/ASCII85/RunLength and filter chains decode exact content like upstream', async () => {
  for (const length of [0, 1, 2, 3, 4, 127, 128, 129, 8193]) {
    const expected = Buffer.from(Array.from({ length }, (_, index) => index % 37 < 8 ? 0 : index % 256));
    for (const [filter, encode] of [['ASCIIHexDecode', asciiHex], ['ASCII85Decode', ascii85], ['RunLengthDecode', runLength]]) {
      const bytes = await fixture(encode(expected), filter);
      const actual = await embeddedBytes(native, bytes);
      assert.deepEqual(actual, Buffer.concat([expected, Buffer.from('\n')]), `${filter} length ${length}`);
      assert.deepEqual(actual, await decodedSource(bytes), `${filter} length ${length}`);
    }
  }
  const expected = Buffer.from('q\n0 0.6 0.9 rg\n10 20 100 130 re f\nQ');
  const encoded = ascii85(runLength(asciiHex(deflateSync(expected))));
  const input = await fixture(encoded, ['ASCII85Decode', 'RunLengthDecode', 'ASCIIHexDecode', 'FlateDecode'], [null, null, null, null]);
  assert.deepEqual(await embeddedBytes(native, input), await decodedSource(input));
  for (const [filter, encode] of [['AHx', asciiHex], ['A85', ascii85], ['RL', runLength], ['LZW', lzw]]) {
    assert.ok((await embeddedBytes(native, await fixture(encode(expected), filter))).includes(expected));
  }
});

test('LZW handles special next-code sequences, both EarlyChange modes, widths 9-12 and resets', async () => {
  const standardVector = await fixture(Buffer.from('800b6050220c0c8501', 'hex'), 'LZWDecode');
  assert.deepEqual(await embeddedBytes(native, standardVector), Buffer.from('-----A---B\n'));
  const random = Buffer.alloc(24000);
  let state = 123456789;
  for (let index = 0; index < random.length; index++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; random[index] = state >>> 24; }
  for (const earlyChange of [0, 1]) {
    for (const reset of [false, true]) {
      for (const expected of [Buffer.from('AAAAAAAAAAAAAAAABABABABABABABABABABABAB'), Buffer.from('TOBEORNOTTOBEORTOBEORNOT'), random]) {
        const bytes = await fixture(lzw(expected, earlyChange, reset), 'LZWDecode', { EarlyChange: earlyChange });
        if (expected === random) {
          mkdirSync('test-output', { recursive: true });
          writeFileSync(`test-output/lzw-early${earlyChange}-reset${Number(reset)}.pdf`, bytes);
          writeFileSync('test-output/lzw-expected.bin', expected);
        }
        const actual = await embeddedBytes(native, bytes);
        assert.deepEqual(actual, Buffer.concat([expected, Buffer.from('\n')]), `EarlyChange ${earlyChange} reset ${reset}`);
        assert.deepEqual(actual, await decodedSource(bytes));
      }
    }
  }
  const clears = await fixture(packCodes([256, 65, 256, 256, 66, 257]), 'LZWDecode');
  assert.ok((await embeddedBytes(native, clears)).includes(Buffer.from('AB')));
});

test('TIFF predictors reconstruct packed, 8-bit and 16-bit multi-channel rows through Flate and LZW', async () => {
  for (const bits of [1, 2, 4, 8, 16]) {
    for (const colors of [1, 3, 4]) {
      const columns = 7;
      const mask = 2 ** bits - 1;
      const rows = Array.from({ length: 3 }, (_, row) => Array.from({ length: columns * colors }, (_, column) => (row * 5001 + column * 3001) & mask));
      const { encoded, original } = tiffRows(rows, bits, colors);
      for (const [filter, encode] of [['FlateDecode', deflateSync], ['LZWDecode', lzw]]) {
        const input = await fixture(encode(encoded), filter, { Predictor: 2, Colors: colors, Columns: columns, BitsPerComponent: bits });
        assert.deepEqual(await embeddedBytes(native, input), Buffer.concat([original, Buffer.from('\n')]), `${filter} bits ${bits} colors ${colors}`);
      }
    }
  }
});

test('malformed encodings fail instead of truncating, looping or writing invalid native forms', async () => {
  for (const [filter, bytes, parameters] of [
    ['ASCIIHexDecode', Buffer.from('xy>')],
    ['ASCII85Decode', Buffer.from('!~>')],
    ['ASCII85Decode', Buffer.from('!z~>')],
    ['ASCII85Decode', Buffer.from('uuuuu~>')],
    ['ASCII85Decode', Buffer.from('xx~>')],
    ['ASCII85Decode', Buffer.from('z~')],
    ['RunLengthDecode', Buffer.from([3, 0])],
    ['RunLengthDecode', Buffer.from([255])],
    ['LZWDecode', Buffer.from([])],
    ['LZWDecode', packCodes([256, 258, 257])],
    ['LZWDecode', packCodes([256, 65, 300, 257])],
    ['LZWDecode', lzw(Buffer.from('abc')), { EarlyChange: 2 }],
  ]) {
    const input = await fixture(bytes, filter, parameters);
    await assert.rejects(embeddedBytes(native, input), undefined, `${filter} ${bytes.toString('hex')}`);
  }
  const valid = lzw(Buffer.from('A short LZW stream with several words'));
  for (let length = 0; length < valid.length; length++) await assert.rejects(embeddedBytes(native, await fixture(valid.subarray(0, length), 'LZWDecode')), /TruncatedLzwStream/);
  await assert.rejects(embeddedBytes(native, await fixture(Buffer.from('>'), Array(65).fill('ASCIIHexDecode'))), /TooManyStreamFilters/);
});

test('run-length expansion stops at the native decoded-size bound', async () => {
  const runs = 64 * 1024 * 1024 / 128 + 1;
  const encoded = Buffer.alloc(runs * 2 + 1);
  for (let index = 0; index < runs; index++) { encoded[index * 2] = 129; encoded[index * 2 + 1] = 65; }
  encoded[encoded.length - 1] = 128;
  await assert.rejects(embeddedBytes(native, await fixture(encoded, 'RunLengthDecode')), /DecodedStreamTooLarge/);
});

test('filter render fixtures preserve original streams and embed decoded graphics', async () => {
  mkdirSync('test-output', { recursive: true });
  const content = Buffer.from('q\n0.1 0.6 0.9 rg\n20 30 120 90 re f\n1 0 0 RG\n5 w\n10 10 m 180 170 l S\nQ');
  for (const [filter, encode] of [['ASCIIHexDecode', asciiHex], ['ASCII85Decode', ascii85], ['RunLengthDecode', runLength], ['LZWDecode', lzw]]) {
    const original = await fixture(encode(content), filter);
    writeFileSync(`test-output/filter-${filter}-source.pdf`, original);
    const document = await native.PDFDocument.create();
    const [embedded] = await document.embedPdf(original);
    document.addPage([200, 200]).drawPage(embedded);
    writeFileSync(`test-output/filter-${filter}-native.pdf`, await document.save());
    const source = await native.PDFDocument.load(original);
    const saved = await upstream.PDFDocument.load(await source.save());
    assert.equal(saved.getPageCount(), 1);
  }
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const native = require('../lib/core/decode/readers');
const upstream = {
  Stream: require('pdf-lib/cjs/core/streams/Stream').default,
  LZWStream: require('pdf-lib/cjs/core/streams/LZWStream').default,
};

function pack(codes, earlyChange) {
  const bits = [];
  let width = 9;
  let next = 258;
  let previous = false;
  for (const code of codes) {
    for (let shift = width - 1; shift >= 0; shift--) bits.push((code >>> shift) & 1);
    if (code === 256) { width = 9; next = 258; previous = false; }
    else if (code !== 257) {
      if (previous) { next++; if (width < 12 && next + earlyChange === 2 ** width) width++; }
      previous = true;
    }
  }
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, index) => { bytes[Math.floor(index / 8)] |= bit << (7 - index % 8); });
  return bytes;
}

function stateReport(stream) {
  const state = stream.lzwState;
  return [stream.pos, stream.bufferLength, stream.buffer.length, stream.eof, stream.stream.pos, stream.cachedData, stream.bitsCached, state && {
    earlyChange: state.earlyChange, codeLength: state.codeLength, nextCode: state.nextCode, prevCode: state.prevCode, currentSequenceLength: state.currentSequenceLength,
    values: Array.from(state.dictionaryValues), lengths: Array.from(state.dictionaryLengths), previous: Array.from(state.dictionaryPrevCodes), sequence: Array.from(state.currentSequence),
  }];
}

function blockReport(implementation, bytes, earlyChange) {
  const stream = new implementation.LZWStream(new implementation.Stream(Uint8Array.from(bytes)), 0, earlyChange);
  const initial = stream.lzwState;
  const states = [];
  while (!stream.eof) {
    stream.readBlock();
    states.push(stateReport(stream));
    assert.ok(states.length < 1000);
  }
  const output = Array.from(stream.decode());
  stream.reset();
  const peek = Array.from(stream.peekBytes(4));
  const prefix = Array.from(stream.getBytes(3));
  const suffix = Array.from(stream.getBytes());
  const final = [initial.nextCode, initial.codeLength, initial.prevCode, initial.currentSequenceLength];
  return [states, output, peek, prefix, suffix, final];
}

test('incremental native LZW handles literal, dictionary, KwKwK, clear and end codes for both EarlyChange modes', () => {
  for (const early of [0, 1]) {
    for (const codes of [[256, 65, 66, 258, 257], [256, 65, 258, 259, 257], [256, 65, 66, 256, 67, 68, 258, 257], [257], [256, 257], [...new Array(512).fill(256), 257]]) {
      const bytes = pack(codes, early);
      assert.deepEqual(blockReport(native, bytes, early), blockReport(upstream, bytes, early), `${early}: ${codes}`);
    }
    assert.deepEqual(Array.from(new native.LZWStream(new native.Stream(pack([256, 65, 258, 259, 257], early)), undefined, early).decode()), [65, 65, 65, 65, 65, 65]);
  }
});

test('native LZW preserves 512-code blocks, 9-12 bit transitions and dictionary saturation', () => {
  for (const early of [0, 1]) {
    const literals = Array.from({ length: 5000 }, (_, index) => index % 256);
    const codes = [256, ...literals, 256, 90, 91, 258, 257];
    const bytes = pack(codes, early);
    assert.deepEqual(blockReport(native, bytes, early), blockReport(upstream, bytes, early));
    const result = new native.LZWStream(new native.Stream(bytes), 2049, early);
    assert.deepEqual(Array.from(result.decode()), [...literals, 90, 91, 90, 91]);
  }
});

test('native LZW retains source EOF null-code padding and lenient future-code behavior', () => {
  for (const early of [0, 1]) {
    for (const bytes of [[], [128], [128, 16], pack([256, 299, 65, 300, 257], early), pack([256, 65], early)]) {
      assert.deepEqual(blockReport(native, bytes, early), blockReport(upstream, bytes, early));
    }
    const empty = new native.LZWStream(new native.Stream(new Uint8Array(0)), undefined, early);
    assert.deepEqual(Array.from(empty.decode()), new Array(512).fill(0));
    assert.equal(empty.eof, true);
    assert.notEqual(empty.lzwState, undefined);
  }
});

test('LZW bit reads preserve signed cache state and discarded partial EOF bits', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const reader = new implementation.LZWStream(new implementation.Stream(Uint8Array.from([255, 0, 170, 85, 240])), undefined, 1);
    const states = [1, 8, 5, 12, 7, 9, 3].map(width => [reader.readBits(width), reader.cachedData, reader.bitsCached, reader.eof, reader.stream.pos]);
    reports.push(states);
    assert.notEqual(reader.lzwState.dictionaryValues.buffer, reader.lzwState.dictionaryLengths.buffer);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('native LZW dictionaries and block cursors match deterministic malformed source samples', () => {
  let seed = 0x42face;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let sample = 0; sample < 80; sample++) {
    const bytes = Uint8Array.from({ length: next() % 101 }, () => next() >>> 24);
    const early = sample % 2;
    assert.deepEqual(blockReport(native, bytes, early), blockReport(upstream, bytes, early), `sample ${sample}`);
  }
});

test('native LZW adapter guards reject invalid code, state and buffer bounds before mutation', () => {
  const binding = require('../lib/native/binding');
  const reader = new native.LZWStream(new native.Stream(new Uint8Array(0)), undefined, 1);
  const state = reader.lzwState;
  const buffers = { values: Buffer.from(state.dictionaryValues.buffer), lengths: Buffer.from(state.dictionaryLengths.buffer), previous: Buffer.from(state.dictionaryPrevCodes.buffer), sequence: Buffer.from(state.currentSequence.buffer) };
  const metadata = { nextCode: 258, codeLength: 9, sequenceLength: 0, earlyChange: 1, previousCode: null };
  const before = Object.values(buffers).map(value => Buffer.from(value));
  const step = (arrays, state, code) => binding.stepLzwReader(arrays.values, arrays.lengths, arrays.previous, arrays.sequence, state, code);
  assert.throws(() => step(buffers, metadata, 4096), /InvalidLzwReaderCode/);
  assert.throws(() => step(buffers, { ...metadata, nextCode: 0xfffffffe }, 65), /InvalidLzwReaderState/);
  assert.throws(() => step({ ...buffers, values: Buffer.alloc(0) }, metadata, 65), /InvalidLzwReaderArrays/);
  assert.throws(() => step({ ...buffers, lengths: Buffer.alloc(1) }, metadata, 65), /InvalidLzwReaderArrays/);
  assert.deepEqual(Object.values(buffers), before);
});

test('native LZW and ASCIIHex readers compose without consuming trailing source bytes after end code', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const codes = pack([256, 65, 66, 258, 257], 1);
    const bytes = Uint8Array.from([...codes, 99, 100, 101]);
    const source = new implementation.Stream(bytes);
    const reader = new implementation.LZWStream(source, undefined, 1);
    assert.equal(reader.getByte(), 65);
    assert.deepEqual(Array.from(reader.decode()), [65, 66, 65, 66]);
    assert.equal(source.pos, codes.length);
    reader.readBlock();
    assert.equal(source.pos, codes.length);
    reports.push(Array.from(source.getBytes()));
  }
  assert.deepEqual(reports[1], reports[0]);
  const hex = new native.AsciiHexStream(new native.Stream(Buffer.from(Buffer.from(pack([256, 65, 66, 258, 257], 1)).toString('hex') + '>')));
  assert.deepEqual(Array.from(new native.LZWStream(hex, undefined, 1).decode()), [65, 66, 65, 66]);
});

test('loaded native raw streams retain indirect LZW parameters and independently decodable bytes', async () => {
  const oracle = require('pdf-lib');
  const implementation = require('..');
  mkdirSync('test-output', { recursive: true });
  for (const early of [0, 1]) for (const compressed of [false, true]) {
    const source = await oracle.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    const change = source.context.register(oracle.PDFNumber.of(early));
    const parameters = source.context.register(source.context.obj({ EarlyChange: change }));
    const bytes = pack([256, ...Array.from({ length: 1000 }, (_, index) => index % 256), 257], early);
    const selected = source.context.register(source.context.stream(bytes, { Filter: 'LZWDecode', DecodeParms: parameters }));
    const document = await implementation.PDFDocument.load(await source.save({ useObjectStreams: compressed }), { updateMetadata: false });
    const raw = document.context.lookup(implementation.PDFRef.of(selected.objectNumber), implementation.PDFRawStream);
    const value = raw.dict.lookup(implementation.PDFName.of('DecodeParms'), implementation.PDFDict).lookup(implementation.PDFName.of('EarlyChange'), implementation.PDFNumber).asNumber();
    assert.equal(value, early);
    const reader = new native.LZWStream(new native.Stream(raw.contents), undefined, value);
    assert.deepEqual(Array.from(reader.decode()), Array.from({ length: 1000 }, (_, index) => index % 256));
    writeFileSync(`test-output/lzw-reader-${early}-${compressed}-native.pdf`, await document.save());
    writeFileSync(`test-output/lzw-reader-${early}-${compressed}.json`, JSON.stringify([selected.objectNumber, selected.generationNumber]));
  }
});

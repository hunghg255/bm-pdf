'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = Object.fromEntries(['Stream', 'DecodeStream', 'AsciiHexStream', 'Ascii85Stream', 'RunLengthStream'].map(name => [name, require(`pdf-lib/cjs/core/streams/${name}`).default]));
const native = require('../lib/core/decode/readers');

function report(value) {
  return ArrayBuffer.isView(value) ? [value.constructor.name, Array.from(value)] : value;
}

function trace(stream) {
  const operations = [
    ['getByte'], ['getUint16'], ['peekByte'], ['getByte'], ['getInt32'], ['reset'],
    ['getBytes', 2], ['peekBytes', 2, true], ['skip', 0], ['getBytes', 0],
    ['peekByte'], ['getByte'], ['skip', -2], ['peekBytes'], ['getBytes', 1], ['reset'],
  ];
  return operations.map(([method, ...arguments_]) => {
    const value = stream[method](...arguments_);
    return [method, report(value), stream.pos, stream.bufferLength, stream.eof];
  });
}

test('Stream preserves source byte views, cursor/end quirks and primitive read traces', () => {
  for (const input of [new Uint8Array(0), Uint8Array.from([0, 128, 255, 1, 2, 3, 4, 5]), Buffer.from([1, 2, 3, 4])]) {
    for (const [start, length] of [[undefined, undefined], [0, 2], [1, 2], [2, 0], [-1, 3]]) {
      const actual = new native.Stream(input, start, length);
      const expected = new upstream.Stream(input, start, length);
      assert.equal(actual.bytes, input);
      assert.equal(actual.decode(), input);
      assert.deepEqual([actual.start, actual.end, actual.length, actual.isEmpty], [expected.start, expected.end, expected.length, expected.isEmpty]);
      assert.deepEqual(trace(actual), trace(expected));
      actual.skip(1); expected.skip(1);
      actual.moveStart(); expected.moveStart();
      actual.reset(); expected.reset();
      assert.deepEqual([actual.start, actual.pos, actual.length], [expected.start, expected.pos, expected.length]);
      for (const [childStart, childLength] of [[0, 1], [1, 2], [2, 0]]) {
        const child = actual.makeSubStream(childStart, childLength);
        const oracle = expected.makeSubStream(childStart, childLength);
        assert.ok(child instanceof native.Stream);
        assert.equal(child.bytes, input);
        assert.deepEqual([child.start, child.end, report(child.getBytes())], [oracle.start, oracle.end, report(oracle.getBytes())]);
      }
    }
  }
});

function chunked(implementation, chunks, hint) {
  return new class Chunked extends implementation.DecodeStream {
    constructor() { super(hint); this.blocks = 0; }
    readBlock() {
      const block = chunks[this.blocks++];
      if (block === undefined) { this.eof = true; return; }
      this.ensureBuffer(this.bufferLength + block.length).set(block, this.bufferLength);
      this.bufferLength += block.length;
    }
  }();
}

test('DecodeStream supports lazy subclasses, exact buffer growth, reset/peek/substream behavior', () => {
  const chunks = [new Uint8Array(0), Uint8Array.from([0, 128]), Uint8Array.from([255, 1, 2, 3, 4, 5])];
  for (const hint of [undefined, 0, 511, 512, 513, 1025]) {
    const actual = chunked(native, chunks, hint);
    const expected = chunked(upstream, chunks, hint);
    assert.equal(actual.minBufferLength, expected.minBufferLength);
    assert.equal(actual.isEmpty, expected.isEmpty);
    assert.equal(actual.blocks, expected.blocks);
    assert.deepEqual(trace(actual), trace(expected));
    assert.deepEqual(report(actual.decode()), report(expected.decode()));
    assert.equal(actual.blocks, expected.blocks);
    for (const [start, length] of [[0, 2], [1, 2], [4, 4]]) {
      const child = actual.makeSubStream(start, length);
      const oracle = expected.makeSubStream(start, length);
      assert.deepEqual([child.start, child.end, report(child.getBytes())], [oracle.start, oracle.end, report(oracle.getBytes())]);
    }
    const prior = actual.buffer;
    assert.equal(actual.ensureBuffer(prior.length), prior);
    const next = actual.ensureBuffer(prior.length + 1);
    assert.equal(next.length, expected.ensureBuffer(prior.length + 1).length);
    assert.deepEqual(Array.from(next.subarray(0, 8)), Array.from(prior.subarray(0, 8)));
  }
  const first = new native.DecodeStream();
  const second = new native.DecodeStream();
  assert.equal(first.buffer, second.buffer);
  assert.throws(() => first.readBlock(), { message: 'Method DecodeStream.readBlock() not implemented' });
  assert.throws(() => first.getByte(), { message: 'Method DecodeStream.readBlock() not implemented' });
});

test('Stream and DecodeStream retain distinct no-length, clamped-view and EOF-peek semantics', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const input = Uint8Array.from([1, 2, 3]);
    const raw = new implementation.Stream(input);
    assert.deepEqual(Array.from(raw.getBytes()), [1, 2, 3]);
    assert.equal(raw.pos, 0);
    raw.getBytes(3);
    assert.equal(raw.peekByte(), -1);
    assert.equal(raw.pos, 2);
    const decoder = chunked(implementation, [input]);
    assert.deepEqual(Array.from(decoder.getBytes()), [1, 2, 3]);
    assert.equal(decoder.pos, 3);
    assert.equal(decoder.peekByte(), -1);
    assert.equal(decoder.pos, 2);
    const clamped = new Uint8ClampedArray([4, 5, 6]);
    const reader = new implementation.Stream(clamped);
    const copy = reader.getBytes(1, true);
    assert.notEqual(copy.buffer, clamped.buffer);
    decoder.buffer = clamped;
    decoder.bufferLength = clamped.length;
    decoder.reset();
    const view = decoder.getBytes(1, true);
    assert.equal(view.buffer, clamped.buffer);
    reports.push([report(copy), report(view), decoder.pos]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

function decoderReport(implementation, name, bytes, hint) {
  const source = new implementation.Stream(Uint8Array.from(bytes));
  const stream = new implementation[name](source, hint);
  const states = [];
  while (!stream.eof) {
    stream.readBlock();
    states.push([stream.pos, stream.bufferLength, stream.buffer.length, stream.eof, source.pos, stream.firstDigit, stream.input ? Array.from(stream.input) : undefined]);
    assert.ok(states.length < 20000, name);
  }
  const all = Array.from(stream.decode());
  stream.reset();
  return [states, all, trace(stream), source.pos, stream.minBufferLength];
}

test('native ASCIIHex blocks match source nibble state, block boundaries and lenient malformed input', () => {
  const samples = ['', '>', 'ABC>', 'ABC', 'zzA?B/C>', '41 42\0\f43> trailing', `A${'z'.repeat(7999)}B>`, 'ab'.repeat(5000) + '>'];
  for (const text of samples) {
    const bytes = Buffer.from(text, 'latin1');
    assert.deepEqual(decoderReport(native, 'AsciiHexStream', bytes, 17), decoderReport(upstream, 'AsciiHexStream', bytes, 17), text.slice(0, 40));
  }
  const odd = new native.AsciiHexStream(new native.Stream(Buffer.from('C')));
  assert.deepEqual(Array.from(odd.decode()), []);
  assert.equal(odd.firstDigit, 12);
});

test('native ASCII85 groups match source partial padding, overflow, whitespace and consumed markers', () => {
  const samples = ['', '~>', 'z~>', '87cURD_*#TDfTZ)+T~>', '!!!!~>', 'A~>', '!!', 'uuuuu~>', '\0!!!!~>', ' \t\r\nz z 87cUR~>ignored', 'z'.repeat(200) + '~>'];
  for (const text of samples) {
    assert.deepEqual(decoderReport(native, 'Ascii85Stream', Buffer.from(text, 'latin1'), 1025), decoderReport(upstream, 'Ascii85Stream', Buffer.from(text, 'latin1'), 1025), text.slice(0, 40));
  }
});

test('native run-length blocks preserve literal/repeat boundaries and source truncated-run zero padding', () => {
  const samples = [[], [128], [128, 0, 99], [0, 65, 128], [2, 65, 66, 67, 254, 90, 128], [2, 65, 66], [255, 1], [129, 255, 128], [127, 1, 2, 3]];
  for (const bytes of samples) assert.deepEqual(decoderReport(native, 'RunLengthStream', bytes, 2), decoderReport(upstream, 'RunLengthStream', bytes, 2), String(bytes));
});

test('native reader chains decode binary data and support interleaved cursor operations', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const raw = new implementation.Stream(Buffer.from('02414243fe4480>', 'ascii'));
    const hex = new implementation.AsciiHexStream(raw);
    const run = new implementation.RunLengthStream(hex);
    const first = run.getByte();
    const peek = Array.from(run.peekBytes(3));
    const rest = Array.from(run.getBytes());
    assert.deepEqual(Array.from(run.decode()), [65, 66, 67, 68, 68, 68]);
    run.reset();
    reports.push([first, peek, rest, Array.from(run.getBytes(2)), run.pos]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('native decoder block state matches source for deterministic malformed byte samples', () => {
  let seed = 0x13579bdf;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let sample = 0; sample < 120; sample++) {
    const bytes = Uint8Array.from({ length: next() % 49 }, () => next() >>> 24);
    for (const name of ['AsciiHexStream', 'Ascii85Stream', 'RunLengthStream']) {
      assert.deepEqual(decoderReport(native, name, bytes), decoderReport(upstream, name, bytes), `${name} sample ${sample}`);
    }
  }
});

test('native readers consume loaded raw streams with indirect filter arrays without a source fallback', async () => {
  const oracle = require('pdf-lib');
  const implementation = require('..');
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const source = await oracle.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    const filter = source.context.register(source.context.obj(['ASCIIHexDecode', 'RunLengthDecode']));
    const selected = source.context.register(source.context.stream('02414243fe4480>', { Filter: filter }));
    const input = await source.save({ useObjectStreams: compressed });
    const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
    const raw = document.context.lookup(implementation.PDFRef.of(selected.objectNumber), implementation.PDFRawStream);
    const filters = raw.dict.lookup(implementation.PDFName.of('Filter'), implementation.PDFArray);
    const classes = { ASCIIHexDecode: native.AsciiHexStream, RunLengthDecode: native.RunLengthStream };
    let reader = new native.Stream(raw.getContents());
    for (const name of filters.asArray()) reader = new classes[name.decodeText()](reader);
    const parsed = await oracle.PDFDocument.load(input, { updateMetadata: false });
    const expected = oracle.decodePDFRawStream(parsed.context.lookup(selected));
    assert.deepEqual(trace(reader), trace(expected));
    assert.deepEqual(Array.from(reader.decode()), [65, 66, 67, 68, 68, 68]);
    writeFileSync(`test-output/reader-chain-${compressed}-native.pdf`, await document.save());
    writeFileSync(`test-output/reader-chain-${compressed}.json`, JSON.stringify([selected.objectNumber, selected.generationNumber]));
  }
});

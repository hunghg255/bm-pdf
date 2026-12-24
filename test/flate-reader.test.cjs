'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deflateSync, constants } = require('node:zlib');
const native = require('../lib/core/decode/readers');
const upstream = { Stream: require('pdf-lib/cjs/core/streams/Stream').default, FlateStream: require('pdf-lib/cjs/core/streams/FlateStream').default };

function state(reader) { return [reader.pos, reader.bufferLength, reader.buffer.length, reader.eof, reader.stream.pos, reader.codeBuf, reader.codeSize]; }

function blockReport(implementation, bytes) {
  const source = new implementation.Stream(Uint8Array.from(bytes));
  let reader;
  try { reader = new implementation.FlateStream(source, 513); }
  catch (error) { return ['constructor', error.message, source.pos]; }
  const states = [];
  let message;
  try { while (!reader.eof) { reader.readBlock(); states.push(state(reader)); assert.ok(states.length < 10000); } }
  catch (error) { if (error.code === 'ERR_ASSERTION') throw error; message = error.message; states.push(state(reader)); }
  return [message, states, Array.from(reader.buffer.subarray(0, reader.bufferLength))];
}

test('Flate reader constructor matches source header validation and consumed-byte timing', () => {
  const samples = [[], [120], [0, 0], [120, 0], [120, 32], [120, 1], [136, 28]];
  for (const bytes of samples) assert.deepEqual(blockReport(native, bytes), blockReport(upstream, bytes), String(bytes));
});

test('native Flate tables and matches preserve stored/fixed/dynamic blocks, cursors and output capacities', () => {
  const samples = [Buffer.alloc(0), Buffer.from('hello hello hello '.repeat(2000)), Buffer.from(Array.from({ length: 65540 }, (_, index) => index % 251))];
  for (const options of [{ level: 0 }, { strategy: constants.Z_FIXED }, { strategy: constants.Z_HUFFMAN_ONLY }, { level: 9 }]) {
    for (const input of samples) {
      const bytes = deflateSync(input, options);
      assert.deepEqual(blockReport(native, bytes), blockReport(upstream, bytes));
      const reader = new native.FlateStream(new native.Stream(bytes));
      assert.deepEqual(Buffer.from(reader.decode()), input);
      reader.reset();
      assert.deepEqual(Buffer.from(reader.peekBytes(3)), input.subarray(0, 3));
      assert.equal(reader.pos, 0);
    }
  }
});

test('native Huffman tables match source canonical reversal, empty and oversubscribed tables', () => {
  const samples = [[], [0], [1, 1], [2, 2, 2, 2], [1, 1, 1], [0, 3, 3, 3, 3, 3, 3, 3, 3], Array.from({ length: 288 }, (_, symbol) => symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8)];
  const actual = new native.FlateStream(new native.Stream(Uint8Array.from([120, 1])));
  const expected = new upstream.FlateStream(new upstream.Stream(Uint8Array.from([120, 1])));
  for (const lengths of samples) {
    const table = actual.generateHuffmanTable(Uint8Array.from(lengths));
    const oracle = expected.generateHuffmanTable(Uint8Array.from(lengths));
    assert.ok(table[0] instanceof Int32Array);
    assert.equal(table[1], oracle[1]);
    assert.deepEqual(Array.from(table[0]), Array.from(oracle[0]));
  }
});

test('Flate reader retains source malformed stored-block padding, ignored empty check and checksum behavior', () => {
  const samples = [[120, 1, 1, 0, 0, 0, 0], [120, 1, 1, 3, 0, 0, 0, 65], [120, 1, 1, 3, 0, 252, 255, 65], [120, 1, 7], [120, 1, 5]];
  for (const bytes of samples) assert.deepEqual(blockReport(native, bytes), blockReport(upstream, bytes));
  const bytes = deflateSync(Buffer.from('checksum is not checked by the source reader'));
  bytes.fill(0, bytes.length - 4);
  assert.deepEqual(blockReport(native, bytes), blockReport(upstream, bytes));
  const truncated = new native.FlateStream(new native.Stream(Uint8Array.from(samples[2])));
  assert.deepEqual(Array.from(truncated.decode()), [65, 0, 0]);
});

test('native Flate block and bit state matches deterministic compressed-byte mutations', () => {
  const original = deflateSync(Buffer.from('abcabcabcabcxyzxyzxyz'.repeat(20)));
  let seed = 0x88fc33;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let sample = 0; sample < 80; sample++) {
    const bytes = Buffer.from(original);
    bytes[next() % bytes.length] ^= 1 << (next() % 8);
    assert.deepEqual(blockReport(native, bytes), blockReport(upstream, bytes), `sample ${sample}`);
  }
});

test('native Flate match bounds and code-length guards fail before modifying caller buffers', () => {
  const binding = require('../lib/native/binding');
  const buffer = Buffer.from('AB......');
  assert.throws(() => binding.copyFlateMatch(buffer, 7, 1, 2), /InvalidFlateMatchBounds/);
  assert.equal(buffer.toString(), 'AB......');
  binding.copyFlateMatch(buffer, 2, 2, 6);
  assert.equal(buffer.toString(), 'ABABABAB');
  assert.equal(Buffer.from(binding.expandFlateMatch(Buffer.from('AB'), 2, 6)).toString(), 'ABABAB');
  assert.deepEqual(Array.from(binding.expandFlateMatch(Buffer.from('B'), 3, 4)), [0, 0, 66, 0]);
  assert.throws(() => binding.expandFlateMatch(Buffer.from('ABC'), 2, 1), /InvalidFlateMatchBounds/);
  assert.throws(() => binding.buildFlateHuffman(Buffer.from([16])), /InvalidFlateCodeLengths/);
});

test('Flate, LZW, ASCII85 and run-length readers make no engine call per symbol', () => {
  // Each such call copied the whole output on WebAssembly: decoding a 24 MB PDF took 30 s.
  const binding = require('../lib/native/binding');
  const names = ['buildFlateHuffman', 'copyFlateMatch', 'expandFlateMatch', 'stepLzwReader', 'decodeAscii85Group', 'decodeRunLengthBlock'];
  const saved = names.map(name => binding[name]);
  for (const name of names) binding[name] = () => { throw new Error(`engine call: ${name}`); };
  try {
    const input = Buffer.from('hello hello hello '.repeat(2000));
    const decode = (Reader, bytes) => Buffer.from(new Reader(new native.Stream(Uint8Array.from(bytes)), undefined, 1).decode()).toString();
    assert.equal(decode(native.FlateStream, deflateSync(input)), input.toString());
    assert.equal(decode(native.LZWStream, [0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01]), '-----A---B');
    assert.equal(decode(native.Ascii85Stream, Buffer.from('87cURD]i,"Ebo80~>')), 'Hello World!');
    assert.equal(decode(native.RunLengthStream, [2, 65, 66, 67, 254, 90, 128]), 'ABCZZZ');
  } finally { names.forEach((name, index) => { binding[name] = saved[index]; }); }
});

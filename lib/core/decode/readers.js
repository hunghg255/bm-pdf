'use strict';

const { MethodNotImplementedError } = require('../primitives');
const binding = require('../../native/binding');

function uint16(reader) {
  const high = reader.getByte();
  const low = reader.getByte();
  return high === -1 || low === -1 ? -1 : (high << 8) + low;
}

function int32(reader) {
  const first = reader.getByte();
  const second = reader.getByte();
  const third = reader.getByte();
  const fourth = reader.getByte();
  return (first << 24) + (second << 16) + (third << 8) + fourth;
}

class Stream {
  constructor(buffer, start, length) { this.bytes = buffer; this.start = start || 0; this.pos = this.start; this.end = start && length ? start + length : buffer.length; }
  get length() { return this.end - this.start; }
  get isEmpty() { return this.length === 0; }
  getByte() { return this.pos >= this.end ? -1 : this.bytes[this.pos++]; }
  getUint16() { return uint16(this); }
  getInt32() { return int32(this); }
  getBytes(length, forceClamped = false) {
    const start = this.pos;
    let end = this.end;
    if (length) { end = start + length; if (end > this.end) end = this.end; this.pos = end; }
    const bytes = this.bytes.subarray(start, end);
    return forceClamped ? new Uint8ClampedArray(bytes) : bytes;
  }
  peekByte() { const byte = this.getByte(); this.pos--; return byte; }
  peekBytes(length, forceClamped = false) { const bytes = this.getBytes(length, forceClamped); this.pos -= bytes.length; return bytes; }
  skip(count) { this.pos += count || 1; }
  reset() { this.pos = this.start; }
  moveStart() { this.start = this.pos; }
  makeSubStream(start, length) { return new Stream(this.bytes, start, length); }
  decode() { return this.bytes; }
}

const emptyBuffer = new Uint8Array(0);

// The readers below handle single symbols (one match, code or group) and tables in
// JavaScript. An engine call per symbol costs far more than the work it does,
// and on WebAssembly each call also copies the ArrayBuffers behind its Buffers.

class DecodeStream {
  constructor(maybeMinBufferLength) {
    this.pos = 0;
    this.bufferLength = 0;
    this.eof = false;
    this.buffer = emptyBuffer;
    this.minBufferLength = 512;
    if (maybeMinBufferLength) while (this.minBufferLength < maybeMinBufferLength) this.minBufferLength *= 2;
  }
  get isEmpty() { while (!this.eof && this.bufferLength === 0) this.readBlock(); return this.bufferLength === 0; }
  getByte() {
    const position = this.pos;
    while (this.bufferLength <= position) { if (this.eof) return -1; this.readBlock(); }
    return this.buffer[this.pos++];
  }
  getUint16() { return uint16(this); }
  getInt32() { return int32(this); }
  getBytes(length, forceClamped = false) {
    const start = this.pos;
    let end;
    if (length) {
      this.ensureBuffer(start + length);
      end = start + length;
      while (!this.eof && this.bufferLength < end) this.readBlock();
      if (end > this.bufferLength) end = this.bufferLength;
    } else { while (!this.eof) this.readBlock(); end = this.bufferLength; }
    this.pos = end;
    const bytes = this.buffer.subarray(start, end);
    return forceClamped && !(bytes instanceof Uint8ClampedArray) ? new Uint8ClampedArray(bytes) : bytes;
  }
  peekByte() { const byte = this.getByte(); this.pos--; return byte; }
  peekBytes(length, forceClamped = false) { const bytes = this.getBytes(length, forceClamped); this.pos -= bytes.length; return bytes; }
  skip(count) { this.pos += count || 1; }
  reset() { this.pos = 0; }
  makeSubStream(start, length) {
    while (this.bufferLength <= start + length && !this.eof) this.readBlock();
    return new Stream(this.buffer, start, length);
  }
  decode() { while (!this.eof) this.readBlock(); return this.buffer.subarray(0, this.bufferLength); }
  readBlock() { throw new MethodNotImplementedError(this.constructor.name, 'readBlock'); }
  ensureBuffer(requested) {
    if (requested <= this.buffer.byteLength) return this.buffer;
    let size = this.minBufferLength;
    while (size < requested) size *= 2;
    const buffer = new Uint8Array(size);
    buffer.set(this.buffer);
    this.buffer = buffer;
    return buffer;
  }
}

class AsciiHexStream extends DecodeStream {
  constructor(stream, maybeLength) { super(maybeLength); this.stream = stream; this.firstDigit = -1; }
  readBlock() {
    const bytes = this.stream.getBytes(8000);
    if (!bytes.length) { this.eof = true; return; }
    const buffer = this.ensureBuffer(this.bufferLength + ((bytes.length + 1) >> 1));
    const result = binding.decodeAsciiHexBlock(Buffer.from(bytes), this.firstDigit);
    buffer.set(result.data, this.bufferLength);
    this.bufferLength += result.data.length;
    this.firstDigit = result.firstDigit;
    this.eof = result.eof || this.eof;
  }
}

function isAscii85Space(byte) { return byte === 32 || byte === 9 || byte === 13 || byte === 10; }

class Ascii85Stream extends DecodeStream {
  constructor(stream, maybeLength) { super(maybeLength); this.stream = stream; this.input = new Uint8Array(5); }
  readBlock() {
    let byte = this.stream.getByte();
    while (isAscii85Space(byte)) byte = this.stream.getByte();
    if (byte === -1 || byte === 126) { this.eof = true; return; }
    const start = this.bufferLength;
    if (byte === 122) { this.ensureBuffer(start + 4).fill(0, start, start + 4); this.bufferLength += 4; return; }
    this.input[0] = byte;
    let count = 1;
    for (; count < 5; count++) {
      byte = this.stream.getByte();
      while (isAscii85Space(byte)) byte = this.stream.getByte();
      this.input[count] = byte;
      if (byte === -1 || byte === 126) break;
    }
    const buffer = this.ensureBuffer(start + count - 1);
    this.bufferLength += count - 1;
    if (count < 5) { this.input.fill(117, count); this.eof = true; }
    // Exact below 2 ** 53; only the low 32 bits are stored.
    let number = 0;
    for (let index = 0; index < 5; index++) number = number * 85 + this.input[index] - 33;
    for (let index = 3; index >= 0; index--) { buffer[start + index] = number; number = Math.floor(number / 256); }
  }
}

class RunLengthStream extends DecodeStream {
  constructor(stream, maybeLength) { super(maybeLength); this.stream = stream; }
  readBlock() {
    const header = this.stream.getBytes(2);
    if (!header || header.length < 2 || header[0] === 128) { this.eof = true; return; }
    const count = header[0] < 128 ? header[0] + 1 : 257 - header[0];
    const buffer = this.ensureBuffer(this.bufferLength + count + (header[0] < 128 ? 0 : 1));
    if (header[0] < 128) {
      buffer[this.bufferLength] = header[1];
      if (header[0] > 0) buffer.set(this.stream.getBytes(header[0]), this.bufferLength + 1);
    } else buffer.fill(header[1], this.bufferLength, this.bufferLength + count);
    this.bufferLength += count;
  }
}

class LZWStream extends DecodeStream {
  constructor(stream, maybeLength, earlyChange) {
    super(maybeLength);
    if (earlyChange !== 0 && earlyChange !== 1) throw new TypeError('Expected LZW EarlyChange 0 or 1');
    this.stream = stream;
    this.cachedData = 0;
    this.bitsCached = 0;
    const state = this.lzwState = { earlyChange, codeLength: 9, nextCode: 258, dictionaryValues: new Uint8Array(4096), dictionaryLengths: new Uint16Array(4096), dictionaryPrevCodes: new Uint16Array(4096), currentSequence: new Uint8Array(4096), currentSequenceLength: 0 };
    for (let index = 0; index < 256; index++) { state.dictionaryValues[index] = index; state.dictionaryLengths[index] = 1; }
  }
  readBits(width) {
    let bits = this.bitsCached;
    let data = this.cachedData;
    while (bits < width) {
      const byte = this.stream.getByte();
      if (byte === -1) { this.eof = true; return null; }
      data = (data << 8) | byte;
      bits += 8;
    }
    this.bitsCached = bits -= width;
    this.cachedData = data;
    return (data >>> bits) & ((1 << width) - 1);
  }
  readBlock() {
    const state = this.lzwState;
    if (!state) return;
    const { earlyChange, dictionaryValues: values, dictionaryLengths: lengths, dictionaryPrevCodes: previousCodes, currentSequence: sequence } = state;
    let { nextCode, codeLength, prevCode: previous, currentSequenceLength: sequenceLength } = state;
    let estimated = 1024;
    let decoded = 0;
    let written = this.bufferLength;
    let buffer = this.ensureBuffer(this.bufferLength + estimated);
    for (let index = 0; index < 512; index++) {
      const code = this.readBits(codeLength);
      if (code === 256) { codeLength = 9; nextCode = 258; sequenceLength = 0; continue; }
      if (code === 257) { this.eof = true; delete this.lzwState; break; }
      const hasPrevious = sequenceLength > 0;
      // `readBits` returns null at the end of the input, which reads as zero.
      if (code < 256) { sequence[0] = code; sequenceLength = 1; }
      else if (code < nextCode) {
        sequenceLength = lengths[code];
        for (let at = sequenceLength - 1, link = code; at >= 0; at--) { sequence[at] = values[link]; link = previousCodes[link]; }
      } else sequence[sequenceLength++] = sequence[0];
      if (hasPrevious) {
        // Writes past the 4096 entries of a full dictionary are ignored.
        previousCodes[nextCode] = previous;
        lengths[nextCode] = lengths[previous] + 1;
        values[nextCode] = sequence[0];
        const threshold = ++nextCode + earlyChange;
        if ((threshold & (threshold - 1)) === 0) codeLength = Math.min(32 - Math.clz32(threshold), 12);
      }
      previous = code;
      decoded += sequenceLength;
      if (decoded > estimated) {
        while (decoded > estimated) estimated += 512;
        buffer = this.ensureBuffer(this.bufferLength + estimated);
      }
      for (let at = 0; at < sequenceLength; at++) buffer[written++] = sequence[at];
    }
    state.nextCode = nextCode;
    state.codeLength = codeLength;
    state.prevCode = previous;
    state.currentSequenceLength = sequenceLength;
    this.bufferLength = written;
  }
}

let fixedFlateTables;

// Every `maxLength`-bit suffix maps to `width << 16 | symbol`.
function flateTable(lengths) {
  let maxLength = 0;
  for (let symbol = 0; symbol < lengths.length; symbol++) if (lengths[symbol] > maxLength) maxLength = lengths[symbol];
  const size = 1 << maxLength;
  const codes = new Int32Array(size);
  for (let width = 1, code = 0, step = 2; width <= maxLength; width++, code <<= 1, step <<= 1) {
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      if (lengths[symbol] !== width) continue;
      let reversed = 0;
      for (let bit = 0, rest = code; bit < width; bit++, rest >>= 1) reversed = (reversed << 1) | (rest & 1);
      for (let slot = reversed; slot < size; slot += step) codes[slot] = (width << 16) | symbol;
      code++;
    }
  }
  return [codes, maxLength];
}

function fixedTables() {
  if (!fixedFlateTables) {
    const lengths = Uint8Array.from({ length: 288 }, (_, symbol) => symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8);
    const distances = Uint8Array.from({ length: 32 }, (_, symbol) => symbol < 30 ? 5 : 0);
    fixedFlateTables = [flateTable(lengths), flateTable(distances)];
  }
  return fixedFlateTables;
}

class FlateStream extends DecodeStream {
  constructor(stream, maybeLength) {
    super(maybeLength);
    this.stream = stream;
    const method = stream.getByte();
    const flags = stream.getByte();
    if (method === -1 || flags === -1) throw new Error(`Invalid header in flate stream: ${method}, ${flags}`);
    if ((method & 15) !== 8) throw new Error(`Unknown compression method in flate stream: ${method}, ${flags}`);
    if (((method << 8) + flags) % 31 !== 0) throw new Error(`Bad FCHECK in flate stream: ${method}, ${flags}`);
    if (flags & 32) throw new Error(`FDICT bit set in flate stream: ${method}, ${flags}`);
    this.codeSize = 0;
    this.codeBuf = 0;
  }
  getBits(width) {
    let size = this.codeSize;
    let bits = this.codeBuf;
    while (size < width) {
      const byte = this.stream.getByte();
      if (byte === -1) throw new Error('Bad encoding in flate stream');
      bits |= byte << size;
      size += 8;
    }
    const result = bits & ((1 << width) - 1);
    this.codeBuf = bits >> width;
    this.codeSize = size - width;
    return result;
  }
  getCode(table) {
    let size = this.codeSize;
    let bits = this.codeBuf;
    while (size < table[1]) {
      const byte = this.stream.getByte();
      if (byte === -1) break;
      bits |= byte << size;
      size += 8;
    }
    const entry = table[0][bits & ((1 << table[1]) - 1)];
    const width = entry >> 16;
    if (width < 1 || size < width) throw new Error('Bad encoding in flate stream');
    this.codeBuf = bits >> width;
    this.codeSize = size - width;
    return entry & 65535;
  }
  generateHuffmanTable(lengths) { return flateTable(lengths); }
  readBlock() {
    const header = this.getBits(3);
    if (header & 1) this.eof = true;
    const type = header >> 1;
    if (type === 0) {
      const read = () => { const byte = this.stream.getByte(); if (byte === -1) throw new Error('Bad block header in flate stream'); return byte; };
      const length = read() | (read() << 8);
      const check = read() | (read() << 8);
      if (check !== (~length & 65535) && (length !== 0 || check !== 0)) throw new Error('Bad uncompressed block length in flate stream');
      this.codeBuf = 0;
      this.codeSize = 0;
      const start = this.bufferLength;
      const buffer = this.ensureBuffer(start + length);
      this.bufferLength = start + length;
      if (!length) { if (this.stream.peekByte() === -1) this.eof = true; }
      else for (let position = start; position < start + length; position++) {
        const byte = this.stream.getByte();
        if (byte === -1) { this.eof = true; break; }
        buffer[position] = byte;
      }
      return;
    }
    let literalTable;
    let distanceTable;
    if (type === 1) [literalTable, distanceTable] = fixedTables();
    else if (type === 2) {
      const literals = this.getBits(5) + 257;
      const distances = this.getBits(5) + 1;
      const count = this.getBits(4) + 4;
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const lengths = new Uint8Array(19);
      for (let index = 0; index < count; index++) lengths[order[index]] = this.getBits(3);
      const table = this.generateHuffmanTable(lengths);
      const codes = new Uint8Array(literals + distances);
      let previous = 0;
      let position = 0;
      while (position < codes.length) {
        const symbol = this.getCode(table);
        if (symbol < 16) { codes[position++] = previous = symbol; continue; }
        if (symbol !== 16) previous = 0;
        const repeat = this.getBits(symbol === 16 ? 2 : symbol === 17 ? 3 : 7) + (symbol === 18 ? 11 : 3);
        codes.fill(previous, position, position + repeat);
        position += repeat;
      }
      literalTable = this.generateHuffmanTable(codes.subarray(0, literals));
      distanceTable = this.generateHuffmanTable(codes.subarray(literals));
    } else throw new Error('Unknown block type in flate stream');
    let buffer = this.buffer;
    let position = this.bufferLength;
    while (true) {
      const symbol = this.getCode(literalTable);
      if (symbol < 256) {
        if (position + 1 >= buffer.length) buffer = this.ensureBuffer(position + 1);
        buffer[position++] = symbol;
        continue;
      }
      if (symbol === 256) { this.bufferLength = position; return; }
      const extra = symbol < 265 || symbol >= 285 ? 0 : Math.floor((symbol - 265) / 4) + 1;
      const length = (symbol < 265 ? symbol - 254 : symbol >= 285 ? 258 : ((symbol - 257) % 4 + 4) * 2 ** extra + 3) + (extra ? this.getBits(extra) : 0);
      const distanceCode = this.getCode(distanceTable);
      const distanceExtra = distanceCode < 4 || distanceCode > 29 ? 0 : Math.floor(distanceCode / 2) - 1;
      const distance = (distanceCode > 29 ? 0 : distanceCode < 4 ? distanceCode + 1 : (distanceCode % 2 + 2) * 2 ** distanceExtra + 1) + (distanceExtra ? this.getBits(distanceExtra) : 0);
      if (position + length >= buffer.length) buffer = this.ensureBuffer(position + length);
      // Bytes from before the start of the output read as undefined and store zero.
      for (const end = position + length; position < end; position++) buffer[position] = buffer[position - distance];
    }
  }
}

module.exports = { Stream, DecodeStream, AsciiHexStream, Ascii85Stream, RunLengthStream, LZWStream, FlateStream };

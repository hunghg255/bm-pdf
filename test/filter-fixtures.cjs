'use strict';

function asciiHex(bytes) { return Buffer.from(Buffer.from(bytes).toString('hex') + '>'); }

function ascii85(bytes) {
  const groups = [];
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const count = Math.min(4, bytes.length - offset);
    const group = Buffer.alloc(4);
    Buffer.from(bytes).copy(group, 0, offset, offset + count);
    let value = group.readUInt32BE();
    if (value === 0 && count === 4) { groups.push('z'); continue; }
    const digits = Array(5);
    for (let index = 4; index >= 0; index--) { digits[index] = String.fromCharCode(33 + value % 85); value = Math.floor(value / 85); }
    groups.push(digits.slice(0, count + 1).join(''));
  }
  return Buffer.from(groups.join('') + '~>');
}

function runLength(bytes) {
  const chunks = [];
  let offset = 0;
  while (offset < bytes.length) {
    let count = 1;
    while (count < 128 && offset + count < bytes.length && bytes[offset + count] === bytes[offset]) count++;
    if (count > 1) { chunks.push(Buffer.from([257 - count, bytes[offset]])); offset += count; }
    else {
      const start = offset++;
      while (offset - start < 128 && offset < bytes.length && (offset + 1 === bytes.length || bytes[offset] !== bytes[offset + 1])) offset++;
      chunks.push(Buffer.from([offset - start - 1]), Buffer.from(bytes.subarray(start, offset)));
    }
  }
  return Buffer.concat([...chunks, Buffer.from([128])]);
}

function packCodes(codes, earlyChange = 1) {
  const bits = [];
  let width = 9;
  let next = 258;
  let previous = false;
  for (const code of codes) {
    for (let bit = width - 1; bit >= 0; bit--) bits.push((code >>> bit) & 1);
    if (code === 256) { width = 9; next = 258; previous = false; }
    else if (code !== 257) {
      if (previous && next < 4096) { next++; if (width < 12 && next + earlyChange === 2 ** width) width++; }
      previous = true;
    }
  }
  const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
  bits.forEach((bit, index) => { bytes[index >>> 3] |= bit << (7 - index % 8); });
  return bytes;
}

function lzw(bytes, earlyChange = 1, resetAtCapacity = true) {
  let dictionary;
  let next;
  const reset = () => { dictionary = new Map(Array.from({ length: 256 }, (_, value) => [String.fromCharCode(value), value])); next = 258; };
  reset();
  const codes = [256];
  let word = '';
  for (const byte of bytes) {
    const character = String.fromCharCode(byte);
    const combined = word + character;
    if (dictionary.has(combined)) word = combined;
    else {
      codes.push(dictionary.get(word));
      if (next < 4096) dictionary.set(combined, next++);
      else if (resetAtCapacity) { codes.push(256); reset(); }
      word = character;
    }
  }
  if (word) codes.push(dictionary.get(word));
  codes.push(257);
  return packCodes(codes, earlyChange);
}

function tiffRows(rows, bits, colors) {
  const pack = samples => {
    const output = Buffer.alloc(Math.ceil(samples.length * bits / 8));
    samples.forEach((value, index) => {
      if (bits === 16) output.writeUInt16BE(value, index * 2);
      else if (bits === 8) output[index] = value;
      else output[Math.floor(index * bits / 8)] |= value << (8 - bits - index * bits % 8);
    });
    return output;
  };
  const mask = 2 ** bits - 1;
  return {
    original: Buffer.concat(rows.map(pack)),
    encoded: Buffer.concat(rows.map(row => pack(row.map((sample, index) => (sample - (index < colors ? 0 : row[index - colors])) & mask)))),
  };
}

module.exports = { asciiHex, ascii85, runLength, lzw, packCodes, tiffRows };

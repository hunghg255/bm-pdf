'use strict';

const binding = require('./zig-out/bm-pdf.node');
const { PDFObject, PDFNumber, PDFName, PDFNull } = require('./operators');

function format(parts, dictionary) {
  const units = binding.formatPdfContainer(parts.map(text => Array.from({ length: text.length }, (_, index) => text.charCodeAt(index))), dictionary);
  let result = '';
  for (let start = 0; start < units.length; start += 8192) result += String.fromCharCode(...units.slice(start, start + 8192));
  return result;
}

class PDFArrayIsNotRectangleError extends Error {
  constructor(size) { super(`Attempted to convert PDFArray with ${size} elements to rectangle, but must have exactly 4 elements.`); }
}

class PDFArray extends PDFObject {
  constructor(context) { super(); this.array = []; this.context = context; }
  static withContext(context) { return new PDFArray(context); }
  size() { return this.array.length; }
  push(object) { this.array.push(object); }
  insert(index, object) { this.array.splice(index, 0, object); }
  indexOf(object) { const index = this.array.indexOf(object); return index === -1 ? undefined : index; }
  remove(index) { this.array.splice(index, 1); }
  set(index, object) { this.array[index] = object; }
  get(index) { return this.array[index]; }
  lookup(index, ...types) { return this.context.lookup(this.get(index), ...types); }
  lookupMaybe(index, ...types) { return this.context.lookupMaybe(this.get(index), ...types); }
  asRectangle() {
    if (this.size() !== 4) throw new PDFArrayIsNotRectangleError(this.size());
    const x = this.lookup(0, PDFNumber).asNumber();
    const y = this.lookup(1, PDFNumber).asNumber();
    const upperX = this.lookup(2, PDFNumber).asNumber();
    const upperY = this.lookup(3, PDFNumber).asNumber();
    return { x, y, width: upperX - x, height: upperY - y };
  }
  asArray() { return this.array.slice(); }
  clone(context) {
    const clone = PDFArray.withContext(context || this.context);
    for (let index = 0, length = this.size(); index < length; index++) clone.push(this.array[index]);
    return clone;
  }
  scalePDFNumbers(horizontal, vertical) {
    for (let index = 0, length = this.size(); index < length; index++) {
      const value = this.lookup(index);
      if (value instanceof PDFNumber) this.set(index, PDFNumber.of(value.asNumber() * (index % 2 === 0 ? horizontal : vertical)));
    }
  }
  toString() {
    const parts = [];
    for (let index = 0, length = this.size(); index < length; index++) parts.push(this.get(index).toString());
    return format(parts, false);
  }
  sizeInBytes() {
    let size = 3;
    for (let index = 0, length = this.size(); index < length; index++) size += this.get(index).sizeInBytes() + 1;
    return size;
  }
  copyBytesInto(buffer, offset) {
    const start = offset;
    buffer[offset++] = 91;
    buffer[offset++] = 32;
    for (let index = 0, length = this.size(); index < length; index++) {
      offset += this.get(index).copyBytesInto(buffer, offset);
      buffer[offset++] = 32;
    }
    buffer[offset++] = 93;
    return offset - start;
  }
}

class PDFDict extends PDFObject {
  constructor(map, context) { super(); this.dict = map; this.context = context; }
  static withContext(context) { return new PDFDict(new Map(), context); }
  static fromMapWithContext(map, context) { return new PDFDict(map, context); }
  keys() { return Array.from(this.dict.keys()); }
  values() { return Array.from(this.dict.values()); }
  entries() { return Array.from(this.dict.entries()); }
  set(key, value) { this.dict.set(key, value); }
  get(key, preservePDFNull = false) { const value = this.dict.get(key); return value === PDFNull && !preservePDFNull ? undefined : value; }
  has(key) { const value = this.dict.get(key); return value !== undefined && value !== PDFNull; }
  lookup(key, ...types) {
    const preserve = types.includes(PDFNull);
    const value = this.context.lookup(this.get(key, preserve), ...types);
    return value === PDFNull && !preserve ? undefined : value;
  }
  lookupMaybe(key, ...types) {
    const preserve = types.includes(PDFNull);
    const value = this.context.lookupMaybe(this.get(key, preserve), ...types);
    return value === PDFNull && !preserve ? undefined : value;
  }
  delete(key) { return this.dict.delete(key); }
  asMap() { return new Map(this.dict); }
  uniqueKey(tag = '') {
    const existing = this.keys();
    let key = PDFName.of(this.context.addRandomSuffix(tag, 10));
    while (existing.includes(key)) key = PDFName.of(this.context.addRandomSuffix(tag, 10));
    return key;
  }
  clone(context) {
    const clone = PDFDict.withContext(context || this.context);
    const entries = this.entries();
    for (const [key, value] of entries) clone.set(key, value);
    return clone;
  }
  toString() {
    const parts = [];
    for (const [key, value] of this.entries()) parts.push(key.toString(), value.toString());
    return format(parts, true);
  }
  sizeInBytes() {
    let size = 5;
    for (const [key, value] of this.entries()) size += key.sizeInBytes() + value.sizeInBytes() + 2;
    return size;
  }
  copyBytesInto(buffer, offset) {
    const start = offset;
    buffer[offset++] = 60;
    buffer[offset++] = 60;
    buffer[offset++] = 10;
    for (const [key, value] of this.entries()) {
      offset += key.copyBytesInto(buffer, offset);
      buffer[offset++] = 32;
      offset += value.copyBytesInto(buffer, offset);
      buffer[offset++] = 10;
    }
    buffer[offset++] = 62;
    buffer[offset++] = 62;
    return offset - start;
  }
}

module.exports = { PDFArray, PDFDict, PDFArrayIsNotRectangleError };

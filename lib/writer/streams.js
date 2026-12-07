'use strict';

const { PDFName, PDFNumber, PDFRef } = require('../core/primitives');
const { PDFFlateStream } = require('../core/streams');
const { Cache } = require('../core/cache');
const binding = require('../native/binding');

function objectOffset(number, offset) {
  const units = value => { const text = String(value); return Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)); };
  const codes = binding.formatPdfDocumentStructure('ObjectOffset', units(number), units(offset));
  return String.fromCharCode(...codes);
}

class PDFObjectStream extends PDFFlateStream {
  constructor(context, objects, encode = true) {
    super(context.obj({}), encode);
    this.objects = objects;
    this.offsets = this.computeObjectOffsets();
    this.offsetsString = this.computeOffsetsString();
    this.dict.set(PDFName.of('Type'), PDFName.of('ObjStm'));
    this.dict.set(PDFName.of('N'), PDFNumber.of(objects.length));
    this.dict.set(PDFName.of('First'), PDFNumber.of(this.offsetsString.length));
  }
  static withContextAndObjects(context, objects, encode = true) { return new PDFObjectStream(context, objects, encode); }
  getObjectsCount() { return this.objects.length; }
  clone(context) { return PDFObjectStream.withContextAndObjects(context || this.dict.context, this.objects.slice(), this.encode); }
  computeObjectOffsets() {
    let offset = 0;
    const offsets = new Array(this.objects.length);
    for (let index = 0, length = this.objects.length; index < length; index++) {
      offsets[index] = [this.objects[index][0].objectNumber, offset];
      offset += this.objects[index][1].sizeInBytes() + 1;
    }
    return offsets;
  }
  computeOffsetsString() {
    let result = '';
    for (let index = 0, length = this.offsets.length; index < length; index++) result += objectOffset(this.offsets[index][0], this.offsets[index][1]);
    return result;
  }
  getContentsString() {
    let result = this.offsetsString;
    for (let index = 0, length = this.objects.length; index < length; index++) result += this.objects[index][1] + '\n';
    return result;
  }
  getUnencodedContentsSize() { return this.offsetsString.length + this.offsets[this.offsets.length - 1][1] + this.objects[this.objects.length - 1][1].sizeInBytes() + 1; }
  getUnencodedContents() {
    const buffer = new Uint8Array(this.getUnencodedContentsSize());
    let offset = 0;
    for (let index = 0; index < this.offsetsString.length; index++) buffer[offset++] = this.offsetsString.charCodeAt(index);
    for (let index = 0, length = this.objects.length; index < length; index++) {
      offset += this.objects[index][1].copyBytesInto(buffer, offset);
      buffer[offset++] = 10;
    }
    return buffer;
  }
}

const numberWidth = value => Math.ceil(value.toString(2).length / 8);

function invalidate(stream) {
  stream.entryTuplesCache.invalidate();
  stream.maxByteWidthsCache.invalidate();
  stream.indexCache.invalidate();
  stream.contentsCache.invalidate();
}

class PDFCrossRefStream extends PDFFlateStream {
  constructor(dict, entries, encode = true) {
    super(dict, encode);
    this.computeIndex = () => {
      const index = [];
      let count = 0;
      for (let position = 0, length = this.entries.length; position < length; position++) {
        const number = this.entries[position].ref.objectNumber;
        if (position === 0) index.push(number);
        else if (number - this.entries[position - 1].ref.objectNumber > 1) { index.push(count, number); count = 0; }
        count++;
      }
      index.push(count);
      return index;
    };
    this.computeEntryTuples = () => {
      const tuples = new Array(this.entries.length);
      for (let index = 0, length = this.entries.length; index < length; index++) {
        const entry = this.entries[index];
        if (entry.type === 0) tuples[index] = [entry.type, entry.nextFreeObjectNumber, entry.ref.generationNumber];
        if (entry.type === 1) tuples[index] = [entry.type, entry.offset, entry.ref.generationNumber];
        if (entry.type === 2) tuples[index] = [entry.type, entry.objectStreamRef.objectNumber, entry.index];
      }
      return tuples;
    };
    this.computeMaxEntryByteWidths = () => {
      const tuples = this.entryTuplesCache.access();
      const widths = [0, 0, 0];
      for (let index = 0, length = tuples.length; index < length; index++) for (let field = 0; field < 3; field++) {
        const size = numberWidth(tuples[index][field]);
        if (size > widths[field]) widths[field] = size;
      }
      return widths;
    };
    this.entries = entries || [];
    this.entryTuplesCache = Cache.populatedBy(this.computeEntryTuples);
    this.maxByteWidthsCache = Cache.populatedBy(this.computeMaxEntryByteWidths);
    this.indexCache = Cache.populatedBy(this.computeIndex);
    dict.set(PDFName.of('Type'), PDFName.of('XRef'));
  }
  static create(dict, encode = true) { const stream = new PDFCrossRefStream(dict, [], encode); stream.addDeletedEntry(PDFRef.of(0, 65535), 0); return stream; }
  static of(dict, entries, encode = true) { return new PDFCrossRefStream(dict, entries, encode); }
  addDeletedEntry(ref, nextFreeObjectNumber) { this.entries.push({ type: 0, ref, nextFreeObjectNumber }); invalidate(this); }
  addUncompressedEntry(ref, offset) { this.entries.push({ type: 1, ref, offset }); invalidate(this); }
  addCompressedEntry(ref, objectStreamRef, index) { this.entries.push({ type: 2, ref, objectStreamRef, index }); invalidate(this); }
  clone(context) { return PDFCrossRefStream.of(this.dict.clone(context), this.entries.slice(), this.encode); }
  _packedTuples() {
    const tuples = this.entryTuplesCache.access();
    const widths = this.maxByteWidthsCache.access();
    return binding.encodePdfXrefEntries(tuples.map(tuple => tuple.map(value => value | 0)), tuples.map(tuple => tuple.map(numberWidth)), widths);
  }
  getContentsString() { let result = ''; for (const byte of this._packedTuples()) result += byte.toString(2); return result; }
  getUnencodedContentsSize() { return this.maxByteWidthsCache.access().reduce((total, width) => total + width, 0) * this.entries.length; }
  getUnencodedContents() {
    const buffer = new Uint8Array(this.getUnencodedContentsSize());
    const packed = this._packedTuples();
    buffer.set(packed.subarray(0, buffer.length));
    return buffer;
  }
  updateDict() {
    super.updateDict();
    this.dict.set(PDFName.of('W'), this.dict.context.obj(this.maxByteWidthsCache.access()));
    this.dict.set(PDFName.of('Index'), this.dict.context.obj(this.indexCache.access()));
  }
}

module.exports = { PDFObjectStream, PDFCrossRefStream };

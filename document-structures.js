'use strict';

const { PDFRef } = require('./operators');
const { formatPdfDocumentStructure } = require('./zig-out/bm-pdf.node');

const units = text => Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
const formatted = (kind, first, second = '') => formatPdfDocumentStructure(kind, units(first), units(second));
function stringFromUnits(codes) {
  let result = '';
  for (let start = 0; start < codes.length; start += 8192) result += String.fromCharCode(...codes.slice(start, start + 8192));
  return result;
}
function copyUnits(codes, buffer, offset) {
  const start = offset;
  for (const code of codes) buffer[offset++] = code;
  return offset - start;
}

class PDFHeader {
  constructor(major, minor) { this.major = String(major); this.minor = String(minor); }
  static forVersion(major, minor) { return new PDFHeader(major, minor); }
  toString() { return stringFromUnits(formatted('Header', this.major, this.minor)); }
  sizeInBytes() { return 12 + this.major.length + this.minor.length; }
  copyBytesInto(buffer, offset) { return copyUnits(formatted('Header', this.major, this.minor), buffer, offset); }
}

class PDFTrailer {
  constructor(offset) { this.lastXRefOffset = String(offset); }
  static forLastCrossRefSectionOffset(offset) { return new PDFTrailer(offset); }
  toString() { return stringFromUnits(formatted('Trailer', this.lastXRefOffset)); }
  sizeInBytes() { return 16 + this.lastXRefOffset.length; }
  copyBytesInto(buffer, offset) { return copyUnits(formatted('Trailer', this.lastXRefOffset), buffer, offset); }
}

class PDFTrailerDict {
  constructor(dict) { this.dict = dict; }
  static of(dict) { return new PDFTrailerDict(dict); }
  toString() { return `trailer\n${this.dict.toString()}`; }
  sizeInBytes() { return 8 + this.dict.sizeInBytes(); }
  copyBytesInto(buffer, offset) {
    const start = offset;
    offset += copyUnits(units('trailer\n'), buffer, offset);
    offset += this.dict.copyBytesInto(buffer, offset);
    return offset - start;
  }
}

function entryUnits(entry) {
  const offset = String(entry.offset);
  const generation = String(entry.ref.generationNumber);
  return formatted(entry.deleted ? 'EntryFree' : 'EntryLive', offset, generation);
}
function rangeUnits(range) { return formatted('Range', String(range[0].ref.objectNumber), String(range.length)); }

class PDFCrossRefSection {
  constructor(firstEntry) { this.subsections = firstEntry ? [[firstEntry]] : []; this.chunkIdx = 0; this.chunkLength = firstEntry ? 1 : 0; }
  static create() { return new PDFCrossRefSection({ ref: PDFRef.of(0, 65535), offset: 0, deleted: true }); }
  static createEmpty() { return new PDFCrossRefSection(); }
  addEntry(ref, offset) { this.append({ ref, offset, deleted: false }); }
  addDeletedEntry(ref, offset) { this.append({ ref, offset, deleted: true }); }
  append(entry) {
    if (this.chunkLength === 0) { this.subsections.push([entry]); this.chunkIdx = 0; this.chunkLength = 1; return; }
    const current = this.subsections[this.chunkIdx];
    if (entry.ref.objectNumber - current[this.chunkLength - 1].ref.objectNumber > 1) {
      this.subsections.push([entry]); this.chunkIdx++; this.chunkLength = 1;
    } else { current.push(entry); this.chunkLength++; }
  }
  toString() {
    let result = 'xref\n';
    for (let index = 0, length = this.subsections.length; index < length; index++) {
      const range = this.subsections[index];
      result += stringFromUnits(rangeUnits(range));
      for (let entry = 0, count = range.length; entry < count; entry++) result += stringFromUnits(entryUnits(range[entry]));
    }
    return result;
  }
  sizeInBytes() {
    let size = 5;
    for (let index = 0, length = this.subsections.length; index < length; index++) {
      const range = this.subsections[index];
      size += 2 + String(range[0].ref.objectNumber).length + String(range.length).length + 20 * range.length;
    }
    return size;
  }
  copyEntriesIntoBuffer(entries, buffer, offset) {
    const count = entries.length;
    for (let index = 0; index < count; index++) offset += copyUnits(entryUnits(entries[index]), buffer, offset);
    return 20 * count;
  }
  copySubsectionsIntoBuffer(subsections, buffer, offset) {
    const start = offset;
    for (let index = 0, length = subsections.length; index < length; index++) {
      offset += copyUnits(rangeUnits(subsections[index]), buffer, offset);
      offset += this.copyEntriesIntoBuffer(subsections[index], buffer, offset);
    }
    return offset - start;
  }
  copyBytesInto(buffer, offset) {
    const start = offset;
    offset += copyUnits(units('xref\n'), buffer, offset);
    offset += this.copySubsectionsIntoBuffer(this.subsections, buffer, offset);
    return offset - start;
  }
}

module.exports = { PDFHeader, PDFTrailer, PDFTrailerDict, PDFCrossRefSection };

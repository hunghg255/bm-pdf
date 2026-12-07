'use strict';

// pdf-lib's low-level streams are zlib (pako) output byte for byte.
const deflate = bytes => require('../native/binding').deflateZlibCompatible(bytes);

const { PDFObject, PDFName, PDFNumber, MethodNotImplementedError } = require('./primitives');
const { Cache } = require('./cache');

class PDFStream extends PDFObject {
  constructor(dict) { super(); this.dict = dict; }
  clone(context) { throw new MethodNotImplementedError(this.constructor.name, 'clone'); }
  getContentsString() { throw new MethodNotImplementedError(this.constructor.name, 'getContentsString'); }
  getContents() { throw new MethodNotImplementedError(this.constructor.name, 'getContents'); }
  getContentsSize() { throw new MethodNotImplementedError(this.constructor.name, 'getContentsSize'); }
  updateDict() { this.dict.set(PDFName.of('Length'), PDFNumber.of(this.getContentsSize())); }
  sizeInBytes() { this.updateDict(); return this.dict.sizeInBytes() + this.getContentsSize() + 18; }
  toString() { this.updateDict(); return `${this.dict.toString()}\nstream\n${this.getContentsString()}\nendstream`; }
  copyBytesInto(buffer, offset) {
    this.updateDict();
    const start = offset;
    offset += this.dict.copyBytesInto(buffer, offset);
    for (const character of '\nstream\n') buffer[offset++] = character.charCodeAt(0);
    const contents = this.getContents();
    for (let index = 0; index < contents.length; index++) buffer[offset++] = contents[index];
    for (const character of '\nendstream') buffer[offset++] = character.charCodeAt(0);
    return offset - start;
  }
}

class PDFRawStream extends PDFStream {
  constructor(dict, contents) { super(dict); this.contents = contents; }
  static of(dict, contents) { return new PDFRawStream(dict, contents); }
  asUint8Array() { return this.contents.slice(); }
  clone(context) { return PDFRawStream.of(this.dict.clone(context), this.contents.slice()); }
  getContentsString() {
    let result = '';
    for (let start = 0; start < this.contents.length; start += 8192) result += String.fromCharCode(...Array.prototype.slice.call(this.contents, start, start + 8192));
    return result;
  }
  getContents() { return this.contents; }
  getContentsSize() { return this.contents.length; }
}

class PDFFlateStream extends PDFStream {
  constructor(dict, encode) {
    super(dict);
    this.computeContents = () => {
      const contents = this.getUnencodedContents();
      return this.encode ? deflate(contents) : contents;
    };
    this.encode = encode;
    if (encode) dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    this.contentsCache = Cache.populatedBy(this.computeContents);
  }
  getContents() { return this.contentsCache.access(); }
  getContentsSize() { return this.contentsCache.access().length; }
  getUnencodedContents() { throw new MethodNotImplementedError(this.constructor.name, 'getUnencodedContents'); }
}

class PDFContentStream extends PDFFlateStream {
  constructor(dict, operators, encode = true) { super(dict, encode); this.operators = operators; }
  static of(dict, operators, encode = true) { return new PDFContentStream(dict, operators, encode); }
  push(...operators) { this.operators.push(...operators); }
  clone(context) {
    const operators = new Array(this.operators.length);
    for (let index = 0, length = this.operators.length; index < length; index++) operators[index] = this.operators[index].clone(context);
    return PDFContentStream.of(this.dict.clone(context), operators, this.encode);
  }
  getContentsString() {
    let result = '';
    for (let index = 0, length = this.operators.length; index < length; index++) result += this.operators[index] + '\n';
    return result;
  }
  getUnencodedContents() {
    const buffer = new Uint8Array(this.getUnencodedContentsSize());
    let offset = 0;
    for (let index = 0, length = this.operators.length; index < length; index++) {
      offset += this.operators[index].copyBytesInto(buffer, offset);
      buffer[offset++] = 10;
    }
    return buffer;
  }
  getUnencodedContentsSize() {
    let size = 0;
    for (let index = 0, length = this.operators.length; index < length; index++) size += this.operators[index].sizeInBytes() + 1;
    return size;
  }
}

module.exports = { PDFStream, PDFRawStream, PDFFlateStream, PDFContentStream };

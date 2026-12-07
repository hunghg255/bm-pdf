'use strict';
// pdf-lib's JavaScript PDF parsers (PDFObjectParser, PDFParser,
// PDFObjectStreamParser, PDFXRefStreamParser), written for bm-pdf. They
// build a standalone PDFContext with the same objects and the same recovery
// rules as pdf-lib; PDFDocument.load uses the native engine instead.
// Unlike pdf-lib they log nothing: recovered objects are visible in the
// context (as PDFInvalidObject).

const { PDFName, PDFNumber, PDFRef, PDFBool, PDFNull, PDFString, PDFHexString, PDFInvalidObject } = require('../core/primitives.js');
const { PDFArray, PDFDict } = require('../core/collections.js');
const { PDFRawStream } = require('../core/streams.js');
const { PDFHeader, PDFTrailer, PDFCrossRefSection } = require('../core/structures.js');
const { decodePDFRawStream } = require('../core/decode/decode.js');
const errors = require('../core/errors.js');
const { PDFPageLeaf, PDFPageTree, PDFCatalog } = require('./structures.js');
const { waitForTick } = require('./utils.js');

const bytesOf = text => Array.from(text, character => character.charCodeAt(0));
const CR = 13;
const LF = 10;
const keywords = {
  header: bytesOf('%PDF-'), eof: bytesOf('%%EOF'), obj: bytesOf('obj'), endobj: bytesOf('endobj'), xref: bytesOf('xref'),
  trailer: bytesOf('trailer'), startxref: bytesOf('startxref'), true: bytesOf('true'), false: bytesOf('false'), null: bytesOf('null'),
  stream: bytesOf('stream'), endstream: bytesOf('endstream'),
};
// "stream" followed by its end-of-line, longest form first.
const streamStarts = [[32, CR, LF], [CR, LF], [CR], [LF], []].map(end => [...keywords.stream, ...end]);
// "endstream" with the end-of-line before it, longest form first.
const streamEnds = [[CR, LF], [CR], [LF], []].map(start => [...start, ...keywords.endstream]);

const table = codes => {
  const result = new Uint8Array(256);
  for (const code of codes) result[code] = 1;
  return result;
};
const isDigit = table(bytesOf('0123456789'));
const isNumeric = table(bytesOf('0123456789.+-'));
const isWhitespace = table([0, 9, 10, 12, 13, 32]);
const isDelimiter = table(bytesOf('()<>[]{}/%'));

const text = (bytes, start, end) => {
  let result = '';
  for (let index = start; index < end; index += 8192) result += String.fromCharCode.apply(null, bytes.subarray(index, Math.min(end, index + 8192)));
  return result;
};

// A cursor over bytes that tracks the line and column for error messages.
class ByteStream {
  static of(bytes) { return new ByteStream(bytes); }
  static fromPDFRawStream(rawStream) { return ByteStream.of(decodePDFRawStream(rawStream).decode()); }

  constructor(bytes) {
    this.bytes = bytes;
    this.length = bytes.length;
    this.idx = 0;
    this.line = 0;
    this.column = 0;
  }

  moveTo(offset) { this.idx = offset; }

  next() {
    const byte = this.bytes[this.idx++];
    if (byte === LF) {
      this.line += 1;
      this.column = 0;
    } else {
      this.column += 1;
    }
    return byte;
  }

  assertNext(expected) {
    if (this.peek() !== expected) throw new errors.NextByteAssertionError(this.position(), expected, this.peek());
    return this.next();
  }

  peek() { return this.bytes[this.idx]; }
  peekAhead(steps) { return this.bytes[this.idx + steps]; }
  peekAt(offset) { return this.bytes[offset]; }
  done() { return this.idx >= this.length; }
  offset() { return this.idx; }
  slice(start, end) { return this.bytes.slice(start, end); }
  position() { return { line: this.line, column: this.column, offset: this.idx }; }
}

class BaseParser {
  constructor(bytes, capNumbers = false) {
    this.bytes = bytes;
    this.capNumbers = capNumbers;
  }

  // Consumes bytes while `accept(byte)` holds and returns them as text.
  takeWhile(accept) {
    const start = this.bytes.offset();
    while (!this.bytes.done() && accept(this.bytes.peek())) this.bytes.next();
    return text(this.bytes.bytes, start, this.bytes.offset());
  }

  parseRawInt() {
    const value = this.takeWhile(byte => isDigit[byte]);
    const number = Number(value);
    if (!value || !Number.isFinite(number)) throw new errors.NumberParsingError(this.bytes.position(), value);
    return number;
  }

  // A sign, digits and at most one period, then digits.
  parseRawNumber() {
    let value = '';
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (!isNumeric[byte]) break;
      value += String.fromCharCode(this.bytes.next());
      if (byte === 46) break;
    }
    value += this.takeWhile(byte => isDigit[byte]);
    const number = Number(value);
    if (!value || !Number.isFinite(number)) throw new errors.NumberParsingError(this.bytes.position(), value);
    if (number > Number.MAX_SAFE_INTEGER && this.capNumbers) return Number.MAX_SAFE_INTEGER;
    return number;
  }

  skipWhitespace() {
    while (!this.bytes.done() && isWhitespace[this.bytes.peek()]) this.bytes.next();
  }

  skipLine() {
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (byte === LF || byte === CR) return;
      this.bytes.next();
    }
  }

  skipComment() {
    if (this.bytes.peek() !== 37) return false;
    this.skipLine();
    return true;
  }

  skipWhitespaceAndComments() {
    this.skipWhitespace();
    while (this.skipComment()) this.skipWhitespace();
  }

  matchKeyword(keyword) {
    const start = this.bytes.offset();
    for (const byte of keyword) {
      if (this.bytes.done() || this.bytes.next() !== byte) {
        this.bytes.moveTo(start);
        return false;
      }
    }
    return true;
  }
}

class PDFObjectParser extends BaseParser {
  static forBytes(bytes, context, capNumbers) { return new PDFObjectParser(ByteStream.of(bytes), context, capNumbers); }
  static forByteStream(byteStream, context, capNumbers = false) { return new PDFObjectParser(byteStream, context, capNumbers); }

  constructor(byteStream, context, capNumbers = false) {
    super(byteStream, capNumbers);
    this.context = context;
  }

  parseObject() {
    this.skipWhitespaceAndComments();
    if (this.matchKeyword(keywords.true)) return PDFBool.True;
    if (this.matchKeyword(keywords.false)) return PDFBool.False;
    if (this.matchKeyword(keywords.null)) return PDFNull;
    const byte = this.bytes.peek();
    if (byte === 60) return this.bytes.peekAhead(1) === 60 ? this.parseDictOrStream() : this.parseHexString();
    if (byte === 40) return this.parseString();
    if (byte === 47) return this.parseName();
    if (byte === 91) return this.parseArray();
    if (isNumeric[byte]) return this.parseNumberOrRef();
    throw new errors.PDFObjectParsingError(this.bytes.position(), byte);
  }

  // A number, or "num gen R".
  parseNumberOrRef() {
    const first = this.parseRawNumber();
    this.skipWhitespaceAndComments();
    const lookahead = this.bytes.offset();
    if (isDigit[this.bytes.peek()]) {
      const second = this.parseRawNumber();
      this.skipWhitespaceAndComments();
      if (this.bytes.peek() === 82) {
        this.bytes.assertNext(82);
        return PDFRef.of(first, second);
      }
    }
    this.bytes.moveTo(lookahead);
    return PDFNumber.of(first);
  }

  parseHexString() {
    this.bytes.assertNext(60);
    const value = this.takeWhile(byte => byte !== 62);
    this.bytes.assertNext(62);
    return PDFHexString.of(value);
  }

  // A literal string, kept escaped: balanced parentheses end it.
  parseString() {
    const start = this.bytes.offset();
    let depth = 0;
    let escaped = false;
    while (!this.bytes.done()) {
      const byte = this.bytes.next();
      if (!escaped) {
        if (byte === 40) depth += 1;
        if (byte === 41) depth -= 1;
      }
      if (byte === 92) escaped = !escaped;
      else if (escaped) escaped = false;
      if (depth === 0) return PDFString.of(text(this.bytes.bytes, start + 1, this.bytes.offset() - 1));
    }
    throw new errors.UnbalancedParenthesisError(this.bytes.position());
  }

  parseName() {
    this.bytes.assertNext(47);
    return PDFName.of(this.takeWhile(byte => !isWhitespace[byte] && !isDelimiter[byte]));
  }

  parseArray() {
    this.bytes.assertNext(91);
    this.skipWhitespaceAndComments();
    const array = PDFArray.withContext(this.context);
    while (this.bytes.peek() !== 93) {
      array.push(this.parseObject());
      this.skipWhitespaceAndComments();
    }
    this.bytes.assertNext(93);
    return array;
  }

  // A dictionary; /Type Catalog, Pages and Page give the typed classes.
  parseDict() {
    this.bytes.assertNext(60);
    this.bytes.assertNext(60);
    this.skipWhitespaceAndComments();
    const map = new Map();
    while (!this.bytes.done() && this.bytes.peek() !== 62 && this.bytes.peekAhead(1) !== 62) {
      const key = this.parseName();
      map.set(key, this.parseObject());
      this.skipWhitespaceAndComments();
    }
    this.skipWhitespaceAndComments();
    this.bytes.assertNext(62);
    this.bytes.assertNext(62);
    const type = map.get(PDFName.of('Type'));
    if (type === PDFName.of('Catalog')) return PDFCatalog.fromMapWithContext(map, this.context);
    if (type === PDFName.of('Pages')) return PDFPageTree.fromMapWithContext(map, this.context);
    if (type === PDFName.of('Page')) return PDFPageLeaf.fromMapWithContext(map, this.context);
    return PDFDict.fromMapWithContext(map, this.context);
  }

  // A dictionary, or a stream when "stream" follows it. A direct /Length is
  // trusted when "endstream" follows the data; otherwise the data ends at
  // the matching "endstream".
  parseDictOrStream() {
    const startPosition = this.bytes.position();
    const dict = this.parseDict();
    this.skipWhitespaceAndComments();
    if (!streamStarts.some(keyword => this.matchKeyword(keyword))) return dict;
    const start = this.bytes.offset();
    let end;
    const length = dict.get(PDFName.of('Length'));
    if (length instanceof PDFNumber) {
      end = start + length.asNumber();
      this.bytes.moveTo(end);
      this.skipWhitespaceAndComments();
      if (!this.matchKeyword(keywords.endstream)) {
        this.bytes.moveTo(start);
        end = this.findEndOfStreamFallback(startPosition);
      }
    } else {
      end = this.findEndOfStreamFallback(startPosition);
    }
    return PDFRawStream.of(dict, this.bytes.slice(start, end));
  }

  // Scans for the "endstream" matching this stream, counting nested
  // "stream" keywords. Works on the bytes directly, but keeps every effect of
  // trying each keyword at each byte the way matchKeyword does, including the
  // line and column counts of bytes read by attempts that failed.
  findEndOfStreamFallback(startPosition) {
    const stream = this.bytes;
    const { bytes, length } = stream;
    let { idx, line, column } = stream;
    // Reads keyword at idx: returns true (and moves past it) on a match;
    // otherwise counts the bytes it read and stays at idx.
    const attempt = keyword => {
      let position = idx;
      for (let index = 0; index < keyword.length; index++) {
        if (position >= length) return false;
        const byte = bytes[position++];
        if (byte === LF) { line += 1; column = 0; } else column += 1;
        if (byte !== keyword[index]) return false;
      }
      idx = position;
      return true;
    };
    let depth = 1;
    let end = idx;
    while (idx < length) {
      end = idx;
      if (attempt(keywords.stream)) depth += 1;
      else if (attempt(streamEnds[0]) || attempt(streamEnds[1]) || attempt(streamEnds[2]) || attempt(streamEnds[3])) depth -= 1;
      else {
        const byte = bytes[idx++];
        if (byte === LF) { line += 1; column = 0; } else column += 1;
      }
      if (depth === 0) break;
    }
    stream.idx = idx;
    stream.line = line;
    stream.column = column;
    if (depth !== 0) throw new errors.PDFStreamParsingError(startPosition);
    return end;
  }
}

// The objects of an object stream (/Type /ObjStm), assigned to its context
// with generation 0.
class PDFObjectStreamParser extends PDFObjectParser {
  static forStream(rawStream, shouldWaitForTick) { return new PDFObjectStreamParser(rawStream, shouldWaitForTick); }

  constructor(rawStream, shouldWaitForTick) {
    super(ByteStream.fromPDFRawStream(rawStream), rawStream.dict.context);
    const { dict } = rawStream;
    this.alreadyParsed = false;
    this.shouldWaitForTick = shouldWaitForTick || (() => false);
    this.firstOffset = dict.lookup(PDFName.of('First'), PDFNumber).asNumber();
    this.objectCount = dict.lookup(PDFName.of('N'), PDFNumber).asNumber();
  }

  async parseIntoContext() {
    if (this.alreadyParsed) throw new errors.ReparseError('PDFObjectStreamParser', 'parseIntoContext');
    this.alreadyParsed = true;
    for (const { objectNumber, offset } of this.parseOffsetsAndObjectNumbers()) {
      this.bytes.moveTo(this.firstOffset + offset);
      this.context.assign(PDFRef.of(objectNumber, 0), this.parseObject());
      if (this.shouldWaitForTick()) await waitForTick();
    }
  }

  parseOffsetsAndObjectNumbers() {
    const entries = [];
    for (let index = 0; index < this.objectCount; index++) {
      this.skipWhitespaceAndComments();
      const objectNumber = this.parseRawInt();
      this.skipWhitespaceAndComments();
      entries.push({ objectNumber, offset: this.parseRawInt() });
    }
    return entries;
  }
}

// The entries of a cross-reference stream (/Type /XRef); its trailer
// entries become the context's trailerInfo.
class PDFXRefStreamParser {
  static forStream(rawStream) { return new PDFXRefStreamParser(rawStream); }

  constructor(rawStream) {
    this.alreadyParsed = false;
    this.dict = rawStream.dict;
    this.bytes = ByteStream.fromPDFRawStream(rawStream);
    this.context = this.dict.context;
    const size = this.dict.lookup(PDFName.of('Size'), PDFNumber);
    const index = this.dict.lookup(PDFName.of('Index'));
    if (index instanceof PDFArray) {
      this.subsections = [];
      for (let position = 0; position < index.size(); position += 2) {
        this.subsections.push({ firstObjectNumber: index.lookup(position, PDFNumber).asNumber(), length: index.lookup(position + 1, PDFNumber).asNumber() });
      }
    } else {
      this.subsections = [{ firstObjectNumber: 0, length: size.asNumber() }];
    }
    const widths = this.dict.lookup(PDFName.of('W'), PDFArray);
    this.byteWidths = [-1, -1, -1];
    for (let position = 0; position < widths.size(); position++) this.byteWidths[position] = widths.lookup(position, PDFNumber).asNumber();
  }

  parseIntoContext() {
    if (this.alreadyParsed) throw new errors.ReparseError('PDFXRefStreamParser', 'parseIntoContext');
    this.alreadyParsed = true;
    const entry = key => this.dict.get(PDFName.of(key));
    this.context.trailerInfo = { Root: entry('Root'), Encrypt: entry('Encrypt'), Info: entry('Info'), ID: entry('ID') };
    return this.parseEntries();
  }

  readField(width) {
    let value = 0;
    for (let index = 0; index < width; index++) value = (value << 8) | this.bytes.next();
    return value;
  }

  parseEntries() {
    const [typeWidth, offsetWidth, generationWidth] = this.byteWidths;
    const entries = [];
    for (const { firstObjectNumber, length } of this.subsections) {
      for (let index = 0; index < length; index++) {
        let type = this.readField(typeWidth);
        const offset = this.readField(offsetWidth);
        const generation = this.readField(generationWidth);
        if (typeWidth === 0) type = 1;
        entries.push({ ref: PDFRef.of(firstObjectNumber + index, generation), offset, deleted: type === 0, inObjectStream: type === 2 });
      }
    }
    return entries;
  }
}

// Parses a whole file into a new standalone PDFContext, section by section
// (objects, xref table, trailer, startxref), skipping unreadable bytes.
// Objects that do not parse become PDFInvalidObject unless
// `throwOnInvalidObject` is set.
class PDFParser extends PDFObjectParser {
  static forBytesWithOptions(pdfBytes, objectsPerTick, throwOnInvalidObject, capNumbers) {
    return new PDFParser(pdfBytes, objectsPerTick, throwOnInvalidObject, capNumbers);
  }

  constructor(pdfBytes, objectsPerTick = Infinity, throwOnInvalidObject = false, capNumbers = false) {
    super(ByteStream.of(pdfBytes), require('../core/context.js').PDFContext.create(), capNumbers);
    this.objectsPerTick = objectsPerTick;
    this.throwOnInvalidObject = throwOnInvalidObject;
    this.alreadyParsed = false;
    this.parsedObjects = 0;
    this.shouldWaitForTick = () => {
      this.parsedObjects += 1;
      return this.parsedObjects % this.objectsPerTick === 0;
    };
  }

  async parseDocument() {
    if (this.alreadyParsed) throw new errors.ReparseError('PDFParser', 'parseDocument');
    this.alreadyParsed = true;
    this.context.header = this.parseHeader();
    let previousOffset;
    while (!this.bytes.done()) {
      await this.parseDocumentSection();
      const offset = this.bytes.offset();
      if (offset === previousOffset) throw new errors.StalledParserError(this.bytes.position());
      previousOffset = offset;
    }
    this.maybeRecoverRoot();
    if (this.context.lookup(PDFRef.of(0))) this.context.delete(PDFRef.of(0));
    return this.context;
  }

  // A trailer /Root that is not a catalog is replaced by the last catalog
  // among the parsed objects.
  maybeRecoverRoot() {
    const isCatalog = object => object instanceof PDFDict && object.lookup(PDFName.of('Type')) === PDFName.of('Catalog');
    if (isCatalog(this.context.lookup(this.context.trailerInfo.Root))) return;
    for (const [ref, object] of this.context.enumerateIndirectObjects()) {
      if (isCatalog(object)) this.context.trailerInfo.Root = ref;
    }
  }

  parseHeader() {
    while (!this.bytes.done()) {
      if (this.matchKeyword(keywords.header)) {
        const major = this.parseRawInt();
        this.bytes.assertNext(46);
        const minor = this.parseRawInt();
        const header = PDFHeader.forVersion(major, minor);
        this.skipBinaryHeaderComment();
        return header;
      }
      this.bytes.next();
    }
    throw new errors.MissingPDFHeaderError(this.bytes.position());
  }

  parseIndirectObjectHeader() {
    this.skipWhitespaceAndComments();
    const objectNumber = this.parseRawInt();
    this.skipWhitespaceAndComments();
    const generationNumber = this.parseRawInt();
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(keywords.obj)) throw new errors.MissingKeywordError(this.bytes.position(), keywords.obj);
    return PDFRef.of(objectNumber, generationNumber);
  }

  matchIndirectObjectHeader() {
    const start = this.bytes.offset();
    try {
      this.parseIndirectObjectHeader();
      return true;
    } catch {
      this.bytes.moveTo(start);
      return false;
    }
  }

  async parseIndirectObject() {
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    const object = this.parseObject();
    this.skipWhitespaceAndComments();
    this.matchKeyword(keywords.endobj);
    const type = object instanceof PDFRawStream ? object.dict.lookup(PDFName.of('Type')) : undefined;
    if (type === PDFName.of('ObjStm')) await PDFObjectStreamParser.forStream(object, this.shouldWaitForTick).parseIntoContext();
    else if (type === PDFName.of('XRef')) PDFXRefStreamParser.forStream(object).parseIntoContext();
    else this.context.assign(ref, object);
    return ref;
  }

  // Keeps the bytes up to the next "endobj" as a PDFInvalidObject.
  tryToParseInvalidIndirectObject() {
    const startPosition = this.bytes.position();
    if (this.throwOnInvalidObject) throw new Error(`Trying to parse invalid object: ${JSON.stringify(startPosition)})`);
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    const start = this.bytes.offset();
    let found = false;
    while (!this.bytes.done()) {
      if (this.matchKeyword(keywords.endobj)) {
        found = true;
        break;
      }
      this.bytes.next();
    }
    if (!found) throw new errors.PDFInvalidObjectParsingError(startPosition);
    const end = this.bytes.offset() - keywords.endobj.length;
    this.context.assign(ref, PDFInvalidObject.of(this.bytes.slice(start, end)));
    return ref;
  }

  async parseIndirectObjects() {
    this.skipWhitespaceAndComments();
    while (!this.bytes.done() && isDigit[this.bytes.peek()]) {
      const start = this.bytes.offset();
      try {
        await this.parseIndirectObject();
      } catch {
        this.bytes.moveTo(start);
        this.tryToParseInvalidIndirectObject();
      }
      this.skipWhitespaceAndComments();
      this.skipJibberish();
      if (this.shouldWaitForTick()) await waitForTick();
    }
  }

  maybeParseCrossRefSection() {
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(keywords.xref)) return undefined;
    this.skipWhitespaceAndComments();
    let objectNumber = -1;
    const xref = PDFCrossRefSection.createEmpty();
    while (!this.bytes.done() && isDigit[this.bytes.peek()]) {
      const first = this.parseRawInt();
      this.skipWhitespaceAndComments();
      const second = this.parseRawInt();
      this.skipWhitespaceAndComments();
      const byte = this.bytes.peek();
      if (byte === 110 || byte === 102) {
        const ref = PDFRef.of(objectNumber, second);
        if (this.bytes.next() === 110) xref.addEntry(ref, first);
        else xref.addDeletedEntry(ref, first);
        objectNumber += 1;
      } else {
        objectNumber = first;
      }
      this.skipWhitespaceAndComments();
    }
    return xref;
  }

  // Trailer entries override the ones found so far.
  maybeParseTrailerDict() {
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(keywords.trailer)) return;
    this.skipWhitespaceAndComments();
    const dict = this.parseDict();
    const previous = this.context.trailerInfo;
    const entry = key => dict.get(PDFName.of(key)) || previous[key];
    this.context.trailerInfo = { Root: entry('Root'), Encrypt: entry('Encrypt'), Info: entry('Info'), ID: entry('ID') };
  }

  maybeParseTrailer() {
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(keywords.startxref)) return undefined;
    this.skipWhitespaceAndComments();
    const offset = this.parseRawInt();
    this.skipWhitespace();
    this.matchKeyword(keywords.eof);
    this.skipWhitespaceAndComments();
    this.matchKeyword(keywords.eof);
    this.skipWhitespaceAndComments();
    return PDFTrailer.forLastCrossRefSectionOffset(offset);
  }

  async parseDocumentSection() {
    await this.parseIndirectObjects();
    this.maybeParseCrossRefSection();
    this.maybeParseTrailerDict();
    this.maybeParseTrailer();
    this.skipJibberish();
  }

  // Skips to the next xref, trailer, startxref or object header.
  skipJibberish() {
    this.skipWhitespaceAndComments();
    while (!this.bytes.done()) {
      const start = this.bytes.offset();
      const byte = this.bytes.peek();
      if (byte >= 32 && byte <= 126) {
        if (this.matchKeyword(keywords.xref) || this.matchKeyword(keywords.trailer) || this.matchKeyword(keywords.startxref) || this.matchIndirectObjectHeader()) {
          this.bytes.moveTo(start);
          break;
        }
      }
      this.bytes.next();
    }
  }

  skipBinaryHeaderComment() {
    this.skipWhitespaceAndComments();
    const start = this.bytes.offset();
    try {
      this.parseIndirectObjectHeader();
      this.bytes.moveTo(start);
    } catch {
      this.bytes.next();
      this.skipWhitespaceAndComments();
    }
  }
}

module.exports = { ByteStream, BaseParser, PDFObjectParser, PDFObjectStreamParser, PDFXRefStreamParser, PDFParser };

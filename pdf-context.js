'use strict';

// pdf-lib's low-level streams are zlib (pako) output byte for byte.
const deflate = bytes => require('./compat.js').__deflate(bytes);

const { NativeDocument } = require('./binding');
const { PDFObject, PDFRef, PDFName, PDFNumber, PDFBool, PDFNull, PDFString, PDFHexString, PDFOperator } = require('./operators');
const { PDFArray, PDFDict } = require('./collection-objects');
const { PDFRawStream, PDFContentStream } = require('./stream-objects');
const { PDFHeader } = require('./document-structures');

class UnexpectedObjectTypeError extends Error {
  constructor(expected, actual) {
    const name = value => value?.name ?? value?.constructor?.name;
    const types = Array.isArray(expected) ? expected.map(name) : [name(expected)];
    super(`Expected instance of ${types.join(' or ')}, but got instance of ${actual ? name(actual) : actual}`);
  }
}

class SimpleRNG {
  constructor(seed) { this.seed = seed; }
  static withSeed(seed) { return new SimpleRNG(seed); }
  nextInt() { const value = Math.sin(this.seed++) * 10000; return value - Math.floor(value); }
}

function nativeRef(reference) {
  if (!(reference instanceof PDFRef) || !Number.isInteger(reference.objectNumber) || reference.objectNumber < 0 || reference.objectNumber > 0xffffffff || !Number.isInteger(reference.generationNumber) || reference.generationNumber < 0 || reference.generationNumber > 0xffff) throw new TypeError('Expected a native-range PDFRef');
  return { id: reference.objectNumber, generation: reference.generationNumber };
}

function serializeObject(object) {
  const data = Buffer.alloc(object.sizeInBytes());
  const written = object.copyBytesInto(data, 0);
  if (written !== data.length) throw new Error('Serialized object size does not match sizeInBytes');
  return data;
}

function equalNode(first, second) {
  const value = first.value;
  const other = second.value;
  return first.count === second.count && value.kind === other.kind && value.flag === other.flag && Object.is(value.number, other.number) && value.reference.id === other.reference.id && value.reference.generation === other.reference.generation && value.data.equals(other.data);
}

function serializeBorrowed(object) {
  return serializeObject(object instanceof PDFRawStream ? PDFRawStream.of(object.dict.clone(), object.contents) : object);
}

function streamBytes(contents) {
  if (contents instanceof Uint8Array) return contents;
  return Uint8Array.from({ length: contents.length }, (_, index) => contents.charCodeAt(index));
}

class PDFContext {
  #document;
  #standalone;
  #objects = new Map();
  #ownedNumbers = new Set();
  #flushed = new Map();
  #persisted = new Set();
  #deleted = new Set();
  #borrowed = new Map();
  constructor(document) {
    this.#document = document;
    this.#standalone = document ? undefined : new NativeDocument();
    this.header = PDFHeader.forVersion(1, 7);
    if (!document) this.trailerInfo = {};
    this.rng = SimpleRNG.withSeed(1);
  }
  static create() { return new PDFContext(); }
  get _native() { return this.#document?._native ?? this.#standalone; }
  get largestObjectNumber() {
    if (this.#document) throw new Error('Full document graph counters are not implemented yet');
    return this._native.contextObjectLimit();
  }
  nextRef() {
    const reference = this._native.nextContextReference();
    return PDFRef.of(reference.id, reference.generation);
  }
  assign(reference, object) {
    const encoded = nativeRef(reference);
    if (!this.#ownedNumbers.has(encoded.id)) {
      const state = this._native.contextObjectState(encoded);
      if (state === 1 || state === 2 && this._native.readContextObject(encoded)[0].value.kind === 'Unsupported') throw new Error('Editing existing native graph managed structures or conflicting generations is not implemented yet');
      if (state === 2) this.#persisted.add(reference);
    }
    this._native.claimContextReference(encoded);
    this.#ownedNumbers.add(encoded.id);
    this.#objects.set(reference, object);
    this.#borrowed.delete(reference);
    this.#deleted.delete(reference);
  }
  register(object) { const reference = this.nextRef(); this.assign(reference, object); return reference; }
  delete(reference) {
    const encoded = nativeRef(reference);
    if (!this.#ownedNumbers.has(encoded.id) && this._native.contextObjectState(encoded) === 2) {
      if (this._native.readContextObject(encoded)[0].value.kind === 'Unsupported') throw new Error('Deleting existing native graph managed structures is not implemented yet');
      this.#ownedNumbers.add(encoded.id);
      this.#persisted.add(reference);
      this.#deleted.add(reference);
      this.#borrowed.delete(reference);
      return true;
    }
    const removed = this.#objects.delete(reference);
    if (removed && this.#persisted.has(reference)) this.#deleted.add(reference);
    if (removed) this.#borrowed.delete(reference);
    return removed;
  }
  _resolve(value) {
    if (!(value instanceof PDFRef)) return value;
    const encoded = nativeRef(value);
    if (this.#objects.has(value)) return this.#objects.get(value);
    if (this.#ownedNumbers.has(encoded.id)) return undefined;
    const cached = this.#borrowed.get(value);
    if (cached?.baseline && !cached.baseline.equals(serializeBorrowed(cached.object))) {
      this.assign(value, cached.object);
      return cached.object;
    }
    const nodes = this._native.readContextObject(encoded);
    const descriptor = nodes[0].value;
    if (descriptor.kind === 'Missing') { this.#borrowed.delete(value); return undefined; }
    if (nodes.some(node => node.value.kind === 'Unsupported')) { this.#borrowed.delete(value); throw new Error('Reading existing native graph compound objects with managed structure semantics is not implemented yet'); }
    if (cached && cached.nodes.length === nodes.length && nodes.every((node, index) => equalNode(node, cached.nodes[index]))) return cached.object;
    let position = 0;
    const read = () => {
      const node = nodes[position++];
      if (node.value.kind === 'Stream') return PDFRawStream.of(read(), Uint8Array.from(node.value.data));
      if (node.value.kind === 'Array') {
        const array = PDFArray.withContext(this);
        for (let index = 0; index < node.count; index++) array.push(read());
        return array;
      }
      if (node.value.kind === 'Dictionary') {
        const dictionary = PDFDict.withContext(this);
        for (let index = 0; index < node.count; index++) { const key = read(); dictionary.set(key, read()); }
        return dictionary;
      }
      return this._scalarObject(node.value);
    };
    const object = read();
    const baseline = object instanceof PDFArray || object instanceof PDFDict || object instanceof PDFRawStream ? serializeBorrowed(object) : undefined;
    this.#borrowed.set(value, { nodes, object, baseline });
    return object;
  }
  _scalarObject(descriptor) {
    let object;
    switch (descriptor.kind) {
      case 'Boolean': object = descriptor.flag ? PDFBool.True : PDFBool.False; break;
      case 'Null': object = PDFNull; break;
      case 'Number': object = PDFNumber.of(descriptor.number); break;
      case 'Reference': object = PDFRef.of(descriptor.reference.id, descriptor.reference.generation); break;
      case 'Name': object = PDFName.of(descriptor.data.toString('latin1').replace(/#/g, '#23')); break;
      case 'Literal': object = PDFString.of(descriptor.data.toString('latin1')); break;
      case 'Hex': object = PDFHexString.of(descriptor.data.toString('latin1')); break;
      default: throw new Error('Unsupported native scalar description');
    }
    return object;
  }
  lookup(reference, ...types) {
    const result = this._resolve(reference);
    if (!types.length) return result;
    for (const type of types) if (type === PDFNull ? result === PDFNull : result instanceof type) return result;
    throw new UnexpectedObjectTypeError(types, result);
  }
  lookupMaybe(reference, ...types) {
    const result = this._resolve(reference);
    if (!result || result === PDFNull && !types.includes(PDFNull)) return undefined;
    for (const type of types) if (type === PDFNull ? result === PDFNull : result instanceof type) return result;
    throw new UnexpectedObjectTypeError(types, result);
  }
  getObjectRef(object) {
    if (this.#document && object === this.#document.catalog) throw new Error('Reading existing native graph objects is not implemented yet');
    for (const [reference, entry] of this.#borrowed) if (entry.object === object) return reference;
    for (const [reference, value] of this.#objects) if (value === object) return reference;
    return undefined;
  }
  enumerateIndirectObjects() {
    if (this.#document) throw new Error('Enumerating the full native document graph is not implemented yet');
    return [...this.#objects].sort(([first], [second]) => first.objectNumber - second.objectNumber);
  }
  obj(literal) {
    if (literal instanceof PDFObject) return literal;
    if (literal == null) return PDFNull;
    if (typeof literal === 'string') return PDFName.of(literal);
    if (typeof literal === 'number') return PDFNumber.of(literal);
    if (typeof literal === 'boolean') return literal ? PDFBool.True : PDFBool.False;
    if (Array.isArray(literal)) {
      const array = PDFArray.withContext(this);
      for (let index = 0, length = literal.length; index < length; index++) array.push(this.obj(literal[index]));
      return array;
    }
    const dictionary = PDFDict.withContext(this);
    for (const key of Object.keys(literal)) {
      const value = literal[key];
      if (value !== undefined) dictionary.set(PDFName.of(key), this.obj(value));
    }
    return dictionary;
  }
  addRandomSuffix(prefix, suffixLength = 4) { return `${prefix}-${Math.floor(this.rng.nextInt() * 10 ** suffixLength)}`; }
  stream(contents, dict = {}) { return PDFRawStream.of(this.obj(dict), streamBytes(contents)); }
  flateStream(contents, dict = {}) { return this.stream(deflate(streamBytes(contents)), { ...dict, Filter: 'FlateDecode' }); }
  contentStream(operators, dict = {}) { return PDFContentStream.of(this.obj(dict), operators); }
  formXObject(operators, dict = {}) { return this.contentStream(operators, { BBox: this.obj([0, 0, 0, 0]), Matrix: this.obj([1, 0, 0, 1, 0, 0]), ...dict, Type: 'XObject', Subtype: 'Form' }); }
  getPushGraphicsStateContentStream() {
    if (!this.pushGraphicsStateContentStreamRef) this.pushGraphicsStateContentStreamRef = this.register(PDFContentStream.of(this.obj({}), [PDFOperator.of('q')]));
    return this.pushGraphicsStateContentStreamRef;
  }
  getPopGraphicsStateContentStream() {
    if (!this.popGraphicsStateContentStreamRef) this.popGraphicsStateContentStreamRef = this.register(PDFContentStream.of(this.obj({}), [PDFOperator.of('Q')]));
    return this.popGraphicsStateContentStreamRef;
  }
  _flushToNative() {
    for (const [reference, entry] of [...this.#borrowed]) {
      if (entry.object instanceof PDFRawStream) entry.object.updateDict();
      if (entry.baseline && !entry.baseline.equals(serializeBorrowed(entry.object))) this.assign(reference, entry.object);
    }
    const entries = [...this.#objects].sort(([first], [second]) => first.objectNumber - second.objectNumber);
    const generations = new Set();
    for (const [reference] of entries) {
      if (generations.has(reference.objectNumber)) throw new Error('Multiple active generations of one native object are not implemented yet');
      generations.add(reference.objectNumber);
    }
    const deleted = [...this.#deleted];
    const edits = deleted.map(reference => ({ reference: nativeRef(reference), data: null }));
    const serialized = [];
    const unchanged = [];
    for (const [reference, object] of entries) {
      const data = serializeObject(object);
      if (!this.#flushed.get(reference)?.equals(data)) {
        edits.push({ reference: nativeRef(reference), data });
        serialized.push([reference, data]);
      } else unchanged.push([reference, data]);
    }
    if (edits.length) for (const [reference, data] of unchanged) {
      if (this._native.contextObjectIsStream(nativeRef(reference))) edits.push({ reference: nativeRef(reference), data });
    }
    this._native.syncContextObjects(edits);
    for (const reference of deleted) { this.#flushed.delete(reference); this.#persisted.delete(reference); this.#deleted.delete(reference); }
    for (const [reference, data] of serialized) {
      this.#flushed.set(reference, data);
      this.#persisted.add(reference);
      if (!this.#objects.has(reference)) this.#deleted.add(reference);
    }
  }
}

module.exports = { PDFContext, UnexpectedObjectTypeError };

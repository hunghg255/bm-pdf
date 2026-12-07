'use strict';

// pdf-lib's low-level streams are zlib (pako) output byte for byte.
const deflate = bytes => require('./binding').deflateZlibCompatible(bytes);

const { NativeDocument } = require('./binding');
const { PDFObject, PDFRef, PDFName, PDFNumber, PDFBool, PDFNull, PDFString, PDFHexString, PDFOperator } = require('./operators');
const { PDFArray, PDFDict } = require('./collection-objects');
const { PDFRawStream, PDFContentStream } = require('./stream-objects');
const { PDFHeader } = require('./document-structures');
const { PDFPageLeaf, PDFPageTree, PDFCatalog } = require('./lowlevel/structures');
const nativeState = require('./native-state');
const nativeVersions = nativeState.versions;

// Native calls the context itself makes to read and write the graph.
const bridgeMethod = /^(graph|readContext|contextObject|claimContext|nextContext|contextHeader)/;
// Native calls that only add page content; borrowed objects need no refresh.
// The page list (getPageIds, getPageCount) cannot change through edits to
// lent objects (the page tree nodes are managed), so reading it skips the
// sync too: getPage(i) in a loop stays linear.
const contentOnly = /^(draw|push|validate|customFont|embedCustomFont|updateCustomFont|embedStandardFont|embedImage|resetPosition|graph|readContext|contextObject|claimContext|nextContext|contextHeader|getPageIds$|getPageCount$)/;

class UnexpectedObjectTypeError extends Error {
  constructor(expected, actual) {
    const name = value => value?.name ?? value?.constructor?.name;
    const types = Array.isArray(expected) ? expected.map(name) : [name(expected)];
    super(`Expected instance of ${types.join(' or ')}, but got instance of ${actual ? name(actual) : actual}`);
  }
}

const { SimpleRNG } = require('./lowlevel/utils.js');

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

// Dictionaries read from a document keep pdf-lib's typed classes.
function typedDictionary(map, context) {
  const type = map.get(PDFName.of('Type'));
  if (type === PDFName.of('Page')) return PDFPageLeaf.fromMapWithContext(map, context, false);
  if (type === PDFName.of('Pages')) return PDFPageTree.fromMapWithContext(map, context);
  if (type === PDFName.of('Catalog')) return PDFCatalog.fromMapWithContext(map, context);
  return PDFDict.fromMapWithContext(map, context);
}

// Updates `target` to equal `source` while keeping the identity of every
// nested dictionary, array and stream that still has the same shape, so
// objects handed out earlier observe changes made natively.
function mergeInto(target, source) {
  if (target instanceof PDFRawStream && source instanceof PDFRawStream) {
    mergeInto(target.dict, source.dict);
    target.contents = source.contents;
    return true;
  }
  if (target instanceof PDFDict && source instanceof PDFDict && !(target instanceof PDFRawStream)) {
    for (const key of [...target.dict.keys()]) if (!source.dict.has(key)) target.dict.delete(key);
    for (const [key, value] of source.dict) {
      const current = target.dict.get(key);
      if (!(current !== undefined && current.constructor === value.constructor && mergeInto(current, value))) target.dict.set(key, value);
    }
    return true;
  }
  if (target instanceof PDFArray && source instanceof PDFArray) {
    if (target.array.length !== source.array.length) { target.array.splice(0, target.array.length, ...source.array); return true; }
    for (let index = 0; index < source.array.length; index++) {
      const current = target.array[index];
      const value = source.array[index];
      if (!(current.constructor === value.constructor && mergeInto(current, value))) target.array[index] = value;
    }
    return true;
  }
  return false;
}

function entryBytes(dictionary) {
  const entries = new Map();
  for (const [key, value] of dictionary.dict) entries.set(key, serializeObject(value));
  return entries;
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
  #graphStale = true;
  #hooked = false;
  #syncing = false;
  #trailerInfo;
  constructor(document) {
    this.#document = document;
    this.#standalone = document ? undefined : new NativeDocument();
    this.header = PDFHeader.forVersion(1, 7);
    if (!document) this.#trailerInfo = {};
    this.rng = SimpleRNG.withSeed(1);
  }
  static create() { return new PDFContext(); }
  get _native() { return this.#document?._native ?? this.#standalone; }
  // The largest object number in use: the document's own objects and those
  // registered through this context. (Objects the engine synthesizes at
  // save, such as a new page tree, get numbers after it.)
  get largestObjectNumber() {
    return this._native.contextObjectLimit();
  }
  // A loaded or created document's trailer as it would be saved now: Root,
  // Info, ID and Encrypt. Read-only there: the engine manages the trailer.
  get trailerInfo() {
    if (!this.#document) return this.#trailerInfo;
    if (this.#graphStale) { this._native.graphInvalidate(); this.#graphStale = false; }
    const trailer = this.#build(this._native.graphTrailer());
    const entry = name => (trailer instanceof PDFDict ? trailer.get(PDFName.of(name)) : undefined);
    return Object.freeze({ Root: entry('Root'), Encrypt: entry('Encrypt'), Info: entry('Info'), ID: entry('ID') });
  }
  set trailerInfo(value) {
    if (this.#document) throw new Error('context.trailerInfo is read-only for documents: the trailer is managed by the engine');
    this.#trailerInfo = value;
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
    // JS edits reach the graph before it is read again.
    // (An edit the graph rejects stays pending; save reports it.)
    if (cached?.baseline && !this.#syncing && !cached.baseline.equals(serializeBorrowed(cached.object))) {
      try { this._flushToNative(); } catch { return cached.object; }
    }
    // Every native change advances the document's version: while it has not
    // moved (and the graph view is current), the lent object still matches.
    if (cached) nativeState.flushDrawing();
    if (cached && !this.#graphStale && cached.version !== undefined && cached.version === nativeState.versionOf(this._native)) return cached.object;
    const read = this.#read(encoded);
    if (!read) { this.#borrowed.delete(value); return undefined; }
    const { nodes, managed } = read;
    if (cached && cached.nodes.length === nodes.length && nodes.every((node, index) => equalNode(node, cached.nodes[index]))) return cached.object;
    const fresh = this.#build(nodes);
    let object = fresh;
    if (cached && cached.object.constructor === fresh.constructor && mergeInto(cached.object, fresh)) object = cached.object;
    this.#remember(value, { nodes, object, managed });
    return object;
  }
  // Reads an object from the native document: plain objects from its stored
  // graph, managed structures (pages, catalog, fonts, images, the page tree)
  // from the graph as it would be saved now.
  #read(encoded) {
    let nodes = this._native.readContextObject(encoded);
    let managed = false;
    if (this.#document && (nodes[0].value.kind === 'Missing' || nodes.some(node => node.value.kind === 'Unsupported'))) {
      if (this.#graphStale) { this._native.graphInvalidate(); this.#graphStale = false; }
      nodes = this._native.graphObject(encoded);
      managed = true;
    }
    if (nodes[0].value.kind === 'Missing') return undefined;
    if (nodes.some(node => node.value.kind === 'Unsupported')) throw new Error('Reading existing native graph compound objects with managed structure semantics is not implemented yet');
    return { nodes, managed };
  }
  #build(nodes) {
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
        const map = new Map();
        for (let index = 0; index < node.count; index++) { const key = read(); map.set(key, read()); }
        return typedDictionary(map, this);
      }
      return this._scalarObject(node.value);
    };
    return read();
  }
  #remember(reference, entry) {
    const { object } = entry;
    entry.baseline = object instanceof PDFArray || object instanceof PDFDict || object instanceof PDFRawStream ? serializeBorrowed(object) : undefined;
    entry.version = nativeState.versionOf(this._native);
    if (entry.managed && object instanceof PDFDict) entry.entries = entryBytes(object);
    this.#borrowed.set(reference, entry);
    this.#hook();
  }
  // Once objects are borrowed, edits made to them in JS reach the native
  // document before each native call, and native changes reach them after.
  #hook() {
    if (this.#hooked || !this.#document) return;
    const state = nativeVersions.get(this._native);
    if (!state) return;
    this.#hooked = true;
    state.hooks = {
      // Content drawing never reads graph objects, so it skips the sync.
      before: name => { if (!this.#syncing && !contentOnly.test(name)) this._flushToNative(); },
      after: name => { if (!this.#syncing) { this.#graphStale = true; if (!contentOnly.test(name)) this._refreshBorrowed(); } },
    };
  }
  // Borrowed objects edited in JS are written through to the native graph
  // (they stay borrowed, so later native changes still reach them).
  _pushEdits() {
    if (this.#syncing) return;
    this.#syncing = true;
    try {
      const edits = [];
      const written = [];
      for (const [reference, entry] of [...this.#borrowed]) {
        if (!entry.baseline) continue;
        const data = serializeBorrowed(entry.object);
        if (entry.baseline.equals(data)) continue;
        if (entry.managed) { this.#writeManaged(reference, entry); continue; }
        edits.push({ reference: nativeRef(reference), data });
        written.push(reference);
      }
      if (!edits.length) return;
      this._native.syncContextObjects(edits);
      this.#graphStale = true;
      for (const reference of written) {
        const entry = this.#borrowed.get(reference);
        const read = this.#read(nativeRef(reference));
        if (read) this.#remember(reference, { nodes: read.nodes, object: entry.object, managed: read.managed });
      }
    } finally { this.#syncing = false; }
  }
  #writeManaged(reference, entry) {
    const object = entry.object;
    const pageId = this.#document._pageIdForRef?.(reference);
    const isRoot = pageId === undefined && this.#document._rootRef?.() === reference;
    if (!(object instanceof PDFDict) || (pageId === undefined && !isRoot)) throw new Error('Editing existing native graph managed structures or conflicting generations is not implemented yet');
    const current = entryBytes(object);
    const keys = new Set([...current.keys(), ...entry.entries.keys()]);
    for (const key of keys) {
      const now = current.get(key);
      const before = entry.entries.get(key);
      if (now && before && now.equals(before)) continue;
      const name = key.decodeText();
      if (pageId !== undefined) this._native.setPageEntry(pageId, name, now ?? null);
      else this._native.setCatalogEntry(name, now ?? null);
    }
    entry.entries = current;
    entry.baseline = serializeBorrowed(object);
    this.#graphStale = true;
  }
  _refreshBorrowed() {
    this.#syncing = true;
    try {
      for (const [reference, entry] of [...this.#borrowed]) {
        if (entry.managed) continue;
        const read = this.#read(nativeRef(reference));
        if (!read) { this.#borrowed.delete(reference); continue; }
        if (entry.nodes.length === read.nodes.length && read.nodes.every((node, index) => equalNode(node, entry.nodes[index]))) continue;
        const fresh = this.#build(read.nodes);
        if (!(entry.object.constructor === fresh.constructor && mergeInto(entry.object, fresh))) entry.object = fresh;
        this.#remember(reference, { nodes: read.nodes, object: entry.object, managed: read.managed });
      }
    } finally { this.#syncing = false; }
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
    for (const [reference, entry] of this.#borrowed) if (entry.object === object) return reference;
    for (const [reference, value] of this.#objects) if (value === object) return reference;
    return undefined;
  }
  enumerateIndirectObjects() {
    if (this.#document) {
      this._pushEdits();
      this._flushToNative();
      if (this.#graphStale) { this._native.graphInvalidate(); this.#graphStale = false; }
      const result = [];
      for (const reference of this._native.graphReferences()) {
        const ref = PDFRef.of(reference.id, reference.generation);
        const object = this._resolve(ref);
        if (object !== undefined) result.push([ref, object]);
      }
      return result;
    }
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
    if (this.#syncing) return;
    this._pushEdits();
    this.#syncing = true;
    try { this.#flushOwned(); } finally { this.#syncing = false; }
  }
  #flushOwned() {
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
    if (edits.length) { this._native.syncContextObjects(edits); this.#graphStale = true; }
    for (const reference of deleted) { this.#flushed.delete(reference); this.#persisted.delete(reference); this.#deleted.delete(reference); }
    for (const [reference, data] of serialized) {
      this.#flushed.set(reference, data);
      this.#persisted.add(reference);
      if (!this.#objects.has(reference)) this.#deleted.add(reference);
    }
  }
}

module.exports = { PDFContext, UnexpectedObjectTypeError };

'use strict';

// pdf-lib's low-level streams are zlib (pako) output byte for byte.
const deflate = bytes => require('../native/binding').deflateZlibCompatible(bytes);

const { NativeDocument } = require('../native/binding');
const { PDFObject, PDFRef, PDFName, PDFNumber, PDFBool, PDFNull, PDFString, PDFHexString, PDFOperator, nameOfDecoded } = require('./primitives');
const { PDFArray, PDFDict } = require('./collections');
const { PDFRawStream, PDFContentStream } = require('./streams');
const { PDFHeader } = require('./structures');
const { PDFPageLeaf, PDFPageTree, PDFCatalog } = require('../lowlevel/structures');
const nativeState = require('../native/state');
const nativeVersions = nativeState.versions;
// The engine's lent-object reader. With WebAssembly, objects are packed into
// a scratch area of its memory and copied out, instead of the engine
// creating a buffer per call (which costs collection time there).
const binding = require('../native/binding');
let lentAddress = -1;
// The arguments of the per-page engine calls, written into its memory (see
// callArgsAddress): under emnapi each argument passed costs a call. The
// view is made again once memory growth detached it.
let callArgs;
function wasmCallArgs() {
  if (!callArgs || callArgs.length === 0) callArgs = new Float64Array(binding.wasmMemory.buffer, binding.callArgsAddress(), 8);
  return callArgs;
}
function readLent(native, encoded, stale, version) {
  if (!binding.wasmMemory) return native.readLentObjectPacked(encoded, stale, version);
  const args = wasmCallArgs();
  args[0] = encoded.id;
  args[1] = encoded.generation;
  args[2] = stale ? 1 : 0;
  args[3] = version;
  let length = native.readLentObjectScratch();
  if (length < 0 || lentAddress < 0) {
    if (length < 0) length = -length - 1;
    lentAddress = binding.lentScratchAddress();
  }
  return Buffer.from(new Uint8Array(binding.wasmMemory.buffer, lentAddress, length));
}
// Copier sessions whose memory was reported, by destination context.
const reportedCopies = new WeakMap();

// Native calls the context itself makes to read and write the graph.
const bridgeMethod = /^(graph|readContext|contextObject|contextPageTree|contextStream|claimContext|nextContext|registerContext|contextHeader)/;
// Native calls that only add page content; borrowed objects need no refresh.
// The page list (getPageIds, getPageCount) cannot change through edits to
// lent objects (the page tree nodes are managed), so reading it skips the
// sync too: getPage(i) in a loop stays linear.
const contentOnly = /^(copyContext|contextCopy|setContextCopy|readLent|contextStreamMatches$|draw|push|validate|customFont|embedCustomFont|updateCustomFont|embedStandardFont|embedImage|resetPosition|graph|readContext|contextObject|contextPageTree|claimContext|nextContext|registerContext|contextHeader|getPageIds$|getPageCount$)/;

// What an object is to the engine (contextObjectRole in src/pdf.zig).
const Role = Object.freeze({ None: 0, Stored: 1, OtherGeneration: 2, Page: 3, Catalog: 4, PageTree: 5, Managed: 6, Generated: 7 });
// Objects the engine generates for the graph view are numbered from here;
// JS cannot give its own objects these numbers.
const generatedBase = 2 ** 30;

class UnexpectedObjectTypeError extends Error {
  constructor(expected, actual) {
    const name = value => value?.name ?? value?.constructor?.name;
    const types = Array.isArray(expected) ? expected.map(name) : [name(expected)];
    super(`Expected instance of ${types.join(' or ')}, but got instance of ${actual ? name(actual) : actual}`);
  }
}

const { SimpleRNG } = require('../lowlevel/utils.js');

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

function serializeBorrowed(object) {
  return serializeObject(object instanceof PDFRawStream ? PDFRawStream.of(object.dict.clone(), object.contents) : object);
}

// The containers and values of a lent object, in a fixed walk order: if
// none was replaced and no stream's bytes changed, the object is as it was
// read, without serializing it. (A changed walk is confirmed by comparing
// bytes, so replacing a value with an equal one is not an edit.)
function snapshotOf(object) {
  const items = [];
  const pushEntry = (entry, key) => { items.push(key); walk(entry); };
  const walk = value => {
    items.push(value);
    if (value instanceof PDFRawStream) { items.push(value.contents); walk(value.dict); } else if (value instanceof PDFDict) {
      items.push(value.dict, value.dict.size);
      value.dict.forEach(pushEntry);
    } else if (value instanceof PDFArray) {
      items.push(value.array, value.array.length);
      for (const entry of value.array) walk(entry);
    }
  };
  walk(object);
  return items;
}

function matchesSnapshot(object, items) {
  let position = 0;
  let same = true;
  const checkEntry = (entry, key) => { if (same && (items[position++] !== key || !walk(entry))) same = false; };
  const walk = value => {
    if (items[position++] !== value) return false;
    if (value instanceof PDFRawStream) return items[position++] === value.contents && walk(value.dict);
    if (value instanceof PDFDict) {
      if (items[position++] !== value.dict || items[position++] !== value.dict.size) return false;
      const outer = same;
      same = true;
      value.dict.forEach(checkEntry);
      const result = same;
      same = outer;
      return result;
    }
    if (value instanceof PDFArray) {
      if (items[position++] !== value.array || items[position++] !== value.array.length) return false;
      for (const entry of value.array) if (!walk(entry)) return false;
    }
    return true;
  };
  return walk(object) && position === items.length;
}

// snapshotOf for an object made only of dictionaries, arrays and the
// immutable scalars, serialized as these classes do (so the snapshot is all
// its bytes depend on); undefined for anything else (streams, custom
// objects), which are compared by their bytes.
const plainScalars = new Set([PDFName, PDFNumber, PDFRef, PDFBool, PDFString, PDFHexString]);
function plainSnapshot(object) {
  const plain = value => {
    if (value === PDFNull || plainScalars.has(value.constructor)) return true;
    if (value instanceof PDFDict) {
      if (value.copyBytesInto !== PDFDict.prototype.copyBytesInto || value.sizeInBytes !== PDFDict.prototype.sizeInBytes || value.entries !== PDFDict.prototype.entries) return false;
      for (const [key, entry] of value.dict) if (!plain(key) || !plain(entry)) return false;
      return true;
    }
    if (value instanceof PDFArray) {
      if (value.copyBytesInto !== PDFArray.prototype.copyBytesInto || value.sizeInBytes !== PDFArray.prototype.sizeInBytes || value.get !== PDFArray.prototype.get || value.size !== PDFArray.prototype.size) return false;
      for (const entry of value.array) if (!plain(entry)) return false;
      return true;
    }
    return false;
  };
  if (!(object instanceof PDFDict || object instanceof PDFArray) || !plain(object)) return undefined;
  return snapshotOf(object);
}

// A lent plain stream's packed nodes are kept without the stream's bytes:
// the engine still has them (contextStreamMatches), so the context does not
// hold a second copy of every stream it has lent out.
function streamLength(packed) {
  return (packed[0] === 0 || packed[0] === 3) && packed[1] === 11 ? packed.readUInt32LE(2) : -1;
}
function withoutStreamBytes(packed) {
  const length = streamLength(packed);
  if (length < 0) return packed;
  const stripped = Buffer.alloc(packed.length - length);
  packed.copy(stripped, 0, 0, 6);
  packed.copy(stripped, 6, 6 + length);
  return stripped;
}
function sameRead(kept, packed, contents) {
  const length = streamLength(packed);
  if (length < 0) return kept.equals(packed);
  return kept.length === packed.length - length && kept.compare(packed, 0, 6, 0, 6) === 0 && kept.compare(packed, 6 + length, packed.length, 6) === 0 && contents instanceof Uint8Array && packed.subarray(6, 6 + length).equals(contents);
}

// Names read from the engine, by their bytes: most names repeat (/Type,
// /Font, resource names), and finding one by its bytes skips making a
// string and looking that up. A slot is overwritten on a collision.
const nameSlots = 1024;
const nameCacheBytes = new Array(nameSlots);
const nameCacheValues = new Array(nameSlots);
function nameAt(packed, start, length) {
  if (length > 32) return nameOfDecoded(packed.toString('latin1', start, start + length));
  let hash = length;
  for (let index = start; index < start + length; index++) hash = Math.imul(hash ^ packed[index], 0x01000193);
  const slot = (hash >>> 0) & (nameSlots - 1);
  const known = nameCacheBytes[slot];
  if (known !== undefined && known.length === length) {
    let same = true;
    for (let index = 0; index < length; index++) if (known[index] !== packed[start + index]) { same = false; break; }
    if (same) return nameCacheValues[slot];
  }
  const name = nameOfDecoded(packed.toString('latin1', start, start + length));
  nameCacheBytes[slot] = Uint8Array.prototype.slice.call(packed, start, start + length);
  nameCacheValues[slot] = name;
  return name;
}

function streamBytes(contents) {
  if (contents instanceof Uint8Array) return contents;
  return Uint8Array.from({ length: contents.length }, (_, index) => contents.charCodeAt(index));
}

// Dictionaries read from a document keep pdf-lib's typed classes.
const typeName = PDFName.of('Type');
const pageName = PDFName.of('Page');
const pagesName = PDFName.of('Pages');
const catalogName = PDFName.of('Catalog');
function typedDictionary(map, context) {
  const type = map.get(typeName);
  if (type === undefined) return new PDFDict(map, context);
  if (type === pageName) return PDFPageLeaf.fromMapWithContext(map, context, false);
  if (type === pagesName) return PDFPageTree.fromMapWithContext(map, context);
  if (type === catalogName) return PDFCatalog.fromMapWithContext(map, context);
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
  #objectsSorted = true;
  #lastObjectNumber = -1;
  #ownedNumbers = new Set();
  #flushed = new Map();
  // Whether the body last written for an owned reference is a stream.
  #flushedStreams = new Map();
  // Owned plain objects as last written: { object, items } (see plainSnapshot).
  #flushedShapes = new Map();
  // Whether owned objects were written during the current _pushEdits.
  #ownedFresh = false;
  #persisted = new Set();
  #deleted = new Set();
  #borrowed = new Map();
  // Lent objects to the references they were read from.
  #lentReferences = new WeakMap();
  // Pages whose object was deleted: removed from the document at the next
  // write unless an object is assigned to the reference again first.
  #deletedPages = new Set();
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
    return PDFRef.of(this._native.nextContextReference(), 0);
  }
  assign(reference, object) {
    const encoded = nativeRef(reference);
    if (!this.#ownedNumbers.has(encoded.id)) {
      if (this.#document) {
        let role = this._native.contextObjectRole(encoded);
        if (role === Role.Page || role === Role.Catalog || role === Role.PageTree) return this.#replaceManaged(reference, object, role);
        // A generated object: what generates it becomes stored objects;
        // the object goes to the stored copy's number.
        if (role === Role.Generated) return this.assign(this.#materialized(reference), object);
        if (encoded.id >= generatedBase) throw new RangeError(`Object numbers from ${generatedBase} on are reserved for objects the engine generates`);
        // A managed font, image or embedded page: stored as generated now,
        // then replaced like any stored object.
        if (role === Role.Managed) { this._native.freezeManagedObject(encoded); role = Role.Stored; }
        if (role === Role.Stored) this.#persisted.add(reference);
        // Another generation of a stored object: the new one replaces it.
      } else if (this._native.contextObjectState(encoded) === 2) this.#persisted.add(reference);
    } else {
      // One generation of a number at a time: the new one replaces the rest.
      for (const other of [...this.#objects.keys()]) {
        if (other.objectNumber === reference.objectNumber && other !== reference) {
          this.#objects.delete(other);
          this.#flushed.delete(other);
          this.#flushedStreams.delete(other);
          this.#flushedShapes.delete(other);
        }
      }
    }
    this._native.claimContextReference(encoded.id);
    this.#ownedNumbers.add(encoded.id);
    this.#setObject(reference, object);
    this.#borrowed.delete(reference);
    this.#deleted.delete(reference);
  }
  // Whether PDFObjectCopier can copy references from this context into
  // `dest` natively: both belong to (different) documents.
  _copiesNativelyTo(dest) {
    return Boolean(this.#document) && dest instanceof PDFContext && Boolean(dest.#document) && dest._native !== this._native && typeof dest._native.copyContextObject === 'function';
  }
  // Copies `reference`, and everything it references, into `dest` natively
  // (see _copiesNativelyTo). The engine copies what lookup() would return:
  // pending JS edits to the objects the copy reaches are written first
  // (only those, as lookup() checks only the objects it reads).
  _copyNatively(dest, session, reference) {
    const encoded = nativeRef(reference);
    let checked = false;
    for (let round = 0; ; round++) {
      this.#startCopy(dest, session);
      const copied = dest._native.copyContextObjectFrom(session, encoded.id, encoded.generation, checked, nativeState.versionOf(this._native) ?? -1);
      if (copied >= 0) return PDFRef.of(copied, 0);
      checked = this.#checkCopyLent(dest, round);
    }
  }
  // For PDFObjectCopier.copyPDFPage of a page this context lent out and that
  // was not edited since: the engine copies everything the page's entries
  // reach (inherited ones added, /Parent left out), numbered as the JS
  // copier numbers them, in one call, and returns
  // [number, generation, copy's number, ...] for the references in those
  // entries. Undefined for any other page (the copier then asks for each
  // reference).
  _copyPageNatively(dest, session, page) {
    const reference = this.#lentReferences.get(page);
    const entry = reference && this.#borrowed.get(reference);
    if (!entry || entry.object !== page) return undefined;
    nativeState.flushDrawing();
    if (entry.version === undefined || entry.version !== nativeState.versionOf(this._native) || this.#edited(entry)) return undefined;
    const encoded = nativeRef(reference);
    let checked = false;
    for (let round = 0; ; round++) {
      this.#startCopy(dest, session);
      const version = nativeState.versionOf(this._native) ?? -1;
      let packed;
      if (binding.wasmMemory) {
        const args = wasmCallArgs();
        args[0] = session;
        args[1] = encoded.id;
        args[2] = encoded.generation;
        args[3] = checked ? 1 : 0;
        args[4] = version;
        let length = dest._native.copyContextPageScratch();
        if (length < 0 || lentAddress < 0) {
          if (length < 0) length = -length - 1;
          lentAddress = binding.lentScratchAddress();
        }
        // A view, read at once.
        packed = new DataView(binding.wasmMemory.buffer, lentAddress, length);
      } else {
        const buffer = dest._native.copyContextPage(session, encoded.id, encoded.generation, checked, version);
        packed = new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
      }
      const status = packed.getUint8(0);
      if (status === 2) return undefined;
      if (status === 0) {
        const count = packed.getUint32(4, true);
        const references = new Array(count * 3);
        for (let index = 0; index < references.length; index++) references[index] = packed.getUint32(8 + index * 4, true);
        return references;
      }
      checked = this.#checkCopyLent(dest, round);
    }
  }
  // Before each engine copy: a current graph view, and the session set up.
  #startCopy(dest, session) {
    if (this.#graphStale) { this._native.graphInvalidate(); this.#graphStale = false; }
    if (!reportedCopies.has(dest)) reportedCopies.set(dest, new Set());
    const sessions = reportedCopies.get(dest);
    if (!sessions.has(session)) {
      // The copy shares the source's file and keeps this document's graph
      // view: about four times the source's size.
      sessions.add(session);
      nativeState.reportNativeMemory(dest.#document, 4 * (nativeState.inputSizes.get(this.#document) ?? 0));
      // The copier keeps this context (and its engine) alive.
      dest._native.setContextCopySource(session, this._native);
    }
  }
  // The engine copies at once unless the copy reaches objects this context
  // has lent out or written; those come back to be checked (and edits
  // written). Returns whether the next attempt may copy without asking.
  #checkCopyLent(dest, round) {
    // The engine keeps the copy numbered for its retry: undo it if this
    // throws (there is no retry then).
    try {
      return this.#checkCopyLentFor(dest, round);
    } catch (error) {
      dest._native.discardContextCopy();
      throw error;
    }
  }
  #checkCopyLentFor(dest, round) {
    const result = dest._native.contextCopyLent();
    let owned = false;
    const edited = [];
    for (let index = 0; index < result.length; index += 2) {
      if (this.#ownedNumbers.has(result[index])) { owned = true; continue; }
      const ref = PDFRef.of(result[index], result[index + 1]);
      const entry = this.#borrowed.get(ref);
      if (entry?.snapshot && this.#edited(entry)) edited.push(ref);
    }
    if (edited.length) this._pushEdits(edited);
    // Objects created in JS reach the engine as they do before any call.
    if (owned && !this.#syncing) {
      this.#syncing = true;
      try { this.#flushOwned(); } finally { this.#syncing = false; }
    }
    // Written edits can reach other objects: ask again. Otherwise every
    // object the copy reaches is as lookup() would return it.
    return !this.#graphStale || round >= 16;
  }
  // nextRef() then assign(), in one engine call: a new number belongs to no
  // object, so assign()'s state check has nothing to find.
  register(object) {
    const id = this._native.registerContextReference();
    const reference = PDFRef.of(id, 0);
    this.#ownedNumbers.add(id);
    this.#setObject(reference, object);
    this.#borrowed.delete(reference);
    this.#deleted.delete(reference);
    return reference;
  }
  delete(reference) {
    const encoded = nativeRef(reference);
    if (!this.#ownedNumbers.has(encoded.id) && this.#document) {
      const role = this._native.contextObjectRole(encoded);
      if (role === Role.Page) {
        // As pdf-lib: the page is gone once the document is written (or
        // read through the engine) again, unless an object is assigned to
        // its reference before then.
        this.#deletedPages.add(reference);
        this.#borrowed.delete(reference);
        return true;
      }
      if (role === Role.Catalog) throw new Error('The catalog cannot be deleted: a document needs one. Edit or replace its entries instead');
      if (role === Role.PageTree) throw new Error('The page tree cannot be deleted: a document needs one. Edit its Kids instead');
      if (role === Role.Generated) return this.delete(this.#materialized(reference));
      if (role === Role.Managed) this._native.freezeManagedObject(encoded);
    }
    if (!this.#ownedNumbers.has(encoded.id) && this._native.contextObjectState(encoded) === 2) {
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
    if (this.#deletedPages.size && this.#deletedPages.has(value)) return undefined;
    if (this.#ownedNumbers.has(encoded.id)) return undefined;
    const cached = this.#borrowed.get(value);
    // JS edits reach the graph before it is read again.
    // (An edit the graph rejects stays pending; save reports it.)
    if (cached?.snapshot && !this.#syncing && this.#edited(cached)) {
      try { this._flushToNative(); } catch { return cached.object; }
    }
    // Every native change advances the document's version: while it has not
    // moved (and the graph view is current), the lent object still matches.
    if (cached) nativeState.flushDrawing();
    if (cached && !this.#graphStale && cached.version !== undefined && cached.version === nativeState.versionOf(this._native)) return cached.object;
    const read = this.#read(encoded);
    if (!read) { this.#borrowed.delete(value); return undefined; }
    const { nodes, managed } = read;
    if (cached && (cached.stripped ? sameRead(cached.nodes, nodes, cached.object.contents) : cached.nodes.equals(nodes))) return cached.object;
    const fresh = this.#unpack(nodes);
    let object = fresh;
    if (cached && cached.object.constructor === fresh.constructor && mergeInto(cached.object, fresh)) object = cached.object;
    this.#remember(value, { nodes, object, managed });
    return object;
  }
  // Reads an object from the native document: plain objects from its stored
  // graph, managed structures (pages, catalog, fonts, images, the page tree)
  // from the graph as it would be saved now.
  // `nodes` is the engine's packed buffer (packContextNodes in src/lib.zig).
  // (Status 3: read from the graph; other nonzero statuses come from the
  // graph too, which is then current.)
  #read(encoded) {
    let nodes;
    if (this.#document) {
      nodes = readLent(this._native, encoded, this.#graphStale, nativeState.versionOf(this._native) ?? -1);
      if (nodes[0] !== 0) this.#graphStale = false;
    } else nodes = this._native.readContextObjectPacked(encoded);
    const managed = nodes[0] === 3;
    if (nodes[0] === 1) return undefined;
    // (Status 2, an object read without its managed structure, is never
    // produced for objects lent from a document.)
    if (nodes[0] === 2) throw new Error('Unexpected native object state');
    return { nodes, managed };
  }
  // Builds an object from a packed buffer.
  #unpack(packed) {
    const view = new DataView(packed.buffer, packed.byteOffset, packed.length);
    let position = 1;
    const text = () => {
      const length = view.getUint32(position, true);
      const start = position + 4;
      position = start + length;
      return packed.toString('latin1', start, position);
    };
    const read = () => {
      const kind = packed[position++];
      switch (kind) {
        case 2: return packed[position++] ? PDFBool.True : PDFBool.False;
        case 3: { const value = view.getFloat64(position, true); position += 8; return PDFNumber.of(value); }
        case 4: {
          const length = view.getUint32(position, true);
          const start = position + 4;
          position = start + length;
          return nameAt(packed, start, length);
        }
        case 5: return PDFString.of(text());
        case 6: return PDFHexString.of(text());
        case 7: { const id = view.getUint32(position, true); const generation = view.getUint32(position + 4, true); position += 8; return PDFRef.of(id, generation); }
        case 8: return PDFNull;
        case 9: {
          const count = view.getUint32(position, true);
          position += 4;
          const array = PDFArray.withContext(this);
          for (let index = 0; index < count; index++) array.push(read());
          return array;
        }
        case 10: {
          const count = view.getUint32(position, true);
          position += 4;
          const map = new Map();
          for (let index = 0; index < count; index++) { const key = read(); map.set(key, read()); }
          return typedDictionary(map, this);
        }
        case 11: {
          const length = view.getUint32(position, true);
          const start = position + 4;
          position = start + length;
          // A copy: the packed bytes stay as the record of what was read.
          return PDFRawStream.of(read(), new Uint8Array(packed.subarray(start, start + length)));
        }
        default: throw new Error('Unsupported native scalar description');
      }
    };
    return read();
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
  // A lent object is remembered with the nodes it was read from and a
  // snapshot of its structure; its bytes as read (`baseline`) are only
  // serialized when a check needs them.
  #remember(reference, entry) {
    const { object } = entry;
    entry.reference = reference;
    entry.stripped = !entry.managed && object instanceof PDFRawStream && streamLength(entry.nodes) >= 0;
    if (entry.stripped) entry.nodes = withoutStreamBytes(entry.nodes);
    entry.snapshot = object instanceof PDFArray || object instanceof PDFDict || object instanceof PDFRawStream ? snapshotOf(object) : undefined;
    entry.baseline = undefined;
    entry.entries = undefined;
    entry.version = nativeState.versionOf(this._native);
    this.#borrowed.set(reference, entry);
    this.#lentReferences.set(object, reference);
    this.#hook();
  }
  // The object as it was read: rebuilt from its nodes on demand.
  #original(entry) {
    if (!entry.baseline) {
      const original = this.#unpack(entry.stripped ? this.#read(nativeRef(entry.reference)).nodes : entry.nodes);
      entry.baseline = serializeBorrowed(original);
      if (entry.managed && original instanceof PDFDict) entry.entries = entryBytes(original);
    }
    return entry.baseline;
  }
  // A lent stream's bytes are as read: compared by the engine for a plain
  // stream, against the packed nodes for a managed one.
  #streamUnchanged(entry) {
    const { object } = entry;
    if (!(object instanceof PDFRawStream)) return true;
    if (entry.stripped) return object.contents instanceof Uint8Array && this._native.contextStreamMatches(nativeRef(entry.reference), object.contents);
    const length = streamLength(entry.nodes);
    return length < 0 || (object.contents instanceof Uint8Array && entry.nodes.subarray(6, 6 + length).equals(object.contents));
  }
  // Whether a lent object was edited in JS since it was read or written.
  #edited(entry) {
    const { object } = entry;
    if (matchesSnapshot(object, entry.snapshot) && this.#streamUnchanged(entry)) return false;
    if (!this.#original(entry).equals(serializeBorrowed(object))) return true;
    entry.snapshot = snapshotOf(object);
    return false;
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
  // (`only`: just these references, already found edited.)
  _pushEdits(only) {
    if (this.#syncing) return;
    this.#syncing = true;
    this.#ownedFresh = false;
    try {
      const edits = [];
      const written = [];
      // Managed objects are read back once all are written: each write
      // makes the graph view stale, and reading rebuilds it.
      const reread = [];
      const selected = only ? only.map(reference => [reference, this.#borrowed.get(reference)]) : [...this.#borrowed];
      for (const [reference, entry] of selected) {
        if (!entry.snapshot || (!only && !this.#edited(entry))) continue;
        if (entry.managed) { reread.push(this.#writeManaged(reference, entry)); continue; }
        const data = serializeBorrowed(entry.object);
        edits.push({ reference: nativeRef(reference), data });
        written.push(reference);
      }
      for (const [reference, object] of reread) this.#reread(reference, object);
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
  // A lent object the engine manages, edited in JS: pages, the catalog and
  // the page tree by their entries; managed fonts, images and embedded pages
  // become stored objects, and generated objects stored copies (written as
  // plain objects from then on). Returns [reference, object] to read back.
  #writeManaged(reference, entry) {
    const object = entry.object;
    // The role is taken first: flushing new objects that refer to a
    // generated page tree or catalog gives it a stored number.
    const encoded = nativeRef(reference);
    let role = this._native.contextObjectRole(encoded);
    // New objects the edit refers to (a page added to Kids, new contents)
    // reach the engine first.
    // (Once per _pushEdits: no JS code runs between its writes.)
    if (this.#objects.size && !this.#ownedFresh) {
      this.#flushOwned();
      this.#ownedFresh = true;
      if (role === Role.Generated) role = this._native.contextObjectRole(encoded);
    }
    if (role === Role.Page || role === Role.Catalog || role === Role.PageTree) {
      if (!(object instanceof PDFDict)) throw new TypeError('Pages, the catalog and the page tree must be dictionaries');
      this.#original(entry);
      this.#writeEntries(reference, role, entry.entries, entryBytes(object));
      return [reference, object];
    }
    let target = reference;
    if (role === Role.Generated) target = this.#materializedRaw(reference);
    else if (role === Role.Managed) this._native.freezeManagedObject(encoded);
    this._native.syncContextObjects([{ reference: nativeRef(target), data: serializeBorrowed(object) }]);
    this.#graphStale = true;
    if (target !== reference) this.#borrowed.delete(reference);
    return [target, object];
  }
  // Writes the entries of a page, the catalog or the page tree that differ.
  #writeEntries(reference, role, before, after) {
    const keys = new Set([...after.keys(), ...before.keys()]);
    const pageId = role === Role.Page ? this.#document._pageIdForRef?.(reference) : undefined;
    if (role === Role.Page && pageId === undefined) throw new Error('This page is not in the document');
    for (const key of keys) {
      const now = after.get(key);
      const was = before.get(key);
      if (now && was && now.equals(was)) continue;
      const name = key.decodeText();
      if (role === Role.Page) this._native.setPageEntry(pageId, name, now ?? null);
      else if (role === Role.Catalog) this._native.setCatalogEntry(name, now ?? null);
      else this._native.setPageTreeEntry(name, now ?? null);
    }
    this.#graphStale = true;
  }
  // `object` is what `reference` reads as from now on, updated to what the
  // engine holds (pages gain /Parent, boxes are normalized).
  #reread(reference, object) {
    const read = this.#read(nativeRef(reference));
    if (!read) { this.#borrowed.delete(reference); return; }
    const fresh = this.#unpack(read.nodes);
    if (!(object.constructor === fresh.constructor && mergeInto(object, fresh))) {
      this.#remember(reference, { nodes: read.nodes, object: fresh, managed: read.managed });
      return;
    }
    this.#remember(reference, { nodes: read.nodes, object, managed: read.managed });
  }
  // assign() of a dictionary to a page, the catalog or the page tree: its
  // entries replace the current ones.
  #replaceManaged(reference, object, role) {
    if (!(object instanceof PDFDict) || object instanceof PDFRawStream) throw new TypeError('Pages, the catalog and the page tree must be assigned dictionaries');
    this.#deletedPages.delete(reference);
    this._flushToNative();
    const current = this.lookup(reference);
    const before = current instanceof PDFDict ? entryBytes(current) : new Map();
    this.#syncing = true;
    try {
      if (this.#objects.size) this.#flushOwned();
      this.#writeEntries(reference, role, before, entryBytes(object));
      this.#reread(reference, object);
    } finally { this.#syncing = false; }
    this._refreshBorrowed();
  }
  // The stored copy of a generated object (see materializeSynthetic).
  #materialized(reference) {
    this._flushToNative();
    let target;
    this.#syncing = true;
    try { target = this.#materializedRaw(reference); } finally { this.#syncing = false; }
    this._refreshBorrowed();
    return target;
  }
  #materializedRaw(reference) {
    const stored = this._native.materializeSyntheticObject(nativeRef(reference));
    this.#graphStale = true;
    return PDFRef.of(stored.id, stored.generation);
  }
  // Pages deleted with delete(): removed from the document.
  #removeDeletedPages() {
    if (!this.#deletedPages.size) return;
    const deleted = this.#deletedPages;
    this.#deletedPages = new Set();
    for (const reference of deleted) {
      const id = this.#document._pageIdForRef?.(reference);
      if (id === undefined) continue;
      const ids = this._native.getPageIds();
      for (let index = ids.length - 1; index >= 0; index--) if (ids[index] === id) this._native.removePage(index);
    }
    this.#graphStale = true;
  }
  _refreshBorrowed() {
    this.#syncing = true;
    try {
      for (const [reference, entry] of [...this.#borrowed]) {
        if (entry.managed) continue;
        const read = this.#read(nativeRef(reference));
        if (!read) { this.#borrowed.delete(reference); continue; }
        if (entry.stripped ? sameRead(entry.nodes, read.nodes, entry.object.contents) : entry.nodes.equals(read.nodes)) continue;
        const fresh = this.#unpack(read.nodes);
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
    return [...this.#sortedObjects()];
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
    try {
      // Objects written by _pushEdits just now are current.
      if (!this.#ownedFresh) this.#flushOwned();
      this.#ownedFresh = false;
      if (this.#document) this.#removeDeletedPages();
    } finally { this.#syncing = false; }
  }
  // Owned objects are kept in object number order (serialized in that
  // order, as pdf-lib writes them): registered ones arrive in order, so the
  // map is only re-sorted after one arrives out of order.
  #setObject(reference, object) {
    if (!this.#objects.has(reference)) {
      if (reference.objectNumber < this.#lastObjectNumber) this.#objectsSorted = false;
      else this.#lastObjectNumber = reference.objectNumber;
    }
    this.#objects.set(reference, object);
  }
  #sortedObjects() {
    if (!this.#objectsSorted) {
      const sorted = [...this.#objects].sort(([first], [second]) => first.objectNumber - second.objectNumber);
      this.#objects = new Map(sorted);
      this.#objectsSorted = true;
      this.#lastObjectNumber = sorted.length ? sorted[sorted.length - 1][0].objectNumber : -1;
    }
    return this.#objects;
  }
  #flushOwned() {
    const deleted = [...this.#deleted];
    const edits = deleted.map(reference => ({ reference: nativeRef(reference), data: null }));
    const serialized = [];
    const unchanged = [];
    const shaped = [];
    for (const [reference, object] of this.#sortedObjects()) {
      // A plain object whose containers and values are those written last
      // is unchanged: its bytes are not made again.
      const shape = this.#flushedShapes.get(reference);
      if (shape && shape.object === object && matchesSnapshot(object, shape.items)) {
        unchanged.push([reference, this.#flushed.get(reference)]);
        continue;
      }
      const data = serializeObject(object);
      if (!this.#flushed.get(reference)?.equals(data)) serialized.push([reference, data]);
      else unchanged.push([reference, data]);
      shaped.push([reference, object]);
    }
    for (const [reference, data] of serialized) edits.push({ reference: nativeRef(reference), data });
    // Streams are written again with any edit: an indirect /Length may have
    // changed. (Whether each is a stream is asked once per written body.)
    if (edits.length) for (const [reference, data] of unchanged) {
      let stream = this.#flushedStreams.get(reference);
      if (stream === undefined) this.#flushedStreams.set(reference, stream = this._native.contextObjectIsStream(nativeRef(reference)));
      if (stream) edits.push({ reference: nativeRef(reference), data });
    }
    if (edits.length) { this._native.syncContextObjects(edits); this.#graphStale = true; }
    for (const reference of deleted) { this.#flushedStreams.delete(reference); this.#flushedShapes.delete(reference); this.#flushed.delete(reference); this.#persisted.delete(reference); this.#deleted.delete(reference); }
    for (const [reference, data] of serialized) {
      this.#flushedStreams.delete(reference);
      this.#flushed.set(reference, data);
      this.#persisted.add(reference);
      if (!this.#objects.has(reference)) this.#deleted.add(reference);
    }
    for (const [reference, object] of shaped) {
      const items = plainSnapshot(object);
      if (items) this.#flushedShapes.set(reference, { object, items }); else this.#flushedShapes.delete(reference);
    }
  }
}

module.exports = { PDFContext, UnexpectedObjectTypeError };

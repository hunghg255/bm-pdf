'use strict';
// pdf-lib's PDFObjectCopier: deep-copies objects from one context into
// another, following references and copying each source object once.

const { PDFName, PDFRef } = require('../operators.js');
const { PDFArray, PDFDict } = require('../collection-objects.js');
const { PDFStream } = require('../stream-objects.js');
const { PDFPageLeaf } = require('./structures.js');

let sessions = 0;

class PDFObjectCopier {
  static for(src, dest) { return new PDFObjectCopier(src, dest); }

  constructor(src, dest) {
    this.src = src;
    this.dest = dest;
    this.traversedObjects = new Map(); // source object or ref -> copy
    this.copy = this.copy.bind(this);
    // Between two documents, references are copied by the engine: the same
    // objects, numbered in the same order, without building each source
    // object in JS.
    this.session = src && typeof src._copiesNativelyTo === 'function' && src._copiesNativelyTo(dest) ? ++sessions : 0;
  }

  copy(object) {
    if (object instanceof PDFPageLeaf) return this.copyPDFPage(object);
    if (object instanceof PDFDict) return this.copyPDFDict(object);
    if (object instanceof PDFArray) return this.copyPDFArray(object);
    if (object instanceof PDFStream) return this.copyPDFStream(object);
    if (object instanceof PDFRef) return this.copyPDFIndirectObject(object);
    return object.clone();
  }

  // A page is copied without its parent: inherited entries are copied onto
  // it instead.
  copyPDFPage(originalPage) {
    // A page read from the source and not edited since: copied in one
    // engine call.
    if (this.session) {
      const copied = this.src._copyPageNatively(this.dest, this.session, originalPage);
      if (copied) {
        // Direct values keep the JS copier's rule (one copy per source
        // object): own entries from the page, inherited ones from the
        // ancestor that has them.
        const inherited = new Map();
        copied.dict.forEach((value, key) => {
          const original = originalPage.dict.get(key);
          if (original !== undefined) copied.dict.set(key, this.#adopt(original, value));
          else if (value instanceof PDFDict || value instanceof PDFArray) inherited.set(key, value);
        });
        if (inherited.size) {
          originalPage.ascend(node => {
            if (node === originalPage) return;
            inherited.forEach((value, key) => {
              const original = node.get(key);
              if (original) { copied.dict.set(key, this.#adopt(original, value)); inherited.delete(key); }
            });
          });
        }
        return copied;
      }
    }
    const page = originalPage.clone();
    // One walk up the tree finds every inherited entry the page lacks (the
    // first value of each, as getInheritableAttribute would); none when it
    // has them all.
    const keys = PDFPageLeaf.InheritableEntries.map(entry => PDFName.of(entry));
    const missing = keys.filter(key => !page.get(key));
    if (missing.length) {
      const found = new Map();
      page.ascend(node => {
        for (const key of missing) if (!found.has(key)) { const value = node.get(key); if (value) found.set(key, value); }
      });
      for (const key of missing) if (found.has(key)) page.set(key, found.get(key));
    }
    page.delete(PDFName.of('Parent'));
    return this.copyPDFDict(page);
  }

  // `copy`, the engine's copy of the direct value `original`, recorded as
  // its copy (with what it contains), or the copy made of it before.
  #adopt(original, copy) {
    if (!(original instanceof PDFDict || original instanceof PDFArray) || original instanceof PDFStream) return copy;
    const known = this.traversedObjects.get(original);
    if (known) return known;
    this.traversedObjects.set(original, copy);
    if (original instanceof PDFArray) {
      if (copy instanceof PDFArray && copy.array.length === original.array.length) for (let index = 0; index < copy.array.length; index++) copy.array[index] = this.#adopt(original.array[index], copy.array[index]);
    } else if (copy instanceof PDFDict) {
      original.dict.forEach((value, key) => { const entry = copy.dict.get(key); if (entry !== undefined) copy.dict.set(key, this.#adopt(value, entry)); });
    }
    return copy;
  }

  copyPDFDict(original) {
    if (this.traversedObjects.has(original)) return this.traversedObjects.get(original);
    const copy = original.clone(this.dest);
    this.traversedObjects.set(original, copy);
    original.dict.forEach((value, key) => copy.set(key, this.copy(value)));
    return copy;
  }

  copyPDFArray(original) {
    if (this.traversedObjects.has(original)) return this.traversedObjects.get(original);
    const copy = original.clone(this.dest);
    this.traversedObjects.set(original, copy);
    for (let index = 0; index < original.size(); index++) copy.set(index, this.copy(original.get(index)));
    return copy;
  }

  copyPDFStream(original) {
    if (this.traversedObjects.has(original)) return this.traversedObjects.get(original);
    const copy = original.clone(this.dest);
    this.traversedObjects.set(original, copy);
    original.dict.dict.forEach((value, key) => copy.dict.set(key, this.copy(value)));
    return copy;
  }

  copyPDFIndirectObject(ref) {
    if (!this.traversedObjects.has(ref) && this.session) {
      this.traversedObjects.set(ref, this.src._copyNatively(this.dest, this.session, ref));
    }
    if (!this.traversedObjects.has(ref)) {
      const newRef = this.dest.nextRef();
      this.traversedObjects.set(ref, newRef);
      const value = this.src.lookup(ref);
      if (value) this.dest.assign(newRef, this.copy(value));
    }
    return this.traversedObjects.get(ref);
  }
}

module.exports = { PDFObjectCopier };
